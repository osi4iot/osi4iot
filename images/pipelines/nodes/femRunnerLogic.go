package nodes

// The FEM Runner node (docs/fem_runner.md, 9.1): it sends the FEM job that a message carries to fem_runner, through
// admin_api, follows its events and tells when it ends. A Function node prepares the job (fem.Points, a model…) and
// does not wait for it: the calculation may take hours. This file is the logic without NATS or admin_api.
//
// Input: payload {fem_runner_type, model} (viewer, solve), {fem_runner_type: "parametric", study, points},
// {fem_runner_type: "reduced", cases}, {fem_runner_type: "flood", flood} (femRunnerFlood.go: the node reads the
// terrain of its slide and builds the model), {fem_runner_type: "wind"} with the message of a Weather node or
// payload.wind (femRunnerWind.go) or {fem_runner_type: "cfd_wind"} likewise with payload.cfd (femRunnerCfd.go: the
// wind around buildings with OpenFOAM), with viewer (the options of the export) optional; the type may come from the
// settings (payload.kind is its older name). With the model in the node (modelSource "node", viewer and solve), the
// model is the FEM JSON of the settings, its placeholders filled with the last values of their topics
// (femRunnerTemplate.go), and any message sends it. With a FEM model of the digital twin (modelSource "twin", its tab FEM
// Models), the settings give the values of its parameters, with the same placeholders, and payload.parameters those of the
// message: {wind_speed: 25}, or {wind_speed: [10, 20, 30]} for a study. A model of the message may have parameters too, whose values are then payload.parameters. With keepModel, a name,
// the model that is sent is kept as a FEM model of the digital twin, which its tab FEM Models shows and does not change; a
// version is made only when the model is another one, and not when only the values of its parameters are.
// payload.cancel = true cancels the node's jobs that have not ended.
//
// Outputs: 0 accepted (jobId, or why it was refused), 1 progress (when enabled), 2 end (state, CPU, error and, for
// solve, reduced, flood, wind and cfd_wind, the result).

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"pipelines/common"
)

const (
	femRunnerOutputAccepted = 0
	femRunnerOutputProgress = 1
	femRunnerOutputEnd      = 2

	femRunnerOnNewCancel = "cancel" // a new job cancels those of the node still running (a simulator)
	femRunnerOnNewQueue  = "queue"  // they all go on, one after another as the limits allow (studies)
	femRunnerOnNewSkip   = "skip"   // the new one is not sent while another goes on (a periodic calculation)

	// the most jobs of a node not ended: a flow that sends a job per sensor message must not fill the queue
	femRunnerMaxPending = 100
	// the largest result put in the end message (result.json of solve, rom.json of reduced)
	femRunnerMaxResultBytes = 8 << 20
)

var femRunnerKinds = []string{"viewer", "solve", "parametric", "reduced", "flood", "wind", "cfd_wind"}

// femRunnerGeoKind: a kind whose results are geo sets of the slide (flood, wind, cfd_wind), built by the node
func femRunnerGeoKind(kind string) bool {
	return kind == "flood" || kind == "wind" || kind == "cfd_wind"
}

// femRunnerEndStates are the states that end a job (admin_api FEM_JOB_END_STATES).
var femRunnerEndStates = map[string]bool{"done": true, "failed": true, "cancelled": true, "timeout": true}

const (
	femRunnerModelMessage = "message" // payload.model
	femRunnerModelNode    = "node"    // the FEM JSON of the settings
	femRunnerModelTwin    = "twin"    // a FEM model of the digital twin, by its name
)

type femRunnerConfig struct {
	Kind       string // the type, when the payload does not say it
	Slide      string // "" : the results stay in the job's folder
	Fem        string // the FEM model of the slide ("": admin_api's default)
	MaxSeconds int    // 0: that of the pool
	OnNew      string
	Progress   bool
	// the model written in the node
	ModelSource string
	FemJson     string
	// a FEM model of the digital twin: its name, its version (0: the last one without errors) and the values of its
	// parameters, a JSON object with placeholders
	TwinModel    string
	KeepModel    string // the FEM model of the digital twin where the model that is sent is kept ("": nowhere)
	TwinVersion  int
	TwinValues   string
	MinInterval  time.Duration // between two jobs of the FEM JSON: the last values wait for it
	OnlyOnChange bool          // a FEM JSON whose values are those of the last job sends nothing
	// a flood: its terrain, its geo sets and what the messages do not say
	Flood floodConfig
	// a wind: likewise
	Wind windConfig
	// a wind around buildings (femRunnerCfd.go)
	Cfd cfdConfig
	// the loads of its pressures on the model of a job viewer or solve (femRunnerCfdLoads.go)
	CfdLoads cfdLoadConfig
}

