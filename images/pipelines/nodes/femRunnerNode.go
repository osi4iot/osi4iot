package nodes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"sync"
	"time"

	"pipelines/common"
	"pipelines/geo"
	"pipelines/logger"
	"pipelines/message"
	"pipelines/nodes/femjson"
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
	// the FEM JSON in the node: the topic reference of each subject it reads, and the state of its values (its own
	// prefix: state.keys lists the jobs alone)
	sources  map[string]string
	template *signalState
	// the last wind sent: when, and the hash of its winds (a forecast that does not change sends nothing)
	windMu   sync.Mutex
	windLast time.Time
	windHash string
	// a wind around buildings: the last one sent, and the buildings of OpenStreetMap fetched (femRunnerCfdNode.go)
	cfdMu   sync.Mutex
	cfdLast time.Time
	cfdHash string
	osm     map[string]osmBuildings
	// the wind climates of the comfort fetched (femRunnerCfdComfort.go)
	climates map[string]*cfdClimate
}

// the KV key of the values of the FEM JSON, and how often the leader looks for values that waited
const (
	femRunnerTemplateKey   = "last"
	femRunnerTemplateClock = time.Second
)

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
		return nil, fmt.Errorf("FEM Runner node: the group %s is not known", p.GetGroupId())
	}
	n := &FemRunnerNode{BaseNode: newSignalBase(node, fm, p, "FemRunner"), cfg: cfg,
		subject: "femjob.Group_" + group.GroupUID + ".>", sources: map[string]string{}}
	n.state = newSignalState(&n.BaseNode)
	if cfg.ModelSource != femRunnerModelMessage {
		template, what := cfg.FemJson, "FEM JSON"
		if cfg.ModelSource == femRunnerModelTwin {
			template, what = cfg.TwinValues, "parameters of the FEM model"
		}
		resolve := topicResolverFor(fm, p)
		refs, err := femjson.Check(template, func(ref string) error { _, err := resolve(ref); return err })
		if err != nil {
			fm.Log().Errorf("FemRunnerNode %s: %v", node.NodeUid, err)
			return nil, fmt.Errorf("FEM Runner node, %s: %w", what, err)
		}
		for _, ref := range refs {
			subject, _ := resolve(ref)
			n.sources[subject] = ref
		}
		n.template = &signalState{node: &n.BaseNode, prefix: n.state.prefix + "_template"}
	}
	return n, nil
}

func (n *FemRunnerNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	if !n.startSignalNode(ctx, log, n.processMessage) {
		return
	}
	n.wg.Add(1)
	go n.handleNatsSubscription(log, n.subject, n.processEvent)
	n.runLeaderClock(femRunnerReconcile, func(now time.Time) { n.reconcile(now, log) })
	if n.template != nil && n.cfg.MinInterval > 0 {
		n.runLeaderClock(femRunnerTemplateClock, func(now time.Time) { n.sendWaiting(now, log) })
	}
}

// processMessage submits the job of a message (or cancels the node's jobs). With the FEM JSON in the node, any message
// sends it, with the last values of its sources.
func (n *FemRunnerNode) processMessage(msg common.Message, log *logger.Logger) error {
	payload := msg.GetPayload()
	if femRunnerCancelRequest(payload) {
		pending, err := n.jobs()
		if err != nil {
			return n.refuse(msg, "", nil, fmt.Errorf("the jobs of the node: %w", err), log)
		}
		n.cancelJobs(pending, log)
		n.HandleInfo(fmt.Sprintf("%d FEM jobs asked to cancel", len(pending)))
		return nil
	}
	payload, err := jsonPayload(payload)
	if err != nil {
		return n.refuse(msg, "", nil, err, log)
	}
	if n.template != nil {
		return n.processTemplate(msg, payload, log)
	}
	_, err = n.submit(msg, msg.GetTopic(), msg.GetState(), payload, log)
	return err
}

