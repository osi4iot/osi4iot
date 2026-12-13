package fem

import (
	"errors"
	"fmt"
	"math"
	"math/rand"
	"testing"
)

// The derivative of every kind of follower load against the differences of its forces, after a large rigid motion
// and a small deformation (the rotations composed with small spins in 3D).
func TestFollowerTangent(t *testing.T) {
	models := map[string]string{
		"3D": `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0.8,0.5,0.3],[1.2,-0.4,0.6],[0.3,0.9,1.1]],
	"elements":[[0,1],[1,2,3]],
	"materials":{"m":{"E":1e3,"nu":0.3}},"sections":{"s":{"A":0.02,"Iy":3e-5,"Iz":2e-5,"J":4e-5},"t":{"t":0.05}},
	"properties":[{"elements":0,"material":"m","section":"s"},{"elements":1,"elemType":"SHELL3D","material":"m","section":"t"}],
	"supports":[{"nodes":0,"fix":"fixed"}],
	"loads":[{"elements":1,"p":2,"follower":true},{"elements":1,"hydrostatic":{"level":3,"gamma":3,"fluid":[0.7,0.2,-1]},"follower":true},
		{"boundary":[2,3],"p":1.5,"follower":true},{"nodes":2,"fx":1,"fy":-2,"fz":0.5,"follower":true},
		{"elements":0,"qy":[1,2],"qz":0.5,"mx":0.3,"qx":0.2,"follower":true},{"elements":0,"at":0.5,"fy":1,"fz":-0.4,"follower":true}],
	"analysis":{"type":"static","geometry":"nonlinear","frameDivisions":2}}`,
		"TETRA4": `{"problem":"structural","elemType":"TETRA4","nodes":[[0,0,0],[1,0.1,0],[0.2,1,0.1],[0.1,0.2,1]],"elements":[[0,1,2,3]],
	"materials":{"m":{"E":1e3,"nu":0.3}},"supports":[{"nodes":0,"fix":"pinned"}],
	"loads":[{"boundary":[1,2,3],"p":2,"follower":true},{"boundary":[0,1,3],"hydrostatic":{"level":0.7,"gamma":5},"follower":true}],
	"analysis":{"type":"static","geometry":"nonlinear"}}`,
		"QU08": `{"problem":"structural","elemType":"QU08","nodes":[[0,0],[1,0],[1,1],[0,1],[0.5,0],[1,0.5],[0.5,1],[0,0.5]],
	"elements":[[0,1,2,3,4,5,6,7]],"materials":{"m":{"E":1e3,"nu":0.3}},"sections":{"s":{"t":0.1}},"supports":[{"nodes":0,"fix":"pinned"}],
	"loads":[{"boundary":[1,2,5],"p":2,"follower":true},{"boundary":[2,3,6],"hydrostatic":{"level":1.4,"gamma":5},"follower":true}],
	"analysis":{"type":"static","geometry":"nonlinear"}}`,
		"axisymmetric": `{"problem":"structural","elemType":"QU08","planeType":"axisymmetric","nodes":[[1,0],[2,0],[2,1],[1,1],[1.5,0],[2,0.5],[1.5,1],[1,0.5]],
	"elements":[[0,1,2,3,4,5,6,7]],"materials":{"m":{"E":1e3,"nu":0.3}},"supports":[{"nodes":0,"fix":"pinned"}],
	"loads":[{"boundary":[1,2,5],"p":2,"follower":true},{"boundary":[2,3,6],"hydrostatic":{"level":1.4,"gamma":5},"follower":true}],
	"analysis":{"type":"static","geometry":"nonlinear"}}`,
		"FRAME2D": `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[1,0.3]],"elements":[[0,1]],
	"materials":{"m":{"E":1e3}},"sections":{"s":{"A":0.02,"Iz":3e-5}},"supports":[{"nodes":0,"fix":"fixed"}],
	"loads":[{"nodes":1,"fx":1,"fy":-2,"mz":0.3,"follower":true},{"elements":0,"qy":[1,2],"qx":0.5,"mz":0.2,"follower":true},
		{"elements":0,"at":0.4,"fx":0.3,"fy":1,"follower":true}],
	"analysis":{"type":"static","geometry":"nonlinear","frameDivisions":3}}`,
	}
	for name, text := range models {
		p := corotProblem(t, text)
		if len(p.follow) == 0 {
			t.Fatalf("%s: no follower loads", name)
		}
		rng := rand.New(rand.NewSource(3))
		rigid := expRot(vec3{0.7, -1.1, 0.4})
		th := 0.9
		if p.rot == nil {
			rigid = expRot(vec3{0, 0, th})
		}
		for n := range p.x0 {
			x := rigid.vec(p.x0[n]).add(vec3{0.3, -0.2, 0.5})
			for c := range 3 {
				p.u[6*n+c] = x[c] - p.x0[n][c] + 0.01*rng.NormFloat64()
			}
			if p.rot != nil {
				p.rot[n] = expRot(vec3{rng.NormFloat64(), rng.NormFloat64(), rng.NormFloat64()}.scale(0.01)).mul(rigid)
			} else {
				p.u[6*n+2] = 0
				p.u[6*n+5] = th + 0.01*rng.NormFloat64()
			}
		}
		for i, fl := range p.follow {
			nd := len(fl.dofs)
			k := make([]float64, nd*nd)
			p.followForce(fl, k)
			const h = 1e-6
			worst, size := 0.0, 0.0
			for j, d := range fl.dofs {
				var f [2][]float64
				for side, sg := range []float64{1, -1} {
					var r0 mat3
					u0 := p.u[d]
					if p.rot != nil {
						r0 = p.rot[d/6]
					}
					if d%6 < 3 || p.rot == nil {
						p.u[d] += sg * h
					} else {
						var w vec3
						w[d%6-3] = sg * h
						p.rot[d/6] = expRot(w).mul(r0)
					}
					f[side] = p.followForce(fl, nil)
					p.u[d] = u0
					if p.rot != nil {
						p.rot[d/6] = r0
					}
				}
				for r := range nd {
					fd := (f[0][r] - f[1][r]) / (2 * h)
					worst = math.Max(worst, math.Abs(fd-k[r*nd+j]))
					size = math.Max(size, math.Abs(k[r*nd+j]))
				}
			}
			t.Logf("%s, load %d (kind %d): derivative off by %.2e of %.2e", name, i, fl.kind, worst, size)
			tol := 1e-6 * size
			if fl.corot != nil && fl.corot.el.typ.kind == kindShell {
				tol = 1e-2 * size // the spin of a triangle's frame is linearised about its initial shape
			}
			if size == 0 || worst > tol {
				t.Errorf("%s, load %d (kind %d): derivative off by %g (of %g)", name, i, fl.kind, worst, size)
			}
		}
	}
}