func parseFemRunnerConfig(settings map[string]any) (*femRunnerConfig, error) {
	cfg := &femRunnerConfig{
		Kind:        settingString(settings, "kind", "viewer"),
		Slide:       settingString(settings, "slide", ""),
		Fem:         settingString(settings, "fem", ""),
		MaxSeconds:  int(settingNumber(settings, "maxSeconds", 0)),
		OnNew:       settingString(settings, "onNew", femRunnerOnNewCancel),
		Progress:    settingBool(settings, "progress", false),
		ModelSource: settingString(settings, "modelSource", femRunnerModelMessage),
		FemJson:     settingString(settings, "femJson", ""),
		MinInterval: time.Duration(settingNumber(settings, "minInterval", 0) * float64(time.Second)),
		TwinModel:   settingString(settings, "twinModel", ""),
		KeepModel:   strings.TrimSpace(settingString(settings, "keepModel", "")),
		TwinVersion: int(settingNumber(settings, "twinVersion", 0)),
	}
	if cfg.ModelSource == femRunnerModelTwin { // (it is calculated now and then: one at a time)
		cfg.OnNew = settingString(settings, "onNew", femRunnerOnNewSkip)
	}
	// (a message asks for a calculation of the model of the twin: its version may be another one with the same values)
	cfg.OnlyOnChange = settingBool(settings, "onlyOnChange", cfg.ModelSource != femRunnerModelTwin)
	if !femRunnerKind(cfg.Kind) {
		return nil, fmt.Errorf("the type must be one of %s", strings.Join(femRunnerKinds, ", "))
	}
	flood, err := parseFloodConfig(settings)
	if err != nil {
		return nil, err
	}
	cfg.Flood = flood
	wind, err := parseWindConfig(settings)
	if err != nil {
		return nil, err
	}
	cfg.Wind = wind
	if cfg.Cfd, err = parseCfdConfig(settings); err != nil {
		return nil, err
	}
	if cfg.CfdLoads, err = parseCfdLoadConfig(settings); err != nil {
		return nil, err
	}
	if femRunnerGeoKind(cfg.Kind) && cfg.Slide == "" {
		return nil, fmt.Errorf("a %s needs the slide: its results are geo sets there", cfg.Kind)
	}
	if cfg.ModelSource == femRunnerModelTwin || femRunnerGeoKind(cfg.Kind) {
		cfg.KeepModel = "" // (left by a change of the other settings)
	}
	if cfg.KeepModel != "" && !common.FemModelName.MatchString(cfg.KeepModel) {
		return nil, fmt.Errorf("keep as FEM model is a name: letters, digits, _ and -, at most 40")
	}
	switch cfg.ModelSource {
	case femRunnerModelMessage:
	case femRunnerModelNode:
		if cfg.Kind != "viewer" && cfg.Kind != "solve" {
			return nil, fmt.Errorf("a FEM JSON in the node is a model: the type must be viewer or solve")
		}
	case femRunnerModelTwin:
		if cfg.Kind != "viewer" && cfg.Kind != "solve" {
			return nil, fmt.Errorf("a FEM model of the digital twin: the type must be viewer or solve (a list of values of a parameter makes a study)")
		}
		if !common.FemModelName.MatchString(cfg.TwinModel) {
			return nil, fmt.Errorf("choose the FEM model of the digital twin (its tab FEM Models)")
		}
		if cfg.TwinVersion < 0 {
			return nil, fmt.Errorf("twinVersion must be a version of the FEM model, or 0: the last one without errors")
		}
		if cfg.CfdLoads.On {
			return nil, fmt.Errorf("the loads of a wind are put on a model of the message or of the node, not on one of the digital twin")
		}
		if cfg.TwinValues, err = twinValues(settings["twinParameters"]); err != nil {
			return nil, err
		}
	default:
		return nil, fmt.Errorf("modelSource must be %q, %q or %q", femRunnerModelMessage, femRunnerModelNode, femRunnerModelTwin)
	}
	if cfg.MinInterval < 0 {
		return nil, fmt.Errorf("minInterval must be 0 or more seconds")
	}
	if cfg.OnNew != femRunnerOnNewCancel && cfg.OnNew != femRunnerOnNewQueue && cfg.OnNew != femRunnerOnNewSkip {
		return nil, fmt.Errorf("onNew must be %q, %q or %q", femRunnerOnNewCancel, femRunnerOnNewQueue, femRunnerOnNewSkip)
	}
	if cfg.MaxSeconds < 0 {
		return nil, fmt.Errorf("maxSeconds must be 0 (that of the pool) or more")
	}
	if cfg.Fem != "" && !common.FemModelName.MatchString(cfg.Fem) {
		return nil, fmt.Errorf("fem is the name of a FEM model: letters, digits, _ and -, at most 40")
	}
	if cfg.Fem != "" && cfg.Slide == "" {
		return nil, fmt.Errorf("fem is the FEM model of a slide: it needs slide")
	}
	return cfg, nil
}

