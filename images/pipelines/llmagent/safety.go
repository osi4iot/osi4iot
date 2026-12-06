package llmagent

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
)

// OpenAI's safety checks (developers.openai.com/api/docs/guides/safety-checks/cybersecurity) block the requests
// of the more capable models when they see signs of misuse ("Your request was flagged by our safety system",
// codes cyber_policy, pc_blocked…), and may then limit the model for the whole organization unless each request
// names its end user with safety_identifier. The agent sends one: a hash of the platform user, not their name.

type safetyKey struct{}

// withSafetyIdentifier gives the provider requests of ctx the identifier of user ("" none).
func withSafetyIdentifier(ctx context.Context, user string) context.Context {
	if user == "" {
		return ctx
	}
	sum := sha256.Sum256([]byte("osi4iot-user:" + user))
	return context.WithValue(ctx, safetyKey{}, hex.EncodeToString(sum[:16]))
}

func safetyIdentifier(ctx context.Context) string {
	s, _ := ctx.Value(safetyKey{}).(string)
	return s
}

// takesSafetyIdentifier: OpenAI's own API (other OpenAI-compatible ones may reject an unknown parameter).
func takesSafetyIdentifier(host string) bool {
	return strings.EqualFold(host, "api.openai.com")
}

// addSafetyIdentifier puts id in the request body when it has none.
func addSafetyIdentifier(body map[string]json.RawMessage, raw []byte, id string) (map[string]json.RawMessage, []byte) {
	if id == "" {
		return body, raw
	}
	if _, ok := body["safety_identifier"]; ok {
		return body, raw
	}
	out := make(map[string]json.RawMessage, len(body)+1)
	for k, v := range body {
		out[k] = v
	}
	out["safety_identifier"], _ = json.Marshal(id)
	b, err := json.Marshal(out)
	if err != nil {
		return body, raw
	}
	return out, b
}

// explainSafetyBlock adds to a provider's error what a safety block means and what to do.
func explainSafetyBlock(msg string) string {
	m := strings.ToLower(msg)
	if !strings.Contains(m, "flagged by our safety system") && !strings.Contains(m, "cyber_policy") && !strings.Contains(m, "pc_blocked") {
		return msg
	}
	return msg + "\n\nThe provider's safety checks blocked this request (not a fault of the platform). The most capable " +
		"models have stricter automated checks, and tools that run code or a long system prompt may trip them. Try the " +
		"question again in other words, use another model (e.g. gpt-6-luna), or ask the provider's support with the " +
		"request id; repeated blocks may limit the model for the organization's key for some days."
}
