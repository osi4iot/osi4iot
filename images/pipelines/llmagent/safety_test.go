package llmagent

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"pipelines/logger"
)

// OpenAI's API gets a safety_identifier per user (a hash, not the name); other OpenAI-compatible APIs do not.
func TestSafetyIdentifier(t *testing.T) {
	f := newParamFixer(logger.NewLogger())
	send := func(url, user string) map[string]any {
		ctx := withSafetyIdentifier(context.Background(), user)
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, url, strings.NewReader(`{"model":"gpt-6.2-sol","messages":[]}`))
		var got map[string]any
		_, _ = f.middleware()(req, func(r *http.Request) (*http.Response, error) {
			b, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(b, &got)
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("{}"))}, nil
		})
		return got
	}
	a := send("https://api.openai.com/v1/chat/completions", "dicapua")
	id, _ := a["safety_identifier"].(string)
	if len(id) != 32 || strings.Contains(id, "dicapua") {
		t.Errorf("safety_identifier %q", id)
	}
	if b := send("https://api.openai.com/v1/chat/completions", "other"); b["safety_identifier"] == id {
		t.Error("two users, one identifier")
	}
	if o := send("https://openrouter.ai/api/v1/chat/completions", "dicapua"); o["safety_identifier"] != nil {
		t.Error("OpenRouter got a safety_identifier")
	}
	if n := send("https://api.openai.com/v1/chat/completions", ""); n["safety_identifier"] != nil {
		t.Error("no user, no identifier")
	}
	msg := explainSafetyBlock(`400 Bad Request {"message": "Your request was flagged by our safety system.", "code": "pc_blocked"}`)
	if !strings.Contains(msg, "another model") || explainSafetyBlock("timeout") != "timeout" {
		t.Errorf("explained %q", msg)
	}
}

func TestBedrockRegion(t *testing.T) {
	for url, want := range map[string]string{
		"https://bedrock-runtime.eu-west-1.amazonaws.com": "eu-west-1", "https://bedrock-runtime.eu-central-1.amazonaws.com/": "eu-central-1",
		"eu-south-2": "eu-south-2", "": "us-east-1", "https://bedrock.ap-northeast-1.amazonaws.com": "ap-northeast-1",
	} {
		if got := BedrockRegion(url); got != want {
			t.Errorf("%q: %q, want %q", url, got, want)
		}
	}
}
