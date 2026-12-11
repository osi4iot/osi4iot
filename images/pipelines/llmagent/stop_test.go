package llmagent

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"
)

func TestAnswerStopped(t *testing.T) {
	var saved []string
	h := newTestHost(t, &fakeLLM{t: t, block: true}, nil, &saved)
	ctx, cancel := context.WithCancel(context.Background())
	ended := 0
	time.AfterFunc(50*time.Millisecond, cancel)
	start := time.Now()
	a := h.answer(Prompt{UserName: "ana", Text: "hello", Ctx: ctx, Done: func() { ended++ }})
	if !a.Stopped || a.OK || a.Message != "" || a.UserName != "ana" || ended != 1 || time.Since(start) > time.Second || len(saved) != 0 {
		t.Errorf("%+v %d %v", a, ended, saved)
	}
	// already stopped when the agent takes it
	if a = h.answer(Prompt{UserName: "ana", Ctx: ctx, Done: func() { ended++ }}); !a.Stopped || ended != 2 {
		t.Errorf("%+v", a)
	}
	// the node stops: the user did not
	for i := 0; i < 30; i++ {
		h2 := newTestHost(t, &fakeLLM{t: t, block: true}, nil, &saved)
		promptCtx, end := context.WithCancel(h2.ctx)
		time.AfterFunc(2*time.Millisecond, h2.cancel)
		if a = h2.answer(Prompt{UserName: "ana", Ctx: promptCtx}); a.Stopped || a.OK {
			t.Errorf("%+v", a)
		}
		end()
	}
	// one that is not stopped is answered, and saved
	h3 := newTestHost(t, &fakeLLM{t: t, toolArgs: "{}"}, &fakeServer{}, &saved)
	live, end := context.WithCancel(context.Background())
	defer end()
	if a = h3.answer(Prompt{UserName: "ana", Text: "hi", Ctx: live}); !a.OK || a.Stopped || len(saved) != 1 {
		t.Errorf("%+v", a)
	}
}

// After the stop no tool is called, even if the provider goes on.
func TestGuardStopped(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	tool := &guardedTool{Tool: &serverTool{name: "x__y", inner: &stubTool{}, tool: "y", server: &fakeServer{}}, guard: newCallGuard(func(error) {})}
	if _, err := tool.Execute(ctx, `{"a":1}`); err != nil {
		t.Fatal(err)
	}
	cancel()
	if _, err := tool.Execute(ctx, `{"a":1}`); err == nil {
		t.Error("it was executed")
	}
}

type panicTool struct{ interfaces.Tool }

func (panicTool) Name() string { return "broken" }
func (panicTool) Execute(context.Context, string) (string, error) {
	return "", fmt.Errorf("%d", element(nil, 1)) // a fault of the program
}

// A tool that panics fails its call: the agent and the process go on.
func TestGuardPanic(t *testing.T) {
	tool := &guardedTool{Tool: panicTool{}, guard: newCallGuard(func(error) {})}
	_, err := tool.Execute(context.Background(), `{}`)
	if err == nil || !strings.Contains(err.Error(), "internal error") {
		t.Fatalf("%v", err)
	}
}

// element is xs[i], out of range when the test wants a fault.
func element(xs []int, i int) int { return xs[i] }
