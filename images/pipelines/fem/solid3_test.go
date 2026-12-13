package fem

import (
	"context"
	"fmt"
	"math"
	"math/rand/v2"
	"strconv"
	"strings"
	"testing"
)

var solid3Names = []string{"TETRA4", "TETRA10", "HEXA8", "WEDGE6", "PYRA5"}

// brickMeshOf is the block of fem.Brick: its nodes, elements and the JSON of the mesh without its closing brace.
func brickMeshOf(t *testing.T, typ string, n [3]int, L vec3) (nodes [][]float64, elems [][]int, head string) {
	t.Helper()
	mesh, err := Generate("brick", map[string]any{"lx": L[0], "ly": L[1], "lz": L[2], "nx": float64(n[0]), "ny": float64(n[1]),
		"nz": float64(n[2]), "elemType": typ})
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range mesh["nodes"].([]any) {
		var q []float64
		for _, c := range p.([]any) {
			q = append(q, c.(float64))
		}
		nodes = append(nodes, q)
	}
	for _, e := range mesh["elements"].([]any) {
		var q []int
		for _, c := range e.([]any) {
			q = append(q, int(c.(float64)))
		}
		elems = append(elems, q)
	}
	head = js(mesh)
	return nodes, elems, head[:len(head)-1]
}

func brickModel(t *testing.T, problem, typ string, n [3]int, L vec3, rest string) string {
	_, _, head := brickMeshOf(t, typ, n, L)
	return head + fmt.Sprintf(`,"problem":"%s",%s}`, problem, rest)
}

// The shape functions: one at their node and nought at the others, a partition of unity, and their derivatives those
// of differences. The quadratures integrate what they must exactly.
func TestSolid3Shapes(t *testing.T) {
	for _, name := range solid3Names {
		typ, def := elemTypes[name], solid3Types[name]
		for i, c := range def.xi {
			n, _ := typ.shape3(c[0], c[1], c[2])
			for j, v := range n {
				want := 0.0
				if i == j {
					want = 1
				}
				if math.Abs(v-want) > 1e-14 {
					t.Errorf("%s N%d at node %d = %g", name, j, i, v)
				}
			}
		}
		p := [3]float64{0.2, 0.15, 0.3}
		n, d := typ.shape3(p[0], p[1], p[2])
		sum, sumD := 0.0, vec3{}
		for i := range n {
			sum, sumD = sum+n[i], sumD.add(d[i])
		}
		near(t, name+" ΣN", sum, 1, 1e-14)
		if sumD.norm() > 1e-13 {
			t.Errorf("%s Σ∂N = %v", name, sumD)
		}
		h := 1e-6
		for c := range 3 {
			a, b := p, p
			a[c] += h
			b[c] -= h
			na, _ := typ.shape3(a[0], a[1], a[2])
			nb, _ := typ.shape3(b[0], b[1], b[2])
			for i := range n {
				if diff := (na[i] - nb[i]) / (2 * h); math.Abs(diff-d[i][c]) > 1e-8 {
					t.Errorf("%s ∂N%d/∂ξ%d = %g, differences %g", name, i, c, d[i][c], diff)
				}
			}
		}
	}
	// ∫ x^a y^b z^c over the unit tetrahedron = a!b!c!/(a+b+c+3)!
	fact := func(k int) float64 {
		f := 1.0
		for i := 2; i <= k; i++ {
			f *= float64(i)
		}
		return f
	}
	for a := 0; a <= 5; a++ {
		for b := 0; a+b <= 5; b++ {
			for c := 0; a+b+c <= 5; c++ {
				want := fact(a) * fact(b) * fact(c) / fact(a+b+c+3)
				for _, rule := range []struct {
					name   string
					points []gaussPoint
					degree int
				}{{"tet1", tet1, 1}, {"tet4", tet4, 2}, {"conical", tetConical, 5}} {
					if a+b+c > rule.degree {
						continue
					}
					got := 0.0
					for _, g := range rule.points {
						got += g.w * math.Pow(g.xi, float64(a)) * math.Pow(g.eta, float64(b)) * math.Pow(g.zeta, float64(c))
					}
					near(t, fmt.Sprintf("%s x^%d y^%d z^%d", rule.name, a, b, c), got, want, 1e-12)
				}
			}
		}
	}
}

