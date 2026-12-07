package llmagent

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/openai/openai-go/v2/option"
)

// openAIAdapter writes the chat requests of the OpenAI-compatible client as each model takes them (its profile:
// model_profiles.go). agent-sdk-go builds them from a fixed list of "reasoning models" (o1, o3, o4, gpt-5): any other
// gets temperature and top_p, which the newer models reject, and their function tools in /v1/chat/completions,
// which some take only in /v1/responses.
type openAIAdapter struct {
	profileOf func(host, model string) modelProfile
}

func newOpenAIAdapter() *openAIAdapter {
	return &openAIAdapter{profileOf: openAIProfile}
}

// middleware is an openai-go middleware for /chat/completions.
func (a *openAIAdapter) middleware() option.Middleware {
	return func(req *http.Request, next option.MiddlewareNext) (*http.Response, error) {
		if req.Method != http.MethodPost || !strings.HasSuffix(req.URL.Path, "/chat/completions") || req.Body == nil {
			return next(req)
		}
		raw, err := io.ReadAll(req.Body)
		_ = req.Body.Close()
		if err != nil {
			return nil, err
		}
		var body map[string]json.RawMessage
		if json.Unmarshal(raw, &body) != nil {
			return next(withBody(req, raw))
		}
		if takesSafetyIdentifier(req.URL.Host) {
			body, raw = addSafetyIdentifier(body, raw, safetyIdentifier(req.Context()))
		}
		profile := a.profileOf(req.URL.Host, jsonString(body["model"]))
		return send(req, withProfile(body, raw, profile), profile, next)
	}
}

// send posts a chat request, to /v1/responses when the model takes its tools only there (written as a Responses
// request, and its answer as a chat completion).
func send(req *http.Request, chat []byte, profile modelProfile, next option.MiddlewareNext) (*http.Response, error) {
	if !profile.responses {
		return next(withBody(req, chat))
	}
	body, err := chatToResponses(chat)
	if err != nil {
		return nil, fmt.Errorf("the request for /v1/responses: %w", err)
	}
	r := withBody(req, body)
	u := *req.URL
	u.Path = strings.TrimSuffix(u.Path, "/chat/completions") + "/responses"
	u.RawPath = ""
	r.URL, r.Host = &u, u.Host
	resp, err := next(r)
	if err != nil || resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return resp, err
	}
	answer, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		return nil, err
	}
	completion, err := responsesToChat(answer)
	if err != nil {
		return nil, fmt.Errorf("the answer of /v1/responses: %w", err)
	}
	resp.Body = io.NopCloser(bytes.NewReader(completion))
	resp.ContentLength = int64(len(completion))
	resp.Header.Del("Content-Length")
	resp.Header.Del("Content-Encoding")
	return resp, nil
}

// withProfile: the request without what the model's profile does not take
func withProfile(body map[string]json.RawMessage, raw []byte, p modelProfile) []byte {
	_, temperature := body["temperature"]
	_, topP := body["top_p"]
	if (p.temperature || !temperature) && (p.topP || !topP) {
		return raw
	}
	out := make(map[string]json.RawMessage, len(body))
	for k, v := range body {
		out[k] = v
	}
	if !p.temperature {
		delete(out, "temperature")
	}
	if !p.topP {
		delete(out, "top_p")
	}
	b, err := json.Marshal(out)
	if err != nil {
		return raw
	}
	return b
}

func jsonString(raw json.RawMessage) string {
	var s string
	_ = json.Unmarshal(raw, &s)
	return s
}

func withBody(req *http.Request, body []byte) *http.Request {
	r := req.Clone(req.Context())
	r.Body = io.NopCloser(bytes.NewReader(body))
	r.ContentLength = int64(len(body))
	r.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(body)), nil }
	return r
}
