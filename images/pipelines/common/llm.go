package common

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

// The LLM models of an organization (docs/arquitectura_cuentas.md §15).
//
// Its account has the providers (a type, the API pipelines talks to; a URL and a key) and grants the organization some
// models of them. A node keeps only the id of its model, as its provider knows it ("gpt-4o" on OpenAI,
// "anthropic/claude-sonnet-4.5" on OpenRouter, "llama3.1:8b" on Ollama): the provider that has it is found here, the
// oldest of the account if there are several. A model that was not granted is never called.
//
// Nodes made before have the type in the model ("openai:gpt-4o"): they find it too.

// LlmProvider is a provider with something granted to an organization, as admin_api gives it (llmProvider.ts).
type LlmProvider struct {
	Id           string   `json:"id"`
	Name         string   `json:"name"`
	Type         string   `json:"type"`
	Url          string   `json:"url"`
	EncryptedKey string   `json:"encryptedKey"`
	Models       []string `json:"models"`
	ApiKey       string   `json:"-"`
}

// LlmModel is a model with what is needed to call it.
type LlmModel struct {
	ID           string // as its provider knows it
	ProviderName string
	ProviderType string // "openai" (any API compatible with it), "anthropic", "google", "ollama", "azure", "deepseek", "bedrock"
	ProviderURL  string
	APIKey       string
}

// LlmModels are the models granted to the organization, those of voice included.
func (o *Org) LlmModels() []LlmModel {
	if o == nil || !o.LlmEnabled {
		return nil
	}
	var models []LlmModel
	for _, p := range o.LlmProviders {
		for _, id := range p.Models {
			models = append(models, LlmModel{ID: id, ProviderName: p.Name, ProviderType: p.Type, ProviderURL: strings.TrimRight(p.Url, "/"), APIKey: p.ApiKey})
		}
	}
	return models
}

// EngineName is the model as the agent engines take it: "<type>:<id>".
func (m LlmModel) EngineName() string { return m.ProviderType + ":" + m.ID }

var voiceModel = regexp.MustCompile(`(?i)transcribe|whisper|(^|[-/])tts(-|$)`)

// IsVoice: it transcribes or speaks (admin_api, llmModelUse: the same rule). It is not a model to talk to.
func (m LlmModel) IsVoice() bool { return voiceModel.MatchString(m.ID) }

// IsOpenAI: it is of OpenAI itself, not of an API compatible with it.
func (m LlmModel) IsOpenAI() bool {
	u, err := url.Parse(m.ProviderURL)
	return err == nil && m.ProviderType == "openai" && strings.EqualFold(u.Hostname(), "api.openai.com")
}

var storedWithType = regexp.MustCompile(`(?i)^(openai|anthropic|google|gemini|ollama|azure|deepseek|bedrock):(.+)$`)

// is says whether it is the model written in a node.
func (m LlmModel) is(stored string) bool {
	if m.ID == stored {
		return true
	}
	parts := storedWithType.FindStringSubmatch(stored)
	if parts == nil {
		return false
	}
	kind, id := strings.ToLower(parts[1]), parts[2]
	if kind == "gemini" {
		kind = "google"
	}
	if kind == m.ProviderType && m.ID == id {
		return true
	}
	// OpenRouter and Groq call the models of OpenAI openai/<model>
	return kind == "openai" && (strings.Contains(m.ProviderURL, "openrouter.ai") || strings.Contains(m.ProviderURL, "api.groq.com")) &&
		m.ID == "openai/"+id
}

// PickLlmModel gives the model of a node among those granted. model: the one written in the node; "": the first one granted
// of those preferred, or else the first one. usable (nil: any): whether the node can work with it; needs says it to the
// user. The error is for the user too.
func PickLlmModel(models []LlmModel, model string, usable func(LlmModel) bool, needs string, preferred ...string) (LlmModel, error) {
	ok := func(m LlmModel) bool { return usable == nil || usable(m) }
	if model = strings.TrimSpace(model); model != "" {
		found := false
		for _, m := range models {
			if !m.is(model) {
				continue
			}
			found = true
			if ok(m) {
				return withKey(m)
			}
		}
		if found {
			return LlmModel{}, fmt.Errorf("the model %s cannot be used here: %s", model, needs)
		}
		return LlmModel{}, fmt.Errorf("the model %s is not among those of the organization: choose another one, or ask the administrator of its account for it", model)
	}
	for _, name := range preferred {
		for _, m := range models {
			if name != "" && m.is(name) && ok(m) {
				return withKey(m)
			}
		}
	}
	granted := false
	for _, m := range models {
		if m.IsVoice() {
			continue
		}
		granted = true
		if ok(m) {
			return withKey(m)
		}
	}
	if granted {
		return LlmModel{}, fmt.Errorf("none of the models of the organization can be used here: %s", needs)
	}
	return LlmModel{}, errors.New("the organization has no LLM model: the administrator of its account grants them")
}

func withKey(m LlmModel) (LlmModel, error) {
	if m.APIKey == "" && m.ProviderType != "ollama" {
		return LlmModel{}, fmt.Errorf("the LLM provider %s has no valid API key: the administrator of the account writes it again", m.ProviderName)
	}
	return m, nil
}
