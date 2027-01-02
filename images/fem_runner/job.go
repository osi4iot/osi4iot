package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

// JobMessage is a job of the queue, as admin_api publishes it (components/femJob). The input is never in the message:
// it is in the bucket, at Input; the results go under Output.
type JobMessage struct {
	JobId    string `json:"jobId"`
	Kind     string `json:"kind"`
	GroupUid string `json:"groupUid"`
	// the digital twin of the job ("": none), for the subject of its events: who only sees some of them follows theirs
	DigitalTwinId string `json:"digitalTwinId,omitempty"`
	Input         string `json:"input"`  // key of input.json or input.json.zst
	Output        string `json:"output"` // prefix of the results, ending in /
	Limits        struct {
		MaxSeconds  int `json:"maxSeconds,omitempty"`  // 0: that of the pool; never more
		MaxMemoryMB int `json:"maxMemoryMB,omitempty"` // 0: that of the replica; never more
	} `json:"limits"`
	SubmittedAt string `json:"submittedAt,omitempty"`
	// cfd_wind: "" steady, or "les", which may take longer
	Method string `json:"method,omitempty"`
	// cfd_wind: the folder of the cases already calculated of its digital twin (…/cfd_cache/), under which those of the
	// job are at <key>/ (cfd.go)
	Cache string `json:"cache,omitempty"`
	// a FEM model of the digital twin (docs/modelos_fem.md), whose input only names them: the keys of its two files, the
	// mesh and the data, which are not copied for each job
	Model *ModelKeys `json:"model,omitempty"`
	// prepare: the file of a FEM model to read or to mesh (then Model is the earlier one, whose data it keeps)
	Source string `json:"source,omitempty"`
}

// ModelKeys are the files of a version of a FEM model, gzip of JSON. They are modelFiles in the folder of the job.
type ModelKeys struct {
	Mesh string `json:"mesh"`
	Data string `json:"data"`
}

// files are the keys by the name of each file in the folder of the job, as its input has them (modelFiles).
func (m *ModelKeys) files() map[string]string {
	if m == nil {
		return nil
	}
	return map[string]string{"mesh.json.gz": m.Mesh, "data.json.gz": m.Data}
}

// Event is what the replica tells of a job, in the stream FEM_JOB_EVENTS (subject femjob.Group_<uid>.Twin_<id>.Job_<id>): admin_api
// keeps it in the job's row and its usage, the frontend and the FEM job nodes follow it.
//
// States: running (an attempt starts), progress, done, failed, cancelled, timeout (the four that end the job), and
// interrupted or retrying (the attempt ended, the job goes back to the queue). CpuSeconds, WallSeconds and PeakMemoryMB
// are those of the attempt (Attempt, from 1): admin_api adds those of all of them.
type Event struct {
	JobId        string   `json:"jobId"`
	State        string   `json:"state"`
	Attempt      int      `json:"attempt"`
	Replica      string   `json:"replica"`
	Pool         string   `json:"pool"`
	Time         string   `json:"time"`
	CpuSeconds   float64  `json:"cpuSeconds"`
	WallSeconds  float64  `json:"wallSeconds"`
	PeakMemoryMB int      `json:"peakMemoryMB,omitempty"`
	Log          string   `json:"log,omitempty"`       // the last line of the progress
	LinesFrom    int      `json:"linesFrom,omitempty"` // the number of the first of Lines in the log of the attempt
	Lines        []string `json:"lines,omitempty"`     // the new lines of the log (joblog.go)
	Error        string   `json:"error,omitempty"`     // failed, retrying, timeout
	Files        []string `json:"files,omitempty"`     // done: the files of the results, under the job's output
	Set          string   `json:"set,omitempty"`       // done: the folder of the set of results (viewer)
	Warnings     []string `json:"warnings,omitempty"`  // done; progress: those told so far (a wind around buildings)
	ResultBytes  int64    `json:"resultBytes,omitempty"`
	// a study: its models done (solved, or restored from the checkpoints of an earlier attempt) and how many there are
	Done  int `json:"done,omitempty"`
	Total int `json:"total,omitempty"`
	// progress: the share done of the calculation, in %, when it is known (a wind around buildings), and the memory that
	// its processes have now
	Percent  *int `json:"percent,omitempty"`
	MemoryMB int  `json:"memoryMB,omitempty"`
	// a parametric model: the points done so far, as a set of results under the job's folder (progress)
	Partial *Partial `json:"partial,omitempty"`
}

