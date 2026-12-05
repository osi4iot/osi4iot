package docker

import (
	"fmt"
	"strings"

	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/networks"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/services"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// SetBlenderService turns the Blender service on or off ('osi4iot service blender on|off'). With the platform running
// (dc and the pipelines service) it is done at once: on, the network blender_net, the service and pipelines on that
// network with BLENDER_MCP_HOST; off, the other way round. With the platform stopped only the state is changed, and the
// next 'osi4iot run' deploys it so. applied: it was done on the swarm.
func SetBlenderService(pd *pt.PlatformData, dc *pt.DockerClient, on bool) (applied bool, err error) {
	previous := pd.PlatformInfo.BlenderEnabled
	pd.PlatformInfo.BlenderEnabled = on
	if on {
		utils.EnsureBlenderServiceData(&pd.PlatformInfo)
	}

	var pipelines *swarm.Service
	if dc != nil {
		pipelines, _ = utils.GetSwarmServiceByName(dc, "pipelines")
	}
	if pipelines != nil {
		if on {
			err = blenderOn(pd, dc, pipelines)
		} else {
			err = blenderOff(pd, dc, pipelines)
		}
		if err != nil {
			pd.PlatformInfo.BlenderEnabled = previous
			return false, err
		}
		applied = true
	}

	if err := utils.WritePlatformDataToFile(pd); err != nil {
		return applied, fmt.Errorf("error writing platform data to file: %v", err)
	}
	return applied, nil
}

func blenderOn(pd *pt.PlatformData, dc *pt.DockerClient, pipelines *swarm.Service) error {
	net, err := networks.EnsureNetwork(dc, networks.BlenderNetwork())
	if err != nil {
		return err
	}
	sd := pt.SwarmData{Networks: map[string]pt.Network{networks.BlenderNetworkName: net}}
	svc := services.BlenderService(pd, sd, resources.NewSvcResourcesMap(pd)[utils.BlenderServiceName], resources.GetNodeRoleNumMap(pd))
	if err := CreateSwarmService(dc, svc); err != nil {
		return fmt.Errorf("error creating the blender service: %v", err)
	}
	env := map[string]string{}
	for _, kv := range services.PipelinesBlenderEnv(pd) {
		k, v, _ := strings.Cut(kv, "=")
		env[k] = v
	}
	if _, err := ServiceUpdate(pd, dc, pipelines, "pipelines", ServiceUpdateOptions{Env: env, AddNetworks: []string{net.ID}}); err != nil {
		return fmt.Errorf("error updating pipelines service: %v", err)
	}
	return nil
}

func blenderOff(pd *pt.PlatformData, dc *pt.DockerClient, pipelines *swarm.Service) error {
	remove := []string{networks.BlenderNetworkName}
	if net, err := networks.GetNetworkByName(dc, networks.BlenderNetworkName); err == nil {
		remove = append(remove, net.ID)
	}
	if _, err := ServiceUpdate(pd, dc, pipelines, "pipelines", ServiceUpdateOptions{
		RemoveEnv: services.PipelinesBlenderEnvKeys, RemoveNetworks: remove,
	}); err != nil {
		return fmt.Errorf("error updating pipelines service: %v", err)
	}
	if svc, err := utils.GetSwarmServiceByName(dc, utils.BlenderServiceName); err == nil && svc != nil {
		if err := dc.Cli.ServiceRemove(dc.Ctx, svc.ID); err != nil {
			return fmt.Errorf("error removing the blender service: %v", err)
		}
		if err := waitUntilServiceContainersAreGone(dc, utils.BlenderServiceName); err != nil {
			return err
		}
	}
	return networks.RemoveNetworkByName(dc, networks.BlenderNetworkName)
}
