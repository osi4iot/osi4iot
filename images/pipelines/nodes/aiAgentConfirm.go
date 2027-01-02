package nodes

// What an AI agent wants to launch for who asks (docs/pestanas_pipeline.md §10): an action of the pipeline or a FEM
// calculation. The agent launches nothing by itself: it leaves a proposal in the KV and the chat shows a card, written here
// and not by the model, with what it is, its values, its effects and two buttons. The press comes on the user's own copy of
// the sim2llm topic, whose subject says who it is: {"confirm": <id>, "accept": true}. A "yes" written or said in the chat
// is only text for the model. The model never sees the id of a proposal.
//
// A proposal is for one user, for the values it shows, once, and for ten minutes. The role of the user is checked when it is
// proposed and again when it is confirmed.

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/nats-io/nats.go"

	"pipelines/common"
	"pipelines/logger"
	"pipelines/utils"
)

const (
	proposalTTL = 10 * time.Minute
	// how long a proposal is kept after it expires or is used, to say so to a later press
	proposalKept = time.Hour
	// what an agent may propose or launch for a user
	maxProposalsOfPrompt = 3
	maxProposalsPerHour  = 20
	// the largest body of a FEM job in the KV, compressed; a larger one waits in the memory of this replica
	maxProposalJobBytes = 480 << 10
	// of the values shown in a card, and of the question kept in the history
	proposalValueText    = 200
	proposalQuestionText = 500

	proposalAction = "action"
	proposalJob    = "fem_job"
	// drafts, which the browser of the user opens (aiAgentDraft.go): nothing is launched
	proposalTab = "pipeline_tab"
	proposalFem = "fem_draft"
)

// proposalCard is what the chat shows.
type proposalCard struct {
	Id            string          `json:"id"`
	Kind          string          `json:"kind"`             // action, fem_job, pipeline_tab or fem_draft
	Action        string          `json:"action,omitempty"` // its name: the chat shows how it goes
	Title         string          `json:"title"`
	Description   string          `json:"description,omitempty"`
	Effects       []string        `json:"effects,omitempty"`
	EstimatedTime string          `json:"estimatedTime,omitempty"`
	Values        []proposalValue `json:"values,omitempty"`
	Slide         string          `json:"slide,omitempty"` // where its results go
	Expires       int64           `json:"expires"`
	// of a draft: why, in the words of the model, and what changes
	Note string       `json:"note,omitempty"`
	Tab  *tabProposal `json:"tab,omitempty"`
	Fem  *femProposal `json:"fem,omitempty"`
}

type proposalValue struct {
	Name  string `json:"name"`
	Value string `json:"value"`
	Unit  string `json:"unit,omitempty"`
}

type agentProposal struct {
	Card     proposalCard   `json:"card"`
	User     string         `json:"user"`
	Question string         `json:"question,omitempty"`
	NodeUid  string         `json:"nodeUid,omitempty"` // of the Action node
	Values   map[string]any `json:"values,omitempty"`
	Job      []byte         `json:"job,omitempty"`  // the body of POST /fem_job, gzip of JSON; nil: in the memory of the replica that made it
	Used     int64          `json:"used,omitempty"` // when it was confirmed or rejected
}

// take uses a proposal for a user: what is left in the KV, and why it cannot be used ("": it can).
func (p *agentProposal) take(user string, now time.Time) (*agentProposal, string) {
	switch {
	case p == nil || p.User != user:
		return p, "there is no such request: ask the assistant again"
	case p.Used != 0:
		return p, "it was already answered"
	case now.UnixMilli() >= p.Card.Expires:
		return p, "it expired: ask the assistant again"
	}
	used := *p
	used.Used, used.Job = now.UnixMilli(), nil
	return &used, ""
}

// proposalRate are the times (ms) of the last proposals of a user.
type proposalRate struct {
	Times []int64 `json:"times"`
}

func (r *proposalRate) add(now time.Time) (*proposalRate, bool) {
	next := &proposalRate{}
	if r != nil {
		for _, t := range r.Times {
			if now.UnixMilli()-t < time.Hour.Milliseconds() {
				next.Times = append(next.Times, t)
			}
		}
	}
	if len(next.Times) >= maxProposalsPerHour {
		return next, false
	}
	next.Times = append(next.Times, now.UnixMilli())
	return next, true
}

// a proposal's id says until when it is kept, so that the old ones are deleted without reading them
func newProposalId(now time.Time) string {
	return fmt.Sprintf("p%d_%s", now.Add(proposalTTL+proposalKept).Unix(), newActionId()+newActionId())
}

