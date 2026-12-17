// fem_runner calculates the long FEM jobs of the platform (docs/fem_runner.md): it takes them from the JetStream queue
// FEM_JOBS, one at a time, calculates each one with femgo and all the CPUs of the replica, leaves the results in the
// bucket and tells what happens in FEM_JOB_EVENTS. It holds no state of its own: a job that a replica leaves goes back to
// the queue. It only reaches NATS and the bucket; admin_api keeps the jobs, their usage and the slides.
package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nkeys"
)

func main() {
	if len(os.Args) == 2 && os.Args[1] == "health" { // the HEALTHCHECK of the image
		if err := checkHealth(healthFile, healthMaxAge); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	path := os.Getenv("FEM_RUNNER_CONFIG")
	if path == "" {
		path = "/run/secrets/fem_runner_config.yml"
	}
	cfg, err := loadConfig(path)
	if err != nil {
		log.Error("The configuration could not be read", "error", err)
		os.Exit(1)
	}
	if err := run(cfg, log); err != nil {
		log.Error("fem_runner stopped", "error", err)
		os.Exit(1)
	}
}

func run(cfg *Config, log *slog.Logger) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := removeLeft(cfg.WorkDir); err != nil {
		return err
	}
	nc, err := connect(cfg)
	if err != nil {
		return err
	}
	defer nc.Drain()
	go keepHealthy(ctx, nc, healthFile, healthEvery)
	store, err := newS3Storage(ctx, cfg.AwsS3)
	if err != nil {
		return err
	}
	r, err := NewRunner(cfg, nc, store, log)
	if err != nil {
		return err
	}
	return r.Run(ctx)
}

func connect(cfg *Config) (*nats.Conn, error) {
	opts := []nats.Option{nats.Timeout(cfg.NATS.Timeout), nats.Name("fem_runner " + cfg.Replica), nats.MaxReconnects(-1)}
	if cfg.NATS.NKeySeed != "" {
		kp, err := nkeys.FromSeed([]byte(cfg.NATS.NKeySeed))
		if err != nil {
			return nil, fmt.Errorf("the NKey seed: %w", err)
		}
		public, err := kp.PublicKey()
		if err != nil {
			return nil, err
		}
		opts = append(opts, nats.Nkey(public, kp.Sign))
	}
	if cfg.Mode == "prod" {
		roots, err := x509.SystemCertPool()
		if err != nil || roots == nil {
			roots = x509.NewCertPool()
		}
		if cfg.NATS.UseCustomCACert == "Yes" {
			pem, err := os.ReadFile("/etc/nats/ca.pem")
			if err != nil {
				return nil, fmt.Errorf("ca.pem: %w", err)
			}
			if !roots.AppendCertsFromPEM(pem) {
				return nil, fmt.Errorf("ca.pem has no certificate")
			}
		}
		opts = append(opts, nats.Secure(&tls.Config{ServerName: cfg.DomainName, MinVersion: tls.VersionTLS12, RootCAs: roots}))
	}
	return nats.Connect(strings.Join(cfg.NATS.ServersUrl, ","), opts...)
}
