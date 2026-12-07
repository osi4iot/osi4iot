package llmagent

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"
	"github.com/Ingenimax/agent-sdk-go/pkg/llm/openai"
	openaiapi "github.com/openai/openai-go/v2"
	"github.com/openai/openai-go/v2/option"
)

type echoTool struct{ calls []string }

func (t *echoTool) Name() string        { return "sum" }
func (t *echoTool) DisplayName() string { return "sum" }
func (t *echoTool) Internal() bool      { return false }
func (t *echoTool) Description() string { return "Adds two numbers." }
func (t *echoTool) Parameters() map[string]interfaces.ParameterSpec {
	return map[string]interfaces.ParameterSpec{"a": {Type: "number", Required: true}, "b": {Type: "number", Required: true}}
}
func (t *echoTool) Run(ctx context.Context, input string) (string, error) {
	return t.Execute(ctx, input)
}
func (t *echoTool) Execute(_ context.Context, args string) (string, error) {
	t.calls = append(t.calls, args)
	return "5", nil
}

// fakeSol answers as gpt-6.2-sol: in /v1/chat/completions, function tools only with reasoning_effort "none", which it
// does not take; in /v1/responses no temperature nor top_p, and a call of the tool and then the answer.
type fakeSol struct {
	mu    sync.Mutex
	paths []string
	last  map[string]any
}

func (f *fakeSol) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	f.mu.Lock()
	f.paths = append(f.paths, r.URL.Path)
	f.last = body
	f.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	fail := func(msg, param string) {
		w.WriteHeader(http.StatusBadRequest)
		b, _ := json.Marshal(map[string]any{"error": map[string]any{"message": msg, "type": "invalid_request_error", "param": param, "code": nil}})
		_, _ = w.Write(b)
	}
	switch r.URL.Path {
	case "/v1/chat/completions":
		if body["reasoning_effort"] == "none" {
			fail("Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'.", "reasoning_effort")
			return
		}
		fail("Function tools with reasoning_effort are not supported for gpt-6.2-sol in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.", "reasoning_effort")
	case "/v1/responses":
		if body["temperature"] != nil {
			fail("Unsupported parameter: 'temperature' is not supported with this model.", "temperature")
			return
		}
		if body["top_p"] != nil {
			fail("Unsupported parameter: 'top_p' is not supported with this model.", "top_p")
			return
		}
		tools, _ := body["tools"].([]any)
		if len(tools) != 1 || tools[0].(map[string]any)["name"] != "sum" || tools[0].(map[string]any)["strict"] != false || body["store"] != false {
			fail("bad tools", "tools")
			return
		}
		input, _ := body["input"].([]any)
		answered := false
		for _, x := range input {
			if m, _ := x.(map[string]any); m["type"] == "function_call_output" && m["call_id"] == "call_1" && m["output"] != "" {
				answered = true
			}
		}
		usage := `"usage":{"input_tokens":20,"output_tokens":5,"total_tokens":25,"input_tokens_details":{"cached_tokens":0},"output_tokens_details":{"reasoning_tokens":3}}`
		if !answered {
			_, _ = w.Write([]byte(`{"id":"resp_1","created_at":1,"model":"gpt-6.2-sol","status":"completed","output":[{"type":"reasoning","summary":[]},{"type":"function_call","call_id":"call_1","name":"sum","arguments":"{\"a\":2,\"b\":3}"}],` + usage + `}`))
			return
		}
		_, _ = w.Write([]byte(`{"id":"resp_2","created_at":2,"model":"gpt-6.2-sol","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"2 + 3 = 5"}]}],` + usage + `}`))
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

// gpt-6.2-sol through agent-sdk-go: its safe profile sends its requests to /v1/responses from the first one, without
// temperature nor top_p, and the agent calls the tool and answers.
func TestOpenAIAdapterResponsesAPI(t *testing.T) {
	api := &fakeSol{}
	srv := httptest.NewServer(api)
	defer srv.Close()
	// (the test server stands for api.openai.com)
	adapter := &openAIAdapter{profileOf: func(_, model string) modelProfile { return openAIProfile("api.openai.com", model) }}
	client := openai.NewClient("key", openai.WithModel("gpt-6.2-sol"))
	client.ChatService = openaiapi.NewChatService(option.WithAPIKey("key"), option.WithBaseURL(srv.URL+"/v1"),
		option.WithMiddleware(adapter.middleware()), option.WithMaxRetries(0))
	tool := &echoTool{}
	out, err := client.GenerateWithTools(context.Background(), "¿cuánto es 2 + 3?", []interfaces.Tool{tool})
	if err != nil {
		t.Fatalf("%v (requests %v)", err, api.paths)
	}
	if !strings.Contains(out, "5") || len(tool.calls) != 1 || !strings.Contains(tool.calls[0], `"a":2`) {
		t.Fatalf("answer %q, tool calls %v", out, tool.calls)
	}
	if len(api.paths) != 2 || api.paths[0] != "/v1/responses" || api.paths[1] != "/v1/responses" {
		t.Errorf("requests %v: want the call of the tool and the answer, both in /v1/responses", api.paths)
	}
}

func TestResponsesToChat(t *testing.T) {
	raw, err := responsesToChat([]byte(`{"id":"r","model":"m","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[{"type":"message","content":[{"type":"output_text","text":"a"},{"type":"output_text","text":"b"}]}],"usage":{"input_tokens":4,"output_tokens":2}}`))
	if err != nil {
		t.Fatal(err)
	}
	var c struct {
		Choices []struct {
			Message      map[string]any `json:"message"`
			FinishReason string         `json:"finish_reason"`
		} `json:"choices"`
		Usage map[string]any `json:"usage"`
	}
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatal(err)
	}
	if c.Choices[0].Message["content"] != "ab" || c.Choices[0].FinishReason != "length" || c.Usage["total_tokens"] != 6.0 {
		t.Errorf("%s", raw)
	}
}
