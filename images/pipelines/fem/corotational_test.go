package fem

import (
	"context"
	"fmt"
	"math"
	"math/rand"
	"strings"
	"testing"
)

func TestRotationHelpers(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	random := func(size float64) vec3 {
		v := vec3{rng.NormFloat64(), rng.NormFloat64(), rng.NormFloat64()}
		return v.scale(size / v.norm())
	}
	for _, size := range []float64{1e-9, 0.01, 0.049, 0.051, 0.3, 1, 2.5, 3.1} {
		th := random(size)
		got := logRot(expRot(th))
		if d := got.sub(th).norm(); d > 1e-12*math.Max(1, size) {
			t.Errorf("|θ| = %g: log(exp θ) is %v off", size, d)
		}
		// H turns a spin into the variation of θ; L is the derivative of Hᵀ·m
		const h = 1e-6
		w, m := random(1), random(1)
		fd := logRot(expRot(w.scale(h)).mul(expRot(th))).sub(logRot(expRot(w.scale(-h)).mul(expRot(th)))).scale(1 / (2 * h))
		if d := fd.sub(hRot(th).vec(w)).norm(); d > 1e-7 {
			t.Errorf("|θ| = %g: H is %g off", size, d)
		}
		if size < 1e-6 {
			continue
		}
		l := lRot(th, m)
		for j := range 3 {
			var e vec3
			e[j] = h
			col := hRot(th.add(e)).t().vec(m).sub(hRot(th.sub(e)).t().vec(m)).scale(1 / (2 * h))
			for i := range 3 {
				if d := math.Abs(col[i] - l[i][j]); d > 1e-7 {
					t.Errorf("|θ| = %g: L[%d][%d] is %g off", size, i, j, d)
				}
			}
		}
	}
}

// corotProblem builds the nonlinear problem of a model without solving it.
func corotProblem(t *testing.T, text string) *geoProblem {
	t.Helper()
	m, err := ParseJSON([]byte(text))
	if err != nil {
		t.Fatal(err)
	}
	s := newSystem(m)
	if err := s.number(context.Background(), Options{}); err != nil {
		t.Fatal(err)
	}
	s.staticRHS()
	return s.newGeoProblem()
}

// The tangent of the co-rotational elements against the differences of their forces, varying the translations and
// composing the rotations with small spins: after a large rigid motion with a small deformation, it is the derivative
// of the forces (made symmetric).
func TestCorotTangent(t *testing.T) {
	text := `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0.8,0.5,0.3],[1.2,-0.4,0.6],[0.3,0.9,1.1]],
	"elements":[[0,1],[1,2,3]],
	"materials":{"m":{"E":1e3,"nu":0.3,"alpha":1e-3}},"sections":{"s":{"A":0.02,"Iy":3e-5,"Iz":2e-5,"J":4e-5,"hy":0.1,"hz":0.1},"t":{"t":0.05}},
	"properties":[{"elements":0,"material":"m","section":"s"},{"elements":1,"elemType":"SHELL3D","material":"m","section":"t"}],"supports":[{"nodes":0,"fix":"fixed"}],
	"loads":[{"elements":"all","dT":20}],` + nonlinearPlain + `}`
	p := corotProblem(t, text)
	rng := rand.New(rand.NewSource(2))
	for _, strain := range []float64{1e-3, 2e-2} {
		// a rigid motion and a small deformation of every node
		rigid := expRot(vec3{0.7, -1.1, 0.4})
		shift := vec3{0.3, -0.2, 0.5}
		for n := range p.x0 {
			x := rigid.vec(p.x0[n]).add(shift)
			for c := range 3 {
				p.u[6*n+c] = x[c] - p.x0[n][c] + strain*rng.NormFloat64()
			}
			p.rot[n] = expRot(vec3{rng.NormFloat64(), rng.NormFloat64(), rng.NormFloat64()}.scale(strain)).mul(rigid)
		}
		for _, c := range p.corots {
			m := c.size()
			k := make([]float64, m*m)
			p.corot(c, 0.7, k)
			dofs := corotDofs(c)
			const h = 1e-6
			worst, size := 0.0, 0.0
			fd := make([]float64, m*m)
			for j, d := range dofs {
				var f [2][]float64
				for side, sg := range []float64{1, -1} {
					u0, r0 := p.u[d], p.rot[d/6]
					if d%6 < 3 {
						p.u[d] += sg * h
					} else {
						var w vec3
						w[d%6-3] = sg * h
						p.rot[d/6] = expRot(w).mul(r0)
					}
					f[side] = p.corot(c, 0.7, nil)
					p.u[d], p.rot[d/6] = u0, r0
				}
				for i := range m {
					fd[i*m+j] = (f[0][i] - f[1][i]) / (2 * h)
				}
			}
			for i := range m {
				for j := range m {
					sym := (fd[i*m+j] + fd[j*m+i]) / 2
					worst = math.Max(worst, math.Abs(sym-k[i*m+j]))
					size = math.Max(size, math.Abs(k[i*m+j]))
				}
			}
			t.Logf("%s, strain %g: tangent off by %.2e of %.2e", c.el.typ.name, strain, worst, size)
			if worst > 50*strain*strain*size { // what the paper neglects (the variation of G) is of second order
				t.Errorf("%s, strain %g: the tangent is off by %g (of %g)", c.el.typ.name, strain, worst, size)
			}
		}
	}
}

