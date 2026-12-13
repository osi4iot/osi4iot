package fem

import (
	"context"
	"fmt"
	"math"
	"time"
)

// The nonlinear transient analysis of the elements of the static one (analysis.type "transient", geometry
// "nonlinear"): the same elements (geometric.go) integrated in time by the energy-conserving scheme (energy.go). Each
// element gives its measures of deformation and its strain energy:
//   - TRUSS2D/TRUSS3D: the Green strain, W = L·(½·EA·ε² − N₀·ε);
//   - FRAME2D: the local stretch and rotations (u, θ₁, θ₂) of its co-rotational beam, W = ½·dᵀ·D·d with its thermal
//     actions;
//   - FRAME3D and SHELL3D: the local deformations ū, θ̄ of the EICR, W = ½·ūᵀ·K̄·ū − f̄ₜᵀ·ū;
//   - the continuum: the Green strain at each point, W = Σ ½·(E − E₀)ᵀ·D·(E − E₀)·w;
//   - the springs: their displacements, W = ½·uᵀ·K·u.

type trussItem struct {
	p *geoProblem
	t *geoTruss
}

func (it trussItem) dofs() []int   { d := trussDofs(it.t); return d[:] }
func (it trussItem) linear() bool  { return true }
func (it trussItem) size() float64 { return it.t.L }
func (it trussItem) strain() ([]float64, []float64) {
	t := it.t
	_, x21, dl2 := it.p.chord(t.n[0], t.n[1])
	b := make([]float64, 6)
	for c := range 3 {
		b[c], b[3+c] = -x21[c]/(t.L*t.L), x21[c]/(t.L*t.L)
	}
	return []float64{dl2 / (2 * t.L * t.L)}, b
}
func (it trussItem) law(d []float64) ([]float64, float64) {
	t, e := it.t, d[0]
	return []float64{t.L * (t.ea*e - t.n0)}, t.L * (t.ea*e*e/2 - t.n0*e)
}
func (it trussItem) stiffness([]float64) []float64 { return []float64{it.t.L * it.t.ea} }
func (it trussItem) geometric(s []float64, add func(i, j int, v float64)) {
	g := s[0] / (it.t.L * it.t.L) // ∂²ε = [I, −I; −I, I]/L²
	for c := range 3 {
		add(c, c, g)
		add(3+c, 3+c, g)
		add(c, 3+c, -g)
		add(3+c, c, -g)
	}
}

type beamItem struct {
	p *geoProblem
	b *geoBeam
}

func (it beamItem) dofs() []int   { d := beamDofs(it.b); return d[:] }
func (it beamItem) linear() bool  { return true }
func (it beamItem) size() float64 { return it.b.L }
func (it beamItem) strain() ([]float64, []float64) {
	d, B, _, _ := it.p.beamStrain(it.b)
	out := make([]float64, 0, 18)
	for _, row := range B {
		out = append(out, row[:]...)
	}
	return d[:], out
}
func (it beamItem) law(d []float64) ([]float64, float64) {
	b := it.b
	u, t1, t2 := d[0], d[1], d[2]
	s := []float64{b.ea*u - b.n0, b.k4*t1 + b.k2*t2 + b.mz0, b.k2*t1 + b.k4*t2 - b.mz0}
	w := b.ea*u*u/2 - b.n0*u + (b.k4*t1*t1+2*b.k2*t1*t2+b.k4*t2*t2)/2 + b.mz0*(t1-t2)
	return s, w
}
func (it beamItem) stiffness([]float64) []float64 {
	b := it.b
	return []float64{b.ea, 0, 0, 0, b.k4, b.k2, 0, b.k2, b.k4}
}

// geometric: ∂²l = z·zᵀ/l and ∂²θᵢ = −∂²β = (r·zᵀ + z·rᵀ)/l².
func (it beamItem) geometric(s []float64, add func(i, j int, v float64)) {
	_, _, rv, zv := it.p.beamStrain(it.b)
	l := it.b.l
	for i := range 6 {
		for j := range 6 {
			add(i, j, s[0]/l*zv[i]*zv[j]+(s[1]+s[2])/(l*l)*(rv[i]*zv[j]+zv[i]*rv[j]))
		}
	}
}