// The patch test: a linear displacement on the outside of a block of distorted elements is exact inside, with
// constant strains and stresses (the middle nodes of TETRA10 in the middle of their edges).
func TestSolid3Patch(t *testing.T) {
	for _, typ := range solid3Names {
		nodes, elems, _ := brickMeshOf(t, typ, [3]int{3, 2, 2}, vec3{2, 1, 1})
		rng := rand.New(rand.NewPCG(1, 2))
		outside := func(p []float64) bool {
			return p[0] == 0 || p[0] == 2 || p[1] == 0 || p[1] == 1 || p[2] == 0 || p[2] == 1
		}
		corner := map[int]bool{}
		for _, e := range elems {
			for _, k := range e[:min(len(e), 8)][:map[string]int{"TETRA4": 4, "TETRA10": 4, "HEXA8": 8, "WEDGE6": 6, "PYRA5": 5}[typ]] {
				corner[k] = true
			}
		}
		for k, p := range nodes {
			if corner[k] && !outside(p) {
				for c := range 3 {
					p[c] += 0.12 * (rng.Float64() - 0.5)
				}
			}
		}
		if typ == "TETRA10" {
			for _, e := range elems {
				for m, ed := range tet10Edges {
					for c := range 3 {
						nodes[e[4+m]][c] = (nodes[e[ed[0]]][c] + nodes[e[ed[1]]][c]) / 2
					}
				}
			}
		}
		field := func(p []float64) vec3 {
			return vec3{1e-3 * (1 + 2*p[0] + p[1] - p[2]), 1e-3 * (p[0] - 3*p[1] + 2*p[2]), 1e-3 * (0.5*p[0] + p[1] + p[2])}
		}
		var sup []string
		for i, p := range nodes {
			if outside(p) {
				u := field(p)
				sup = append(sup, fmt.Sprintf(`{"nodes":%d,"fix":{"ux":%g,"uy":%g,"uz":%g}}`, i, u[0], u[1], u[2]))
			}
		}
		r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"%s","nodes":%s,"elements":%s,
			"materials":{"m":{"E":1000,"nu":0.3}},"supports":[%s]}`, typ, js(nodes), js(elems), strings.Join(sup, ",")))
		for i, p := range nodes {
			u := field(p)
			near(t, typ+" ux", r.Nodes["ux"][i], u[0], 1e-8)
			near(t, typ+" uz", r.Nodes["uz"][i], u[2], 1e-8)
		}
		e := []float64{2e-3, -3e-3, 1e-3, 2e-3, 3e-3, -0.5e-3}
		d := elasticity3(1000, 0.3)
		for c, name := range []string{"sxx", "syy", "szz", "sxy", "syz", "sxz"} {
			want := 0.0
			for k := range e {
				want += d[c][k] * e[k]
			}
			for i := range nodes {
				near(t, typ+" "+name, r.Nodes[name][i], want, 1e-7)
			}
			for _, g := range r.Gauss[name] {
				for _, v := range g {
					near(t, typ+" gauss "+name, v, want, 1e-7)
				}
			}
		}
	}
}

// Traction and pressure on its faces, free expansion, its weight and its mass, with isostatic supports.
func TestSolid3Loads(t *testing.T) {
	iso := `"supports":[{"nodes":{"near":[0,0,0]},"fix":"fixed"},{"nodes":{"near":[2,0,0]},"fix":["uy","uz"]},{"nodes":{"near":[0,0,1]},"fix":["uy"]}]`
	mat := `"materials":{"m":{"E":1000,"nu":0.3,"alpha":1e-4,"rho":2}},`
	n, L := [3]int{4, 2, 2}, vec3{2, 1, 1}
	for _, typ := range solid3Names[1:] {
		r := solve(t, brickModel(t, "structural", typ, n, L, mat+iso+`,"loads":[{"boundary":"right","qx":7},{"boundary":"left","p":-7}]`))
		for i, v := range r.Nodes["sxx"] {
			near(t, typ+" traction sxx", v, 7, 1e-8)
			near(t, typ+" traction syy", r.Nodes["syy"][i], 0, 1e-8)
		}
		near(t, typ+" elongation", r.Summary.Max["ux"].Value, 7*2/1000.0, 1e-8)
		r = solve(t, brickModel(t, "structural", typ, n, L, mat+iso+`,"loads":[{"nodes":"all","dT":10}]`))
		for i, v := range r.Nodes["vonMises"] {
			near(t, typ+" free expansion", v, 0, 1e-8)
			near(t, typ+" free expansion ezz", r.Nodes["ezz"][i], 1e-3, 1e-8)
		}
		r = solve(t, brickModel(t, "structural", typ, n, L, mat+`"supports":[{"nodes":"bottom","fix":"fixed"}],"loads":[{"gravity":[0,0,-9.81]}]`))
		near(t, typ+" weight", r.Summary.Reactions["fz"], 2*9.81*2, 1e-9)
		for _, mass := range []string{"consistent", "lumped"} {
			m := solveDyn(t, brickModel(t, "structural", typ, n, L, mat+`"supports":[{"nodes":"bottom","fix":"fixed"}],
				"analysis":{"type":"modal","modes":3,"mass":"`+mass+`"}`))
			near(t, typ+" "+mass+" mass", m.TotalMass["x"], 4, 1e-9)
			if len(m.Modes) != 3 || !(m.Modes[0].Omega > 0) {
				t.Errorf("%s %s modes %v", typ, mass, m.Modes)
			}
		}
	}
}

// A slender cantilever: TETRA10 bends as Timoshenko's beam, and HEXA8 with its incompatible modes even with one element
// across its depth; without them it locks in shear; TETRA4 more still.
func TestSolid3Cantilever(t *testing.T) {
	P, I, A := 25000*0.04, 0.2*0.2*0.2*0.2/12, 0.04
	beam := P*8/(3*2e11*I) + P*2/(5.0/6*1e11*A)
	for _, c := range []struct {
		typ      string
		n        [3]int
		low, top float64
	}{{"TETRA10", [3]int{10, 2, 2}, 0.97, 1.0}, {"HEXA8", [3]int{10, 1, 1}, 0.98, 1.01}, {"HEXA8", [3]int{20, 2, 2}, 0.98, 1.01},
		{"HEXA8 compatible", [3]int{20, 2, 2}, 0.6, 0.9}, {"TETRA4", [3]int{20, 2, 2}, 0.2, 0.6},
		{"WEDGE6", [3]int{20, 2, 2}, 0.88, 0.95}, {"WEDGE6", [3]int{40, 4, 4}, 0.96, 1}, {"PYRA5", [3]int{20, 2, 2}, 0.78, 0.85}, {"PYRA5", [3]int{40, 4, 4}, 0.93, 1}} {
		typ, full := strings.CutSuffix(c.typ, " compatible")
		extra := ""
		if full {
			extra = `"properties":[{"elements":"all","incompatibleModes":false}],`
		}
		r := solve(t, brickModel(t, "structural", typ, c.n, vec3{2, 0.2, 0.2}, extra+`"materials":{"m":{"E":2e11,"nu":0}},
			"supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"boundary":"right","qz":-25000}]`))
		got := -r.Summary.Max["uz"].Value / beam
		t.Logf("%s %v: %.4f of the beam", c.typ, c.n, got)
		if got < c.low || got > c.top {
			t.Errorf("%s %v tip deflection %.4f of the beam, want %g…%g", c.typ, c.n, got, c.low, c.top)
		}
	}
}

