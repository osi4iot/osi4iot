package llmagent

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

// bedrockAdapter does for Bedrock's Converse what openAIAdapter does for the OpenAI-compatible APIs: agent-sdk-go
// always sends inferenceConfig.temperature (0.7 by default), and the newer models reject it ("This model doesn't
// support the temperature field"). The request goes with what the model's profile takes (model_profiles.go).
type bedrockAdapter struct {
	base      http.RoundTripper
	profileOf func(path string) modelProfile
}

func newBedrockAdapter(base http.RoundTripper) *bedrockAdapter {
	if base == nil {
		base = http.DefaultTransport
	}
	return &bedrockAdapter{base: base, profileOf: bedrockProfile}
}

func (a *bedrockAdapter) RoundTrip(req *http.Request) (*http.Response, error) {
	path := req.URL.Path
	if req.Method != http.MethodPost || !strings.HasPrefix(path, "/model/") || !isConverse(path) || req.Body == nil {
		return a.base.RoundTrip(req)
	}
	raw, err := io.ReadAll(req.Body)
	_ = req.Body.Close()
	if err != nil {
		return nil, err
	}
	return a.base.RoundTrip(withBody(req, withoutSampling(raw, a.profileOf(path))))
}

func isConverse(path string) bool {
	return strings.HasSuffix(path, "/converse") || strings.HasSuffix(path, "/converse-stream")
}

// withoutSampling takes out of the inferenceConfig of a Converse request the temperature and the topP that the model
// does not take.
func withoutSampling(raw []byte, p modelProfile) []byte {
	if p.temperature && p.topP {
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
	if !p.temperature {
		delete(cfg, "temperature")
	}
	if !p.topP {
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
