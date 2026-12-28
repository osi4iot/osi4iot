package services

import (
	"fmt"
	"sort"
	"strings"

	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/networks"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

const pipelinesCPUImage = "ghcr.io/osi4iot/pipelines:2.0.40"

func PipelinesService(
	pd *pt.PlatformData,
	sd pt.SwarmData,
	svcResources resources.SvcResources,
	nodeRoleNumMaps map[string]int,
) pt.Service {
	secrets := []*swarm.SecretReference{
		{
			File: &swarm.SecretReferenceFileTarget{
				Name: "/pipelines/config.yaml",
				UID:  "0",
				GID:  "0",
				Mode: 0444,
			},
			SecretID:   sd.Secrets["pipelines_config"].ID,
			SecretName: sd.Secrets["pipelines_config"].Name,
		},
	}

	gpu := PipelinesGPUSpecFor(pd, nodeRoleNumMaps)
	reservedCPUs, reservedMem := PipelinesReservations(svcResources.NanoCPUs, svcResources.MemoryBytes)

	env := []string{"REPLICA={{.Task.Slot}}"}
	env = append(env, gpu.Env...)
	env = append(env, PipelinesBlenderEnv(pd)...)
	// GOMEMLIMIT and MALLOC_ARENA_MAX, from the memory limit (see
	// pipelines_memory.go).
	memEnv := PipelinesMemoryEnv(svcResources.MemoryBytes)
	memKeys := make([]string, 0, len(memEnv))
	for k := range memEnv {
		memKeys = append(memKeys, k)
	}
	sort.Strings(memKeys)
	for _, k := range memKeys {
		env = append(env, fmt.Sprintf("%s=%s", k, memEnv[k]))
	}

	nets := []swarm.NetworkAttachmentConfig{
		{Target: sd.Networks["internal_net"].Name},
		{Target: sd.Networks["nats_network"].Name},
	}
	if pd.PlatformInfo.BlenderEnabled {
		nets = append(nets, swarm.NetworkAttachmentConfig{Target: sd.Networks[networks.BlenderNetworkName].Name})
	}

	image := gpu.Image
	return NewService("pipelines", pd, sd).
		WithAnnotationsLabels(gpu.Labels).
		WithImage(image).
		WithEnv(env).
		WithSecrets(secrets).
		// No volume: pipelines is stateless. Everything under
		// /pipelines/data (ONNX models, FEM results turned into Parquet,
		// the AI agents' document files, the TensorRT engine cache) is a
		// cache of the bucket, rebuilt by each task in its own container
		// filesystem. A task can then move to any node — the GPU node, say
		// — without dragging a volume along or finding an empty one there.
		WithBurstableResources(
			reservedCPUs,
			reservedMem,
			svcResources.LimitCPUs(),
			svcResources.MemoryBytes,
		).
		WithPlacement(gpu.Constraints).
		WithPlacementPreferences(gpu.Spread).
		WithUpdateOrder(gpu.UpdateOrder).
		WithModeReplicated(svcResources.ReplicasPtr).
		WithNetworks(nets).
		Build()
}

const (
	pipelinesGPUTagSfx  = "-gpu"
	pipelinesDefaultTag = "latest"
)

// pipelinesGPUEnvKeys are the variables the GPU mode owns: whatever the
// mode does not set is removed from the service.
var pipelinesGPUEnvKeys = []string{
	"NVIDIA_VISIBLE_DEVICES",
	"NVIDIA_DRIVER_CAPABILITIES",
	"ORT_EXECUTION_PROVIDER",
}

// pipelinesReservationPercent is how much of its configured CPU and
// memory pipelines reserves. The configured values are the LIMITS, the
// hard cgroup cap: an ONNX model on CUDA needs a few GB of host memory
// when the session warms up, and a limit sized for steady state gets the
// container OOM-killed then. Reserving the full limit as well, as other
// services do, made pipelines claim most of a GPU node for nothing and,
// with a second task during a rolling update, not fit at all
// ("insufficient resources"). The CPU limit is above the configured
// value at its peaks: resources.GetCPULimit.
const pipelinesReservationPercent = 50

// PipelinesReservations returns what pipelines reserves for the given
// limits (nanoCPUs, bytes). Used both when the service is built and by
// 'osi4iot service resources pipelines=...', so the two agree.
func PipelinesReservations(limitCPUs, limitMem int64) (cpus, mem int64) {
	return limitCPUs * pipelinesReservationPercent / 100, limitMem * pipelinesReservationPercent / 100
}

// PipelinesGPUSpec is the GPU-dependent part of the pipelines service.
type PipelinesGPUSpec struct {
	Mode     string // normalized mode
	GPUNodes int    // GPU nodes among those pipelines may run on
	UsesGPU  bool   // GPU image and CUDA (mode is not off and there are GPU nodes)

	Image       string
	Env         []string // KEY=VALUE
	RemoveEnv   []string // keys of pipelinesGPUEnvKeys that Env does not set
	Constraints []string // all placement constraints of the service
	Spread      []string // placement preferences (spread descriptors)

	// UpdateOrder of the rolling updates: always PipelinesUpdateOrder.
	UpdateOrder string

	// labels of the service: with Pipelines workers, those that let the
	// system_manager controller move it (pipelines_placement.go)
	Labels map[string]string
	// with Pipelines workers: the replicas are on them (else on the
	// Platform workers, while they are off or full)
	OnPipelinesWorkers bool
}

// PipelinesUpdateOrder is "stop-first" in every GPU mode: two tasks of
// the same replica must never run together.
//
//   - Both would share the replica's identity: its NATS consumer
//     (pipelines_shard_<s>_replica_<r>), so an admin message could reach
//     the task being stopped and be lost, and its index in the leader
//     election of the digital twins' pipelines.
//   - In gpu_only the replicas only fit on the GPU nodes: with
//     start-first the new task needs a second reservation (CPU, memory
//     and GPU memory) on the node the old one still holds, and on a
//     single GPU node the update sits pending ("insufficient
//     resources").
//
// The price is a few seconds without that replica during an update.
const PipelinesUpdateOrder = "stop-first"

// PipelinesGPUSpecFor decides image, environment and placement of the
// pipelines service from PIPELINES_GPU_MODE and from how many of the
// nodes it may run on have a GPU.
//
// Swarm has no --gpus: a task reaches the GPU because the node's default
// runtime is nvidia and the container asks for devices through
// NVIDIA_VISIBLE_DEVICES. On a node without the nvidia runtime that
// variable means nothing to runc, so setting it on every replica is safe
// and lets the same spec run on mixed clusters.
func PipelinesGPUSpecFor(pd *pt.PlatformData, nodeRoleNumMaps map[string]int) PipelinesGPUSpec {
	mode, err := pt.NormalizePipelinesGPUMode(pd.PlatformInfo.PipelinesGPUMode)
	if err != nil {
		mode = pt.DefaultPipelinesGPUMode
	}

	constraints := []string{
		"node.role==worker",
		"node.labels.platform_worker==true",
	}
	gpuRoles := map[string]bool{"Platform worker": true}
	if nodeRoleNumMaps["Platform worker"] == 0 {
		constraints = []string{"node.role==manager"}
		gpuRoles = map[string]bool{"Manager": true}
	}
	// with Pipelines workers it runs on them, or on the Platform workers
	// while they are off (PipelinesService places it)
	if HasPipelinesWorkers(pd) {
		gpuRoles[PipelinesWorkerRole] = true
	}

	gpuNodes := 0
	for _, node := range pd.PlatformInfo.NodesData {
		if node.NodeGPU != "" && gpuRoles[node.NodeRole] {
			gpuNodes++
		}
	}

	s := PipelinesGPUSpec{Mode: mode, GPUNodes: gpuNodes, UpdateOrder: PipelinesUpdateOrder}
	s.UsesGPU = mode != pt.PipelinesGPUOff && gpuNodes > 0

	if !s.UsesGPU {
		s.Env = []string{"ORT_EXECUTION_PROVIDER=cpu"}
	} else {
		s.Env = []string{
			"NVIDIA_VISIBLE_DEVICES=all",
			"NVIDIA_DRIVER_CAPABILITIES=compute,utility",
			// auto: CUDA where a GPU is visible, CPU otherwise.
			"ORT_EXECUTION_PROVIDER=auto",
		}
		if mode == pt.PipelinesGPUOnly {
			constraints = append(constraints, "node.labels.gpu==nvidia")
		} else {
			// auto: digital twins with pipelineRequiresGpu run only on the
			// replicas that landed on a GPU node. Spreading over the gpu
			// label puts half the replicas on GPU nodes, so with 2 or more
			// replicas at least one gets a GPU; left alone, Swarm could put
			// them all on CPU nodes.
			s.Spread = []string{"node.labels.gpu"}
		}
	}
	s.Constraints = constraints

	// With Pipelines workers: on them while those up hold every replica,
	// else on any worker (pipelines_placement.go). The system_manager
	// controller keeps it so as they go down and come up.
	s.Labels = map[string]string{}
	if HasPipelinesWorkers(pd) {
		reservedCPUs, reservedMem := PipelinesReservations(resources.GetNanoCPU(pd, "pipelines"), resources.GetMemoryBytes(pd, "pipelines"))
		placement := DecidePipelinesPlacement(PipelinesPlacementInput{
			GPUMode:             mode,
			Workers:             pipelinesWorkersUp(pd),
			Replicas:            utils.GetServiceReplicas(pd, "pipelines"),
			ReservedNanoCPUs:    reservedCPUs,
			ReservedMemoryBytes: reservedMem,
			UsesGPU:             s.UsesGPU,
		})
		s.Constraints = placement.Constraints
		s.Spread = placement.Spread
		s.OnPipelinesWorkers = placement.Dedicated
		s.Labels[PipelinesPlacementLabel] = PipelinesPlacementManaged
		s.Labels[PipelinesGPUModeLabel] = mode
	}

	set := map[string]bool{}
	for _, kv := range s.Env {
		set[strings.SplitN(kv, "=", 2)[0]] = true
	}
	for _, key := range pipelinesGPUEnvKeys {
		if !set[key] {
			s.RemoveEnv = append(s.RemoveEnv, key)
		}
	}

	stored := utils.GetServiceImage(pd, "pipelines", pipelinesCPUImage)
	s.Image = PipelinesImageFlavor(stored, s.UsesGPU)
	return s
}

// PipelinesImageFlavor turns a pipelines image into its GPU or CPU
// flavor, keeping repository and version: the GPU image is the CPU tag
// plus "-gpu" (pipelines:2.0.0 <-> pipelines:2.0.0-gpu). Images pinned by
// digest are returned unchanged: there is no tag to derive the other one
// from.
func PipelinesImageFlavor(image string, gpu bool) string {
	if image == "" || strings.Contains(image, "@") {
		return image
	}
	repo, tag := image, pipelinesDefaultTag
	if i := strings.LastIndex(image, ":"); i > strings.LastIndex(image, "/") {
		repo, tag = image[:i], image[i+1:]
	}
	tag = strings.TrimSuffix(tag, pipelinesGPUTagSfx)
	if gpu {
		tag += pipelinesGPUTagSfx
	}
	return repo + ":" + tag
}