// Partial is a set of results of the points of a parametric model done so far: Folder is under the job's folder
// (partial/000016/), with its manifest.json, model.glb, results.zip, points.json and the folder of the set.
type Partial struct {
	Folder string `json:"folder"`
	Set    string `json:"set"`
	Done   int    `json:"done"`
	Total  int    `json:"total"`
}

const (
	stateRunning     = "running"
	stateProgress    = "progress"
	stateDone        = "done"
	stateFailed      = "failed"
	stateCancelled   = "cancelled"
	stateTimeout     = "timeout"
	stateInterrupted = "interrupted"
	stateRetrying    = "retrying"
)

var (
	jobIdPattern    = regexp.MustCompile(`^fj_[A-Za-z0-9]{8,60}$`)
	groupUidPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	jobKinds        = map[string]bool{"viewer": true, "solve": true, "parametric": true, "reduced": true, "flood": true, "wind": true, cfdKind: true, prepareKind: true}
	// those that take a FEM model of the digital twin: several values of its parameters make a parametric one
	modelKinds      = map[string]bool{"viewer": true, "solve": true, "parametric": true, prepareKind: true}
	studyKinds      = map[string]bool{"parametric": true, "reduced": true}
	modelKeyPattern = regexp.MustCompile(`^group_[A-Za-z0-9-]+/digitalTwin_[A-Za-z0-9-]+/fem/[A-Za-z0-9-]+/(?:mesh|versions|draft)/[0-9a-f]+/(?:old_)?(mesh|data)\.json\.gz$`)
	sourcePattern   = regexp.MustCompile(`^group_[A-Za-z0-9-]+/digitalTwin_[A-Za-z0-9-]+/fem/[A-Za-z0-9-]+/(?:versions|draft)/[0-9a-f]+/source/[A-Za-z0-9_][A-Za-z0-9_.-]*\.(?i:json|zip|glb|step|stp|brep|xao)$`)
	inputNames      = map[string]bool{"input.json": true, "input.json.zst": true}
)

// The causes of a job that stops before its end.
var (
	errCancelled = errors.New("the job was cancelled")
	errTimeout   = errors.New("the job took longer than its limit")
	errShutdown  = errors.New("the replica stopped")
)

// eventSubject is where the events of a job go.
func eventSubject(job *JobMessage) string {
	twin := job.DigitalTwinId
	if twin == "" {
		twin = "none"
	}
	return "femjob.Group_" + job.GroupUid + ".Twin_" + twin + ".Job_" + job.JobId
}

// sourceName is the file of a job prepare in its folder, as its input has it (prepare.source).
func (j *JobMessage) sourceName() string { return "source" + strings.ToLower(path.Ext(j.Source)) }

