package fem

import (
	"context"
	"math"
	"strings"
	"testing"
)

// The stresses of a rubber are the derivatives of its relaxed energy, taut, wrinkled and slack, and its tangent those
// of its stresses.
func TestRubberStress(t *testing.T) {
	mu := 1e3
	k := 4 * mu * residualStiffness
	energy := func(E [3]float64) float64 {
		h, r := (E[0]+E[1])/2, math.Hypot((E[0]-E[1])/2, E[2]/2)
		c1, c2 := 1+2*(h+r), 1+2*(h-r)
		switch {
		case c1 <= 1:
			return k / 8 * ((c1-1)*(c1-1) + (c2-1)*(c2-1) + (c1-1)*(c2-1))
		case c1*c2*c2 >= 1:
			return mu / 2 * (c1 + c2 + 1/(c1*c2) - 3)
		}
		lack := c2 - 1/math.Sqrt(c1)
		return mu/2*(c1+2/math.Sqrt(c1)-3) + k/8*lack*lack
	}
	x := &memElem{nh: mu}
	states := map[int8]bool{}
	for _, E := range [][3]float64{{0.3, 0.1, 0.2}, {4, 3, -1}, {1.5, -0.4, 0.1}, {-0.2, 0.6, 0.3}, {-0.1, -0.2, 0.05}, {0.01, 0.02, 0}} {
		S, state, _, _ := x.stressRubber(E)
		states[state] = true
		D := x.dStressOf(E, math.NaN())
		for j := range 3 {
			h := 1e-5
			a, b := E, E
			a[j] += h
			b[j] -= h
			if want := (energy(a) - energy(b)) / (2 * h); math.Abs(S[j]-want) > 1e-5*mu {
				t.Errorf("E = %v (state %d): S[%d] = %g, the energy gives %g", E, state, j, S[j], want)
			}
			sa, _, _, _ := x.stressRubber(a)
			sb, _, _, _ := x.stressRubber(b)
			for i := range 3 {
				if want := (sa[i] - sb[i]) / (2 * h); math.Abs(D[i][j]-want) > 1e-4*mu {
					t.Errorf("E = %v (state %d): D[%d][%d] = %g, want %g", E, state, i, j, D[i][j], want)
				}
			}
		}
	}
	if len(states) != 3 {
		t.Fatalf("states %v: taut, wrinkled and slack wanted", states)
	}
}

// eighth is an eighth of a closed envelope, in x, y, z ≥ 0: a disc (the upper sheet of two joined at their edge), a
// sphere or a cube, of size a and n divisions.
func eighth(shape string, n int, a float64) (nodes [][]float64, elements [][]int) {
	if shape == "cube" {
		id := map[[3]int]int{}
		at := func(p [3]int) int {
			if _, ok := id[p]; !ok {
				id[p] = len(nodes)
				nodes = append(nodes, []float64{a * float64(p[0]) / float64(n), a * float64(p[1]) / float64(n), a * float64(p[2]) / float64(n)})
			}
			return id[p]
		}
		for i := range n {
			for j := range n {
				for f := range 3 {
					q := func(u, v int) int {
						var p [3]int
						p[(f+1)%3], p[(f+2)%3], p[f] = u, v, n
						return at(p)
					}
					elements = append(elements, []int{q(i, j), q(i+1, j), q(i+1, j+1)}, []int{q(i, j), q(i+1, j+1), q(i, j+1)})
				}
			}
		}
		return nodes, elements
	}
	ring := func(i int) int { return i * (i + 1) / 2 } // the first node of ring i
	for i := range n + 1 {
		for k := range i + 1 {
			th := 0.0
			if i > 0 {
				th = math.Pi / 2 * float64(k) / float64(i)
			}
			r, z := a*float64(i)/float64(n), 0.0
			if shape == "sphere" {
				phi := math.Pi / 2 * float64(i) / float64(n)
				r, z = a*math.Sin(phi), a*math.Cos(phi)
			}
			p := []float64{r * math.Cos(th), r * math.Sin(th), z}
			if k == i {
				p[0] = 0
			}
			if i == n {
				p[2] = 0
			}
			nodes = append(nodes, p)
			if i < n {
				now, next := ring(i)+k, ring(i+1)+k
				elements = append(elements, []int{now, next, next + 1})
				if k < i {
					elements = append(elements, []int{now, next + 1, now + 1})
				}
			}
		}
	}
	return nodes, elements
}

