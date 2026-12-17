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
	Pool              string       `yaml:"pool"`        // "": the shared pool; otherwise an exclusive one
	MaxSeconds        int          `yaml:"maxSeconds"`  // the longest a job may take: 3600 shared, 86400 exclusive by default
	MaxMemoryMB       int          `yaml:"maxMemoryMB"` // what the matrices of a job may take; 0: 80 % of the container's memory
	WorkDir           string       `yaml:"workDir"`     // where the jobs are calculated: temporary, the results go to S3
	Femgo             string       `yaml:"femgo"`       // the femgo built with MUMPS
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
	Progress:   10 * time.Second,
	StopGrace:  15 * time.Second,
	RetryDelay: 10 * time.Second,
	Fetch:      30 * time.Second,
}

// the name of an exclusive pool (in the subjects and the name of the consumer)
var poolName = regexp.MustCompile(`^[a-z0-9_-]{1,40}$`)

const (
	defaultSharedMaxSeconds    = 3600
	defaultExclusiveMaxSeconds = 86400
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
	if c.Pool != "" && !poolName.MatchString(c.Pool) {
		return fmt.Errorf("pool %q: lowercase letters, digits, _ and -, at most 40", c.Pool)
	}
	if c.MaxSeconds <= 0 {
		c.MaxSeconds = defaultSharedMaxSeconds
		if c.Pool != "" {
			c.MaxSeconds = defaultExclusiveMaxSeconds
		}
	}
	if c.MaxMemoryMB <= 0 {
		c.MaxMemoryMB = defaultMaxMemoryMB()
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

// defaultMaxMemoryMB is 80 % of the memory of the container (cgroup v2), or 4096 MB when it has no limit.
func defaultMaxMemoryMB() int {
	data, err := os.ReadFile("/sys/fs/cgroup/memory.max")
	if err != nil {
		return 4096
	}
	n, err := strconv.ParseInt(strings.TrimSpace(string(data)), 10, 64)
	if err != nil || n <= 0 {
		return 4096
	}
	return int(n * 8 / 10 >> 20)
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