const nonlinearPlain = `"analysis":{"type":"static","geometry":"nonlinear"}`

// Bathe and Bolourchi's 45° bend: a cantilever arc of radius 100 in the x–y plane, unit square section, under a load
// of 600 normal to its plane at its tip. The tip moves to about (47.2, 15.8, 53.4) (Simo and Vu-Quoc: 47.23, 15.79,
// 53.37; Cardona and Géradin: 47.31, 15.82, 53.32; Crisfield: 47.00, 15.66, 53.50).
func TestCorotBend45(t *testing.T) {
	var nodes [][3]float64
	var elems [][2]int
	const n = 8
	for i := 0; i <= n; i++ {
		a := math.Pi / 4 * float64(i) / n
		nodes = append(nodes, [3]float64{100 * math.Sin(a), 100 * (1 - math.Cos(a)), 0})
		if i > 0 {
			elems = append(elems, [2]int{i - 1, i})
		}
	}
	r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":%s,"elements":%s,
		"materials":{"m":{"E":1e7,"nu":0}},"sections":{"s":{"A":1,"Iy":%g,"Iz":%g,"J":%g,"hy":1,"hz":1}},
		"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":%d,"fz":600}],
		"analysis":{"type":"static","geometry":"nonlinear","frameDivisions":1,"increments":6}}`, js(nodes), js(elems), 1.0/12, 1.0/12, 1.0/6, n))
	tip := vec3{nodes[n][0] + r.Nodes["ux"][n], nodes[n][1] + r.Nodes["uy"][n], r.Nodes["uz"][n]}
	t.Logf("tip %v, %+v", tip, r.Convergence)
	for c, want := range []float64{47.2, 15.8, 53.4} {
		near(t, fmt.Sprintf("tip %d", c), tip[c], want, 0.01)
	}
}

// A cantilever bent by a moment about an axis of its section becomes an arc of radius EI/M, in any orientation: a
// FRAME3D along a skew line, and a strip of SHELL3D (ν = 0). Half a turn and a whole one.
func TestCorotRollUp(t *testing.T) {
	ax := [3]vec3{vec3{2, 1, 2}.scale(1.0 / 3), vec3{-2, 2, 1}.scale(1.0 / 3), vec3{-1, -2, 2}.scale(1.0 / 3)}
	at := func(x, y float64) vec3 { return ax[0].scale(x).add(ax[1].scale(y)) }
	const L, EI = 12.0, 100.0
	for _, turns := range []float64{0.5, 1} {
		M := 2 * math.Pi * EI / L * turns
		R := EI / M
		th := 2 * math.Pi * turns
		end := at(R*math.Sin(th), 0).add(ax[2].scale(R * (1 - math.Cos(th)))) // bent towards local +z
		// the frame: local y along ax[1], bending about it (Iy) towards +z needs a moment −M about ax[1]
		mv := ax[1].scale(-M)
		r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[%s,%s],"elements":[[0,1]],
			"materials":{"m":{"E":1.2e6,"nu":0}},"sections":{"s":{"A":0.1,"Iy":%g,"Iz":%g,"J":%g,"hy":0.1,"hz":0.1}},
			"properties":[{"elements":0,"orientation":%s}],"supports":[{"nodes":0,"fix":"fixed"}],
			"loads":[{"nodes":1,"mx":%g,"my":%g,"mz":%g}],"analysis":{"type":"static","geometry":"nonlinear","frameDivisions":16,"increments":%d}}`,
			js(at(0, 0)), js(at(L, 0)), EI/1.2e6, EI/1.2e6, 2*EI/1.2e6, js(ax[1]), mv[0], mv[1], mv[2], int(10*turns)))
		got := at(L, 0).add(vec3{r.Nodes["ux"][1], r.Nodes["uy"][1], r.Nodes["uz"][1]})
		t.Logf("frame %g turns: %+v", turns, r.Convergence)
		if d := got.sub(end).norm(); d > 2e-3*L {
			t.Errorf("frame, %g turns: the end is %g from the arc's", turns, d)
		}
		for _, v := range r.Elements.My[0] {
			near(t, "frame My", v, -M, 1e-6)
		}
		// the strip: width 1, thickness 0.1, clamped at x = 0, half the moment on each node of its free side
		g := grid(24, 1, false, func(u, v float64) vec3 { return at(L*u, v) })
		var clamp, tip []int
		for i, q := range g.nodes {
			if x := q.dot(ax[0]); x < 1e-9 {
				clamp = append(clamp, i)
			} else if x > L-1e-9 {
				tip = append(tip, i)
			}
		}
		h := mv.scale(0.5)
		rest := fmt.Sprintf(`"properties":[{"elements":"all","orientation":%s}],"supports":[{"nodes":%s,"fix":"fixed"}],"loads":[{"nodes":%s,"mx":%g,"my":%g,"mz":%g}],
			"analysis":{"type":"static","geometry":"nonlinear","increments":%d}`, js(ax[0]), js(clamp), js(tip), h[0], h[1], h[2], int(10*turns))
		r = solve(t, g.model(1.2e6, 0, 0.1, rest))
		t.Logf("shell %g turns: %+v", turns, r.Convergence)
		for _, i := range tip {
			want := end.add(ax[1].scale(g.nodes[i].dot(ax[1])))
			got := g.nodes[i].add(vec3{r.Nodes["ux"][i], r.Nodes["uy"][i], r.Nodes["uz"][i]})
			if d := got.sub(want).norm(); d > 2e-3*L {
				t.Errorf("shell, %g turns: node %d is %g from the arc's", turns, i, d)
			}
		}
		for k := range g.elems {
			near(t, "shell Mx", r.Shells.Mx[k][3], -M, 1e-3) // tension below: it curls up
			if v := r.Shells.My[k][3]; math.Abs(v) > 1e-3*M {
				t.Errorf("shell My = %g", v)
			}
		}
	}
}

