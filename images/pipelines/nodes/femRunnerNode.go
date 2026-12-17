package nodes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"pipelines/common"
	"pipelines/logger"
	"pipelines/message"
	"pipelines/utils"

	"github.com/nats-io/nats.go"
)

// FemRunnerNode sends the FEM jobs of its messages to fem_runner and tells how they go (femRunnerLogic.go). The jobs
// that have not ended are in the digital twin's KV, one entry each, so that any replica of pipelines follows them and
// only one tells their end (the entry is taken atomically). The events come from fem_runner on
// femjob.Group_<uid>.Job_<id>, to one replica (a queue subscription); the leader also asks admin_api, every minute,
// for jobs whose end was not heard (a replica that stopped meanwhile).
type FemRunnerNode struct {
	BaseNode
	cfg     *femRunnerConfig
	state   *signalState
	subject string
}

// how often the leader looks for jobs whose end was not heard, and how old they must be
const (
	femRunnerReconcile = time.Minute
	femRunnerQuiet     = 2 * time.Minute
)

func CreateFemRunnerNode(node common.NodeData, fm common.Manager, p common.Pipeline) (*FemRunnerNode, error) {
	cfg, err := parseFemRunnerConfig(node.Settings)
	if err != nil {
		fm.Log().Errorf("FemRunnerNode %s: %v", node.NodeUid, err)
		return nil, fmt.Errorf("FEM Runner node: %w", err)
	}
	group := fm.GetGroup(p.GetGroupId())
	if group == nil || group.GroupUID == "" {
		return nil, fmt.Errorf("FEM Runner node: the group %d is not known", p.GetGroupId())
	}
	n := &FemRunnerNode{BaseNode: newSignalBase(node, fm, p, "FemRunner"), cfg: cfg,
		subject: "femjob.Group_" + group.GroupUID + ".>"}
	n.state = newSignalState(&n.BaseNode)
	return n, nil
}

func (n *FemRunnerNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	if !n.startSignalNode(ctx, log, n.processMessage) {
		return
	}
	n.wg.Add(1)
	go n.handleNatsSubscription(log, n.subject, n.processEvent)
	n.runLeaderClock(femRunnerReconcile, func(now time.Time) { n.reconcile(now, log) })
}

// processMessage submits the job of a message (or cancels the node's jobs).
func (n *FemRunnerNode) processMessage(msg common.Message, log *logger.Logger) error {
	payload := msg.GetPayload()
	refuse := func(err error) error {
		out := map[string]any{"accepted": false, "error": err.Error()}
		n.sendToOutput(emitMessage(msg, msg.GetTopic(), out), femRunnerOutputAccepted, log)
		return err
	}
	pending, err := n.jobs()
	if err != nil {
		return refuse(fmt.Errorf("the jobs of the node: %w", err))
	}
	if femRunnerCancelRequest(payload) {
		n.cancelJobs(pending, log)
		n.HandleInfo(fmt.Sprintf("%d FEM jobs asked to cancel", len(pending)))
		return nil
	}
	payload, err = jsonPayload(payload)
	if err != nil {
		return refuse(err)
	}
	body, err := n.cfg.femJobBody(payload, n.GetDigitalTwinId(), n.NodeUid)
	if err != nil {
		return refuse(err)
	}
	if n.cfg.OnNew == femRunnerOnNewCancel {
		n.cancelJobs(pending, log)
	} else if len(pending) >= femRunnerMaxPending {
		return refuse(fmt.Errorf("the node already has %d FEM jobs that have not ended", len(pending)))
	}
	status, answer, err := n.Fm.FemJobRequest(n.Ctx, http.MethodPost, fmt.Sprintf("/fem_job/%d", n.GetGroupId()), body)
	if err != nil {
		return refuse(fmt.Errorf("the FEM job could not be sent: %w", err))
	}
	out := acceptedPayload(status, answer)
	if out["accepted"] == true {
		job := &femRunnerJob{JobId: out["jobId"].(string), Kind: fmt.Sprint(out["kind"]), Topic: msg.GetTopic(),
			State: msg.GetState(), Submitted: time.Now().UTC().Format(time.RFC3339Nano)}
		if err := modifyState(n.Ctx, n.state, n.state.key(job.JobId), func(*femRunnerJob) (*femRunnerJob, error) {
			return job, nil
		}); err != nil {
			n.HandleError(fmt.Errorf("the FEM job %s is not followed: %w", job.JobId, err))
		}
	} else {
		n.HandleWarn(fmt.Sprintf("FEM job refused: %v", out["error"]))
	}
	n.sendToOutput(emitMessage(msg, msg.GetTopic(), out), femRunnerOutputAccepted, log)
	return nil
}