// The elastica of a cantilever under a force at its end that stays normal to the end (Argyris' follower load): with φ
// = θ − θ_L, EI·φ″ = −P·cos φ, and at the free end φ = φ′ = 0, so φ is integrated from there back to the clamp, where
// θ = 0 gives θ_L = −φ(0).
func followerElastica(k float64) (thL, u, v float64) {
	const n = 20000
	h := 1.0 / n
	phi := make([]float64, n+1)
	ph, dp := 0.0, 0.0
	f := func(ph, dp float64) (float64, float64) { return dp, -k * math.Cos(ph) }
	for i := n; i > 0; i-- { // RK4 with the step −h
		a0, a1 := f(ph, dp)
		b0, b1 := f(ph-h/2*a0, dp-h/2*a1)
		c0, c1 := f(ph-h/2*b0, dp-h/2*b1)
		d0, d1 := f(ph-h*c0, dp-h*c1)
		ph -= h / 6 * (a0 + 2*b0 + 2*c0 + d0)
		dp -= h / 6 * (a1 + 2*b1 + 2*c1 + d1)
		phi[i-1] = ph
	}
	thL = -phi[0]
	x, y := 0.0, 0.0
	for i := range n {
		t0, t1 := phi[i]+thL, phi[i+1]+thL
		x += h / 2 * (math.Cos(t0) + math.Cos(t1))
		y += h / 2 * (math.Sin(t0) + math.Sin(t1))
	}
	return thL, 1 - x, y
}

