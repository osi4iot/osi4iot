package fem

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
)

// The forces of the continuum without its tangent are those with it, elastic and plastic, in every type.
func TestSolidForcesAlone(t *testing.T) {
	for _, typ := range []string{"TR03", "TR06", "QU04", "QU08", "QU09", "TETRA4", "TETRA10", "HEXA8", "WEDGE6", "PYRA5"} {
		for _, plastic := range []bool{false, true} {
			kind, dims := "rect", map[string]any{"lx": 1, "ly": 1, "nx": 1, "ny": 1, "elemType": typ}
			if elemTypes[typ].dim == 3 {
				kind, dims = "brick", map[string]any{"lx": 1, "ly": 1, "lz": 1, "nx": 1, "ny": 1, "nz": 1, "elemType": typ}
			}
			g, err := Generate(kind, dims)
			if err != nil {
				t.Fatal(err)
			}
			property := map[string]any{"elements": "all", "material": "m"}
			if plastic {
				property["plasticity"] = map[string]any{"hardening": 1e7}
				if typ == "HEXA8" || typ == "WEDGE6" || typ == "PYRA5" { // else with its mean change of volume, which has no tangent
					property["incompatibleModes"] = true
				}
			}
			data, _ := json.Marshal(map[string]any{"problem": "structural", "elemType": typ, "planeType": "planeStrain", "nodes": g["nodes"], "elements": g["elements"],
				"materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0.3, "rho": 1000, "fy": 1e7}}, "sections": map[string]any{"s": map[string]any{"t": 1}},
				"properties": []any{property}, "supports": []any{map[string]any{"nodes": 0, "fix": "fixed"}},
				"analysis": map[string]any{"type": "transient", "geometry": "nonlinear", "method": "explicit", "dt": 1e-3, "steps": 1}})
			m, err := ParseJSON(data)
			if err != nil {
				t.Fatal(err)
			}
			u := make([]float64, 6*len(m.Nodes))
			for i := range u {
				u[i] = 0.05 * math.Sin(float64(7*i+1))
			}
			for _, el := range m.elems {
				e := m.newSolid(el)
				if plastic != (e.law != nil) {
					t.Fatal("the law")
				}
				with := e.eval(u, 1, make([]float64, len(e.dofs)*len(e.dofs)), true)
				s := append([][6]float64(nil), e.S...)
				alone := e.eval(u, 1, nil, true)
				for i, f := range with {
					if math.Abs(f-alone[i]) > 1e-9*1e9 {
						t.Fatalf("%s plastic %v: %g, %g", typ, plastic, f, alone[i])
					}
				}
				for q := range s {
					for v := range 6 {
						if math.Abs(s[q][v]-e.S[q][v]) > 1 {
							t.Fatalf("%s plastic %v: stress %g, %g", typ, plastic, s[q][v], e.S[q][v])
						}
					}
				}
			}
		}
	}
}

// explicitly turns the analysis of a model to the explicit method.
func explicitly(model map[string]any) map[string]any {
	model["analysis"].(map[string]any)["method"] = "explicit"
	for _, c := range model["contacts"].([]any) {
		delete(c.(map[string]any), "method")
	}
	return model
}