// balloon is a rubber envelope inflated to the volume of a sphere of radius R.
func balloon(shape string, n int, a, R float64, increments int) map[string]any {
	nodes, elements := eighth(shape, n, a)
	edge := []int{}
	for i, p := range nodes {
		if p[2] == 0 && (shape == "cube" || i >= n*(n+1)/2) {
			edge = append(edge, i)
		}
	}
	return map[string]any{
		"problem": "structural", "elemType": "MEMBRANE3", "nodes": nodes, "elements": elements,
		"materials": map[string]any{"rubber": map[string]any{"model": "neo-Hookean", "E": 1.2e6}},
		"sections":  map[string]any{"wall": map[string]any{"t": 5e-4}},
		"supports": []any{map[string]any{"nodes": map[string]any{"x": 0}, "fix": "ux"}, map[string]any{"nodes": map[string]any{"y": 0}, "fix": "uy"},
			map[string]any{"nodes": edge, "fix": "uz"}},
		"chambers": []any{map[string]any{"elements": "all", "V": math.Pi * R * R * R / 6}},
		"analysis": map[string]any{"type": "membrane", "increments": increments},
	}
}

// A spherical rubber balloon: p = (2·μt/R₀)·(1/λ − 1/λ⁷), largest at λ = 7^(1/6), and the tension of its wall
// μt·(1 − 1/λ⁶); controlled by its volume, it is followed past the largest pressure.
func TestRubberBalloon(t *testing.T) {
	mut, R0 := 1.2e6/3*5e-4, 0.1
	r := solveMap(t, balloon("sphere", 10, R0, 0.3, 12))
	path := r.Chambers[0].Path
	if !r.Convergence.Converged || path == nil || len(path.P) < 11 || len(path.P) != len(path.V) {
		t.Fatalf("%+v, path %+v, %v", r.Convergence, path, r.Warnings)
	}
	v0 := path.V[0]
	top, last := 0.0, len(path.P)-1
	for i, p := range path.P {
		top = math.Max(top, p)
		l := math.Cbrt(path.V[i] / v0)
		want := 2 * mut / R0 * (1/l - math.Pow(l, -7))
		if math.Abs(p-want) > 0.015*2*mut/R0*0.6 {
			t.Errorf("λ = %.3f: p = %.1f Pa, want %.1f", l, p, want)
		}
	}
	if path.P[last] > 0.7*top {
		t.Errorf("the pressure ends at %g after a largest one of %g: it should have fallen", path.P[last], top)
	}
	if v := r.Chambers[0].V; math.Abs(v-math.Pi*0.027/6) > 1e-5*v {
		t.Errorf("V = %g", v)
	}
	l := math.Cbrt(path.V[last] / v0)
	for k := range r.Membranes.N1 {
		n1, n2, s := *r.Membranes.N1[k], *r.Membranes.N2[k], *r.Membranes.Stretch[k]
		if want := mut * (1 - math.Pow(l, -6)); math.Abs(n1-want) > 0.04*want || math.Abs(n2-want) > 0.04*want {
			t.Fatalf("element %d: N1 %g, N2 %g, want %g", k, n1, n2, want)
		}
		if math.Abs(s-l) > 0.03*l {
			t.Fatalf("element %d: stretch %g, want %g", k, s, l)
		}
	}
}