// Its first frequency: TETRA10 as the beam's (Euler–Bernoulli with shear, consistent and lumped mass).
func TestSolid3Modal(t *testing.T) {
	L, h, E, rho := 2.0, 0.2, 2e11, 7850.0
	f1 := math.Pow(1.875104, 2) / (2 * math.Pi * L * L) * math.Sqrt(E*h*h/12/rho)
	for _, mass := range []string{"consistent", "lumped"} {
		r := solveDyn(t, brickModel(t, "structural", "TETRA10", [3]int{10, 2, 2}, vec3{L, h, h}, `"materials":{"m":{"E":2e11,"nu":0,"rho":7850}},
			"supports":[{"nodes":"left","fix":"fixed"}],"analysis":{"type":"modal","modes":2,"mass":"`+mass+`"}`))
		got := r.Modes[0].Omega / (2 * math.Pi) / f1
		t.Logf("%s: %.4f of the beam's", mass, got)
		if got < 0.97 || got > 1.02 {
			t.Errorf("%s first frequency %.4f of the beam's", mass, got)
		}
	}
}

// Conduction: a linear field through it, convection on a face, generation inside; the capacity.
func TestSolid3Thermal(t *testing.T) {
	n, L := [3]int{4, 2, 2}, vec3{2, 1, 1}
	for _, typ := range solid3Names[1:] {
		r := solve(t, brickModel(t, "thermal", typ, n, L, `"materials":{"m":{"k":5}},"temperatures":[{"nodes":"left","T":0},{"nodes":"right","T":100}]`))
		for i, q := range r.Nodes["qx"] {
			near(t, typ+" qx", q, -250, 1e-8)
			near(t, typ+" qz", r.Nodes["qz"][i], 0, 1e-8)
		}
		r = solve(t, brickModel(t, "thermal", typ, n, L, `"materials":{"m":{"k":5}},"temperatures":[{"nodes":"left","T":0}],
			"loads":[{"boundary":"right","h":5,"Tinf":100}]`))
		near(t, typ+" qx convection", r.Nodes["qx"][0], -100/0.6, 1e-8)
		r = solve(t, brickModel(t, "thermal", typ, n, L, `"materials":{"m":{"k":5}},"temperatures":[{"nodes":"left","T":0}],
			"loads":[{"elements":"all","qv":3}]`))
		near(t, typ+" heat", r.Summary.Reactions["Q"], -6, 1e-8)
		for _, mass := range []string{"consistent", "lumped"} {
			r := solveDyn(t, brickModel(t, "thermal", typ, [3]int{2, 2, 2}, L, `"materials":{"m":{"k":5,"rho":4,"c":0.5}},
				"loads":[{"elements":"all","qv":3}],"analysis":{"type":"thermalTransient","dt":0.1,"steps":10,"T0":1,"mass":"`+mass+`"},"output":{"fields":"last"}`))
			tol := 1e-9
			if typ == "PYRA5" && mass == "lumped" {
				tol = 1e-3 // (its apex takes 1/4 of the heat generated and a little more of the capacity)
			}
			if typ == "TETRA10" && mass == "lumped" {
				tol = 0.03 // (the corners of TETRA10 take a negative share of the heat generated, ∫N = −V/20, and none of the lumped capacity's)
			}
			for _, v := range r.Snapshots[0].Nodes["T"] {
				near(t, typ+" "+mass+" T", v, 1+3*1/(4*0.5), tol)
			}
		}
	}
}

