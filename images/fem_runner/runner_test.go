package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nats-io/nats-server/v2/server"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

// The process of a job is this binary, which plays femgo job when FEM_RUNNER_FAKE_FEMGO is set: what it does is the
// "fake" of the model in its input.
func TestMain(m *testing.M) {
	if os.Getenv("FEM_RUNNER_FAKE_FEMGO") == "1" {
		os.Exit(fakeFemgo(os.Args[1:]))
	}
	os.Exit(m.Run())
}

func fakeFemgo(args []string) int {
	dir := args[len(args)-1]
	if slices.Contains(args, "-key") {
		fmt.Println(`{"event": "key", "key": "0123456789abcdef"}`)
		return 0
	}
	data, err := os.ReadFile(filepath.Join(dir, "input.json"))
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	var in struct {
		Model struct {
			Fake       string `json:"fake"`
			Seconds    int    `json:"seconds"`
			Points     int    `json:"points"`     // study: how many
			CrashAfter int    `json:"crashAfter"` // study: it breaks after solving these in an attempt
		} `json:"model"`
	}
	json.Unmarshal(data, &in)
	say := func(e map[string]any) {
		line, _ := json.Marshal(e)
		fmt.Println(string(line))
	}
	done := func() int {
		out := filepath.Join(dir, "out")
		os.MkdirAll(filepath.Join(out, "set_1"), 0o755)
		os.WriteFile(filepath.Join(out, "manifest.json"), []byte(`{}`), 0o644)
		os.WriteFile(filepath.Join(out, "set_1", "steps.parquet"), []byte("parquet"), 0o644)
		say(map[string]any{"event": "done", "files": []string{"manifest.json", "set_1/steps.parquet"}, "set": "set_1", "warnings": []string{"a warning"}})
		return 0
	}
	switch in.Model.Fake {
	case "kept":
		// a model kept in two files, beside the input
		for _, name := range []string{"mesh.json.gz", "data.json.gz"} {
			if data, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(data) != name {
				fmt.Fprintln(os.Stderr, name, string(data), err)
				return 2
			}
		}
		return done()
	case "done":
		say(map[string]any{"event": "log", "text": "12 equations"})
		return done()
	case "fail":
		say(map[string]any{"event": "failed", "error": "the structure is a mechanism", "model": true})
		return 1
	case "crash":
		fmt.Fprintln(os.Stderr, "panic: out of range")
		return 2
	case "study":
		return fakeStudy(dir, in.Model.Points, in.Model.CrashAfter, say, done)
	case "cfd":
		return fakeCfd(dir, in.Model.CrashAfter, say, done)
	case "stuck":
		os.MkdirAll(filepath.Join(dir, "points"), 0o755)
		fmt.Fprintln(os.Stderr, "killed while solving the first point left")
		return 2
	case "memory":
		big := make([]byte, 300<<20)
		for i := range big {
			big[i] = 1
		}
		time.Sleep(20 * time.Second)
		fmt.Fprintln(os.Stderr, len(big), big[len(big)/2]) // in use until here
		return done()
	case "slow", "sleep":
		end := time.Now().Add(time.Duration(in.Model.Seconds) * time.Second)
		for i := 0; time.Now().Before(end); i++ {
			say(map[string]any{"event": "log", "text": fmt.Sprintf("step %d", i)})
			time.Sleep(20 * time.Millisecond)
		}
		if in.Model.Fake == "slow" {
			return done()
		}
		return 2
	}
	return 2
}

