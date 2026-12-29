package resources

import (
	"testing"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

func TestAmountsFor(t *testing.T) {
	for _, c := range []struct {
		what, service, cpu, memory, byHand         string
		reservedCPU, limitCPU, reservedMB, limitMB float64
	}{
		{"the default size reserves what it uses", "admin_api", "0.25CPU", "500Mb", "", 0.15, 1, 200, 500},
		{"another size reserves it all", "admin_api", "0.50CPU", "1000Mb", "", 0.5, 1, 1000, 1000},
		{"only more memory", "admin_api", "0.25CPU", "1000Mb", "", 0.15, 1, 1000, 1000},
		{"half, always", "pipelines", "0.25CPU", "500Mb", "", 0.125, 4, 250, 500},
		{"half, always", "pipelines", "0.25CPU", "1500Mb", "", 0.125, 4, 750, 1500},
		{"half, always", "pipelines", "2.00CPU", "4000Mb", "", 1, 4, 2000, 4000},
		{"a database has no limits", "patroni_admin1", "0.25CPU", "500Mb", "", 0.25, 0, 500, 0},
		{"unless its CPU has one by hand", "patroni_metrics2", "0.25CPU", "500Mb", "2.00CPU", 0.25, 2, 500, 0},
		{"without Patroni", "timescaledb", "0.25CPU", "500Mb", "", 0.25, 0, 500, 0},
		{"four times its size", "pgadmin4", "0.12CPU", "250.00Mb", "", 0.05, 0.48, 250, 1000},
		{"a size of its own", "auth_callout", "0.06CPU", "125.00Mb", "", 0.06, 0.5, 32, 125},
		{"a quarter", "blender", "1.00CPU", "2048.00Mb", "", 0.25, 1, 512, 2048},
		{"all of it: a job uses it", "fem_runner", "4.00CPU", "8192.00Mb", "", 4, 4, 8192, 8192},
	} {
		pd := &pt.PlatformData{}
		pd.PlatformInfo.NodesData = []pt.NodeData{{NodeRole: "Manager", NodeNanoCPUs: 20e9}}
		pd.PlatformInfo.ServicesData = []pt.ServiceData{{ServiceName: c.service, Cpu: c.cpu, Memory: c.memory, CpuLimit: c.byHand}}
		a := AmountsFor(pd, c.service)
		got := [4]float64{float64(a.ReservedCPU) / 1e9, float64(a.CPULimit) / 1e9, float64(a.ReservedMemory / mb), float64(a.MemoryLimit / mb)}
		if want := [4]float64{c.reservedCPU, c.limitCPU, c.reservedMB, c.limitMB}; got != want {
			t.Errorf("%s (%s): %v, not %v", c.what, c.service, got, want)
		}
	}
}

// With a GPU pipelines gets more memory, unless its size was changed.
func TestGivePipelinesGPUMemory(t *testing.T) {
	for memory, want := range map[string]string{"1500Mb": "2500Mb", "1000Mb": "1000Mb", "4000.00Mb": "4000.00Mb"} {
		pd := &pt.PlatformData{}
		pd.PlatformInfo.ServicesData = []pt.ServiceData{{ServiceName: "admin_api", Memory: "1500Mb"}, {ServiceName: "pipelines", Memory: memory}}
		changed := GivePipelinesGPUMemory(pd)
		if got := pd.PlatformInfo.ServicesData[1].Memory; got != want || changed != (memory != want) {
			t.Errorf("%s: %s (%v), not %s", memory, got, changed, want)
		}
		if got := pd.PlatformInfo.ServicesData[0].Memory; got != "1500Mb" {
			t.Errorf("admin_api: %s", got)
		}
	}
}