// refuse tells on output 0 why a message sent no job.
func (n *FemRunnerNode) refuse(from common.Message, topic string, state map[string]any, err error, log *logger.Logger) error {
	n.sendToOutput(n.reply(from, topic, state, map[string]any{"accepted": false, "error": err.Error()}), femRunnerOutputAccepted, log)
	return err
}

// reply is a message of the outputs: after the one that came, or with the topic and state of the values that waited.
func (n *FemRunnerNode) reply(from common.Message, topic string, state map[string]any, payload map[string]any) common.Message {
	if from != nil {
		return emitMessage(from, from.GetTopic(), payload)
	}
	return message.NewMessage(topic, payload, stateOrEmpty(state), "", nil)
}

// submit sends a job to admin_api and follows it, and says whether admin_api accepted it. from: the message that sent
// it (nil: the values that waited).
func (n *FemRunnerNode) submit(from common.Message, topic string, state map[string]any, payload map[string]any, log *logger.Logger) (bool, error) {
	pending, err := n.jobs()
	if err != nil {
		return false, n.refuse(from, topic, state, fmt.Errorf("the jobs of the node: %w", err), log)
	}
	if n.cfg.OnNew == femRunnerOnNewSkip && len(pending) > 0 {
		n.sendToOutput(n.reply(from, topic, state, map[string]any{"accepted": false, "skipped": true, "jobId": pending[0].JobId,
			"reason": "the calculation of before has not ended"}), femRunnerOutputAccepted, log)
		return false, nil
	}
	var windLoad map[string]any
	var heights *heightCounts // of the buildings of a wind around them
	var mesh *cfdMeshJob      // only their mesh
	if kind, err := n.cfg.femRunnerType(payload); err == nil && n.cfg.CfdLoads.On && (kind == "viewer" || kind == "solve") {
		var notes []string
		if payload, windLoad, notes, err = n.addCfdLoads(payload); err != nil {
			return false, n.refuse(from, topic, state, err, log)
		}
		for _, w := range notes {
			n.HandleWarn("Loads of the wind: " + w)
		}
	} else if err == nil && kind == "flood" {
		if payload, err = n.floodPayload(payload); err != nil {
			return false, n.refuse(from, topic, state, err, log)
		}
	} else if err == nil && kind == "wind" {
		var skip string
		if payload, skip, err = n.windPayload(payload); err != nil {
			return false, n.refuse(from, topic, state, err, log)
		}
		if skip != "" {
			n.sendToOutput(n.reply(from, topic, state, map[string]any{"accepted": false, "skipped": true, "reason": skip}), femRunnerOutputAccepted, log)
			return false, nil
		}
	} else if err == nil && kind == "cfd_wind" {
		var skip string
		var warnings []string
		if payload, heights, skip, warnings, err = n.cfdPayload(payload); err != nil {
			return false, n.refuse(from, topic, state, err, log)
		}
		for _, w := range warnings {
			n.HandleWarn("Wind around buildings: " + w)
		}
		if skip != "" {
			n.sendToOutput(n.reply(from, topic, state, map[string]any{"accepted": false, "skipped": true, "reason": skip,
				"drawn": skip == cfdDrawn, "buildings": heights.payload()}), femRunnerOutputAccepted, log)
			return false, nil
		}
	}
	if m, ok := payload["cfdMesh"].(*cfdMeshJob); ok {
		mesh = m
	}
	body, err := n.cfg.femJobBody(payload, n.GetDigitalTwinId(), n.NodeUid)
	if err == nil && n.Name != "" {
		body["nodeName"] = n.Name // the name of the calculation in the page Tasks
	}
	if err != nil {
		return false, n.refuse(from, topic, state, err, log)
	}
	if n.cfg.OnNew == femRunnerOnNewCancel {
		// a mesh does not stop hours of calculation, nor a wind the mesh
		n.cancelJobs(slices.DeleteFunc(slices.Clone(pending), func(j *femRunnerJob) bool { return (j.Mesh != nil) != (mesh != nil) }), log)
	} else if len(pending) >= femRunnerMaxPending {
		return false, n.refuse(from, topic, state, fmt.Errorf("the node already has %d FEM jobs that have not ended", len(pending)), log)
	}
	status, answer, err := n.Fm.FemJobRequest(n.Ctx, http.MethodPost, fmt.Sprintf("/fem_job/%s", n.GetGroupId()), body)
	if err != nil {
		return false, n.refuse(from, topic, state, fmt.Errorf("the FEM job could not be sent: %w", err), log)
	}
	out := acceptedPayload(status, answer)
	if windLoad != nil {
		out["windLoad"] = windLoad
	}
	if heights != nil {
		out["buildings"] = heights.payload()
	}
	if mesh != nil {
		out["mesh"] = true
	}
	twinModel := ""
	if n.cfg.ModelSource == femRunnerModelTwin {
		twinModel = n.cfg.TwinModel
	}
	if out["accepted"] == true {
		if twinModel != "" {
			var a femJobAnswer
			_ = json.Unmarshal(answer, &a)
			out["run"] = a.run(twinModel)
		}
		job := &femRunnerJob{Model: twinModel, JobId: out["jobId"].(string), Kind: fmt.Sprint(out["fem_runner_type"]), Topic: topic,
			State: state, Submitted: time.Now().UTC().Format(time.RFC3339Nano), Mesh: mesh, Action: n.holdAction(from, "job_"+out["jobId"].(string), actionJobHoldTTL)}
		if err := modifyState(n.Ctx, n.state, n.state.key(job.JobId), func(*femRunnerJob) (*femRunnerJob, error) {
			return job, nil
		}); err != nil {
			n.HandleError(fmt.Errorf("the FEM job %s is not followed: %w", job.JobId, err))
		}
	} else {
		n.HandleWarn(fmt.Sprintf("FEM job refused: %v", out["error"]))
		if from != nil {
			from.GetRun().Fail(fmt.Sprintf("FEM job refused: %v", out["error"]))
		}
	}
	n.sendToOutput(n.reply(from, topic, state, out), femRunnerOutputAccepted, log)
	return out["accepted"] == true, nil
}

