package fem

import (
	"math"
	"strconv"
	"testing"
)

// Three blocks one on another as one surface in self contact (the middle one is slave of one and master of the other),
// the middle one held by an end, the top one pressed and dragged half its length with friction: no gap, the load goes through both contacts to the
// ground, and what slips has the shear μ·p.
func TestContactDualSelfStack(t *testing.T) {
	const q, mu = 1e6, 0.3
	for _, typ := range []string{"QU04", "TR06", "HEXA8"} {
		kind, up, axes := "rect", 1, []any{"ux", "uy"}
		block := func(lx, x, y float64, n int) map[string]any {
			if typ == "HEXA8" {
				return map[string]any{"lx": lx, "ly": 1, "lz": 0.5, "nx": n, "ny": 2, "nz": 1, "origin": []any{x, 0, y}}
			}
			return map[string]any{"lx": lx, "ly": 0.5, "nx": n, "ny": 2, "elemType": typ, "origin": []any{x, y}}
		}
		if typ == "HEXA8" {
			kind, up, axes = "brick", 2, []any{"ux", "uy", "uz"}
		}
		nodes, elems, second := twoBodies(t, kind, block(3, 0, 0, 9), block(2, 0.2, 0.5, 7))
		g, err := Generate(kind, block(1, 0.4, 1, 4))
		if err != nil {
			t.Fatal(err)
		}
		third := len(nodes)
		nodes = append(nodes, g["nodes"].([]any)...)
		for _, e := range g["elements"].([]any) {
			var out []any
			for _, k := range e.([]any) {
				out = append(out, toInt(k)+third)
			}
			elems = append(elems, out)
		}
		y := []string{"x", "y", "z"}[up]
		contacts := []any{map[string]any{"self": map[string]any{"elements": indexRange(0, len(elems))}, "friction": mu, "method": "dual"}}
		r := solveModel(t, map[string]any{"problem": "structural", "elemType": typ,
			"nodes": nodes, "elements": elems, "materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0.3}},
			"supports": []any{map[string]any{"nodes": map[string]any{y: 0}, "fix": axes},
				map[string]any{"nodes": map[string]any{"x": 2.2}, "fix": []any{"ux"}}, // the middle block
				map[string]any{"nodes": map[string]any{y: 1.5}, "fix": map[string]any{"ux": 0.5}}},
			"loads":    []any{map[string]any{"boundary": map[string]any{y: 1.5}, "p": q}},
			"contacts": contacts,
			"analysis": map[string]any{"type": "static", "geometry": "nonlinear", "increments": 5}})
		if !r.Convergence.Converged {
			t.Fatalf("%s: %+v", typ, r.Convergence)
		}
		on, slips := [3]int{}, 0
		for _, p := range r.Contact.Pairs[0].Points {
			if p.Pressure == 0 {
				continue
			}
			body := 0
			if p.Node >= third {
				body = 2
			} else if p.Node >= second {
				body = 1
			}
			on[body]++
			if math.Abs(p.Gap) > 1e-9 {
				t.Errorf("%s: node %d pressed with a gap %g", typ, p.Node, p.Gap)
			}
			if p.Slip {
				slips++
				near(t, "friction", p.Shear, mu*p.Pressure, 1e-5)
			}
		}
		f := r.Summary.Reactions[[]string{"fx", "fy", "fz"}[up]]
		t.Logf("%s: pressed %v, slip %d, up %g, along %g, iterations %d", typ, on, slips, f, r.Summary.Reactions["fx"], r.Convergence.Iterations)
		near(t, typ+": the load", f, q, 1e-3)
		sides := 0
		for _, n := range on {
			if n > 0 {
				sides++
			}
		}
		if sides < 2 || slips == 0 {
			t.Errorf("%s: pressed %v, %d slip", typ, on, slips)
		}
	}
}

