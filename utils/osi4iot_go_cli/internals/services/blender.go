package services

import (
	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/networks"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// BlenderService is the headless Blender of the AI agents (images/blender): the add-on of the official Blender MCP
// listens on BlenderPort, and the MCP server of pipelines sends it the agents' code. That code is Python run by an
// LLM, so the service holds no secret, mounts nothing and is only on blender_net, an internal network shared with
// pipelines alone (no internet, nothing else of the platform). Blender of blender.org: amd64 nodes only.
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
	return NewService(utils.BlenderServiceName, pd, sd).
		WithImage(image).
		WithEnv([]string{"BLENDER_MCP_PORT=" + utils.BlenderPort}).
		// it idles at about 300 MB and grows with the scene: a quarter reserved, the rest up to the limit
		WithBurstableResources(svcResources.NanoCPUs/4, svcResources.MemoryBytes/4, svcResources.NanoCPUs, svcResources.MemoryBytes).
		WithPlacement(constraints).
		WithModeReplicated(svcResources.ReplicasPtr).
		WithNetworks([]swarm.NetworkAttachmentConfig{
			{Target: sd.Networks[networks.BlenderNetworkName].Name},
		}).
		Build()
}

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
