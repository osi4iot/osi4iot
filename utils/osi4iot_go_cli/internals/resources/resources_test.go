package resources

import (
	"testing"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// fem_runner (the shared pool) gets the CPUs and memory of its data, as the other services: without them the
// service had no limits, and each job took the 4096 MB fem_runner assumes when it cannot see its container's.
func TestFemRunnerResources(t *testing.T) {
	pd := &pt.PlatformData{}
	pd.PlatformInfo.ServicesData = []pt.ServiceData{utils.DefaultFemRunnerServiceData()}
	r, ok := NewSvcResourcesMap(pd)[utils.FemRunnerServiceName]
	if !ok || r.NanoCPUs != 4e9 || r.MemoryBytes != 8192<<20 {
		t.Errorf("%v %+v", ok, r)
	}
}