// hairpin is a strip folded in a U, of inner radius r, thickness h and legs of length L the lower one held, the upper
// one clamped at its end and pressed by q from outside: one smooth surface inside, which closes on itself.
func hairpin(typ, method string, r, h, L, q float64, n, nr int, increments int) map[string]any {
	var line [][3]float64 // the mid line: its points and the normal outwards
	legs := n / 3
	for i := range legs {
		line = append(line, [3]float64{L * (1 - float64(i)/float64(legs)), 1, 0})
	}
	for i := 0; i <= n; i++ {
		a := math.Pi * float64(i) / float64(n)
		line = append(line, [3]float64{-1, math.Cos(a), -math.Sin(a)})
	}
	for i := 1; i <= legs; i++ {
		line = append(line, [3]float64{L * float64(i) / float64(legs), -1, 0})
	}
	depth := 1
	if typ == "HEXA8" {
		depth = 2
	}
	var nodes [][]float64
	row := nr + 1
	for k := range depth {
		for _, p := range line {
			for i := range row {
				R := r + h*float64(i)/float64(nr)
				x, y := R*p[2], R*p[1]
				if p[0] >= 0 {
					x = p[0]
				}
				if typ == "HEXA8" {
					nodes = append(nodes, []float64{x, 0.1 * float64(k), y})
				} else {
					nodes = append(nodes, []float64{x, y})
				}
			}
		}
	}
	var elems [][]int
	var inner []int
	layer := len(line) * row
	for i := range line {
		inner = append(inner, i*row)
		if depth == 2 {
			inner = append(inner, i*row+layer)
		}
		for j := 0; j < nr && i+1 < len(line); j++ {
			a := i*row + j
			e := []int{a, a + 1, a + row + 1, a + row}
			if depth == 2 {
				e = []int{a, a + row, a + row + 1, a + 1}
				e = append(e, a+layer, a+row+layer, a+row+1+layer, a+1+layer)
			}
			elems = append(elems, e)
		}
	}
	var ends, outer, all []int
	for k := range depth {
		for j := range row {
			ends = append(ends, k*layer+j)
			for i := len(line) - 1 - legs; i < len(line); i++ { // the lower leg
				ends = append(ends, k*layer+i*row+j)
			}
		}
		for i := 0; i <= legs; i++ {
			outer = append(outer, k*layer+i*row+nr)
		}
	}
	for i := range nodes {
		all = append(all, i)
	}
	model := map[string]any{"problem": "structural", "elemType": typ, "nodes": nodes, "elements": elems,
		"materials": map[string]any{"m": map[string]any{"E": 1e8, "nu": 0.3}},
		"loads":     []any{map[string]any{"boundary": outer, "p": q}},
		"contacts":  []any{map[string]any{"self": map[string]any{"boundary": inner}, "friction": 0.2, "method": method, "penalty": 1}},
		"analysis":  map[string]any{"type": "static", "geometry": "nonlinear", "increments": increments}}
	if method == "dual" {
		delete(model["contacts"].([]any)[0].(map[string]any), "penalty")
	}
	supports := []any{map[string]any{"nodes": ends, "fix": []any{"ux", "uy"}}}
	if depth == 2 {
		model["properties"] = []any{map[string]any{"elements": "all", "incompatibleModes": false}} // as the QU04 of the plane model
		supports = []any{map[string]any{"nodes": all, "fix": []any{"uy"}}, map[string]any{"nodes": ends, "fix": []any{"ux", "uz"}}}
	} else {
		model["planeType"] = "planeStrain"
	}
	model["supports"] = supports
	return model
}

// A hairpin closed until its legs press each other along a part of them that grows: its end carries the same as by the
// penalty, without penetration, with one side of the fold only as the slave; in 3D as in 2D (a strip in plane strain).
func TestContactDualSelfFold(t *testing.T) {
	const r, h, L, q = 0.05, 0.02, 0.4, 3e5
	force := map[string]float64{}
	for _, c := range []struct{ typ, method string }{{"QU04", "penalty"}, {"QU04", "dual"}, {"HEXA8", "dual"}} {
		model := hairpin(c.typ, c.method, r, h, L, q, 48, 2, 20)
		nodes := model["nodes"].([][]float64)
		res := solveModel(t, model)
		if !res.Convergence.Converged {
			t.Fatalf("%v: %+v", c, res.Convergence)
		}
		pair := res.Contact.Pairs[0]
		deep, pressed, below := 0.0, 0, 0
		for _, p := range pair.Points {
			if p.Pressure == 0 {
				continue
			}
			pressed++
			deep = math.Max(deep, -p.Gap)
			if x := nodes[p.Node]; x[len(x)-1] < 0 {
				below++
			}
		}
		up, width, layer := "fy", 1.0, len(nodes)
		if c.typ == "HEXA8" {
			up, width, layer = "fz", 0.1, len(nodes)/2
		}
		F := 0.0 // of the clamped end of the upper leg, which carries what the contact does not
		for j := range 3 {
			F += res.Reactions[up][strconv.Itoa(j)] / width
			if c.typ == "HEXA8" {
				F += res.Reactions[up][strconv.Itoa(j+layer)] / width
			}
		}
		force[c.typ+c.method] = F
		t.Logf("%v: the end carries %g, %d pressed (%d below), penetration %.2g, max %g, iterations %d", c, F, pressed, below, deep, pair.MaxPressure, res.Convergence.Iterations)
		if pressed == 0 {
			t.Fatalf("%v: it does not close", c)
		}
		if c.method == "dual" {
			if deep > 1e-9 {
				t.Errorf("penetration %g", deep)
			}
			if below != 0 && below != pressed {
				t.Errorf("slaves on both sides of the fold: %d of %d below", below, pressed)
			}
		}
	}
	near(t, "dual and penalty", force["QU04dual"], force["QU04penalty"], 0.03)
	near(t, "3D and 2D", force["HEXA8dual"], force["QU04dual"], 0.02)
}