// The pressure of a liquid on its faces: Archimedes' push on a block under water, and the push on the face of a dam
// with its line of action.
func TestSolid3Hydrostatic(t *testing.T) {
	for _, typ := range solid3Names[1:] {
		r := solve(t, brickModel(t, "structural", typ, [3]int{2, 2, 2}, vec3{1, 1, 1}, `"materials":{"m":{"E":3e10,"nu":0.2}},
			"supports":[{"nodes":"bottom","fix":"fixed"}],"loads":[{"boundary":"all","hydrostatic":{"level":3}}]`))
		near(t, typ+" Archimedes", r.Summary.Reactions["fz"], -9810, 1e-9)
		if fx := r.Summary.Reactions["fx"]; math.Abs(fx) > 1e-9*9810 {
			t.Errorf("%s sideways push %g", typ, fx)
		}
		level, want := 1.5, 9810*1.5*1.5/2*2
		nodes, _, head := brickMeshOf(t, typ, [3]int{2, 2, 4}, vec3{1, 2, 2})
		r = solve(t, head+fmt.Sprintf(`,"problem":"structural","materials":{"m":{"E":3e10,"nu":0.2}},
			"supports":[{"nodes":"bottom","fix":"fixed"}],"loads":[{"boundary":"left","hydrostatic":{"level":%g}}]}`, level))
		near(t, typ+" dam", r.Summary.Reactions["fx"], -want, 1e-9)
		moment := 0.0
		for n, fz := range r.Reactions["fz"] {
			i, _ := strconv.Atoi(n)
			moment += nodes[i][0] * fz
		}
		near(t, typ+" moment", moment, want*level/3, 1e-6)
	}
}

