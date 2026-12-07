package llmagent

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"

	"github.com/openai/openai-go/v2/option"

	"pipelines/logger"
)

// paramFixer adapts the chat requests of the OpenAI-compatible client to
// what each model accepts, learning it from the API's own errors.
//
// agent-sdk-go builds the request from a fixed list of "reasoning
// models" (o1, o3, o4, gpt-5): any other model gets temperature, top_p
// and no reasoning_effort. Newer models reject that. gpt-6-luna, for
// example, reasons by default and only takes function tools in
// /v1/chat/completions with reasoning_effort "none"; others take no
// temperature. Rather than keep a list of models, a 400 that names the
// parameter is fixed and the request sent again, once; the fix is then
// applied to every later request of that model.
type paramFixer struct {
	log *logger.Logger

	mu    sync.Mutex
	fixes map[string]modelFixes // by model
}

type modelFixes struct {
	reasoningNone bool // send reasoning_effort "none" (when there are tools)
	noneRejected  bool // the model does not take reasoning_effort "none" (gpt-6.2-sol): send none of it
	responses     bool // function tools only in /v1/responses (gpt-6.2-sol): the requests go there (openai_responses.go)
	noTemperature bool
	noTopP        bool
}

func newParamFixer(log *logger.Logger) *paramFixer {
	return &paramFixer{log: log, fixes: map[string]modelFixes{}}
}

// middleware is an openai-go middleware for /chat/completions.
func (f *paramFixer) middleware() option.Middleware {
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
		model := jsonString(body["model"])
		if takesSafetyIdentifier(req.URL.Host) {
			body, raw = addSafetyIdentifier(body, raw, safetyIdentifier(req.Context()))
		}

		f.mu.Lock()
		fixes := f.fixes[model]
		f.mu.Unlock()
		// Each 400 can reveal one parameter: at most one retry per fix.
		for attempt := 0; ; attempt++ {
			resp, err := f.send(req, applyFixes(body, raw, fixes), fixes, next)
			if err != nil || resp.StatusCode != http.StatusBadRequest || attempt == maxParamFixes {
				return resp, err
			}

			// A 400: is it a parameter we know how to fix?
			errBody, readErr := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			resp.Body = io.NopCloser(bytes.NewReader(errBody))
			if readErr != nil {
				return resp, nil
			}
			learned, ok := learnFix(string(errBody), fixes, hasTools(body))
			if !ok {
				return resp, nil
			}
			fixes = learned
			f.mu.Lock()
			f.fixes[model] = learned
			f.mu.Unlock()
			f.log.Warnf("AI agent: model %s rejected a parameter; sending the request again with %s (and from now on)", model, describeFixes(learned))
		}
	}
}

const maxParamFixes = 4

// send posts a chat request, to /v1/responses when the model takes its tools only there (written as a Responses
// request, and its answer as a chat completion).
func (f *paramFixer) send(req *http.Request, chat []byte, fixes modelFixes, next option.MiddlewareNext) (*http.Response, error) {
	if !fixes.responses {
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

// learnFix reads an OpenAI error and returns the fixes with the new one. The parameter the error names (its
// "param") goes first: a message about temperature may also speak of reasoning_effort ("not supported unless
// reasoning_effort is 'none'"), and a model that does not take "none" says so of reasoning_effort.
func learnFix(errText string, known modelFixes, tools bool) (modelFixes, bool) {
	e := strings.ToLower(errText)
	param := errorParam(errText)
	next := known
	names := func(p string) bool { return param == p || (param == "" && strings.Contains(e, p)) }
	switch {
	case names("reasoning_effort") && strings.Contains(e, "'none'") && strings.Contains(e, "supported values") && !known.noneRejected:
		next.reasoningNone, next.noneRejected = false, true
	case names("temperature") && unsupported(e) && !known.noTemperature:
		next.noTemperature = true
	case names("top_p") && unsupported(e) && !known.noTopP:
		next.noTopP = true
	case names("reasoning_effort") && tools && !known.reasoningNone && !known.noneRejected:
		next.reasoningNone = true
	// tools with any reasoning_effort but "none", which it does not take: only in /v1/responses
	case names("reasoning_effort") && tools && known.noneRejected && strings.Contains(e, "/v1/responses") && !known.responses:
		next.responses = true
	default:
		return known, false
	}
	return next, true
}

// errorParam is the "param" of an OpenAI error ({"error": {"param": …}} or at the top); "" if it has none.
func errorParam(errText string) string {
	var body struct {
		Param string `json:"param"`
		Error struct {
			Param string `json:"param"`
		} `json:"error"`
	}
	if json.Unmarshal([]byte(errText), &body) != nil {
		return ""
	}
	if body.Error.Param != "" {
		return strings.ToLower(body.Error.Param)
	}
	return strings.ToLower(body.Param)
}

func unsupported(e string) bool {
	return strings.Contains(e, "unsupported") || strings.Contains(e, "not supported") || strings.Contains(e, "does not support")
}

func applyFixes(body map[string]json.RawMessage, raw []byte, fx modelFixes) []byte {
	if fx == (modelFixes{}) {
		return raw
	}
	out := make(map[string]json.RawMessage, len(body)+1)
	for k, v := range body {
		out[k] = v
	}
	if fx.reasoningNone && hasTools(body) {
		out["reasoning_effort"] = json.RawMessage(`"none"`)
	}
	if fx.noneRejected && jsonString(out["reasoning_effort"]) == "none" {
		delete(out, "reasoning_effort")
	}
	if fx.noTemperature {
		delete(out, "temperature")
	}
	if fx.noTopP {
		delete(out, "top_p")
	}
	b, err := json.Marshal(out)
	if err != nil {
		return raw
	}
	return b
}

func hasTools(body map[string]json.RawMessage) bool {
	t, ok := body["tools"]
	return ok && len(t) > 2 // not null, not []
}

func describeFixes(fx modelFixes) string {
	var parts []string
	if fx.reasoningNone {
		parts = append(parts, `reasoning_effort "none" when using tools`)
	}
	if fx.noneRejected {
		parts = append(parts, `no reasoning_effort "none"`)
	}
	if fx.responses {
		parts = append(parts, "/v1/responses instead of /v1/chat/completions")
	}
	if fx.noTemperature {
		parts = append(parts, "no temperature")
	}
	if fx.noTopP {
		parts = append(parts, "no top_p")
	}
	return strings.Join(parts, ", ")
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