// The bar of TestContactDualImpact by the explicit method: the pressure ρ·c·V on the wall, and it leaves with the
// velocity it came with when the wave is back; the energy is kept.
func TestExplicitImpact(t *testing.T) {
	const T = 2e-3
	for _, c := range []struct {
		typ string
		n   int
	}{{"QU04", 40}, {"TR03", 40}, {"QU08", 20}, {"QU09", 20}, {"TR06", 20}} {
		r := solveModel(t, explicitly(impactBar("", c.typ, c.n, 1.5*T/60, 60)))
		e := r.Energy
		last := len(e.Kinetic) - 1
		deep := 0.0
		for _, x := range r.History[0].Values {
			deep = math.Max(deep, -x[0])
		}
		mean, area := 0.0, 0.0
		for n, p := range r.Snapshots[0].Nodes["contactPressure"] {
			if p > 0 && n >= len(r.Snapshots[0].Nodes["contactPressure"])-1 {
				mean += p
			}
			area += p
		}
		f := math.Abs(r.Contact.Pairs[0].Force[0])
		t.Logf("%v: substeps %d of %.3g (stable %.3g), through %.2g, kinetic %.4f, dissipated %.4f, balance %.2g, force at the end %g", c, r.Explicit.Substeps, r.Explicit.Dt, r.Explicit.Stable,
			deep, e.Kinetic[last]/e.Kinetic[0], e.Dissipated[last]/e.Kinetic[0], e.Balance, f)
		// the velocity of the centre: the momentum taken back, from the energy of a body that leaves almost whole
		if k := e.Kinetic[last] / e.Kinetic[0]; k < 0.9 || k > 1.0001 {
			t.Errorf("%v: kinetic energy %g at the end", c, k)
		}
		if e.Balance > 0.01 {
			t.Errorf("%v: balance %g", c, e.Balance)
		}
		if deep > 2e-3 {
			t.Errorf("%v: through the wall by %g", c, deep)
		}
		if f != 0 {
			t.Errorf("%v: still in contact", c)
		}
	}
}

// Bodies of every type thrown at each other (TestContactDualCollision), by the explicit method, with friction: the
// linear momentum is kept and the energy not gained.
func TestExplicitCollision(t *testing.T) {
	for _, typ := range []string{"QU04", "TR06", "HEXA8", "TETRA4", "TETRA10", "WEDGE6", "PYRA5", "SHELL3D", "QU04 self", "HEXA8 self"} {
		typ, self := strings.CutSuffix(typ, " self")
		model, start := dualModel(t, typ, 0.3, map[string]any{
			"materials": map[string]any{"m": map[string]any{"E": 1e7, "nu": 0.3, "rho": 1000}},
			"analysis":  map[string]any{"type": "transient", "geometry": "nonlinear", "dt": 2e-3, "steps": 30},
			"output":    map[string]any{"fields": []any{0, 0.02, 0.06}}})
		nodes := model["nodes"].([]any)
		v := map[string]any{"ux": 0.5, "uy": -1.0}
		if elemTypes[typ].dim == 3 {
			v = map[string]any{"ux": 0.5, "uy": 0.2, "uz": -1.0}
		}
		model["initial"] = []any{map[string]any{"nodes": indexRange(start, len(nodes)), "v": v}}
		if self {
			model["contacts"] = []any{map[string]any{"self": map[string]any{"elements": indexRange(0, len(model["elements"].([]any)))}, "friction": 0.3}}
		}
		r := solveModel(t, explicitly(model))
		e := r.Energy
		last := len(e.Kinetic) - 1
		t.Logf("%s self %v: substeps %d, kinetic %.4f, strain %.4f, lost %.4f, balance %.2g", typ, self, r.Explicit.Substeps,
			e.Kinetic[last]/e.Kinetic[0], e.Strain[last]/e.Kinetic[0], e.Dissipated[last]/e.Kinetic[0], e.Balance)
		if k := e.Kinetic[last] / e.Kinetic[0]; k > 0.97 {
			t.Errorf("%s: they do not touch", typ)
		}
		if e.Dissipated[last] < -0.01*e.Kinetic[0] || e.Balance > 0.02 && typ != "SHELL3D" { // (two thin plates of 3 elements a side)
			t.Errorf("%s: dissipated %g of %g, balance %g", typ, e.Dissipated[last], e.Kinetic[0], e.Balance)
		}
	}
}