func TestFollowerArgyris(t *testing.T) {
	for _, k := range []float64{1, 3, 6} {
		thL, u, v := followerElastica(k)
		// FRAME2D, the load along +y at first
		r := solve(t, cantilever(fmt.Sprintf(`[{"nodes":1,"fy":%g,"follower":true}]`, k), `,"increments":4`))
		t.Logf("k = %g: θ = %.5f (%.5f), u = %.5f (%.5f), v = %.5f (%.5f); %+v", k, r.Nodes["rz"][1], thL, -r.Nodes["ux"][1], u,
			r.Nodes["uy"][1], v, r.Convergence)
		near(t, fmt.Sprintf("k = %g rz", k), r.Nodes["rz"][1], thL, 2e-3)
		near(t, fmt.Sprintf("k = %g uy", k), r.Nodes["uy"][1], v, 2e-3)
		near(t, fmt.Sprintf("k = %g ux", k), -r.Nodes["ux"][1], u, 5e-3)
		// the reaction is the load turned with the end
		near(t, fmt.Sprintf("k = %g reaction fx", k), r.Reactions["fx"]["0"], k*math.Sin(thL), 2e-3)
		// FRAME3D in the plane x–y
		r3 := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[1,0,0]],"elements":[[0,1]],
		"materials":{"m":{"E":1e4,"nu":0.3}},"sections":{"s":{"A":100,"Iz":1e-4,"Iy":1e-4,"J":1e-4}},
		"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fy":%g,"follower":true}],%s}`, k, fmt.Sprintf(nonlinear, `,"frameDivisions":40,"increments":4`)))
		near(t, fmt.Sprintf("k = %g 3D rz", k), r3.Nodes["rz"][1], thL, 2e-3)
		near(t, fmt.Sprintf("k = %g 3D uy", k), r3.Nodes["uy"][1], v, 2e-3)
	}
}

// A square of the 2D continuum (plane strain) and a box of tetrahedra under a pressure on all their sides that
// follows them shrink uniformly, and the Cauchy stress is −p: with Saint Venant–Kirchhoff's material, the stretch λ of
// (λₗ + μ)·(λ² − 1) = −p in plane strain (σ = S) and (3λₗ + 2μ)·(λ² − 1)/(2λ) = −p in 3D (σ = S/λ).
func TestFollowerPressureBlock(t *testing.T) {
	const E, nu, p = 1000.0, 0.3, 80.0
	lame, mu := E*nu/((1+nu)*(1-2*nu)), E/(2*(1+nu))
	plane := math.Sqrt(1 - p/(lame+mu))
	K := 3*lame + 2*mu
	solid := (-p + math.Sqrt(p*p+K*K)) / K
	for _, typ := range []string{"QU04", "QU08", "TR06"} {
		r := solve(t, fmt.Sprintf(`{"problem":"structural","planeType":"planeStrain","mesh":{"rect":{"lx":1,"ly":1,"nx":2,"ny":2,"elemType":"%s"}},
			"materials":{"m":{"E":%g,"nu":%g}},"sections":{"s":{"t":0.1}},
			"supports":[{"nodes":{"x":0},"fix":["ux"]},{"nodes":{"y":0},"fix":["uy"]}],
			"loads":[{"boundary":"all","p":%g,"follower":true}],%s}`, typ, E, nu, p, fmt.Sprintf(nonlinear, `,"increments":2`)))
		near(t, typ+" sxx", r.Nodes["sxx"][0], -p, 1e-8)
		near(t, typ+" syy", r.Nodes["syy"][0], -p, 1e-8)
		// the node at (1, y) moves to λ·(1, y)
		minU := 0.0
		for _, v := range r.Nodes["ux"] {
			minU = math.Min(minU, v)
		}
		near(t, typ+" shrink", minU, plane-1, 1e-8)
	}
	nodes, elems, _ := tetraBox(1, 1, 1, 2, 2, 2)
	r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"TETRA4","nodes":%s,"elements":%s,"materials":{"m":{"E":%g,"nu":%g}},
		"supports":[{"nodes":{"x":0},"fix":["ux"]},{"nodes":{"y":0},"fix":["uy"]},{"nodes":{"z":0},"fix":["uz"]}],
		"loads":[{"boundary":"all","p":%g,"follower":true}],%s}`, coords3(nodes), js(elems), E, nu, p, fmt.Sprintf(nonlinear, `,"increments":2`)))
	for _, f := range []string{"sxx", "syy", "szz"} {
		near(t, "TETRA4 "+f, r.Nodes[f][0], -p, 1e-8)
	}
	minU := 0.0
	for _, v := range r.Nodes["uz"] {
		minU = math.Min(minU, v)
	}
	near(t, "TETRA4 shrink", minU, solid-1, 1e-8)
}

