package nodes

import (
	"testing"

	"pipelines/common"
)

func TestNodeModels(t *testing.T) {
	bedrock := common.LlmModel{ID: "eu.anthropic.claude-haiku-5-5", ProviderName: "AWS", ProviderType: "bedrock", ProviderURL: "eu-west-1", APIKey: "k"}
	openai := func(id string) common.LlmModel {
		return common.LlmModel{ID: id, ProviderName: "OpenAI", ProviderType: "openai", ProviderURL: "https://api.openai.com/v1", APIKey: "k"}
	}
	all := []common.LlmModel{bedrock, openai("gpt-4o"), openai("gpt-4o-mini"), openai("gpt-5-mini"), openai("gpt-4o-mini-transcribe")}

	if m, err := translationModel(all, ""); err != nil || m.ID != "gpt-4o-mini" {
		t.Errorf("translation: %v %v", m, err)
	}
	if m, err := translationModel(all[:2], ""); err != nil || m.ID != "gpt-4o" {
		t.Errorf("translation without its usual model: %v %v", m, err)
	}
	if _, err := translationModel(all[:1], ""); err == nil {
		t.Error("Bedrock has no OpenAI-compatible API")
	}

	// the images go to the provider of the agent, unless it cannot read them
	if m, err := imageModel(all, "", bedrock); err != nil || m.ID != bedrock.ID {
		t.Errorf("images of an agent of Bedrock: %v %v", m, err)
	}
	if m, err := imageModel(all, "", all[1]); err != nil || m.ID != "gpt-5-mini" {
		t.Errorf("images of an agent of OpenAI: %v %v", m, err)
	}
	if m, err := imageModel(all[:3], "", all[1]); err != nil || m.ID != "gpt-4o" {
		t.Errorf("without the usual model, that of the agent: %v %v", m, err)
	}
	claude := common.LlmModel{ID: "claude", ProviderName: "Anthropic", ProviderType: "anthropic", APIKey: "k"}
	if m, err := imageModel(append(all, claude), "", claude); err != nil || m.ID != "gpt-5-mini" {
		t.Errorf("images of an agent of Anthropic: %v %v", m, err)
	}
	if _, err := imageModel(all, "gpt-9", all[1]); err == nil {
		t.Error("an image model that was not granted")
	}

	if _, ok := openAIVoiceModel(all, whisperModel); !ok {
		t.Error("the transcription was granted")
	}
	if _, ok := openAIVoiceModel(all, ttsDefaultModel); ok {
		t.Error("the voice was not")
	}
}

func TestOpenAICompatibleURL(t *testing.T) {
	for _, c := range []struct{ kind, url, want string }{
		{"openai", "https://openrouter.ai/api/v1", "https://openrouter.ai/api/v1"},
		{"ollama", "http://ollama:11434", "http://ollama:11434/v1"},
		{"ollama", "http://ollama:11434/v1", "http://ollama:11434/v1"},
		{"google", "https://generativelanguage.googleapis.com", geminiOpenAICompatibleURL},
		{"anthropic", "https://api.anthropic.com", ""},
	} {
		if got := openAICompatibleURL(common.LlmModel{ProviderType: c.kind, ProviderURL: c.url}); got != c.want {
			t.Errorf("%s %s: %q", c.kind, c.url, got)
		}
	}
}
