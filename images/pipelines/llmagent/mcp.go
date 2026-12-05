package llmagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"
	sdkmcp "github.com/Ingenimax/agent-sdk-go/pkg/mcp"

	"pipelines/logger"
)

// toolNameSeparator joins server and tool names
// (fem_results__critical-value): the system prompts use these names.
const toolNameSeparator = "__"

type serverSet struct {
	mu      sync.Mutex
	servers map[string]interfaces.MCPServer
	closed  bool
}

func (s *serverSet) add(name string, srv interfaces.MCPServer) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false
	}
	s.servers[name] = srv
	return true
}

func (s *serverSet) closeAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	for _, srv := range s.servers {
		_ = srv.Close()
	}
	s.servers = map[string]interfaces.MCPServer{}
}

func newServerSet() *serverSet {
	return &serverSet{servers: map[string]interfaces.MCPServer{}}
}

// startServers starts the MCP servers in parallel into set, each with
// initTimeout to start and list its tools. A server that fails or is late
// is left out, with a warning; if it starts later anyway it is closed, as
// is one that starts after set was closed (the host stopped meanwhile).
func startServers(
	ctx context.Context,
	set *serverSet,
	configs map[string]ServerConfig,
	initTimeout time.Duration,
	sdkLog *sdkLogger,
	log *logger.Logger,
) []interfaces.Tool {

	type result struct {
		name  string
		tools []interfaces.Tool
	}
	results := make(chan result, len(configs))
	var wg sync.WaitGroup

	for name, cfg := range configs {
		wg.Add(1)
		go func(name string, cfg ServerConfig) {
			defer wg.Done()
			started := time.Now()
			srv, tools, err := startServer(ctx, name, cfg, initTimeout, sdkLog)
			if err != nil {
				log.Warnf("AI agent: MCP server %s not loaded: %v", name, err)
				return
			}
			if !set.add(name, srv) {
				_ = srv.Close() // the host stopped meanwhile
				return
			}
			log.Infof("AI agent: MCP server %s loaded in %s (%d tools)", name, time.Since(started).Round(time.Millisecond), len(tools))
			results <- result{name: name, tools: tools}
		}(name, cfg)
	}
	wg.Wait()
	close(results)

	var all []interfaces.Tool
	for r := range results {
		all = append(all, r.tools...)
	}
	sort.Slice(all, func(i, j int) bool { return all[i].Name() < all[j].Name() })
	return all
}

func startServer(
	ctx context.Context,
	name string,
	cfg ServerConfig,
	initTimeout time.Duration,
	sdkLog *sdkLogger,
) (interfaces.MCPServer, []interfaces.Tool, error) {
	type started struct {
		srv interfaces.MCPServer
		err error
	}
	done := make(chan started, 1)
	go func() {
		// The process lives as long as ctx (exec.CommandContext): pass
		// the host's context, not one with the init timeout.
		srv, err := sdkmcp.NewStdioServer(ctx, sdkmcp.StdioServerConfig{
			Command: cfg.Command,
			Args:    cfg.Args,
			Env:     cfg.Env,
			Logger:  sdkLog,
		})
		done <- started{srv, err}
	}()

	timer := time.NewTimer(initTimeout)
	defer timer.Stop()
	var srv interfaces.MCPServer
	select {
	case s := <-done:
		if s.err != nil {
			return nil, nil, s.err
		}
		srv = s.srv
	case <-timer.C:
		// Close it if it ever finishes starting.
		go func() {
			if s := <-done; s.err == nil && s.srv != nil {
				_ = s.srv.Close()
			}
		}()
		return nil, nil, fmt.Errorf("it did not start in %s", initTimeout)
	case <-ctx.Done():
		return nil, nil, ctx.Err()
	}

	listCtx, cancel := context.WithTimeout(ctx, initTimeout)
	defer cancel()
	mcpTools, err := srv.ListTools(listCtx)
	if err != nil {
		_ = srv.Close()
		return nil, nil, fmt.Errorf("listing its tools: %w", err)
	}
	tools := make([]interfaces.Tool, 0, len(mcpTools))
	for _, t := range mcpTools {
		if cfg.Hide != nil && cfg.Hide(t.Name) {
			continue
		}
		tools = append(tools, &serverTool{
			name:   name + toolNameSeparator + t.Name,
			inner:  sdkmcp.NewMCPTool(t.Name, t.Description, t.Schema, srv),
			schema: t.Schema,
			tool:   t.Name,
			server: srv,
		})
	}
	return srv, tools, nil
}

// serverTool is an MCP tool named <server>__<tool>. It records each call
// for the chat (Answer.ToolCalls) and returns the text of the result
// rather than its JSON envelope.
type serverTool struct {
	name   string
	inner  interfaces.Tool // the SDK's adapter, for the parameter schema
	schema any             // the server's input schema, to complete what the adapter leaves out (completeParameters)
	tool   string          // name on the server
	server interfaces.MCPServer
}

func (t *serverTool) Name() string        { return t.name }
func (t *serverTool) DisplayName() string { return t.name }
func (t *serverTool) Internal() bool      { return false }
func (t *serverTool) Description() string { return t.inner.Description() }

func (t *serverTool) Parameters() map[string]interfaces.ParameterSpec {
	return completeParameters(t.inner.Parameters(), t.schema)
}