// jobs are the node's jobs that have not ended, oldest first.
func (n *FemRunnerNode) jobs() ([]*femRunnerJob, error) {
	keys, err := n.state.keys(n.Ctx)
	if err != nil {
		return nil, err
	}
	var out []*femRunnerJob
	for _, key := range keys {
		job, err := n.job(key)
		if err != nil {
			return nil, err
		}
		if job != nil {
			out = append(out, job)
		}
	}
	return out, nil
}

func (n *FemRunnerNode) job(kvKey string) (*femRunnerJob, error) {
	var job *femRunnerJob
	err := modifyState(n.Ctx, n.state, kvKey, func(current *femRunnerJob) (*femRunnerJob, error) {
		job = current
		return current, nil
	})
	return job, err
}

// take removes a job from the node's (nil: another replica took it, or it is not of this node).
func (n *FemRunnerNode) take(jobId string) (*femRunnerJob, error) {
	var taken *femRunnerJob
	err := modifyState(n.Ctx, n.state, n.state.key(jobId), func(current *femRunnerJob) (*femRunnerJob, error) {
		taken = current
		return nil, nil
	})
	return taken, err
}

func (n *FemRunnerNode) cancelJobs(jobs []*femRunnerJob, log *logger.Logger) {
	for _, job := range jobs {
		path := fmt.Sprintf("/fem_job_cancel/%d/%s", n.GetGroupId(), job.JobId)
		status, _, err := n.Fm.FemJobRequest(n.Ctx, http.MethodPost, path, nil)
		// 409: it ended meanwhile; its end is told as the others
		if err != nil || (status >= 300 && status != http.StatusConflict) {
			log.Warnf("FemRunnerNode %s: cancelling %s: %d %v", n.NodeUid, job.JobId, status, err)
		}
	}
}

// processEvent takes an event of a job of the group: those of this node's jobs are told.
func (n *FemRunnerNode) processEvent(msg *nats.Msg, log *logger.Logger) error {
	var e femJobEvent
	if err := json.Unmarshal(msg.Data, &e); err != nil || e.JobId == "" {
		return nil
	}
	if femRunnerEndStates[e.State] {
		job, err := n.take(e.JobId)
		if err != nil || job == nil {
			return err
		}
		// admin_api applies the event from its stream, maybe after this: the end is told when it has it
		n.wg.Go(func() { n.finish(job, &e, log) })
		return nil
	}
	if !n.cfg.Progress {
		return nil
	}
	job, err := n.job(n.state.key(e.JobId))
	if err != nil || job == nil {
		return err
	}
	n.sendToOutput(message.NewMessage(job.Topic, progressPayload(job, e), stateOrEmpty(job.State), "", nil),
		femRunnerOutputProgress, log)
	return nil
}

func stateOrEmpty(state map[string]any) map[string]any {
	if state == nil {
		return map[string]any{}
	}
	return state
}

// fetch is the job as admin_api keeps it (found false: it does not exist).
func (n *FemRunnerNode) fetch(ctx context.Context, jobId string) (femJobAnswer, bool, error) {
	var a femJobAnswer
	status, answer, err := n.Fm.FemJobRequest(ctx, http.MethodGet, fmt.Sprintf("/fem_job/%d/%s", n.GetGroupId(), jobId), nil)
	if err != nil {
		return a, false, err
	}
	if status == http.StatusNotFound {
		return a, false, nil
	}
	if status != http.StatusOK {
		return a, false, fmt.Errorf("admin_api answered %d", status)
	}
	return a, true, json.Unmarshal(answer, &a)
}

