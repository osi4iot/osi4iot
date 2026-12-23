package services

import (
	"reflect"
	"testing"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

func TestFemPoolConstraints(t *testing.T) {
	manager := pt.NodeData{NodeRole: "Manager"}
	platform := pt.NodeData{NodeRole: "Platform worker"}
	shared := pt.NodeData{NodeRole: FemWorkerRole}
	acme := pt.NodeData{NodeRole: FemWorkerRole, NodeFemPool: "acme"}
	onManagers := []string{"node.role==manager"}
	onPlatform := []string{"node.role==worker", "node.labels.platform_worker==true"}
	onShared := []string{"node.role==worker", "node.labels.fem_pool==shared"}
	onAcme := []string{"node.role==worker", "node.labels.fem_pool==acme"}
	cfd := pt.NodeData{NodeRole: FemWorkerRole, NodeFemPool: "cfd"}
	onCfd := []string{"node.role==worker", "node.labels.fem_pool==cfd"}
	cases := []struct {
		name  string
		nodes []pt.NodeData
		pool  string
		want  []string
	}{
		{"managers only", []pt.NodeData{manager}, "shared", onManagers},
		{"platform workers", []pt.NodeData{manager, platform}, "shared", onPlatform},
		{"shared FEM worker", []pt.NodeData{manager, platform, shared}, "shared", onShared},
		{"only exclusive FEM workers: the shared pool stays on the platform workers", []pt.NodeData{manager, platform, acme}, "shared", onPlatform},
		{"exclusive pool with its nodes", []pt.NodeData{manager, platform, shared, acme}, "acme", onAcme},
		{"exclusive pool without nodes: where the shared one goes", []pt.NodeData{manager, platform, shared}, "acme", onShared},
		{"exclusive pool without nodes, no FEM workers", []pt.NodeData{manager, platform}, "acme", onPlatform},
		{"the replicas of CFD on their FEM workers", []pt.NodeData{manager, platform, shared, cfd}, "cfd", onCfd},
		{"the replicas of CFD without FEM workers of their own: where the shared pool goes", []pt.NodeData{manager, platform, shared}, "cfd", onShared},
	}
	for _, c := range cases {
		if got := FemPoolConstraints(c.nodes, c.pool); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
	// pipelines, open to any worker, does not go to a FEM worker; each pool goes only to its own
	for _, fem := range []pt.NodeData{shared, acme} {
		if m, ok := nodeMatches(fem, pipelinesOpenConstraints); !ok || m {
			t.Errorf("pipelines on a FEM worker of %q: %v %v", fem.NodeFemPool, m, ok)
		}
	}
	if m, ok := nodeMatches(platform, pipelinesOpenConstraints); !ok || !m {
		t.Errorf("pipelines on a Platform worker: %v %v", m, ok)
	}
	for _, c := range []struct {
		node        pt.NodeData
		constraints []string
		want        bool
	}{{shared, onShared, true}, {acme, onShared, false}, {acme, onAcme, true}, {shared, onAcme, false}, {platform, onShared, false}} {
		if m, ok := nodeMatches(c.node, c.constraints); !ok || m != c.want {
			t.Errorf("%+v on %v: %v %v", c.node, c.constraints, m, ok)
		}
	}
}

// The services of fem_runner are updated stop-first: a new task beside the old one stayed pending for lack of resources
func TestFemRunnerUpdateOrder(t *testing.T) {
	for name, want := range map[string]bool{"fem_runner": true, "fem_runner_cfd": true, "fem_runner_acme": true,
		"fem_runnerx": false, "pipelines": false, "frontend": false} {
		if IsFemRunnerService(name) != want {
			t.Errorf("%s: %v", name, !want)
		}
	}
	if FemRunnerUpdateOrder != "stop-first" {
		t.Fatal(FemRunnerUpdateOrder)
	}
}
