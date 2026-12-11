package fem

import (
	"context"
	"fmt"
	"math"
	"time"
)

// Geometric nonlinearity of the static analysis (analysis.geometry "nonlinear"): large displacements and rotations,
// small strains, solved by the Newton solver (newton.go) in load steps. The elements, as M. A. Crisfield, "Non-linear
// Finite Element Analysis of Solids and Structures", vol. 1 (1991):
//   - TRUSS2D and TRUSS3D: total Lagrangian (§3.3): the Green strain ε = (l² − L²)/(2·L²), the second Piola–Kirchhoff
//     force N = EA·(ε − α·ΔT), internal forces N/L·(x₂ − x₁) and tangent EA/L³·(x₂₁·x₂₁ᵀ) + N/L·I on each pair of nodes.
//   - FRAME2D: the co-rotational Euler–Bernoulli beam (§7.3): the linear beam in axes that follow the chord of each
//     sub-element; local u = (l² − L²)/(l + L), θᵢ = rᵢ − (β − β₀), the consistent tangent Bᵀ·D·B + N/l·z·zᵀ + (M₁ +
//     M₂)/l²·(r·zᵀ + z·rᵀ), which is symmetric.
//
// The loads are dead: they keep the size and direction they have on the geometry given (the distributed loads of the
// frames enter as their nodal equivalents there). They, the prescribed displacements and the changes of temperature
// all grow together with the load factor. Springs stay linear.

// geoTruss is a truss element of the nonlinear analysis.
type geoTruss struct {
	el    *element
	k     int // the element
	n     [2]int
	L, ea float64
	n0    float64    // EA·α·ΔT
	load  [6]float64 // its loads on the nodes (translations), at full load
	N     float64    // the axial force (true, l/L times the second Piola–Kirchhoff one) of the last evaluation
}

// geoBeam is a sub-element of a FRAME2D bar.
type geoBeam struct {
	el        *element
	sub       *subElement
	n         [2]int
	L, beta0  float64
	ea, ei    float64
	n0, mz0   float64     // thermal actions, at full load
	load      [12]float64 // the nodal equivalents of its loads in the local axes given, at full load
	N, M1, M2 float64     // of the last evaluation
	l, beta   float64
	th        [2]float64 // the local rotations of the last evaluation
}

type geoProblem struct {
	s       *system
	x0      []vec3 // the position of every node, hidden ones included
	trusses []*geoTruss
	beams   []*geoBeam
	beamOf  map[*subElement]*geoBeam
	trussOf map[int]*geoTruss
	F       []float64 // the loads on every degree of freedom, at full load
	fixed   []float64 // the prescribed values, at full load
	u       []float64 // the displacements now
	fint    []float64 // the internal forces of the last evaluation (springs included)
	r       []float64 // the out-of-balance forces on the equations
	scale   float64
	lam     float64
	size    float64 // the length of a step that is "large", for stepLength
}

