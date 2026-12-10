//go:build !linux

package nodes

// threadCPU is not measured outside Linux (the service runs on Linux).
func threadCPU() (float64, bool) { return 0, false }