// check says what is wrong with a job: it is taken out of the queue.
func (j *JobMessage) check() error {
	if !jobIdPattern.MatchString(j.JobId) {
		return fmt.Errorf("jobId %q is not valid", j.JobId)
	}
	if !groupUidPattern.MatchString(j.GroupUid) {
		return fmt.Errorf("groupUid %q is not valid", j.GroupUid)
	}
	if j.DigitalTwinId != "" && !groupUidPattern.MatchString(j.DigitalTwinId) {
		return fmt.Errorf("digitalTwinId %q is not valid", j.DigitalTwinId)
	}
	if !jobKinds[j.Kind] {
		return fmt.Errorf("the kind %q is not calculated by fem_runner", j.Kind)
	}
	// the files of a job are in its own folder, femJobs/<jobId>/, of an organization: nothing else is read or written
	folder := "/femJobs/" + j.JobId + "/"
	if !strings.HasPrefix(j.Output, "org_data/") || !strings.HasSuffix(j.Output, folder+"out/") || strings.Contains(j.Output, "..") {
		return fmt.Errorf("output %q is not the folder of the job", j.Output)
	}
	dir, name := path.Split(j.Input)
	if dir != strings.TrimSuffix(j.Output, "out/") || !inputNames[name] {
		return fmt.Errorf("input %q is not the input of the job", j.Input)
	}
	if j.Method != "" && (j.Kind != cfdKind || j.Method != lesMethod) {
		return fmt.Errorf("the method %q is not of a job %s", j.Method, j.Kind)
	}
	if j.Limits.MaxSeconds < 0 || j.Limits.MaxMemoryMB < 0 {
		return errors.New("the limits cannot be negative")
	}
	for name, key := range j.Model.files() {
		// in the same organization, the files of a FEM model
		org := strings.SplitAfterN(j.Output, "/", 3)
		file := modelKeyPattern.FindStringSubmatch(strings.TrimPrefix(key, org[0]+org[1]))
		if !modelKinds[j.Kind] || file == nil || file[1]+".json.gz" != name {
			return fmt.Errorf("%q is not the %s of a FEM model of the organization", key, name)
		}
	}
	if j.Source != "" {
		org := strings.SplitAfterN(j.Output, "/", 3)
		if key, ok := strings.CutPrefix(j.Source, org[0]+org[1]); j.Kind != prepareKind || !ok || !sourcePattern.MatchString(key) {
			return fmt.Errorf("%q is not the file of a FEM model of the organization", j.Source)
		}
	}
	if j.Kind == prepareKind && j.Source == "" && j.Model == nil {
		return errors.New("there is no file nor model to prepare")
	}
	if j.Cache != "" {
		// in the same organization, a folder cfd_cache/
		org := strings.SplitAfterN(j.Output, "/", 3)
		if j.Kind != cfdKind || !strings.HasPrefix(j.Cache, org[0]+org[1]) || !strings.HasSuffix(j.Cache, "/cfd_cache/") || strings.Contains(j.Cache, "..") || strings.Contains(j.Cache, "//") {
			return fmt.Errorf("cache %q is not the folder of the cases of CFD of the organization", j.Cache)
		}
	}
	return nil
}

// storage is the bucket.
type storage interface {
	Download(ctx context.Context, key, path string) error
	Upload(ctx context.Context, path, key string) error
	List(ctx context.Context, prefix string) ([]string, error)
	Get(ctx context.Context, key string) (data []byte, found bool, err error)
	Put(ctx context.Context, key string, data []byte) error
}

// folder is the job's own folder in the bucket, femJobs/<jobId>/.
func (j *JobMessage) folder() string { return strings.TrimSuffix(j.Output, "out/") }

// attempts is how many times a job may be tried.
func (j *JobMessage) attempts() int {
	if studyKinds[j.Kind] {
		return maxStudyAttempts
	}
	return maxAttempts
}

// Runner is a replica: it calculates one job at a time.
type Runner struct {
	cfg   *Config
	nc    *nats.Conn
	js    jetstream.JetStream
	store storage
	log   *slog.Logger

	mu      sync.Mutex
	current string                  // the job being calculated
	cancel  context.CancelCauseFunc // stops it
	since   time.Time               // when current changed
	changed chan struct{}           // current changed: announce it (announce.go)
}

func NewRunner(cfg *Config, nc *nats.Conn, store storage, log *slog.Logger) (*Runner, error) {
	js, err := jetstream.New(nc)
	if err != nil {
		return nil, err
	}
	return &Runner{cfg: cfg, nc: nc, js: js, store: store, log: log, since: time.Now().UTC(), changed: make(chan struct{}, 1)}, nil
}

// setup makes the stream of the jobs and the consumer of the pool.
func (r *Runner) setup(ctx context.Context) (jetstream.Consumer, error) {
	_, err := r.js.CreateOrUpdateStream(ctx, jetstream.StreamConfig{
		Name:        jobsStream,
		Description: "The FEM jobs that wait for a replica of fem_runner (docs/fem_runner.md)",
		Subjects:    []string{jobsSubjects},
		Retention:   jetstream.WorkQueuePolicy,
		Storage:     jetstream.FileStorage,
		Replicas:    r.cfg.NumStreamReplicas,
		MaxAge:      jobsMaxAge,
		MaxMsgSize:  1 << 20,
	})
	if err != nil {
		return nil, fmt.Errorf("the stream %s: %w", jobsStream, err)
	}
	cons, err := r.js.CreateOrUpdateConsumer(ctx, jobsStream, jetstream.ConsumerConfig{
		Durable:       r.cfg.consumerName(),
		Description:   "The replicas of fem_runner of the pool " + r.cfg.poolLabel(),
		FilterSubject: r.cfg.poolSubject(),
		AckPolicy:     jetstream.AckExplicitPolicy,
		AckWait:       r.cfg.Timing.AckWait,
		MaxDeliver:    consumerMaxRetry,
		MaxAckPending: 10_000, // each replica takes one at a time: this only bounds them all
		DeliverPolicy: jetstream.DeliverAllPolicy,
	})
	if err != nil {
		return nil, fmt.Errorf("the consumer %s: %w", r.cfg.consumerName(), err)
	}
	return cons, nil
}

