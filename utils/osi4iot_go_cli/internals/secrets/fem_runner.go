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

var femRunnerConfigTmpl = `mode: "prod"
domainName: "{{ .DomainName }}"
numStreamReplicas: {{ .NumStreamReplicas }}
maxSeconds: {{ .MaxSeconds }}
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
	pi := pd.PlatformInfo
	s3Key := utils.S3CredentialsFor(pi, utils.S3ConsumerPipelines)
	params := struct {
		DomainName        string
		NumStreamReplicas int
		MaxSeconds        int
		ServersURL        []string
		NKeySeed          string
		S3                AwsS3Config
	}{
		DomainName:        pi.DomainName,
		NumStreamReplicas: utils.NatsStreamReplicas(numNatsReplicas),
		MaxSeconds:        utils.FemRunnerMaxSeconds(pi),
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