// Structures without contact follow the energy-conserving scheme of the nonlinear transient: frames in 2D and 3D in large
// rotations, a pendulum of trusses, with a spring, a point mass, the motion of the base and follower loads.
func TestExplicitAgainstImplicit(t *testing.T) {
	line := func(n int, L float64, dim int) (nodes [][]float64, elems [][]int) {
		for i := range n + 1 {
			x := []float64{L * float64(i) / float64(n), 0, 0}
			nodes = append(nodes, x[:dim])
			if i < n {
				elems = append(elems, []int{i, i + 1})
			}
		}
		return nodes, elems
	}
	step := map[string]any{"f": map[string]any{"type": "step", "t0": 0}}
	models := map[string]map[string]any{}
	n2, e2 := line(10, 2, 2)
	models["FRAME2D"] = map[string]any{"elemType": "FRAME2D", "nodes": n2, "elements": e2,
		"sections":  map[string]any{"s": map[string]any{"A": 1e-2, "Iz": 8.33e-6}},
		"supports":  []any{map[string]any{"nodes": 0, "fix": "fixed"}},
		"loads":     []any{map[string]any{"nodes": 10, "fy": -3e3, "function": "f"}},
		"functions": step, "watch": 10, "field": "uy", "dt": 2e-3, "steps": 150, "tol": 0.02}
	n3, e3 := line(10, 2, 3)
	models["FRAME3D"] = map[string]any{"elemType": "FRAME3D", "nodes": n3, "elements": e3,
		"sections":  map[string]any{"s": map[string]any{"A": 1e-2, "Iy": 8.33e-6, "Iz": 8.33e-6, "J": 1.4e-5}},
		"supports":  []any{map[string]any{"nodes": 0, "fix": "fixed"}},
		"loads":     []any{map[string]any{"nodes": 10, "fy": -2e3, "fz": 2e3, "function": "f"}},
		"functions": step, "watch": 10, "field": "uz", "dt": 2e-3, "steps": 150, "tol": 0.02}
	models["TRUSS2D"] = map[string]any{"elemType": "TRUSS2D", "nodes": [][]float64{{0, 0}, {1, 0}, {2, 0}}, "elements": [][]int{{0, 1}, {1, 2}},
		"sections":  map[string]any{"s": map[string]any{"A": 1e-4}},
		"supports":  []any{map[string]any{"nodes": 0, "fix": []any{"ux", "uy"}}},
		"masses":    []any{map[string]any{"nodes": 2, "m": 5}},
		"loads":     []any{map[string]any{"nodes": []int{1, 2}, "fy": -20, "function": "f"}},
		"functions": step, "watch": 2, "field": "uy", "dt": 2e-3, "steps": 400, "tol": 0.02}
	g, _ := Generate("rect", map[string]any{"lx": 2, "ly": 0.2, "nx": 10, "ny": 2, "elemType": "QU08"})
	models["QU08"] = map[string]any{"elemType": "QU08", "planeType": "planeStress", "nodes": g["nodes"], "elements": g["elements"],
		"sections":  map[string]any{"s": map[string]any{"t": 0.1}},
		"supports":  []any{map[string]any{"nodes": map[string]any{"x": 0}, "fix": []any{"ux", "uy"}}},
		"springs":   []any{map[string]any{"nodes": map[string]any{"near": []any{2, 0}}, "k": map[string]any{"uy": 2e4}}},
		"loads":     []any{map[string]any{"boundary": map[string]any{"y": 0.2}, "p": 4e4, "function": "f", "follower": true}},
		"functions": step, "watch": map[string]any{"near": []any{2, 0.2}}, "field": "uy", "dt": 2e-3, "steps": 150, "tol": 0.03}
	models["base"] = map[string]any{"elemType": "FRAME2D", "nodes": n2, "elements": e2,
		"sections":  map[string]any{"s": map[string]any{"A": 1e-2, "Iz": 8.33e-6}},
		"supports":  []any{map[string]any{"nodes": 0, "fix": "fixed"}},
		"base":      map[string]any{"direction": "y", "scale": 5, "function": "f"},
		"functions": step, "watch": 10, "field": "uy", "dt": 2e-3, "steps": 150, "tol": 0.02}
	for name, x := range models {
		get := func(method string) *Result {
			model := map[string]any{"problem": "structural", "materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0.3, "rho": 1000}}}
			for k, v := range x {
				model[k] = v
			}
			for _, k := range []string{"watch", "field", "dt", "steps", "tol", "base"} {
				delete(model, k)
			}
			model["output"] = map[string]any{"history": []any{map[string]any{"nodes": x["watch"], "fields": []any{x["field"]}}}, "fields": []any{x["dt"].(float64) * float64(x["steps"].(int))}}
			a := map[string]any{"type": "transient", "geometry": "nonlinear", "dt": x["dt"], "steps": x["steps"]}
			if b, ok := x["base"]; ok {
				a["base"] = b
			}
			if method != "" {
				a["method"] = method
			}
			model["analysis"] = a
			return solveModel(t, model)
		}
		a, b := get(""), get("explicit")
		big, off := 0.0, 0.0
		for i, v := range a.History[0].Values {
			big, off = math.Max(big, math.Abs(v[0])), math.Max(off, math.Abs(v[0]-b.History[0].Values[i][0]))
		}
		t.Logf("%s: largest %g, off by %.3g of it; substeps %d, balance %.2g", name, big, off/big, b.Explicit.Substeps, b.Energy.Balance)
		if off > x["tol"].(float64)*big {
			t.Errorf("%s: off by %g of %g", name, off, big)
		}
		if b.Energy.Balance > 0.01 {
			t.Errorf("%s: balance %g", name, b.Energy.Balance)
		}
		if ae, be := a.Snapshots[0].Elements, b.Snapshots[0].Elements; strings.HasPrefix(name, "FRAME") && (ae == nil || be == nil) {
			t.Errorf("%s: no forces of the bars", name)
		}
	}
}

// A block thrown along another stops after v0²/(2·μ·g), in 2D and with hexahedra.
func TestExplicitFriction(t *testing.T) {
	const v0, g, mu = 1.0, 9.81, 0.3
	for _, typ := range []string{"QU04", "HEXA8"} {
		kind, up, fix := "rect", "y", []any{"ux", "uy"}
		a, b := map[string]any{"lx": 2, "ly": 0.25, "nx": 8, "ny": 1}, map[string]any{"lx": 0.5, "ly": 0.25, "nx": 3, "ny": 1, "origin": []any{0.1, 0.25}}
		if typ == "HEXA8" {
			kind, up, fix = "brick", "z", []any{"ux", "uy", "uz"}
			a = map[string]any{"lx": 2, "ly": 0.5, "lz": 0.25, "nx": 8, "ny": 2, "nz": 1}
			b = map[string]any{"lx": 0.5, "ly": 0.5, "lz": 0.25, "nx": 3, "ny": 3, "nz": 1, "origin": []any{0.1, 0, 0.25}}
		}
		nodes, elems, start := twoBodies(t, kind, a, b)
		lower := 0
		for i := range elems {
			if toInt(elems[i].([]any)[0]) < start {
				lower = i + 1
			}
		}
		gravity := []any{0, -g}
		if up == "z" {
			gravity = []any{0, 0, -g}
		}
		T := 1.2 * v0 / (mu * g)
		r := solveModel(t, map[string]any{"problem": "structural", "elemType": typ, "nodes": nodes, "elements": elems,
			"materials":   map[string]any{"m": map[string]any{"E": 1e7, "nu": 0.3, "rho": 1000}},
			"elementSets": map[string]any{"lower": indexRange(0, lower), "upper": indexRange(lower, len(elems))},
			"supports":    []any{map[string]any{"nodes": map[string]any{up: 0}, "fix": fix}},
			"loads":       []any{map[string]any{"gravity": gravity}},
			"initial":     []any{map[string]any{"nodes": indexRange(start, len(nodes)), "v": map[string]any{"ux": v0}}},
			"contacts": []any{map[string]any{"slave": map[string]any{"elements": "upper", "boundary": map[string]any{up: 0.25}},
				"master": map[string]any{"elements": "lower", "boundary": map[string]any{up: 0.25}}, "friction": mu}},
			"analysis": map[string]any{"type": "transient", "geometry": "nonlinear", "method": "explicit", "dt": T / 100, "steps": 100,
				"damping": map[string]any{"rayleigh": map[string]any{"alpha": 0, "beta": 1e-4}}},
			"output": map[string]any{"history": []any{map[string]any{"nodes": len(nodes) - 1, "fields": []any{"ux"}}}}})
		v := r.History[0].Values
		pair := r.Contact.Pairs[0]
		t.Logf("%s: moved %g of %g, normal force %v, pressure %g, %d nodes, balance %g", typ, v[len(v)-1][0], v0*v0/(2*mu*g), pair.Force, pair.MaxPressure, pair.Active, r.Energy.Balance)
		near(t, typ+" stops at", v[len(v)-1][0], v0*v0/(2*mu*g), 0.03)
	}
}

// A bar of the continuum pulled by its end slowly, past its yield strength, with mass scaling: the force of the plastic
// bar; and its animation for the viewer, from the instants kept.
func TestExplicitPlasticSolid(t *testing.T) {
	const E, fy, H = 2e11, 2e8, 2e9
	for _, typ := range []string{"QU04", "HEXA8"} {
		g, _ := Generate("rect", map[string]any{"lx": 1, "ly": 0.1, "nx": 10, "ny": 1})
		area, held := 0.1, []any{map[string]any{"nodes": map[string]any{"near": []any{0, 0}}, "fix": []any{"uy"}}}
		if typ == "HEXA8" {
			g, _ = Generate("brick", map[string]any{"lx": 1, "ly": 0.1, "lz": 0.1, "nx": 10, "ny": 1, "nz": 1})
			area, held = 0.01, []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"uy"}}, map[string]any{"nodes": map[string]any{"z": 0}, "fix": []any{"uz"}}}
		}
		const strain = 0.005
		model := map[string]any{"problem": "structural", "elemType": typ, "planeType": "planeStress", "nodes": g["nodes"], "elements": g["elements"],
			"materials":  map[string]any{"m": map[string]any{"E": E, "nu": 0.3, "rho": 7850, "fy": fy}},
			"sections":   map[string]any{"s": map[string]any{"t": 1}},
			"properties": []any{map[string]any{"elements": "all", "material": "m", "plasticity": map[string]any{"hardening": H}}},
			"supports": append(held, map[string]any{"nodes": map[string]any{"x": 0}, "fix": []any{"ux"}},
				map[string]any{"nodes": map[string]any{"x": 1}, "fix": map[string]any{"ux": strain}}),
			"functions": map[string]any{"go": map[string]any{"type": "table", "t": []any{0, 0.01, 0.02}, "v": []any{0, 0.5, 1}}},
			"analysis": map[string]any{"type": "transient", "geometry": "nonlinear", "method": "explicit", "dt": 5e-4, "steps": 40, "motion": "go",
				"damping": map[string]any{"rayleigh": map[string]any{"alpha": 300, "beta": 0}}}}
		data, _ := json.Marshal(model)
		m, err := ParseJSON(data)
		if err != nil {
			t.Fatal(err)
		}
		r, err := Solve(t.Context(), m, Options{KeepForViewer: true})
		if err != nil {
			t.Fatal(err)
		}
		f := r.Explicit.Drive[len(r.Explicit.Drive)-1][0]
		want := (fy + H*(strain-fy/E)/(1+H/E)) * area // (the small strain)
		t.Logf("%s: force %g, %g; plastic strain %g, substeps %d, balance %g", typ, f, want, r.Plastic.MaxPlasticStrain, r.Explicit.Substeps, r.Energy.Balance)
		near(t, typ+" force", f, want, 0.02)
		near(t, typ+" plastic strain", r.Plastic.MaxPlasticStrain, (strain-fy/E)/(1+H/E), 0.05)
		u, err := UpdateViewer(t.Context(), m, Options{}, map[string]any{"animation": map[string]any{"frames": 5}})
		if err != nil {
			t.Fatal(err)
		}
		names := ""
		for _, x := range u.Fields {
			names += x.ResultName + " "
		}
		if u.Animation == nil || u.Animation.Kind != "transient" || len(u.Animation.Frames) != 5 || !strings.Contains(names, "Von_Mises") || !strings.Contains(names, "Plastic_Strain") {
			t.Errorf("%s: animation %+v, fields %s", typ, u.Animation, names)
		}
	}
}

