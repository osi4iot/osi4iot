package utils

import (
	"testing"

	"github.com/docker/docker/api/types/swarm"
)

func TestResourcesText(t *testing.T) {
	reservation := &swarm.Resources{NanoCPUs: 25e7, MemoryBytes: 500 << 20}
	for _, c := range []struct {
		what            string
		r               *swarm.ResourceRequirements
		reserved, limit string
	}{
		{"a database", &swarm.ResourceRequirements{Reservations: reservation, Limits: &swarm.Limit{}}, "0.25 CPUs, 500 MB", "none"},
		{"with a CPU limit by hand", &swarm.ResourceRequirements{Reservations: reservation, Limits: &swarm.Limit{NanoCPUs: 2e9}}, "0.25 CPUs, 500 MB", "2.00 CPUs, no memory"},
		{"nothing", nil, "none", "none"},
	} {
		if reserved, limit := ResourcesText(c.r); reserved != c.reserved || limit != c.limit {
			t.Errorf("%s: %q, %q", c.what, reserved, limit)
		}
	}
}
