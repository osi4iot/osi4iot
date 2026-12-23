package secrets

import (
	"strings"
	"testing"

	"gopkg.in/yaml.v3"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// The configuration that fem_runner reads (images/fem_runner/config.go): the same fields.
func TestFemRunnerConfig(t *testing.T) {
	pd := &pt.PlatformData{}
	pd.PlatformInfo.DomainName = "iot.example.com"
	pd.PlatformInfo.S3BucketName = "bucket"
	pd.PlatformInfo.FemRunnerMaxSeconds = 7200
	pd.Certs.NatsCerts.FemRunnerNKeySeed = "SUSEED"
	text, err := FemRunnerConfig(pd, 3)
	if err != nil {
		t.Fatal(err)
	}
	var c struct {
		Mode              string `yaml:"mode"`
		DomainName        string `yaml:"domainName"`
		NumStreamReplicas int    `yaml:"numStreamReplicas"`
		MaxSeconds        int    `yaml:"maxSeconds"`
		WorkDir           string `yaml:"workDir"`
		Femgo             string `yaml:"femgo"`
		NATS              struct {
			ServersUrl []string `yaml:"serversUrl"`
			NKeySeed   string   `yaml:"nkeySeed"`
			Timeout    string   `yaml:"timeout"`
		} `yaml:"nats"`
		AwsS3 struct {
			AccessKeyId     string `yaml:"accessKeyId"`
			SecretAccessKey string `yaml:"secretAccessKey"`
			Region          string `yaml:"region"`
			Bucket          string `yaml:"bucket"`
			Endpoint        string `yaml:"endpoint"`
		} `yaml:"awsS3"`
	}
	dec := yaml.NewDecoder(strings.NewReader(text))
	dec.KnownFields(true)
	if err := dec.Decode(&c); err != nil {
		t.Fatalf("%v\n%s", err, text)
	}
	if c.Mode != "prod" || c.MaxSeconds != 7200 || c.NATS.NKeySeed != "SUSEED" || len(c.NATS.ServersUrl) != 3 ||
		c.AwsS3.Bucket != "bucket" || c.NumStreamReplicas != utils.NatsStreamReplicas(3) || c.Femgo != "femgo" {
		t.Errorf("%+v", c)
	}
	pd.PlatformInfo.FemRunnerMaxSeconds = 0
	if text, _ := FemRunnerConfig(pd, 1); !strings.Contains(text, "maxSeconds: 3600") {
		t.Errorf("the default: %s", text)
	}
	if !strings.Contains(CreateAuthCalloutSecret(pd).Data, "FEM_RUNNER_NATS_NKEY_PUBLIC=") {
		t.Error("auth_callout does not learn the key of fem_runner")
	}
}

// An exclusive pool: its name and its longest job; the shared pool's has no pool.
func TestFemPoolConfig(t *testing.T) {
	pd := &pt.PlatformData{}
	pd.Certs.NatsCerts.FemRunnerNKeySeed = "SUSEED"
	shared, _ := FemRunnerConfig(pd, 1)
	if strings.Contains(shared, "pool:") {
		t.Errorf("the shared pool has a pool: %s", shared)
	}
	text, err := FemPoolConfig(pd, 1, pt.FemPool{Name: "acme", MaxSeconds: 86400})
	if err != nil {
		t.Fatal(err)
	}
	var c struct {
		Pool       string `yaml:"pool"`
		MaxSeconds int    `yaml:"maxSeconds"`
	}
	if err := yaml.Unmarshal([]byte(text), &c); err != nil || c.Pool != "acme" || c.MaxSeconds != 86400 {
		t.Errorf("%+v %v\n%s", c, err, text)
	}
	secret := CreateFemPoolConfigSecret(pd, 1, pt.FemPool{Name: "acme", MaxSeconds: 86400})
	if !strings.HasPrefix(secret.Name, FemPoolSecretKey("acme")+"_") {
		t.Errorf("secret %s", secret.Name)
	}
}

// fem_runner_cfd: the shared configuration with its own longest job, and only while fem_runner is on
func TestFemCfdConfig(t *testing.T) {
	pd := &pt.PlatformData{}
	pd.PlatformInfo.S3BucketName = "bucket"
	text, err := FemCfdConfig(pd, 1)
	if err != nil || !strings.Contains(text, "maxSeconds: 14400") || strings.Contains(text, "pool:") {
		t.Fatalf("%v %s", err, text)
	}
	pd.PlatformInfo.FemCfdMaxSeconds = 600
	if text, _ := FemCfdConfig(pd, 1); !strings.Contains(text, "maxSeconds: 600") {
		t.Errorf("%s", text)
	}
	pd.PlatformInfo.FemCfdEnabled = true
	if utils.FemCfdOn(pd.PlatformInfo) {
		t.Error("fem_runner_cfd on without fem_runner")
	}
	pd.PlatformInfo.FemRunnerEnabled = true
	if !utils.FemCfdOn(pd.PlatformInfo) || !strings.HasPrefix(CreateFemCfdConfigSecret(pd, 1).Name, FemCfdSecretKey+"_") {
		t.Error("fem_runner_cfd")
	}
	if utils.ValidateFemPool(pt.FemPool{Name: "cfd", Replicas: 1, CPUs: 1, MemoryMB: 2048, MaxSeconds: 60}) == nil {
		t.Error("an exclusive pool called cfd")
	}
}
