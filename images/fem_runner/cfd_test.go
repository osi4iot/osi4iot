package main

import (
	"testing"
)

// A job cfd_wind: the replica of CFD brings the cases of the bucket, uploads each new one as it is told, and an attempt
// that starts again calculates only those left
func TestJobCfdCases(t *testing.T) {
	b := newTestBed(t)
	b.runnerOf("", true)
	cache := "org_data/org_1/group_2/digitalTwin_7/cfd_cache/"
	cases := cache + "0123456789abcdef/"
	b.store.objects[cases+"case_090.0.bin"] = []byte("case 090.0")
	id := b.submit("femjobs.cfd.org_1", `{"fake": "cfd", "crashAfter": 2}`, func(j *JobMessage) { j.Kind, j.Cache = cfdKind, cache })
	e := b.ends(id, stateDone)
	if got := b.states(id); len(got) != 4 || got[1] != stateRetrying {
		t.Errorf("states %v", got)
	}
	for _, d := range []string{"000.0", "090.0", "180.0", "270.0"} {
		if !b.store.has(cases + "case_" + d + ".bin") {
			t.Errorf("the case %s is not in the bucket", d)
		}
	}
	if e.Pool != "cfd" || e.Done != 4 || e.Total != 4 || e.Log != "1 cases calculated" || e.Attempt != 2 {
		t.Errorf("the event %+v", e)
	}
}

// The replicas of CFD take only cfd_wind, and the others never take it; the cache is that of the organization
func TestJobCfdRefused(t *testing.T) {
	b := newTestBed(t)
	b.runnerOf("", true)
	solve := b.submit("femjobs.cfd.org_1", `{"fake": "done"}`, nil)
	if e := b.ends(solve, stateFailed); e.Error == "" {
		t.Errorf("a solve in the replicas of CFD: %+v", e)
	}
	other := b.submit("femjobs.cfd.org_1", `{"fake": "cfd"}`, func(j *JobMessage) {
		j.Kind, j.Cache = cfdKind, "org_data/org_9/group_2/digitalTwin_7/cfd_cache/"
	})
	if e := b.ends(other, stateFailed); e.Error == "" {
		t.Errorf("the cache of another organization: %+v", e)
	}
	b.runner("")
	shared := b.submit("femjobs.shared.org_1", `{"fake": "cfd"}`, func(j *JobMessage) { j.Kind = cfdKind })
	if e := b.ends(shared, stateFailed); e.Error == "" {
		t.Errorf("a cfd_wind in the shared pool: %+v", e)
	}
	cfg := &Config{NATS: NATSConfig{ServersUrl: []string{"nats://x"}}, AwsS3: AwsS3Config{Bucket: "b"}, CFD: true, Pool: "p"}
	if cfg.complete() == nil {
		t.Error("a replica of CFD with a pool")
	}
	cfg.Pool = ""
	if cfg.complete() != nil || cfg.MaxSeconds != defaultCFDMaxSeconds {
		t.Errorf("max seconds %d", cfg.MaxSeconds)
	}
}