// newGeoProblem gathers the elements of the nonlinear analysis from the linear system, whose loads it takes.
func (s *system) newGeoProblem() *geoProblem {
	m := s.m
	p := &geoProblem{s: s, x0: make([]vec3, s.nodes), beamOf: map[*subElement]*geoBeam{}, trussOf: map[int]*geoTruss{},
		F: append([]float64(nil), s.nodal...), fixed: make([]float64, len(s.u)), u: make([]float64, len(s.u)),
		fint: make([]float64, len(s.u)), r: make([]float64, s.k.n)}
	copy(p.x0, m.Nodes)
	for d, e := range s.eq {
		if e == -1 {
			p.fixed[d] = s.u[d]
		}
	}
	for k, el := range m.elems {
		switch el.typ.kind {
		case kindTruss:
			piece := s.byElem[k]
			t := &geoTruss{el: el, k: k, n: [2]int{el.nodes[0], el.nodes[1]}, L: el.bar.L, ea: el.mat.E * el.sec.A,
				n0: m.thermalForce(el)}
			x := el.bar.axes[0]
			for i := range 6 {
				t.load[i] = piece.f[i] - float64(2*(i/3)-1)*x[i%3]*t.n0
			}
			p.trusses = append(p.trusses, t)
			p.trussOf[k] = t
		case kindFrame:
			f := s.frames[k]
			g := el.bar
			n, _, mz := thermalActions(el, el.loads.dT)
			for _, sub := range f.subs {
				b := &geoBeam{el: el, sub: sub, n: [2]int{sub.piece.dofs[0] / 6, sub.piece.dofs[6] / 6}, L: sub.L,
					beta0: math.Atan2(g.axes[0][1], g.axes[0][0]), ea: el.mat.E * el.sec.A / sub.L, ei: el.mat.E * el.sec.Iz / sub.L,
					n0: n, mz0: mz}
				p.x0[b.n[1]] = g.a.add(g.axes[0].scale(sub.x0 + sub.L))
				// the local loads of the sub-element without its thermal actions (those follow the element)
				b.load = sub.f
				b.load[0] += n
				b.load[6] -= n
				b.load[5] += mz
				b.load[11] -= mz
				for i := range 12 {
					for l := range 12 {
						p.F[sub.piece.dofs[i]] += sub.t[l][i] * b.load[l]
					}
				}
				// the point loads on its end (an internal node of the bar), which are not part of sub.f
				if q, ok := f.point[indexOf(f.subs, sub)]; ok {
					v, w := g.toGlobal(vec3{q[0], q[1], q[2]}), g.toGlobal(vec3{q[3], q[4], q[5]})
					for c := range 3 {
						p.F[sub.piece.dofs[6+c]] += v[c]
						p.F[sub.piece.dofs[9+c]] += w[c]
					}
				}
				p.beams = append(p.beams, b)
				p.beamOf[sub] = b
			}
		}
	}
	for _, t := range p.trusses {
		for i := range 6 {
			p.F[6*t.n[i/3]+i%3] += t.load[i]
		}
	}
	// the lengths, as the positions give them (the chords are measured from those)
	for _, t := range p.trusses {
		t.L = p.x0[t.n[1]].sub(p.x0[t.n[0]]).norm()
	}
	for _, b := range p.beams {
		b.L = p.x0[b.n[1]].sub(p.x0[b.n[0]]).norm()
	}
	// a large step: a tenth of the size of the structure
	lo, hi := p.x0[0], p.x0[0]
	for _, x := range p.x0 {
		for c := range 3 {
			lo[c], hi[c] = math.Min(lo[c], x[c]), math.Max(hi[c], x[c])
		}
	}
	p.size = 0.1 * hi.sub(lo).norm()
	return p
}

func indexOf(subs []*subElement, sub *subElement) int {
	for i, x := range subs {
		if x == sub {
			return i
		}
	}
	return -1
}

func (p *geoProblem) disp(n int) vec3 { return vec3{p.u[6*n], p.u[6*n+1], p.u[6*n+2]} }

// chord gives the initial and the current vector from node a to node b and l² − L², computed without the
// cancellation of subtracting the squares (with small displacements of short, stiff elements it would be all
// rounding).
func (p *geoProblem) chord(a, b int) (X21, x21 vec3, dl2 float64) {
	X21 = p.x0[b].sub(p.x0[a])
	u21 := p.disp(b).sub(p.disp(a))
	return X21, X21.add(u21), 2*X21.dot(u21) + u21.dot(u21)
}

// truss evaluates a truss element: its internal forces on the translations of its two nodes and, if k is not nil,
// its tangent (6 × 6, by rows).
func (p *geoProblem) truss(t *geoTruss, lam float64, k *[36]float64) (f [6]float64) {
	_, x21, dl2 := p.chord(t.n[0], t.n[1])
	eps := dl2 / (2 * t.L * t.L)
	n := t.ea*eps - lam*t.n0
	t.N = n * x21.norm() / t.L
	for c := range 3 {
		f[c], f[3+c] = -n/t.L*x21[c], n/t.L*x21[c]
	}
	if k == nil {
		return f
	}
	a := t.ea / (t.L * t.L * t.L)
	for i := range 3 {
		for j := range 3 {
			v := a * x21[i] * x21[j]
			if i == j {
				v += n / t.L
			}
			k[i*6+j], k[(i+3)*6+j+3] = v, v
			k[i*6+j+3], k[(i+3)*6+j] = -v, -v
		}
	}
	return f
}

