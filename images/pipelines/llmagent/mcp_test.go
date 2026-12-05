package llmagent

import (
	"testing"

	sdkmcp "github.com/Ingenimax/agent-sdk-go/pkg/mcp"
)

// The schema of blender-mcp's search_api_docs (FastMCP): index is int | None. Without completing it, the parameter
// has no type and OpenAI refuses the whole request ("None is not valid under any of the given schemas").
func TestCompleteParameters(t *testing.T) {
	schema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"query":       map[string]any{"type": "string", "title": "Query"},
			"max_results": map[string]any{"type": "integer", "default": 20},
			"index":       map[string]any{"anyOf": []any{map[string]any{"type": "integer"}, map[string]any{"type": "null"}}, "default": nil},
			"names":       map[string]any{"anyOf": []any{map[string]any{"type": "array", "items": map[string]any{"type": "number"}}, map[string]any{"type": "null"}}},
			"either":      map[string]any{"anyOf": []any{map[string]any{"type": "integer"}, map[string]any{"type": "string"}}},
		},
		"required": []any{"query"},
	}
	tool := &serverTool{name: "blender__search_api_docs", inner: sdkmcp.NewMCPTool("search_api_docs", "Search", schema, nil), schema: schema}
	p := tool.Parameters()
	if p["index"].Type != "integer" || p["max_results"].Type != "integer" || p["query"].Type != "string" || !p["query"].Required {
		t.Errorf("%+v", p)
	}
	if p["names"].Type != "array" || p["names"].Items == nil || p["names"].Items.Type != "number" {
		t.Errorf("names %+v", p["names"])
	}
	if p["either"].Type != "string" {
		t.Errorf("either %+v", p["either"])
	}
	for name, spec := range p {
		if spec.Description == "<nil>" {
			t.Errorf("%s: description <nil>", name)
		}
	}
}
