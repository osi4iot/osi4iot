package fem

import (
	"encoding/json"
	"math"
	"testing"
)

// distortedBrick is a block of HEXA8 whose nodes inside are moved.
func distortedBrick(t *testing.T, n int, d float64) (nodes [][]float64, elems any, outside []int) {
	g, err := Generate("brick", map[string]any{"lx": 1, "ly": 1, "lz": 1, "nx": n, "ny": n, "nz": n})
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(g["nodes"])
	_ = json.Unmarshal(data, &nodes)
	for i, x := range nodes {
		if x[0] > 1e-9 && x[0] < 1-1e-9 && x[1] > 1e-9 && x[1] < 1-1e-9 && x[2] > 1e-9 && x[2] < 1-1e-9 {
			for c := range 3 {
				x[c] += d * math.Sin(float64(13*i+5*c))
			}
		} else {
			outside = append(outside, i)
		}
	}
	return nodes, g["elements"], outside
}

// The patch test: a distorted block with the displacements of a constant strain on its faces has that strain, in
// geometry linear and nonlinear (a large rotation with a stretch, its Cauchy stress the same everywhere), elastic and
// plastic.
func TestEnhancedPatch(t *testing.T) {
	nodes, elems, outside := distortedBrick(t, 3, 0.08)
	G := [3][3]float64{{2e-3, 1e-3, -5e-4}, {3e-4, -1e-3, 7e-4}, {6e-4, 2e-4, 1.5e-3}}
	c, s := math.Cos(0.6), math.Sin(0.6)
	var big [3][3]float64 // R·(I+G) − I
	R := [3][3]float64{{c, -s, 0}, {s, c, 0}, {0, 0, 1}}
	for a := range 3 {
		for b := range 3 {
			for k := range 3 {
				g := G[k][b]
				if k == b {
					g++
				}
				big[a][b] += R[a][k] * g
			}
		}
		big[a][a]--
	}
	for _, x := range []struct {
		name, geometry string
		H              [3][3]float64
		plastic        bool
	}{{"linear", "linear", G, false}, {"nonlinear", "nonlinear", big, false}, {"plastic", "linear", G, true}, {"plastic nonlinear", "nonlinear", G, true}} {
		var supports []any
		for _, n := range outside {
			fix := map[string]any{}
			for a, name := range []string{"ux", "uy", "uz"} {
				u := 0.0
				for b := range 3 {
					u += x.H[a][b] * nodes[n][b]
				}
				fix[name] = u
			}
			supports = append(supports, map[string]any{"nodes": n, "fix": fix})
		}
		property := map[string]any{"elements": "all", "material": "m"}
		if x.plastic {
			property["plasticity"] = map[string]any{"fy": 2e8, "hardening": 1e9}
		}
		analysis := map[string]any{"type": "static", "geometry": x.geometry}
		if x.geometry == "nonlinear" {
			analysis["increments"] = 10
		}
		r := solveModel(t, map[string]any{"problem": "structural", "elemType": "HEXA8", "nodes": nodes, "elements": elems,
			"materials": map[string]any{"m": map[string]any{"E": 2e11, "nu": 0.3}}, "properties": []any{property}, "supports": supports, "analysis": analysis})
		if r.Convergence != nil && !r.Convergence.Converged {
			t.Fatalf("%s: %+v", x.name, r.Convergence)
		}
		for _, name := range []string{"sxx", "syy", "szz", "sxy", "syz", "sxz", "exx", "gxy"} {
			lo, hi := math.Inf(1), math.Inf(-1)
			for _, e := range r.Gauss[name] {
				for _, v := range e {
					lo, hi = math.Min(lo, v), math.Max(hi, v)
				}
			}
			size := 4e8
			if name[0] != 's' {
				size = 1e-3
			}
			if hi-lo > 1e-6*size {
				t.Errorf("%s %s: from %g to %g", x.name, name, lo, hi)
			}
		}
		if x.geometry == "linear" {
			near(t, x.name+" exx", r.Gauss["exx"][0][0], G[0][0], 1e-6)
		}
	}
}