// fakeStudy solves the points without a checkpoint in points/, a checkpoint each, writes a partial set when the points
// double (from 2) and breaks after crashAfter points (0 never).
func fakeStudy(dir string, total, crashAfter int, say func(map[string]any), done func() int) int {
	points := filepath.Join(dir, "points")
	os.MkdirAll(points, 0o755)
	have := map[int]bool{}
	entries, _ := os.ReadDir(points)
	for _, e := range entries {
		var i int
		if _, err := fmt.Sscanf(e.Name(), "%06d.ckpt", &i); err == nil {
			have[i] = true
		}
	}
	say(map[string]any{"event": "restored", "done": len(have), "total": total, "refused": 0})
	solved, written := 0, 1
	for i := range total {
		if have[i] {
			continue
		}
		if crashAfter > 0 && solved == crashAfter {
			fmt.Fprintln(os.Stderr, "the node went down")
			return 2
		}
		time.Sleep(10 * time.Millisecond)
		name := fmt.Sprintf("%06d.ckpt", i)
		os.WriteFile(filepath.Join(points, name), []byte(fmt.Sprintf("point %d", i)), 0o644)
		have[i] = true
		solved++
		say(map[string]any{"event": "point", "index": i, "file": "points/" + name, "done": len(have), "total": total})
		if n := len(have); n >= 2*written && n < total {
			written = n
			folder := fmt.Sprintf("partial/%06d", n)
			os.MkdirAll(filepath.Join(dir, folder, "set_p"), 0o755)
			os.WriteFile(filepath.Join(dir, folder, "manifest.json"), []byte(`{}`), 0o644)
			os.WriteFile(filepath.Join(dir, folder, "set_p", "steps.parquet"), []byte("parquet"), 0o644)
			say(map[string]any{"event": "partial", "folder": folder, "files": []string{"manifest.json", "set_p/steps.parquet"}, "set": "set_p", "done": n, "total": total})
		}
	}
	return done()
}

// fakeCfd calculates the four cases of a job cfd_wind that are not in cache/, telling each, and breaks after crashAfter
// cases (0 never)
func fakeCfd(dir string, crashAfter int, say func(map[string]any), done func() int) int {
	cache := filepath.Join(dir, "cache")
	os.MkdirAll(cache, 0o755)
	say(map[string]any{"event": "warning", "text": "the mesh reached the most cells"})
	say(map[string]any{"event": "progress", "percent": 37})
	time.Sleep(200 * time.Millisecond) // told while it calculates
	solved := 0
	for k, d := range []string{"000.0", "090.0", "180.0", "270.0"} {
		name := "case_" + d + ".bin"
		if _, err := os.Stat(filepath.Join(cache, name)); err == nil {
			continue
		}
		if crashAfter > 0 && solved == crashAfter {
			fmt.Fprintln(os.Stderr, "the node went down")
			return 2
		}
		os.WriteFile(filepath.Join(cache, name), []byte("case "+d), 0o644)
		solved++
		say(map[string]any{"event": "case", "file": "cache/" + name, "done": k + 1, "total": 4})
	}
	say(map[string]any{"event": "log", "text": fmt.Sprintf("%d cases calculated", solved)})
	return done()
}

// memStore is a bucket in memory.
type memStore struct {
	mu      sync.Mutex
	objects map[string][]byte
}

func (s *memStore) Download(_ context.Context, key, path string) error {
	s.mu.Lock()
	data, ok := s.objects[key]
	s.mu.Unlock()
	if !ok {
		return fmt.Errorf("NoSuchKey: %s", key)
	}
	return os.WriteFile(path, data, 0o600)
}

func (s *memStore) Upload(_ context.Context, path, key string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.objects[key] = data
	return nil
}

func (s *memStore) List(_ context.Context, prefix string) ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var keys []string
	for k := range s.objects {
		if strings.HasPrefix(k, prefix) {
			keys = append(keys, k)
		}
	}
	slices.Sort(keys)
	return keys, nil
}

func (s *memStore) Get(_ context.Context, key string) ([]byte, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, ok := s.objects[key]
	return data, ok, nil
}

func (s *memStore) Put(_ context.Context, key string, data []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.objects[key] = data
	return nil
}

func (s *memStore) has(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.objects[key]
	return ok
}

type testBed struct {
	t         *testing.T
	nc        *nats.Conn
	runnerURL string // the replicas connect with their own user, when it has permissions
	js        jetstream.JetStream
	store     *memStore
	memoryMB  int // that of the replicas (0: the machine's)
	mu        sync.Mutex
	events    []Event
}

