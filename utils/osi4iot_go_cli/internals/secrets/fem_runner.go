package secrets

import (
	"bytes"
	"fmt"
	"text/template"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// FemRunnerSecretKey is the configuration of fem_runner (images/fem_runner/config.go), a file in the containers at
// FemRunnerConfigFile.
const (
	FemRunnerSecretKey  = "fem_runner_config"
	FemRunnerConfigFile = "/run/secrets/fem_runner_config.yml"
)

// FemCfdSecretKey is the configuration of fem_runner_cfd, in its containers at FemRunnerConfigFile too.
const FemCfdSecretKey = "fem_cfd_config"

// FemPoolSecretKey is the configuration of an exclusive pool, in its containers at FemRunnerConfigFile too.
func FemPoolSecretKey(pool string) string { return "fem_pool_config_" + pool }

var femRunnerConfigTmpl = `mode: "prod"
domainName: "{{ .DomainName }}"
numStreamReplicas: {{ .NumStreamReplicas }}
maxSeconds: {{ .MaxSeconds }}
{{- if .Pool }}
pool: "{{ .Pool }}"
{{- end }}
workDir: "/tmp/fem_runner"
femgo: "femgo"

nats:
  serversUrl:
{{- range .ServersURL }}
    - "{{ . }}"
{{- end }}
  nkeySeed: "{{ .NKeySeed }}"
  timeout: 15s

awsS3:
  accessKeyId: "{{ .S3.AccessKeyId }}"
  secretAccessKey: "{{ .S3.SecretAccessKey }}"
  region: "{{ .S3.Region }}"
  bucket: "{{ .S3.Bucket }}"
  endpoint: "{{ .S3.Endpoint }}"
`

// FemRunnerConfig is the configuration of the shared pool. It reaches the bucket with the key of pipelines: both
// read and write the results of the same folders.
func FemRunnerConfig(pd *pt.PlatformData, numNatsReplicas int) (string, error) {
	return femRunnerConfig(pd, numNatsReplicas, "", utils.FemRunnerMaxSeconds(pd.PlatformInfo))
}

// FemPoolConfig is the configuration of an exclusive pool: the same as the shared one's, with its name and its
// longest job.
func FemPoolConfig(pd *pt.PlatformData, numNatsReplicas int, p pt.FemPool) (string, error) {
	return femRunnerConfig(pd, numNatsReplicas, p.Name, p.MaxSeconds)
}

// FemCfdConfig is the configuration of fem_runner_cfd: the shared one's with its longest job (the image says that it
// takes the jobs cfd_wind: FEM_RUNNER_KINDS).
func FemCfdConfig(pd *pt.PlatformData, numNatsReplicas int) (string, error) {
	return femRunnerConfig(pd, numNatsReplicas, "", utils.FemCfdMaxSeconds(pd.PlatformInfo))
}

// CreateFemCfdConfigSecret is the secret of fem_runner_cfd.
func CreateFemCfdConfigSecret(pd *pt.PlatformData, numNatsReplicas int) pt.Secret {
	cfg, _ := FemCfdConfig(pd, numNatsReplicas)
	return pt.Secret{Name: fmt.Sprintf("%s_%s", FemCfdSecretKey, utils.GetMD5Hash(cfg)), Data: cfg}
}

// CreateFemPoolConfigSecret is the secret of an exclusive pool.
func CreateFemPoolConfigSecret(pd *pt.PlatformData, numNatsReplicas int, p pt.FemPool) pt.Secret {
	cfg, _ := FemPoolConfig(pd, numNatsReplicas, p)
	return pt.Secret{Name: fmt.Sprintf("%s_%s", FemPoolSecretKey(p.Name), utils.GetMD5Hash(cfg)), Data: cfg}
}

func femRunnerConfig(pd *pt.PlatformData, numNatsReplicas int, pool string, maxSeconds int) (string, error) {
	pi := pd.PlatformInfo
	s3Key := utils.S3CredentialsFor(pi, utils.S3ConsumerPipelines)
	params := struct {
		DomainName        string
		NumStreamReplicas int
		MaxSeconds        int
		Pool              string
		ServersURL        []string
		NKeySeed          string
		S3                AwsS3Config
	}{
		DomainName:        pi.DomainName,
		NumStreamReplicas: utils.NatsStreamReplicas(numNatsReplicas),
		MaxSeconds:        maxSeconds,
		Pool:              pool,
		ServersURL:        NatsSeedServers(pd, numNatsReplicas, ""),
		NKeySeed:          pd.Certs.NatsCerts.FemRunnerNKeySeed,
		S3: AwsS3Config{
			AccessKeyId:     s3Key.AccessKeyID,
			SecretAccessKey: s3Key.SecretAccessKey,
			Region:          utils.S3Region(pi),
			Bucket:          pi.S3BucketName,
			Endpoint:        utils.S3Endpoint(pi),
		},
	}
	tmpl, err := template.New("femRunnerConfig").Parse(femRunnerConfigTmpl)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err := tmpl.Execute(&buf, params); err != nil {
		return "", err
	}
	return buf.String(), nil
}

func CreateFemRunnerConfigSecret(pd *pt.PlatformData, numNatsReplicas int) pt.Secret {
	cfg, _ := FemRunnerConfig(pd, numNatsReplicas)
	return pt.Secret{Name: fmt.Sprintf("%s_%s", FemRunnerSecretKey, utils.GetMD5Hash(cfg)), Data: cfg}
}
