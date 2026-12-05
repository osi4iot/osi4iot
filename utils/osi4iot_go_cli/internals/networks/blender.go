package networks

import (
	"fmt"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

// BlenderNetworkName is the network of the Blender service and pipelines, and of nothing else.
const BlenderNetworkName = "blender_net"

// BlenderNetwork is that network: internal, so the code run in Blender has no way out to the internet.
func BlenderNetwork() pt.Network {
	return pt.Network{Name: BlenderNetworkName, Driver: "overlay", Internal: true}
}

// EnsureNetwork creates the network if it does not exist, and returns it with its ID.
func EnsureNetwork(dc *pt.DockerClient, n pt.Network) (pt.Network, error) {
	id, err := createNetwork(dc, &n)
	if err != nil {
		return n, err
	}
	n.ID = id
	return n, nil
}

// RemoveNetworkByName removes a network of the platform; nothing when it does not exist.
func RemoveNetworkByName(dc *pt.DockerClient, name string) error {
	n, err := GetNetworkByName(dc, name)
	if err != nil {
		return nil
	}
	if err := dc.Cli.NetworkRemove(dc.Ctx, n.ID); err != nil {
		return fmt.Errorf("error removing network '%s': %v", name, err)
	}
	return nil
}