type corotItem struct {
	p *geoProblem
	c *geoCorot
}

func (it corotItem) dofs() []int  { return corotDofs(it.c) }
func (it corotItem) linear() bool { return true }
func (it corotItem) size() float64 {
	h := 0.0
	for _, x := range it.c.x0 {
		h = math.Max(h, 2*x.norm())
	}
	return h
}
func (it corotItem) strain() ([]float64, []float64) {
	c := it.c
	c.wantB = true
	it.p.corot(c, 1, nil)
	c.wantB = false
	return append([]float64(nil), c.ud...), append([]float64(nil), c.B...)
}
func (it corotItem) law(d []float64) ([]float64, float64) {
	c := it.c
	m := c.size()
	s := make([]float64, m)
	w := 0.0
	for i := range m {
		s[i] = -c.fth[i]
		for j := range m {
			s[i] += c.k[i*m+j] * d[j]
		}
		w += (s[i] - c.fth[i]) * d[i] / 2
	}
	return s, w
}
func (it corotItem) stiffness([]float64) []float64 { return it.c.k }

// geometric: the co-rotational tangent without K̄, with the stresses given (Felippa and Haugen's K_GR + K_GP + K_GM).
func (it corotItem) geometric(s []float64, add func(i, j int, v float64)) {
	c := it.c
	m := c.size()
	k := make([]float64, m*m)
	c.stress, c.geomOnly = s, true
	it.p.corot(c, 1, k)
	c.stress, c.geomOnly = nil, false
	for i := range m {
		for j := range m {
			add(i, j, k[i*m+j])
		}
	}
}

type solidItem struct {
	p *geoProblem
	e *geoSolid
}

func (it solidItem) dofs() []int   { return it.e.dofs }
func (it solidItem) linear() bool  { return true }
func (it solidItem) size() float64 { return 0 }
func (it solidItem) strain() ([]float64, []float64) {
	e := it.e
	nv, nd := len(e.voigt()), len(e.dofs)
	b := make([][]float64, nv)
	for i := range b {
		b[i] = make([]float64, nd)
	}
	var d, out []float64
	for q := range e.pts {
		_, E := e.point(it.p.u, q, b)
		d = append(d, E[:nv]...)
		for _, row := range b {
			out = append(out, row...)
		}
	}
	return d, out
}
func (it solidItem) law(d []float64) ([]float64, float64) {
	e := it.e
	vg := e.voigt()
	nv := len(vg)
	s := make([]float64, len(d))
	w := 0.0
	var alpha [enhancedModes]float64
	if e.enh != nil { // its incompatible modes, in equilibrium with d: W is quadratic in d still (enhanced.go)
		for q, pt := range e.pts {
			for i := range alpha {
				for v := range nv {
					x := d[q*nv+v]
					if v < 3 {
						x -= e.th * pt.a
					}
					alpha[i] -= e.enh.g[q][i][v] * x
				}
			}
		}
	}
	for q, pt := range e.pts {
		var el, all [6]float64
		for v, ab := range vg {
			el[v] = d[q*nv+v]
			if ab[0] == ab[1] {
				el[v] -= e.th * pt.a
			}
		}
		all = el
		if e.enh != nil {
			for v := range nv {
				for i, a := range alpha {
					all[v] += e.enh.m[q][v][i] * a
				}
			}
		}
		for v := range nv {
			x := 0.0
			for u := range nv {
				x += e.d[v][u] * all[u]
			}
			s[q*nv+v] = pt.w * x
			w += pt.w * x * el[v] / 2
		}
	}
	return s, w
}
func (it solidItem) stiffness(d []float64) []float64 {
	e := it.e
	nv, n := len(e.voigt()), len(d)
	k := make([]float64, n*n)
	for q, pt := range e.pts {
		for v := range nv {
			for u := range nv {
				k[(q*nv+v)*n+q*nv+u] = pt.w * e.d[v][u]
			}
		}
	}
	if x := e.enh; x != nil { // less Pᵀ·K⁻¹·P, P = w·Mᵀ·D and g = K⁻¹·P
		for q, pt := range e.pts {
			var p [enhancedModes][6]float64
			for i := range p {
				for v := range nv {
					for u := range nv {
						p[i][v] += pt.w * x.m[q][u][i] * e.d[u][v]
					}
				}
			}
			for r := range e.pts {
				for v := range nv {
					for u := range nv {
						for i := range p {
							k[(q*nv+v)*n+r*nv+u] -= p[i][v] * x.g[r][i][u]
						}
					}
				}
			}
		}
	}
	return k
}