// twinValues is the JSON object of the values of the parameters in the settings, {name: text}: a text is JSON (25, [10, 20],
// {"dt": 1, "v": […]}) or a placeholder ({{dev2pdb_1.speed|0}}). An empty one is not given: the model has its own.
func twinValues(setting any) (string, error) {
	given, ok := setting.(map[string]any)
	if setting != nil && !ok {
		return "", fmt.Errorf("twinParameters must be an object: the value of each parameter")
	}
	var parts []string
	for _, name := range slices.Sorted(maps.Keys(given)) {
		text, ok := given[name].(string)
		if !ok {
			value, err := json.Marshal(given[name])
			if err != nil {
				return "", err
			}
			text = string(value)
		}
		if text = strings.TrimSpace(text); text == "" {
			continue
		}
		key, _ := json.Marshal(name)
		parts = append(parts, string(key)+": "+text)
	}
	return "{" + strings.Join(parts, ", ") + "}", nil
}

// twinPayload is the payload of a job of the FEM model of the digital twin: the values of the settings, and over them
// those of the message.
func (cfg *femRunnerConfig) twinPayload(settings map[string]any, message any) (map[string]any, error) {
	parameters := maps.Clone(settings)
	if parameters == nil {
		parameters = map[string]any{}
	}
	if payload, ok := message.(map[string]any); ok && payload["parameters"] != nil {
		given, ok := payload["parameters"].(map[string]any)
		if !ok {
			return nil, fmt.Errorf("payload.parameters must be an object: the value of each parameter of the FEM model")
		}
		maps.Copy(parameters, given)
	}
	return map[string]any{"fem_runner_type": cfg.Kind, "parameters": parameters,
		"femModel": map[string]any{"name": cfg.TwinModel, "version": cfg.TwinVersion}}, nil
}

func femRunnerKind(kind string) bool {
	for _, k := range femRunnerKinds {
		if k == kind {
			return true
		}
	}
	return false
}

// femRunnerCancelRequest says whether a message only asks to cancel the node's jobs.
func femRunnerCancelRequest(payload map[string]any) bool {
	cancel, _ := payload["cancel"].(bool)
	return cancel
}

