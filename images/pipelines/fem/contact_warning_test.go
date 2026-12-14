package fem

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
)

// hertzModel is a quarter of a soft cylinder of radius 1 pressed on a stiff block by the pressure p at its middle.
func hertzModel(t *testing.T, p float64, analysis map[string]any, pair map[string]any) *Model {
	t.Helper()
	const n = 16
	var nodes, elements [][]any
	sets := map[string][]int{}
	for j := 0; j <= n; j++ {
		v := 1 - math.Pow(1-float64(j)/n, 2)
		for i := 0; i <= n; i++ {
			u := math.Pow(float64(i)/n, 2)
			nodes = append(nodes, []any{u * math.Sqrt(1-v*v/2), -v * math.Sqrt(1-u*u/2)})
		}
	}
	quads := func(set string, from, nx, ny int, down bool) {
		for j := range ny {
			for i := range nx {
				a, b := from+j*(nx+1)+i, from+(j+1)*(nx+1)+i
				sets[set] = append(sets[set], len(elements))
				if down {
					elements = append(elements, []any{b, b + 1, a + 1, a})
				} else {
					elements = append(elements, []any{a, a + 1, b + 1, b})
				}
			}
		}
	}
	quads("disc", 0, n, n, true)
	from := len(nodes)
	for j := range 5 {
		for i := range 25 {
			nodes = append(nodes, []any{float64(i) * 0.025, -1.3 + 0.075*float64(j)})
		}
	}
	quads("block", from, 24, 4, false)
	contact := map[string]any{"slave": map[string]any{"elements": "disc", "boundary": map[string]any{"box": [][]float64{{0, -1}, {0.6, -0.7}}}},
		"master": map[string]any{"elements": "block", "boundary": map[string]any{"y": -1}}}
	for k, v := range pair {
		contact[k] = v
	}
	model := map[string]any{"problem": "structural", "elemType": "QU04", "planeType": "planeStrain", "nodes": nodes, "elements": elements,
		"materials": map[string]any{"disc": map[string]any{"E": 1e9, "nu": 0.3}, "block": map[string]any{"E": 1e12, "nu": 0.3}},
		"sections":  map[string]any{"s": map[string]any{"t": 1}}, "elementSets": sets,
		"properties": []any{map[string]any{"elements": "disc", "material": "disc"}, map[string]any{"elements": "block", "material": "block"}},
		"supports":   []any{map[string]any{"nodes": map[string]any{"x": 0}, "fix": []string{"ux"}}, map[string]any{"nodes": map[string]any{"y": -1.3}, "fix": []string{"uy"}}},
		"loads":      []any{map[string]any{"boundary": map[string]any{"y": 0}, "p": p}}, "contacts": []any{contact}}
	if analysis != nil {
		model["analysis"] = analysis
	}
	raw, err := json.Marshal(model)
	if err != nil {
		t.Fatal(err)
	}
	m, err := ParseJSON(raw)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// With geometry linear a large load takes the sides of the cylinder through the block, and the result says so; with
// geometry nonlinear and the dual method nothing goes through, whatever the load is.
func TestContactPenetrationWarning(t *testing.T) {
	warned := func(m *Model) bool {
		r, err := Solve(t.Context(), m, Options{})
		if err != nil {
			t.Fatal(err)
		}
		return strings.Contains(strings.Join(r.Warnings, "|"), "into each other")
	}
	if warned(hertzModel(t, 1e6, nil, nil)) {
		t.Error("a small load warns")
	}
	if !warned(hertzModel(t, 25e6, nil, nil)) {
		t.Error("a large load does not warn")
	}
	for _, p := range []float64{25e6, 50e6} {
		m := hertzModel(t, p, map[string]any{"type": "static", "geometry": "nonlinear"}, map[string]any{"method": "dual"})
		r, err := Solve(t.Context(), m, Options{})
		if err != nil {
			t.Fatal(err)
		}
		// the top of the block barely moves: no node of the cylinder goes under it
		for k := range 17 * 17 {
			if y := m.Nodes[k][1] + r.Nodes["uy"][k]; y < -1.001*(1+p/1e12*10) {
				t.Errorf("load %g: node %d at y = %g", p, k, y)
			}
		}
	}
}
