package fem

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
)

// groundModel is a block on the ground along its bottom (y = 0 in 2D, z = 0 in 3D), pressed by q on its top, held
// across only against its rigid motions: the springs of the ground are given.
func groundModel(t *testing.T, typ string, springs map[string]any, q float64) map[string]any {
	t.Helper()
	var g map[string]any
	var err error
	model := map[string]any{"problem": "structural", "elemType": typ, "materials": map[string]any{"m": map[string]any{"E": 1e10, "nu": 0.3}},
		"analysis": map[string]any{"type": "static"}}
	if solid3Types[typ] != nil {
		g, err = Generate("brick", map[string]any{"lx": 1, "ly": 1, "lz": 0.5, "nx": 2, "ny": 2, "nz": 1, "elemType": typ})
		springs["boundary"] = map[string]any{"z": 0}
		model["supports"] = []any{map[string]any{"nodes": 0, "fix": []any{"ux", "uy"}}, map[string]any{"nodes": map[string]any{"near": []any{1, 0, 0}}, "fix": []any{"uy"}}}
		model["loads"] = []any{map[string]any{"boundary": map[string]any{"z": 0.5}, "p": q}}
	} else {
		g, err = Generate("rect", map[string]any{"lx": 1, "ly": 0.5, "nx": 3, "ny": 1, "elemType": typ})
		springs["boundary"] = map[string]any{"y": 0}
		model["sections"] = map[string]any{"s": map[string]any{"t": 0.2}}
		model["supports"] = []any{map[string]any{"nodes": 0, "fix": []any{"ux"}}}
		model["loads"] = []any{map[string]any{"boundary": map[string]any{"y": 0.5}, "p": q}}
	}
	if err != nil {
		t.Fatal(err)
	}
	model["nodes"], model["elements"] = g["nodes"], g["elements"]
	model["springs"] = []any{springs}
	return model
}

// A block on a linear ground under a uniform pressure settles by q/k, its bottom pressing q (the faces of straight
// sides at their nodes, the quadratic ones at their points of Gauss).
func TestGroundLinear(t *testing.T) {
	const q, k, E = 2e5, 5e7, 1e10
	for _, typ := range []string{"QU04", "QU08", "TR06", "HEXA8", "TETRA4", "TETRA10", "WEDGE6", "PYRA5"} {
		t.Run(typ, func(t *testing.T) {
			m := groundModel(t, typ, map[string]any{"k": map[string]any{"n": k}}, q)
			r := solveModel(t, m)
			name, up := "uz", 2
			if solid3Types[typ] == nil {
				name, up = "uy", 1
			}
			for i, v := range r.Nodes[name] {
				h := toFloat(m["nodes"].([]any)[i].([]any)[up]) // uniaxial: q·h/E above the ground
				near(t, "settlement", v, -q/k-q*h/E, 1e-6)
			}
			s := r.SurfaceSupports[0]
			near(t, "pressure", s.MaxPressure, q, 1e-6)
			if s.Pressing != s.Points {
				t.Errorf("%+v", s)
			}
		})
	}
}

// A stiff footing on a ground that only pushes, under a load at an eccentricity e beyond the kern (B/6): it lifts off,
// the ground pressing along c = 3·(B/2 − e) from the edge with the load, to 2·N/(c·t) there.
func TestGroundUplift(t *testing.T) {
	const B, N, e, k, th = 2.0, 1e5, 0.6, 1e8, 1.0
	g, err := Generate("rect", map[string]any{"lx": B, "ly": 0.4, "nx": 40, "ny": 2})
	if err != nil {
		t.Fatal(err)
	}
	r := solveModel(t, map[string]any{"problem": "structural", "elemType": "QU04", "nodes": g["nodes"], "elements": g["elements"],
		"materials": map[string]any{"m": map[string]any{"E": 1e14, "nu": 0}}, "sections": map[string]any{"s": map[string]any{"t": th}},
		"supports": []any{map[string]any{"nodes": 0, "fix": []any{"ux"}}},
		"springs":  []any{map[string]any{"boundary": map[string]any{"y": 0}, "k": map[string]any{"n": k}, "unilateral": true}},
		"loads":    []any{map[string]any{"nodes": map[string]any{"near": []any{B/2 + e, 0.4}}, "fy": -N}},
		"analysis": map[string]any{"type": "static"}})
	c := 3 * (B/2 - e)
	var from, pMax float64
	from = B
	for i, p := range r.Nodes["groundPressure"] {
		x := g["nodes"].([]any)[i].([]any)[0].(float64)
		if p > 0 {
			from = math.Min(from, x)
		}
		pMax = math.Max(pMax, p)
	}
	if math.Abs(B-from-c) > B/40 {
		t.Errorf("the ground presses from %g, want %g", from, B-c)
	}
	near(t, "edge pressure", pMax, 2*N/(c*th), 0.03)
	if r.Unilateral == nil || r.Unilateral.Iterations < 2 {
		t.Errorf("%+v", r.Unilateral)
	}
}