// Geometry nonlinear: a small load as the linear analysis; a pressure that follows the faces as one that does not
// under a small load; and the tangent of the following pressure against differences.
func TestSolid3Nonlinear(t *testing.T) {
	for _, typ := range solid3Names[1:] {
		load := `"supports":[{"nodes":"left","fix":"fixed"}],"materials":{"m":{"E":2e11,"nu":0.3}},"loads":[{"boundary":"right","qz":-2.5}%s]`
		lin := solve(t, brickModel(t, "structural", typ, [3]int{4, 1, 1}, vec3{2, 0.2, 0.2}, fmt.Sprintf(load, "")))
		nl := solve(t, brickModel(t, "structural", typ, [3]int{4, 1, 1}, vec3{2, 0.2, 0.2}, fmt.Sprintf(load, "")+`,"analysis":{"type":"static","geometry":"nonlinear"}`))
		near(t, typ+" small load", nl.Summary.Max["uz"].Value, lin.Summary.Max["uz"].Value, 1e-5)
		fol := solve(t, brickModel(t, "structural", typ, [3]int{4, 1, 1}, vec3{2, 0.2, 0.2}, fmt.Sprintf(load, `,{"boundary":"top","p":3,"follower":true}`)+
			`,"analysis":{"type":"static","geometry":"nonlinear"}`))
		fixed := solve(t, brickModel(t, "structural", typ, [3]int{4, 1, 1}, vec3{2, 0.2, 0.2}, fmt.Sprintf(load, `,{"boundary":"top","p":3}`)))
		near(t, typ+" follower", fol.Summary.Max["uz"].Value, fixed.Summary.Max["uz"].Value, 1e-4)
	}
	rng := rand.New(rand.NewPCG(3, 4))
	for _, nn := range []int{6, 4} {
		ft := faceType(nn)
		x, P, dP := make([]vec3, nn), make([]float64, nn), make([]vec3, nn)
		for i := range nn {
			xi, eta := ft.natural(i)
			x[i] = vec3{xi + 0.1*rng.Float64(), eta + 0.1*rng.Float64(), 0.2 * rng.Float64()}
			P[i] = 1 + rng.Float64()
			dP[i] = vec3{0, 0, -0.7}
		}
		nd := 3 * nn
		f, k := make([]float64, nd), make([]float64, nd*nd)
		facePressureN(x, P, dP, -1, f, k)
		h := 1e-6
		for b := range nn {
			for j := range 3 {
				fa, fb := make([]float64, nd), make([]float64, nd)
				xa, xb := append([]vec3{}, x...), append([]vec3{}, x...)
				Pa, Pb := append([]float64{}, P...), append([]float64{}, P...)
				xa[b][j] += h
				xb[b][j] -= h
				Pa[b] += h * dP[b][j]
				Pb[b] -= h * dP[b][j]
				facePressureN(xa, Pa, dP, -1, fa, nil)
				facePressureN(xb, Pb, dP, -1, fb, nil)
				for a := range nd {
					if d := (fa[a] - fb[a]) / (2 * h); math.Abs(d-k[a*nd+3*b+j]) > 1e-6*(1+math.Abs(d)) {
						t.Errorf("face of %d: k[%d][%d] = %g, differences %g", nn, a, 3*b+j, k[a*nd+3*b+j], d)
					}
				}
			}
		}
	}
}

// Buckling: a column of TETRA10 and of HEXA8 clamped at its foot, its first factor Euler's (π²EI/(4L²)); HEXA8 with
// one element across.
func TestSolid3Buckling(t *testing.T) {
	L, h, E := 2.0, 0.1, 2e11
	want := math.Pi * math.Pi * E * h * h * h * h / 12 / (4 * L * L)
	for _, c := range []struct {
		typ string
		n   [3]int
		tol float64
	}{{"TETRA10", [3]int{1, 1, 10}, 0.01}, {"HEXA8", [3]int{1, 1, 20}, 0.01}} {
		r := solve(t, brickModel(t, "structural", c.typ, c.n, vec3{h, h, L}, `"materials":{"m":{"E":2e11,"nu":0}},
			"supports":[{"nodes":"bottom","fix":"fixed"}],"loads":[{"boundary":"top","p":1e4}],"analysis":{"type":"buckling","modes":2}`))
		got := r.Buckling[0].Factor * 1e4 * h * h
		t.Logf("%s: %.5g (Euler %.5g)", c.typ, got, want)
		near(t, c.typ+" buckling", got, want, c.tol)
	}
}