// Run takes jobs until ctx ends. A job being calculated then is stopped and goes back to the queue.
func (r *Runner) Run(ctx context.Context) error {
	cons, err := r.setup(ctx)
	if err != nil {
		return err
	}
	sub, err := r.nc.Subscribe(cancelSubject+"*", func(m *nats.Msg) {
		r.cancelJob(strings.TrimPrefix(m.Subject, cancelSubject))
	})
	if err != nil {
		return err
	}
	defer sub.Unsubscribe()
	announced := make(chan struct{})
	go func() {
		defer close(announced)
		r.announce(ctx)
	}()
	defer func() { <-announced }()
	r.log.Info("Waiting for FEM jobs", "pool", r.cfg.poolLabel(), "subject", r.cfg.poolSubject(),
		"maxSeconds", r.cfg.MaxSeconds, "maxSecondsCfd", r.cfg.MaxSecondsCFD, "maxSecondsLes", r.cfg.MaxSecondsLES, "maxMemoryMB", r.cfg.MaxMemoryMB)
	for ctx.Err() == nil {
		batch, err := cons.Fetch(1, jetstream.FetchMaxWait(r.cfg.Timing.Fetch))
		if err != nil {
			if ctx.Err() == nil {
				r.log.Warn("Error asking for a job", "error", err)
				sleep(ctx, 2*time.Second)
			}
			continue
		}
		for msg := range batch.Messages() {
			r.handle(ctx, msg)
		}
		if err := batch.Error(); err != nil && !errors.Is(err, nats.ErrTimeout) && ctx.Err() == nil {
			r.log.Warn("Error asking for a job", "error", err)
		}
	}
	return nil
}

func sleep(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(d):
	}
}

func (r *Runner) cancelJob(jobId string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.current == jobId && r.cancel != nil {
		r.log.Info("Cancelling the job", "job", jobId)
		r.cancel(errCancelled)
	}
}