// floodPayload is the payload of a flood with its model and geo sets: the message's water on the terrain of the slide
func (n *FemRunnerNode) floodPayload(payload map[string]any) (map[string]any, error) {
	fr, err := readFloodRequest(n.cfg.Flood, payload)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(n.Ctx, 2*time.Minute)
	defer cancel()
	terrain, err := n.readTerrain(ctx, fr.fl.TerrainSet, fr.fl.TerrainVariable)
	if err != nil {
		return nil, err
	}
	flood, geoSets, err := fr.floodJob(terrain, time.Now())
	if err != nil {
		return nil, err
	}
	return map[string]any{"fem_runner_type": "flood", "flood": flood, "geo": geoSets}, nil
}

// windPayload is the payload of a wind with its model and geo set: the message's winds on the terrain of the slide.
// skip: why it is not sent (the same winds as the last job, or sooner than the minimum interval)
func (n *FemRunnerNode) windPayload(payload map[string]any) (map[string]any, string, error) {
	wr, err := readWindRequest(n.cfg.Wind, payload, time.Now())
	if err != nil {
		return nil, "", err
	}
	ctx, cancel := context.WithTimeout(n.Ctx, 2*time.Minute)
	defer cancel()
	terrain, err := n.readTerrain(ctx, wr.w.TerrainSet, wr.w.TerrainVariable)
	if err != nil {
		return nil, "", err
	}
	model, geoSet, err := wr.windJob(terrain)
	if err != nil {
		return nil, "", err
	}
	hash := windHash(model, geoSet)
	n.windMu.Lock()
	defer n.windMu.Unlock()
	switch {
	case n.cfg.OnlyOnChange && hash == n.windHash:
		return nil, "the same winds as the last job", nil
	case n.cfg.MinInterval > 0 && time.Since(n.windLast) < n.cfg.MinInterval:
		return nil, fmt.Sprintf("a wind was sent %s ago: the minimum interval is %s", time.Since(n.windLast).Round(time.Second), n.cfg.MinInterval), nil
	}
	n.windLast, n.windHash = time.Now(), hash
	return map[string]any{"fem_runner_type": "wind", "wind": model, "geo": geoSet}, "", nil
}

