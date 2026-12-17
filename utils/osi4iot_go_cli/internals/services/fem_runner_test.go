package services

import (
	"reflect"
	"testing"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

func TestFemRunnerConstraints(t *testing.T) {
	cases := []struct {
		roles map[string]int
		want  []string
	}{
		{map[string]int{"Manager": 1}, []string{"node.role==manager"}},
		{map[string]int{"Manager": 1, "Platform worker": 2}, []string{"node.role==worker", "node.labels.platform_worker==true"}},
		{map[string]int{"Manager": 1, "Platform worker": 2, FemWorkerRole: 1}, []string{"node.role==worker", "node.labels.fem_pool==shared"}},
	}
	for _, c := range cases {
		if got := FemRunnerConstraints(c.roles); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%v: got %v, want %v", c.roles, got, c.want)
		}
	}
	// pipelines, open to any worker, does not go to a FEM worker; fem_runner goes only there
	fem := pt.NodeData{NodeRole: FemWorkerRole}
	platform := pt.NodeData{NodeRole: "Platform worker"}
	if m, ok := nodeMatches(fem, pipelinesOpenConstraints); !ok || m {
		t.Errorf("pipelines on a FEM worker: %v %v", m, ok)
	}
	if m, ok := nodeMatches(platform, pipelinesOpenConstraints); !ok || !m {
		t.Errorf("pipelines on a Platform worker: %v %v", m, ok)
	}
	shared := FemRunnerConstraints(map[string]int{FemWorkerRole: 1})
	if m, _ := nodeMatches(fem, shared); !m {
		t.Error("fem_runner not on the FEM worker")
	}
	if m, _ := nodeMatches(platform, shared); m {
		t.Error("fem_runner on a Platform worker")
	}
}
