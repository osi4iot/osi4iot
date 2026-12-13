package fem

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
)

// hotBlock is a thermomechanical block of 1 × 0.5 (× 0.5) of elements of a type, with the changes given.
func hotBlock(t *testing.T, typ string, mat dict, change dict) dict {
	t.Helper()
	gen, args := "rect", dict{"lx": 1, "ly": 0.5, "nx": 3, "ny": 2, "elemType": typ}
	if elemTypes[typ].dim == 3 {
		gen, args = "brick", dict{"lx": 1, "ly": 0.5, "lz": 0.5, "nx": 2, "ny": 1, "nz": 1, "elemType": typ}
	}
	g, err := Generate(gen, args)
	if err != nil {
		t.Fatal(err)
	}
	model := dict{"problem": "thermomechanical", "elemType": typ, "nodes": g["nodes"], "elements": g["elements"],
		"materials": dict{"m": mat}, "properties": []any{dict{"elements": "all", "material": "m"}},
		"output": dict{"fields": "last"}}
	for k, v := range change {
		model[k] = v
	}
	return model
}

// sides holds the bottom and the left of a block, and its back in 3D.
func sides(typ string, ends bool) []any {
	out := []any{dict{"nodes": dict{"x": 0}, "fix": []any{"ux"}}, dict{"nodes": dict{"y": 0}, "fix": []any{"uy"}}}
	if elemTypes[typ].dim == 3 {
		out = append(out, dict{"nodes": dict{"z": 0}, "fix": []any{"uz"}})
	}
	if ends {
		out = append(out, dict{"nodes": dict{"x": 1}, "fix": []any{"ux"}})
	}
	return out
}

var hotTypes = []string{"QU04", "QU08", "TR06", "HEXA8", "TETRA10", "WEDGE6", "PYRA5"}

// The same model by both ways: that of the linear structure and this one, which the coupling twoWay without heat of the
// structure to give (alpha tiny would hide it: here the table of E is constant) asks for.
func TestHotAgainstLinear(t *testing.T) {
	for _, typ := range hotTypes {
		run := func(E any) *Result {
			return solveModel(t, hotBlock(t, typ, dict{"E": E, "nu": 0.3, "k": 2, "rho": 4, "c": 0.5, "alpha": 1e-4}, dict{
				"supports":     []any{dict{"nodes": dict{"x": 0}, "fix": "fixed"}},
				"temperatures": []any{dict{"nodes": dict{"x": 0}, "T": 20}},
				"loads":        []any{dict{"boundary": dict{"x": 1}, "q": 40}, dict{"boundary": dict{"x": 1}, "qy": -0.3}},
				"analysis":     dict{"type": "thermomechanical", "dt": 0.05, "steps": 6, "T0": 20, "Tref": 15}}))
		}
		a, b := run(1000), run([]any{[]any{0, 1000}, []any{500, 1000}})
		for _, f := range []string{"ux", "uy", "T", "sxx", "vonMises"} {
			most := 0.0
			for _, v := range a.Snapshots[0].Nodes[f] {
				most = math.Max(most, math.Abs(v))
			}
			for i, v := range a.Snapshots[0].Nodes[f] {
				if got := b.Snapshots[0].Nodes[f][i]; math.Abs(got-v) > 1e-6*most {
					t.Fatalf("%s: %s of node %d = %g, want %g", typ, f, i, got, v)
				}
			}
		}
	}
}

