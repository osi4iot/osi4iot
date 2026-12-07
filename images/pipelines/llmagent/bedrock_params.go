package llmagent

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"

	"pipelines/logger"
)

// bedrockFixer does for Bedrock's Converse what paramFixer does for the OpenAI-compatible APIs: agent-sdk-go always
// sends inferenceConfig.temperature (0.7 by default), and some models reject it ("This model doesn't support the
// temperature field"). The SDK only retries without it when the error says "is deprecated for this model". A 400 that
// names temperature or topP is fixed here and the request sent again, once per parameter; the fix is then applied to
// every later request of that model.
type bedrockFixer struct {
	base http.RoundTripper
	log  *logger.Logger

	mu    sync.Mutex
	fixes map[string]modelFixes // by the path of the model's endpoint
}

func newBedrockFixer(base http.RoundTripper, log *logger.Logger) *bedrockFixer {
	if base == nil {
		base = http.DefaultTransport
	}
	return &bedrockFixer{base: base, log: log, fixes: map[string]modelFixes{}}
}

func (f *bedrockFixer) RoundTrip(req *http.Request) (*http.Response, error) {
	path := req.URL.Path
	if req.Method != http.MethodPost || !strings.HasPrefix(path, "/model/") || !isConverse(path) || req.Body == nil {
		return f.base.RoundTrip(req)
	}
	model := path[:strings.LastIndex(path, "/")]
	raw, err := io.ReadAll(req.Body)
	_ = req.Body.Close()
	if err != nil {
		return nil, err
	}
	f.mu.Lock()
	fixes := f.fixes[model]
	f.mu.Unlock()
	for attempt := 0; ; attempt++ {
		resp, err := f.base.RoundTrip(withBody(req, withoutSampling(raw, fixes)))
		if err != nil || resp.StatusCode != http.StatusBadRequest || attempt == 2 {
			return resp, err
		}
		errBody, readErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		resp.Body = io.NopCloser(bytes.NewReader(errBody))
		if readErr != nil {
			return resp, nil
		}
		learned, ok := learnBedrockFix(string(errBody), fixes)
		if !ok {
			return resp, nil
		}
		fixes = learned
		f.mu.Lock()
		f.fixes[model] = learned
		f.mu.Unlock()
		if f.log != nil {
			f.log.Warnf("AI agent: Bedrock model %s rejected a parameter; sending the request again with %s (and from now on)",
				strings.TrimPrefix(model, "/model/"), describeFixes(learned))
		}
	}
}

func isConverse(path string) bool {
	return strings.HasSuffix(path, "/converse") || strings.HasSuffix(path, "/converse-stream")
}

// learnBedrockFix reads a Bedrock error and returns the fixes with the new one.
func learnBedrockFix(errText string, known modelFixes) (modelFixes, bool) {
	e := strings.ToLower(errText)
	if !unsupported(e) && !strings.Contains(e, "doesn't support") && !strings.Contains(e, "deprecated") {
		return known, false
	}
	next := known
	switch {
	case strings.Contains(e, "temperature") && !known.noTemperature:
		next.noTemperature = true
	case (strings.Contains(e, "topp") || strings.Contains(e, "top_p")) && !known.noTopP:
		next.noTopP = true
	default:
		return known, false
	}
	return next, true
}

// withoutSampling takes temperature and topP out of the inferenceConfig of a Converse request.
func withoutSampling(raw []byte, fx modelFixes) []byte {
	if !fx.noTemperature && !fx.noTopP {
		return raw
	}
	var body map[string]json.RawMessage
	if json.Unmarshal(raw, &body) != nil {
		return raw
	}
	var cfg map[string]json.RawMessage
	if json.Unmarshal(body["inferenceConfig"], &cfg) != nil || cfg == nil {
		return raw
	}
	if fx.noTemperature {
		delete(cfg, "temperature")
	}
	if fx.noTopP {
		delete(cfg, "topP")
	}
	c, err := json.Marshal(cfg)
	if err != nil {
		return raw
	}
	body["inferenceConfig"] = c
	b, err := json.Marshal(body)
	if err != nil {
		return raw
	}
	return b
}
