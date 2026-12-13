package fem

import (
	"math"
	"strconv"
	"testing"
)

// A wall with k = k₀·(1 + b·T): Kirchhoff's transformation, ∫k dT linear, gives its temperatures and its flux.
func TestConductivityTable(t *testing.T) {
	const L, k0, b, T0, T1 = 1.0, 10.0, 0.004, 500.0, 0.0
	for _, typ := range []string{"QU04", "QU08", "HEXA8", "TETRA10", "WEDGE6", "PYRA5"} {
		gen, args := "rect", dict{"lx": L, "ly": 0.1, "nx": 20, "ny": 1, "elemType": typ}
		if elemTypes[typ].dim == 3 {
			gen, args = "brick", dict{"lx": L, "ly": 0.1, "lz": 0.1, "nx": 20, "ny": 1, "nz": 1, "elemType": typ}
		}
		g, err := Generate(gen, args)
		if err != nil {
			t.Fatal(err)
		}
		r := solveModel(t, dict{"problem": "thermal", "elemType": typ, "nodes": g["nodes"], "elements": g["elements"],
			"materials":    dict{"m": dict{"k": []any{[]any{0, k0}, []any{1000, k0 * (1 + 1000*b)}}}},
			"properties":   []any{dict{"elements": "all", "material": "m"}},
			"temperatures": []any{dict{"nodes": dict{"x": 0}, "T": T0}, dict{"nodes": dict{"x": L}, "T": T1}}})
		F := func(T float64) float64 { return k0 * (T + b*T*T/2) }
		area := 0.1
		if elemTypes[typ].dim == 3 {
			area = 0.01
		}
		in := 0.0
		for n, v := range r.Reactions["Q"] {
			i, _ := strconv.Atoi(n)
			if x, _ := toVector(g["nodes"].([]any)[i]); x[0] == 0 {
				in += v
			}
		}
		near(t, typ+" heat", in, (F(T0)-F(T1))/L*area, 1e-3)
		for i, n := range g["nodes"].([]any) {
			x, _ := toVector(n)
			f := F(T0) + (F(T1)-F(T0))*x[0]/L
			T := (-1 + math.Sqrt(1+2*b*f/k0)) / b
			if math.Abs(r.Nodes["T"][i]-T) > 1.2 {
				t.Fatalf("%s: T at %g = %g, want %g", typ, x[0], r.Nodes["T"][i], T)
			}
		}
		near(t, typ+" flux", r.Gauss["qx"][3][0], (F(T0)-F(T1))/L, 5e-3)
	}
}

// Two walls pressed together with a conductance between them, their meshes different: the resistances add up. Steady and at the end
// of a long transient.
func TestThermalContact(t *testing.T) {
	for _, c := range []struct{ gen, typ string }{{"rect", "QU04"}, {"rect", "QU08"}, {"rect", "TR06"}, {"brick", "HEXA8"}, {"brick", "TETRA10"}, {"brick", "WEDGE6"}, {"brick", "PYRA5"}} {
		a, b := dict{"lx": 1, "ly": 0.5, "nx": 3, "ny": 2, "elemType": c.typ}, dict{"lx": 1, "ly": 0.5, "nx": 4, "ny": 2, "elemType": c.typ, "origin": []any{0, 0.5}}
		up, top := "y", 1.0
		if c.gen == "brick" {
			a, b = dict{"lx": 1, "ly": 1, "lz": 0.5, "nx": 2, "ny": 2, "nz": 2, "elemType": c.typ}, dict{"lx": 1, "ly": 1, "lz": 0.5, "nx": 3, "ny": 3, "nz": 2, "elemType": c.typ, "origin": []any{0, 0, 0.5}}
			up = "z"
		}
		nodes, elems, start := twoBodies(t, c.gen, a, b)
		lower := 0
		for i := range elems {
			if toInt(elems[i].([]any)[0]) < start {
				lower = i + 1
			}
		}
		model := dict{"problem": "thermal", "elemType": c.typ, "nodes": nodes, "elements": elems,
			"elementSets":  dict{"lower": indexRange(0, lower), "upper": indexRange(lower, len(elems))},
			"materials":    dict{"a": dict{"k": 2, "rho": 1, "c": 1}, "b": dict{"k": 4, "rho": 1, "c": 1}},
			"properties":   []any{dict{"elements": "lower", "material": "a"}, dict{"elements": "upper", "material": "b"}},
			"temperatures": []any{dict{"nodes": dict{up: 0}, "T": 100}, dict{"nodes": dict{up: top}, "T": 0}},
			"contacts":     []any{dict{"slave": dict{"elements": "upper", "boundary": dict{up: 0.5}}, "master": dict{"elements": "lower", "boundary": dict{up: 0.5}}, "conductance": 5}}}
		q := 100 / (0.5/2 + 1.0/5 + 0.5/4)
		check := func(name string, T []float64) {
			for i, n := range nodes {
				x, _ := toVector(n)
				h := x[len(x)-1]
				want := 100 - q*h/2
				if i >= start {
					want = q * (1 - h) / 4
				}
				if math.Abs(T[i]-want) > 0.03 {
					t.Errorf("%s %s: T of node %d at %v = %g, want %g", c.typ, name, i, x, T[i], want)
					return
				}
			}
		}
		check("steady", solveModel(t, model).Nodes["T"])
		model["analysis"] = dict{"type": "thermalTransient", "dt": 0.5, "steps": 60, "T0": 20}
		model["output"] = dict{"fields": []any{30}}
		r := solveModel(t, model)
		check("transient", r.Snapshots[0].Nodes["T"])
	}
}

