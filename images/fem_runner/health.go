package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/nats-io/nats.go"
)

// The health of a replica, for the HEALTHCHECK of its image (the CLI waits for every container to be healthy): while
// it is connected to NATS it touches a file every healthEvery, and "fem_runner health" says whether it did so lately.
var healthFile = filepath.Join(os.TempDir(), "fem_runner.alive")

const (
	healthEvery  = 10 * time.Second
	healthMaxAge = 45 * time.Second
)

// keepHealthy touches the file while nc is connected, until ctx ends.
func keepHealthy(ctx context.Context, nc *nats.Conn, file string, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		if nc.IsConnected() {
			now := time.Now()
			if err := os.Chtimes(file, now, now); err != nil {
				_ = os.WriteFile(file, nil, 0o644)
			}
		}
		select {
		case <-ctx.Done():
			_ = os.Remove(file)
			return
		case <-tick.C:
		}
	}
}

// checkHealth is nil when the file was touched within maxAge.
func checkHealth(file string, maxAge time.Duration) error {
	info, err := os.Stat(file)
	if err != nil {
		return fmt.Errorf("not connected to NATS yet: %w", err)
	}
	if age := time.Since(info.ModTime()); age > maxAge {
		return fmt.Errorf("not connected to NATS for %s", age.Round(time.Second))
	}
	return nil
}
