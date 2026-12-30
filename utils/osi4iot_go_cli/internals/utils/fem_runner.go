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
	DefaultFemRunnerImage = "ghcr.io/osi4iot/fem_runner:2.0.35"
	// the longest a job of the shared pool may take by default
	DefaultFemRunnerMaxSeconds = 3600
	// and one cfd_wind, the wind around buildings with OpenFOAM (docs/cfd_viento.md)
	DefaultFemCfdMaxSeconds = 14400
	// and one with its transient method (les), hours for each direction
	DefaultFemLesMaxSeconds = 86400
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

// FemCfdMaxSeconds is the longest a job cfd_wind of the shared pool may take.
func FemCfdMaxSeconds(pi osi_types.PlatformInfo) int {
	if pi.FemCfdMaxSeconds > 0 {
		return pi.FemCfdMaxSeconds
	}
	return DefaultFemCfdMaxSeconds
}

// FemLesMaxSeconds is the longest one with the transient method may take.
func FemLesMaxSeconds(pi osi_types.PlatformInfo) int {
	if pi.FemLesMaxSeconds > 0 {
		return pi.FemLesMaxSeconds
	}
	return DefaultFemLesMaxSeconds
}

// FemRunnerTimes are the longest jobs of the shared pool asked in the CLI, in seconds (0: as they are): any job, a wind
// around buildings and one with its transient method
type FemRunnerTimes struct{ Job, Cfd, Les int }

// Set writes down those asked.
func (t FemRunnerTimes) Set(pi *osi_types.PlatformInfo) {
	if t.Job > 0 {
		pi.FemRunnerMaxSeconds = t.Job
	}
	if t.Cfd > 0 {
		pi.FemCfdMaxSeconds = t.Cfd
	}
	if t.Les > 0 {
		pi.FemLesMaxSeconds = t.Les
	}
}

// Changes says whether any of those asked is not the one there is.
func (t FemRunnerTimes) Changes(pi osi_types.PlatformInfo) bool {
	return (t.Job > 0 && t.Job != FemRunnerMaxSeconds(pi)) || (t.Cfd > 0 && t.Cfd != FemCfdMaxSeconds(pi)) ||
		(t.Les > 0 && t.Les != FemLesMaxSeconds(pi))
}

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

// femPoolName is fem_runner's (images/fem_runner/config.go) and admin_api's (FEM_POOL_NAME), without "shared".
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
	case !femPoolName.MatchString(p.Name) || p.Name == FemSharedPool:
		return fmt.Errorf("the name %q: lowercase letters, digits, _ and -, at most 40, and not %q", p.Name, FemSharedPool)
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
