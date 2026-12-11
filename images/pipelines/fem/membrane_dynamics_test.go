package fem

import (
	"context"
	"math"
	"testing"
)

// A stiff cable with a mass at its end, released from the horizontal, swings to the other side in 2·√(L/g)·K(sin 45°),
// and keeps its energy.
func TestMembraneDynamicsCablePendulum(t *testing.T) {
	const g, kk = 9.81, 1.8540746773013719
	r := solveMap(t, map[string]any{
		"problem": "structural", "elemType": "CABLE3D",
		"nodes": [][]float64{{0, 0, 0}, {1, 0, 0}}, "elements": [][]int{{0, 1}},
		// ρ·A·L/2 = 1 at the free end
		"materials": map[string]any{"m": map[string]any{"E": 1e10, "rho": 200}},
		"sections":  map[string]any{"s": map[string]any{"A": 1e-2}},
		"supports":  []any{map[string]any{"nodes": 0, "fix": "pinned"}, map[string]any{"nodes": 1, "fix": "uy"}},
		"loads":     []any{map[string]any{"gravity": []float64{0, 0, -g}}},
		"analysis":  map[string]any{"type": "membrane", "dt": 0.002, "steps": 700},
		"output":    map[string]any{"history": []any{map[string]any{"nodes": 1, "fields": []string{"ux"}}}},
	})
	near(t, "cable", halfPeriod(t, r, 0), 2*math.Sqrt(1/g)*kk, 1e-3)
	if b := r.Energy.Balance; b > 1e-6 {
		t.Fatalf("balance %g", b)
	}
	if r.Solver != "energy-conserving" || !r.Convergence.Converged {
		t.Fatalf("%s %+v", r.Solver, r.Convergence)
	}
}

// A cable net that falls slack and is caught by its tension, a flag of fabric that wrinkles as it falls, and an
// inflated sphere of closed air struck by a pulse of pressure: without damping the energy is kept, slack, wrinkles and
// air included.
func TestMembraneDynamicsEnergy(t *testing.T) {
	check := func(name string, r *Result, moved float64) {
		t.Helper()
		e := r.Energy
		if e.Balance > 1e-6 || !r.Convergence.Converged {
			t.Fatalf("%s: balance %g, %+v", name, e.Balance, r.Convergence)
		}
		big := 0.0
		for _, v := range r.History[0].Values {
			big = math.Max(big, math.Abs(v[0]))
		}
		if big < moved {
			t.Fatalf("%s: moved %g only", name, big)
		}
		t.Logf("%s: balance %.2g, %d iterations, %.0f ms", name, e.Balance, r.Convergence.Iterations, r.TimeMs)
	}
	// a net of 4 × 4 cells, 10 % longer than the span: it hangs slack and swings
	var nodes [][]float64
	var els [][]int
	var edge []int
	for i := 0; i <= 4; i++ {
		for j := 0; j <= 4; j++ {
			nodes = append(nodes, []float64{0.275 * float64(i), 0.275 * float64(j), 0})
			if i == 0 || i == 4 || j == 0 || j == 4 {
				edge = append(edge, len(nodes)-1)
			}
			if i < 4 {
				els = append(els, []int{5*i + j, 5*(i+1) + j})
			}
			if j < 4 {
				els = append(els, []int{5*i + j, 5*i + j + 1})
			}
		}
	}
	for _, n := range edge {
		nodes[n][0], nodes[n][1] = nodes[n][0]/1.1, nodes[n][1]/1.1
	}
	net := solveMap(t, map[string]any{
		"problem": "structural", "elemType": "CABLE3D", "nodes": nodes, "elements": els,
		"materials": map[string]any{"m": map[string]any{"E": 1e5, "rho": 1}},
		"sections":  map[string]any{"s": map[string]any{"A": 1}},
		"supports":  []any{map[string]any{"nodes": edge, "fix": "pinned"}},
		"loads":     []any{map[string]any{"gravity": []float64{0, 0, -9.81}}},
		"analysis":  map[string]any{"type": "membrane", "dt": 0.005, "steps": 300},
		"output":    map[string]any{"every": 5, "history": []any{map[string]any{"nodes": 12, "fields": []string{"uz"}}}},
	})
	check("net", net, 0.02)
	// a flag of 1 × 1 m pinned at two corners, falling and wrinkling
	nodes, els = nil, nil
	const nf = 6
	for i := 0; i <= nf; i++ {
		for j := 0; j <= nf; j++ {
			nodes = append(nodes, []float64{float64(i) / nf, float64(j) / nf, 0})
			if i < nf && j < nf {
				a := (nf+1)*i + j
				els = append(els, []int{a, a + nf + 1, a + nf + 2}, []int{a, a + nf + 2, a + 1})
			}
		}
	}
	flag := solveMap(t, map[string]any{
		"problem": "structural", "elemType": "MEMBRANE3", "nodes": nodes, "elements": els,
		"materials": map[string]any{"f": map[string]any{"E": 1e4, "nu": 0.3, "rho": 0.5}},
		"sections":  map[string]any{"s": map[string]any{"t": 1}},
		"supports":  []any{map[string]any{"nodes": []int{0, nf * (nf + 1)}, "fix": "pinned"}},
		"loads":     []any{map[string]any{"gravity": []float64{0, 0, -9.81}}},
		"analysis":  map[string]any{"type": "membrane", "dt": 0.005, "steps": 120},
		"output":    map[string]any{"history": []any{map[string]any{"nodes": nf, "fields": []string{"uz"}}, map[string]any{"elements": "all", "fields": []string{"state"}}}},
	})
	check("flag", flag, 0.2)
	wrinkled := false
	for _, x := range flag.History[1].Max {
		wrinkled = wrinkled || x > 0
	}
	if !wrinkled {
		t.Fatal("the flag never wrinkled")
	}
	// the sphere, struck on its upper half
	R := 1.0
	sph := sphereModel(R, 2e5, 0.3, 2000, true, 0)
	sph["materials"] = map[string]any{"fabric": map[string]any{"E": 2e5, "nu": 0.3, "rho": 1}}
	sn, se := icosphere(R, 2)
	sph["nodes"], sph["elements"] = sn, se
	sph["supports"] = []any{map[string]any{"nodes": []int{nearest(sn, []float64{0, 0, R}), nearest(sn, []float64{0, 0, -R})}, "fix": []string{"ux", "uy"}},
		map[string]any{"nodes": nearest(sn, []float64{R, 0, 0}), "fix": []string{"uy", "uz"}}}
	var upper []int
	for k, e := range sph["elements"].([][]int) {
		if sn[e[0]][2]+sn[e[1]][2]+sn[e[2]][2] > 1.5*R {
			upper = append(upper, k)
		}
	}
	sph["functions"] = map[string]any{"pulse": map[string]any{"type": "table", "t": []float64{0, 0.01, 0.02}, "v": []float64{0, 1, 0}}}
	sph["loads"] = []any{map[string]any{"elements": upper, "p": -3000, "function": "pulse"}}
	top := nearest(sn, []float64{0, 0, R})
	sph["analysis"] = map[string]any{"type": "membrane", "dt": 0.002, "steps": 100}
	sph["output"] = map[string]any{"history": []any{map[string]any{"nodes": top, "fields": []string{"uz"}}}}
	s := solveMap(t, sph)
	check("sphere", s, 1e-3)
	c := s.Chambers[0]
	if e := math.Abs((c.P+101325)*c.V/((c.P0+101325)*c.V0) - 1); e > 1e-9 {
		t.Fatalf("(p + patm)·V changed by %g", e)
	}
}

