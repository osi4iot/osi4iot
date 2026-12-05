package services

import (
	"time"

	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/networks"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// BlenderService is the headless Blender of the AI agents (images/blender): its supervisor listens on BlenderPort and
// gives each turn of a conversation a new Blender, with the add-on of the official Blender MCP, to which the MCP
// server of pipelines sends the agent's code. That code is Python run by an LLM, so the service holds no secret, has
// a read-only root file system (only /tmp, a tmpfs that the supervisor empties after each turn, can be written) and
// is only on blender_net, an internal network shared with pipelines alone (no internet, nothing else of the
// platform). Each replica serves one turn at a time. Blender of blender.org: amd64 nodes only.
func BlenderService(
	pd *pt.PlatformData,
	sd pt.SwarmData,
	svcResources resources.SvcResources,
	nodeRoleNumMaps map[string]int,
) pt.Service {
	constraints := []string{
		"node.role==worker",
		"node.labels.platform_worker==true",
		"node.platform.arch==x86_64",
	}
	if nodeRoleNumMaps["Platform worker"] == 0 {
		constraints = []string{"node.role==manager", "node.platform.arch==x86_64"}
	}
	image := utils.GetServiceImage(pd, utils.BlenderServiceName, utils.DefaultBlenderImage)
	svc := NewService(utils.BlenderServiceName, pd, sd).
		WithImage(image).
		WithEnv([]string{"BLENDER_MCP_PORT=" + utils.BlenderPort}).
		// it idles at about 300 MB and grows with the scene: a quarter reserved, the rest up to the limit
		WithBurstableResources(svcResources.NanoCPUs/4, svcResources.MemoryBytes/4, svcResources.NanoCPUs, svcResources.MemoryBytes).
		WithPlacement(constraints).
		WithModeReplicated(svcResources.ReplicasPtr).
		WithNetworks([]swarm.NetworkAttachmentConfig{
			{Target: sd.Networks[networks.BlenderNetworkName].Name},
		}).
		WithHealthCheckOptions(BlenderHealthCheck(), 30*time.Second, 5*time.Second, 0, 3).
		WithHealthCheckStartInterval(60*time.Second, 2*time.Second).
		WithMounts([]mount.Mount{{
			Type: mount.TypeTmpfs, Target: "/tmp",
			TmpfsOptions: &mount.TmpfsOptions{SizeBytes: blenderTmpBytes, Mode: 01777},
		}}).
		Build()
	svc.TaskTemplate.ContainerSpec.ReadOnly = true
	return svc
}

// BlenderHealthCheck: the supervisor answers a request (a ping without a turn: an error in its protocol, but an answer),
// with the Python of the image, which has neither curl nor nc
func BlenderHealthCheck() []string {
	return []string{"CMD", "blender-python", "-c",
		"import socket; s = socket.create_connection(('127.0.0.1', " + utils.BlenderPort + "), 3); " +
			"s.sendall(b'{\"type\": \"ping\"}\\0'); assert s.recv(256)"}
}

// blenderTmpBytes: the scene of a turn, its saved copy and Blender's caches (in memory: part of the limit)
const blenderTmpBytes = 512 << 20

// PipelinesBlenderEnv is what pipelines is told of the Blender service (the AI agents' MCP server of Blender points
// there): nothing without it.
func PipelinesBlenderEnv(pd *pt.PlatformData) []string {
	if !pd.PlatformInfo.BlenderEnabled {
		return nil
	}
	return []string{"BLENDER_MCP_HOST=" + utils.BlenderServiceName, "BLENDER_MCP_PORT=" + utils.BlenderPort}
}

// PipelinesBlenderEnvKeys are the variables of PipelinesBlenderEnv, removed when the service is turned off
var PipelinesBlenderEnvKeys = []string{"BLENDER_MCP_HOST", "BLENDER_MCP_PORT"}
