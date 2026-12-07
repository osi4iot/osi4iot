package llmagent

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Ingenimax/agent-sdk-go/pkg/llm/bedrock"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	smithybearer "github.com/aws/smithy-go/auth/bearer"

	"pipelines/llmusage"
)

// A Bedrock model that rejects temperature ("This model doesn't support the temperature field"): the request goes
// again without it, through the SDK's own client, and later requests go without it from the start.
func TestBedrockWithoutTemperature(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var body struct {
			InferenceConfig map[string]any `json:"inferenceConfig"`
		}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		if !strings.HasSuffix(r.URL.Path, "/converse") {
			t.Errorf("path %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		if _, ok := body.InferenceConfig["temperature"]; ok {
			w.Header().Set("X-Amzn-Errortype", "ValidationException")
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"message":"This model doesn't support the temperature field. Remove temperature and try again."}`))
			return
		}
		if body.InferenceConfig["maxTokens"] == nil {
			t.Errorf("inferenceConfig %v: maxTokens lost", body.InferenceConfig)
		}
		_, _ = w.Write([]byte(`{"output":{"message":{"role":"assistant","content":[{"text":"hola"}]}},"stopReason":"end_turn","usage":{"inputTokens":3,"outputTokens":1,"totalTokens":4}}`))
	}))
	defer srv.Close()

	ctx := context.Background()
	cfg, err := config.LoadDefaultConfig(ctx, config.WithRegion("eu-west-1"),
		config.WithHTTPClient(&http.Client{Transport: newBedrockFixer(llmusage.Transport(srv.Client().Transport), nil)}),
		config.WithBearerAuthTokenProvider(smithybearer.StaticTokenProvider{Token: smithybearer.Token{Value: "key"}}))
	if err != nil {
		t.Fatal(err)
	}
	cfg.AuthSchemePreference = []string{"httpBearerAuth"}
	cfg.BaseEndpoint = aws.String(srv.URL)
	cfg.RetryMaxAttempts = 1
	client, err := bedrock.NewClient(ctx, "key", bedrock.WithModel("eu.anthropic.claude-new-v1:0"), bedrock.WithRegion("eu-west-1"),
		bedrock.WithAWSConfig(cfg))
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		out, err := client.Generate(ctx, "hola")
		if err != nil || out != "hola" {
			t.Fatalf("%q, %v", out, err)
		}
	}
	if n := calls.Load(); n != 3 {
		t.Errorf("%d requests: 2 for the first answer, 1 for the second", n)
	}
}

func TestLearnBedrockFix(t *testing.T) {
	for text, want := range map[string]modelFixes{
		"This model doesn't support the temperature field. Remove temperature and try again.": {noTemperature: true},
		"`temperature` is deprecated for this model.":                                         {noTemperature: true},
		"topP is not supported for this model":                                                {noTopP: true},
		"Malformed input request: messages too long":                                          {},
	} {
		got, ok := learnBedrockFix(text, modelFixes{})
		if got != want || ok != (want != modelFixes{}) {
			t.Errorf("%q: %+v, %v", text, got, ok)
		}
	}
}
