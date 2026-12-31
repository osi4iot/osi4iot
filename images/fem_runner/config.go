package main

import (
	"errors"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// Config is the configuration of a replica: the file that the CLI gives the service as a secret (FEM_RUNNER_CONFIG,
// /run/secrets/fem_runner_config.yml by default).
type Config struct {
	Mode              string       `yaml:"mode"` // "prod": NATS over TLS
	DomainName        string       `yaml:"domainName"`
	NATS              NATSConfig   `yaml:"nats"`
	NumStreamReplicas int          `yaml:"numStreamReplicas"`
	AwsS3             AwsS3Config  `yaml:"awsS3"`
	Pool              string       `yaml:"pool"`          // "": the shared pool; otherwise an exclusive one
	MaxSeconds        int          `yaml:"maxSeconds"`    // the longest a job may take: 3600 shared, 86400 exclusive by default
	MaxSecondsCFD     int          `yaml:"maxSecondsCfd"` // the longest a job cfd_wind may take: 14400 shared, maxSeconds in an exclusive pool by default
	MaxSecondsLES     int          `yaml:"maxSecondsLes"` // and one with its transient method: 86400 shared, maxSeconds in an exclusive pool by default
	MaxMemoryMB       int          `yaml:"maxMemoryMB"`   // what the matrices of a job may take; 0: 80 % of the container's memory
	WorkDir           string       `yaml:"workDir"`       // where the jobs are calculated: temporary, the results go to S3
	Femgo             string       `yaml:"femgo"`         // the femgo built with MUMPS
	MemoryMB          int          `yaml:"-"`             // what the replica has; 0: not known
	Replica           string       `yaml:"-"`
	Timing            timingConfig `yaml:"-"`
}

type NATSConfig struct {
	ServersUrl      []string      `yaml:"serversUrl"`
	NKeySeed        string        `yaml:"nkeySeed"`
	Timeout         time.Duration `yaml:"timeout"`
	UseCustomCACert string        `yaml:"useCustomCACert"`
}

type AwsS3Config struct {
	AccessKeyId     string `yaml:"accessKeyId"`
	SecretAccessKey string `yaml:"secretAccessKey"`
	Region          string `yaml:"region"`
	Bucket          string `yaml:"bucket"`
	Endpoint        string `yaml:"endpoint"`
}

// timingConfig are the intervals of a job, shorter in the tests.
type timingConfig struct {
	AckWait    time.Duration // without news of the replica for this long, JetStream gives the job to another one
	Heartbeat  time.Duration // how often the replica says that it goes on
	Progress   time.Duration // how often the progress is told, at most
	StopGrace  time.Duration // after SIGTERM, the process is killed if it has not ended in this time
	RetryDelay time.Duration // a job that failed by something else than its model is tried again after this
	Fetch      time.Duration // how long a request for a job waits
}

var defaultTiming = timingConfig{
	AckWait:    2 * time.Minute,
	Heartbeat:  30 * time.Second,
	Progress:   3 * time.Second,
	StopGrace:  15 * time.Second,
	RetryDelay: 10 * time.Second,
	Fetch:      30 * time.Second,
}

// the name of an exclusive pool (in the subjects and the name of the consumer)
var poolName = regexp.MustCompile(`^[a-z0-9_-]{1,40}$`)

const (
	defaultSharedMaxSeconds    = 3600
	defaultExclusiveMaxSeconds = 86400
	defaultCFDMaxSeconds       = 14400
	defaultLESMaxSeconds       = 86400
	// the wind around buildings, with OpenFOAM (cfd.go), and its transient method (package cfd of fem_go_lib): hours for
	// each direction
	cfdKind   = "cfd_wind"
	lesMethod = "les"
	// the FEM models of the digital twins read or meshed here (docs/modelos_fem.md), with Gmsh the CAD files
	prepareKind       = "prepare"
	prepareMaxSeconds = 900
)

func loadConfig(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var c Config
	if err := yaml.Unmarshal(data, &c); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	c.Replica, _ = os.Hostname()
	return &c, c.complete()
}

// complete checks the configuration and gives the defaults.
func (c *Config) complete() error {
	if len(c.NATS.ServersUrl) == 0 {
		return errors.New("nats.serversUrl is needed")
	}
	if c.NATS.Timeout <= 0 {
		c.NATS.Timeout = 10 * time.Second
	}
	if c.NumStreamReplicas <= 0 {
		c.NumStreamReplicas = 1
	}
	if c.AwsS3.Bucket == "" {
		return errors.New("awsS3.bucket is needed")
	}
	if c.Pool != "" && (!poolName.MatchString(c.Pool) || c.Pool == "shared") {
		return fmt.Errorf("pool %q: lowercase letters, digits, _ and -, at most 40, not shared", c.Pool)
	}
	if c.MaxSeconds <= 0 {
		c.MaxSeconds = defaultSharedMaxSeconds
		if c.Pool != "" {
			c.MaxSeconds = defaultExclusiveMaxSeconds
		}
	}
	if c.MaxSecondsCFD <= 0 {
		c.MaxSecondsCFD = defaultCFDMaxSeconds
		if c.Pool != "" {
			c.MaxSecondsCFD = c.MaxSeconds
		}
	}
	if c.MaxSecondsLES <= 0 {
		c.MaxSecondsLES = defaultLESMaxSeconds
		if c.Pool != "" {
			c.MaxSecondsLES = c.MaxSeconds
		}
	}
	c.MemoryMB = replicaMemoryMB()
	if c.MaxMemoryMB <= 0 {
		c.MaxMemoryMB = defaultMaxMemoryMB(c.MemoryMB)
	}
	if c.WorkDir == "" {
		c.WorkDir = os.TempDir() + "/fem_runner"
	}
	if c.Femgo == "" {
		c.Femgo = "femgo"
	}
	if c.Replica == "" {
		c.Replica = "fem_runner"
	}
	if c.Timing == (timingConfig{}) {
		c.Timing = defaultTiming
	}
	return nil
}

// defaultMaxMemoryMB is 80 % of the memory the replica has, 4096 MB when it is not known.
func defaultMaxMemoryMB(memoryMB int) int {
	if memoryMB <= 0 {
		return 4096
	}
	return memoryMB * 8 / 10
}

// replicaMemoryMB is the memory the replica really has: the limit of its container (cgroup v2, or v1) or the memory of
// the machine, the smaller; 0 when neither can be read.
func replicaMemoryMB() int {
	return memoryFrom([]string{"/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"}, "/proc/meminfo")
}

func memoryFrom(limitFiles []string, meminfo string) int {
	var bytes int64
	for _, f := range limitFiles {
		data, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		// "max" (v2) or a huge number (v1) when the container has no limit
		if n, err := strconv.ParseInt(strings.TrimSpace(string(data)), 10, 64); err == nil && n > 0 && n < 1<<60 {
			bytes = n
			break
		}
	}
	if data, err := os.ReadFile(meminfo); err == nil {
		for line := range strings.Lines(string(data)) {
			if f := strings.Fields(line); len(f) >= 2 && f[0] == "MemTotal:" {
				if kb, err := strconv.ParseInt(f[1], 10, 64); err == nil && kb > 0 && (bytes == 0 || kb<<10 < bytes) {
					bytes = kb << 10
				}
				break
			}
		}
	}
	return int(bytes >> 20)
}

// The subjects and streams of the jobs (docs/fem_runner.md). admin_api publishes the jobs in FEM_JOBS, which this
// service creates, and consumes the events in FEM_JOB_EVENTS, which admin_api creates (in its natsConfig.ts, with the
// same names).
const (
	jobsStream    = "FEM_JOBS"
	jobsSubjects  = "femjobs.>"
	sharedSubject = "femjobs.shared.>"
	eventsStream  = "FEM_JOB_EVENTS"
	cancelSubject = "femrunner.cancel." // + the job's id, a core NATS message of admin_api
	jobsMaxAge    = 7 * 24 * time.Hour
	maxAttempts   = 5 // the times a job is tried, interruptions included
	// a study goes on from the checkpoints of its points: it is tried while it makes progress, up to maxStudyAttempts,
	// and fails after maxStalled attempts in a row without a new point
	maxStudyAttempts = 20
	maxStalled       = 3
	consumerMaxRetry = maxStudyAttempts + 1
)

// maxSecondsOf is the longest a job of a kind (and method, for a cfd_wind) may take.
func (c *Config) maxSecondsOf(kind, method string) int {
	switch {
	case kind == cfdKind && method == lesMethod:
		return c.MaxSecondsLES
	case kind == cfdKind:
		return c.MaxSecondsCFD
	case kind == prepareKind:
		return min(prepareMaxSeconds, c.MaxSeconds)
	}
	return c.MaxSeconds
}

// subjects of the pool: what its consumer takes.
func (c *Config) poolSubject() string {
	if c.Pool == "" {
		return sharedSubject
	}
	return "femjobs.pool." + c.Pool + ".>"
}

func (c *Config) consumerName() string {
	if c.Pool == "" {
		return "fem_runner_shared"
	}
	return "fem_runner_pool_" + c.Pool
}

// poolLabel is what the events and the usage call the pool.
func (c *Config) poolLabel() string {
	if c.Pool == "" {
		return "shared"
	}
	return c.Pool
}