// A block held at its ends and heated evenly: σ = −E(T)·α(T)·(T − Tref); and free, it expands without stress.
func TestHotTables(t *testing.T) {
	E := []any{[]any{0, 2e11}, []any{1000, 1e11}}
	al := []any{[]any{0, 1e-5}, []any{1000, 2e-5}}
	for _, typ := range hotTypes {
		for _, geometry := range []string{"linear", "nonlinear"} {
			for _, held := range []bool{true, false} {
				r := solveModel(t, hotBlock(t, typ, dict{"E": E, "nu": 0.3, "k": 50, "rho": 7800, "c": 500, "alpha": al}, dict{
					"supports":     sides(typ, held),
					"functions":    dict{"f": dict{"type": "ramp", "t1": 10}},
					"temperatures": []any{dict{"nodes": "all", "T": 400, "function": "f"}},
					"analysis":     dict{"type": "thermomechanical", "geometry": geometry, "dt": 1, "steps": 10, "T0": 0, "Tref": 0}}))
				e := 1.4e-5 * 400
				x := r.Snapshots[0]
				if held {
					near(t, typ+" "+geometry+" sxx", x.Nodes["sxx"][1], -1.6e11*e, 0.02)
					if geometry == "linear" {
						near(t, typ+" sxx", x.Nodes["sxx"][1], -1.6e11*e, 1e-6)
					}
					continue
				}
				i := len(x.Nodes["ux"]) - 1
				most := 0.0
				for _, v := range x.Nodes["ux"] {
					most = math.Max(most, v)
				}
				near(t, typ+" "+geometry+" free", most, e, 0.004)
				if s := x.Nodes["vonMises"][i]; s > 1e-4*1.6e11*e {
					t.Errorf("%s %s: free, it has a stress of %g", typ, geometry, s)
				}
			}
		}
	}
}

// A bar held at its ends and heated until it yields, then cooled: hot it has −fy(T), and cold a tension, E·εp, up to fy.
func TestHotPlasticCycle(t *testing.T) {
	const E, al = 2e11, 1e-5
	fy := []any{[]any{0, 3e8}, []any{400, 1e8}}
	for _, typ := range hotTypes {
		r := solveModel(t, hotBlock(t, typ, dict{"E": E, "nu": 0.3, "k": 50, "rho": 7800, "c": 500, "alpha": al, "fy": fy}, dict{
			"properties":   []any{dict{"elements": "all", "material": "m", "plasticity": true}},
			"supports":     sides(typ, true),
			"functions":    dict{"f": dict{"type": "table", "t": []any{0, 10, 20}, "v": []any{0, 1, 0}}},
			"temperatures": []any{dict{"nodes": "all", "T": 200, "function": "f"}},
			"output":       dict{"fields": []any{10, 20}, "history": []any{dict{"nodes": 0, "fields": []any{"T"}}}},
			"analysis":     dict{"type": "thermomechanical", "dt": 1, "steps": 20, "T0": 0, "Tref": 0}}))
		near(t, typ+" hot", r.Snapshots[0].Nodes["sxx"][0], -2e8, 1e-5) // elastic −4e8
		if len(r.History) != 1 || len(r.Warnings) > 0 {                 // only the history asked for
			t.Errorf("%s: %d histories, %v", typ, len(r.History), r.Warnings)
		}
		near(t, typ+" cold", r.Snapshots[1].Nodes["sxx"][0], 2e8, 1e-5)
		near(t, typ+" plastic", r.Snapshots[1].Nodes["plasticStrain"][0], 200*al-2e8/E, 1e-5)
	}
}

// Stretched fast, without time for the heat to leave: it cools while it is elastic (Kelvin), −Tabs·α·σ/(ρ·c), and heats with
// its plastic flow (Taylor and Quinney), χ·fy·εp/(ρ·c).
func TestHotTwoWay(t *testing.T) {
	const E, al, rho, c, fy, T0, strain = 2e11, 1.2e-5, 7800.0, 500.0, 3e8, 293.0, 0.01
	for _, typ := range hotTypes {
		model := hotBlock(t, typ, dict{"E": E, "nu": 0.3, "k": 50, "rho": rho, "c": c, "alpha": al, "fy": fy}, dict{
			"properties": []any{dict{"elements": "all", "material": "m", "plasticity": true}},
			"supports":   append(sides(typ, false), dict{"nodes": dict{"x": 1}, "fix": dict{"ux": strain}}),
			"functions":  dict{"go": dict{"type": "ramp", "t1": 1}},
			"output":     dict{"fields": []any{0.1, 1}},
			"analysis": dict{"type": "thermomechanical", "coupling": "twoWay", "dt": 0.05, "steps": 20, "T0": T0, "Tref": T0,
				"motion": "go"}})
		r := solveModel(t, model)
		cooled := T0 * (math.Exp(-al*E*0.001/(rho*c)) - 1)
		near(t, typ+" elastic", r.Snapshots[0].Nodes["T"][0]-T0, cooled, 0.01)
		want := -T0*al*fy/(rho*c) + 0.9*fy*(strain-fy/E)/(rho*c)
		near(t, typ+" plastic", r.Snapshots[1].Nodes["T"][0]-T0, want, 0.02)
	}
}

