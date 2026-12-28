package docker

import (
	"fmt"
	"regexp"
	"sort"
	"strconv"

	"github.com/docker/docker/api/types"
	"github.com/docker/docker/api/types/filters"
	"github.com/docker/docker/api/types/swarm"

	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/services"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// ServiceResourcesChange is what 'service resources SERVICE=CPU-MEM' asks for.
type ServiceResourcesChange struct {
	CPU      float64
	MemoryMB int64
	// CPULimit is the limit set by hand: nil keeps the one there is, 0 goes back to the platform's own.
	CPULimit *float64
}

func formatCPU(cpus float64) string {
	return strconv.FormatFloat(cpus, 'f', 2, 64) + "CPU"
}

// changedServiceData returns the service's data with the change, or why it cannot be. Pure, for tests.
func changedServiceData(svc pt.ServiceData, change ServiceResourcesChange) (pt.ServiceData, error) {
	svc.Cpu = formatCPU(change.CPU)
	svc.Memory = fmt.Sprintf("%dMb", change.MemoryMB)
	if limit := change.CPULimit; limit != nil {
		switch {
		case *limit == 0:
			svc.CpuLimit = ""
		case *limit < change.CPU:
			return svc, fmt.Errorf("the CPU limit (%.2f) cannot be below the CPU (%.2f)", *limit, change.CPU)
		default:
			svc.CpuLimit = formatCPU(*limit)
		}
	}
	return svc, nil
}

// resourcesOf is what the state file gives a service, as an update.
func resourcesOf(pd *pt.PlatformData, entry string) *ResourcesUpdateConfig {
	cpu, memory := resources.GetNanoCPU(pd, entry), resources.GetMemoryBytes(pd, entry)
	reservedCPU, reservedMemory := cpu, memory
	if entry == "pipelines" {
		// it reserves less than its configured values (see services.PipelinesReservations)
		reservedCPU, reservedMemory = services.PipelinesReservations(cpu, memory)
	}
	return &ResourcesUpdateConfig{
		CPULimit:          resources.GetCPULimit(pd, entry),
		CPUReservation:    reservedCPU,
		MemoryLimit:       memory,
		MemoryReservation: reservedMemory,
	}
}

var garageServiceRe = regexp.MustCompile(`^garage_\d+$`)

// isServiceOfEntry says whether a swarm service is one of those of an entry of SERVICES_DATA: "nats" stands for every
// natsN, and "garage" for every garage_N (not for garage_webui).
func isServiceOfEntry(name, entry string) bool {
	return name == entry ||
		(entry == "nats" && natsServiceRe.MatchString(name)) ||
		(entry == utils.GarageServiceName && garageServiceRe.MatchString(name))
}

func platformServicesOf(dc *pt.DockerClient, entry string) ([]swarm.Service, error) {
	list, err := dc.Cli.ServiceList(dc.Ctx, types.ServiceListOptions{Filters: filters.NewArgs(filters.Arg("label", "app=osi4iot"))})
	if err != nil {
		return nil, fmt.Errorf("error listing services: %w", err)
	}
	var matched []swarm.Service
	for _, svc := range list {
		if isServiceOfEntry(svc.Spec.Name, entry) {
			matched = append(matched, svc)
		}
	}
	sort.Slice(matched, func(i, j int) bool { return matched[i].Spec.Name < matched[j].Spec.Name })
	return matched, nil
}

// UpdateSwarmServiceResources changes the resources of a service (of each of its instances, for nats and garage), one
// at a time, and then the state file.
func UpdateSwarmServiceResources(pd *pt.PlatformData, dc *pt.DockerClient, entry string, change ServiceResourcesChange) (string, error) {
	idx, svcData, err := utils.FindServiceDataByName(pd, entry)
	if err != nil {
		return "", err
	}
	targets, err := platformServicesOf(dc, entry)
	if err != nil {
		return "", err
	}
	if len(targets) == 0 {
		return "", fmt.Errorf("service %s not found", entry)
	}
	before := *svcData
	after, err := changedServiceData(before, change)
	if err != nil {
		return "", err
	}
	pd.PlatformInfo.ServicesData[idx] = after
	warnings := ""
	for i := range targets {
		result, err := ServiceUpdate(pd, dc, &targets[i], targets[i].Spec.Name, ServiceUpdateOptions{Resources: resourcesOf(pd, entry)})
		if err != nil {
			pd.PlatformInfo.ServicesData[idx] = before
			return "", fmt.Errorf("error updating the resources of %s: %w", targets[i].Spec.Name, err)
		}
		warnings += result.Warnings
	}
	if err := utils.WritePlatformDataToFile(pd); err != nil {
		return "", fmt.Errorf("error writing platform data to file: %w", err)
	}
	return warnings, nil
}

// CPULimitChange is a running service whose CPU limit is not the one the platform gives it now.
type CPULimitChange struct {
	Service swarm.Service
	From    int64 // nanocpus; 0: without limit
	To      int64
}

// PlanCPULimits looks for the running services whose CPU limit is not that of the state file: those created before the
// limits were above the reservations, or on nodes of another size.
func PlanCPULimits(pd *pt.PlatformData, dc *pt.DockerClient) ([]CPULimitChange, error) {
	var changes []CPULimitChange
	for _, entry := range resources.BurstServices() {
		if _, _, err := utils.FindServiceDataByName(pd, entry); err != nil {
			continue // (this platform does not have it)
		}
		running, err := platformServicesOf(dc, entry)
		if err != nil {
			return nil, err
		}
		limit := resources.GetCPULimit(pd, entry)
		for _, svc := range running {
			if now := cpuLimitOf(svc.Spec.TaskTemplate.Resources); now != limit {
				changes = append(changes, CPULimitChange{Service: svc, From: now, To: limit})
			}
		}
	}
	return changes, nil
}

func cpuLimitOf(r *swarm.ResourceRequirements) int64 {
	if r == nil || r.Limits == nil {
		return 0
	}
	return r.Limits.NanoCPUs
}

// ApplyCPULimit changes only the CPU limit of a running service, and waits for its update.
func ApplyCPULimit(pd *pt.PlatformData, dc *pt.DockerClient, change CPULimitChange) (string, error) {
	result, err := ServiceUpdate(pd, dc, &change.Service, change.Service.Spec.Name,
		ServiceUpdateOptions{Resources: &ResourcesUpdateConfig{CPULimit: change.To}})
	return result.Warnings, err
}