func newTestBed(t *testing.T) *testBed {
	return newTestBedWith(t, nil)
}

// newTestBedWith: the replicas connect as a user with these permissions (nil: all of them)
func newTestBedWith(t *testing.T, runner *server.Permissions) *testBed {
	t.Helper()
	t.Setenv("FEM_RUNNER_FAKE_FEMGO", "1")
	opts := &server.Options{Host: "127.0.0.1", Port: -1, JetStream: true, StoreDir: t.TempDir(), NoLog: true, NoSigs: true}
	if runner != nil {
		opts.Users = []*server.User{{Username: "admin", Password: "admin"}, {Username: "runner", Password: "runner", Permissions: runner}}
	}
	s, err := server.NewServer(opts)
	if err != nil {
		t.Fatal(err)
	}
	go s.Start()
	if !s.ReadyForConnections(5 * time.Second) {
		t.Fatal("NATS did not start")
	}
	t.Cleanup(s.Shutdown)
	var auth []nats.Option
	runnerURL := ""
	if runner != nil {
		auth = append(auth, nats.UserInfo("admin", "admin"))
		runnerURL = strings.Replace(s.ClientURL(), "nats://", "nats://runner:runner@", 1)
	}
	nc, err := nats.Connect(s.ClientURL(), auth...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(nc.Close)
	js, err := jetstream.New(nc)
	if err != nil {
		t.Fatal(err)
	}
	// the stream of the events, as admin_api makes it
	if _, err := js.CreateStream(context.Background(), jetstream.StreamConfig{Name: eventsStream, Subjects: []string{"femjob.>"}}); err != nil {
		t.Fatal(err)
	}
	b := &testBed{t: t, nc: nc, js: js, store: &memStore{objects: map[string][]byte{}}, runnerURL: runnerURL}
	if _, err := nc.Subscribe("femjob.>", func(m *nats.Msg) {
		var e Event
		if err := json.Unmarshal(m.Data, &e); err != nil {
			t.Errorf("an event that is not JSON: %s", m.Data)
		}
		if want := "femjob.Group_g1.Twin_none.Job_" + e.JobId; m.Subject != want {
			t.Errorf("an event in %s, not %s", m.Subject, want)
		}
		b.mu.Lock()
		b.events = append(b.events, e)
		b.mu.Unlock()
	}); err != nil {
		t.Fatal(err)
	}
	return b
}

// runner starts a replica of the pool ("" shared); stop stops it and waits for it.
func (b *testBed) runner(pool string) (stop func()) {
	b.t.Helper()
	cfg := &Config{
		NATS:    NATSConfig{ServersUrl: []string{b.nc.ConnectedUrl()}},
		AwsS3:   AwsS3Config{Bucket: "test"},
		Pool:    pool,
		WorkDir: b.t.TempDir(),
		Femgo:   os.Args[0],
		Replica: "replica-" + pool,
		Timing: timingConfig{AckWait: 2 * time.Second, Heartbeat: 300 * time.Millisecond, Progress: 50 * time.Millisecond,
			StopGrace: 2 * time.Second, RetryDelay: 50 * time.Millisecond, Fetch: 200 * time.Millisecond},
	}
	if err := cfg.complete(); err != nil {
		b.t.Fatal(err)
	}
	if b.memoryMB > 0 {
		cfg.MemoryMB = b.memoryMB
	}
	nc := b.nc
	if b.runnerURL != "" {
		var err error
		if nc, err = nats.Connect(b.runnerURL); err != nil {
			b.t.Fatal(err)
		}
		b.t.Cleanup(nc.Close)
	}
	r, err := NewRunner(cfg, nc, b.store, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		b.t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		if err := r.Run(ctx); err != nil {
			b.t.Error(err)
		}
	}()
	// the consumer exists before the test sends jobs
	b.waitFor(func() bool {
		_, err := b.js.Consumer(context.Background(), jobsStream, cfg.consumerName())
		return err == nil
	}, "the consumer of the pool")
	stopped := false
	stop = func() {
		if !stopped {
			stopped = true
			cancel()
			<-ended
		}
	}
	b.t.Cleanup(stop)
	return stop
}

var jobCount int

// submit leaves a job's input in the bucket and publishes it, as admin_api does; it returns its id.
func (b *testBed) submit(subject string, model string, change func(*JobMessage)) string {
	b.t.Helper()
	jobCount++
	id := fmt.Sprintf("fj_test%08d", jobCount)
	folder := "org_data/org_1/group_2/femJobs/" + id + "/"
	job := JobMessage{JobId: id, Kind: "solve", GroupUid: "g1", Input: folder + "input.json", Output: folder + "out/"}
	if change != nil {
		change(&job)
	}
	b.store.mu.Lock()
	b.store.objects[folder+"input.json"] = []byte(`{"kind": "solve", "model": ` + model + `}`)
	b.store.mu.Unlock()
	data, _ := json.Marshal(job)
	if _, err := b.js.Publish(context.Background(), subject, data); err != nil {
		b.t.Fatal(err)
	}
	return id
}

func (b *testBed) waitFor(cond func() bool, what string) {
	b.t.Helper()
	end := time.Now().Add(15 * time.Second)
	for !cond() {
		if time.Now().After(end) {
			b.t.Fatalf("%s did not happen", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// states are the states told of a job, in order, without the progress.
func (b *testBed) states(id string) []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	var out []string
	for _, e := range b.events {
		if e.JobId == id && e.State != stateProgress {
			out = append(out, e.State)
		}
	}
	return out
}

func (b *testBed) last(id string) Event {
	b.mu.Lock()
	defer b.mu.Unlock()
	for i := len(b.events) - 1; i >= 0; i-- {
		if b.events[i].JobId == id && b.events[i].State != stateProgress {
			return b.events[i]
		}
	}
	return Event{}
}

func (b *testBed) ends(id string, state string) Event {
	b.t.Helper()
	b.waitFor(func() bool { return b.last(id).State == state }, "the state "+state+" of "+id)
	return b.last(id)
}

// queued is the number of jobs in the stream.
func (b *testBed) queued() uint64 {
	b.t.Helper()
	s, err := b.js.Stream(context.Background(), jobsStream)
	if err != nil {
		b.t.Fatal(err)
	}
	info, err := s.Info(context.Background())
	if err != nil {
		b.t.Fatal(err)
	}
	return info.State.Msgs
}

func TestJobDone(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "done"}`, nil)
	e := b.ends(id, stateDone)
	if got := b.states(id); strings.Join(got, " ") != "running done" {
		t.Errorf("states %v", got)
	}
	folder := "org_data/org_1/group_2/femJobs/" + id + "/out/"
	if !b.store.has(folder+"manifest.json") || !b.store.has(folder+"set_1/steps.parquet") {
		t.Errorf("the results are not in the bucket: %v", b.store.objects)
	}
	if e.Set != "set_1" || len(e.Files) != 2 || e.ResultBytes != 9 || e.Attempt != 1 || e.Pool != "shared" || e.Log != "12 equations" ||
		len(e.Warnings) != 1 || e.Replica != "replica-" {
		t.Errorf("the event %+v", e)
	}
	b.waitFor(func() bool { return b.queued() == 0 }, "the job leaving the queue")
}

// The two files of a FEM model of the digital twin come to the folder of the job.
func TestJobOfAKeptModel(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	const model = "org_data/org_1/group_2/digitalTwin_3/fem/0197-ab/"
	keys := ModelKeys{Mesh: model + "mesh/0123456789abcdef/mesh.json.gz", Data: model + "versions/12/data.json.gz"}
	b.store.mu.Lock()
	b.store.objects[keys.Mesh], b.store.objects[keys.Data] = []byte("mesh.json.gz"), []byte("data.json.gz")
	b.store.mu.Unlock()
	b.ends(b.submit("femjobs.shared.org_1", `{"fake": "kept"}`, func(j *JobMessage) { j.Model = &keys }), stateDone)
	gone := ModelKeys{Mesh: keys.Mesh, Data: model + "versions/13/data.json.gz"}
	if e := b.ends(b.submit("femjobs.shared.org_1", `{"fake": "kept"}`, func(j *JobMessage) { j.Model = &gone }), stateFailed); !strings.Contains(e.Error, "FEM model") {
		t.Errorf("the event %+v", e)
	}
}

func TestJobModelFails(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "fail"}`, nil)
	e := b.ends(id, stateFailed)
	if e.Error != "the structure is a mechanism" || e.Attempt != 1 {
		t.Errorf("the event %+v", e)
	}
	b.waitFor(func() bool { return b.queued() == 0 }, "the job leaving the queue")
	time.Sleep(300 * time.Millisecond)
	if got := b.states(id); strings.Join(got, " ") != "running failed" {
		t.Errorf("tried again: %v", got)
	}
}

// A process that takes the memory of the replica is stopped, with the reason, and not tried again.
func TestJobExhaustsTheMemory(t *testing.T) {
	b := newTestBed(t)
	b.memoryMB = 200
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "memory"}`, nil)
	e := b.ends(id, stateFailed)
	if !strings.Contains(e.Error, "needs more memory than its replica has") || !strings.Contains(e.Error, "of 200 MB") || e.Attempt != 1 {
		t.Errorf("the event %+v", e)
	}
	b.waitFor(func() bool { return b.queued() == 0 }, "the job leaving the queue")
}

func TestJobCrashesIsTriedAgain(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "crash"}`, nil)
	e := b.ends(id, stateFailed)
	want := "running retrying running retrying running retrying running retrying running failed"
	if got := strings.Join(b.states(id), " "); got != want {
		t.Errorf("states %s", got)
	}
	if e.Attempt != maxAttempts || !strings.Contains(e.Error, "panic: out of range") {
		t.Errorf("the event %+v", e)
	}
	b.waitFor(func() bool { return b.queued() == 0 }, "the job leaving the queue")
}