// completeParameters fills in what the SDK's adapter leaves out of a server's schema. A parameter without "type" (an
// optional one of a Python server, int | None, is {"anyOf": [{"type": "integer"}, {"type": "null"}]}) gets the type
// of its anyOf or oneOf that is not null, or string: without a type OpenAI refuses every request. A parameter without
// a description gets "" (the adapter writes "<nil>").
func completeParameters(params map[string]interfaces.ParameterSpec, schema any) map[string]interfaces.ParameterSpec {
	var props map[string]any
	if s, ok := schema.(map[string]any); ok {
		props, _ = s["properties"].(map[string]any)
	}
	for name, p := range params {
		if p.Description == "<nil>" {
			p.Description = ""
		}
		if p.Type == nil || p.Type == "" {
			p.Type = "string"
			prop, _ := props[name].(map[string]any)
			if t, items := unionType(prop); t != "" {
				p.Type = t
				if t == "array" {
					p.Items = items
				}
			}
			if p.Type == "array" && p.Items == nil {
				p.Items = &interfaces.ParameterSpec{Type: "string"}
			}
		}
		params[name] = p
	}
	return params
}

// unionType is the one type that is not null among the alternatives (anyOf, oneOf) of a property; "" when there is
// not exactly one
func unionType(prop map[string]any) (string, *interfaces.ParameterSpec) {
	for _, key := range []string{"anyOf", "oneOf"} {
		alts, ok := prop[key].([]any)
		if !ok {
			continue
		}
		var found map[string]any
		for _, a := range alts {
			m, _ := a.(map[string]any)
			if t, _ := m["type"].(string); t != "" && t != "null" {
				if found != nil {
					return "", nil
				}
				found = m
			}
		}
		if found == nil {
			return "", nil
		}
		var items *interfaces.ParameterSpec
		if it, ok := found["items"].(map[string]any); ok {
			if t, _ := it["type"].(string); t != "" {
				items = &interfaces.ParameterSpec{Type: t}
			}
		}
		return found["type"].(string), items
	}
	return "", nil
}

func (t *serverTool) Run(ctx context.Context, input string) (string, error) {
	return t.Execute(ctx, input)
}

func (t *serverTool) Execute(ctx context.Context, args string) (string, error) {
	recorder := recorderFrom(ctx)
	call := recorder.add(ToolCall{ToolName: t.name, Args: args})

	var parsed map[string]interface{}
	if strings.TrimSpace(args) != "" {
		if err := json.Unmarshal([]byte(args), &parsed); err != nil {
			return "", fmt.Errorf("invalid arguments for %s: %w", t.name, err)
		}
	}
	if parsed == nil {
		parsed = map[string]interface{}{}
	}
	// The user's time zone, for the tools that take one, when the model
	// did not give it.
	if zone := timezoneFrom(ctx); zone != "" {
		if _, takesZone := t.Parameters()["timezone"]; takesZone {
			if v, _ := parsed["timezone"].(string); strings.TrimSpace(v) == "" {
				parsed["timezone"] = zone
			}
		}
	}

	resp, err := t.server.CallTool(ctx, t.tool, parsed)
	if err != nil {
		return "", err
	}
	text := contentText(resp.Content)
	if resp.IsError {
		if text == "" {
			text = "the tool reported an error"
		}
		return "", errors.New(text)
	}
	recorder.setResult(call, text)
	return text, nil
}

// contentText joins the text parts of an MCP result. Other parts
// (images, resources) are passed on as JSON.
func contentText(content interface{}) string {
	switch c := content.(type) {
	case nil:
		return ""
	case string:
		return c
	case []byte:
		return string(c)
	}
	raw, err := json.Marshal(content)
	if err != nil {
		return fmt.Sprintf("%v", content)
	}
	var parts []map[string]interface{}
	if err := json.Unmarshal(raw, &parts); err != nil {
		return string(raw)
	}
	var b strings.Builder
	for _, p := range parts {
		if b.Len() > 0 {
			b.WriteString("\n")
		}
		if text, ok := p["text"].(string); ok && (p["type"] == nil || p["type"] == "text") {
			b.WriteString(text)
			continue
		}
		pj, _ := json.Marshal(p)
		b.Write(pj)
	}
	return b.String()
}

// toolCallRecorder collects the tool calls of one prompt.
type toolCallRecorder struct {
	mu   sync.Mutex
	list []ToolCall
}

// add records a call and returns its index (for setResult).
func (r *toolCallRecorder) add(c ToolCall) int {
	if r == nil {
		return -1
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.list = append(r.list, c)
	return len(r.list) - 1
}

func (r *toolCallRecorder) setResult(i int, result string) {
	if r == nil || i < 0 {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if i < len(r.list) {
		r.list[i].Result = result
	}
}

func (r *toolCallRecorder) calls() []ToolCall {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]ToolCall(nil), r.list...)
}

type recorderKey struct{}

func withRecorder(ctx context.Context, r *toolCallRecorder) context.Context {
	return context.WithValue(ctx, recorderKey{}, r)
}

func recorderFrom(ctx context.Context) *toolCallRecorder {
	r, _ := ctx.Value(recorderKey{}).(*toolCallRecorder)
	return r
}