// beam evaluates a co-rotational sub-element on (ux₁, uy₁, rz₁, ux₂, uy₂, rz₂): its internal forces and, if k is not
// nil, its tangent.
func (p *geoProblem) beam(b *geoBeam, lam float64, k *[36]float64) (f [6]float64) {
	_, x21, dl2 := p.chord(b.n[0], b.n[1])
	l := math.Hypot(x21[0], x21[1])
	c, s := x21[0]/l, x21[1]/l
	r1, r2 := p.u[6*b.n[0]+5], p.u[6*b.n[1]+5]
	// the rotation of the chord, on the turn nearest to that of the nodes (a bar may turn more than once)
	alpha := math.Atan2(s, c) - b.beta0
	mean := (r1 + r2) / 2
	alpha += 2 * math.Pi * math.Round((mean-alpha)/(2*math.Pi))
	th1, th2 := r1-alpha, r2-alpha
	ul := dl2 / (l + b.L)
	b.N = b.ea*ul - lam*b.n0
	b.M1 = b.ei*(4*th1+2*th2) + lam*b.mz0
	b.M2 = b.ei*(2*th1+4*th2) - lam*b.mz0
	b.l, b.beta, b.th = l, b.beta0+alpha, [2]float64{th1, th2}
	rv := [6]float64{-c, -s, 0, c, s, 0}
	zv := [6]float64{s, -c, 0, -s, c, 0}
	var B [3][6]float64
	B[0] = rv
	for i := range 6 {
		B[1][i] = -zv[i] / l
		B[2][i] = -zv[i] / l
	}
	B[1][2], B[2][5] = 1, 1
	q := [3]float64{b.N, b.M1, b.M2}
	for i := range 6 {
		f[i] = B[0][i]*q[0] + B[1][i]*q[1] + B[2][i]*q[2]
	}
	if k == nil {
		return f
	}
	D := [3][3]float64{{b.ea, 0, 0}, {0, 4 * b.ei, 2 * b.ei}, {0, 2 * b.ei, 4 * b.ei}}
	msum := (b.M1 + b.M2) / (l * l)
	for i := range 6 {
		for j := range 6 {
			v := b.N / l * zv[i] * zv[j]
			v += msum * (rv[i]*zv[j] + zv[i]*rv[j])
			for a := range 3 {
				for d := range 3 {
					v += B[a][i] * D[a][d] * B[d][j]
				}
			}
			k[i*6+j] = v
		}
	}
	return f
}

// beamDofs are the degrees of freedom of a FRAME2D sub-element.
func beamDofs(b *geoBeam) [6]int {
	a, c := 6*b.n[0], 6*b.n[1]
	return [6]int{a, a + 1, a + 5, c, c + 1, c + 5}
}

func trussDofs(t *geoTruss) [6]int {
	a, c := 6*t.n[0], 6*t.n[1]
	return [6]int{a, a + 1, a + 2, c, c + 1, c + 2}
}

// each evaluates every element, giving its forces (and tangent, with k) on its degrees of freedom.
func (p *geoProblem) each(lam float64, tangent bool, out func(dofs [6]int, f [6]float64, k *[36]float64)) {
	var k *[36]float64
	if tangent {
		k = &[36]float64{}
	}
	for _, t := range p.trusses {
		out(trussDofs(t), p.truss(t, lam, k), k)
	}
	for _, b := range p.beams {
		out(beamDofs(b), p.beam(b, lam, k), k)
	}
}

func (p *geoProblem) evaluate(lambda float64) {
	s := p.s
	p.lam = lambda
	for d, e := range s.eq {
		if e == -1 {
			p.u[d] = lambda * p.fixed[d]
		}
	}
	clear(p.fint)
	p.each(lambda, false, func(dofs [6]int, f [6]float64, _ *[36]float64) {
		for i, d := range dofs {
			p.fint[d] += f[i]
		}
	})
	for _, sp := range s.springs {
		for i, di := range sp.dofs {
			for j, dj := range sp.dofs {
				p.fint[di] += sp.k[i*sp.n+j] * p.u[dj]
			}
		}
	}
	p.scale = 0
	for d, e := range s.eq {
		if e >= 0 {
			p.r[e] = lambda*p.F[d] - p.fint[d]
			p.scale = math.Max(p.scale, math.Max(math.Abs(lambda*p.F[d]), math.Abs(p.fint[d])))
		}
	}
}

func (p *geoProblem) residual() float64 {
	out := 0.0
	for _, v := range p.r {
		out = math.Max(out, math.Abs(v))
	}
	if p.scale == 0 {
		return out
	}
	return out / p.scale
}

func (p *geoProblem) outOfBalance() float64      { return math.Sqrt(dotf(p.r, p.r)) }
func (p *geoProblem) outOfBalanceOn(r []float64) { copy(r, p.r) }

