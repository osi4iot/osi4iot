package main

import (
	"strings"
	"testing"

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
		"femjob.>",
	}},
	Subscribe: &server.SubjectPermission{Allow: []string{"_INBOX.>", "femrunner.cancel.*"}},
}

func TestWithThePermissionsOfAuthCallout(t *testing.T) {
	b := newTestBedWith(t, authCalloutPermissions)
	b.runner("")
	done := b.submit("femjobs.shared.org_1", `{"fake": "done"}`, nil)
	if e := b.ends(done, stateDone); len(e.Files) != 2 {
		t.Errorf("the event %+v", e)
	}
	b.waitFor(func() bool { return b.queued() == 0 }, "the job leaving the queue")
	slow := b.submit("femjobs.shared.org_1", `{"fake": "sleep", "seconds": 30}`, nil)
	b.ends(slow, stateRunning)
	b.nc.Publish(cancelSubject+slow, nil)
	b.ends(slow, stateCancelled)
	crash := b.submit("femjobs.shared.org_1", `{"fake": "crash"}`, nil)
	if e := b.ends(crash, stateFailed); !strings.Contains(e.Error, "panic") {
		t.Errorf("the event %+v", e)
	}
}
