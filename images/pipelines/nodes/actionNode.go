package nodes

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"pipelines/common"
	"pipelines/iotdb"
	"pipelines/logger"
	"pipelines/message"
	"pipelines/utils"

	"github.com/nats-io/nats.go"
)

// ActionNode is the start of a flow that someone can launch (actionLogic.go): a button of a slide, on the user's own copy of
// the "action" topic of the digital twin (its subject says who, and pipelines checks the role), or the pipeline itself, by a
// wire to its input. Its executions are told on the "action" topic, for the buttons of everybody, and kept in the
// history (iot_data.action_run).
type ActionNode struct {
	BaseNode
	cfg     *actionConfig
	state   *signalState
	subject string
}

const actionExecutionKey = "execution"

func CreateActionNode(node common.NodeData, fm common.Manager, p common.Pipeline) (*ActionNode, error) {
	cfg, err := parseActionConfig(node.Settings)
	if err != nil {
		return nil, fmt.Errorf("Action node: %w", err)
	}
	topic := fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), actionTopicRef)
	if topic == nil {
		return nil, fmt.Errorf("the digital twin has no %q topic (saving the pipeline creates it)", actionTopicRef)
	}
	n := &ActionNode{BaseNode: newSignalBase(node, fm, p, "Action"), cfg: cfg,
		subject: utils.TopicToNatsSubject(topic.TopicType, topic.GroupUid, topic.TopicUid)}
	n.state = newSignalState(&n.BaseNode)
	return n, nil
}

func (n *ActionNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	if !n.startSignalNode(ctx, log, n.processMessage) {
		return
	}
	n.wg.Add(1)
	go n.handleNatsSubscription(log, utils.AllUsersChatSubject(n.subject), n.processRequest)
	n.runLeaderClock(actionHoldRenew, func(time.Time) { n.release(n.currentRun(), "", "", log) })
}

// processMessage launches the action from the pipeline: its values are the fields of the payload with the names of the
// parameters.
func (n *ActionNode) processMessage(msg common.Message, log *logger.Logger) error {
	r := &actionRequest{Values: msg.GetPayload(), Via: actionViaPipeline}
	r.Slide, _ = msg.GetStringFromPayload(SlideField)
	if s := msg.GetSender(); s.IsPlatformUser() {
		r.By, r.Own, r.Window = s.User, s.Simulation, s.Window
	}
	_, err := n.launch(r, log)
	return err
}

// processRequest takes the press of a button: who presses is in the subject.
func (n *ActionNode) processRequest(msg *nats.Msg, log *logger.Logger) error {
	user, ok := utils.UserOfChatSubject(msg.Subject, n.subject)
	if !ok {
		return nil
	}
	r, err := readActionRequest(msg.Data)
	if err != nil || r.Name != n.cfg.Name {
		return nil // (of another action of the digital twin, whose node answers it)
	}
	reply := func(answer map[string]any) {
		if msg.Reply == "" {
			return
		}
		data, _ := json.Marshal(answer)
		if err := msg.Respond(data); err != nil {
			log.Warnf("ActionNode %s: answering %s: %v", n.NodeUid, user, err)
		}
	}
	refuse := func(why string) { reply(map[string]any{"ok": false, "error": why}) }

	ctx, cancel := context.WithTimeout(n.Ctx, viewerActionCheckTimeout)
	defer cancel()
	role, err := n.Fm.GetGroupRole(ctx, n.GetGroupId(), n.Pipeline.GetDigitalTwinId(), user)
	if err != nil {
		refuse("your permissions could not be checked now: try again later")
		return nil
	}
	if role.Role == "" {
		refuse("you are not a member of the group")
		return nil
	}
	allowed := n.cfg.allows(role)
	if r.Do == "status" {
		var current *actionExecution
		if err := modifyState(n.Ctx, n.state, n.executionKey(), func(e *actionExecution) (*actionExecution, error) {
			current = e
			return e, nil
		}); err != nil {
			refuse(err.Error())
			return err
		}
		status := map[string]any{"ok": true, "action": n.cfg.describe(), "allowed": allowed, "state": current.state(time.Now())}
		if !allowed {
			status["refusal"] = n.roleRefusal(role)
		}
		reply(status)
		return nil
	}
	r.By, r.Via = user, actionViaButton
	if msg.Header.Get(actionViaHeader) == actionViaApi {
		r.Via = actionViaApi
	}
	if !allowed {
		why := n.roleRefusal(role)
		n.record(r, "", "refused", why, time.Time{}, time.Now())
		refuse(why)
		return nil
	}
	if n.cfg.Confirm == "always" && !r.Confirmed {
		reply(map[string]any{"ok": false, "confirm": true, "error": "the action asks for a confirmation"})
		return nil
	}
	// "Only me": its window says so. Only who may operate the digital twin shows its results to everybody.
	if window := msg.Header.Get(utils.SimWindowHeader); window != "" && len(window) <= 40 {
		r.Own, r.Window = true, window
	} else if !role.IsEditor() {
		r.Own = true
	}
	answer, err := n.launch(r, log)
	if err != nil {
		refuse(err.Error())
		return nil
	}
	answer["ok"] = true
	reply(answer)
	return nil
}

