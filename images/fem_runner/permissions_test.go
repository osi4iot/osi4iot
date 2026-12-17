package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats-server/v2/server"
)

// The permissions that auth_callout gives the replicas (images/auth_callout/infra.go, FemRunnerPermissions): with
// them alone a replica creates its stream and consumer, takes jobs, acknowledges them, tells their events and hears
// the cancellations. Keep both lists in step.
var authCalloutPermissions = &server.Permissions{
	Publish: &server.SubjectPermission{Allow: []string{
		"$JS.API.INFO",
		"$JS.API.STREAM.CREATE.FEM_JOBS",
		"$JS.API.STREAM.UPDATE.FEM_JOBS",
		"$JS.API.STREAM.INFO.FEM_JOBS",
		"$JS.API.CONSUMER.CREATE.FEM_JOBS.>",
		"$JS.API.CONSUMER.DURABLE.CREATE.FEM_JOBS.>",
		"$JS.API.CONSUMER.INFO.FEM_JOBS.>",
		"$JS.API.CONSUMER.MSG.NEXT.FEM_JOBS.>",
		"$JS.ACK.FEM_JOBS.>",
		"$JS.API.STREAM.CREATE.KV_FEM_RUNNERS",
		"$JS.API.STREAM.UPDATE.KV_FEM_RUNNERS",
		"$JS.API.STREAM.INFO.KV_FEM_RUNNERS",
		"$KV.FEM_RUNNERS.>",
		"femjob.>",
	}},
	Subscribe: &server.SubjectPermission{Allow: []string{"_INBOX.>", "femrunner.cancel.*"}},
}

func TestWithThePermissionsOfAuthCallout(t *testing.T) {
	b := newTestBedWith(t, authCalloutPermissions)
	stop := b.runner("")
	done := b.submit("femjobs.shared.org_1", `{"fake": "done"}`, nil)
	if e := b.ends(done, stateDone); len(e.Files) != 2 {
		t.Errorf("the event %+v", e)
	}
	b.waitFor(func() bool { return b.queued() == 0 }, "the job leaving the queue")
	slow := b.submit("femjobs.shared.org_1", `{"fake": "sleep", "seconds": 30}`, nil)
	b.ends(slow, stateRunning)
	// the replica says that it is calculating it (announce.go)
	b.waitFor(func() bool { a, ok := b.announced("shared.replica-"); return ok && a.Busy && a.JobId == slow }, "the busy replica announced")
	b.nc.Publish(cancelSubject+slow, nil)
	b.ends(slow, stateCancelled)
	crash := b.submit("femjobs.shared.org_1", `{"fake": "crash"}`, nil)
	if e := b.ends(crash, stateFailed); !strings.Contains(e.Error, "panic") {
		t.Errorf("the event %+v", e)
	}
	b.waitFor(func() bool { a, ok := b.announced("shared.replica-"); return ok && !a.Busy }, "the free replica announced")
	stop()
	b.waitFor(func() bool { _, ok := b.announced("shared.replica-"); return !ok }, "the replica's key removed")
}

// announced is the announcement of a replica in FEM_RUNNERS (false: there is none).
func (b *testBed) announced(key string) (Announcement, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	kv, err := b.js.KeyValue(ctx, runnersKV)
	if err != nil {
		return Announcement{}, false
	}
	e, err := kv.Get(ctx, key)
	if err != nil {
		return Announcement{}, false
	}
	var a Announcement
	return a, json.Unmarshal(e.Value(), &a) == nil
}