// hotPair is a base and a block on it (or beside it), with their sets.
func hotPair(t *testing.T, gen, typ string, a, b dict) dict {
	t.Helper()
	a["elemType"], b["elemType"] = typ, typ
	nodes, elems, start := twoBodies(t, gen, a, b)
	lower := 0
	for i := range elems {
		if toInt(elems[i].([]any)[0]) < start {
			lower = i + 1
		}
	}
	return dict{"elemType": typ, "nodes": nodes, "elements": elems,
		"elementSets": dict{"base": indexRange(0, lower), "block": indexRange(lower, len(elems))},
		"sets":        dict{"blockNodes": indexRange(start, len(nodes))}}
}

// A hot bar that expands until it touches a cold one, beyond a gap: no heat goes until then; at the end the flow is that of
// the resistances, with the conductance of the pressure, and the pressure that of the expansion that does not fit.
func TestHotGapCloses(t *testing.T) {
	const E, al, k, gap, Th = 1e11, 1e-5, 100.0, 1e-3, 200.0
	h := func(p float64) float64 { return 100 + p*(900/1e8) }
	// by hand: the flow q, the mean temperatures and the pressure
	p := 0.0
	for range 200 {
		q := Th / (1/k + 1/h(p) + 1/k)
		mean := (Th - q/k/2) + q/k/2
		p = (p + E/2*(al*mean-gap)) / 2
	}
	q := Th / (1/k + 1/h(p) + 1/k)
	for _, method := range []string{"penalty", "dual"} {
		for _, geometry := range []string{"linear", "nonlinear"} {
			if method == "dual" && geometry == "linear" {
				continue
			}
			for _, typ := range []string{"QU04", "QU08"} {
				model := hotPair(t, "rect", typ, dict{"lx": 1, "ly": 0.2, "nx": 10, "ny": 2}, dict{"lx": 1, "ly": 0.2, "nx": 10, "ny": 3, "origin": []any{1 + gap, 0}})
				for key, v := range (dict{"problem": "thermomechanical",
					"materials":  dict{"m": dict{"E": E, "nu": 0, "k": k, "rho": 1, "c": 100, "alpha": al}},
					"properties": []any{dict{"elements": "all", "material": "m"}},
					"supports": []any{dict{"nodes": dict{"x": 0}, "fix": []any{"ux"}}, dict{"nodes": dict{"x": 2 + gap}, "fix": []any{"ux"}},
						dict{"nodes": dict{"y": 0}, "fix": []any{"uy"}}},
					"temperatures": []any{dict{"nodes": dict{"x": 0}, "T": Th}, dict{"nodes": dict{"x": 2 + gap}, "T": 0}},
					"contacts": []any{dict{"slave": dict{"elements": "block", "boundary": dict{"x": 1 + gap}}, "master": dict{"elements": "base", "boundary": dict{"x": 1}},
						"conductance": []any{[]any{0, h(0)}, []any{1e8, h(1e8)}}, "method": method}},
					"analysis": dict{"type": "thermomechanical", "geometry": geometry, "dt": 0.1, "steps": 150, "T0": 0, "Tref": 0},
					"output":   dict{"fields": []any{0.1, 15}, "history": []any{dict{"nodes": 1, "fields": []any{"T", "ux"}}}}}) {
					model[key] = v
				}
				r := solveModel(t, model)
				name := method + " " + geometry + " " + typ
				cold := 0.0
				for _, n := range model["sets"].(dict)["blockNodes"].([]int) {
					cold = math.Max(cold, math.Abs(r.Snapshots[0].Nodes["T"][n]))
				}
				if cold > 1e-6 {
					t.Errorf("%s: before they touch the cold bar is at %g", name, cold)
				}
				for n, v := range model["nodes"].([]any) {
					if x, _ := toVector(v); math.Abs(x[0]-1) < 1e-9 {
						near(t, name+" flow", k*(Th-r.Snapshots[1].Nodes["T"][n]), q, 0.01)
					}
				}
				near(t, name+" pressure", r.Contact.Pairs[0].MaxPressure, p, 0.02)
				if len(r.Warnings) > 0 {
					t.Error(name, r.Warnings)
				}
			}
		}
	}
}