func (n *ActionNode) roleRefusal(who common.MemberRole) string {
	if who.Group != nil && who.Group.Permissions.Actions != nil {
		return fmt.Sprintf("the role %s cannot launch %s", who.Group.Name, n.cfg.Name)
	}
	return fmt.Sprintf("only the members of the group with the role %s, or a higher one, can launch %s", n.cfg.MinRole, n.cfg.Name)
}

func (n *ActionNode) executionKey() string { return n.state.key(actionExecutionKey) }

func newActionId() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// launch starts the action, or leaves it for later or skips it when it is running.
func (n *ActionNode) launch(r *actionRequest, log *logger.Logger) (map[string]any, error) {
	now := time.Now()
	values, err := n.cfg.values(r.Values)
	if err != nil {
		err = fmt.Errorf("%s: %w", n.cfg.Name, err)
		n.record(r, "", "refused", err.Error(), time.Time{}, now)
		return nil, err
	}
	r.Values, r.Do, r.Name, r.Confirmed = values, "", "", false

	next := &actionExecution{RunId: newActionId(), Started: now.UnixMilli(), Request: r}
	hold := "replica_" + newActionId()
	next.hold(hold, now, actionHoldTTL)
	var running, interrupted *actionExecution
	queued := false
	err = modifyState(n.Ctx, n.state, n.executionKey(), func(e *actionExecution) (*actionExecution, error) {
		running, interrupted, queued = nil, nil, false
		if e != nil && e.alive(now) {
			running = e
			if n.cfg.Queue && e.Next == nil {
				e.Next, queued = r, true
			}
			return e, nil
		}
		interrupted = e
		return next, nil
	})
	if err != nil {
		return nil, fmt.Errorf("%s could not be launched: %w", n.cfg.Name, err)
	}
	if running != nil {
		answer := map[string]any{"state": running.state(now)}
		if queued {
			answer["queued"] = true
			n.record(r, "", "queued", "", time.Time{}, now)
			n.tell("queued", running, "", now)
			return answer, nil
		}
		answer["skipped"] = true
		n.record(r, "", "skipped", "it was already running", time.Time{}, now)
		return answer, nil
	}
	if interrupted != nil {
		interrupted.release("", "", now)
		n.ended(interrupted, now)
	}
	n.begin(next, hold, log)
	return map[string]any{"runId": next.RunId, "state": next.state(now)}, nil
}

// begin sends the message that starts the flow of an execution already in the KV.
func (n *ActionNode) begin(e *actionExecution, hold string, log *logger.Logger) {
	now := time.UnixMilli(e.Started)
	n.record(e.Request, e.RunId, "started", "", now, now)
	n.tell("started", e, "", now)
	run := n.runHere(e.RunId, hold, log)
	msg := message.NewMessage(n.subject, e.Request.payload(n.cfg.Name, e.RunId, now), map[string]any{}, "", nil)
	msg.SetSender(e.Request.sender(now))
	msg.SetRun(run)
	n.sendToOutputs(msg, log)
	run.Release()
}

// runHere is an execution in this replica: its hold in the KV is renewed until nothing of it is left here.
func (n *ActionNode) runHere(runId, hold string, log *logger.Logger) *common.ActionRun {
	ctx, cancel := context.WithCancel(n.Ctx)
	go func() {
		ticker := time.NewTicker(actionHoldRenew)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				if err := n.setHold(runId, hold, now, actionHoldTTL); err != nil {
					log.Warnf("ActionNode %s: renewing %s: %v", n.NodeUid, runId, err)
				}
			}
		}
	}()
	return common.NewActionRun(runId, n.NodeUid, func(failure string) {
		cancel()
		n.release(runId, hold, failure, log)
	})
}

// setHold makes something hold an execution, if it has not ended.
func (n *ActionNode) setHold(runId, hold string, now time.Time, ttl time.Duration) error {
	return modifyState(n.Ctx, n.state, n.executionKey(), func(e *actionExecution) (*actionExecution, error) {
		if e != nil && e.RunId == runId {
			e.hold(hold, now, ttl)
		}
		return e, nil
	})
}

func (n *ActionNode) currentRun() string {
	runId := ""
	_ = modifyState(n.Ctx, n.state, n.executionKey(), func(e *actionExecution) (*actionExecution, error) {
		runId = ""
		if e != nil {
			runId = e.RunId
		}
		return e, nil
	})
	return runId
}