// J2 plasticity: a bar pulled past its yield, exact.
func TestSolid3Plastic(t *testing.T) {
	E, nu, fy, H := 2e11, 0.3, 250e6, 2e9
	for _, typ := range solid3Names[1:] {
		r := solve(t, brickModel(t, "structural", typ, [3]int{4, 1, 1}, vec3{1, 0.1, 0.1}, fmt.Sprintf(`"materials":{"m":{"E":%g,"nu":%g}},
			"properties":[{"elements":"all","plasticity":{"fy":%g,"hardening":%g}}],
			"supports":[{"nodes":"left","fix":["ux"]},{"nodes":{"near":[0,0,0]},"fix":["uy","uz"]},{"nodes":{"near":[0,0.1,0]},"fix":["uz"]}],
			"loads":[{"boundary":"right","qx":%g}]`, E, nu, fy, H, 1.2*fy)))
		ep := 0.2 * fy / H
		near(t, typ+" elongation", r.Summary.Max["ux"].Value, 1.2*fy/E+ep, 1e-6)
		near(t, typ+" plastic strain", r.Plastic.MaxPlasticStrain, ep, 1e-6)
		if r.Plastic.YieldingPoints != r.Plastic.Points || r.Plastic.Points == 0 {
			t.Errorf("%s yielding %d of %d points", typ, r.Plastic.YieldingPoints, r.Plastic.Points)
		}
	}
}