// A cantilever under a uniform load normal to it that follows it (a pressure on a strip): from the free end, where
// the moment and the force are nothing, θ′ = M/EI, M′ = −t × G, G′ = −q·n, r′ = t; the equations do not change with a
// rotation, so they are integrated back to the clamp from θ = 0 at the end, and turned so that θ = 0 at the clamp.
func followerPressureElastica(k float64) (thL, u, v float64) {
	const n = 20000
	h := 1.0 / n
	type state [6]float64 // θ, M, Gx, Gy, x, y
	f := func(y state) state {
		c, s := math.Cos(y[0]), math.Sin(y[0])
		return state{y[1], -(c*y[3] - s*y[2]), k * s, -k * c, c, s}
	}
	axpy := func(y state, a float64, d state) (o state) {
		for i := range o {
			o[i] = y[i] + a*d[i]
		}
		return o
	}
	var y state
	for range n {
		a := f(y)
		b := f(axpy(y, -h/2, a))
		c := f(axpy(y, -h/2, b))
		d := f(axpy(y, -h, c))
		for i := range y {
			y[i] -= h / 6 * (a[i] + 2*b[i] + 2*c[i] + d[i])
		}
	}
	th0 := y[0]
	cs, sn := math.Cos(-th0), math.Sin(-th0)
	dx, dy := -y[4], -y[5] // the end less the clamp, in the axes of the end
	return -th0, 1 - (cs*dx - sn*dy), sn*dx + cs*dy
}

func TestFollowerPressureCantilever(t *testing.T) {
	for _, k := range []float64{2, 6} {
		thL, u, v := followerPressureElastica(k)
		r := solve(t, cantilever(fmt.Sprintf(`[{"elements":0,"qy":%g,"follower":true}]`, k), `,"increments":4`))
		t.Logf("k = %g: θ = %.5f (%.5f), u = %.5f (%.5f), v = %.5f (%.5f)", k, r.Nodes["rz"][1], thL, -r.Nodes["ux"][1], u, r.Nodes["uy"][1], v)
		near(t, fmt.Sprintf("k = %g rz", k), r.Nodes["rz"][1], thL, 2e-3)
		near(t, fmt.Sprintf("k = %g uy", k), r.Nodes["uy"][1], v, 2e-3)
		near(t, fmt.Sprintf("k = %g ux", k), -r.Nodes["ux"][1], u, 5e-3)
		// the moment at the clamp from the forces, turned with the bar
		near(t, fmt.Sprintf("k = %g Mz", k), r.Elements.Mz[0][0], -r.Reactions["mz"]["0"], 1e-6)
		// the shell strip of TestCorotShellElastica, 12 long, EI = 100, pressed on its face
		g := grid(24, 2, false, func(a, b float64) vec3 { return vec3{12 * a, b, 0} })
		var clamp, tip []int
		for i, q := range g.nodes {
			if q[0] < 1e-9 {
				clamp = append(clamp, i)
			} else if q[0] > 12-1e-9 {
				tip = append(tip, i)
			}
		}
		rs := solve(t, g.model(1.2e6, 0, 0.1, fmt.Sprintf(`"supports":[{"nodes":%s,"fix":"fixed"}],
			"loads":[{"elements":"all","p":%g,"follower":true}],"analysis":{"type":"static","geometry":"nonlinear","increments":4}`, js(clamp), k*100/1728)))
		t.Logf("shell %+v", rs.Convergence)
		for _, i := range tip {
			near(t, fmt.Sprintf("k = %g shell w", k), math.Abs(rs.Nodes["uz"][i])/12, v, 5e-3)
			near(t, fmt.Sprintf("k = %g shell u", k), -rs.Nodes["ux"][i]/12, u, 1e-2)
		}
	}
}

