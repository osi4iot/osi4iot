package resources

import (
	"strconv"
	"strings"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

// CPU limits above the reservations.
//
// The CPU of a service (ServiceData.Cpu) is what it reserves: what Swarm counts to choose a node. As its limit too, it
// slowed down services that are idle nearly always and need more for some tenths of a second, on a node with free CPUs:
// HAProxy and auth_callout, with 0.06 CPU, took 750 ms for 50 ms of work.
//
// When the CPUs of a node are all in use, Linux shares them equally among the containers that ask for them, whatever
// their reservations. The limits stop many services from asking for too much at once, so none of these passes a quarter
// of the smallest node where it may run.

// burstCPUs is how much each service may use at its peaks. Those that are not here have their reservation as limit:
// fem_runner calculates with all its CPUs, so its size is a decision about capacity.
var burstCPUs = map[string]float64{
	"haproxy_patroni": 0.5,
	"auth_callout":    0.5,
	"frontend":        0.5,
	"traefik":         0.5,
	"admin_api":       1,
	"nats":            1,
	"garage":          1,
	"pipelines":       4, // (it reserves half of its configured CPU: services.PipelinesReservations)
}

// BurstServices are the services whose CPU limit is above their reservation, those everything goes through last.
func BurstServices() []string {
	return []string{"frontend", "admin_api", "pipelines", "auth_callout", "garage", "nats", "haproxy_patroni", "traefik"}
}

// GetCPULimit returns the CPU limit of a service, in nanocpus: the one set by hand ('service resources --cpu-limit'),
// or that of burstCPUs without passing a quarter of its smallest node. Never below its configured CPU.
func GetCPULimit(pd *pt.PlatformData, service string) int64 {
	configured := GetNanoCPU(pd, service)
	for _, svc := range pd.PlatformInfo.ServicesData {
		if svc.ServiceName == service && svc.CpuLimit != "" {
			if byHand, err := strconv.ParseFloat(strings.TrimSuffix(svc.CpuLimit, "CPU"), 64); err == nil {
				return max(configured, int64(byHand*1e9))
			}
		}
	}
	limit := int64(burstCPUs[service] * 1e9)
	smallest := smallestNodeCPUs(pd, service)
	if smallest == 0 {
		return configured // (the size of its nodes is not known yet)
	}
	return max(configured, min(limit, smallest/4))
}

// smallestNodeCPUs is the CPU of the smallest node where the service may run (0: not known).
func smallestNodeCPUs(pd *pt.PlatformData, service string) int64 {
	numOfRole := GetNodeRoleNumMap(pd)
	mayRun := func(role string) bool {
		switch {
		case service == "haproxy_patroni" || service == "traefik" || numOfRole["Platform worker"] == 0:
			return role == "Manager" || (service == "pipelines" && role == "Pipelines worker")
		case service == "pipelines":
			return role == "Platform worker" || role == "Pipelines worker"
		}
		return role == "Platform worker"
	}
	smallest := int64(0)
	for _, node := range pd.PlatformInfo.NodesData {
		if node.NodeNanoCPUs > 0 && mayRun(node.NodeRole) && (smallest == 0 || node.NodeNanoCPUs < smallest) {
			smallest = node.NodeNanoCPUs
		}
	}
	return smallest
}