// A block without losses heated by qv with c(T): the heat given is ∫ρ·c dT.
func TestHeatCapacityTable(t *testing.T) {
	g, err := Generate("rect", dict{"lx": 1, "ly": 1, "nx": 2, "ny": 2})
	if err != nil {
		t.Fatal(err)
	}
	for _, theta := range []float64{0.5, 1} {
		model := dict{"problem": "thermal", "elemType": "QU04", "nodes": g["nodes"], "elements": g["elements"],
			"materials":  dict{"m": dict{"k": 1, "rho": 2, "c": []any{[]any{0, 10}, []any{100, 30}}}},
			"properties": []any{dict{"elements": "all", "material": "m"}},
			"loads":      []any{dict{"elements": "all", "qv": 40}},
			"analysis":   dict{"type": "thermalTransient", "dt": 1, "steps": 50, "T0": 0, "theta": theta},
			"output":     dict{"fields": []any{50}}}
		r := solveModel(t, model)
		// 2·(10·T + 0.1·T²) = 40·50
		T := (-10 + math.Sqrt(100+0.4*1000)) / 0.2
		tol := 3e-2
		if theta == 0.5 {
			tol = 1e-6
		}
		near(t, "T", r.Snapshots[0].Nodes["T"][4], T, tol)
	}
}

// E, alpha and fy by temperatures in the static analysis: each element takes them at Tref + ΔT.
func TestWarmStructure(t *testing.T) {
	steel := dict{"E": []any{[]any{20, 2e11}, []any{520, 1e11}}, "alpha": []any{[]any{20, 1e-5}, []any{520, 2e-5}}, "fy": []any{[]any{20, 3e8}, []any{520, 1e8}}}
	E, al, fy := 1.5e11, 1.5e-5, 2e8 // at 270
	// a bar of each kind held at its ends and heated by 250
	for _, c := range []struct{ typ, gen string }{{"TRUSS2D", ""}, {"QU04", "rect"}, {"HEXA8", "brick"}} {
		model := dict{"problem": "structural", "elemType": c.typ, "materials": dict{"m": steel}, "sections": dict{"s": dict{"A": 0.01, "t": 0.1}},
			"properties": []any{dict{"elements": "all", "material": "m", "section": "s"}}, "analysis": dict{"type": "static", "Tref": 20}}
		if c.gen == "" {
			model["nodes"], model["elements"] = []any{[]any{0, 0}, []any{1, 0}}, []any{[]any{0, 1}}
			model["supports"] = []any{dict{"nodes": "all", "fix": "pinned"}}
			model["loads"] = []any{dict{"elements": "all", "dT": 250}}
		} else {
			args := dict{"lx": 1, "ly": 0.1, "nx": 3, "ny": 1}
			if c.gen == "brick" {
				args["lz"], args["nz"] = 0.1, 1
			}
			g, err := Generate(c.gen, args)
			if err != nil {
				t.Fatal(err)
			}
			model["nodes"], model["elements"] = g["nodes"], g["elements"]
			supports := []any{dict{"nodes": dict{"x": 0}, "fix": []any{"ux"}}, dict{"nodes": dict{"x": 1}, "fix": []any{"ux"}}, dict{"nodes": dict{"y": 0}, "fix": []any{"uy"}}}
			if c.gen == "brick" {
				supports = append(supports, dict{"nodes": dict{"z": 0}, "fix": []any{"uz"}})
			}
			model["supports"] = supports
			model["loads"] = []any{dict{"nodes": "all", "dT": 250}}
		}
		r := solveModel(t, model)
		if c.gen == "" {
			near(t, "N", r.Elements.N[0][0], -E*al*250*0.01, 1e-9)
			continue
		}
		near(t, c.typ, r.Gauss["sxx"][1][0], -E*al*250, 1e-9)
		// and plastic: it stays at fy of that temperature
		model["properties"] = []any{dict{"elements": "all", "material": "m", "section": "s", "plasticity": true}}
		near(t, c.typ+" plastic", solveModel(t, model).Gauss["sxx"][1][0], -fy, 1e-6)
	}
}
