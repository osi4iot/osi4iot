package fem

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestPickResult(t *testing.T) {
	m, err := Parse(map[string]any{
		"problem":   "structural",
		"mesh":      map[string]any{"beam": map[string]any{"L": 4.0, "n": 2.0}},
		"materials": map[string]any{"m": map[string]any{"E": 1000.0}},
		"sections":  map[string]any{"s": map[string]any{"A": 100.0, "Iz": 2.0}},
		"supports":  []any{map[string]any{"nodes": "start", "fix": "fixed"}},
		"loads":     []any{map[string]any{"nodes": "end", "fy": -10.0}},
	})
	if err != nil {
		t.Fatal(err)
	}
	r, err := Solve(context.Background(), m, Options{})
	if err != nil {
		t.Fatal(err)
	}

	p, err := PickResult(r, []string{"nodes.uy", "reactions.mz", "elements.extremes", "nodes.sxx", "springReactions"})
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(p)
	var got map[string]any
	_ = json.Unmarshal(data, &got)
	nodes := got["nodes"].(map[string]any)
	if len(nodes) != 1 || len(nodes["uy"].([]any)) != 3 || nodes["uy"].([]any)[2].(float64) != r.Nodes["uy"][2] {
		t.Errorf("nodes: %v", nodes)
	}
	if mz := got["reactions"].(map[string]any)["mz"].(map[string]any)["0"].(float64); mz != r.Reactions["mz"]["0"] {
		t.Errorf("reactions.mz: %v", mz)
	}
	if len(got["elements"].(map[string]any)["extremes"].([]any)) != 2 {
		t.Errorf("elements: %v", got["elements"])
	}
	for _, k := range []string{"springReactions", "summary", "shells"} {
		if _, ok := got[k]; ok {
			t.Errorf("%s was not asked for, or the result has none: %v", k, got[k])
		}
	}
	for _, k := range []string{"problem", "analysis", "dofs", "timeMs", "warnings"} {
		if _, ok := got[k]; !ok {
			t.Errorf("%s always comes", k)
		}
	}

	// the whole wins over its parts, in either order
	for _, paths := range [][]string{{"nodes", "nodes.uy"}, {"nodes.uy", "nodes"}} {
		p, _ := PickResult(r, paths)
		if n := p["nodes"].(map[string][]float64); len(n) != len(r.Nodes) {
			t.Errorf("%v: %v", paths, n)
		}
	}

	_, err = PickResult(r, []string{"nodes.uy", "node.uy", "elements.extremes.Mz", "summary.nope"})
	var v *ValidationError
	if !errors.As(err, &v) || len(v.Errors) != 3 || v.Errors[0].Path != "results[1]" || v.Errors[1].Path != "results[2]" {
		t.Fatalf("mistakes: %v", err)
	}
	if !strings.Contains(v.Errors[0].Message, "nodes") || !strings.Contains(v.Errors[1].Message, "ask for elements.extremes") {
		t.Errorf("messages: %v", v.Errors)
	}
}