// Damping takes energy: what it takes is counted, and the motion dies.
func TestMembraneDynamicsDamping(t *testing.T) {
	r := solveMap(t, map[string]any{
		"problem": "structural", "elemType": "CABLE3D",
		"nodes": [][]float64{{0, 0, 0}, {1, 0, 0}, {2, 0, 0}}, "elements": [][]int{{0, 1}, {1, 2}},
		"materials": map[string]any{"m": map[string]any{"E": 1e5, "rho": 10}},
		"sections":  map[string]any{"s": map[string]any{"A": 1}},
		"supports":  []any{map[string]any{"nodes": []int{0, 2}, "fix": "pinned"}, map[string]any{"nodes": 1, "fix": "uy"}},
		"loads":     []any{map[string]any{"nodes": 1, "fz": -1000}},
		"analysis": map[string]any{"type": "membrane", "dt": 0.005, "steps": 400,
			"damping": map[string]any{"rayleigh": map[string]any{"alpha": 5, "beta": 1e-3}}},
		"output": map[string]any{"history": []any{map[string]any{"nodes": 1, "fields": []string{"uz", "vz"}}}},
	})
	e := r.Energy
	last := len(e.Dissipated) - 1
	if e.Dissipated[last] <= 0 || e.Balance > 1e-6 {
		t.Fatalf("dissipated %g, balance %g", e.Dissipated[last], e.Balance)
	}
	v := r.History[1].Values
	if peak := math.Max(r.History[1].Max[0], -r.History[1].Min[0]); math.Abs(v[len(v)-1][0]) > 0.02*peak {
		t.Fatalf("still moving: %g of %g", v[len(v)-1][0], peak)
	}
	// it settles where the static analysis puts it
	st := solveMap(t, map[string]any{
		"problem": "structural", "elemType": "CABLE3D",
		"nodes": [][]float64{{0, 0, 0}, {1, 0, 0}, {2, 0, 0}}, "elements": [][]int{{0, 1}, {1, 2}},
		"materials": map[string]any{"m": map[string]any{"E": 1e5}},
		"sections":  map[string]any{"s": map[string]any{"A": 1}},
		"supports":  []any{map[string]any{"nodes": []int{0, 2}, "fix": "pinned"}, map[string]any{"nodes": 1, "fix": "uy"}},
		"loads":     []any{map[string]any{"nodes": 1, "fz": -1000}},
		"analysis":  map[string]any{"type": "membrane", "tolerance": 1e-8},
	})
	near(t, "settled", r.Nodes["uz"][1], st.Nodes["uz"][1], 3e-3)
}