// release takes a hold away from an execution. Without any left, it ended, and the request that waited starts. Without the
// name of a hold, it only looks for those that expired: the leader does it, for what a stopped replica left.
func (n *ActionNode) release(runId, hold, failure string, log *logger.Logger) {
	if runId == "" {
		return
	}
	now := time.Now()
	var ended, next *actionExecution
	nextHold := "replica_" + newActionId()
	err := modifyState(n.Ctx, n.state, n.executionKey(), func(e *actionExecution) (*actionExecution, error) {
		ended, next = nil, nil
		if e == nil || e.RunId != runId || !e.release(hold, clipText(failure, actionMaxErrorText), now) {
			return e, nil
		}
		ended = e
		if e.Next == nil {
			return nil, nil
		}
		next = &actionExecution{RunId: newActionId(), Started: now.UnixMilli(), Request: e.Next}
		next.hold(nextHold, now, actionHoldTTL)
		return next, nil
	})
	if err != nil {
		if n.Ctx.Err() == nil {
			log.Warnf("ActionNode %s: the end of %s: %v", n.NodeUid, runId, err)
		}
		return
	}
	if ended != nil {
		n.ended(ended, now)
	}
	if next != nil {
		n.begin(next, nextHold, log)
	}
}

func (n *ActionNode) ended(e *actionExecution, now time.Time) {
	event := "done"
	if e.Failure != "" {
		event = "failed"
	}
	n.record(e.Request, e.RunId, event, e.Failure, time.UnixMilli(e.Started), now)
	n.tell(event, e, e.Failure, now)
}

// tell says to the buttons how the action goes.
func (n *ActionNode) tell(event string, e *actionExecution, failure string, now time.Time) {
	out := map[string]any{"action": n.cfg.Name, "event": event, "runId": e.RunId, "by": e.Request.By, "via": e.Request.Via,
		"started": e.Started, "at": now.UnixMilli()}
	if failure != "" {
		out["error"] = failure
	}
	if e.Next != nil {
		out["queuedBy"] = e.Next.By
	}
	data, err := json.Marshal(out)
	if err == nil {
		err = n.Fm.NatsPublish(n.subject, data)
	}
	if err != nil {
		n.Fm.Log().Warnf("ActionNode %s: telling %s: %v", n.NodeUid, event, err)
	}
}

// record keeps an event of the action in its history.
func (n *ActionNode) record(r *actionRequest, runId, event, failure string, started, now time.Time) {
	if !iotdb.HistoryEnabled() {
		return
	}
	rec := iotdb.ActionRecord{Ctx: n.historyContext(), Time: now, EventId: iotdb.NewEventId(), RunId: runId, Action: n.cfg.Name,
		Event: event, LaunchedBy: r.By, Via: r.Via, ApprovedBy: r.ApprovedBy, Parameters: r.recorded(), Error: failure}
	if !started.IsZero() {
		rec.StartedAt = &started
		if event == "done" || event == "failed" {
			seconds := now.Sub(started).Seconds()
			rec.Seconds = &seconds
		}
	}
	iotdb.RecordAction(rec)
}

// ---- what other nodes of the flow do with an action ----

// actionRef is an execution in the state of a node, for what it does later on, maybe in another replica.
type actionRef struct {
	RunId   string         `json:"runId"`
	NodeUid string         `json:"nodeUid"`
	Hold    string         `json:"hold"`
	Sender  *common.Sender `json:"sender,omitempty"`
}

func (n *BaseNode) actionNode(uid string) *ActionNode {
	if n.Pipeline == nil {
		return nil
	}
	for _, node := range n.Pipeline.GetNodes() {
		if a, ok := node.(*ActionNode); ok && a.NodeUid == uid {
			return a
		}
	}
	return nil
}

// holdAction makes the action of a message last until resumeAction of what this gives, which may be hours later and in
// another replica. nil: the message is of no action.
func (n *BaseNode) holdAction(msg common.Message, hold string, ttl time.Duration) *actionRef {
	if msg == nil || msg.GetRun() == nil {
		return nil
	}
	run := msg.GetRun()
	a := n.actionNode(run.NodeUid)
	if a == nil {
		return nil
	}
	if err := a.setHold(run.Id, hold, time.Now(), ttl); err != nil {
		n.HandleWarn(fmt.Sprintf("The action %s will end before this node does: %v", a.cfg.Name, err))
		return nil
	}
	ref := &actionRef{RunId: run.Id, NodeUid: run.NodeUid, Hold: hold}
	if s := msg.GetSender(); s != nil {
		ref.Sender = s.Later()
	}
	return ref
}

// resumeAction goes on with an execution in this replica; nil if it is of no action, or it ended. Who calls it must Release it.
func (n *BaseNode) resumeAction(ref *actionRef) *common.ActionRun {
	if ref == nil {
		return nil
	}
	a := n.actionNode(ref.NodeUid)
	if a == nil || !a.IsRunning() {
		return nil
	}
	// its own hold, which was for days, is now that of this replica
	if err := a.setHold(ref.RunId, ref.Hold, time.Now(), actionHoldTTL); err != nil {
		n.Fm.Log().Warnf("Node %s: going on with the action %s: %v", n.NodeUid, ref.RunId, err)
		return nil
	}
	return a.runHere(ref.RunId, ref.Hold, n.Fm.Log())
}
