package llmagent

import (
	"net/url"
	"strings"
)

// The parameters each provider and each model take. The request of every model is written from the start as its
// profile says: there are no retries learning from the API's errors (they would slow the answers). A model that is
// not listed gets the safe profile of its provider, which every model of it takes: without temperature nor top_p
// (the model uses its own), and, in OpenAI's API, through /v1/responses, where every current model takes function
// tools whatever its reasoning (some take them in /v1/chat/completions only with reasoning_effort "none", others not
// at all). A new model whose temperature and top_p should be sent is added to the tables below.
type modelProfile struct {
	responses   bool // OpenAI: through /v1/responses (openai_responses.go) instead of /v1/chat/completions
	temperature bool // the node's temperature is sent
	topP        bool // the node's top_p (Bedrock: topP) is sent
}

// what OpenAI's classic chat models take
var openAIClassic = modelProfile{temperature: true, topP: true}

// openAIModels: OpenAI's models that take more than the safe profile, by the start of their name (also their dated
// versions, e.g. gpt-4o-2024-08-06). The reasoning ones (o1, o3, o4, gpt-5, gpt-6…) take neither temperature nor
// top_p: the safe profile.
var openAIModels = []struct {
	prefix  string
	profile modelProfile
}{
	{"gpt-4", openAIClassic}, // gpt-4, gpt-4o, gpt-4.1…
	{"chatgpt-4o", openAIClassic},
	{"gpt-3.5", openAIClassic},
}

// the safe profile of OpenAI's API
var openAISafe = modelProfile{responses: true}

// the OpenAI-compatible APIs (OpenRouter, Groq, vLLM, LM Studio, Ollama…) have only /v1/chat/completions, and take
// temperature and top_p (OpenRouter leaves out those a model does not take)
var openAICompatible = modelProfile{temperature: true, topP: true}

// openAIProfile: the profile of a model of an OpenAI-compatible API, by the API's host
func openAIProfile(host, model string) modelProfile {
	if !strings.EqualFold(host, "api.openai.com") {
		return openAICompatible
	}
	if p, ok := byPrefix(strings.ToLower(model), openAIModels); ok {
		return p
	}
	return openAISafe
}

// bedrockModels: Bedrock's models that take more than the safe profile, by the start of their id (without the
// inference profile's region: eu.anthropic.claude-… is anthropic.claude-…). The newer Claude models reject
// temperature, or temperature and topP together: the safe profile.
var bedrockModels = []struct {
	prefix  string
	profile modelProfile
}{
	{"anthropic.claude-3", modelProfile{temperature: true, topP: true}},
	{"amazon.nova", modelProfile{temperature: true, topP: true}},
	{"meta.llama", modelProfile{temperature: true, topP: true}},
	{"mistral.", modelProfile{temperature: true, topP: true}},
}

// bedrockProfile: the profile of a Bedrock model, by the path of its Converse endpoint (/model/<id>/converse)
func bedrockProfile(path string) modelProfile {
	id := strings.TrimPrefix(path, "/model/")
	if i := strings.Index(id, "/"); i >= 0 {
		id = id[:i]
	}
	if u, err := url.PathUnescape(id); err == nil {
		id = u
	}
	id = strings.ToLower(id)
	// an ARN: the id after its last "/"
	if i := strings.LastIndex(id, "/"); i >= 0 {
		id = id[i+1:]
	}
	// the region of an inference profile
	for _, region := range []string{"us.", "eu.", "apac.", "jp.", "au.", "ca.", "us-gov.", "global."} {
		if strings.HasPrefix(id, region) {
			id = strings.TrimPrefix(id, region)
			break
		}
	}
	p, _ := byPrefix(id, bedrockModels)
	return p
}

func byPrefix(name string, table []struct {
	prefix  string
	profile modelProfile
}) (modelProfile, bool) {
	for _, m := range table {
		if strings.HasPrefix(name, m.prefix) {
			return m.profile, true
		}
	}
	return modelProfile{}, false
}