func (p *geoProblem) tangent(k *skyline[float64]) {
	s := p.s
	add := func(dofs []int, kk func(i, j int) float64) {
		for i, di := range dofs {
			ei := s.eq[di]
			if ei < 0 {
				continue
			}
			for j, dj := range dofs {
				if ej := s.eq[dj]; ej >= ei {
					k.add(ei, ej, kk(i, j))
				}
			}
		}
	}
	p.each(p.lam, true, func(dofs [6]int, _ [6]float64, kt *[36]float64) {
		add(dofs[:], func(i, j int) float64 { return kt[i*6+j] })
	})
	for _, sp := range s.springs {
		add(sp.dofs, func(i, j int) float64 { return sp.k[i*sp.n+j] })
	}
}

func (p *geoProblem) correct(*skyline[float64], []float64) {}
func (p *geoProblem) save() any                            { return append([]float64(nil), p.u...) }
func (p *geoProblem) restore(state any)                    { copy(p.u, state.([]float64)) }

func (p *geoProblem) advance(from any, du []float64, alpha float64) {
	u0 := from.([]float64)
	for d, e := range p.s.eq {
		if e >= 0 {
			p.u[d] = u0[d] + alpha*du[e]
		}
	}
}

// stepLength: the largest translation against a tenth of the size of the structure, and the largest rotation against
// half a radian (the solver's maxStep is 1).
func (p *geoProblem) stepLength(du []float64) float64 {
	big := 0.0
	for d, e := range p.s.eq {
		if e < 0 {
			continue
		}
		if d%6 < 3 {
			big = math.Max(big, math.Abs(du[e])/p.size)
		} else {
			big = math.Max(big, math.Abs(du[e])/0.5)
		}
	}
	return big
}

// geometric is the static analysis with large displacements.
func (s *system) geometric(ctx context.Context) (*Result, error) {
	m := s.m
	begin := time.Now()
	s.staticRHS() // the profile of the tangent, and the pieces' loads
	p := s.newGeoProblem()
	ns := &nlSolver{n: s.k.n, k: s.k, tol: m.geo.tol, maxIter: m.geo.maxIter, maxStep: 1, what: "nonlinear", maxLoad: 1 / float64(m.geo.increments),
		scaled: true, energy: true}
	if dl, ok := ctx.Deadline(); ok {
		ns.soft = begin.Add(dl.Sub(begin) * 85 / 100)
	}
	conv := &Convergence{}
	err := ns.ramp(ctx, p, conv)
	if err != nil && err != errNoConvergence {
		return nil, err
	}
	p.evaluate(1)
	conv.Residual = p.residual()
	conv.Converged = err == nil
	lam := conv.Load
	if !conv.Converged {
		p.evaluate(lam)
	}
	// the results: the displacements reached; the internal forces as forces of the elements on the nodes (extra),
	// and the elements' pieces with the loads reached only, so the reactions are internal − external forces
	copy(s.u, p.u)
	s.extra = append([]float64(nil), p.fint...)
	for _, sp := range s.springs { // the springs take their part through their pieces
		for i, di := range sp.dofs {
			for j, dj := range sp.dofs {
				s.extra[di] -= sp.k[i*sp.n+j] * p.u[dj]
			}
		}
	}
	for i, piece := range s.pieces {
		q := *piece
		q.k = make([]float64, len(piece.k))
		q.f = make([]float64, len(piece.f))
		s.pieces[i] = &q
	}
	for d := range p.F {
		s.nodal[d] = lam * p.F[d]
	}
	s.geo = p
	r := s.result()
	r.Solver, r.Convergence = "Newton-Raphson", conv
	switch {
	case conv.Converged:
	case conv.TimedOut:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis was stopped by the time limit after %d iterations, at %.0f%% of the loads: "+
			"the results are those of that fraction", conv.Iterations, 100*lam))
	default:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis did not reach equilibrium beyond %.0f%% of the loads (after %d iterations): "+
			"a limit load (buckling, snap-through) or a mechanism; the results are those of that fraction", 100*lam, conv.Iterations))
	}
	return r, nil
}

// axial is the axial force of a truss element at its ends.
func (p *geoProblem) axial(k int) (x, n []float64) {
	t := p.trussOf[k]
	return []float64{0, t.L}, []float64{t.N, t.N}
}

