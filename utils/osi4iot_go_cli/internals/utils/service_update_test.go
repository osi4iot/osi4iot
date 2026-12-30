package utils

import (
	"testing"
	"time"

	"github.com/docker/docker/api/types/swarm"
)

// The wait for an update ends while the swarm still says "updating" (it watches the new tasks for a while): the last
// line says "completed"
func TestUpdateLabel(t *testing.T) {
	service := swarm.Service{UpdateStatus: &swarm.UpdateStatus{State: swarm.UpdateStateUpdating}}
	ready := ServiceUpdateProgress{Running: 1}
	stable := func(d time.Duration) bool {
		return isUpdateComplete(ready, 1, service, true, time.Now().Add(-d), 5*time.Second)
	}
	if got := updateLabel(service.UpdateStatus.State, stable(time.Second)); got != "updating" {
		t.Errorf("while it waits: %q", got)
	}
	if got := updateLabel(service.UpdateStatus.State, stable(6*time.Second)); got != "completed" {
		t.Errorf("at the end: %q", got)
	}
	if got := updateLabel(swarm.UpdateStateCompleted, false); got != "completed" {
		t.Errorf("completed: %q", got)
	}
	if got := updateLabel(swarm.UpdateStateRollbackStarted, false); got != "rollback_started" {
		t.Errorf("a rollback: %q", got)
	}
}

func TestOldTasks(t *testing.T) {
	spec := func(image string) swarm.TaskSpec {
		return swarm.TaskSpec{ContainerSpec: &swarm.ContainerSpec{Image: image}}
	}
	task := func(image string, state swarm.TaskState) swarm.Task {
		return swarm.Task{Spec: spec(image), Status: swarm.TaskStatus{State: state}}
	}
	service := swarm.Service{Spec: swarm.ServiceSpec{TaskTemplate: spec("a:2")}}
	tasks := []swarm.Task{task("a:1", swarm.TaskStateRunning), task("a:2", swarm.TaskStateRunning), task("a:1", swarm.TaskStateShutdown)}
	if got := oldTasks(tasks, service); got != 1 {
		t.Errorf("%d", got)
	}
}
