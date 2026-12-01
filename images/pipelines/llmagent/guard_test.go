package llmagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"

	"pipelines/logger"
)

type scriptTool struct {
	interfaces.Tool
	calls int
	run   func(args string) (string, error)
}

func (t *scriptTool) Name() string        { return "tool" }
func (t *scriptTool) Description() string { return "a tool" }
func (t *scriptTool) Parameters() map[string]interfaces.ParameterSpec {
	return map[string]interfaces.ParameterSpec{"model": {Type: "string"}}
}
func (t *scriptTool) Execute(_ context.Context, args string) (string, error) {
	t.calls++
	return t.run(args)
}

func guarded(t *scriptTool) (interfaces.Tool, context.Context) {
	ctx, end := context.WithCancelCause(context.Background())
	return newCallGuard(end).guard([]interfaces.Tool{t})[0], ctx
}

func TestGuardRepeatedFailures(t *testing.T) {
	for name, run := range map[string]func(string) (string, error){
		"error": func(string) (string, error) { return "", errors.New("unexpected end") },
		"flow":  func(string) (string, error) { return `{"ok": false, "error": "unexpected end"}`, nil },
	} {
		inner := &scriptTool{run: run}
		tool, ctx := guarded(inner)
		for i := 1; i <= 5; i++ {
			// the spaces do not make it another call
			_, err := tool.Execute(ctx, `{"a":`+strings.Repeat(" ", i)+`1}`)
			if refused := err != nil && strings.Contains(err.Error(), "NOT EXECUTED"); refused != (i == 3 || i == 4) {
				t.Errorf("%s, call %d: %v", name, i, err)
			}
			if i > 2 && !strings.Contains(err.Error(), "unexpected end") {
				t.Errorf("%s, call %d does not say the error: %v", name, i, err)
			}
			if (ctx.Err() != nil) != (i == 5) {
				t.Errorf("%s, call %d: %v", name, i, ctx.Err())
			}
		}
		var repeated *repeatedCallError
		if inner.calls != 2 || !errors.As(context.Cause(ctx), &repeated) {
			t.Errorf("%s: %d calls, %v", name, inner.calls, context.Cause(ctx))
		}
	}
}

func TestGuardLetsTheRest(t *testing.T) {
	// the same call that succeeds, as to read a value that changes
	inner := &scriptTool{run: func(string) (string, error) { return `{"ok":true}`, nil }}
	tool, ctx := guarded(inner)
	for i := 0; i < 20; i++ {
		if _, err := tool.Execute(ctx, `{}`); err != nil {
			t.Fatal(err)
		}
	}
	// failures with other arguments: it is correcting
	inner = &scriptTool{run: func(string) (string, error) { return "", errors.New("no") }}
	tool, ctx = guarded(inner)
	for i := 0; i < 20; i++ {
		_, _ = tool.Execute(ctx, fmt.Sprint(i))
	}
	if inner.calls != 20 || ctx.Err() != nil {
		t.Error(inner.calls, ctx.Err())
	}
	// one that fails and then works starts again
	inner = &scriptTool{}
	inner.run = func(string) (string, error) {
		if inner.calls%2 == 1 {
			return "", errors.New("busy")
		}
		return "fine", nil
	}
	tool, ctx = guarded(inner)
	for i := 0; i < 20; i++ {
		_, _ = tool.Execute(ctx, "{}")
	}
	if inner.calls != 20 || ctx.Err() != nil {
		t.Error(inner.calls, ctx.Err())
	}
}

// loopLLM repeats the same call, as a provider's loop does, until its context ends.
type loopLLM struct {
	fakeLLM
	rounds int
}

func (f *loopLLM) GenerateWithToolsDetailed(ctx context.Context, _ string, tools []interfaces.Tool, _ ...interfaces.GenerateOption) (*interfaces.LLMResponse, error) {
	for f.rounds < 50 {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		f.rounds++
		_, _ = tools[len(tools)-1].Execute(ctx, `{"model":"{"}`)
	}
	return &interfaces.LLMResponse{Content: "done"}, nil
}

func TestAnswerEndsALoop(t *testing.T) {
	llm := &loopLLM{}
	var saved []string
	h := newTestHost(t, llm, nil, &saved)
	inner := &scriptTool{run: func(string) (string, error) { return "", errors.New("unexpected end") }}
	h.cfg.LocalTools = func() []interfaces.Tool { return []interfaces.Tool{inner} }
	start := time.Now()
	a := h.answer(Prompt{UserName: "ana", Text: "show Mz"})
	if a.OK || !strings.Contains(a.Message, "was stopped") || !strings.Contains(a.Message, "unexpected end") || strings.Contains(a.Message, "no answer after") {
		t.Errorf("%+v", a)
	}
	if llm.rounds != 5 || inner.calls != 2 || len(saved) != 0 || time.Since(start) > time.Second {
		t.Error(llm.rounds, inner.calls, saved, time.Since(start))
	}
	// the next question is not affected
	llm.rounds = 49
	if a := h.answer(Prompt{UserName: "ana", Text: "again"}); !a.OK {
		t.Errorf("%+v", a)
	}
}

// With the SDK's OpenAI client and a model that repeats its call, as gpt-4o-mini did.
func TestOpenAILoopEnds(t *testing.T) {
	requests, last := 0, ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		var body struct {
			Messages []struct {
				Role    string
				Content any
			}
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		last = fmt.Sprint(body.Messages[len(body.Messages)-1].Content)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"id":"x","object":"chat.completion","model":"m","choices":[{"index":0,"finish_reason":"tool_calls","message":{"role":"assistant","content":null,
			"tool_calls":[{"id":"call_%d","type":"function","function":{"name":"tool","arguments":"{\"model\":\"{\"}"}}]}}]}`, requests)
	}))
	defer server.Close()
	log := newSDKLogger(logger.NewLogger(), false)
	llm, err := newLLM(context.Background(), "openai:gpt-4o-mini", server.URL, "none", log)
	if err != nil {
		t.Fatal(err)
	}
	var saved []string
	h := newTestHost(t, llm, nil, &saved)
	inner := &scriptTool{run: func(string) (string, error) { return "", errors.New("unexpected end") }}
	h.cfg.LocalTools = func() []interfaces.Tool { return []interfaces.Tool{inner} }
	a := h.answer(Prompt{UserName: "ana", Text: "show Mz"})
	if a.OK || !strings.Contains(a.Message, "was stopped") || requests != 5 || inner.calls != 2 {
		t.Errorf("%d requests, %d calls, %+v", requests, inner.calls, a)
	}
	// the model was told
	if !strings.Contains(last, "NOT EXECUTED") {
		t.Error(last)
	}
}
