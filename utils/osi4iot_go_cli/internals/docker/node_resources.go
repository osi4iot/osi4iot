package docker

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/docker/docker/api/types/swarm"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

// NodeResources is what a node has, what is in use and what its tasks reserve and may use at most.
type NodeResources struct {
	View NodeView

	NanoCPUs    int64
	MemoryBytes int64

	// What the whole machine uses, not only the platform. UsageErr says why it is not known.
	UsedNanoCPUs    int64
	UsedMemoryBytes int64
	UsageErr        error

	Reserved swarm.Resources
	Limits   swarm.Limit
	// The services with a task here that may use all the CPU, or all the memory, of the node: Limits does not count them.
	NoCPULimit    []string
	NoMemoryLimit []string
}

// usageTimeout is how long a node has to say what it uses.
const usageTimeout = 15 * time.Second

// ListNodeResources returns the resources of every node of the swarm. A node that cannot be asked keeps what the swarm
// knows of it, with UsageErr.
func ListNodeResources(pd *pt.PlatformData, dc *pt.DockerClient) ([]NodeResources, error) {
	views, err := ListNodeViews(pd, dc)
	if err != nil {
		return nil, err
	}
	services, err := ListSwarmServices(dc)
	if err != nil {
		return nil, err
	}
	names := map[string]string{}
	for _, service := range services {
		names[service.ID] = service.Spec.Name
	}

	nodes := make([]NodeResources, len(views))
	errs := make([]error, len(views))
	var wg sync.WaitGroup
	for i, view := range views {
		wg.Add(1)
		go func() {
			defer wg.Done()
			tasks, err := ListNodeTasks(dc, view.Node.ID, false)
			if err != nil {
				errs[i] = err
				return
			}
			nodes[i] = nodeResourcesOf(view, tasks, names)
			nodes[i].UsedNanoCPUs, nodes[i].UsedMemoryBytes, nodes[i].UsageErr = nodeUsage(view, tasks, names)
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return nil, err
		}
	}
	return nodes, nil
}

// nodeResourcesOf adds up what the tasks of a node reserve and may use. Pure, for tests.
func nodeResourcesOf(view NodeView, tasks []swarm.Task, names map[string]string) NodeResources {
	r := NodeResources{
		View:        view,
		NanoCPUs:    view.Node.Description.Resources.NanoCPUs,
		MemoryBytes: view.Node.Description.Resources.MemoryBytes,
	}
	noCPU, noMemory := map[string]bool{}, map[string]bool{}
	for _, task := range tasks {
		// (one that ended is about to be replaced, and its successor counts)
		switch task.Status.State {
		case swarm.TaskStateComplete, swarm.TaskStateShutdown, swarm.TaskStateFailed, swarm.TaskStateRejected,
			swarm.TaskStateRemove, swarm.TaskStateOrphaned:
			continue
		}
		var reserved swarm.Resources
		var limits swarm.Limit
		if spec := task.Spec.Resources; spec != nil {
			if spec.Reservations != nil {
				reserved = *spec.Reservations
			}
			if spec.Limits != nil {
				limits = *spec.Limits
			}
		}
		r.Reserved.NanoCPUs += reserved.NanoCPUs
		r.Reserved.MemoryBytes += reserved.MemoryBytes
		r.Limits.NanoCPUs += limits.NanoCPUs
		r.Limits.MemoryBytes += limits.MemoryBytes
		name := names[task.ServiceID]
		if name == "" {
			name = task.ServiceID
		}
		if limits.NanoCPUs == 0 {
			noCPU[name] = true
		}
		if limits.MemoryBytes == 0 {
			noMemory[name] = true
		}
	}
	r.NoCPULimit, r.NoMemoryLimit = sortedKeys(noCPU), sortedKeys(noMemory)
	return r
}