// geometric: Σ S·∂²E = (∇Nᵢ·S·∇Nⱼ)·I at each point.
func (it solidItem) geometric(s []float64, add func(i, j int, v float64)) {
	e := it.e
	vg := e.voigt()
	nv, dim := len(vg), e.dim
	for q, pt := range e.pts {
		var st [3][3]float64
		for v, ab := range vg {
			st[ab[0]][ab[1]], st[ab[1]][ab[0]] = s[q*nv+v], s[q*nv+v]
		}
		for i, gi := range pt.grad {
			for j, gj := range pt.grad {
				x := 0.0
				for a := range dim {
					for c := range dim {
						x += gi[a] * st[a][c] * gj[c]
					}
				}
				for c := range dim {
					add(dim*i+c, dim*j+c, x)
				}
				if e.axis {
					add(dim*i, dim*j, pt.hoop[i]*st[2][2]*pt.hoop[j])
				}
			}
		}
	}
}

type springItem struct {
	p  *geoProblem
	sp *piece
}

func (it springItem) dofs() []int   { return it.sp.dofs }
func (it springItem) linear() bool  { return true }
func (it springItem) size() float64 { return 0 }
func (it springItem) strain() ([]float64, []float64) {
	n := it.sp.n
	d := make([]float64, n)
	b := make([]float64, n*n)
	for i, di := range it.sp.dofs {
		d[i] = it.p.u[di]
		b[i*n+i] = 1
	}
	return d, b
}
func (it springItem) law(d []float64) ([]float64, float64) {
	n := it.sp.n
	s := make([]float64, n)
	w := 0.0
	for i := range n {
		for j := range n {
			s[i] += it.sp.k[i*n+j] * d[j]
		}
		w += s[i] * d[i] / 2
	}
	return s, w
}
func (it springItem) stiffness([]float64) []float64                  { return it.sp.k }
func (it springItem) geometric([]float64, func(i, j int, v float64)) {}

func (p *geoProblem) items() []ecItem {
	var out []ecItem
	for _, t := range p.trusses {
		out = append(out, trussItem{p, t})
	}
	for _, b := range p.beams {
		out = append(out, beamItem{p, b})
	}
	for _, c := range p.corots {
		out = append(out, corotItem{p, c})
	}
	for _, e := range p.solids {
		out = append(out, solidItem{p, e})
	}
	for _, sp := range p.s.linearSprings() {
		out = append(out, springItem{p, sp})
	}
	for _, g := range p.joints {
		out = append(out, jointItem{p, g})
	}
	return out
}

func (p *geoProblem) component(dof int) int { return dof % 6 }

func (p *geoProblem) equation(dof int) int {
	if e := p.s.eq[dof]; e >= 0 {
		return e
	}
	return -1
}

