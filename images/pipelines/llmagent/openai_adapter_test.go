package llmagent

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOpenAIProfile(t *testing.T) {
	for _, c := range []struct {
		host, model string
		want        modelProfile
	}{
		{"api.openai.com", "gpt-4o", openAIClassic},
		{"api.openai.com", "GPT-4o-2024-08-06", openAIClassic},
		{"api.openai.com", "gpt-4.1-mini", openAIClassic},
		{"api.openai.com", "gpt-3.5-turbo", openAIClassic},
		{"api.openai.com", "gpt-5", openAISafe},
		{"api.openai.com", "gpt-6.2-sol", openAISafe},
		{"api.openai.com", "o3-mini", openAISafe},
		// the OpenAI-compatible APIs: chat completions, with temperature and top_p
		{"eu.openrouter.ai", "openai/gpt-6.2-sol", openAICompatible},
		{"localhost:8000", "qwen3", openAICompatible},
	} {
		if got := openAIProfile(c.host, c.model); got != c.want {
			t.Errorf("%s %s: %+v, want %+v", c.host, c.model, got, c.want)
		}
	}
}

func post(t *testing.T, a *openAIAdapter, url string, body string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, url+"/v1/chat/completions", bytes.NewReader([]byte(body)))
	resp, err := a.middleware()(req, http.DefaultClient.Do)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

// The request goes once, with what the profile takes; an error is passed on as it is, without retries.
func TestOpenAIAdapterSendsTheProfile(t *testing.T) {
	var bodies []map[string]any
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		bodies = append(bodies, body)
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"}}]}`))
	}))
	defer srv.Close()
	req := `{"model":"m","messages":[],"tools":[{"type":"function"}],"temperature":0.7,"top_p":0.95}`
	for _, c := range []struct {
		profile    modelProfile
		temp, topP bool
	}{
		{modelProfile{temperature: true, topP: true}, true, true},
		{modelProfile{temperature: true}, true, false},
		{modelProfile{}, false, false},
	} {
		bodies = nil
		a := &openAIAdapter{profileOf: func(string, string) modelProfile { return c.profile }}
		if resp := post(t, a, srv.URL, req); resp.StatusCode != http.StatusOK || len(bodies) != 1 {
			t.Fatalf("%+v: status %d after %d requests", c.profile, resp.StatusCode, len(bodies))
		}
		_, temp := bodies[0]["temperature"]
		_, topP := bodies[0]["top_p"]
		if temp != c.temp || topP != c.topP || bodies[0]["tools"] == nil {
			t.Errorf("%+v: request %v", c.profile, bodies[0])
		}
	}

	bodies, status = nil, http.StatusBadRequest
	a := &openAIAdapter{profileOf: func(string, string) modelProfile { return openAICompatible }}
	resp := post(t, a, srv.URL, req)
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusBadRequest || len(bodies) != 1 || !strings.Contains(string(b), "ok") {
		t.Fatalf("an error: status %d after %d requests, %s", resp.StatusCode, len(bodies), b)
	}
}
