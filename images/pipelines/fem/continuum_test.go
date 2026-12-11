package fem

import (
	"fmt"
	"math"
	"math/rand"
	"strings"
	"testing"
)

// tetraBox is a box of lx·ly·lz in nx·ny·nz cubes of six tetrahedra each (Kuhn's: they all share the diagonal from
// the lowest corner of the cube to the highest, so the faces match), with its node numbers by grid position.
func tetraBox(lx, ly, lz float64, nx, ny, nz int) (nodes []vec3, elems [][]int, at func(i, j, k int) int) {
	at = func(i, j, k int) int { return (k*(ny+1)+j)*(nx+1) + i }
	for k := 0; k <= nz; k++ {
		for j := 0; j <= ny; j++ {
			for i := 0; i <= nx; i++ {
				nodes = append(nodes, vec3{lx * float64(i) / float64(nx), ly * float64(j) / float64(ny), lz * float64(k) / float64(nz)})
			}
		}
	}
	perms := [][3]int{{0, 1, 2}, {0, 2, 1}, {1, 0, 2}, {1, 2, 0}, {2, 0, 1}, {2, 1, 0}}
	for k := range nz {
		for j := range ny {
			for i := range nx {
				for _, pm := range perms {
					c := [3]int{i, j, k}
					tet := []int{at(c[0], c[1], c[2])}
					for _, a := range pm[:2] {
						c[a]++
						tet = append(tet, at(c[0], c[1], c[2]))
					}
					tet = append(tet, at(i+1, j+1, k+1))
					a, b, d := nodes[tet[1]].sub(nodes[tet[0]]), nodes[tet[2]].sub(nodes[tet[0]]), nodes[tet[3]].sub(nodes[tet[0]])
					if a.dot(b.cross(d)) < 0 {
						tet[1], tet[2] = tet[2], tet[1]
					}
					elems = append(elems, tet)
				}
			}
		}
	}
	return nodes, elems, at
}

func coords3(nodes []vec3) string {
	var out []string
	for _, x := range nodes {
		out = append(out, fmt.Sprintf("[%.15g,%.15g,%.15g]", x[0], x[1], x[2]))
	}
	return "[" + strings.Join(out, ",") + "]"
}

// The tangent of every element of the continuum against the differences of its forces, after a large rotation and a
// strain of some per cent: exact, as the formulation is.
func TestContinuumTangent(t *testing.T) {
	models := map[string]string{
		"TETRA4": `{"problem":"structural","elemType":"TETRA4","nodes":[[0,0,0],[1,0.1,0],[0.2,0.9,0.1],[0.1,0.2,1.1]],"elements":[[0,1,2,3]],
			"materials":{"m":{"E":1e3,"nu":0.3,"alpha":1e-3}},"supports":[{"nodes":0,"fix":"pinned"}],"loads":[{"nodes":"all","dT":20}],` + nonlinearPlain + `}`,
	}
	for _, typ := range []string{"TR03", "TR06", "QU04", "QU08", "QU09"} {
		for _, plane := range []string{"planeStress", "planeStrain"} {
			models[typ+" "+plane] = fmt.Sprintf(`{"problem":"structural","planeType":"%s","mesh":{"rect":{"lx":1.2,"ly":0.8,"nx":1,"ny":1,"elemType":"%s"}},
			"materials":{"m":{"E":1e3,"nu":0.3,"alpha":1e-3}},"sections":{"s":{"t":0.1}},"supports":[{"nodes":"left","fix":"pinned"}],
			"loads":[{"nodes":"all","dT":20}],%s}`, plane, typ, nonlinearPlain)
		}
	}
	rng := rand.New(rand.NewSource(3))
	for name, text := range models {
		p := corotProblem(t, text)
		e := p.solids[0]
		rot := expRot(vec3{0, 0, 0.9})
		if e.dim == 3 {
			rot = expRot(vec3{0.5, -0.8, 0.6})
		}
		for n, x := range p.x0 {
			y := rot.vec(x)
			for c := range e.dim {
				p.u[6*n+c] = y[c] - x[c] + 0.05*rng.NormFloat64()
			}
		}
		m := len(e.dofs)
		k := make([]float64, m*m)
		p.solid(e, 0.7, k)
		const h = 1e-6
		worst, size := 0.0, 0.0
		for j, d := range e.dofs {
			u0 := p.u[d]
			p.u[d] = u0 + h
			fp := p.solid(e, 0.7, nil)
			p.u[d] = u0 - h
			fm := p.solid(e, 0.7, nil)
			p.u[d] = u0
			for i := range m {
				worst = math.Max(worst, math.Abs((fp[i]-fm[i])/(2*h)-k[i*m+j]))
				size = math.Max(size, math.Abs(k[i*m+j]))
			}
		}
		if worst > 1e-6*size {
			t.Errorf("%s: the tangent is off by %g (of %g)", name, worst, size)
		}
	}
}