// increment is the state now less from: the translations (and in 2D the rotations), and in 3D the spin of each node,
// R = exp(Δθ)·R₀.
func (p *geoProblem) increment(from any, dq []float64) {
	st := from.(geoState)
	for d, e := range p.s.eq {
		if e >= 0 && (p.rot == nil || d%6 < 3) {
			dq[e] = p.u[d] - st.u[d]
		}
	}
	for n := range p.rot {
		w := logRot(p.rot[n].mul(st.rot[n].t()))
		for c := range 3 {
			if e := p.s.eq[6*n+3+c]; e >= 0 {
				dq[e] = w[c]
			}
		}
	}
	localDisp(p.s.skew, dq)
}

// roundingFloor is the rounding of the internal forces over the tolerance: that of the co-rotational elements, and
// that of the stretch of the trusses and FRAME2D under the large displacements of a dynamics (l² − L² = 2·X·u + u·u
// rounds to eps·(|X| + |u|)·|u|, which a stiff member multiplies).
func (p *geoProblem) roundingFloor() float64 {
	const eps = 16 * 0x1p-52
	floor := p.noise * p.s.m.geo.tol
	for _, t := range p.trusses {
		X, u := p.x0[t.n[1]].sub(p.x0[t.n[0]]).norm(), p.disp(t.n[1]).sub(p.disp(t.n[0])).norm()
		floor = math.Max(floor, eps*t.ea*(X+u)*u/(t.L*t.L))
	}
	for _, b := range p.beams {
		X, u := p.x0[b.n[1]].sub(p.x0[b.n[0]]).norm(), p.disp(b.n[1]).sub(p.disp(b.n[0])).norm()
		floor = math.Max(floor, eps*b.ea*(X+u)*u/(2*b.L))
	}
	if p.s.con != nil {
		floor = math.Max(floor, p.s.con.rounding(p.u))
		if dc := p.s.con.dual; dc != nil {
			floor = math.Max(floor, dc.rounding(p.u))
		}
	}
	return floor / p.s.m.geo.tol
}