// initial: static starts at rest in equilibrium; the viewer animates the frames at their times.
func TestMembraneDynamicsOutputs(t *testing.T) {
	model := map[string]any{
		"problem": "structural", "elemType": "CABLE3D",
		"nodes": [][]float64{{0, 0, 0}, {1, 0, 0}, {2, 0, 0}}, "elements": [][]int{{0, 1}, {1, 2}},
		"materials": map[string]any{"m": map[string]any{"E": 1e5, "rho": 10}},
		"sections":  map[string]any{"s": map[string]any{"A": 1}},
		"supports":  []any{map[string]any{"nodes": []int{0, 2}, "fix": "pinned"}, map[string]any{"nodes": 1, "fix": "uy"}},
		"loads":     []any{map[string]any{"nodes": 1, "fz": -1000}},
		"analysis":  map[string]any{"type": "membrane", "dt": 0.01, "steps": 50, "initial": "static"},
		"output":    map[string]any{"every": 10, "history": []any{map[string]any{"nodes": 1, "fields": []string{"vz"}}, map[string]any{"elements": 0, "fields": []string{"N"}}}},
	}
	r := solveMap(t, model)
	if len(r.Time) != 6 {
		t.Fatalf("%d times kept", len(r.Time))
	}
	if v := math.Max(r.History[0].Max[0], -r.History[0].Min[0]); v > 1e-6 {
		t.Fatalf("it moves from the static equilibrium: %g", v)
	}
	if n := r.History[1].Values[3][0]; n < 1000 {
		t.Fatalf("tension %g", n)
	}
	m, err := Parse(roundTrip(t, model))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"animation": true})
	if err != nil {
		t.Fatal(err)
	}
	a := x.Results.Metadata.Animation
	if a == nil || len(a.Times) != 6 || a.Times[5] != 0.5 {
		t.Fatalf("animation %+v", a)
	}
}

func TestMembraneDynamicsErrors(t *testing.T) {
	base := func() map[string]any {
		return map[string]any{
			"problem": "structural", "elemType": "CABLE3D",
			"nodes": [][]float64{{0, 0, 0}, {1, 0, 0}}, "elements": [][]int{{0, 1}},
			"materials": map[string]any{"m": map[string]any{"E": 1e5, "rho": 1}},
			"sections":  map[string]any{"s": map[string]any{"A": 1}},
			"supports":  []any{map[string]any{"nodes": 0, "fix": "pinned"}},
			"analysis":  map[string]any{"type": "membrane", "dt": 0.01, "steps": 10},
		}
	}
	fails := func(name, field string, change func(map[string]any)) {
		t.Helper()
		m := base()
		change(m)
		_, err := Parse(roundTrip(t, m))
		v, ok := err.(*ValidationError)
		if !ok {
			t.Fatalf("%s: %v", name, err)
		}
		for _, e := range v.Errors {
			if e.Path == field {
				return
			}
		}
		t.Fatalf("%s: %v", name, err)
	}
	fails("no mass", "elements[0]", func(m map[string]any) { m["materials"] = map[string]any{"m": map[string]any{"E": 1e5}} })
	fails("ratio", "analysis.damping", func(m map[string]any) {
		m["analysis"].(map[string]any)["damping"] = map[string]any{"ratio": 0.02}
	})
	fails("function of a static", "loads[0].function", func(m map[string]any) {
		delete(m["analysis"].(map[string]any), "dt")
		delete(m["analysis"].(map[string]any), "steps")
		m["loads"] = []any{map[string]any{"nodes": 1, "fz": -1, "function": "f"}}
	})
	fails("no function", "loads[0].function", func(m map[string]any) {
		m["loads"] = []any{map[string]any{"nodes": 1, "fz": -1, "function": "f"}}
	})
	fails("output of a static", "output", func(m map[string]any) {
		m["analysis"] = map[string]any{"type": "membrane"}
		m["output"] = map[string]any{"every": 2}
	})
	fails("field", "output.history[0].fields", func(m map[string]any) {
		m["output"] = map[string]any{"history": []any{map[string]any{"elements": 0, "fields": []string{"N1"}}}}
	})
}
