package services

import (
	"strings"
	"time"

	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/secrets"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// FEM workers
//
// A "FEM worker" node (labels fem_worker=true and fem_pool=<pool>) runs the replicas of one pool of fem_runner and
// nothing else of the platform: the other services ask for platform_worker or pipelines_worker, which it does not
// carry, and pipelines, when it runs on any worker, for fem_worker!=true. Its pool is the shared one unless the node
// says another (NodeFemPool: an exclusive pool with machines of its own, docs/fem_runner.md 6.4). A pool without FEM
// workers of its own runs where the shared one runs, and the shared one, without them, on the Platform workers (or the
// managers). fem_worker marks them all, for the autoscaling of nodes (6.6).
const (
	FemWorkerRole  = "FEM worker"
	FemWorkerLabel = "fem_worker"
	FemPoolLabel   = "fem_pool"
	FemSharedPool  = utils.FemSharedPool
)

// FemNodePool is the pool of a FEM worker.
func FemNodePool(node pt.NodeData) string {
	if node.NodeFemPool == "" {
		return FemSharedPool
	}
	return node.NodeFemPool
}

func hasFemWorkers(nodes []pt.NodeData, pool string) bool {
	for _, node := range nodes {
		if node.NodeRole == FemWorkerRole && FemNodePool(node) == pool {
			return true
		}
	}
	return false
}

// FemPoolConstraints is where the replicas of a pool go ("shared" or an exclusive one).
func FemPoolConstraints(nodes []pt.NodeData, pool string) []string {
	if hasFemWorkers(nodes, pool) {
		return []string{"node.role==worker", "node.labels." + FemPoolLabel + "==" + pool}
	}
	if pool != FemSharedPool {
		return FemPoolConstraints(nodes, FemSharedPool)
	}
	for _, node := range nodes {
		if node.NodeRole == "Platform worker" {
			return []string{"node.role==worker", "node.labels.platform_worker==true"}
		}
	}
	return []string{"node.role==manager"}
}

// FemRunnerService calculates the long FEM jobs of the shared pool (images/fem_runner, docs/fem_runner.md): each
// replica takes one job at a time from the JetStream queue FEM_JOBS and calculates it with all its CPUs, so it reserves
// what it may use. It reaches NATS and the bucket only (no database, no admin_api), and keeps nothing: what it was
// calculating when it stops goes back to the queue, which the stop grace period gives it time to tell.
func FemRunnerService(pd *pt.PlatformData, sd pt.SwarmData, svcResources resources.SvcResources) pt.Service {
	return femRunnerService(pd, sd, utils.FemRunnerServiceName, secrets.FemRunnerSecretKey,
		FemPoolConstraints(pd.PlatformInfo.NodesData, FemSharedPool), svcResources,
		utils.GetServiceImage(pd, utils.FemRunnerServiceName, utils.DefaultFemRunnerImage), nil)
}

// FemCfdService calculates the jobs cfd_wind (images/fem_runner_cfd, docs/cfd_viento.md): the replica of fem_runner on
// the image of OpenFOAM, which takes only those jobs, from every organization. It runs on the FEM workers of the pool
// cfd when there are, else where the shared pool runs.
func FemCfdService(pd *pt.PlatformData, sd pt.SwarmData, svcResources resources.SvcResources) pt.Service {
	return femRunnerService(pd, sd, utils.FemCfdServiceName, secrets.FemCfdSecretKey,
		FemPoolConstraints(pd.PlatformInfo.NodesData, utils.FemCfdPool), svcResources,
		utils.GetServiceImage(pd, utils.FemCfdServiceName, utils.DefaultFemCfdImage), []string{"FEM_RUNNER_KINDS=cfd_wind"})
}

// FemPoolService is the service of an exclusive pool, fem_runner_<pool>: the same image, its own configuration (the
// pool's name: its replicas take only the jobs of the organizations that use it), replicas and resources.
func FemPoolService(pd *pt.PlatformData, sd pt.SwarmData, p pt.FemPool) pt.Service {
	replicas := uint64(p.Replicas)
	res := resources.SvcResources{
		NanoCPUs:    int64(p.CPUs * 1e9),
		MemoryBytes: int64(p.MemoryMB) << 20,
		ReplicasPtr: &replicas,
	}
	return femRunnerService(pd, sd, utils.FemPoolServiceName(p.Name), secrets.FemPoolSecretKey(p.Name),
		FemPoolConstraints(pd.PlatformInfo.NodesData, p.Name), res,
		utils.GetServiceImage(pd, utils.FemRunnerServiceName, utils.DefaultFemRunnerImage), nil)
}

// FemRunnerUpdateOrder is "stop-first": a replica reserves all the CPUs and memory a job may use, so the new task of
// an update rarely fits beside the old one, and with start-first it stayed pending while the old image went on (a
// fem_runner_cfd of 8 CPUs and 16 GB on a node that has room for one). What the old task was calculating goes back to
// the queue, and the directions of OpenFOAM already done stay in the twin's cache.
const FemRunnerUpdateOrder = "stop-first"

// IsFemRunnerService tells the services of fem_runner: fem_runner, fem_runner_cfd and those of the exclusive pools
func IsFemRunnerService(name string) bool {
	return name == utils.FemRunnerServiceName || strings.HasPrefix(name, utils.FemRunnerServiceName+"_")
}

func femRunnerService(pd *pt.PlatformData, sd pt.SwarmData, name, secretKey string, constraints []string,
	svcResources resources.SvcResources, image string, env []string) pt.Service {
	secretRefs := []*swarm.SecretReference{{
		File: &swarm.SecretReferenceFileTarget{
			Name: secrets.FemRunnerConfigFile,
			UID:  "0",
			GID:  "0",
			Mode: 0444,
		},
		SecretID:   sd.Secrets[secretKey].ID,
		SecretName: sd.Secrets[secretKey].Name,
	}}
	return NewService(name, pd, sd).
		WithImage(image).
		WithEnv(append([]string{"FEM_RUNNER_CONFIG=" + secrets.FemRunnerConfigFile}, env...)).
		WithSecrets(secretRefs).
		WithResources(svcResources.NanoCPUs, svcResources.MemoryBytes).
		WithPlacement(constraints).
		WithModeReplicated(svcResources.ReplicasPtr).
		WithStopGracePeriod(time.Minute).
		WithUpdateOrder(FemRunnerUpdateOrder).
		WithNetworks([]swarm.NetworkAttachmentConfig{
			{Target: sd.Networks["internal_net"].Name},
			{Target: sd.Networks["nats_network"].Name},
		}).
		Build()
}
