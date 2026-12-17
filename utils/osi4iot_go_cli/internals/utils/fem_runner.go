package utils

import (
	"slices"

	osi_types "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
)

// fem_runner: the long FEM calculations of the platform, taken from a JetStream queue (images/fem_runner,
// docs/fem_runner.md). Optional: 'osi4iot service fem_runner on|off' (PlatformInfo.FemRunnerEnabled). Each replica
// calculates one job at a time with all its CPUs: its resources are those of the largest job.
const (
	FemRunnerServiceName  = "fem_runner"
	DefaultFemRunnerImage = "ghcr.io/osi4iot/fem_runner:1.0.0"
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