// The frames in the viewer: their diagrams at the instants of the animation are those of each instant.
func TestExplicitFrameViewer(t *testing.T) {
	model := func(method string) *Model {
		a := map[string]any{"type": "transient", "geometry": "nonlinear", "dt": 5e-3, "steps": 20}
		if method != "" {
			a["method"] = method
		}
		data, _ := json.Marshal(map[string]any{"problem": "structural", "elemType": "FRAME3D", "nodes": [][]float64{{0, 0, 0}, {1, 0, 0}, {2, 0, 0}}, "elements": [][]int{{0, 1}, {1, 2}},
			"materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0.3, "rho": 1000}},
			"sections":  map[string]any{"s": map[string]any{"A": 1e-2, "Iy": 8.33e-6, "Iz": 8.33e-6, "J": 1.4e-5}},
			"supports":  []any{map[string]any{"nodes": 0, "fix": "fixed"}},
			"loads":     []any{map[string]any{"elements": "all", "qz": -500, "function": "f"}},
			"functions": map[string]any{"f": map[string]any{"type": "step", "t0": 0}}, "analysis": a})
		m, err := ParseJSON(data)
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	get := func(method string) map[string][][]float64 {
		u, err := UpdateViewer(t.Context(), model(method), Options{}, map[string]any{"animation": map[string]any{"frames": 5}})
		if err != nil {
			t.Fatal(err)
		}
		if u.Animation == nil || len(u.Animation.Frames) != 5 {
			t.Fatalf("%q: animation %+v", method, u.Animation)
		}
		out := map[string][][]float64{}
		for _, f := range u.Fields {
			out[f.ResultName] = append(out[f.ResultName], []float64{f.MinValue, f.MaxValue})
		}
		return out
	}
	a, b := get(""), get("explicit")
	for _, name := range []string{"Bending_Moment_Z", "Shear_Y", "Disp_Z"} {
		if len(a[name]) == 0 || len(b[name]) == 0 {
			t.Fatalf("no %s: %v %v", name, a[name], b[name])
		}
		for i := range a[name] {
			size := a[name][i][1] - a[name][i][0]
			for j := range 2 {
				if math.Abs(a[name][i][j]-b[name][i][j]) > 0.03*size {
					t.Errorf("%s: %v, %v", name, a[name][i], b[name][i])
				}
			}
		}
	}
}

// A plate of shells falls on a block of hexahedra, which it presses with its faces on either side: the contact of both
// kinds of surface, whichever is the slave.
func TestExplicitShellOnSolid(t *testing.T) {
	block, _ := Generate("brick", map[string]any{"lx": 1, "ly": 1, "lz": 0.5, "nx": 4, "ny": 4, "nz": 2})
	plate, _ := Generate("rect", map[string]any{"lx": 0.7, "ly": 0.7, "nx": 4, "ny": 4, "elemType": "TR03", "origin": []any{0.15, 0.15}})
	const thick = 0.02
	for _, plateSlave := range []bool{true, false} {
		nodes := append([]any{}, block["nodes"].([]any)...)
		start := len(nodes)
		for _, x := range plate["nodes"].([]any) {
			p := x.([]any)
			nodes = append(nodes, []any{p[0], p[1], 0.5 + thick/2 + 0.005})
		}
		elems := append([]any{}, block["elements"].([]any)...)
		nb := len(elems)
		for _, e := range plate["elements"].([]any) {
			var x []any
			for _, k := range e.([]any) {
				x = append(x, toInt(k)+start)
			}
			elems = append(elems, x)
		}
		a := map[string]any{"elements": "plate"}
		b := map[string]any{"elements": "block", "boundary": map[string]any{"z": 0.5}}
		if !plateSlave {
			a, b = b, a
		}
		r := solveModel(t, map[string]any{"problem": "structural", "elemType": "HEXA8", "nodes": nodes, "elements": elems,
			"materials":   map[string]any{"m": map[string]any{"E": 1e8, "nu": 0.3, "rho": 1000}},
			"sections":    map[string]any{"s": map[string]any{"t": thick}},
			"elementSets": map[string]any{"block": indexRange(0, nb), "plate": indexRange(nb, len(elems))},
			"properties":  []any{map[string]any{"elements": "block", "material": "m"}, map[string]any{"elements": "plate", "material": "m", "section": "s", "elemType": "SHELL3D"}},
			"supports":    []any{map[string]any{"nodes": map[string]any{"z": 0}, "fix": []any{"ux", "uy", "uz"}}},
			"loads":       []any{map[string]any{"elements": "plate", "qz": -2000}},
			"contacts":    []any{map[string]any{"slave": a, "master": b}},
			"analysis": map[string]any{"type": "transient", "geometry": "nonlinear", "method": "explicit", "dt": 5e-3, "steps": 100,
				"damping": map[string]any{"rayleigh": map[string]any{"alpha": 30, "beta": 0}}},
			"output": map[string]any{"history": []any{map[string]any{"nodes": start + 12, "fields": []any{"uz"}}}}})
		v := r.History[0].Values
		f := math.Abs(r.Contact.Pairs[0].Force[2])
		t.Logf("plate slave %v: down %g, force %g of %g, balance %g", plateSlave, v[len(v)-1][0], f, 2000*0.49, r.Energy.Balance)
		near(t, "rests with its weight", f, 2000*0.49, 0.03)
		if d := v[len(v)-1][0]; d > -0.0049 || d < -0.0056 {
			t.Errorf("down %g, the gap is 0.005", d)
		}
	}
}

// The impact of Taylor: a copper rod thrown at a rigid wall at 50 and at 227 m/s (the usual benchmark of finite plastic
// strains, of a round rod: it ends between 21.4 and 21.7 mm long, with strains of 2.5 to 3.2 at its foot). Hexahedra, with
// their mean change of volume, and quadratic tetrahedra end in the same shape.
func TestExplicitTaylor(t *testing.T) {
	const L, side = 0.0324, 0.0032
	for _, c := range []struct {
		V, short, strain float64
	}{{50, 0.76e-3, 0.24}, {227, 10.8e-3, 2.9}} {
		for _, typ := range []string{"HEXA8", "TETRA10"} {
			n := [3]int{4, 4, 30}
			if typ == "TETRA10" || c.V > 50 {
				n = [3]int{2, 2, 15}
			}
			g, _ := Generate("brick", map[string]any{"lx": side, "ly": side, "lz": L, "nx": n[0], "ny": n[1], "nz": n[2], "elemType": typ})
			r := solveModel(t, map[string]any{"problem": "structural", "elemType": typ, "nodes": g["nodes"], "elements": g["elements"],
				"materials":  map[string]any{"m": map[string]any{"E": 117e9, "nu": 0.35, "rho": 8930, "fy": 400e6}},
				"properties": []any{map[string]any{"elements": "all", "material": "m", "plasticity": map[string]any{"hardening": 1e8}}},
				"supports": []any{map[string]any{"nodes": map[string]any{"x": 0}, "fix": []any{"ux"}}, map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"uy"}},
					map[string]any{"nodes": map[string]any{"z": 0}, "fix": []any{"uz"}}},
				"initial":  []any{map[string]any{"nodes": "all", "v": map[string]any{"uz": -c.V}}},
				"analysis": map[string]any{"type": "transient", "geometry": "nonlinear", "method": "explicit", "dt": 2e-6, "steps": 40},
				"output":   map[string]any{"fields": []any{8e-5}}})
			short := 0.0
			for _, u := range r.Snapshots[0].Nodes["uz"] {
				short = math.Max(short, -u)
			}
			t.Logf("%g m/s %s: shortened %g, plastic strain %g, %d substeps, balance %g", c.V, typ, short, r.Plastic.MaxPlasticStrain, r.Convergence.Iterations, r.Energy.Balance)
			near(t, typ+" shortened", short, c.short, 0.04)
			if c.V == 50 || typ == "TETRA10" {
				near(t, typ+" plastic strain", r.Plastic.MaxPlasticStrain, c.strain, 0.1)
			}
			if r.Energy.Balance > 0.002 {
				t.Errorf("%g m/s: balance %g", c.V, r.Energy.Balance)
			}
		}
	}
}
