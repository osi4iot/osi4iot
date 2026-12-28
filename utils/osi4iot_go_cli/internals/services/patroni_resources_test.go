package services

import (
	"testing"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

// The databases were asked for as "patroni_admin", which is not in SERVICES_DATA: they had no reservation.
func TestPatroniReservesItsSizeWithoutLimits(t *testing.T) {
	pd := &pt.PlatformData{}
	pd.PlatformInfo.NumPatroniAdminNodes, pd.PlatformInfo.NumPatroniMetricsNodes = 1, 1
	pd.PlatformInfo.ServicesData = []pt.ServiceData{
		{ServiceName: "patroni_admin1", Replicas: 1, Cpu: "0.25CPU", Memory: "500Mb"},
		{ServiceName: "patroni_metrics1", Replicas: 1, Cpu: "1.00CPU", Memory: "2000Mb"},
	}
	for name, want := range map[string][2]int64{"patroni_admin1": {25e7, 500 << 20}, "patroni_metrics1": {1e9, 2000 << 20}} {
		all := PatroniAdminServices(pd, pt.SwarmData{})
		if name == "patroni_metrics1" {
			all = PatroniMetricsServices(pd, pt.SwarmData{})
		}
		r := all[name].TaskTemplate.Resources
		if r.Reservations.NanoCPUs != want[0] || r.Reservations.MemoryBytes != want[1] || r.Limits.NanoCPUs != 0 || r.Limits.MemoryBytes != 0 {
			t.Errorf("%s: %+v %+v", name, r.Reservations, r.Limits)
		}
	}
}