// A very stretched rubber is as a soap film: whatever the envelope was when it was cut, two flat discs or a cube, the
// air makes a sphere of it, with p = 2·μt/R.
func TestRubberBecomesSphere(t *testing.T) {
	mut, R := 1.2e6/3*5e-4, 0.4
	for _, shape := range []string{"disc", "cube"} {
		model := balloon(shape, 10, 0.1, R, 10)
		r := solveMap(t, model)
		if !r.Convergence.Converged {
			t.Fatalf("%s: %+v %v", shape, r.Convergence, r.Warnings)
		}
		for i, p := range model["nodes"].([][]float64) {
			d := vec3{p[0] + r.Nodes["ux"][i], p[1] + r.Nodes["uy"][i], p[2] + r.Nodes["uz"][i]}.norm()
			if math.Abs(d-R) > 0.015*R {
				t.Errorf("%s: node %d at %.4f m of the centre, R = %.4f", shape, i, d, R)
			}
		}
		if p, want := r.Chambers[0].P, 2*mut/R; math.Abs(p-want) > 0.02*want {
			t.Errorf("%s: p = %.1f Pa, want %.1f", shape, p, want)
		}
	}
}

// The viewer draws the whole balloon from its eighth (options.mirror), and its inflation step by step.
func TestRubberViewer(t *testing.T) {
	model := balloon("disc", 6, 0.1, 0.3, 8)
	m, err := Parse(roundTrip(t, model))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"animation": map[string]any{"frames": 5}, "mirror": []any{"x", "y", "z"}})
	if err != nil {
		t.Fatal(err)
	}
	mesh := x.Results.MeshResults[0]
	if want := 8 * 3 * 36; len(mesh.ElemConnectivities.Array) != want {
		t.Fatalf("%d vertices, want %d", len(mesh.ElemConnectivities.Array), want)
	}
	// the points of a sheet, 2n(n+1)+1... of both, joined at their edge only
	n := 6
	sheet, edge := 2*n*(n+1)+1, 4*n
	if got := len(mesh.ResultFields["Disp_X"].ModalValues["Disp_X__1"].Array); got != 2*sheet-edge {
		t.Fatalf("%d points, want %d", got, 2*sheet-edge)
	}
	if a := x.Results.Metadata.Animation; a == nil || len(a.Frames) != 5 {
		t.Fatalf("animation %+v", a)
	}
	lo, hi := 0.0, 0.0
	for _, z := range mesh.ResultFields["Disp_Z"].ModalValues["Disp_Z__5"].Array {
		lo, hi = math.Min(lo, z), math.Max(hi, z)
	}
	if math.Abs(hi+lo) > 1e-6 || math.Abs(hi-0.3) > 0.02 {
		t.Fatalf("Disp_Z from %g to %g", lo, hi)
	}
	for name, at := range map[string]float64{"Membrane_Stretch__1": 1} {
		for _, v := range mesh.ResultFields["Membrane_Stretch"].ModalValues[name].Array {
			if v != at {
				t.Fatalf("%s = %g, want %g", name, v, at)
			}
		}
	}
}

func TestRubberErrors(t *testing.T) {
	for want, change := range map[string]func(m map[string]any){
		"isotropic and incompressible": func(m map[string]any) { m["materials"].(map[string]any)["rubber"].(map[string]any)["nu"] = 0.3 },
		"is required by neo-Hookean":   func(m map[string]any) { delete(m["materials"].(map[string]any)["rubber"].(map[string]any), "E") },
		"or V instead":                 func(m map[string]any) { m["chambers"].([]any)[0].(map[string]any)["p"] = 100 },
		"must be positive (m³)":        func(m map[string]any) { m["chambers"].([]any)[0].(map[string]any)["V"] = -1 },
		"not with dt and steps": func(m map[string]any) {
			a := m["analysis"].(map[string]any)
			a["dt"], a["steps"] = 0.01, 5
		},
	} {
		model := balloon("disc", 4, 0.1, 0.3, 4)
		change(model)
		if _, err := Parse(roundTrip(t, model)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("want an error with %q, got %v", want, err)
		}
	}
	m, err := Parse(roundTrip(t, balloon("sphere", 4, 0.1, 0.12, 1)))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"mirror": []any{"w"}}); err == nil {
		t.Error("mirror w was taken")
	}
}