// handle calculates a job of the queue and acknowledges it as it ended.
func (r *Runner) handle(ctx context.Context, msg jetstream.Msg) {
	var job JobMessage
	if err := json.Unmarshal(msg.Data(), &job); err == nil {
		err = job.check()
		if err != nil {
			r.log.Error("A job that is not valid is taken out of the queue", "error", err, "subject", msg.Subject())
			if jobIdPattern.MatchString(job.JobId) && groupUidPattern.MatchString(job.GroupUid) {
				r.publish(job, Event{State: stateFailed, Attempt: 1, Error: "the job is not valid: " + err.Error()})
			}
			_ = msg.Term()
			return
		}
	} else {
		r.log.Error("A job that is not JSON is taken out of the queue", "error", err, "subject", msg.Subject())
		_ = msg.Term()
		return
	}
	attempt := 1
	if meta, err := msg.Metadata(); err == nil {
		attempt = int(meta.NumDelivered)
	}
	log := r.log.With("job", job.JobId, "kind", job.Kind, "attempt", attempt)
	if attempt > job.attempts() {
		log.Error("The job was tried too many times")
		r.publish(job, Event{State: stateFailed, Attempt: attempt,
			Error: fmt.Sprintf("the job was tried %d times without ending: the replicas stopped while calculating it", job.attempts())})
		_ = msg.Term()
		return
	}

	jobCtx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	maxSeconds := r.cfg.maxSecondsOf(job.Kind, job.Method)
	if s := job.Limits.MaxSeconds; s > 0 && s < maxSeconds {
		maxSeconds = s
	}
	jobCtx, cancelTimeout := context.WithTimeoutCause(jobCtx, time.Duration(maxSeconds)*time.Second, errTimeout)
	defer cancelTimeout()
	r.setCurrent(job.JobId, cancel)
	defer r.setCurrent("", nil)
	// the replica that stops stops the job, which goes back to the queue
	stopWatch := context.AfterFunc(ctx, func() { cancel(errShutdown) })
	defer stopWatch()
	// JetStream gives the job to another replica if this one says nothing in AckWait
	beat := time.NewTicker(r.cfg.Timing.Heartbeat)
	defer beat.Stop()
	go func() {
		for {
			select {
			case <-jobCtx.Done():
				return
			case <-beat.C:
				if err := msg.InProgress(); err != nil {
					log.Warn("The queue was not told that the job goes on", "error", err)
				}
			}
		}
	}()

	log.Info("Calculating a job")
	r.publish(job, Event{State: stateRunning, Attempt: attempt})
	dir := filepath.Join(r.cfg.WorkDir, job.JobId)
	defer os.RemoveAll(dir)
	res := r.attempt(jobCtx, dir, job, attempt)
	ev := Event{Attempt: attempt, CpuSeconds: res.cpuSeconds, WallSeconds: res.wallSeconds, PeakMemoryMB: max(res.peakMemoryMB, res.treeMemoryMB), Log: res.lastLog,
		Done: res.points.done, Total: res.points.total}
	// the end of the log: what does not fit in the event that tells the end goes before it
	for {
		ev.LinesFrom, ev.Lines = res.log.next()
		if len(ev.Lines) == len(res.log.lines) {
			break
		}
		part := ev
		part.State = stateProgress
		r.publish(job, part)
		res.log.told(len(ev.Lines))
	}

	cause := context.Cause(jobCtx)
	switch {
	case res.done != nil && res.err == nil:
		ev.State = stateDone
		ev.Files, ev.Set, ev.Warnings, ev.ResultBytes = res.done.Files, res.done.Set, res.done.Warnings, res.resultBytes
		r.publish(job, ev)
		_ = msg.Ack()
		log.Info("The job is done", "cpuSeconds", ev.CpuSeconds, "wallSeconds", ev.WallSeconds, "files", len(ev.Files))
	case errors.Is(cause, errCancelled):
		ev.State = stateCancelled
		r.publish(job, ev)
		_ = msg.Term()
		log.Info("The job was cancelled")
	case errors.Is(cause, errTimeout):
		ev.State, ev.Error = stateTimeout, fmt.Sprintf("the job took longer than %s, the limit of the jobs %s in the pool %s", time.Duration(maxSeconds)*time.Second, job.Kind, r.cfg.poolLabel())
		r.publish(job, ev)
		_ = msg.Term()
		log.Info("The job took too long")
	case errors.Is(cause, errShutdown):
		ev.State = stateInterrupted
		r.publish(job, ev)
		// at once to another replica
		_ = msg.Nak()
		log.Info("The job goes back to the queue: the replica stops")
	case res.modelError:
		ev.State, ev.Error = stateFailed, res.errorText()
		r.publish(job, ev)
		_ = msg.Term()
		log.Info("The model of the job has no solution", "error", ev.Error)
	case res.stalled:
		ev.State, ev.Error = stateFailed, res.errorText()
		r.publish(job, ev)
		_ = msg.Term()
		log.Error("The study makes no progress", "error", ev.Error)
	case attempt < job.attempts():
		ev.State, ev.Error = stateRetrying, res.errorText()
		r.publish(job, ev)
		_ = msg.NakWithDelay(r.cfg.Timing.RetryDelay)
		log.Warn("The job failed: it is tried again", "error", ev.Error)
	default:
		ev.State, ev.Error = stateFailed, res.errorText()
		r.publish(job, ev)
		_ = msg.Term()
		log.Error("The job failed", "error", ev.Error)
	}
}

// attemptResult is how an attempt ended.
type attemptResult struct {
	done         *doneEvent
	err          error // of the replica or the process
	modelError   bool  // the model is wrong or has no solution (status 1)
	stalled      bool  // a study tried maxStalled times in a row without a new point
	failure      string
	points       pointCount
	lastLog      string
	log          jobLog // what was not told yet
	cpuSeconds   float64
	wallSeconds  float64
	peakMemoryMB int
	treeMemoryMB int // the most that its processes had together, by the samples of the progress
	percent      *int
	resultBytes  int64
	warnings     []string // told while it calculated
}

func (a *attemptResult) errorText() string {
	switch {
	case a.failure != "":
		return a.failure
	case a.err != nil:
		return a.err.Error()
	}
	return "the calculation ended without results"
}