// finish tells the end of a job taken from the node's: with what admin_api keeps of it once it has done all it does at
// the end (saving the results in the slide can take a while), and its result. event: the one that ended it, for when
// admin_api does not have it within the minute.
func (n *FemRunnerNode) finish(job *femRunnerJob, event *femJobEvent, log *logger.Logger) {
	defer common.Survive(log, "node "+n.Type+" "+n.NodeUid)
	ctx, cancel := context.WithTimeout(n.Ctx, time.Minute)
	defer cancel()
	var a femJobAnswer
	for {
		got, found, err := n.fetch(ctx, job.JobId)
		if err == nil && found && femRunnerEndStates[got.State] {
			a = got
			if got.settled() {
				break
			}
		}
		if event == nil || ctx.Err() != nil {
			break
		}
		select {
		case <-ctx.Done():
		case <-time.After(time.Second):
		}
	}
	if a.State == "" && event != nil {
		a = femJobAnswer{Id: job.JobId, Kind: job.Kind, State: event.State, Attempt: event.Attempt, Error: event.Error,
			CpuSeconds: event.CpuSeconds, WallSeconds: event.WallSeconds, Files: event.Files, SetName: event.Set,
			PointsDone: event.Done, PointsTotal: event.Total}
	}
	if a.State == "" {
		return
	}
	var result any
	if file := resultFile(job.Kind, a.State, a.Files); file != "" {
		result = n.result(ctx, job.JobId, file, log)
	}
	n.sendToOutput(message.NewMessage(job.Topic, endPayload(job, a, result), stateOrEmpty(job.State), "", nil),
		femRunnerOutputEnd, log)
	if a.State != "done" {
		n.HandleWarn(fmt.Sprintf("FEM job %s ended %s: %s", job.JobId, a.State, a.Error))
	}
}

// result reads a file of the results of a job from the bucket (nil when it cannot, or it is too large: the end message
// still says its name in files).
func (n *FemRunnerNode) result(ctx context.Context, jobId, file string, log *logger.Logger) any {
	client, bucket := n.Fm.GetS3Client(), n.Fm.GetS3BucketName()
	if client == nil || bucket == "" {
		return nil
	}
	key := femJobFolder(n.GetOrgId(), n.GetGroupId(), jobId) + "/out/" + file
	data, found, err := utils.GetS3Object(ctx, client, bucket, key)
	if err != nil || !found {
		log.Warnf("FemRunnerNode %s: reading %s: %v", n.NodeUid, key, err)
		return nil
	}
	if len(data) > femRunnerMaxResultBytes {
		n.HandleWarn(fmt.Sprintf("The result of the FEM job %s has %d MB: it stays in %s", jobId, len(data)>>20, key))
		return nil
	}
	var result any
	if err := json.Unmarshal(data, &result); err != nil {
		return nil
	}
	return result
}

// reconcile is the leader's clock: the jobs without news for a while are asked to admin_api, for an end that no
// replica heard; those that admin_api does not have are forgotten.
func (n *FemRunnerNode) reconcile(now time.Time, log *logger.Logger) {
	jobs, err := n.jobs()
	if err != nil {
		log.Warnf("FemRunnerNode %s: listing the jobs: %v", n.NodeUid, err)
		return
	}
	for _, job := range jobs {
		if now.Sub(job.submittedAt()) < femRunnerQuiet {
			continue
		}
		a, found, err := n.fetch(n.Ctx, job.JobId)
		if err != nil || (found && !femRunnerEndStates[a.State]) {
			continue
		}
		taken, err := n.take(job.JobId)
		if err != nil || taken == nil || !found {
			continue
		}
		n.finish(taken, nil, log)
	}
}