// recover sets the fields along a FRAME2D sub-element: the forces in the axes of its chord now, with its loads turned
// with it, and the displacements in the axes given.
func (p *geoProblem) recover(sub *subElement) {
	b := p.beamOf[sub]
	lam := p.lam
	alpha := b.beta - b.beta0
	ca, sa := math.Cos(alpha), math.Sin(alpha)
	// a vector in the local axes given, in those of the chord now
	turn := func(x, y float64) (float64, float64) { return ca*x + sa*y, -sa*x + ca*y }
	var end [12]float64
	v := (b.M1 + b.M2) / b.l
	end[0], end[1], end[5] = -b.N, v, b.M1
	end[6], end[7], end[11] = b.N, -v, b.M2
	for _, at := range []int{0, 6} {
		x, y := turn(b.load[at], b.load[at+1])
		end[at] -= lam * x
		end[at+1] -= lam * y
		end[at+5] -= lam * b.load[at+5]
	}
	var q0, q1 [6]float64
	q0[0], q0[1] = turn(sub.q0[0], sub.q0[1])
	q1[0], q1[1] = turn(sub.q1[0], sub.q1[1])
	q0[5], q1[5] = sub.q0[5], sub.q1[5]
	load := func(c int) poly {
		return poly{lam * q0[c], lam * (q1[c] - q0[c]) / sub.L}
	}
	n := load(0).integral(end[0]).scale(-1)
	vy := load(1).integral(end[1])
	mz := vy.integral(-end[5]).add(load(5).integral(0).scale(-1))
	// the displacement of a point at ξ = x/L: u₁ + ξ·u₂₁ + v(ξ)·n, v the cubic of the local rotations, n the normal
	// of the chord now; in the axes given
	g := b.el.bar
	u1 := vec3{p.u[6*b.n[0]], p.u[6*b.n[0]+1]}
	u21 := vec3{p.u[6*b.n[1]], p.u[6*b.n[1]+1]}.sub(u1)
	normal := vec3{-math.Sin(b.beta), math.Cos(b.beta)}
	th1, th2 := b.th[0], b.th[1]
	vc := [4]float64{0, b.l * th1, b.l * (-2*th1 - th2), b.l * (th1 + th2)} // v in powers of ξ
	disp := func(axis vec3) poly {
		out := make(poly, 4)
		out[0] = u1.dot(axis)
		out[1] = u21.dot(axis)
		for i := range 4 {
			out[i] += vc[i] * normal.dot(axis)
		}
		for i := range out {
			out[i] /= math.Pow(sub.L, float64(i))
		}
		return out
	}
	sub.fields = &barFields{f: [10]poly{n, vy, nil, nil, nil, mz, disp(g.axes[0]), disp(g.axes[1]), nil, nil}}
}

// geoOptions are the keys of a static analysis with geometry "nonlinear".
type geoOptions struct {
	on         bool
	tol        float64
	maxIter    int
	increments int
}

// readGeometry reads analysis.geometry and its keys.
func (m *Model) readGeometry(a *object) {
	if !a.has("geometry") {
		for _, k := range []string{"increments", "tolerance", "maxIterations"} {
			if a.has(k) && m.Analysis != "membrane" {
				a.used[k] = true
				a.fail(k, "applies to geometry nonlinear only")
			}
		}
		return
	}
	if a.oneOf("geometry", "linear", "linear", "nonlinear") != "nonlinear" {
		return
	}
	if m.Analysis != "static" || m.Problem != "structural" {
		a.fail("geometry", "nonlinear applies to the static analysis of a structural problem")
		return
	}
	m.geo = geoOptions{on: true, increments: a.integer("increments", 1, 1, 10000), maxIter: a.integer("maxIterations", 50, 1, 10000),
		tol: a.numOr("tolerance", 1e-8)}
	if m.geo.tol <= 0 || m.geo.tol >= 1 {
		a.fail("tolerance", "must be between 0 and 1")
	}
}

// checkGeometry tells of what the nonlinear analysis does not take.
func (m *Model) checkGeometry(e *errorList) {
	if !m.geo.on {
		return
	}
	for k, el := range m.elems {
		path := fmt.Sprintf("elements[%d]", k)
		switch {
		case el.typ.name != "TRUSS2D" && el.typ.name != "TRUSS3D" && el.typ.name != "FRAME2D":
			e.add(path, "geometry nonlinear takes TRUSS2D, TRUSS3D and FRAME2D elements, not %s", el.typ.name)
			return
		case el.bar.arm != [2]vec3{}:
			e.add(path, "geometry nonlinear takes no offsets")
			return
		}
		if _, ok := m.foundations[k]; ok {
			e.add(path, "geometry nonlinear takes no elastic foundation")
			return
		}
	}
}
