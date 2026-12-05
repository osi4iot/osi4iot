package networks

import (
	"testing"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

func TestBlenderNetwork(t *testing.T) {
	pd := &pt.PlatformData{}
	if _, ok := GenerateNetworks(pd)[BlenderNetworkName]; ok {
		t.Error("blender_net without the Blender service")
	}
	pd.PlatformInfo.BlenderEnabled = true
	n, ok := GenerateNetworks(pd)[BlenderNetworkName]
	if !ok || !n.Internal || n.Driver != "overlay" || n.Name != BlenderNetworkName {
		t.Errorf("blender_net %+v", n)
	}
	if GenerateNetworks(pd)["internal_net"].Internal {
		t.Error("internal_net must keep its way out")
	}
}
