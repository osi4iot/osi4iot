package services

import (
	"fmt"
	"time"

	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	secrets_pkg "github.com/osi4iot/osi4iot/utils/osi4iot/internals/secrets"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

func VectorService(
	pd *pt.PlatformData,
	sd pt.SwarmData,
	svcResources resources.SvcResources,
) pt.Service {

	dbHost := "timescaledb"
	dbPort := "5432"
	pi := pd.PlatformInfo
	if pi.UsePatroniTool {
		dbHost = "haproxy_patroni"
		dbPort = "5100"
	}

	configs := []*swarm.ConfigReference{
		{
			File: &swarm.ConfigReferenceFileTarget{
				Name: "/etc/vector/vector.yaml",
				UID:  "0",
				GID:  "0",
				Mode: 0444,
			},
			ConfigID:   sd.Configs["vector"].ID,
			ConfigName: sd.Configs["vector"].Name,
		},
	}

	secrets := []*swarm.SecretReference{
		{
			File: &swarm.SecretReferenceFileTarget{
				Name: "vector_credentials.txt",
				UID:  "0",
				GID:  "0",
				Mode: 0444,
			},
			SecretID:   sd.Secrets["vector_credentials"].ID,
			SecretName: sd.Secrets["vector_credentials"].Name,
		},
	}

	numNatsReplicas := utils.GetServiceReplicas(pd, "nats")
	natsSeedServersURL := secrets_pkg.NatsSeedServersURL(pd, numNatsReplicas, pi.DomainName)

	image := utils.GetServiceImage(pd, "vector", "ghcr.io/osi4iot/vector:0.46.1-alpine-2")
	return NewService("vector", pd, sd).
		WithImage(image).
		WithHostname("{{.Node.Hostname}}").
		WithCommand([]string{"sh", "-c"}).
		WithArgs([]string{
			"export $(cat /run/secrets/vector_credentials.txt | xargs) && " +
				"echo 'Waiting for auth_callout...' && " +
				"until wget -qO- http://auth_callout:3300/health > /dev/null 2>&1; do " +
				"  sleep 3; " +
				"done && " +
				"echo 'auth_callout ready' && " +
				fmt.Sprintf("echo 'Waiting for %s...' && ", dbHost) +
				fmt.Sprintf("until nc -z %s %s > /dev/null 2>&1; do ", dbHost, dbPort) +
				"  sleep 2; " +
				"done && " +
				fmt.Sprintf("echo '%s ready' && ", dbHost) +
				"echo 'All dependencies ready, starting Vector...' && " +
				"exec /usr/local/bin/vector --config /etc/vector/vector.yaml",
		}).
		WithEnv([]string{
			"VECTOR_LOG=warn",
			fmt.Sprintf("DOMAIN_NAME=%s", pi.DomainName),
			fmt.Sprintf("DB_HOST=%s", dbHost),
			fmt.Sprintf("DB_PORT=%s", dbPort),
			fmt.Sprintf("NATS_SEED_SERVERS_URL=%s", natsSeedServersURL),
			fmt.Sprintf("DB_NAME=%s", pi.TimescaleDB),
			fmt.Sprintf("DB_USER=%s", pi.TimescaleUser),
			"PROCFS_ROOT=/host/proc",
			"SYSFS_ROOT=/host/sys",
			"DOCKER_ROOT=/host/var/lib/docker",
			"HOSTFS_ROOT=/host",
		}).
		// The image checks the API with a start period of 30 s, but the task first waits for
		// auth_callout and the database, and Vector opens its API only when every source and
		// sink is built (40-70 s on a platform that is starting): Swarm killed it as unhealthy
		// before. The first success ends the start period, so a quick start is not delayed.
		WithHealthCheckOptions(
			[]string{"CMD-SHELL", "wget -qO- http://127.0.0.1:8686/health || exit 1"},
			10*time.Second, 5*time.Second, 0, 3,
		).
		WithHealthCheckStartInterval(240*time.Second, 5*time.Second).
		WithSecrets(secrets).
		WithConfigs(configs).
		WithMounts([]mount.Mount{
			{
				Type:     mount.TypeBind,
				Source:   "/",
				Target:   "/host",
				ReadOnly: true,
				BindOptions: &mount.BindOptions{
					Propagation: mount.PropagationRSlave,
				},
			},
			{
				Type:     mount.TypeBind,
				Source:   "/proc",
				Target:   "/host/proc",
				ReadOnly: true,
				BindOptions: &mount.BindOptions{
					Propagation: mount.PropagationRSlave,
				},
			},
			{
				Type:     mount.TypeBind,
				Source:   "/sys",
				Target:   "/host/sys",
				ReadOnly: true,
			},
			{
				Type:     mount.TypeBind,
				Source:   "/var/lib/docker/volumes",
				Target:   "/var/lib/docker/volumes",
				ReadOnly: true,
				BindOptions: &mount.BindOptions{
					Propagation: mount.PropagationRSlave,
				},
			},
			{
				Type:   mount.TypeBind,
				Source: "/var/run/docker.sock",
				Target: "/var/run/docker.sock",
			},
			{
				Type:     mount.TypeBind,
				Source:   "/var/lib/docker/containers",
				Target:   "/var/lib/docker/containers",
				ReadOnly: true,
				BindOptions: &mount.BindOptions{
					Propagation: mount.PropagationRSlave,
				},
			},
			{
				Type:   mount.TypeVolume,
				Source: sd.Volumes["vector_buffer"].Name,
				Target: "/var/lib/vector",
			},
		}).
		WithResources(
			svcResources.NanoCPUs,
			svcResources.MemoryBytes,
		).
		WithModeGlobal().
		WithStatefulUpdateConfig(30 * time.Second).
		WithNetworks([]swarm.NetworkAttachmentConfig{
			{Target: sd.Networks["internal_net"].Name},
			{Target: sd.Networks["nats_network"].Name},
		}).
		Build()
}
