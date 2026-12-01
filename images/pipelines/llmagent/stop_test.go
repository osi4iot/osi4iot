package llmagent

import (
	"context"
	"testing"
	"time"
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