func proposalOver(id string, now time.Time) bool {
	until, _, ok := strings.Cut(strings.TrimPrefix(id, "p"), "_")
	if !ok || !strings.HasPrefix(id, "p") {
		return false
	}
	at, err := strconv.ParseInt(until, 10, 64)
	return err == nil && now.Unix() > at
}

// cardText is a value as the card shows it.
func cardText(v any) string {
	text, ok := v.(string)
	if !ok {
		data, _ := json.Marshal(v)
		text = string(data)
	}
	return clipText(strings.Join(strings.Fields(text), " "), proposalValueText)
}

// actionCard is the card of an action with the values it would be launched with.
func actionCard(c *actionConfig, values map[string]any, slide string) proposalCard {
	card := proposalCard{Kind: proposalAction, Action: c.Name, Title: c.Name, Description: c.Description, Effects: c.Effects,
		EstimatedTime: c.EstimatedTime, Slide: slide}
	for _, p := range c.Parameters {
		if v, ok := values[p.Name]; ok {
			card.Values = append(card.Values, proposalValue{Name: p.Name, Value: cardText(v), Unit: p.Unit})
		}
	}
	return card
}

// asksPerson says whether an action needs the confirmation of a person when an agent asks for it: always if it has effects,
// whatever its setting.
func (c *actionConfig) asksPerson() bool { return len(c.Effects) > 0 || c.Confirm != "never" }

// proposalStates are the KV entries of an agent: a proposal by its id, and what is kept of each user.
func (n *AiAgentNode) proposalStates() *signalState { return newSignalState(&n.BaseNode) }

// promptPerson is the platform user who asks, in the web chat; the others cannot confirm.
func (n *AiAgentNode) promptPerson() (*common.Sender, error) {
	_, sender := n.currentPromptUser()
	if !sender.IsPlatformUser() {
		return nil, errors.New("only a user of the platform, in the chat of the digital twin, can launch something, as it has to be confirmed there: tell the user")
	}
	return sender, nil
}

// propose leaves a proposal for the user who asks, whose card goes with the answer.
func (n *AiAgentNode) propose(ctx context.Context, p *agentProposal, job map[string]any) error {
	sender, err := n.promptPerson()
	if err != nil {
		return err
	}
	now := time.Now()
	n.pendingMu.Lock()
	asked, question := len(n.pendingCards), n.pendingQuestion
	n.pendingMu.Unlock()
	if asked >= maxProposalsOfPrompt {
		return fmt.Errorf("there are already %d requests waiting for the confirmation of the user in this answer: no more", asked)
	}
	if err := n.countProposal(ctx, sender.User, now); err != nil {
		return err
	}
	states := n.proposalStates()
	p.User, p.Question = sender.User, clipText(question, proposalQuestionText)
	p.Card.Id, p.Card.Expires = newProposalId(now), now.Add(proposalTTL).UnixMilli()
	if job != nil {
		data, err := packJob(job)
		if err != nil {
			return err
		}
		if len(data) <= maxProposalJobBytes {
			p.Job = data
		} else {
			n.keepLargeJob(p.Card.Id, data, now)
		}
	}
	n.removeOldProposals(ctx, states, now)
	if err := modifyState(ctx, states, states.key(p.Card.Id), func(*agentProposal) (*agentProposal, error) { return p, nil }); err != nil {
		return fmt.Errorf("it could not be proposed: %w", err)
	}
	n.pendingMu.Lock()
	defer n.pendingMu.Unlock()
	if n.pendingSender != sender {
		return errors.New("the question is over")
	}
	n.pendingCards = append(n.pendingCards, p.Card)
	return nil
}

// countProposal notes that the agent launches, or asks to launch, something for a user; an error: it is too much in an hour.
func (n *AiAgentNode) countProposal(ctx context.Context, user string, now time.Time) error {
	states := n.proposalStates()
	allowed := false
	if err := modifyState(ctx, states, states.key("rate "+user), func(r *proposalRate) (*proposalRate, error) {
		var next *proposalRate
		next, allowed = r.add(now)
		return next, nil
	}); err != nil {
		return err
	}
	if !allowed {
		return fmt.Errorf("the assistant has already asked for %d things in the last hour for this user: it can ask for no more now", maxProposalsPerHour)
	}
	return nil
}

func (n *AiAgentNode) removeOldProposals(ctx context.Context, states *signalState, now time.Time) {
	kv, err := n.GetDigitalTwinKvStore(n.GetDigitalTwinId())
	if err != nil {
		return
	}
	keys, err := states.keys(ctx)
	if err != nil {
		return
	}
	for _, key := range keys {
		if proposalOver(states.partition(key), now) {
			_ = ignoreNotFound(kv.DeleteEntry(ctx, key))
		}
	}
}

