package utils

import (
	"slices"
	"testing"

	osi_types "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

func TestBlenderServiceData(t *testing.T) {
	pd := &osi_types.PlatformData{}
	pd.PlatformInfo.ServicesData = []osi_types.ServiceData{{ServiceName: "pipelines"}, {ServiceName: "pgadmin4"}}
	pd.PlatformInfo.DeploymentMode = "development"
	if slices.Contains(GetAllServiceNames(pd), BlenderServiceName) {
		t.Error("blender listed while off")
	}
	// a state file of before: the data is added once
	if !EnsureBlenderServiceData(&pd.PlatformInfo) || EnsureBlenderServiceData(&pd.PlatformInfo) {
		t.Error("EnsureBlenderServiceData")
	}
	if slices.Contains(GetAllServiceNames(pd), BlenderServiceName) {
		t.Error("blender listed while off")
	}
	pd.PlatformInfo.BlenderEnabled = true
	if !slices.Contains(GetAllServiceNames(pd), BlenderServiceName) {
		t.Error("blender not listed while on")
	}
	if d := DefaultBlenderServiceData(); d.Replicas != 1 || d.Image != DefaultBlenderImage || d.Memory != "2048.00Mb" || d.Cpu != "1.00CPU" {
		t.Errorf("%+v", d)
	}
}
