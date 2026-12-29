package common

import (
	"strings"
	"testing"
)

func orgWithModels() *Org {
	return &Org{LlmEnabled: true, LlmProviders: []LlmProvider{
		{Name: "AWS", Type: "bedrock", Url: "eu-west-1", ApiKey: "k1", Models: []string{"eu.anthropic.claude-haiku-5-5", "shared"}},
		{Name: "OpenAI", Type: "openai", Url: "https://api.openai.com/v1/", ApiKey: "k2", Models: []string{"gpt-4o-mini-transcribe", "gpt-4o", "shared"}},
		{Name: "Router", Type: "openai", Url: "https://openrouter.ai/api/v1", ApiKey: "k3", Models: []string{"openai/gpt-4o-mini", "meta-llama/llama-3.3-70b-instruct:free"}},
		{Name: "Own", Type: "ollama", Url: "http://ollama:11434", Models: []string{"llama3.1:8b"}},
		{Name: "Broken", Type: "anthropic", Url: "https://api.anthropic.com", Models: []string{"claude-sonnet-5-6"}},
	}}
}

func TestPickLlmModel(t *testing.T) {
	models := orgWithModels().LlmModels()
	compatible := func(m LlmModel) bool { return m.ProviderType == "openai" }
	cases := []struct {
		name, model string
		usable      func(LlmModel) bool
		preferred   []string
		want        string // provider/engine name, or part of the error
	}{
		{"its id", "gpt-4o", nil, nil, "OpenAI/openai:gpt-4o"},
		{"an id with a colon", "llama3.1:8b", nil, nil, "Own/ollama:llama3.1:8b"},
		{"another with a colon", "meta-llama/llama-3.3-70b-instruct:free", nil, nil, "Router/openai:meta-llama/llama-3.3-70b-instruct:free"},
		{"written with its type", "bedrock:eu.anthropic.claude-haiku-5-5", nil, nil, "AWS/bedrock:eu.anthropic.claude-haiku-5-5"},
		{"with the names of OpenRouter", "openai:gpt-4o-mini", nil, nil, "Router/openai:openai/gpt-4o-mini"},
		{"in two providers, the oldest", "shared", nil, nil, "AWS/bedrock:shared"},
		{"or the one that can be used", "shared", compatible, nil, "OpenAI/openai:shared"},
		{"not granted", "gpt-5", nil, nil, "not among those of the organization"},
		{"of another type", "anthropic:gpt-4o", nil, nil, "not among those of the organization"},
		{"not usable", "eu.anthropic.claude-haiku-5-5", compatible, nil, "needs that"},
		{"none written: the first", "", nil, nil, "AWS/bedrock:eu.anthropic.claude-haiku-5-5"},
		{"never one of voice", "", compatible, nil, "OpenAI/openai:gpt-4o"},
		{"the preferred one", "", nil, []string{"openai:gpt-9", "openai:gpt-4o"}, "OpenAI/openai:gpt-4o"},
		{"without a key", "claude-sonnet-5-6", nil, nil, "Broken has no valid API key"},
	}
	for _, c := range cases {
		m, err := PickLlmModel(models, c.model, c.usable, "needs that", c.preferred...)
		got := m.ProviderName + "/" + m.EngineName()
		if err != nil {
			got = err.Error()
		}
		if got != c.want && (err == nil || !strings.Contains(got, c.want)) {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
	if _, err := PickLlmModel(nil, "", nil, ""); err == nil || !strings.Contains(err.Error(), "has no LLM model") {
		t.Errorf("without models: %v", err)
	}
}

func TestOrgLlmModels(t *testing.T) {
	org := orgWithModels()
	org.LlmEnabled = false
	if len(org.LlmModels()) != 0 || len((*Org)(nil).LlmModels()) != 0 {
		t.Error("an organization without LLM has no models")
	}
	for url, want := range map[string]bool{"https://api.openai.com/v1": true, "https://api.openai.com.evil.org/v1": false, "https://openrouter.ai/api/v1": false} {
		if got := (LlmModel{ProviderType: "openai", ProviderURL: url}).IsOpenAI(); got != want {
			t.Errorf("%s: %v", url, got)
		}
	}
	for id, want := range map[string]bool{"tts-1": true, "gpt-4o-mini-tts": true, "whisper-1": true, "gpt-4o": false, "mattts": false} {
		if got := (LlmModel{ID: id}).IsVoice(); got != want {
			t.Errorf("%s: %v", id, got)
		}
	}
}
