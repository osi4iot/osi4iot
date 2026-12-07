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

func TestBedrockProfile(t *testing.T) {
	both := modelProfile{temperature: true, topP: true}
	for path, want := range map[string]modelProfile{
		"/model/anthropic.claude-3-5-sonnet-20240620-v1:0/converse":                                            both,
		"/model/eu.anthropic.claude-3-7-sonnet-20250219-v1:0/converse-stream":                                  both,
		"/model/eu.anthropic.claude-new-v1:0/converse":                                                         {},
		"/model/global.anthropic.claude-opus-x/converse":                                                       {},
		"/model/us.amazon.nova-pro-v1:0/converse":                                                              both,
		"/model/meta.llama3-70b-instruct-v1:0/converse":                                                        both,
		"/model/arn%3Aaws%3Abedrock%3Aeu-west-1%3A1%3Ainference-profile%2Feu.amazon.nova-lite-v1%3A0/converse": both,
		"/model/some.new-model/converse":                                                                       {},
	} {
		if got := bedrockProfile(path); got != want {
			t.Errorf("%s: %+v, want %+v", path, got, want)
		}
	}
}

// A Bedrock model without a profile of its own gets no temperature (the SDK always sends it), through the SDK's own
// client, with one request per answer; one that takes it gets it.
func TestBedrockAdapter(t *testing.T) {
	var calls atomic.Int32
	var temperature atomic.Bool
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
		_, ok := body.InferenceConfig["temperature"]
		temperature.Store(ok)
		if body.InferenceConfig["maxTokens"] == nil {
			t.Errorf("inferenceConfig %v: maxTokens lost", body.InferenceConfig)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"output":{"message":{"role":"assistant","content":[{"text":"hola"}]}},"stopReason":"end_turn","usage":{"inputTokens":3,"outputTokens":1,"totalTokens":4}}`))
	}))
	defer srv.Close()

	ctx := context.Background()
	cfg, err := config.LoadDefaultConfig(ctx, config.WithRegion("eu-west-1"),
		config.WithHTTPClient(&http.Client{Transport: newBedrockAdapter(llmusage.Transport(srv.Client().Transport))}),
		config.WithBearerAuthTokenProvider(smithybearer.StaticTokenProvider{Token: smithybearer.Token{Value: "key"}}))
	if err != nil {
		t.Fatal(err)
	}
	cfg.AuthSchemePreference = []string{"httpBearerAuth"}
	cfg.BaseEndpoint = aws.String(srv.URL)
	cfg.RetryMaxAttempts = 1
	for model, want := range map[string]bool{"eu.anthropic.claude-new-v1:0": false, "eu.amazon.nova-pro-v1:0": true} {
		calls.Store(0)
		client, err := bedrock.NewClient(ctx, "key", bedrock.WithModel(model), bedrock.WithRegion("eu-west-1"), bedrock.WithAWSConfig(cfg))
		if err != nil {
			t.Fatal(err)
		}
		out, err := client.Generate(ctx, "hola")
		if err != nil || out != "hola" {
			t.Fatalf("%s: %q, %v", model, out, err)
		}
		if calls.Load() != 1 || temperature.Load() != want {
			t.Errorf("%s: %d requests, temperature sent %v", model, calls.Load(), temperature.Load())
		}
	}
}