// The tangent is the derivative of the forces, elastic and plastic, and the forces alone are those with it.
func TestEnhancedTangent(t *testing.T) {
	nodes, elems, _ := distortedBrick(t, 2, 0.06)
	for _, plastic := range []bool{false, true} {
		property := map[string]any{"elements": "all", "material": "m"}
		if plastic {
			property["plasticity"] = map[string]any{"fy": 2e8, "hardening": 1e10}
		}
		data, _ := json.Marshal(map[string]any{"problem": "structural", "elemType": "HEXA8", "nodes": nodes, "elements": elems,
			"materials": map[string]any{"m": map[string]any{"E": 2e11, "nu": 0.3}}, "properties": []any{property}, "supports": []any{map[string]any{"nodes": 0, "fix": "fixed"}},
			"analysis": map[string]any{"type": "static", "geometry": "nonlinear"}})
		m, err := ParseJSON(data)
		if err != nil {
			t.Fatal(err)
		}
		e := m.newSolid(m.elems[3])
		u := make([]float64, 6*len(m.Nodes))
		for i := range u {
			u[i] = 0.02 * math.Sin(float64(7*i+1))
		}
		n := len(e.dofs)
		k := make([]float64, n*n)
		f := e.eval(u, 1, k, false)
		for i, v := range e.eval(u, 1, nil, false) {
			if math.Abs(v-f[i]) > 1e-9*2e11 {
				t.Fatalf("plastic %v: force %g, %g", plastic, v, f[i])
			}
		}
		big := 0.0
		for _, v := range k {
			big = math.Max(big, math.Abs(v))
		}
		for j, d := range e.dofs {
			const h = 1e-6
			u[d] += h
			a := e.eval(u, 1, nil, false)
			u[d] -= 2 * h
			b := e.eval(u, 1, nil, false)
			u[d] += h
			for i := range n {
				if num := (a[i] - b[i]) / (2 * h); math.Abs(num-k[i*n+j]) > 1e-5*big {
					t.Fatalf("plastic %v: k[%d][%d] = %g, %g", plastic, i, j, k[i*n+j], num)
				}
			}
		}
	}
}

// Geometry nonlinear: a cantilever of one HEXA8 across rolled by a force, as the beam of FRAME3D; its oscillation keeps
// the energy, and the thermal expansion is free.
func TestEnhancedNonlinear(t *testing.T) {
	g, _ := Generate("brick", map[string]any{"lx": 2, "ly": 0.1, "lz": 0.1, "nx": 20, "ny": 1, "nz": 1})
	solid := func(analysis map[string]any, loads []any, nu float64) *Result {
		model := map[string]any{"problem": "structural", "elemType": "HEXA8", "nodes": g["nodes"], "elements": g["elements"],
			"materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": nu, "rho": 1000, "alpha": 1e-5}}, "supports": []any{map[string]any{"nodes": map[string]any{"x": 0}, "fix": []any{"ux", "uy", "uz"}}},
			"loads": loads, "analysis": analysis}
		if analysis["type"] == "transient" {
			model["functions"] = map[string]any{"f": map[string]any{"type": "step", "t0": 0}}
		}
		return solveModel(t, model)
	}
	r := solid(map[string]any{"type": "static", "geometry": "nonlinear", "increments": 5}, []any{map[string]any{"boundary": map[string]any{"x": 2}, "qz": -5e5}}, 0)
	var ns [][]float64
	var es [][]int
	for i := range 21 {
		ns = append(ns, []float64{0.1 * float64(i), 0, 0})
		if i > 0 {
			es = append(es, []int{i - 1, i})
		}
	}
	b := solveModel(t, map[string]any{"problem": "structural", "elemType": "FRAME3D", "nodes": ns, "elements": es,
		"materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0}}, "sections": map[string]any{"s": map[string]any{"A": 0.01, "Iy": 1e-4 / 12, "Iz": 1e-4 / 12, "J": 1.4e-5}},
		"supports": []any{map[string]any{"nodes": 0, "fix": "fixed"}}, "loads": []any{map[string]any{"nodes": 20, "fz": -5000}},
		"analysis": map[string]any{"type": "static", "geometry": "nonlinear", "increments": 5}})
	t.Logf("tip %g, the beam %g", r.Summary.Max["uz"].Value, b.Summary.Max["uz"].Value)
	near(t, "tip", r.Summary.Max["uz"].Value, b.Summary.Max["uz"].Value, 0.02) // (the beam's strains, of 5 %, are not small)
	near(t, "tip", r.Summary.Max["uz"].Value, -1.10916, 0.002)                 // of TETRA10, 20 × 1 × 1 cells
	d := solid(map[string]any{"type": "transient", "geometry": "nonlinear", "dt": 0.005, "steps": 40}, []any{map[string]any{"boundary": map[string]any{"x": 2}, "qz": -2e5, "function": "f"}}, 0.3)
	if d.Energy.Balance > 1e-6 {
		t.Errorf("energy balance %g", d.Energy.Balance)
	}
}