func packJob(body map[string]any) ([]byte, error) {
	var b bytes.Buffer
	z := gzip.NewWriter(&b)
	if err := json.NewEncoder(z).Encode(body); err != nil {
		return nil, err
	}
	if err := z.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

func unpackJob(data []byte) (json.RawMessage, error) {
	z, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	return io.ReadAll(z)
}

type largeJob struct {
	data  []byte
	until time.Time
}

func (n *AiAgentNode) keepLargeJob(id string, data []byte, now time.Time) {
	n.pendingMu.Lock()
	defer n.pendingMu.Unlock()
	if n.largeJobs == nil {
		n.largeJobs = map[string]largeJob{}
	}
	for k, j := range n.largeJobs {
		if now.After(j.until) {
			delete(n.largeJobs, k)
		}
	}
	n.largeJobs[id] = largeJob{data, now.Add(proposalTTL)}
}

func (n *AiAgentNode) takeLargeJob(id string) []byte {
	n.pendingMu.Lock()
	defer n.pendingMu.Unlock()
	data := n.largeJobs[id].data
	delete(n.largeJobs, id)
	return data
}

// waiting is what a tool tells the model of a proposal.
func waiting(what string) map[string]any {
	return map[string]any{"state": "waiting for the user", "launched": false,
		"note": what + " is NOT launched yet. The chat shows the user a card with a button to launch it, below your answer: say in one " +
			"sentence what it will do and that they have to press the button. A yes in the chat does not launch it. Do not ask for it again."}
}

// ---------------------------------------------------------------- the answer of the user

type proposalAnswer struct {
	Confirm string `json:"confirm"`
	Accept  bool   `json:"accept"`
}

// isChatConfirm tells whether a message of the chat answers a card.
func isChatConfirm(payload map[string]any) bool {
	id, _ := payload["confirm"].(string)
	return id != ""
}

// listenConfirmations reads the presses of the cards until the node stops: one replica takes each.
func (n *AiAgentNode) listenConfirmations(log *logger.Logger) {
	topic := n.Fm.GetTopicByTopicRef(n.Pipeline.GetAssetId(), n.Pipeline.GetDigitalTwinId(), "sim2llm")
	if topic == nil {
		return
	}
	subject := utils.TopicToNatsSubject(topic.TopicType, topic.GroupUid, topic.TopicUid)
	sub, err := n.Fm.NatsQueueSubscribe(utils.AllUsersChatSubject(subject), "confirm_"+n.NodeUid, func(msg *nats.Msg) {
		defer common.Survive(log, "node "+n.Type+" "+n.NodeUid)
		user, ok := utils.UserOfChatSubject(msg.Subject, subject)
		var a proposalAnswer
		if !ok || json.Unmarshal(msg.Data, &a) != nil || a.Confirm == "" {
			return
		}
		window := msg.Header.Get(utils.SimWindowHeader)
		if len(window) > 40 {
			window = ""
		}
		reply := n.answerProposal(user, window, a, log)
		if reply == nil || msg.Reply == "" {
			return // (of another agent of the digital twin)
		}
		data, _ := json.Marshal(reply)
		if err := msg.Respond(data); err != nil {
			log.Warnf("AiAgentNode %s: answering %s: %v", n.NodeUid, user, err)
		}
	})
	if err != nil {
		log.Errorf("AiAgentNode %s: what it proposes cannot be confirmed in the chat: %v", n.NodeUid, err)
		return
	}
	n.wg.Go(func() {
		<-n.Ctx.Done()
		_ = sub.Unsubscribe()
	})
}

// answerProposal launches what a user confirms. nil: the proposal is not of this agent.
func (n *AiAgentNode) answerProposal(user, window string, a proposalAnswer, log *logger.Logger) map[string]any {
	refuse := func(why string) map[string]any { return map[string]any{"ok": false, "error": why} }
	if !strings.HasPrefix(a.Confirm, "p") || len(a.Confirm) > 80 {
		return nil
	}
	now := time.Now()
	states := n.proposalStates()
	var p *agentProposal
	why := ""
	if err := modifyState(n.Ctx, states, states.key(a.Confirm), func(current *agentProposal) (*agentProposal, error) {
		var next *agentProposal
		p = current
		next, why = current.take(user, now)
		return next, nil
	}); err != nil {
		return refuse("it could not be read: try again")
	}
	if p == nil {
		return nil
	}
	if why != "" {
		if p.User == user && p.Used != 0 {
			return map[string]any{"ok": false, "error": why, "used": true}
		}
		return refuse(why)
	}
	if !a.Accept {
		n.takeLargeJob(a.Confirm)
		log.Infof("AiAgentNode %s: %s rejected %s", n.NodeUid, user, p.Card.Title)
		return map[string]any{"ok": true, "rejected": true}
	}
	log.Infof("AiAgentNode %s: %s confirmed %s", n.NodeUid, user, p.Card.Title)
	if p.Card.Kind == proposalAction {
		answer, err := n.launchAction(n.Ctx, p, user, window, user, log)
		if err != nil {
			return refuse(err.Error())
		}
		return answer
	}
	id, err := n.sendConfirmedJob(p, user)
	if err != nil {
		return refuse(err.Error())
	}
	return map[string]any{"ok": true, "jobId": id}
}

// launchAction launches an action for a user, with its role of now. approvedBy: who confirmed it ("" it needs nobody).
func (n *AiAgentNode) launchAction(ctx context.Context, p *agentProposal, user, window, approvedBy string, log *logger.Logger) (map[string]any, error) {
	a := n.actionNode(p.NodeUid)
	if a == nil || !a.IsRunning() {
		return nil, fmt.Errorf("the action %s is not running: its tab is stopped, or it was changed", p.Card.Action)
	}
	role, err := n.roleOf(ctx, user)
	if err != nil {
		return nil, err
	}
	r := &actionRequest{Values: p.Values, Slide: p.Card.Slide, By: user, Via: actionViaAgent, ApprovedBy: approvedBy, Question: p.Question,
		Own: window != "" || !role.IsEditor(), Window: window}
	if a.cfg.Name != p.Card.Action {
		return nil, fmt.Errorf("the action %s was changed meanwhile: ask the assistant again", p.Card.Action)
	}
	if !a.cfg.allows(role) {
		why := a.roleRefusal(role)
		a.record(r, "", "refused", why, time.Time{}, time.Now())
		return nil, errors.New(why)
	}
	answer, err := a.launch(r, log)
	if err != nil {
		return nil, err
	}
	answer["ok"] = true
	return answer, nil
}

func (n *AiAgentNode) roleOf(ctx context.Context, user string) (common.MemberRole, error) {
	ctx, cancel := context.WithTimeout(ctx, viewerActionCheckTimeout)
	defer cancel()
	role, err := n.Fm.GetGroupRole(ctx, n.GetGroupId(), n.Pipeline.GetDigitalTwinId(), user)
	if err != nil {
		return role, errors.New("the permissions of the user could not be checked now: try again later")
	}
	if role.Role == "" {
		return role, errors.New("the user is not a member of the group")
	}
	return role, nil
}

func (n *AiAgentNode) sendConfirmedJob(p *agentProposal, user string) (string, error) {
	data := p.Job
	if data == nil {
		if data = n.takeLargeJob(p.Card.Id); data == nil {
			return "", errors.New("the model is not in memory any more: ask the assistant again")
		}
	}
	if refusal := viewerActionRefusal(n.Ctx, n.Fm, n.Pipeline, user); refusal != "" {
		return "", errors.New(refusal)
	}
	if role, err := n.roleOf(n.Ctx, user); err != nil {
		return "", err
	} else if !role.EditsFemModels() {
		return "", errors.New("your role in the group does not calculate the FEM models")
	}
	body, err := unpackJob(data)
	if err != nil {
		return "", err
	}
	status, answer, err := n.Fm.FemJobRequest(n.Ctx, http.MethodPost, fmt.Sprintf("/fem_job/%s", n.GetGroupId()), body)
	if err != nil {
		return "", fmt.Errorf("the calculation could not be sent: %w", err)
	}
	accepted := acceptedPayload(status, answer)
	id, _ := accepted["jobId"].(string)
	if accepted["accepted"] != true || id == "" {
		return "", fmt.Errorf("the server refused the calculation: %v", accepted["error"])
	}
	states := n.proposalStates()
	if err := modifyState(n.Ctx, states, states.key("job "+user), func(*lastJob) (*lastJob, error) { return &lastJob{Id: id}, nil }); err != nil {
		n.Fm.Log().Warnf("AiAgentNode %s: the job %s of %s could not be noted: %v", n.NodeUid, id, user, err)
	}
	return id, nil
}

type lastJob struct {
	Id string `json:"id"`
}

// lastFemJob is the last calculation that the user who asks confirmed; "" none.
func (n *AiAgentNode) lastFemJob(ctx context.Context) (string, error) {
	user, _ := n.currentPromptUser()
	states := n.proposalStates()
	id := ""
	err := modifyState(ctx, states, states.key("job "+user), func(j *lastJob) (*lastJob, error) {
		id = ""
		if j != nil {
			id = j.Id
		}
		return j, nil
	})
	return id, err
}

// takeCards are the cards of the answer being sent.
func (n *AiAgentNode) takeCards() []proposalCard {
	n.pendingMu.Lock()
	defer n.pendingMu.Unlock()
	cards := n.pendingCards
	n.pendingCards, n.pendingQuestion = nil, ""
	return cards
}