// A rigid motion strains nothing: a frame and a strip of shells whose clamped side is turned (and moved) as a rigid
// body by a prescribed rotation of 120° about a skew axis follow it with no forces.
func TestCorotRigid(t *testing.T) {
	axis := vec3{1, 2, 2}.scale(1.0 / 3)
	theta := axis.scale(2 * math.Pi / 3)
	R := expRot(theta)
	fix := func(nodes []vec3, at []int) string {
		var out []string
		for _, i := range at {
			d := R.vec(nodes[i]).sub(nodes[i])
			out = append(out, fmt.Sprintf(`{"nodes":%d,"fix":{"ux":%.15g,"uy":%.15g,"uz":%.15g,"rx":%.15g,"ry":%.15g,"rz":%.15g}}`,
				i, d[0], d[1], d[2], theta[0], theta[1], theta[2]))
		}
		return "[" + strings.Join(out, ",") + "]"
	}
	check := func(what string, nodes []vec3, r *Result) {
		for i, x := range nodes {
			want := R.vec(x).sub(x)
			for c, name := range dofNames[:3] {
				if d := math.Abs(r.Nodes[name][i] - want[c]); d > 1e-9 {
					t.Errorf("%s: node %d %s = %g, want %g", what, i, name, r.Nodes[name][i], want[c])
				}
			}
			got := vec3{r.Nodes["rx"][i], r.Nodes["ry"][i], r.Nodes["rz"][i]}
			if d := got.sub(theta).norm(); d > 1e-9 {
				t.Errorf("%s: node %d turned %v, want %v", what, i, got, theta)
			}
		}
		if !r.Convergence.Converged {
			t.Errorf("%s: %+v", what, r.Convergence)
		}
	}
	frame := []vec3{{0.2, 0.1, 0}, {2, 1, 0.5}}
	r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":%s,"elements":[[0,1]],
		"materials":{"m":{"E":1e4,"nu":0.3}},"sections":{"s":{"A":0.1,"Iy":1e-3,"Iz":2e-3,"J":1e-3,"hy":0.1,"hz":0.1}},
		"supports":%s,%s}`, js(frame), fix(frame, []int{0}), `"analysis":{"type":"static","geometry":"nonlinear","increments":4,"tolerance":1e-13}`))
	check("frame", frame, r)
	for _, f := range []string{"N", "Vy", "Vz", "T", "My", "Mz"} {
		if e := r.Elements.Extremes[0][f]; math.Max(math.Abs(e.Max), math.Abs(e.Min)) > 1e-8 {
			t.Errorf("frame: %s %+v", f, e)
		}
	}
	g := grid(6, 2, true, func(u, v float64) vec3 { return vec3{3 * u, v, 0.3 * u * v} })
	var clamp []int
	for i, q := range g.nodes {
		if q[0] < 1e-9 {
			clamp = append(clamp, i)
		}
	}
	r = solve(t, g.model(1e4, 0.3, 0.05, fmt.Sprintf(`"supports":%s,"analysis":{"type":"static","geometry":"nonlinear","increments":4,"tolerance":1e-13}`, fix(g.nodes, clamp))))
	check("shell", g.nodes, r)
	for k := range g.elems {
		for _, list := range [][][]float64{r.Shells.Nx, r.Shells.Ny, r.Shells.Nxy, r.Shells.Mx, r.Shells.My, r.Shells.Mxy} {
			for _, v := range list[k] {
				if math.Abs(v) > 1e-8 {
					t.Fatalf("shell %d: a force %g", k, v)
				}
			}
		}
	}
	// a prescribed rotation on a node whose other rotations are free is not taken
	_, err := SolveJSON(context.Background(), []byte(fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":%s,"elements":[[0,1]],
		"materials":{"m":{"E":1e4,"nu":0.3}},"sections":{"s":{"A":0.1,"Iy":1e-3,"Iz":2e-3,"J":1e-3,"hy":0.1,"hz":0.1}},
		"supports":[{"nodes":0,"fix":{"ux":0,"uy":0,"uz":0,"rx":0.1}}],%s}`, js(frame), nonlinearPlain)), Options{})
	if err == nil || !strings.Contains(err.Error(), "three rotations") {
		t.Errorf("a partly prescribed rotation: %v", err)
	}
}