// readTerrain reads a variable of a geo set of the node's slide at its last time (the terrain of a flood or a wind)
func (n *FemRunnerNode) readTerrain(ctx context.Context, set, variable string) (floodTerrain, error) {
	client, bucket := n.Fm.GetS3Client(), n.Fm.GetS3BucketName()
	if client == nil || bucket == "" {
		return floodTerrain{}, fmt.Errorf("the bucket is not available")
	}
	base := fmt.Sprintf("org_data/org_%s/group_%s/digitalTwin_%s/slides/%s/geo/%s", n.GetOrgId(), n.GetGroupId(),
		n.GetDigitalTwinId(), n.cfg.Slide, set)
	data, found, err := utils.GetS3Object(ctx, client, bucket, base+"/"+geo.ManifestFile)
	if err != nil {
		return floodTerrain{}, fmt.Errorf("the terrain %s: %w", set, err)
	}
	if !found {
		return floodTerrain{}, fmt.Errorf("the slide %s has no geo set %s (a Raster node saves the terrain)", n.cfg.Slide, set)
	}
	m, err := geo.ReadManifest(data)
	if err != nil {
		return floodTerrain{}, err
	}
	if v, ok := (&geo.Set{Variables: m.Variables}).Variable(variable); !ok || v.Kind != geo.Scalar {
		return floodTerrain{}, fmt.Errorf("the geo set %s has no scalar variable %s", set, variable)
	}
	last := len(m.Times) - 1
	file, _ := m.FileOf(last)
	data, found, err = utils.GetS3Object(ctx, client, bucket, base+"/"+m.Path+"/"+file.Name)
	if err != nil || !found {
		return floodTerrain{}, fmt.Errorf("the terrain %s: its file %s cannot be read (%v)", set, file.Name, err)
	}
	elevation, err := m.ReadColumn(ctx, data, variable, last)
	if err != nil {
		return floodTerrain{}, err
	}
	return floodTerrain{Manifest: m, Elevation: elevation}, nil
}

// processTemplate keeps the values of a message (the payload, and that of its topic when the FEM JSON reads it) and
// sends the FEM JSON with the last values.
func (n *FemRunnerNode) processTemplate(msg common.Message, payload map[string]any, log *logger.Logger) error {
	var values femRunnerTemplateState
	err := modifyState(n.Ctx, n.template, n.template.key(femRunnerTemplateKey), func(current *femRunnerTemplateState) (*femRunnerTemplateState, error) {
		if current == nil {
			current = &femRunnerTemplateState{}
		}
		if current.Values == nil {
			current.Values = map[string]any{}
		}
		if ref, ok := n.sources[msg.GetTopic()]; ok {
			current.Values[ref] = payload
		}
		current.Values["payload"] = payload
		current.Topic, current.State = msg.GetTopic(), msg.GetState()
		values = *current
		return current, nil
	})
	if err != nil {
		return n.refuse(msg, "", nil, fmt.Errorf("the values of the FEM JSON: %w", err), log)
	}
	return n.sendTemplate(msg, values, time.Now(), log)
}

