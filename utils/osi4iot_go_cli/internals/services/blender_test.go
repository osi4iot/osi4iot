package services

import (
	"slices"
	"strings"
	"testing"

	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/networks"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

func blenderSwarm() pt.SwarmData {
	return pt.SwarmData{
		Networks: map[string]pt.Network{
			"internal_net": {Name: "internal_net"}, "nats_network": {Name: "nats_network"},
			networks.BlenderNetworkName: networks.BlenderNetwork(),
		},
		Secrets: map[string]pt.Secret{"pipelines_config": {Name: "pipelines_config"}},
	}
}

func targets(nets []swarm.NetworkAttachmentConfig) []string {
	var out []string
	for _, n := range nets {
		out = append(out, n.Target)
	}
	return out
}

// Blender runs the code of an LLM: nothing of the platform but its own internal network, no secrets, no volumes,
// amd64 nodes only
func TestBlenderService(t *testing.T) {
	pd := &pt.PlatformData{}
	pd.PlatformInfo.BlenderEnabled = true
	one := uint64(1)
	svc := BlenderService(pd, blenderSwarm(), resources.SvcResources{ReplicasPtr: &one, NanoCPUs: 1e9, MemoryBytes: 2 << 30},
		map[string]int{"Platform worker": 1})
	if got := targets(svc.TaskTemplate.Networks); !slices.Equal(got, []string{networks.BlenderNetworkName}) {
		t.Errorf("networks %v", got)
	}
	cs := svc.TaskTemplate.ContainerSpec
	if len(cs.Secrets) != 0 || len(cs.Configs) != 0 {
		t.Errorf("secrets %v, configs %v", cs.Secrets, cs.Configs)
	}
	// only /tmp can be written, a tmpfs
	if !cs.ReadOnly || len(cs.Mounts) != 1 || cs.Mounts[0].Type != "tmpfs" || cs.Mounts[0].Target != "/tmp" {
		t.Errorf("read only %v, mounts %+v", cs.ReadOnly, cs.Mounts)
	}
	if !slices.Contains(svc.TaskTemplate.Placement.Constraints, "node.platform.arch==x86_64") ||
		!slices.Contains(svc.TaskTemplate.Placement.Constraints, "node.labels.platform_worker==true") {
		t.Errorf("placement %v", svc.TaskTemplate.Placement.Constraints)
	}
	if cs.Image != "ghcr.io/osi4iot/blender:1.5.0" || !slices.Contains(cs.Env, "BLENDER_MCP_PORT=9876") {
		t.Errorf("image %s env %v", cs.Image, cs.Env)
	}
	// osi4iot run waits for every container to be healthy
	if hc := cs.Healthcheck; hc == nil || len(hc.Test) != 4 || hc.Test[1] != "blender-python" || !strings.Contains(hc.Test[3], "9876") {
		t.Errorf("health check %+v", cs.Healthcheck)
	}
	if !networks.BlenderNetwork().Internal {
		t.Error("blender_net must be internal (no internet)")
	}
	// without Platform workers: on the managers, amd64 still
	svc = BlenderService(pd, blenderSwarm(), resources.SvcResources{ReplicasPtr: &one}, map[string]int{})
	if c := svc.TaskTemplate.Placement.Constraints; !slices.Equal(c, []string{"node.role==manager", "node.platform.arch==x86_64"}) {
		t.Errorf("placement %v", c)
	}
}

// pipelines reaches Blender only with the service on: its network and BLENDER_MCP_HOST
func TestPipelinesWithBlender(t *testing.T) {
	one := uint64(1)
	for _, on := range []bool{false, true} {
		pd := &pt.PlatformData{}
		pd.PlatformInfo.BlenderEnabled = on
		svc := PipelinesService(pd, blenderSwarm(), resources.SvcResources{ReplicasPtr: &one, NanoCPUs: 1e9, MemoryBytes: 2 << 30}, map[string]int{})
		env := strings.Join(svc.TaskTemplate.ContainerSpec.Env, " ")
		nets := targets(svc.TaskTemplate.Networks)
		if on != strings.Contains(env, "BLENDER_MCP_HOST=blender") || on != slices.Contains(nets, networks.BlenderNetworkName) {
			t.Errorf("on=%v: env %s, networks %v", on, env, nets)
		}
		if !slices.Contains(nets, "internal_net") || !slices.Contains(nets, "nats_network") {
			t.Errorf("on=%v: networks %v", on, nets)
		}
	}
}