// Under small loads the nonlinear analysis is the linear one (the plate's are smaller: its membrane forces from the
// stretch of its deflection grow as (w/t)²): a FRAME3D portal and a folded plate of SHELL3D, with
// loads in every direction, moments and a change of temperature.
func TestCorotSmall(t *testing.T) {
	frame := `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,3],[4,1,3],[4,1,0]],"elements":[[0,1],[1,2],[2,3]],
		"materials":{"m":{"E":2e8,"nu":0.3,"alpha":1e-5}},"sections":{"s":{"A":0.01,"Iy":8e-5,"Iz":3e-5,"J":2e-5,"hy":0.2,"hz":0.1}},
		"supports":[{"nodes":[0,3],"fix":"fixed"}],
		"loads":[{"nodes":1,"fx":0.003,"fy":-0.002,"mz":0.001},{"nodes":2,"fz":-0.005,"mx":0.0005},{"elements":1,"qz":-0.002},{"elements":2,"dT":0.005,"dTy":0.002}],%s}`
	g := grid(4, 3, false, func(u, v float64) vec3 {
		if u <= 0.5 {
			return vec3{2 * u, 2 * v, 0}
		}
		return vec3{1, 2 * v, 2*u - 1}
	})
	var clamp []int
	for i, q := range g.nodes {
		if q[0] < 1e-9 {
			clamp = append(clamp, i)
		}
	}
	shell := g.model(2e8, 0.3, 0.01, fmt.Sprintf(`"supports":[{"nodes":%s,"fix":"fixed"}],
		"loads":[{"nodes":%d,"fx":0.0002,"fy":0.0001,"fz":-0.0003,"my":0.00002},{"elements":"all","p":-0.00005},{"elements":[0,1],"dT":0.0005,"dTz":0.0002}],%%s`, js(clamp), len(g.nodes)-1))
	for name, text := range map[string]string{"frame": frame, "shell": shell} {
		lin := solve(t, fmt.Sprintf(text, `"analysis":{"type":"static"}`))
		nl := solve(t, fmt.Sprintf(text, nonlinearPlain))
		t.Logf("%s: %+v %v", name, nl.Convergence, nl.Warnings)
		big := 0.0
		for _, name := range dofNames {
			for _, v := range lin.Nodes[name] {
				big = math.Max(big, math.Abs(v))
			}
		}
		for _, d := range dofNames {
			for i, v := range lin.Nodes[d] {
				if math.Abs(nl.Nodes[d][i]-v) > 1e-4*big {
					t.Errorf("%s: node %d %s = %g, linear %g", name, i, d, nl.Nodes[d][i], v)
				}
			}
		}
		for f, at := range lin.Reactions {
			most := 0.0
			for _, v := range at {
				most = math.Max(most, math.Abs(v))
			}
			for n, v := range at {
				if math.Abs(nl.Reactions[f][n]-v) > 5e-3*most { // the plate's in-plane ones are small: (w/t)² shows
					t.Errorf("%s: reaction %s %s = %g, linear %g", name, f, n, nl.Reactions[f][n], v)
				}
			}
		}
		if name == "frame" {
			for _, f := range []string{"N", "My", "Mz", "T"} {
				near(t, name+" "+f+" max", nl.Elements.Extremes[1][f].Max, lin.Elements.Extremes[1][f].Max, 1e-3)
			}
		} else {
			for c, list := range [][][]float64{nl.Shells.Nx, nl.Shells.Nxy, nl.Shells.Mx, nl.Shells.My} {
				want := [][][]float64{lin.Shells.Nx, lin.Shells.Nxy, lin.Shells.Mx, lin.Shells.My}[c]
				most := 0.0
				for k := range g.elems {
					most = math.Max(most, math.Abs(want[k][3]))
				}
				for k := range g.elems {
					if math.Abs(list[k][3]-want[k][3]) > 1e-3*most {
						t.Errorf("shell %d: %d = %g, linear %g", k, c, list[k][3], want[k][3])
					}
				}
			}
		}
		if nl.Summary.Equilibrium > 1e-6 {
			t.Errorf("%s: equilibrium %g", name, nl.Summary.Equilibrium)
		}
	}
}