// A strip stretched to 1.2 times its length (ν = 0): S = E·(λ² − 1)/2, Cauchy's σ = λ·S (the section keeps its area),
// the force on it λ·S·A. In plane stress with each 2D element, and in a box of tetrahedra.
func TestContinuumStretch(t *testing.T) {
	const E, stretch = 1000.0, 1.2
	S := E * (stretch*stretch - 1) / 2
	for _, typ := range []string{"TR03", "TR06", "QU04", "QU08", "QU09"} {
		r := solve(t, fmt.Sprintf(`{"problem":"structural","mesh":{"rect":{"lx":2,"ly":0.5,"nx":4,"ny":2,"elemType":"%s"}},
			"materials":{"m":{"E":%g,"nu":0}},"sections":{"s":{"t":0.1}},
			"supports":[{"nodes":"left","fix":["ux"]},{"nodes":"bl","fix":["uy"]},{"nodes":"right","fix":{"ux":0.4}}],%s}`, typ, E, nonlinearPlain))
		for _, v := range r.Nodes["sxx"] {
			near(t, typ+" sxx", v, stretch*S, 1e-9)
		}
		for _, v := range r.Nodes["exx"] {
			near(t, typ+" exx", v, (stretch*stretch-1)/2, 1e-9)
		}
		if f := r.Summary.Reactions["fx"]; math.Abs(f) > 1e-9*stretch*S*0.05 { // both ends held: they balance
			t.Errorf("%s: the reactions add up to %g", typ, f)
		}
		right := 0.0
		for n, v := range r.Reactions["fx"] {
			var i int
			fmt.Sscan(n, &i)
			if r.Nodes["ux"][i] > 0.2 {
				right += v
			}
		}
		near(t, typ+" pull", right, stretch*S*0.5*0.1, 1e-9)
	}
	nodes, elems, at := tetraBox(2, 0.5, 0.5, 4, 1, 1)
	var left, right, base []int
	for k := 0; k <= 1; k++ {
		for j := 0; j <= 1; j++ {
			left, right = append(left, at(0, j, k)), append(right, at(4, j, k))
		}
	}
	base = []int{at(0, 0, 0)}
	r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"TETRA4","nodes":%s,"elements":%s,"materials":{"m":{"E":%g,"nu":0}},
		"supports":[{"nodes":%s,"fix":["ux"]},{"nodes":%s,"fix":["uy","uz"]},{"nodes":%d,"fix":["uz"]},{"nodes":%s,"fix":{"ux":0.4}}],%s}`,
		coords3(nodes), js(elems), E, js(left), js(base), at(0, 1, 0), js(right), nonlinearPlain))
	for _, v := range r.Nodes["sxx"] {
		near(t, "TETRA4 sxx", v, stretch*S, 1e-9)
	}
	for _, v := range r.Nodes["syy"] {
		near(t, "TETRA4 syy", v, 0, 1e-9)
	}
}

// A rigid motion strains nothing: a strip of QU08 and a box of tetrahedra whose left side is turned by 60° (and moved)
// as a rigid body follow it with no stresses.
func TestContinuumRigid(t *testing.T) {
	R := expRot(vec3{0, 0, math.Pi / 3})
	moved := func(x vec3) vec3 { return R.vec(x).add(vec3{0.3, -0.2, 0}).sub(x) }
	m, err := ParseJSON([]byte(`{"problem":"structural","mesh":{"rect":{"lx":2,"ly":0.5,"nx":4,"ny":2,"elemType":"QU08"}},
		"materials":{"m":{"E":1000,"nu":0.3}},"sections":{"s":{"t":0.1}},"supports":[{"nodes":"left","fix":"pinned"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	var sup []string
	for i, x := range m.Nodes {
		if x[0] < 1e-9 {
			d := moved(x)
			sup = append(sup, fmt.Sprintf(`{"nodes":%d,"fix":{"ux":%.15g,"uy":%.15g}}`, i, d[0], d[1]))
		}
	}
	r := solve(t, fmt.Sprintf(`{"problem":"structural","mesh":{"rect":{"lx":2,"ly":0.5,"nx":4,"ny":2,"elemType":"QU08"}},
		"materials":{"m":{"E":1000,"nu":0.3}},"sections":{"s":{"t":0.1}},"supports":[%s],
		"analysis":{"type":"static","geometry":"nonlinear","increments":4,"tolerance":1e-12}}`, strings.Join(sup, ",")))
	rigid := func(what string, nodes []vec3, r *Result, names []string) {
		for i, x := range nodes {
			d := moved(x)
			for c, name := range []string{"ux", "uy", "uz"}[:len(names)] {
				if math.Abs(r.Nodes[name][i]-d[c]) > 1e-9 {
					t.Errorf("%s: node %d %s = %g, want %g", what, i, name, r.Nodes[name][i], d[c])
				}
			}
			for _, s := range names {
				if v := r.Nodes[s][i]; math.Abs(v) > 1e-7 {
					t.Fatalf("%s: node %d %s = %g", what, i, s, v)
				}
			}
		}
	}
	rigid("QU08", m.Nodes, r, []string{"sxx", "syy"})
	nodes, elems, _ := tetraBox(2, 0.5, 0.5, 3, 1, 1)
	sup = sup[:0]
	for i, x := range nodes {
		if x[0] < 1e-9 {
			d := moved(x)
			sup = append(sup, fmt.Sprintf(`{"nodes":%d,"fix":{"ux":%.15g,"uy":%.15g,"uz":%.15g}}`, i, d[0], d[1], d[2]))
		}
	}
	r = solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"TETRA4","nodes":%s,"elements":%s,"materials":{"m":{"E":1000,"nu":0.3}},
		"supports":[%s],"analysis":{"type":"static","geometry":"nonlinear","increments":4,"tolerance":1e-12}}`, coords3(nodes), js(elems), strings.Join(sup, ",")))
	rigid("TETRA4", nodes, r, []string{"sxx", "syy", "szz"})
}

// The elastica of a slender cantilever of QU08 in plane stress (L/h = 20, ν = 0) under a load at its end that keeps
// its direction, Mattiasson's k = P·L²/EI = 2: the end's deflection 0.49346·L and shortening 0.16064·L (the shear
// deformation adds a little).
func TestContinuumCantilever(t *testing.T) {
	const L, h, E = 10.0, 0.5, 1.2e6
	ei := E * 1 * h * h * h / 12
	P := 2 * ei / (L * L)
	m, err := ParseJSON([]byte(`{"problem":"structural","mesh":{"rect":{"lx":10,"ly":0.5,"nx":40,"ny":2,"elemType":"QU08"}},
		"materials":{"m":{"E":1.2e6,"nu":0}},"sections":{"s":{"t":1}},"supports":[{"nodes":"left","fix":"pinned"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	// the load on the end side, as the consistent loads of its two quadratic sides: 1/6, 4/6, 1/6 of each half
	var tip []int
	for i, x := range m.Nodes {
		if x[0] > L-1e-9 {
			tip = append(tip, i)
		}
	}
	w := []float64{1, 4, 2, 4, 1}
	var loads []string
	for i, n := range tip {
		loads = append(loads, fmt.Sprintf(`{"nodes":%d,"fy":%g}`, n, -P*w[i]/12))
	}
	r := solve(t, fmt.Sprintf(`{"problem":"structural","mesh":{"rect":{"lx":10,"ly":0.5,"nx":40,"ny":2,"elemType":"QU08"}},
		"materials":{"m":{"E":1.2e6,"nu":0}},"sections":{"s":{"t":1}},"supports":[{"nodes":"left","fix":"pinned"}],"loads":[%s],
		"analysis":{"type":"static","geometry":"nonlinear","increments":4}}`, strings.Join(loads, ",")))
	mid := tip[2]
	t.Logf("v/L %.5f u/L %.5f, %+v", -r.Nodes["uy"][mid]/L, -r.Nodes["ux"][mid]/L, r.Convergence)
	near(t, "v", -r.Nodes["uy"][mid]/L, 0.49346, 4e-3)
	near(t, "u", -r.Nodes["ux"][mid]/L, 0.16064, 6e-3)
	near(t, "reaction", r.Summary.Reactions["fy"], P, 1e-8)
}

// Under small loads the nonlinear analysis is the linear one, for every element of the continuum, with a change of
// temperature.
func TestContinuumSmall(t *testing.T) {
	models := map[string]string{}
	for _, typ := range []string{"TR03", "TR06", "QU04", "QU08", "QU09"} {
		for _, plane := range []string{"planeStress", "planeStrain"} {
			models[typ+" "+plane] = fmt.Sprintf(`{"problem":"structural","planeType":"%s","mesh":{"rect":{"lx":2,"ly":0.5,"nx":4,"ny":2,"elemType":"%s"}},
			"materials":{"m":{"E":2e8,"nu":0.3,"alpha":1e-5}},"sections":{"s":{"t":0.1}},"supports":[{"nodes":"left","fix":"pinned"}],
			"loads":[{"nodes":"tr","fx":0.002,"fy":-0.003},{"nodes":"all","dT":0.01}],%%s}`, plane, typ)
		}
	}
	nodes, elems, at := tetraBox(2, 0.5, 0.5, 4, 1, 1)
	var left []int
	for k := 0; k <= 1; k++ {
		for j := 0; j <= 1; j++ {
			left = append(left, at(0, j, k))
		}
	}
	models["TETRA4"] = fmt.Sprintf(`{"problem":"structural","elemType":"TETRA4","nodes":%s,"elements":%s,"materials":{"m":{"E":2e8,"nu":0.3,"alpha":1e-5}},
		"supports":[{"nodes":%s,"fix":"pinned"}],"loads":[{"nodes":%d,"fx":0.002,"fy":-0.003,"fz":0.001},{"nodes":"all","dT":0.01}],%%s}`,
		coords3(nodes), js(elems), js(left), at(4, 1, 1))
	for name, text := range models {
		lin := solve(t, fmt.Sprintf(text, `"analysis":{"type":"static"}`))
		nl := solve(t, fmt.Sprintf(text, nonlinearPlain))
		for _, set := range [][]string{{"ux", "uy", "uz"}, {"sxx", "syy", "sxy", "szz"}} {
			most := 0.0
			for _, f := range set {
				for _, v := range lin.Nodes[f] {
					most = math.Max(most, math.Abs(v))
				}
			}
			for _, f := range set {
				for i, v := range lin.Nodes[f] {
					if math.Abs(nl.Nodes[f][i]-v) > 1e-4*most {
						t.Errorf("%s: node %d %s = %g, linear %g", name, i, f, nl.Nodes[f][i], v)
					}
				}
			}
		}
		if !nl.Convergence.Converged || nl.Summary.Equilibrium > 1e-6 {
			t.Errorf("%s: %+v, equilibrium %g", name, nl.Convergence, nl.Summary.Equilibrium)
		}
	}
}