// A curve with a plateau, a gap and shells, on both sides.
func TestGroundCurveGapShells(t *testing.T) {
	const E = 1e10
	// the curve: 0.01 at 1e5, 0.03 at 1.5e5, then 1.5e5: under 1.2e5 the block settles by 0.01 + 0.2e5/(0.5e5/0.02)
	m := groundModel(t, "QU04", map[string]any{"curve": []any{[]any{0, 0}, []any{0.01, 1e5}, []any{0.03, 1.5e5}}, "unilateral": true}, 1.2e5)
	r := solveModel(t, m)
	near(t, "curve", r.Nodes["uy"][0], -0.018, 1e-6)
	near(t, "pressure", r.SurfaceSupports[0].MaxPressure, 1.2e5, 1e-6)
	// past the plateau it has nothing left to carry it
	m = groundModel(t, "QU04", map[string]any{"curve": []any{[]any{0, 0}, []any{0.01, 1e5}, []any{0.03, 1.5e5}}, "unilateral": true}, 1.6e5)
	b, _ := json.Marshal(m)
	if _, err := SolveJSON(t.Context(), b, Options{}); err == nil {
		t.Error("no error past the plateau")
	}
	// a gap: q/k after it
	r = solveModel(t, groundModel(t, "HEXA8", map[string]any{"k": map[string]any{"n": 1e8}, "unilateral": true, "gap": 0.002}, 1e5))
	near(t, "gap", r.Nodes["uz"][0], -0.002-1e5/1e8, 1e-6)
	// shells: the ground below them ("+", it pushes along their normal) and above ("-")
	nodes, elems := plateGrid(4, 1, 1)
	for _, c := range []struct {
		side string
		p    float64
	}{{"+", -1e4}, {"-", 1e4}} {
		r := solve(t, `{"problem":"structural","elemType":"SHELL3D","nodes":`+nodes+`,"elements":`+elems+`,"materials":{"m":{"E":2e11,"nu":0.3}},
			"sections":{"s":{"t":0.01}},"supports":[{"nodes":0,"fix":["ux","uy"]},{"nodes":4,"fix":["uy"]}],
			"springs":[{"elements":"all","k":{"n":1e7},"unilateral":"`+c.side+`"}],"loads":[{"elements":"all","p":`+ftoa(c.p)+`}],"analysis":{"type":"static"}}`)
		for _, v := range r.Nodes["uz"] {
			near(t, "shell "+c.side, v, c.p/1e7, 1e-6)
		}
	}
	// the wrong side lifts off everything: a mechanism
	_, err := SolveJSON(t.Context(), []byte(`{"problem":"structural","elemType":"SHELL3D","nodes":`+nodes+`,"elements":`+elems+`,"materials":{"m":{"E":2e11,"nu":0.3}},
		"sections":{"s":{"t":0.01}},"supports":[{"nodes":0,"fix":["ux","uy"]},{"nodes":4,"fix":["uy"]}],
		"springs":[{"elements":"all","k":{"n":1e7},"unilateral":"-"}],"loads":[{"elements":"all","p":-1e4}],"analysis":{"type":"static"}}`), Options{})
	if err == nil {
		t.Error("no error with the ground on the wrong side")
	}
	_ = E
}

func toFloat(v any) float64 {
	switch x := v.(type) {
	case int:
		return float64(x)
	case float64:
		return x
	}
	panic("not a number")
}

func ftoa(v float64) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func TestGroundErrors(t *testing.T) {
	for _, c := range []struct {
		springs map[string]any
		want    string
	}{
		{map[string]any{"curve": []any{[]any{0.001, 0}, []any{0.01, 1e5}}}, "[0, 0]"},
		{map[string]any{"curve": []any{[]any{0, 0}, []any{0.01, 1e5}, []any{0.02, 5e4}}}, "must not fall"},
		{map[string]any{"k": map[string]any{"n": 1e7}, "curve": []any{[]any{0, 0}, []any{0.01, 1e5}}}, "not both"},
		{map[string]any{"k": map[string]any{"n": 1e7}, "gap": 0.01}, "gap is for a ground that only pushes"},
		{map[string]any{"curve": []any{[]any{-0.01, -1e4}, []any{0, 0}, []any{0.01, 1e5}}, "unilateral": true}, "no points of negative"},
		{map[string]any{"k": map[string]any{"n": 1e7}, "unilateral": "+"}, "must be true or false"},
	} {
		b, _ := json.Marshal(groundModel(t, "QU04", c.springs, 1e5))
		_, err := ParseJSON(b)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
	// other analyses take it linear, with a warning
	m := groundModel(t, "QU04", map[string]any{"k": map[string]any{"n": 1e7}, "unilateral": true}, 0)
	m["analysis"] = map[string]any{"type": "modal", "modes": 2}
	m["materials"] = map[string]any{"m": map[string]any{"E": 1e10, "nu": 0.3, "rho": 2500}}
	r := solveModel(t, m)
	if !strings.Contains(strings.Join(r.Warnings, " "), "as linear") {
		t.Error(r.Warnings)
	}
}