// dragged is a block pressed on a base and dragged over it by its top.
func dragged(t *testing.T, gen, typ string, press, slide float64) dict {
	a, b := dict{"lx": 1.4, "ly": 0.3, "nx": 14, "ny": 3}, dict{"lx": 0.5, "ly": 0.3, "nx": 6, "ny": 3, "origin": []any{0.3, 0.3}}
	up, u, q := "y", "uy", "qy"
	if gen == "brick" {
		a = dict{"lx": 1.4, "ly": 0.4, "lz": 0.3, "nx": 7, "ny": 2, "nz": 2}
		b = dict{"lx": 0.5, "ly": 0.3, "lz": 0.3, "nx": 3, "ny": 2, "nz": 2, "origin": []any{0.3, 0.05, 0.3}}
		up, u, q = "z", "uz", "qz"
	}
	model := hotPair(t, gen, typ, a, b)
	supports := []any{dict{"nodes": dict{up: 0}, "fix": "fixed"}, dict{"nodes": dict{up: 0.6}, "fix": dict{"ux": slide}}}
	if gen == "brick" {
		supports = append(supports, dict{"nodes": dict{"z": 0.6}, "fix": []any{"uy"}})
	}
	_ = u
	model["supports"] = supports
	model["loads"] = []any{dict{"boundary": dict{up: 0.6}, q: -press}}
	model["properties"] = []any{dict{"elements": "all", "material": "m"}}
	model["contacts"] = []any{dict{"slave": dict{"elements": "block", "boundary": dict{up: 0.3}}, "master": dict{"elements": "base", "boundary": dict{up: 0.3}}}}
	return model
}

// The friction heats: what a block dragged without losses gives to both bodies is μ·N·s.
func TestHotFriction(t *testing.T) {
	const press, slide, mu = 1e6, 0.3, 0.2
	for _, c := range []struct {
		gen, typ string
		area     float64
	}{{"rect", "QU04", 0.5}, {"rect", "QU08", 0.5}, {"brick", "HEXA8", 0.15}} {
		for _, method := range []string{"penalty", "dual"} {
			model := dragged(t, c.gen, c.typ, press, slide)
			model["problem"] = "thermomechanical"
			model["materials"] = dict{"m": dict{"E": 1e10, "nu": 0.3, "k": 50, "rho": 1000, "c": 1, "alpha": 0}}
			pair := model["contacts"].([]any)[0].(dict)
			pair["friction"], pair["method"], pair["conductance"] = mu, method, 1e4
			model["functions"] = dict{"go": dict{"type": "ramp", "t1": 1}}
			model["analysis"] = dict{"type": "thermomechanical", "geometry": "nonlinear", "coupling": "twoWay", "dt": 0.05, "steps": 20, "T0": 293, "Tref": 293,
				"motion": "go", "mass": "lumped"}
			model["output"] = dict{"fields": "last", "history": []any{dict{"nodes": 30, "fields": []any{"T", "ux"}}}}
			b, m := model, 0.0
			r := solveModel(t, b)
			if len(r.Snapshots) != 1 || len(r.Warnings) > 0 {
				t.Fatal(c.typ, method, r.Warnings)
			}
			// the heat held: ∫ρ·c·(T − T₀) with the nodal temperatures averaged at the points
			data, _ := json.Marshal(model)
			mm, err := ParseJSON(data)
			if err != nil {
				t.Fatal(err)
			}
			for _, el := range mm.elems {
				for _, pt := range mm.newSolid(el).pts {
					T := 0.0
					for i, n := range el.nodes {
						T += pt.n[i] * (r.Snapshots[0].Nodes["T"][n] - 293)
					}
					m += 1000 * T * pt.w
				}
			}
			near(t, c.typ+" "+method, m, mu*press*c.area*slide, 0.03)
		}
	}
}