func TestJobCancelled(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "sleep", "seconds": 30}`, nil)
	b.ends(id, stateRunning)
	// the progress is told, with the last line of the calculation
	b.waitFor(func() bool {
		b.mu.Lock()
		defer b.mu.Unlock()
		for _, e := range b.events {
			if e.State == stateProgress && strings.HasPrefix(e.Log, "step ") && e.WallSeconds > 0 {
				return true
			}
		}
		return false
	}, "the progress")
	b.nc.Publish(cancelSubject+id, nil)
	begin := time.Now()
	b.ends(id, stateCancelled)
	if time.Since(begin) > 5*time.Second {
		t.Error("the cancellation took too long")
	}
	b.waitFor(func() bool { return b.queued() == 0 }, "the job leaving the queue")
}

func TestJobTimeout(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "sleep", "seconds": 30}`, func(j *JobMessage) { j.Limits.MaxSeconds = 1 })
	e := b.ends(id, stateTimeout)
	if !strings.Contains(e.Error, "longer than 1s") || e.WallSeconds < 0.9 { // (the limit starts before the process)
		t.Errorf("the event %+v", e)
	}
}

func TestJobOfAReplicaThatStops(t *testing.T) {
	b := newTestBed(t)
	stop := b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "slow", "seconds": 1}`, nil)
	b.ends(id, stateRunning)
	stop()
	if e := b.last(id); e.State != stateInterrupted {
		t.Fatalf("the event %+v", e)
	}
	b.runner("")
	e := b.ends(id, stateDone)
	if e.Attempt != 2 {
		t.Errorf("the event %+v", e)
	}
}

func TestJobNotValid(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "done"}`, func(j *JobMessage) { j.Output = "org_data/org_1/group_2/elsewhere/out/" })
	e := b.ends(id, stateFailed)
	if !strings.Contains(e.Error, "is not the folder of the job") {
		t.Errorf("the event %+v", e)
	}
	if got := b.states(id); len(got) != 1 {
		t.Errorf("states %v", got)
	}
}