// The viewer draws the outside of the block: its faces cut into triangles, and their edges.
func TestSolid3Viewer(t *testing.T) {
	for _, c := range []struct {
		typ       string
		triangles int
	}{{"HEXA8", 2 * 2 * (2*1 + 2*1 + 1*1)}, {"TETRA10", 4 * 2 * 2 * (2*1 + 2*1 + 1*1)}, {"TETRA4", 2 * 2 * (2*1 + 2*1 + 1*1)},
		{"WEDGE6", 2 * 2 * (2*1 + 2*1 + 1*1)}, {"PYRA5", 2 * 2 * (2*1 + 2*1 + 1*1)}} {
		m, err := ParseJSON([]byte(brickModel(t, "structural", c.typ, [3]int{2, 1, 1}, vec3{2, 1, 1}, `"materials":{"m":{"E":1000,"nu":0.3}},
			"supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"boundary":"right","p":1}]`)))
		if err != nil {
			t.Fatal(err)
		}
		if f := m.freeFaces(); len(f) != map[string]int{"HEXA8": 10, "TETRA10": 20, "TETRA4": 20, "WEDGE6": 14, "PYRA5": 10}[c.typ] {
			t.Errorf("%s free faces %d", c.typ, len(f))
		}
		err = buildViewer(context.Background(), m, Options{}, nil, func(x *viewerExporter, r *Result) error {
			got := 0
			for _, v := range x.meshes {
				if v.name == "fem_mesh" {
					got += len(v.vertices) / 3
				}
			}
			if got != c.triangles {
				t.Errorf("%s triangles %d, want %d", c.typ, got, c.triangles)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}

func TestSolid3Errors(t *testing.T) {
	for _, c := range []struct{ model, want string }{
		{`{"problem":"structural","elemType":"HEXA8","nodes":[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]],
			"elements":[[0,1,2,3,4,5,6,7]],"materials":{"m":{"E":1,"nu":0.3}},"supports":[{"nodes":"all","fix":"fixed"}]}`, ""},
		{`{"problem":"structural","elemType":"HEXA8","nodes":[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]],
			"elements":[[0,3,2,1,4,7,6,5]],"materials":{"m":{"E":1,"nu":0.3}},"supports":[{"nodes":"all","fix":"fixed"}]}`, "4 5 6 7 must be over 0 1 2 3"},
		{`{"problem":"structural","elemType":"TETRA10","nodes":[[0,0,0],[1,0,0],[0,1,0],[0,0,1],[0.9,0,0],[0.5,0.5,0],[0,0.5,0],[0,0,0.5],[0.5,0,0.5],[0,0.5,0.5]],
			"elements":[[0,1,2,3,4,5,6,7,8,9]],"materials":{"m":{"E":1,"nu":0.3}},"supports":[{"nodes":"all","fix":"fixed"}]}`, "middle nodes near the middle"},
		{`{"problem":"structural","mesh":{"rect":{"lx":1,"ly":1,"elemType":"HEXA8"}},"materials":{"m":{"E":1,"nu":0.3}},"supports":[{"nodes":"all","fix":"fixed"}]}`, "fem.Brick"},
		{`{"problem":"structural","mesh":{"brick":{"lx":1,"ly":1,"lz":1,"elemType":"QU04"}},"materials":{"m":{"E":1,"nu":0.3}},"supports":[{"nodes":"all","fix":"fixed"}]}`, "not a 3D element"},
	} {
		_, err := ParseJSON([]byte(c.model))
		switch {
		case c.want == "" && err != nil:
			t.Errorf("a good HEXA8: %v", err)
		case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
			t.Errorf("%v, want %q", err, c.want)
		}
	}
}

// A mesh as those that are imported, with bricks, pyramids, tetrahedra and wedges that meet on their faces: a brick, a cell of pyramids
// about a point off its centre, the last of them cut into two tetrahedra, and a cell of two wedges. Pulled, it has one
// stress, at small and large displacements; its mass is that of its volume; and the heat crosses it evenly.
func TestSolid3Mixed(t *testing.T) {
	var nodes []any
	for x := range 4 {
		for _, p := range [][2]float64{{0, 0}, {1, 0}, {1, 1}, {0, 1}} {
			nodes = append(nodes, []any{float64(x) + 0.2*p[1]*float64(x%3), p[0], p[1]})
		}
	}
	nodes = append(nodes, []any{1.6, 0.45, 0.6}) // 16
	cell := func(x int) []any {
		a, b := 4*x, 4*x+4
		return []any{a, a + 1, a + 2, a + 3, b, b + 1, b + 2, b + 3} // a face x = constant, seen from the other one
	}
	elems := []any{cell(0)}
	props := []any{dict{"elements": "all", "material": "m"}}
	add := func(typ string, at ...any) {
		props = append(props, dict{"elements": len(elems), "elemType": typ})
		elems = append(elems, at)
	}
	c := cell(1)
	faces := solid3Types["HEXA8"].faces
	for i, f := range faces {
		a := []any{c[f[3]], c[f[2]], c[f[1]], c[f[0]]}
		if i < 2 || i > 2 {
			add("PYRA5", a[0], a[1], a[2], a[3], 16)
			continue
		}
		add("TETRA4", a[0], a[1], a[2], 16)
		add("TETRA4", a[0], a[2], a[3], 16)
	}
	w := cell(2)
	add("WEDGE6", w[0], w[4], w[5], w[3], w[7], w[6]) // upright: they give the pyramid before them a quadrilateral
	add("WEDGE6", w[0], w[5], w[1], w[3], w[6], w[2])
	model := dict{"problem": "structural", "elemType": "HEXA8", "nodes": nodes, "elements": elems, "properties": props,
		"materials": dict{"m": dict{"E": 1000, "nu": 0.3, "rho": 2, "k": 5}},
		"supports":  []any{dict{"nodes": 0, "fix": "fixed"}, dict{"nodes": []any{1}, "fix": []any{"ux", "uz"}}, dict{"nodes": []any{2, 3}, "fix": []any{"ux"}}},
		"loads":     []any{dict{"boundary": dict{"x": 3}, "qx": 7}}}
	for _, geometry := range []string{"linear", "nonlinear"} {
		model["analysis"] = dict{"type": "static", "geometry": geometry}
		r := solveModel(t, model)
		for i, v := range r.Nodes["sxx"] {
			tol := 1e-9
			if geometry == "nonlinear" {
				tol = 0.005 // (the stress by the area now)
			}
			near(t, geometry+" sxx", v, 7, tol)
			if math.Abs(r.Nodes["vonMises"][i]-v) > tol*7 {
				t.Errorf("%s: von Mises %g at node %d", geometry, r.Nodes["vonMises"][i], i)
			}
		}
	}
	model["analysis"] = dict{"type": "modal", "modes": 3}
	near(t, "mass", solveModel(t, model).TotalMass["x"], 2*3, 1e-9)
	delete(model, "analysis")
	delete(model, "supports")
	delete(model, "loads")
	model["problem"], model["temperatures"] = "thermal", []any{dict{"nodes": dict{"x": 0}, "T": 30}, dict{"nodes": dict{"x": 3}, "T": 0}}
	for i, v := range solveModel(t, model).Nodes["T"] {
		near(t, "T", v+1, 31-10*nodes[i].([]any)[0].(float64), 1e-9)
	}
}
