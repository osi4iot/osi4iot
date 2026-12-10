package utils

import (
	"slices"

	osi_types "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

// The Blender service: a headless Blender (images/blender) for the MCP server of Blender of the AI agents, which
// runs in pipelines. Optional: 'osi4iot service blender on|off' (PlatformInfo.BlenderEnabled).
const (
	BlenderServiceName  = "blender"
	DefaultBlenderImage = "ghcr.io/osi4iot/blender:2.0.0"
	// BlenderPort is where the add-on of Blender listens (BLENDER_MCP_PORT of pipelines)
	BlenderPort = "9876"
)

// DefaultBlenderServiceData: one replica (one Blender scene at a time) with room for a scene and its renders
func DefaultBlenderServiceData() osi_types.ServiceData {
	return osi_types.ServiceData{
		ServiceName: BlenderServiceName,
		Image:       DefaultBlenderImage,
		Replicas:    1,
		Cpu:         "1.00CPU",
		Memory:      "2048.00Mb",
	}
}

// EnsureBlenderServiceData adds the data of the Blender service to a state file written before it existed; true when
// it was added.
func EnsureBlenderServiceData(pi *osi_types.PlatformInfo) bool {
	if slices.ContainsFunc(pi.ServicesData, func(s osi_types.ServiceData) bool { return s.ServiceName == BlenderServiceName }) {
		return false
	}
	pi.ServicesData = append(pi.ServicesData, DefaultBlenderServiceData())
	return true
}