// The elastica of a strip of shells under a load at its end that keeps its direction (Mattiasson's k = 2, as the
// FRAME2D test): ν = 0, so it bends as a beam of EI = E·b·t³/12.
func TestCorotShellElastica(t *testing.T) {
	g := grid(24, 2, false, func(u, v float64) vec3 { return vec3{12 * u, v, 0} })
	var clamp, tip []int
	for i, q := range g.nodes {
		if q[0] < 1e-9 {
			clamp = append(clamp, i)
		} else if q[0] > 12-1e-9 {
			tip = append(tip, i)
		}
	}
	const k = 2.0
	P := k * 100 / (12 * 12) // EI = 100
	// a third of the load on each node of the end, which is as the load of a side of two elements: ¼, ½, ¼
	loads := fmt.Sprintf(`[{"nodes":%d,"fz":%g},{"nodes":%d,"fz":%g},{"nodes":%d,"fz":%g}]`, tip[0], P/4, tip[1], P/2, tip[2], P/4)
	r := solve(t, g.model(1.2e6, 0, 0.1, fmt.Sprintf(`"supports":[{"nodes":%s,"fix":"fixed"}],"loads":%s,
		"analysis":{"type":"static","geometry":"nonlinear","increments":4}`, js(clamp), loads)))
	t.Logf("%+v", r.Convergence)
	for _, i := range tip {
		near(t, "w", r.Nodes["uz"][i]/12, 0.49346, 3e-3)
		near(t, "u", -r.Nodes["ux"][i]/12, 0.16064, 5e-3)
	}
	near(t, "reaction", r.Summary.Reactions["fz"], -P, 1e-8)
}

