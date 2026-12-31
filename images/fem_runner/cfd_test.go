package main

import (
	"strings"
	"testing"
)

// A job cfd_wind: the replica brings the cases of the bucket, uploads each new one as it is told, and an attempt
// that starts again calculates only those left
func TestJobCfdCases(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	cache := "org_data/org_1/group_2/digitalTwin_7/cfd_cache/"
	cases := cache + "0123456789abcdef/"
	b.store.objects[cases+"case_090.0.bin"] = []byte("case 090.0")
	id := b.submit("femjobs.shared.org_1", `{"fake": "cfd", "crashAfter": 2}`, func(j *JobMessage) { j.Kind, j.Cache = cfdKind, cache })
	e := b.ends(id, stateDone)
	if got := b.states(id); len(got) != 4 || got[1] != stateRetrying {
		t.Errorf("states %v", got)
	}
	for _, d := range []string{"000.0", "090.0", "180.0", "270.0"} {
		if !b.store.has(cases + "case_" + d + ".bin") {
			t.Errorf("the case %s is not in the bucket", d)
		}
	}
	if e.Pool != "shared" || e.Done != 4 || e.Total != 4 || e.Log != "1 cases calculated" || e.Attempt != 2 {
		t.Errorf("the event %+v", e)
	}
	warned, advanced := false, false
	b.mu.Lock()
	for _, e := range b.events {
		warned = warned || e.JobId == id && e.State == stateProgress && len(e.Warnings) == 1
		advanced = advanced || e.JobId == id && e.Percent != nil && *e.Percent == 37 && e.MemoryMB > 0 && e.PeakMemoryMB >= e.MemoryMB
	}
	b.mu.Unlock()
	if !warned {
		t.Error("the warning is not told while it calculates")
	}
	if !advanced {
		t.Error("the share done and the memory are not told while it calculates")
	}
}

// The cache of a job cfd_wind is that of its organization, and its longest time is its own
func TestJobCfdLimits(t *testing.T) {
	b := newTestBed(t)
	b.runner("")
	other := b.submit("femjobs.shared.org_1", `{"fake": "cfd"}`, func(j *JobMessage) {
		j.Kind, j.Cache = cfdKind, "org_data/org_9/group_2/digitalTwin_7/cfd_cache/"
	})
	if e := b.ends(other, stateFailed); e.Error == "" {
		t.Errorf("the cache of another organization: %+v", e)
	}
	method := b.submit("femjobs.shared.org_1", `{"fake": "done"}`, func(j *JobMessage) { j.Method = lesMethod })
	if e := b.ends(method, stateFailed); !strings.Contains(e.Error, "method") {
		t.Errorf("a method in a solve: %+v", e)
	}
	for _, c := range []struct {
		pool           string
		max, maxCFD    int
		wantFEM, wantW int
		wantLES        int
	}{
		{"", 0, 0, defaultSharedMaxSeconds, defaultCFDMaxSeconds, defaultLESMaxSeconds},
		{"", 7200, 28800, 7200, 28800, 172800},
		{"acme", 0, 0, defaultExclusiveMaxSeconds, defaultExclusiveMaxSeconds, defaultExclusiveMaxSeconds},
		{"acme", 600, 0, 600, 600, 600},
	} {
		cfg := &Config{NATS: NATSConfig{ServersUrl: []string{"nats://x"}}, AwsS3: AwsS3Config{Bucket: "b"}, Pool: c.pool,
			MaxSeconds: c.max, MaxSecondsCFD: c.maxCFD}
		if c.maxCFD > 0 {
			cfg.MaxSecondsLES = c.wantLES
		}
		if err := cfg.complete(); err != nil {
			t.Fatal(err)
		}
		fem, wind, les := cfg.maxSecondsOf("solve", ""), cfg.maxSecondsOf(cfdKind, ""), cfg.maxSecondsOf(cfdKind, lesMethod)
		if fem != c.wantFEM || wind != c.wantW || les != c.wantLES {
			t.Errorf("%+v: %d, %d and %d s", c, fem, wind, les)
		}
	}
}