func TestPools(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	exclusive := b.submit("femjobs.pool.big.org_1", `{"fake": "done"}`, nil)
	shared := b.submit("femjobs.shared.org_1", `{"fake": "done"}`, nil)
	b.ends(shared, stateDone)
	time.Sleep(500 * time.Millisecond)
	if got := b.states(exclusive); len(got) != 0 || b.queued() != 1 {
		t.Fatalf("a shared replica took the job of a pool: %v", got)
	}
	b.runner("big")
	if e := b.ends(exclusive, stateDone); e.Pool != "big" {
		t.Errorf("the event %+v", e)
	}
}

func TestCheckJob(t *testing.T) {
	ok := JobMessage{JobId: "fj_abcdefgh12", Kind: "viewer", GroupUid: "g-1",
		Input: "org_data/org_1/group_2/femJobs/fj_abcdefgh12/input.json.zst", Output: "org_data/org_1/group_2/femJobs/fj_abcdefgh12/out/"}
	if err := ok.check(); err != nil {
		t.Fatal(err)
	}
	const model = "org_data/org_1/group_2/digitalTwin_3/fem/0197-ab/"
	mesh, data := model+"mesh/0123456789abcdef/mesh.json.gz", model+"versions/12/data.json.gz"
	kept := ok
	kept.Model = &ModelKeys{Mesh: mesh, Data: data}
	if err := kept.check(); err != nil {
		t.Fatal(err)
	}
	for name, keys := range map[string]ModelKeys{
		"swapped": {data, mesh}, "none": {}, "another organization": {strings.Replace(mesh, "org_1", "org_2", 1), data},
		"dots": {model + "mesh/../mesh.json.gz", data}, "another file": {mesh, model + "versions/12/view.json.gz"},
	} {
		j := kept
		j.Model = &keys
		if j.check() == nil {
			t.Errorf("a model, %s: no error", name)
		}
	}
	// several values of its parameters
	kept.Kind = "parametric"
	if err := kept.check(); err != nil {
		t.Error(err)
	}
	kept.Kind = "reduced"
	if kept.check() == nil {
		t.Error("a model kept, for a reduced one")
	}
	prepare := ok
	prepare.Kind = "prepare"
	if prepare.check() == nil {
		t.Error("nothing to prepare")
	}
	prepare.Source = model + "draft/0123456789abcdef/source/plate-2.STEP"
	prepare.Model = &ModelKeys{Mesh: mesh, Data: model + "draft/0123456789abcdef/old_data.json.gz"}
	if err := prepare.check(); err != nil || prepare.sourceName() != "source.step" {
		t.Fatal(err, prepare.sourceName())
	}
	for _, source := range []string{
		model + "source/plate.step", model + "draft/0123456789abcdef/source/plate.exe", model + "draft/0123456789abcdef/source/../plate.step",
		strings.Replace(prepare.Source, "org_1", "org_2", 1),
	} {
		j := prepare
		j.Source = source
		if j.check() == nil {
			t.Errorf("the file %s: no error", source)
		}
	}
	prepare.Kind = "solve"
	if prepare.check() == nil {
		t.Error("a file to prepare, in another kind of job")
	}
	for name, change := range map[string]func(*JobMessage){
		"id":         func(j *JobMessage) { j.JobId = "x.>" },
		"group":      func(j *JobMessage) { j.GroupUid = "a.b" },
		"kind":       func(j *JobMessage) { j.Kind = "transient" },
		"output":     func(j *JobMessage) { j.Output = "other/femJobs/fj_abcdefgh12/out/" },
		"dots":       func(j *JobMessage) { j.Output = "org_data/../femJobs/fj_abcdefgh12/out/" },
		"other job":  func(j *JobMessage) { j.Input = "org_data/org_1/group_2/femJobs/fj_other12345/input.json" },
		"input name": func(j *JobMessage) { j.Input = "org_data/org_1/group_2/femJobs/fj_abcdefgh12/model.json" },
		"limits":     func(j *JobMessage) { j.Limits.MaxSeconds = -1 },
	} {
		j := ok
		change(&j)
		if j.check() == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

func TestProcessCPU(t *testing.T) {
	// some CPU of this process
	x := 0.0
	for i := range 30_000_000 {
		x += float64(i)
	}
	if cpu := processCPU(os.Getpid()); cpu <= 0 || x == 0 {
		t.Fatalf("cpu %v", cpu)
	}
	if processCPU(1<<30) != 0 {
		t.Fatal("a process that does not exist")
	}
	// a child that calculates (as OpenFOAM under femgo) counts in its parent
	before := processCPU(os.Getpid())
	child := exec.Command("sh", "-c", "i=0; while true; do i=$((i+1)); done")
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = child.Process.Kill(); _ = child.Wait() }()
	deadline := time.Now().Add(10 * time.Second)
	for processCPU(child.Process.Pid) < 0.3 && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	own := processCPU(child.Process.Pid)
	if all := processCPU(os.Getpid()); own < 0.3 || all < before+own-0.05 {
		t.Fatalf("the child %v, this process %v before and %v with it", own, before, all)
	}
}

func studyJob(j *JobMessage) { j.Kind = "parametric" }

// A study: each checkpoint reaches the bucket, the partial sets are told once uploaded, and the events count the points.
func TestStudy(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "study", "points": 5}`, studyJob)
	e := b.ends(id, stateDone)
	folder := "org_data/org_1/group_2/femJobs/" + id + "/"
	for i := range 5 {
		if !b.store.has(fmt.Sprintf("%spoints/%06d.ckpt", folder, i)) {
			t.Errorf("the checkpoint %d is not in the bucket", i)
		}
	}
	if e.Done != 5 || e.Total != 5 {
		t.Errorf("the end %+v", e)
	}
	var partials []Partial
	b.mu.Lock()
	for _, ev := range b.events {
		if ev.JobId == id && ev.Partial != nil {
			partials = append(partials, *ev.Partial)
		}
	}
	b.mu.Unlock()
	if fmt.Sprint(partials) != "[{partial/000002 set_p 2 5} {partial/000004 set_p 4 5}]" {
		t.Errorf("partials %v", partials)
	}
	for _, p := range partials {
		if !b.store.has(folder+p.Folder+"/manifest.json") || !b.store.has(folder+p.Folder+"/set_p/steps.parquet") {
			t.Errorf("the partial %s is not in the bucket", p.Folder)
		}
	}
}

// A replica that breaks in the middle: the next attempt goes on from the checkpoints in the bucket.
func TestStudyGoesOn(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "study", "points": 6, "crashAfter": 2}`, studyJob)
	e := b.ends(id, stateDone)
	// 2 + 2 + 2: each attempt solved only the points left
	if got := strings.Join(b.states(id), " "); got != "running retrying running retrying running done" || e.Attempt != 3 {
		t.Errorf("states %s, attempt %d", got, e.Attempt)
	}
}

// One that never solves a point fails after maxStalled attempts in a row without progress.
func TestStudyStalled(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	id := b.submit("femjobs.shared.org_1", `{"fake": "stuck"}`, studyJob)
	e := b.ends(id, stateFailed)
	if e.Attempt != maxStalled+1 || !strings.Contains(e.Error, "without a new point") {
		t.Errorf("the end %+v, states %v", e, b.states(id))
	}
	b.waitFor(func() bool { return b.queued() == 0 }, "the job leaving the queue")
}

// The health file: missing, fresh and stale.
func TestHealth(t *testing.T) {
	file := filepath.Join(t.TempDir(), "alive")
	if checkHealth(file, time.Minute) == nil {
		t.Error("healthy without the file")
	}
	if err := os.WriteFile(file, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := checkHealth(file, time.Minute); err != nil {
		t.Error(err)
	}
	old := time.Now().Add(-2 * time.Minute)
	_ = os.Chtimes(file, old, old)
	if checkHealth(file, time.Minute) == nil {
		t.Error("healthy with a stale file")
	}
}
