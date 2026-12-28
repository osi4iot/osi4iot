package docker

import (
	"math"
	"reflect"
	"testing"

	"github.com/docker/docker/api/types/swarm"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

func TestParseUsage(t *testing.T) {
	out := "cpu  100 0 100 700 100 0 0 0 50 0\ncpu  150 0 125 1300 125 0 0 0 90 0\n" +
		"MemTotal:       1000 kB\nMemFree:         100 kB\nMemAvailable:    600 kB\n"
	share, memory, err := parseUsage(out)
	// 75 of 700 ticks busy: neither those waiting for the disk nor the guests, which are already among the user's
	if err != nil || math.Abs(share-75.0/700) > 1e-9 || memory != 400*1024 {
		t.Errorf("share %v, memory %v, err %v", share, memory, err)
	}
	for _, bad := range []string{"", "cpu  1 1 1 1\nMemTotal: 5 kB", "sh: grep: not found"} {
		if _, _, err := parseUsage(bad); err == nil {
			t.Errorf("%q was read as a usage", bad)
		}
	}
}

func TestNodeResourcesOf(t *testing.T) {
	const gb = int64(1 << 30)
	task := func(service string, state swarm.TaskState, reserved, limit, memory int64) swarm.Task {
		task := swarm.Task{ServiceID: service}
		task.Status.State = state
		if limit >= 0 {
			task.Spec.Resources = &swarm.ResourceRequirements{
				Reservations: &swarm.Resources{NanoCPUs: reserved, MemoryBytes: memory},
				Limits:       &swarm.Limit{NanoCPUs: limit, MemoryBytes: memory},
			}
		}
		return task
	}
	view := NodeView{}
	view.Node.Description.Resources = swarm.Resources{NanoCPUs: 8e9, MemoryBytes: 16 * gb}
	r := nodeResourcesOf(view, []swarm.Task{
		task("a", swarm.TaskStateRunning, 1e9, 2e9, gb),
		task("a", swarm.TaskStatePreparing, 1e9, 2e9, gb),
		task("a", swarm.TaskStateFailed, 1e9, 2e9, gb), // its successor is the one above
		task("db", swarm.TaskStateRunning, 0, -1, 0),
	}, map[string]string{"a": "admin_api", "db": "patroni_admin1"})
	if r.NanoCPUs != 8e9 || r.Reserved.NanoCPUs != 2e9 || r.Limits.NanoCPUs != 4e9 || r.Reserved.MemoryBytes != 2*gb || r.Limits.MemoryBytes != 2*gb {
		t.Errorf("%+v", r)
	}
	if want := []string{"patroni_admin1"}; !reflect.DeepEqual(r.NoCPULimit, want) || !reflect.DeepEqual(r.NoMemoryLimit, want) {
		t.Errorf("without limit: %v, %v", r.NoCPULimit, r.NoMemoryLimit)
	}
}

func TestChangedServiceData(t *testing.T) {
	limit := func(v float64) *float64 { return &v }
	svc := pt.ServiceData{ServiceName: "admin_api", Image: "x", Cpu: "0.25CPU", Memory: "500Mb", CpuLimit: "2.00CPU"}
	for _, c := range []struct {
		limit *float64
		want  string
		fails bool
	}{{nil, "2.00CPU", false}, {limit(0), "", false}, {limit(0.5), "0.50CPU", false}, {limit(0.1), "", true}} {
		got, err := changedServiceData(svc, ServiceResourcesChange{CPU: 0.5, MemoryMB: 800, CPULimit: c.limit})
		if (err != nil) != c.fails {
			t.Errorf("error %v", err)
		}
		if err == nil && (got.Cpu != "0.50CPU" || got.Memory != "800Mb" || got.CpuLimit != c.want || got.Image != "x") {
			t.Errorf("%+v, not with the limit %q", got, c.want)
		}
	}
}

func TestIsServiceOfEntry(t *testing.T) {
	for _, c := range []struct {
		name, entry string
		want        bool
	}{{"nats2", "nats", true}, {"garage_1", "garage", true}, {"garage_webui", "garage", false}, {"admin_api", "admin_api", true}, {"admin_api2", "admin_api", false}} {
		if isServiceOfEntry(c.name, c.entry) != c.want {
			t.Errorf("%s of %s: not %v", c.name, c.entry, c.want)
		}
	}
}