// jsonPayload is a payload as JSON makes it: what a Function node returns may hold Go values (the points of
// fem.Points, typed lists) that the checks below expect as plain maps and lists.
func jsonPayload(payload map[string]any) (map[string]any, error) {
	data, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("the payload is not JSON: %w", err)
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// femRunnerType is the type of the job of a payload: payload.fem_runner_type (payload.kind, its older name), else that
// of the settings.
func (cfg *femRunnerConfig) femRunnerType(payload map[string]any) (string, error) {
	kind := cfg.Kind
	for _, key := range []string{"kind", "fem_runner_type"} {
		if k, ok := payload[key].(string); ok && k != "" {
			kind = k
		}
	}
	if !femRunnerKind(kind) {
		return "", fmt.Errorf("payload.fem_runner_type must be one of %s", strings.Join(femRunnerKinds, ", "))
	}
	return kind, nil
}

// femJobBody is what admin_api takes to submit the job of a message (POST /fem_job/<groupId>), or what is wrong in it.
func (cfg *femRunnerConfig) femJobBody(payload map[string]any, digitalTwinId string, nodeUid string) (map[string]any, error) {
	kind, err := cfg.femRunnerType(payload)
	if err != nil {
		return nil, err
	}
	slide := cfg.Slide
	body := map[string]any{"kind": kind, "digitalTwinId": digitalTwinId, "source": "pipeline", "nodeUid": nodeUid}
	switch kind {
	case "viewer", "solve":
		if cfg.ModelSource == femRunnerModelTwin {
			body["femModel"], body["parameters"] = payload["femModel"], payload["parameters"]
			break
		}
		model, ok := payload["model"].(map[string]any)
		if !ok {
			return nil, fmt.Errorf("a job %s needs payload.model, a FEM model (as fem.Solve takes it)", kind)
		}
		body["model"] = model
		if payload["parameters"] != nil && model["parameters"] != nil {
			body["parameters"] = payload["parameters"]
		}
		if cfg.KeepModel != "" {
			body["keepModel"] = cfg.KeepModel
		}
	case "parametric":
		study, ok := payload["study"].(map[string]any)
		points, okPoints := payload["points"].([]any)
		if !ok || !okPoints || len(points) == 0 {
			return nil, fmt.Errorf("a parametric job needs payload.study and payload.points (fem.Points gives them)")
		}
		body["study"], body["points"] = study, points
	case "reduced":
		cases, ok := payload["cases"].([]any)
		if !ok || len(cases) < 2 {
			return nil, fmt.Errorf("a reduced job needs payload.cases, two at least")
		}
		body["cases"] = cases
	case "flood":
		// built by the node from the terrain of the slide (floodJob)
		flood, ok := payload["flood"].(map[string]any)
		geoSets, okGeo := payload["geo"].(map[string]any)
		if !ok || !okGeo {
			return nil, fmt.Errorf("a flood job needs its model and its geo sets")
		}
		if cfg.Slide == "" {
			return nil, fmt.Errorf("a flood needs the slide of the node: its terrain is a geo set there, and its results go there")
		}
		body["flood"], body["geo"] = flood, geoSets
	case "wind":
		// built by the node from the terrain of the slide (windJob)
		wind, ok := payload["wind"].(map[string]any)
		geoSet, okGeo := payload["geo"].(map[string]any)
		if !ok || !okGeo {
			return nil, fmt.Errorf("a wind job needs its model and its geo set")
		}
		if cfg.Slide == "" {
			return nil, fmt.Errorf("a wind needs the slide of the node: its terrain is a geo set there, and its results go there")
		}
		body["wind"], body["geo"] = wind, geoSet
	case "cfd_wind":
		// built by the node from its buildings (cfdJob)
		model, ok := payload["cfd"].(map[string]any)
		geoSet, okGeo := payload["geo"].(map[string]any)
		if !ok || !okGeo {
			return nil, fmt.Errorf("a cfd_wind job needs its model and its geo set")
		}
		if cfg.Slide == "" {
			return nil, fmt.Errorf("a wind around buildings needs the slide of the node: its results go there")
		}
		body["cfd"], body["geo"] = model, geoSet
		if model["mesh"] != nil {
			// a file for the node (finishMesh), not a geo set of the slide
			slide = ""
		}
	}
	if viewer, ok := payload["viewer"].(map[string]any); ok && kind != "solve" && !femRunnerGeoKind(kind) {
		body["viewer"] = viewer
	}
	// the results of solve are numbers: they come in the end message, not in a slide
	if slide != "" && kind != "solve" {
		body["slide"] = slide
		if cfg.Fem != "" && !femRunnerGeoKind(kind) {
			body["fem"] = cfg.Fem
		}
	}
	if cfg.MaxSeconds > 0 {
		body["maxSeconds"] = cfg.MaxSeconds
	}
	return body, nil
}

// femRunnerJob is what the node keeps of a job that has not ended, in the digital twin's KV: the message that sent it
// (its topic and state go on in the progress and end messages).
type femRunnerJob struct {
	JobId     string         `json:"jobId"`
	Kind      string         `json:"kind"`
	Topic     string         `json:"topic"`
	State     map[string]any `json:"state,omitempty"`
	Submitted string         `json:"submitted"`
	Model     string         `json:"model,omitempty"`  // the FEM model of the digital twin that it calculates
	Mesh      *cfdMeshJob    `json:"mesh,omitempty"`   // a job of the mesh of a wind around buildings
	Action    *actionRef     `json:"action,omitempty"` // the action that sent it: it lasts until the job ends
}

func (j *femRunnerJob) submittedAt() time.Time {
	t, err := time.Parse(time.RFC3339Nano, j.Submitted)
	if err != nil {
		return time.Time{}
	}
	return t
}

// femJobAnswer is what admin_api answers about a job (IFemJobRow), in the fields the node tells.
type femJobAnswer struct {
	Id           string   `json:"id"`
	Kind         string   `json:"kind"`
	State        string   `json:"state"`
	Attempt      int      `json:"attempt"`
	Error        string   `json:"error"`
	CpuSeconds   float64  `json:"cpuSeconds"`
	WallSeconds  float64  `json:"wallSeconds"`
	PeakMemoryMb int      `json:"peakMemoryMb"`
	Files        []string `json:"files"`
	SetName      string   `json:"setName"`
	Warnings     []string `json:"warnings"`
	Slide        string   `json:"slide"`
	Fem          string   `json:"fem"`
	PointsDone   int      `json:"pointsDone"`
	PointsTotal  int      `json:"pointsTotal"`
	SavedToSlide bool     `json:"savedToSlide"`
	SaveError    string   `json:"saveError"`
	Message      string   `json:"message"` // a refusal
	// of a FEM model of the digital twin: its version and the values of its parameters
	FemModelVersion int            `json:"femModelVersion"`
	Parameters      map[string]any `json:"parameters"`
	CreatedAt       string         `json:"createdAt"` // when it was asked for: the date of those values
}

// modelOf is the FEM model of the digital twin of a job: the one of the settings, or that where its model was kept
func (cfg *femRunnerConfig) modelOf(a femJobAnswer) string {
	if cfg.ModelSource == femRunnerModelTwin {
		return cfg.TwinModel
	}
	if a.FemModelVersion > 0 {
		return cfg.KeepModel
	}
	return ""
}

// run is what the messages say of the FEM model that a job calculated.
func (a femJobAnswer) run(model string) map[string]any {
	parameters := a.Parameters
	if parameters == nil {
		parameters = map[string]any{}
	}
	out := map[string]any{"model": model, "version": a.FemModelVersion, "parameters": parameters}
	if a.CreatedAt != "" {
		out["at"] = a.CreatedAt
	}
	return out
}

// settled tells whether admin_api has done all it does at the end of the job: the job ended and, when it names a slide
// and is done, its results were saved there (or could not be).
func (a femJobAnswer) settled() bool {
	if !femRunnerEndStates[a.State] {
		return false
	}
	return a.State != "done" || a.Slide == "" || a.SavedToSlide || a.SaveError != ""
}

// femJobEvent is an event of fem_runner (images/fem_runner/job.go, Event), in the fields the node uses.
type femJobEvent struct {
	JobId       string   `json:"jobId"`
	State       string   `json:"state"`
	Attempt     int      `json:"attempt"`
	CpuSeconds  float64  `json:"cpuSeconds"`
	WallSeconds float64  `json:"wallSeconds"`
	Log         string   `json:"log"`
	Error       string   `json:"error"`
	Files       []string `json:"files"`
	Set         string   `json:"set"`
	Done        int      `json:"done"`
	Total       int      `json:"total"`
	Warnings    []string `json:"warnings"`
}

// acceptedPayload is the message of output 0 for an answer of admin_api to a submission.
func acceptedPayload(status int, answer []byte) map[string]any {
	var job femJobAnswer
	_ = json.Unmarshal(answer, &job)
	if status == 201 && job.Id != "" {
		return map[string]any{"accepted": true, "jobId": job.Id, "fem_runner_type": job.Kind, "state": job.State}
	}
	reason := job.Message
	if reason == "" {
		reason = strings.TrimSpace(string(answer))
		if len(reason) > 300 {
			reason = reason[:300]
		}
	}
	return map[string]any{"accepted": false, "status": status, "error": reason}
}

// progressPayload is the message of output 1 for an event that does not end a job.
func progressPayload(job *femRunnerJob, e femJobEvent) map[string]any {
	p := map[string]any{"jobId": job.JobId, "fem_runner_type": job.Kind, "state": e.State, "attempt": e.Attempt,
		"cpuSeconds": e.CpuSeconds, "wallSeconds": e.WallSeconds}
	if job.Mesh != nil {
		p["mesh"] = true
	}
	if e.Total > 0 {
		p["done"], p["total"] = e.Done, e.Total
	}
	if e.Log != "" {
		p["log"] = e.Log
	}
	if len(e.Warnings) > 0 {
		p["warnings"] = e.Warnings
	}
	return p
}

// endPayload is the message of output 2: the job as admin_api keeps it, and the result when there is one.
func endPayload(job *femRunnerJob, a femJobAnswer, result any) map[string]any {
	p := map[string]any{"jobId": job.JobId, "fem_runner_type": job.Kind, "state": a.State, "attempts": a.Attempt,
		"cpuSeconds": a.CpuSeconds, "wallSeconds": a.WallSeconds, "peakMemoryMB": a.PeakMemoryMb}
	if job.Mesh != nil {
		p["mesh"] = true
	}
	if job.Model != "" {
		p["run"] = a.run(job.Model)
	}
	if a.Error != "" {
		p["error"] = a.Error
	}
	if len(a.Files) > 0 {
		p["files"] = a.Files
	}
	if a.SetName != "" {
		p["set"] = a.SetName
	}
	if len(a.Warnings) > 0 {
		p["warnings"] = a.Warnings
	}
	if a.Slide != "" {
		// whether the results are in the slide: false also when admin_api did not hear the end (then the job comes
		// from the event alone)
		p["slide"], p["fem"], p["savedToSlide"] = a.Slide, a.Fem, a.SavedToSlide
		if a.SaveError != "" {
			p["saveError"] = a.SaveError
		}
	}
	if a.PointsTotal > 0 {
		p["done"], p["total"] = a.PointsDone, a.PointsTotal
	}
	if result != nil {
		p["result"] = result
	}
	return p
}

// resultFile is the file of the results that the end message carries: result.json of solve, rom.json of reduced.
func resultFile(kind, state string, files []string) string {
	if state != "done" {
		return ""
	}
	want := map[string]string{"solve": "result.json", "reduced": "rom.json", "flood": "result.json", "wind": "result.json",
		"cfd_wind": "result.json"}[kind]
	for _, f := range files {
		if want != "" && f == want {
			return f
		}
	}
	return ""
}

// femJobFolder is the folder of a job in the bucket (admin_api femJobService.ts femJobFolder).
func femJobFolder(orgId, groupId string, jobId string) string {
	return fmt.Sprintf("org_data/org_%s/group_%s/femJobs/%s", orgId, groupId, jobId)
}

// femRunnerTemplateState is what the node keeps for its FEM JSON, in the digital twin's KV: the last payload of each
// source, the message of the last values (its topic and state go on in the outputs), and the last job sent.
type femRunnerTemplateState struct {
	Values   map[string]any `json:"values"`
	Topic    string         `json:"topic"`
	State    map[string]any `json:"state,omitempty"`
	LastSent string         `json:"lastSent,omitempty"`
	LastHash string         `json:"lastHash,omitempty"`
	Dirty    bool           `json:"dirty,omitempty"` // values that wait for the minimum interval
}

const (
	femTemplateSend = "send"
	femTemplateSkip = "skip" // the values of the last job
	femTemplateWait = "wait" // within the minimum interval: the clock sends them after it
)

// decide says what to do with a model of the FEM JSON (hash: that of its JSON), and keeps it as sent when it is sent.
func (st *femRunnerTemplateState) decide(hash string, now time.Time, onlyOnChange bool, interval time.Duration) string {
	if onlyOnChange && hash == st.LastHash {
		st.Dirty = false
		return femTemplateSkip
	}
	if last, err := time.Parse(time.RFC3339Nano, st.LastSent); err == nil && interval > 0 && now.Sub(last) < interval {
		st.Dirty = true
		return femTemplateWait
	}
	st.LastSent, st.LastHash, st.Dirty = now.UTC().Format(time.RFC3339Nano), hash, false
	return femTemplateSend
}

// due says whether the clock must send the values that waited.
func (st *femRunnerTemplateState) due(now time.Time, interval time.Duration) bool {
	if !st.Dirty {
		return false
	}
	last, err := time.Parse(time.RFC3339Nano, st.LastSent)
	return err != nil || now.Sub(last) >= interval
}
