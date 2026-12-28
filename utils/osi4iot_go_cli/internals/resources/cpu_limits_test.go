package resources

import (
	"testing"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

func TestGetCPULimit(t *testing.T) {
	node := func(role string, cpus int64) pt.NodeData {
		return pt.NodeData{NodeRole: role, NodeNanoCPUs: cpus * 1e9}
	}
	local := []pt.NodeData{node("Manager", 20)}
	small := []pt.NodeData{node("Manager", 2)}
	cluster := []pt.NodeData{node("Manager", 2), node("Platform worker", 8), node("Platform worker", 4),
		node("Pipelines worker", 32), node("FEM worker", 1)}
	cases := []struct {
		name, service, cpu, byHand string
		nodes                      []pt.NodeData
		want                       float64
	}{
		{"its peak, on a big node", "admin_api", "0.25CPU", "", local, 1},
		{"pipelines", "pipelines", "0.25CPU", "", local, 4},
		{"a quarter of a small node", "admin_api", "0.25CPU", "", small, 0.5},
		{"never below what is configured", "admin_api", "1.50CPU", "", small, 1.5},
		{"set by hand", "admin_api", "0.25CPU", "0.25CPU", local, 0.25},
		{"set by hand, above the quarter", "pipelines", "0.25CPU", "8.00CPU", local, 8},
		{"the workers, not the manager", "admin_api", "0.25CPU", "", cluster, 1},
		{"haproxy runs on the managers", "haproxy_patroni", "0.06CPU", "", cluster, 0.5},
		{"pipelines may go to the smallest worker", "pipelines", "0.25CPU", "", cluster, 1},
		{"a service without peaks", "fem_runner", "4.00CPU", "", local, 4},
		{"nodes of unknown size", "admin_api", "0.25CPU", "", []pt.NodeData{{NodeRole: "Manager"}}, 0.25},
	}
	for _, c := range cases {
		pd := &pt.PlatformData{}
		pd.PlatformInfo.NodesData = c.nodes
		pd.PlatformInfo.ServicesData = []pt.ServiceData{{ServiceName: c.service, Cpu: c.cpu, CpuLimit: c.byHand}}
		if got := GetCPULimit(pd, c.service); got != int64(c.want*1e9) {
			t.Errorf("%s: %s has a limit of %v CPUs, not %v", c.name, c.service, float64(got)/1e9, c.want)
		}
	}
	if len(BurstServices()) != len(burstCPUs) {
		t.Error("BurstServices does not name every service of burstCPUs")
	}
	for _, service := range BurstServices() {
		if burstCPUs[service] == 0 {
			t.Errorf("%s has no peak in burstCPUs", service)
		}
	}
}
