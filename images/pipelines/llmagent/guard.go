package llmagent

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"

	"pipelines/common"
)

// A model may repeat a call that fails, with the same arguments, until the iterations
// run out: the SDK only warns it when the call succeeds, and the node answers nobody
// else meanwhile. Within a prompt, a call that has failed twice is not executed again,
// and the model is told so; if it insists, the prompt ends.
const (
	maxSameFailures = 2 // calls executed
	maxSameCalls    = 5 // calls asked for: with this one the prompt ends
)

// repeatedCallError ends a prompt.
type repeatedCallError struct {
	tool, last string
}

func (e *repeatedCallError) Error() string {
	return fmt.Sprintf("the assistant was repeating a step that fails (%s) and was stopped. Ask it again in other words, or in smaller steps. Last error: %s", e.tool, e.last)
}

// callGuard counts the failed calls of a prompt.
type callGuard struct {
	end context.CancelCauseFunc

	mu     sync.Mutex
	failed map[string]*failedCall
}

type failedCall struct {
	count int
	last  string
}

func newCallGuard(end context.CancelCauseFunc) *callGuard {
	return &callGuard{end: end, failed: map[string]*failedCall{}}
}

// guard wraps the tools of a prompt.
func (g *callGuard) guard(tools []interfaces.Tool) []interfaces.Tool {
	out := make([]interfaces.Tool, len(tools))
	for i, t := range tools {
		out[i] = &guardedTool{Tool: t, guard: g}
	}
	return out
}

type guardedTool struct {
	interfaces.Tool
	guard *callGuard
}

func (t *guardedTool) DisplayName() string { return t.Name() }
func (t *guardedTool) Internal() bool      { return false }

func (t *guardedTool) Run(ctx context.Context, input string) (string, error) {
	return t.Execute(ctx, input)
}

func (t *guardedTool) Execute(ctx context.Context, args string) (string, error) {
	g := t.guard
	// Stopped, or out of time: a provider that does not look at it would go on calling.
	if ctx.Err() != nil {
		return "", context.Cause(ctx)
	}
	key := t.Name() + "\x00" + sameArguments(args)
	g.mu.Lock()
	if f := g.failed[key]; f != nil && f.count >= maxSameFailures {
		f.count++
		count, last := f.count, f.last
		g.mu.Unlock()
		if count >= maxSameCalls {
			err := &repeatedCallError{t.Name(), last}
			g.end(err)
			return "", err
		}
		return "", fmt.Errorf("NOT EXECUTED: you have already called %s with these same arguments and it failed. Calling it again will fail too. "+
			"Change the arguments to correct the error, use another tool, or answer the user explaining what went wrong. The error was: %s", t.Name(), last)
	}
	g.mu.Unlock()

	result, err := func() (_ string, err error) { // a panic of the tool is its error: the agent and the process go on
		defer common.Recovered(&err, nil, "tool "+t.Name())
		return t.Tool.Execute(ctx, args)
	}()
	g.mu.Lock()
	defer g.mu.Unlock()
	if why := failure(result, err); why != "" {
		f := g.failed[key]
		if f == nil {
			f = &failedCall{}
			g.failed[key] = f
		}
		f.count++
		f.last = clipText(why, 600)
	} else {
		delete(g.failed, key)
	}
	return result, err
}

// sameArguments makes equal the arguments that only differ in their spaces.
func sameArguments(args string) string {
	var b bytes.Buffer
	if json.Compact(&b, []byte(args)) == nil {
		return b.String()
	}
	return strings.TrimSpace(args)
}

// failure says why a call failed; "" if it did not. The flows that are tools tell their
// errors in the answer: {"ok": false, …}.
func failure(result string, err error) string {
	if err != nil {
		if text := err.Error(); text != "" {
			return text
		}
		return "unknown error"
	}
	if !strings.HasPrefix(strings.TrimSpace(result), "{") {
		return ""
	}
	var answer struct {
		OK *bool `json:"ok"`
	}
	if json.Unmarshal([]byte(result), &answer) == nil && answer.OK != nil && !*answer.OK {
		return result
	}
	return ""
}

func clipText(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n]) + "…"
	}
	return s
}