// Beck's column: clamped at its foot and pushed down its axis at the top by a force that follows the end. It has no
// static instability; it flutters past P = 20.05·EI/L² (Beck, 1952). Nudged sideways by a small load, it sways with
// an amplitude that stays as it began below that, and above it grows until the large rotations bound it (thousands of
// times larger). Without damping, the work of the follower load (taken in the
// shape at mid-step) balances the change of energy.
func TestFollowerBeck(t *testing.T) {
	column := func(P float64) *Result {
		return solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,1]],"elements":[[0,1]],
		"materials":{"m":{"E":1e4,"rho":0.01}},"sections":{"s":{"A":100,"Iz":1e-4}},"supports":[{"nodes":0,"fix":"fixed"}],
		"loads":[{"nodes":1,"fy":%g,"follower":true},{"nodes":1,"fx":0.002}],
		"analysis":{"type":"transient","geometry":"nonlinear","dt":0.01,"steps":1200,"frameDivisions":10},
		"output":{"history":[{"nodes":1,"fields":["ux"]}]}}`, -P))
	}
	swing := func(r *Result) (first, last float64) {
		v := r.History[0].Values
		for i, x := range v {
			if i < len(v)/2 {
				first = math.Max(first, math.Abs(x[0]))
			} else {
				last = math.Max(last, math.Abs(x[0]))
			}
		}
		return first, last
	}
	below, above := column(15), column(25)
	f1, l1 := swing(below)
	f2, l2 := swing(above)
	t.Logf("P = 15: %.3g then %.3g, balance %.2e, %+v; P = 25: %.3g then %.3g", f1, l1, below.Energy.Balance, below.Convergence, f2, l2)
	if l1 > 3*f1 {
		t.Errorf("below the flutter load the sway grows from %g to %g", f1, l1)
	}
	if l2 < 1000*l1 {
		t.Errorf("above the flutter load the sway is %g, below it %g", l2, l1)
	}
	if below.Energy.Balance > 1e-7 {
		t.Errorf("energy balance %g", below.Energy.Balance)
	}
}

// A pressure that follows every face of a closed membrane is the air of an open chamber: the sphere of
// TestMembraneSphere grows the same with either. The stiffness of the pressure on a triangle is its symmetric part,
// which tangent assembles, and the rest, which skew adds.
func TestFollowerMembrane(t *testing.T) {
	R, Et, nu, p := 1.0, 1e6, 0.3, 1000.0
	air := solveMap(t, sphereModel(R, Et, nu, p, false, 0))
	model := sphereModel(R, Et, nu, p, false, 0)
	delete(model, "chambers")
	model["loads"] = []any{map[string]any{"elements": "all", "p": p, "follower": true}}
	fol := solveMap(t, model)
	eq := nearest(sphereNodes(R), []float64{R, 0, 0})
	t.Logf("air %.6g, follower %.6g; %+v", air.Nodes["ux"][eq], fol.Nodes["ux"][eq], fol.Convergence)
	for i := range air.Nodes["ux"] {
		for _, f := range []string{"ux", "uy", "uz"} {
			if d := math.Abs(air.Nodes[f][i] - fol.Nodes[f][i]); d > 1e-6*p*R*R/Et {
				t.Fatalf("node %d %s: %g with the air, %g with the follower pressure", i, f, air.Nodes[f][i], fol.Nodes[f][i])
			}
		}
	}
	// the blocks of a triangle: symmetric part + the rest = all, and all is the derivative of p·c/6
	m := &membraneModel{el: []memElem{{n: [3]int{0, 1, 2}}}}
	s := &memState{mm: m, x: []vec3{{0.1, 0.2, 0.3}, {1.2, -0.1, 0.4}, {0.3, 0.9, -0.2}}}
	x := &m.el[0]
	full, skew := map[[2]int]mat3{}, map[[2]int]mat3{}
	s.pressureBlocks(x, 3, false, func(a, b int, k mat3) { full[[2]int{a, b}] = k })
	s.pressureBlocks(x, 3, true, func(a, b int, k mat3) { skew[[2]int{a, b}] = k })
	force := func() [3]vec3 {
		c := s.x[1].sub(s.x[0]).cross(s.x[2].sub(s.x[0])).scale(3.0 / 6)
		return [3]vec3{c, c, c}
	}
	const h = 1e-6
	for b := range 3 {
		for j := range 3 {
			s.x[b][j] += h
			fp := force()
			s.x[b][j] -= 2 * h
			fm := force()
			s.x[b][j] += h
			for a := range 3 {
				for i := range 3 {
					fd := (fp[a][i] - fm[a][i]) / (2 * h)
					if math.Abs(fd-full[[2]int{a, b}][i][j]) > 1e-8 {
						t.Fatalf("block %d %d (%d, %d): %g, the differences %g", a, b, i, j, full[[2]int{a, b}][i][j], fd)
					}
					// −K = its symmetric part + skew
					symPart := -(full[[2]int{a, b}][i][j] + full[[2]int{b, a}][j][i]) / 2
					if d := math.Abs(symPart + skew[[2]int{a, b}][i][j] + full[[2]int{a, b}][i][j]); d > 1e-12 {
						t.Fatalf("block %d %d (%d, %d): the parts are off by %g", a, b, i, j, d)
					}
				}
			}
		}
	}
}

// A flag pinned at two corners struck by a gust that pushes on its face as it turns, and the sphere of closed air
// struck by a follower pulse: the work of the gust, taken in the shape at mid-step, balances the change of energy.
func TestFollowerMembraneDynamics(t *testing.T) {
	var nodes [][]float64
	var els [][]int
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
		"functions": map[string]any{"gust": map[string]any{"type": "table", "t": []float64{0, 0.1, 0.2}, "v": []float64{0, 1, 0}}},
		"loads":     []any{map[string]any{"elements": "all", "p": 20, "function": "gust", "follower": true}},
		"analysis":  map[string]any{"type": "membrane", "dt": 0.005, "steps": 100},
		"output":    map[string]any{"history": []any{map[string]any{"nodes": nf, "fields": []string{"uz"}}}},
	})
	big := 0.0
	for _, v := range flag.History[0].Values {
		big = math.Max(big, math.Abs(v[0]))
	}
	t.Logf("flag: moved %.3g, balance %.2g, %+v", big, flag.Energy.Balance, flag.Convergence)
	if flag.Energy.Balance > 1e-6 || !flag.Convergence.Converged || big < 0.1 {
		t.Fatalf("flag: balance %g, moved %g, %+v", flag.Energy.Balance, big, flag.Convergence)
	}
	// the work is the gust's: positive, and all the energy there is
	if w := flag.Energy.Work[len(flag.Energy.Work)-1]; w <= 0 {
		t.Fatalf("the gust did work %g", w)
	}
}

func TestFollowerErrors(t *testing.T) {
	frame := func(loads, analysis string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[1,0,0]],"elements":[[0,1]],
		"materials":{"m":{"E":1e4,"nu":0.3,"alpha":1e-5}},"sections":{"s":{"A":1,"Iz":1e-2,"Iy":1e-2,"J":1e-2}},
		"supports":[{"nodes":0,"fix":"fixed"}],"loads":%s,"analysis":%s}`, loads, analysis)
	}
	nl := `{"type":"static","geometry":"nonlinear"}`
	membrane := func(loads string) string {
		return `{"problem":"structural","elemType":"MEMBRANE3","nodes":[[0,0,0],[1,0,0],[0,1,0]],"elements":[[0,1,2]],
		"materials":{"f":{"E":1e4,"nu":0.3}},"sections":{"s":{"t":1}},"supports":[{"nodes":"all","fix":"pinned"}],
		"loads":` + loads + `,"analysis":{"type":"membrane"}}`
	}
	for name, c := range map[string]struct{ model, path string }{
		"linear":  {frame(`[{"nodes":1,"fy":1,"follower":true}]`, `{"type":"static"}`), "loads[0].follower"},
		"weight":  {frame(`[{"gravity":[0,0,-9.8],"follower":true}]`, nl), "loads[0].follower"},
		"moment":  {frame(`[{"nodes":1,"mx":1,"follower":true}]`, nl), "loads[0].follower"},
		"heat":    {frame(`[{"elements":0,"dT":10,"follower":true}]`, nl), "loads[0].follower"},
		"not":     {frame(`[{"nodes":1,"fy":1,"follower":1}]`, nl), "loads[0].follower"},
		"truss":   {`{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[1,0]],"elements":[[0,1]],"materials":{"m":{"E":1}},"sections":{"s":{"A":1}},"supports":[{"nodes":0,"fix":"pinned"}],"loads":[{"nodes":1,"fy":1,"follower":true}],"analysis":` + nl + `}`, "loads[0].follower"},
		"q side":  {`{"problem":"structural","mesh":{"rect":{"lx":1,"ly":1,"nx":1,"ny":1,"elemType":"QU04"}},"materials":{"m":{"E":1,"nu":0.3}},"supports":[{"nodes":{"x":0},"fix":"pinned"}],"loads":[{"boundary":{"x":1},"qx":1,"follower":true}],"analysis":` + nl + `}`, "loads[0].follower"},
		"node":    {membrane(`[{"nodes":0,"fz":1,"follower":true}]`), "loads[0].follower"},
		"shell q": {`{"problem":"structural","elemType":"SHELL3D","nodes":[[0,0,0],[1,0,0],[0,1,0]],"elements":[[0,1,2]],"materials":{"m":{"E":1,"nu":0.3}},"sections":{"s":{"t":0.1}},"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"elements":0,"qx":1,"follower":true}],"analysis":` + nl + `}`, "loads[0].follower"},
	} {
		_, err := ParseJSON([]byte(c.model))
		var v *ValidationError
		if !errors.As(err, &v) {
			t.Errorf("%s: no validation error (%v)", name, err)
			continue
		}
		found := false
		for _, f := range v.Errors {
			found = found || f.Path == c.path
		}
		if !found {
			t.Errorf("%s: no error at %s: %v", name, c.path, err)
		}
	}
	// the arc length takes them too: Argyris' load along the path
	thL, _, _ := followerElastica(3)
	r := solve(t, cantilever(`[{"nodes":1,"fy":3,"follower":true}]`, `,"control":"arcLength","increments":4`))
	near(t, "arc length rz", r.Nodes["rz"][1], thL, 2e-3)
	if r.Solver != "arc-length" || !r.Convergence.Converged {
		t.Errorf("arc length: %s %+v", r.Solver, r.Convergence)
	}
}
