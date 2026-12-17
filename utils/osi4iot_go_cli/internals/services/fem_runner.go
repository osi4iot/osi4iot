package services

import (
	"time"

	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/secrets"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// FemRunnerService calculates the long FEM jobs (images/fem_runner, docs/fem_runner.md): each replica takes one job at
// a time from the JetStream queue FEM_JOBS and calculates it with all its CPUs, so it reserves what it may use. It reaches
// NATS and the bucket only (no database, no admin_api), and keeps nothing: what it was calculating when it stops goes
// back to the queue, which the stop grace period gives it time to tell.
func FemRunnerService(
	pd *pt.PlatformData,
	sd pt.SwarmData,
	svcResources resources.SvcResources,
	nodeRoleNumMaps map[string]int,
) pt.Service {
	constraints := []string{"node.role==worker", "node.labels.platform_worker==true"}
	if nodeRoleNumMaps["Platform worker"] == 0 {
		constraints = []string{"node.role==manager"}
	}
	secretRefs := []*swarm.SecretReference{{
		File: &swarm.SecretReferenceFileTarget{
			Name: secrets.FemRunnerConfigFile,
			UID:  "0",
			GID:  "0",
			Mode: 0444,
		},
		SecretID:   sd.Secrets[secrets.FemRunnerSecretKey].ID,
		SecretName: sd.Secrets[secrets.FemRunnerSecretKey].Name,
	}}
	image := utils.GetServiceImage(pd, utils.FemRunnerServiceName, utils.DefaultFemRunnerImage)
	return NewService(utils.FemRunnerServiceName, pd, sd).
		WithImage(image).
		WithEnv([]string{"FEM_RUNNER_CONFIG=" + secrets.FemRunnerConfigFile}).
		WithSecrets(secretRefs).
		WithResources(svcResources.NanoCPUs, svcResources.MemoryBytes).
		WithPlacement(constraints).
		WithModeReplicated(svcResources.ReplicasPtr).
		WithStopGracePeriod(time.Minute).
		WithNetworks([]swarm.NetworkAttachmentConfig{
			{Target: sd.Networks["internal_net"].Name},
			{Target: sd.Networks["nats_network"].Name},
		}).
		Build()
}