func sortedKeys(set map[string]bool) []string {
	keys := make([]string, 0, len(set))
	for key := range set {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// usageScript reads what the machine uses. In a container /proc/stat and /proc/meminfo are those of its node, so this
// asks neither for SSH nor for any program on it.
const usageScript = "grep '^cpu ' /proc/stat; sleep 1; grep '^cpu ' /proc/stat; cat /proc/meminfo"

// nodeUsage reads it in a container of the platform on that node: the first one that has a shell.
func nodeUsage(view NodeView, tasks []swarm.Task, names map[string]string) (cpus, memory int64, err error) {
	dc := pt.DCMap[view.Platform.NodeIP]
	if dc == nil || view.Node.Status.State != swarm.NodeStateReady {
		return 0, 0, fmt.Errorf("the node does not answer")
	}
	ctx, cancel := context.WithTimeout(dc.Ctx, usageTimeout)
	defer cancel()
	type usage struct {
		cpus, memory int64
		err          error
	}
	read := make(chan usage, 1) // (reading the output of a command does not end with its context)
	go func() {
		client := *dc
		client.Ctx = ctx
		cpus, memory, err := readNodeUsage(&client, view.Node.Description.Resources.NanoCPUs, usageCandidates(tasks, names))
		read <- usage{cpus, memory, err}
	}()
	select {
	case u := <-read:
		return u.cpus, u.memory, u.err
	case <-ctx.Done():
		return 0, 0, fmt.Errorf("the node did not answer in %s", usageTimeout)
	}
}

func readNodeUsage(dc *pt.DockerClient, nanoCPUs int64, candidates []swarm.Task) (cpus, memory int64, err error) {
	err = fmt.Errorf("no task of the platform runs there")
	for _, task := range candidates {
		var out string
		var code int
		out, code, err = execInContainer(dc, task.Status.ContainerStatus.ContainerID, "", []string{"sh", "-c", usageScript}, nil)
		if err == nil && code != 0 {
			err = fmt.Errorf("its usage could not be read: %s", strings.TrimSpace(out))
		}
		if err == nil {
			var share float64
			if share, memory, err = parseUsage(out); err == nil {
				return int64(share * float64(nanoCPUs)), memory, nil
			}
		}
	}
	return 0, 0, err
}

// usageCandidates are the running tasks, first those of services known to have a shell.
func usageCandidates(tasks []swarm.Task, names map[string]string) []swarm.Task {
	known := []string{"frontend", "traefik", "nats", "admin_api", "pipelines", "fem_runner"}
	rank := func(task swarm.Task) int {
		for i, prefix := range known {
			if strings.HasPrefix(names[task.ServiceID], prefix) {
				return i
			}
		}
		return len(known)
	}
	var running []swarm.Task
	for _, task := range tasks {
		if task.Status.State == swarm.TaskStateRunning && task.Status.ContainerStatus != nil && task.Status.ContainerStatus.ContainerID != "" {
			running = append(running, task)
		}
	}
	sort.SliceStable(running, func(i, j int) bool { return rank(running[i]) < rank(running[j]) })
	return running
}

// parseUsage returns the share of the CPUs in use between the two readings (0 to 1) and the bytes of memory in use:
// those that a program could not get, so the cache of files does not count. Pure, for tests.
func parseUsage(out string) (cpuShare float64, memoryBytes int64, err error) {
	var busy, total []float64
	memory := map[string]int64{}
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		if fields[0] == "cpu" {
			// user nice system idle iowait irq softirq steal (guest and guest_nice are already in user and nice)
			all, idle := 0.0, 0.0
			for i, field := range fields[1:min(len(fields), 9)] {
				value, err := strconv.ParseFloat(field, 64)
				if err != nil {
					return 0, 0, fmt.Errorf("its CPU usage could not be read: %q", line)
				}
				all += value
				if i == 3 || i == 4 {
					idle += value
				}
			}
			busy, total = append(busy, all-idle), append(total, all)
			continue
		}
		if kb, err := strconv.ParseInt(fields[1], 10, 64); err == nil {
			memory[strings.TrimSuffix(fields[0], ":")] = kb * 1024
		}
	}
	if len(total) != 2 || total[1] <= total[0] || memory["MemTotal"] == 0 {
		return 0, 0, fmt.Errorf("its usage could not be read")
	}
	share := (busy[1] - busy[0]) / (total[1] - total[0])
	return min(max(share, 0), 1), memory["MemTotal"] - memory["MemAvailable"], nil
}