// Archard: the volume worn is k·N·s, whatever the pressure is like; with friction and without it, by both methods.
func TestWearVolume(t *testing.T) {
	const press, slide, wear = 1e6, 0.3, 2e-11
	for _, c := range []struct {
		gen, typ string
		area     float64
	}{{"rect", "QU04", 0.5}, {"rect", "QU08", 0.5}, {"brick", "HEXA8", 0.15}} {
		for _, method := range []string{"penalty", "dual"} {
			for _, mu := range []float64{0, 0.2} {
				model := dragged(t, c.gen, c.typ, press, slide)
				model["problem"] = "structural"
				model["materials"] = dict{"m": dict{"E": 1e10, "nu": 0.3}}
				model["loads"].([]any)[0].(dict)["fixed"] = true
				pair := model["contacts"].([]any)[0].(dict)
				pair["method"], pair["wear"] = method, wear
				if mu > 0 {
					pair["friction"] = mu
				}
				model["analysis"] = dict{"type": "static", "geometry": "nonlinear", "increments": 15}
				delete(model, "output")
				r := solveModel(t, model)
				near(t, c.typ+" "+method, r.Contact.Pairs[0].WornVolume, wear*press*c.area*slide, 0.02)
			}
		}
	}
}

// Two blocks pressed by a displacement as one slides a little on the other: what wears unloads them. With N steps,
// p(n) = (p(n−1) + K·δ/N)/(1 + K·k·s/N), K = E/(2·L).
func TestWearUnloads(t *testing.T) {
	const E, L, delta, slide, N = 1e10, 0.5, 1e-4, 1e-4, 10
	const K = E / (2 * L)
	wear := 2 / (K * slide)
	p := 0.0
	for range N {
		p = (p + K*delta/N) / (1 + K*wear*slide/N)
	}
	for _, method := range []string{"penalty", "dual"} {
		model := hotPair(t, "rect", "QU04", dict{"lx": 1, "ly": L, "nx": 4, "ny": 2}, dict{"lx": 1, "ly": L, "nx": 5, "ny": 2, "origin": []any{0, L}})
		for key, v := range (dict{"problem": "structural", "materials": dict{"m": dict{"E": E, "nu": 0}},
			"properties": []any{dict{"elements": "all", "material": "m"}},
			"supports": []any{dict{"nodes": dict{"y": 0}, "fix": "fixed"}, dict{"nodes": dict{"y": 2 * L}, "fix": dict{"uy": -delta, "ux": slide}},
				dict{"nodes": "blockNodes", "fix": dict{"ux": slide}}},
			"contacts": []any{dict{"slave": dict{"elements": "block", "boundary": dict{"y": L}}, "master": dict{"elements": "base", "boundary": dict{"y": L}},
				"wear": wear, "method": method}},
			"analysis": dict{"type": "static", "geometry": "nonlinear", "increments": N}}) {
			model[key] = v
		}
		r := solveModel(t, model)
		near(t, method, r.Contact.Pairs[0].MaxPressure, p, 0.01)
		near(t, method+" depth", r.Contact.Pairs[0].MaxWear, delta-p/K, 0.01)
		data, _ := json.Marshal(model)
		m, err := ParseJSON(data)
		if err != nil {
			t.Fatal(err)
		}
		x, err := ExportViewer(t.Context(), m, Options{}, map[string]any{})
		if err != nil {
			t.Fatal(err)
		}
		if out, _ := json.Marshal(x.Results); !strings.Contains(string(out), "Contact_Wear") {
			t.Errorf("%s: the viewer has no Contact_Wear", method)
		}
		// the worn surface is drawn where it is: what the block has lost, not inside the base
		if err := buildViewer(t.Context(), m, Options{}, map[string]any{"animation": false}, func(x *viewerExporter, r *Result) error {
			st := &x.states[len(x.states)-1]
			for _, c := range r.Contact.Pairs[0].Points {
				if c.Pressure > 0 {
					near(t, method+" drawn", x.nodeDisp(st, c.Node)[1]-st.u[6*c.Node+1], c.Wear, 1e-9)
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
}

// What it does not take is told, and the viewer animates it with the temperatures and the stresses of each instant.
func TestHotErrorsAndViewer(t *testing.T) {
	base := func(change func(m, a dict)) dict {
		m := hotBlock(t, "QU04", dict{"E": 2e11, "nu": 0.3, "k": 50, "rho": 7800, "c": 500, "alpha": 1e-5, "fy": 3e8}, dict{
			"supports": sides("QU04", true), "loads": []any{dict{"elements": "all", "qv": 5e8}}})
		a := dict{"type": "thermomechanical", "coupling": "twoWay", "dt": 1, "steps": 4, "T0": 293, "Tref": 293}
		m["analysis"] = a
		change(m, a)
		return m
	}
	for want, change := range map[string]func(m, a dict){
		"absoluteZero":        func(m, a dict) { a["T0"], a["Tref"] = 20, 20 },
		"goes with coupling":  func(m, a dict) { a["plasticHeat"] = 0.5; delete(a, "coupling") },
		"from 0 to 1":         func(m, a dict) { a["plasticHeat"] = 1.5 },
		"must be quasiStatic": func(m, a dict) { a["mechanics"] = "dynamic" },
		"no function":         func(m, a dict) { a["motion"] = "nope" },
		"must grow":           func(m, a dict) { m["materials"].(dict)["m"].(dict)["E"] = []any{[]any{20, 1}, []any{10, 1}} },
		"goes with geometry": func(m, a dict) {
			a["motion"] = "f"
			delete(a, "coupling")
			m["functions"] = dict{"f": dict{"type": "ramp", "t1": 1}}
		},
		"is of the continuum": func(m, a dict) {
			m["elemType"], m["nodes"], m["elements"], m["sections"] = "TRUSS2D", []any{[]any{0, 0}, []any{1, 0}}, []any{[]any{0, 1}}, dict{"s": dict{"A": 1}}
		},
		"not for self contact": func(m, a dict) { m["contacts"] = []any{dict{"self": dict{"elements": "all"}, "wear": 1e-12}} },
		"goes with conductance": func(m, a dict) {
			m["contacts"] = []any{dict{"slave": dict{"boundary": dict{"x": 0}}, "master": dict{"boundary": dict{"x": 1}}, "gapConductivity": 1, "search": 2}}
		},
	} {
		data, _ := json.Marshal(base(change))
		if _, err := ParseJSON(data); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("want %q, got %v", want, err)
		}
	}
	data, _ := json.Marshal(base(func(m, a dict) { m["properties"] = []any{dict{"elements": "all", "material": "m", "plasticity": true}} }))
	m, err := ParseJSON(data)
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(t.Context(), m, Options{}, map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	fields, _ := json.Marshal(x.Results)
	for _, f := range []string{"Temperature", "Von_Mises", "Plastic_Strain"} {
		if !strings.Contains(string(fields), f) {
			t.Errorf("the viewer has no %s", f)
		}
	}
}
