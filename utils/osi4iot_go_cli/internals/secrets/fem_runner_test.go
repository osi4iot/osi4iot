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
