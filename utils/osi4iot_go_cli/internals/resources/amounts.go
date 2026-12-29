package resources

import (
	"math"
	"strings"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

// Amounts are what a service reserves (what Swarm counts to choose its node) and the most it may use (0: no limit).
// Everything that creates or updates a service takes them from AmountsFor.
type Amounts struct {
	ReservedCPU, CPULimit       int64 // nanocpus
	ReservedMemory, MemoryLimit int64 // bytes
}

const mb = int64(1 << 20)

// realUse is what each service reserves while it has its default size: what it was seen to use on a platform (the
// highest memory, with some margin) and, of the CPU, under the load of utils/test_platform/run.sh load. A service whose
// size was changed ('service resources') reserves that size.
//
// pipelines is not here: it depends on the digital twins, and always reserves half of its size.
var realUse = map[string]struct {
	sizeCPU, sizeMB float64 // the default size
	cpu, mb         float64 // what it reserves then
}{
	"admin_api":       {0.25, 500, 0.15, 200},
	"frontend":        {0.25, 500, 0.03, 32},
	"traefik":         {0.25, 500, 0.05, 150},
	"nats":            {0.25, 500, 0.10, 128},
	"garage":          {0.25, 500, 0.05, 128},
	"vector":          {0.25, 500, 0.05, 128},
	"auth_callout":    {0.06, 125, 0.06, 32},
	"haproxy_patroni": {0.06, 125, 0.06, 32},
	"system_manager":  {0.125, 100, 0.02, 64},
	"garage_webui":    {0.10, 64, 0.02, 32},
	"pgadmin4":        {0.12, 250, 0.05, 250},
}

// IsDatabase says whether the service is one of the databases. They reserve their size and have no limits: with one, the
// whole platform waits for them, and without memory they are killed.
func IsDatabase(service string) bool {
	return service == "postgres" || service == "timescaledb" ||
		strings.HasPrefix(service, "patroni_admin") || strings.HasPrefix(service, "patroni_metrics")
}

// AmountsFor returns the amounts of a service, by its name in SERVICES_DATA.
func AmountsFor(pd *pt.PlatformData, service string) Amounts {
	cpu, memory := GetNanoCPU(pd, service), GetMemoryBytes(pd, service)
	a := Amounts{ReservedCPU: cpu, ReservedMemory: memory, CPULimit: GetCPULimit(pd, service), MemoryLimit: memory}
	switch {
	case IsDatabase(service):
		a.MemoryLimit = 0
		if !cpuLimitByHand(pd, service) {
			a.CPULimit = 0
		}
		return a
	case service == "pipelines":
		a.ReservedCPU, a.ReservedMemory = PipelinesReservations(cpu, memory)
	case service == "blender":
		a.ReservedCPU, a.ReservedMemory = cpu/4, memory/4
	case service == "pgadmin4":
		// (it needs much more while it starts)
		a.CPULimit, a.MemoryLimit = max(a.CPULimit, 4*cpu), 4*memory
	}
	if use, ok := realUse[service]; ok {
		if math.Abs(float64(cpu)/1e9-use.sizeCPU) < 0.001 {
			a.ReservedCPU = int64(math.Round(use.cpu * 1e9))
		}
		if math.Abs(float64(memory)/float64(mb)-use.sizeMB) < 0.5 {
			a.ReservedMemory = int64(use.mb) * mb
		}
	}
	return a
}

// ManagedServices are the entries of SERVICES_DATA whose amounts 'service resources --apply' keeps, in the order it
// changes them: those everything goes through, last. Those of Blender and fem_runner go with their own commands.
func ManagedServices(pd *pt.PlatformData) []string {
	list := []string{"pgadmin4", "garage_webui", "vector", "system_manager", "frontend", "admin_api", "pipelines", "auth_callout", "garage", "nats"}
	for _, svc := range pd.PlatformInfo.ServicesData {
		if IsDatabase(svc.ServiceName) {
			list = append(list, svc.ServiceName)
		}
	}
	return append(list, "haproxy_patroni", "traefik")
}

// PipelinesDefaultSize is the size of pipelines in a new platform, and
// PipelinesGPUMemory its memory when it uses a GPU (see
// GivePipelinesGPUMemory). They hold the embedding model of the
// knowledge bases, which pipelines loads when a group enables its own.
// Measured, the model alone: on the CPU 550 MB, and 900 MB while it indexes
// a long document; on CUDA, 1.35 GB while it is loaded (its float32
// version, which goes through the container's memory to the GPU). With
// 500 MB the container was killed, again and again, as it started.
const (
	PipelinesDefaultSize   = "0.25CPU-" + pipelinesDefaultMemory
	PipelinesGPUMemory     = "2500Mb"
	pipelinesDefaultMemory = "1500Mb"
)

// GivePipelinesGPUMemory gives pipelines the memory it needs with a GPU
// if it still has the default one, and says whether it changed it.
func GivePipelinesGPUMemory(pd *pt.PlatformData) bool {
	for i := range pd.PlatformInfo.ServicesData {
		svc := &pd.PlatformInfo.ServicesData[i]
		if svc.ServiceName == "pipelines" && svc.Memory == pipelinesDefaultMemory {
			svc.Memory = PipelinesGPUMemory
			return true
		}
	}
	return false
}

// pipelinesReservationPercent is how much of its configured CPU and
// memory pipelines reserves. The configured values are the LIMITS, the
// hard cgroup cap: an ONNX model on CUDA needs a few GB of host memory
// when the session warms up, and a limit sized for steady state gets the
// container OOM-killed then. Reserving the full limit as well, as other
// services do, made pipelines claim most of a GPU node for nothing and,
// with a second task during a rolling update, not fit at all
// ("insufficient resources"). The CPU limit is above the configured
// value at its peaks: GetCPULimit.
const pipelinesReservationPercent = 50

// PipelinesReservations returns what pipelines reserves for the given
// limits (nanoCPUs, bytes). Used both when the service is built and by
// 'osi4iot service resources pipelines=...', so the two agree.
func PipelinesReservations(limitCPUs, limitMem int64) (cpus, mem int64) {
	return limitCPUs * pipelinesReservationPercent / 100, limitMem * pipelinesReservationPercent / 100
}