// sendTemplate sends the FEM JSON with some values, unless they are those of the last job or the minimum interval has
// not passed since it (then the clock sends them).
func (n *FemRunnerNode) sendTemplate(from common.Message, values femRunnerTemplateState, now time.Time, log *logger.Logger) error {
	payload, err := n.templatePayload(values.Values)
	if err != nil {
		return n.refuse(from, values.Topic, values.State, err, log)
	}
	data, _ := json.Marshal(payload)
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	decision := ""
	err = modifyState(n.Ctx, n.template, n.template.key(femRunnerTemplateKey), func(current *femRunnerTemplateState) (*femRunnerTemplateState, error) {
		if current == nil {
			current = &values
		}
		decision = current.decide(hash, now, n.cfg.OnlyOnChange, n.cfg.MinInterval)
		return current, nil
	})
	if err != nil {
		return n.refuse(from, values.Topic, values.State, fmt.Errorf("the values of the FEM JSON: %w", err), log)
	}
	if decision != femTemplateSend {
		return nil
	}
	accepted, err := n.submit(from, values.Topic, values.State, payload, log)
	if !accepted {
		// not sent: the same values may be sent again
		_ = modifyState(n.Ctx, n.template, n.template.key(femRunnerTemplateKey), func(current *femRunnerTemplateState) (*femRunnerTemplateState, error) {
			if current != nil && current.LastHash == hash {
				current.LastHash = ""
			}
			return current, nil
		})
		return err
	}
	return nil
}

// templatePayload is what the node sends with the last values: its FEM JSON, or the FEM model of the digital twin with the
// values of its parameters.
func (n *FemRunnerNode) templatePayload(values map[string]any) (map[string]any, error) {
	if n.cfg.ModelSource == femRunnerModelTwin {
		parameters, err := femjson.Render(n.cfg.TwinValues, values)
		if err != nil {
			return nil, err
		}
		return n.cfg.twinPayload(parameters, values["payload"])
	}
	model, err := femjson.Render(n.cfg.FemJson, values)
	if err != nil {
		return nil, err
	}
	return map[string]any{"fem_runner_type": n.cfg.Kind, "model": model}, nil
}

// sendWaiting is the leader's clock of a FEM JSON with a minimum interval: the values that waited for it are sent.
func (n *FemRunnerNode) sendWaiting(now time.Time, log *logger.Logger) {
	var values femRunnerTemplateState
	due := false
	if err := modifyState(n.Ctx, n.template, n.template.key(femRunnerTemplateKey), func(current *femRunnerTemplateState) (*femRunnerTemplateState, error) {
		if current != nil {
			values, due = *current, current.due(now, n.cfg.MinInterval)
		}
		return current, nil
	}); err != nil || !due {
		return
	}
	_ = n.sendTemplate(nil, values, now, log)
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
		path := fmt.Sprintf("/fem_job_cancel/%s/%s", n.GetGroupId(), job.JobId)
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
	out := message.NewMessage(job.Topic, progressPayload(job, e), stateOrEmpty(job.State), "", nil)
	if job.Action != nil {
		out.SetSender(job.Action.Sender)
	}
	n.sendToOutput(out, femRunnerOutputProgress, log)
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
	status, answer, err := n.Fm.FemJobRequest(ctx, http.MethodGet, fmt.Sprintf("/fem_job/%s/%s", n.GetGroupId(), jobId), nil)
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
	// what follows the job in the flow is still part of the action that sent it
	run := n.resumeAction(job.Action)
	defer run.Release()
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
	end := endPayload(job, a, result)
	if job.Mesh != nil && a.State == "done" {
		if err := n.finishMesh(job, end); err != nil {
			end["drawError"] = err.Error()
			n.HandleWarn(fmt.Sprintf("The mesh of the FEM job %s: %v", job.JobId, err))
		}
	}
	out := message.NewMessage(job.Topic, end, stateOrEmpty(job.State), "", nil)
	out.SetRun(run)
	if job.Action != nil {
		out.SetSender(job.Action.Sender)
	}
	n.sendToOutput(out, femRunnerOutputEnd, log)
	if a.State != "done" {
		run.Fail(fmt.Sprintf("the FEM job ended %s: %s", a.State, a.Error))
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