// geoTransient is the nonlinear transient analysis.
func (s *system) geoTransient(ctx context.Context) (*Result, error) {
	m, d := s.m, &s.m.dyn
	begin := time.Now()
	r, err := s.newResponse(ctx)
	if err != nil {
		return nil, err
	}
	ray, err := r.rayleigh(ctx)
	if err != nil {
		return nil, err
	}
	p := s.newGeoProblem()
	n := s.k.n
	// the loads of each case on every degree of freedom (for the reactions)
	caseLoads := make([][]float64, len(r.cases))
	for c, x := range r.cases {
		f := append([]float64(nil), x.nodal...)
		for _, piece := range x.sys.pieces[:x.sys.nElem] {
			for i, dof := range piece.dofs {
				f[dof] += piece.f[i]
			}
		}
		caseLoads[c] = f
	}
	ns := &nlSolver{n: n, first: s.k.first, k: newSkyline[float64](s.k.first), tol: m.geo.tol, maxIter: m.geo.maxIter, maxStep: 1,
		what: "nonlinear dynamics"}
	if dl, ok := ctx.Deadline(); ok {
		ns.soft = begin.Add(dl.Sub(begin) * 85 / 100)
	}
	conv := &Convergence{Stages: 1}
	s.con = newContactRun(m, len(s.u))
	p.addDual(ns)
	// the initial state
	v := make([]float64, n)
	for e, dof := range s.dofOf {
		v[e] = d.v0[dof]
		if x, ok := d.u0[dof]; ok {
			p.u[dof] = x
		}
	}
	for nd := range p.rot {
		p.rot[nd] = expRot(vec3{p.u[6*nd+3], p.u[6*nd+4], p.u[6*nd+5]})
	}
	if d.fromStatic { // in equilibrium under the loads at t = 0
		f0 := globalForceCopy(s.skew, r.load(0, false))
		p.fscale = r.factors(0)
		clear(p.F)
		for e, dof := range s.dofOf {
			p.F[dof] = f0[e]
		}
		st := &nlSolver{n: ns.n, first: ns.first, k: ns.k, tol: m.geo.tol, maxIter: m.geo.maxIter, maxStep: 1, what: "nonlinear",
			maxLoad: 1 / float64(m.geo.increments), scaled: true, energy: s.con == nil, watchdog: true, soft: ns.soft}
		if s.con != nil {
			st.after = func(lam float64) *branchStart {
				p.evaluate(lam)
				s.con.commit(p.u)
				return nil
			}
		}
		if err := st.ramp(ctx, p, conv); err != nil {
			if err == errNoConvergence {
				return nil, &SolveError{fmt.Sprintf("initial: static found no equilibrium beyond %.0f%% of the loads at t = 0", 100*conv.Load)}
			}
			return nil, err
		}
		conv.Stages++
	}
	mass := r.m
	if s.globalMass != nil {
		mass = s.globalMass
	}
	ec := newECDynamics(p, n, s.k.first, mass, nil, ray.Alpha, ray.Beta)
	ec.axes = s.skew
	ec.factor = func(t float64, cas int) float64 { return r.cases[cas].function.at(t) }
	load := func(t float64) []float64 { return globalForceCopy(s.skew, r.load(t, true)) }
	energy := &EnergyHistory{}
	work, lost := 0.0, 0.0
	acc := make([]float64, n)
	r.warnSpacing()
	beginSeries(r.series)
	next := 0
	full := func(x []float64) []float64 {
		out := make([]float64, len(s.u))
		for e, dof := range s.dofOf {
			out[dof] = x[e]
		}
		return out
	}
	// refresh sets the system to the state now at t, for its results: the elements' fields, their loads, the internal
	// and inertia forces (the reactions are those less the loads)
	refresh := func(t float64, v, a []float64) {
		factors := r.factors(t)
		p.fscale = factors
		r.mixAll(factors, nil)
		for _, b := range p.beams {
			copy(b.load[:], b.sub.f[:])
		}
		for _, c := range p.corots {
			if c.sub != nil {
				copy(c.load, c.sub.f[:])
			}
		}
		p.evaluate(1)
		if dc := p.dual(); dc != nil {
			dc.report()
		}
		copy(s.u, p.u)
		s.geo = p
		inertia := full(a)
		if g := r.ground(t); g != 0 {
			for dof := range r.iota {
				inertia[dof] += g * r.iota[dof]
			}
		}
		vel := full(v)
		s.extra = append([]float64(nil), p.fint...)
		for _, sp := range s.linearSprings() {
			for i, di := range sp.dofs {
				for j, dj := range sp.dofs {
					s.extra[di] -= sp.k[i*sp.n+j] * p.u[dj]
				}
			}
		}
		for _, mp := range s.mass {
			for i, di := range mp.dofs {
				for j, dj := range mp.dofs {
					if s.eq[di] != -2 {
						s.extra[di] += mp.k[i*mp.n+j] * (inertia[dj] + ray.Alpha*vel[dj])
					}
				}
			}
		}
		for dof := range s.nodal {
			s.nodal[dof] = 0
			for c, f := range factors {
				s.nodal[dof] += f * caseLoads[c][dof]
			}
			if p.fol != nil {
				s.nodal[dof] += p.fol[dof]
			}
		}
		for i, piece := range s.pieces {
			q := *piece
			q.k = make([]float64, len(piece.k))
			q.f = make([]float64, len(piece.f))
			s.pieces[i] = &q
		}
	}
	shot := func(t float64, v, a []float64) {
		state := p.save()
		vv, aa := append([]float64(nil), v...), append([]float64(nil), a...)
		apply := func() {
			p.restore(state)
			refresh(t, vv, aa)
		}
		apply()
		s.shot, s.shotLoads = append([]float64(nil), s.u...), apply
		s.shots = append(s.shots, viewerShot{u: s.shot, loads: apply})
		x := s.result()
		snap := Snapshot{Time: t, Nodes: x.Nodes, Reactions: x.Reactions, Elements: x.Elements, Gauss: x.Gauss, Shells: x.Shells}
		vel, ac := full(v), full(a)
		for k, name := range []string{"vx", "vy", "vz"} {
			if _, ok := x.Nodes[dofNames[k]]; !ok {
				continue
			}
			vs, as := make([]float64, len(m.Nodes)), make([]float64, len(m.Nodes))
			for nd := range vs {
				vs[nd], as[nd] = vel[6*nd+k], ac[6*nd+k]
			}
			x.Nodes[name], x.Nodes["a"+name[1:]] = vs, as
		}
		r.result.Snapshots = append(r.result.Snapshots, snap)
	}
	u := make([]float64, n)
	record := func(i int, t float64) {
		kept := i%d.every == 0 || i == d.steps
		for e, dof := range s.dofOf {
			u[e] = p.u[dof]
		}
		refresh(t, v, acc)
		track(r.series, r.values(u, v, acc, r.factors(t), r.ground(t)), i == 0, t, kept)
		if kept {
			r.result.Time = append(r.result.Time, t)
			energy.add(ec.kinetic(v), ec.strainEnergy(), work, lost)
		}
		for next < len(d.times) && int(math.Round(d.times[next]/d.dt)) <= i {
			shot(t, v, acc)
			next++
		}
	}
	acc = ec.initial(ctx, load(0), v)
	record(0, 0)
	reached := d.steps
	for i := 1; i <= d.steps; i++ {
		t0 := float64(i-1) * d.dt
		v1, a1, w, l, err := ec.step(ctx, ns, conv, t0, d.dt, v, load, 0)
		if err == errNoConvergence {
			reached = i - 1
			break
		}
		if err != nil {
			return nil, err
		}
		v, acc = v1, a1
		work, lost = work+w, lost+l
		record(i, float64(i)*d.dt)
	}
	m.loadCase(0)
	endSeries(r.series, r.result.Summary)
	energy.finish()
	res := r.result
	res.Solver, res.Convergence, res.Energy = "energy-conserving", conv, energy
	conv.Converged = reached == d.steps
	conv.Load = float64(reached) / float64(d.steps)
	if !conv.Converged {
		why := "Newton did not converge even with a 64th of dt"
		if conv.TimedOut {
			why = "the time limit stopped it"
		}
		res.Warnings = append(res.Warnings, fmt.Sprintf("the analysis stopped at t = %.4g, step %d of %d: %s; the results are those up to then",
			float64(reached)*d.dt, reached, d.steps, why))
	}
	return res, nil
}