// attempt downloads the input, calculates and uploads the results.
func (r *Runner) attempt(ctx context.Context, dir string, job JobMessage, attempt int) attemptResult {
	if err := os.RemoveAll(dir); err != nil {
		return attemptResult{err: err}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return attemptResult{err: err}
	}
	if err := r.store.Download(ctx, job.Input, filepath.Join(dir, path.Base(job.Input))); err != nil {
		return attemptResult{err: fmt.Errorf("the input of the job could not be read: %w", err)}
	}
	for name, key := range job.Model.files() {
		if err := r.store.Download(ctx, key, filepath.Join(dir, name)); err != nil {
			return attemptResult{err: fmt.Errorf("the FEM model of the job could not be read: %w", err)}
		}
	}
	if job.Source != "" {
		if err := r.store.Download(ctx, job.Source, filepath.Join(dir, job.sourceName())); err != nil {
			return attemptResult{err: fmt.Errorf("the file of the FEM model could not be read: %w", err)}
		}
	}
	var up *uploader
	if studyKinds[job.Kind] {
		res, ok := r.resume(ctx, dir, job, attempt)
		if !ok {
			return res
		}
		up = newUploader(r, job, attempt)
		defer up.close()
	}
	if job.Kind == cfdKind && job.Cache != "" {
		key, res, ok := r.bringCases(ctx, dir, job)
		if !ok {
			return res
		}
		up = newUploader(r, job, attempt)
		up.cases = job.Cache + key + "/"
		defer up.close()
	}
	maxMemoryMB := r.cfg.MaxMemoryMB
	if m := job.Limits.MaxMemoryMB; m > 0 && m < maxMemoryMB {
		maxMemoryMB = m
	}
	res := r.calculate(ctx, dir, maxMemoryMB, up, func(p progress) bool {
		return r.publish(job, Event{State: stateProgress, Attempt: attempt, CpuSeconds: p.cpuSeconds, WallSeconds: p.wallSeconds, Log: p.lastLog,
			LinesFrom: p.linesFrom, Lines: p.lines, Done: p.points.done, Total: p.points.total, Warnings: p.warnings,
			Percent: p.percent, MemoryMB: p.memoryMB, PeakMemoryMB: p.peakMemoryMB})
	})
	if up != nil {
		up.close() // the checkpoints and the partial sets, uploaded before the end is told
	}
	if res.done == nil || res.err != nil {
		return res
	}
	// the results, file by file, under the job's output
	out := filepath.Join(dir, "out")
	for _, name := range res.done.Files {
		local := filepath.Join(out, filepath.FromSlash(name))
		if !filepath.IsLocal(name) {
			res.err = fmt.Errorf("a file of the results out of its folder: %q", name)
			return res
		}
		info, err := os.Stat(local)
		if err != nil {
			res.err = err
			return res
		}
		if err := r.store.Upload(ctx, local, job.Output+name); err != nil {
			res.err = fmt.Errorf("the results could not be saved: %w", err)
			return res
		}
		res.resultBytes += info.Size()
	}
	return res
}

// publish tells an event of the job, trying again for a while, and whether it could: admin_api counts the usage with them.
func (r *Runner) publish(job JobMessage, ev Event) bool {
	ev.JobId, ev.Replica, ev.Pool = job.JobId, r.cfg.Replica, r.cfg.poolLabel()
	ev.Time = time.Now().UTC().Format(time.RFC3339Nano)
	data, err := json.Marshal(ev)
	if err != nil {
		r.log.Error("An event could not be written", "error", err)
		return false
	}
	subject := eventSubject(&job)
	tries := 6
	if ev.State == stateProgress {
		tries = 1 // the next one says more
	}
	for i := range tries {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_, err = r.js.Publish(ctx, subject, data)
		cancel()
		if err == nil {
			return true
		}
		time.Sleep(time.Duration(1<<i) * 500 * time.Millisecond)
	}
	r.log.Error("An event of a job could not be told", "job", job.JobId, "state", ev.State, "error", err)
	return false
}

// removeLeft empties the folder of the jobs: what a replica that stopped left.
func removeLeft(dir string) error {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return os.MkdirAll(dir, 0o700)
	}
	if err != nil {
		return err
	}
	for _, e := range entries {
		if err := os.RemoveAll(filepath.Join(dir, e.Name())); err != nil {
			return err
		}
	}
	return nil
}
