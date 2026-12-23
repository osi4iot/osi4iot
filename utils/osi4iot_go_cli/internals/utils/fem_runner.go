package utils

import (
	"fmt"
	"regexp"
	"slices"

	osi_types "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

// fem_runner: the long FEM calculations of the platform, taken from a JetStream queue (images/fem_runner,
// docs/fem_runner.md). Optional: 'osi4iot service fem_runner on|off' (PlatformInfo.FemRunnerEnabled). Each replica
// calculates one job at a time with all its CPUs: its resources are those of the largest job.
const (
	FemRunnerServiceName  = "fem_runner"
	DefaultFemRunnerImage = "ghcr.io/osi4iot/fem_runner:2.0.27"
	// the longest a job of the shared pool may take by default
	DefaultFemRunnerMaxSeconds = 3600
)

// DefaultFemRunnerServiceData: one replica of 4 CPUs and 8 GB
func DefaultFemRunnerServiceData() osi_types.ServiceData {
	return osi_types.ServiceData{
		ServiceName: FemRunnerServiceName,
		Image:       DefaultFemRunnerImage,
		Replicas:    1,
		Cpu:         "4.00CPU",
		Memory:      "8192.00Mb",
	}
}

// FemRunnerMaxSeconds is the longest a job of the shared pool may take.
func FemRunnerMaxSeconds(pi osi_types.PlatformInfo) int {
	if pi.FemRunnerMaxSeconds > 0 {
		return pi.FemRunnerMaxSeconds
	}
	return DefaultFemRunnerMaxSeconds
}

// EnsureFemRunner adds what a state file written before fem_runner lacks: its data as a service and its NKey of NATS;
// true when something was added.
func EnsureFemRunner(pd *osi_types.PlatformData) (bool, error) {
	changed := false
	pi := &pd.PlatformInfo
	if !slices.ContainsFunc(pi.ServicesData, func(s osi_types.ServiceData) bool { return s.ServiceName == FemRunnerServiceName }) {
		pi.ServicesData = append(pi.ServicesData, DefaultFemRunnerServiceData())
		changed = true
	}
	if pd.Certs.NatsCerts.FemRunnerNKeySeed == "" {
		public, seed, err := CreateUserNatsNkey()
		if err != nil {
			return changed, err
		}
		pd.Certs.NatsCerts.FemRunnerNKeyPublic, pd.Certs.NatsCerts.FemRunnerNKeySeed = public, seed
		changed = true
	}
	return changed, nil
}

// fem_runner_cfd: the replicas of fem_runner on the image of OpenFOAM that calculate the jobs cfd_wind, the wind around
// buildings (images/fem_runner_cfd, docs/cfd_viento.md), of every organization. Optional, and only with fem_runner:
// 'osi4iot service fem_cfd on|off' (PlatformInfo.FemCfdEnabled). Each replica calculates one job, its directions at
// once, one CPU each.
const (
	FemCfdServiceName       = "fem_runner_cfd"
	DefaultFemCfdImage      = "ghcr.io/osi4iot/fem_runner_cfd:2.0.27"
	DefaultFemCfdMaxSeconds = 14400
	// the pool of its replicas, in admin_api and in the label fem_pool of its FEM workers
	FemCfdPool = "cfd"
)

// DefaultFemCfdServiceData: one replica of 8 CPUs and 16 GB
func DefaultFemCfdServiceData() osi_types.ServiceData {
	return osi_types.ServiceData{
		ServiceName: FemCfdServiceName,
		Image:       DefaultFemCfdImage,
		Replicas:    1,
		Cpu:         "8.00CPU",
		Memory:      "16384.00Mb",
	}
}

// FemCfdMaxSeconds is the longest a job of fem_runner_cfd may take.
func FemCfdMaxSeconds(pi osi_types.PlatformInfo) int {
	if pi.FemCfdMaxSeconds > 0 {
		return pi.FemCfdMaxSeconds
	}
	return DefaultFemCfdMaxSeconds
}

// EnsureFemCfd adds the data of fem_runner_cfd as a service to a state file written before it; true when added.
func EnsureFemCfd(pd *osi_types.PlatformData) bool {
	pi := &pd.PlatformInfo
	if slices.ContainsFunc(pi.ServicesData, func(s osi_types.ServiceData) bool { return s.ServiceName == FemCfdServiceName }) {
		return false
	}
	pi.ServicesData = append(pi.ServicesData, DefaultFemCfdServiceData())
	return true
}

// FemCfdOn: fem_runner_cfd runs (it needs fem_runner: its NKey and its stream)
func FemCfdOn(pi osi_types.PlatformInfo) bool { return pi.FemRunnerEnabled && pi.FemCfdEnabled }

// Exclusive pools (docs/fem_runner.md, 6.4): the service fem_runner_<name> of each one, with the image of fem_runner.
const (
	FemSharedPool            = "shared"
	DefaultFemPoolMaxSeconds = 86400
	DefaultFemPoolCPUs       = 4
	DefaultFemPoolMemoryMB   = 8192
	maxFemPoolReplicas       = 100
	maxFemPoolMaxSeconds     = 30 * 24 * 3600
	femPoolServiceNamePrefix = "fem_runner_"
)

// femPoolName is fem_runner's (images/fem_runner/config.go) and admin_api's (FEM_POOL_NAME), without "shared" nor "cfd".
var femPoolName = regexp.MustCompile(`^[a-z0-9_-]{1,40}$`)

// FemPoolServiceName is the service of a pool.
func FemPoolServiceName(pool string) string { return femPoolServiceNamePrefix + pool }

// FindFemPool is the index of a pool in the state, -1 if it has none of that name.
func FindFemPool(pi osi_types.PlatformInfo, name string) int {
	return slices.IndexFunc(pi.FemPools, func(p osi_types.FemPool) bool { return p.Name == name })
}

// ValidateFemPool says what is wrong with a pool, nil if nothing.
func ValidateFemPool(p osi_types.FemPool) error {
	switch {
	case !femPoolName.MatchString(p.Name) || p.Name == FemSharedPool || p.Name == FemCfdPool:
		return fmt.Errorf("the name %q: lowercase letters, digits, _ and -, at most 40, and not %q nor %q", p.Name, FemSharedPool, FemCfdPool)
	case p.Replicas < 1 || p.Replicas > maxFemPoolReplicas:
		return fmt.Errorf("replicas: from 1 to %d", maxFemPoolReplicas)
	case p.CPUs < 1 || p.CPUs > 256:
		return fmt.Errorf("cpus: from 1 to 256 for each replica")
	case p.MemoryMB < 1024 || p.MemoryMB > 4<<20:
		return fmt.Errorf("memory: from 1024 to %d MB for each replica", 4<<20)
	case p.MaxSeconds < 1 || p.MaxSeconds > maxFemPoolMaxSeconds:
		return fmt.Errorf("max seconds: from 1 to %d (30 days)", maxFemPoolMaxSeconds)
	}
	return nil
}