// checkGeoTransient tells of what the nonlinear transient does not take: modal superposition, Newmark's parameters
// (the scheme has none), the changes of temperature and prescribed displacements that are not zero.
func (m *Model) checkGeoTransient(e *errorList) {
	d := &m.dyn
	if m.coupled { // thermomechanics.go
		return
	}
	if d.method == "modal" {
		e.add("analysis.method", "geometry nonlinear integrates the whole structure: method direct")
	}
	if d.gamma != 0.5 || d.beta != 0.25 {
		e.add("analysis.newmark", "geometry nonlinear uses the energy-conserving scheme, which has no gamma nor beta")
	}
	if d.damping.kind == "ratios" {
		e.add("analysis.damping", "geometry nonlinear takes a ratio or rayleigh damping")
	}
	if d.method == "explicit" {
		m.checkExplicit(e)
	}
	for _, n := range sortedKeys(m.fixed) {
		for _, v := range m.fixed[n] {
			if v != 0 && d.method != "explicit" {
				e.add("supports", "the nonlinear transient takes no prescribed displacements that are not zero (node %d)", n)
				return
			}
		}
	}
	if len(m.cases) > 0 {
		m.saveCase()
	}
	for c := range m.cases {
		lc := &m.cases[c]
		hot := false
		for _, t := range lc.dT {
			hot = hot || t != 0
		}
		for _, el := range lc.elems {
			hot = hot || el.dT != [3]float64{}
		}
		if hot {
			e.add("loads", "the nonlinear transient takes no changes of temperature")
			return
		}
	}
}
