package nodes

import (
	"strings"

	"pipelines/common"
)

// The models of the nodes of AI: those that the account grants to the organization (common/llm.go). These are the
// conditions that each kind of node puts on them.

// openAICompatibleURL is the OpenAI-compatible chat API of the provider of a model, for the nodes that call it themselves
// (translations); "" when it has none.
func openAICompatibleURL(m common.LlmModel) string {
	switch m.ProviderType {
	case "openai", "deepseek":
		return m.ProviderURL
	case "google":
		return geminiOpenAICompatibleURL
	case "ollama":
		return strings.TrimSuffix(strings.TrimSuffix(m.ProviderURL, "/v1"), "/api") + "/v1"
	}
	return ""
}

// translationModel is the model of a translation; model "": gpt-4o-mini (fast and cheap) when the organization has it, else
// its first one with an OpenAI-compatible API.
func translationModel(models []common.LlmModel, model string) (common.LlmModel, error) {
	usable := func(m common.LlmModel) bool { return openAICompatibleURL(m) != "" }
	return common.PickLlmModel(models, model, usable, "translations need a provider with an OpenAI-compatible API",
		"openai:"+translatorDefaultModel)
}

// imageModel is the model that reads the images of the chat of an agent; model "": the usual one of the provider of the
// agent, the agent's own, or another of the organization.
func imageModel(models []common.LlmModel, model string, agent common.LlmModel) (common.LlmModel, error) {
	usable := func(m common.LlmModel) bool {
		return m.ProviderType == "openai" || m.ProviderType == "google" || m.ProviderType == "bedrock"
	}
	const needs = "reading images needs an OpenAI-compatible provider, Google or Amazon Bedrock"
	usual := []string{"openai:" + aiAgentImageDefaultModel, "google:" + aiAgentImageDefaultGoogleModel}
	if model == "" {
		var same []common.LlmModel
		for _, m := range models {
			if m.ProviderName == agent.ProviderName {
				same = append(same, m)
			}
		}
		if m, err := common.PickLlmModel(same, "", usable, needs, append(usual, agent.EngineName())...); err == nil {
			return m, nil
		}
	}
	return common.PickLlmModel(models, model, usable, needs, usual...)
}

// openAIVoiceModel is a model of transcription or of voice of OpenAI, if the organization has it: no other provider gives
// them.
func openAIVoiceModel(models []common.LlmModel, id string) (common.LlmModel, bool) {
	m, err := common.PickLlmModel(models, id, common.LlmModel.IsOpenAI, "it is not of OpenAI")
	return m, err == nil
}

// noVoiceModel is what the user is told without it.
func noVoiceModel(id string) string {
	return "the organization does not have the model " + id + " of OpenAI: the administrator of its account grants it"
}
