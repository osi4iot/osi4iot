package nodes

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

type fakeFemJobs struct {
	model map[string]any
	kind  string
	max   int
	last  string
}

func (j *fakeFemJobs) submitFemJob(_ context.Context, model map[string]any, kind string, maxSeconds int) (map[string]any, error) {
	j.model, j.kind, j.max = model, kind, maxSeconds
	return map[string]any{"job_id": "fj_abcdefgh123", "kind": kind, "state": "queued"}, nil
}

func (j *fakeFemJobs) lastFemJob(context.Context) (string, error) { return j.last, nil }

func (j *fakeFemJobs) femJob(_ context.Context, jobId string) (map[string]any, error) {
	return map[string]any{"job_id": jobId, "state": "running", "cpu_seconds": 12.3456789}, nil
}

func TestFemJobTools(t *testing.T) {
	f, _, call := femTest(t)
	for _, x := range f.tools() {
		if strings.HasSuffix(x.Name(), "__submit") {
			t.Fatal("submit offered without a server")
		}
	}
	jobs := &fakeFemJobs{}
	f.jobs = jobs
	r, err := call("solve", map[string]any{"model": femBeamModel})
	if err != nil {
		t.Fatal(err)
	}
	r, err = call("submit", map[string]any{"model_id": r["model_id"], "kind": "solve", "max_seconds": 600})
	if err != nil {
		t.Fatal(err)
	}
	if r["job_id"] != "fj_abcdefgh123" || jobs.kind != "solve" || jobs.max != 600 || jobs.model["problem"] != "structural" {
		t.Errorf("submit %v, %+v", r, jobs)
	}
	if _, err := call("submit", map[string]any{"model": femBeamModel, "kind": "parametric"}); err == nil {
		t.Error("kind parametric accepted")
	}
	if _, err := call("job", map[string]any{"job_id": "123"}); err == nil {
		t.Error("a wrong job_id accepted")
	}
	if _, err := call("job", nil); err == nil || !strings.Contains(err.Error(), "button") {
		t.Errorf("no job was sent: %v", err)
	}
	jobs.last = "fj_last1234567"
	if r, err := call("job", nil); err != nil || r["job_id"] != jobs.last {
		t.Errorf("the last job: %v %v", r, err)
	}
	r, err = call("job", map[string]any{"job_id": "fj_abcdefgh123"})
	if err != nil || r["state"] != "running" || r["cpu_seconds"] != 12.346 {
		t.Errorf("job %v %v", r, err)
	}
	size := 0
	for _, x := range f.jobTools() {
		p, _ := json.Marshal(x.Parameters())
		size += len(x.Name()) + len(x.Description()) + len(p)
	}
	t.Logf("the job tools take up about %d characters of context", size)
}
