package llmagent

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"
	"github.com/Ingenimax/agent-sdk-go/pkg/llm/anthropic"
	"github.com/Ingenimax/agent-sdk-go/pkg/llm/azureopenai"
	"github.com/Ingenimax/agent-sdk-go/pkg/llm/bedrock"
	"github.com/Ingenimax/agent-sdk-go/pkg/llm/deepseek"
	"github.com/Ingenimax/agent-sdk-go/pkg/llm/gemini"
	"github.com/Ingenimax/agent-sdk-go/pkg/llm/ollama"
	"github.com/Ingenimax/agent-sdk-go/pkg/llm/openai"
	openaiapi "github.com/openai/openai-go/v2"
	"github.com/aws/aws-sdk-go-v2/config"
	smithybearer "github.com/aws/smithy-go/auth/bearer"
	"github.com/openai/openai-go/v2/option"
	"google.golang.org/genai"

	"pipelines/llmusage"
)

// meteredClient is an HTTP client whose requests are counted (tokens included) in the llmusage.Counter of
// their context: every request of a prompt counts, also the tool-calling iterations. timeout 0: none.
func meteredClient(timeout time.Duration) *http.Client {
	return llmusage.Client(timeout)
}

// newLLM creates the client of a "provider:model" string, with the
// organization's provider URL and API key (the provider is the
// organization's provider type; see nodes/llmModel.go).
func newLLM(ctx context.Context, modelString, providerURL, apiKey string, log *sdkLogger) (interfaces.LLM, error) {
	provider, model, ok := strings.Cut(modelString, ":")
	if !ok || provider == "" || model == "" {
		return nil, fmt.Errorf("invalid model %q: expected provider:model, e.g. openai:gpt-4o", modelString)
	}
	url := strings.TrimRight(strings.TrimSpace(providerURL), "/")

	switch strings.ToLower(provider) {
	case "openai":
		// Also OpenAI-compatible APIs (Groq, OpenRouter, vLLM, LM Studio…)
		// through the provider URL.
		opts := []openai.Option{openai.WithModel(model), openai.WithLogger(log)}
		if url != "" {
			opts = append(opts, openai.WithBaseURL(url))
		}
		client := openai.NewClient(apiKey, opts...)
		// The same chat service, with the requests adapted to what each
		// model accepts (see paramFixer).
		base := url
		if base == "" {
			base = "https://api.openai.com/v1"
		}
		client.ChatService = openaiapi.NewChatService(
			option.WithAPIKey(apiKey),
			option.WithBaseURL(base),
			option.WithHTTPClient(meteredClient(0)),
			option.WithMiddleware(newParamFixer(log.log).middleware()),
		)
		return client, nil

	case "anthropic":
		// the SDK's own timeout (long streaming operations with retries)
		opts := []anthropic.Option{anthropic.WithModel(model), anthropic.WithLogger(log),
			anthropic.WithHTTPClient(meteredClient(30 * time.Minute))}
		if url != "" {
			// The client adds /v1/messages itself.
			opts = append(opts, anthropic.WithBaseURL(strings.TrimSuffix(url, "/v1")))
		}
		return anthropic.NewClient(apiKey, opts...), nil

	case "google", "gemini":
		// The Gemini API's own endpoint: the provider URL is not used. The genai client is made here to give
		// it the metered HTTP client (it still sends the API key itself).
		genaiClient, err := genai.NewClient(ctx, &genai.ClientConfig{
			APIKey:     apiKey,
			Backend:    genai.BackendGeminiAPI,
			HTTPClient: meteredClient(0),
		})
		if err != nil {
			return nil, fmt.Errorf("creating the Gemini client: %w", err)
		}
		client, err := gemini.NewClient(ctx,
			gemini.WithAPIKey(apiKey),
			gemini.WithModel(model),
			gemini.WithLogger(log),
			gemini.WithClient(genaiClient),
		)
		if err != nil {
			return nil, fmt.Errorf("creating the Gemini client: %w", err)
		}
		return client, nil

	case "ollama":
		// the SDK's own timeout
		opts := []ollama.Option{ollama.WithModel(model), ollama.WithLogger(log), ollama.WithHTTPClient(meteredClient(60 * time.Second))}
		if url != "" {
			// Ollama's native API (/api/chat), not its OpenAI-compatible /v1.
			url = strings.TrimSuffix(strings.TrimSuffix(url, "/v1"), "/api")
			opts = append(opts, ollama.WithBaseURL(url))
		}
		return ollama.NewClient(opts...), nil

	case "azure":
		if url == "" {
			return nil, fmt.Errorf("azure: the provider URL (the Azure OpenAI endpoint) is required")
		}
		// model is the deployment name. Its HTTP client cannot be replaced: the usage is the one the SDK
		// reports (see Host.answer).
		return azureopenai.NewClient(apiKey, url, model, azureopenai.WithLogger(log)), nil

	case "deepseek":
		// the SDK's own timeout
		opts := []deepseek.Option{deepseek.WithModel(model), deepseek.WithLogger(log), deepseek.WithHTTPClient(meteredClient(120 * time.Second))}
		if url != "" {
			opts = append(opts, deepseek.WithBaseURL(url))
		}
		return deepseek.NewClient(apiKey, opts...), nil

	case "bedrock":
		// Amazon Bedrock's Converse API (every model of its catalogue, and inference profiles such as
		// eu.anthropic.claude-…), with a Bedrock API key. The region is that of the provider URL. Built here to
		// give it the metered HTTP client; the SDK also reports the usage.
		region := BedrockRegion(url)
		if apiKey == "" {
			return nil, fmt.Errorf("bedrock: the API key (a Bedrock API key) is required")
		}
		cfg, err := config.LoadDefaultConfig(ctx,
			config.WithRegion(region),
			// without the temperature or topP that a model rejects (bedrockFixer)
			config.WithHTTPClient(&http.Client{Timeout: 10 * time.Minute, Transport: newBedrockFixer(llmusage.Transport(nil), log.log)}),
			config.WithBearerAuthTokenProvider(smithybearer.StaticTokenProvider{Token: smithybearer.Token{Value: apiKey}}),
		)
		if err != nil {
			return nil, fmt.Errorf("bedrock: %w", err)
		}
		// the bearer key, not SigV4 with the credentials of the host
		cfg.AuthSchemePreference = []string{"httpBearerAuth"}
		client, err := bedrock.NewClient(ctx, apiKey, bedrock.WithModel(model), bedrock.WithRegion(region),
			bedrock.WithLogger(log), bedrock.WithAWSConfig(cfg))
		if err != nil {
			return nil, err
		}
		return client, nil

	default:
		return nil, fmt.Errorf("unsupported LLM provider %q (supported: openai, anthropic, google, ollama, azure, deepseek, bedrock)", provider)
	}
}

// BedrockRegion is the AWS region of a Bedrock provider URL: https://bedrock-runtime.<region>.amazonaws.com, or
// the region by itself ("eu-west-1"); us-east-1 when it names none.
func BedrockRegion(url string) string {
	u := strings.ToLower(strings.TrimSpace(url))
	u = strings.TrimPrefix(strings.TrimPrefix(u, "https://"), "http://")
	if i := strings.IndexAny(u, "/:"); i >= 0 {
		u = u[:i]
	}
	parts := strings.Split(u, ".")
	for i, p := range parts {
		if (p == "bedrock-runtime" || p == "bedrock") && i+1 < len(parts) {
			return parts[i+1]
		}
	}
	if len(parts) == 1 && strings.Count(u, "-") >= 2 {
		return u
	}
	return bedrock.DefaultRegion
}