// The viewer draws a FRAME3D rolled up by a moment along the arc (the stations, from the cubics of the local
// rotations), and a shell model.
func TestCorotViewer(t *testing.T) {
	ax := [3]vec3{vec3{2, 1, 2}.scale(1.0 / 3), vec3{-2, 2, 1}.scale(1.0 / 3), vec3{-1, -2, 2}.scale(1.0 / 3)}
	const L, EI = 12.0, 100.0
	M := math.Pi * EI / L // half a turn
	R := EI / M
	mv := ax[1].scale(-M)
	f := view(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],%s],"elements":[[0,1]],
		"materials":{"m":{"E":1.2e6,"nu":0}},"sections":{"s":{"A":0.1,"Iy":%g,"Iz":%g,"J":%g,"hy":0.1,"hz":0.1}},
		"properties":[{"elements":0,"orientation":%s}],"supports":[{"nodes":0,"fix":"fixed"}],
		"loads":[{"nodes":1,"mx":%g,"my":%g,"mz":%g}],"analysis":{"type":"static","geometry":"nonlinear","frameDivisions":16,"increments":5}}`,
		js(ax[0].scale(L)), EI/1.2e6, EI/1.2e6, 2*EI/1.2e6, js(ax[1]), mv[0], mv[1], mv[2]), `{"diagrams":["My"]}`)
	e := f.Result.Elements
	if len(e.X[0]) < 20 {
		t.Fatalf("%d stations", len(e.X[0]))
	}
	for i, x := range e.X[0] {
		// in the axes of the bar: the arc in its x–z plane, about (0, 0, R)
		p := vec3{x + e.Ux[0][i], e.Uy[0][i], e.Uz[0][i]}
		if d := math.Abs(p.sub(vec3{0, 0, R}).norm() - R); d > 2e-3*L || math.Abs(p[1]) > 1e-6 {
			t.Fatalf("station %g at %v: %g off the arc", x, p, d)
		}
	}
	g := grid(8, 2, false, func(u, v float64) vec3 { return vec3{4 * u, v, 0} })
	var clamp []int
	for i, q := range g.nodes {
		if q[0] < 1e-9 {
			clamp = append(clamp, i)
		}
	}
	f = view(t, g.model(1e4, 0.3, 0.05, fmt.Sprintf(`"supports":[{"nodes":%s,"fix":"fixed"}],"loads":[{"elements":"all","p":-1}],%s`,
		js(clamp), nonlinearPlain)), `{}`)
	if f.Result.Shells == nil || !f.Result.Convergence.Converged {
		t.Errorf("shell: %+v", f.Result.Convergence)
	}
}
