package fem

import (
	"context"
	"fmt"
	"math"
	"time"
)

// Explicit dynamics (fem/FORMAT.md §6.4b): the transient with geometry nonlinear and method "explicit" integrates a
// model of shells by central differences with the mass lumped (T. Belytschko, W. K. Liu and B. Moran, *Nonlinear
// Finite Elements for Continua and Structures*, §6.2): each substep
//
//	v(n+½) = v(n−½) + Δt·a(n),  u(n+1) = u(n) + Δt·v(n+½),  R(n+1) = exp(Δt·ω(n+½))·R(n),
//	a(n+1) = M⁻¹·(f_ext − f_int − f_contact − f_damping)(n+1),
//
// without any system to solve: the internal forces of the co-rotational shells (corotational.go), elastic or
// elastoplastic (shell_plastic.go: every substep is a step reached), the contact of the shells with their thickness
// and the loads. The spins are those of the nodes in global axes, with a rotary inertia the same about any axis (so
// Euler's equations have no gyroscopic term); it is raised to explicitInertia·m·A of each shell at its nodes, so that
// the rotations, the drilling one among them, do not make the stable step smaller than that of the translations (as
// the explicit codes do: the inertia of the rotations of a thin shell, ρ·t³/12, is a small part of its kinetic
// energy). The stable step is 2/ω_max (less with stiffness damping), ω_max bounded by the greatest of the frequencies
// of each element alone with its share of the lumped mass (Irons; Hughes, *The Finite Element Method*, §9.2), found
// by power iteration on its elastic stiffness; the substep is explicitSafety of it, dt of the results divided evenly.

const (
	explicitSafety   = 0.85
	explicitInertia  = 1.0 / 8
	explicitMaxSteps = 500_000_000 // substeps × elements
	contactStiffness = 0.1         // the penalty of the contact: this times the mass of the node over Δt²
	contactDamping   = 0.2         // and its damping, a ratio of the critical one
)

// ExplicitResult tells how the explicit integration went: the substep and the stable one it comes from, the substeps
// in each step of the results, and drive, the force of the supports that move (the sum of their reactions, global
// axes) at each instant, its mean over the substeps of the step before it.
type ExplicitResult struct {
	Dt       float64      `json:"dt"`
	Stable   float64      `json:"stable"`
	Substeps int          `json:"substeps"`
	Drive    [][3]float64 `json:"drive,omitempty"`
}

// explicitMasses gives the lumped mass of each node and its rotary inertia (raised, see above).
func (s *system) explicitMasses() (mass, inertia []float64) {
	m := s.m
	mass, inertia = make([]float64, len(m.Nodes)), make([]float64, len(m.Nodes))
	for _, el := range m.elems {
		mt, jt := shellShare(el)
		for _, n := range el.nodes[:3] {
			mass[n] += mt
			inertia[n] += jt
		}
	}
	for n, x := range m.nodeMass {
		mass[n] += x.m
	}
	return mass, inertia
}

// shellShare is the mass and the rotary inertia that a shell gives each of its nodes.
func shellShare(el *element) (mt, jt float64) {
	rho := el.mat.Rho
	if math.IsNaN(rho) {
		rho = 0
	}
	t, area := el.sec.T, el.shell.area
	mt = rho * t * area / 3
	jt = mt * t * t / 12
	if el.law != nil && !el.law.plain {
		jt = el.law.rhoI * area / 3
	}
	return mt, math.Max(jt, explicitInertia*mt*area)
}

// explicitStable is the stable step of the central differences: 2/ω_max, with stiffness damping β
// 2/ω·(√(1+ξ²) − ξ), ξ = β·ω/2.
func (s *system) explicitStable(beta float64) float64 {
	worst := 0.0
	for _, el := range s.m.elems {
		k, _, _ := s.m.shellMatrices(el)
		mt, jt := shellShare(el)
		var w [18]float64 // D^-½
		for i := range 18 {
			if i%6 < 3 {
				w[i] = 1 / math.Sqrt(mt)
			} else {
				w[i] = 1 / math.Sqrt(jt)
			}
		}
		worst = math.Max(worst, largestEigen(&k, &w))
	}
	om := math.Sqrt(worst)
	xi := beta * om / 2
	return 2 / om * (math.Sqrt(1+xi*xi) - xi)
}

// largestEigen bounds the largest eigenvalue of D·K·D (K symmetric, D = diag(w)) by power iteration, raised a little
// for what the iteration has not reached, and never above Gershgorin's bound.
func largestEigen(k *[18][18]float64, w *[18]float64) float64 {
	var a [18][18]float64
	gersh := 0.0
	for i := range 18 {
		row := 0.0
		for j := range 18 {
			a[i][j] = w[i] * k[i][j] * w[j]
			row += math.Abs(a[i][j])
		}
		gersh = math.Max(gersh, row)
	}
	var x [18]float64
	for i := range x {
		x[i] = 1 + 0.1*float64(i%7) - 0.05*float64(i%3)
	}
	lam := 0.0
	for range 80 {
		var y [18]float64
		norm := 0.0
		for i := range 18 {
			for j := range 18 {
				y[i] += a[i][j] * x[j]
			}
			norm += y[i] * y[i]
		}
		norm = math.Sqrt(norm)
		if norm == 0 {
			return 0
		}
		xx, xy := 0.0, 0.0
		for i := range 18 {
			xx += x[i] * x[i]
			xy += x[i] * y[i]
			x[i] = y[i] / norm
		}
		lam = xy / xx
	}
	return math.Min(1.1*lam, gersh)
}

// explicit is the nonlinear transient by central differences.
func (s *system) explicit(ctx context.Context) (*Result, error) {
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
	nn := len(m.Nodes)
	N := len(s.u)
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
	mass, inertia := s.explicitMasses()
	for n := range nn {
		for c := range 6 {
			if s.eq[6*n+c] >= 0 && (c < 3 && mass[n] <= 0 || c >= 3 && inertia[n] <= 0) {
				return nil, &SolveError{fmt.Sprintf("node %d has no mass: the explicit method needs the density (rho) of every material", n)}
			}
		}
	}
	massOf := func(dof int) float64 {
		if dof%6 < 3 {
			return mass[dof/6]
		}
		return inertia[dof/6]
	}
	stable := s.explicitStable(ray.Beta)
	sub := max(1, int(math.Ceil(d.dt/(explicitSafety*stable))))
	if total := float64(sub) * float64(d.steps) * float64(len(m.elems)); total > explicitMaxSteps {
		return nil, &SolveError{fmt.Sprintf("the explicit integration would take %d substeps (the stable step is %.3g s) of %d shells: at most %d substeps × shells; give a shorter time, a coarser mesh or more density (mass scaling)",
			sub*d.steps, stable, len(m.elems), explicitMaxSteps)}
	}
	h := d.dt / float64(sub)
	end := float64(d.steps) * d.dt
	motion := func(t float64) float64 {
		if f := d.functions[d.motion]; f != nil {
			return f.at(t)
		}
		return t / end
	}
	con := s.newShellContact(mass, h)
	// the initial state
	v := make([]float64, N)
	for dof, x := range d.v0 {
		v[dof] = x
	}
	for dof, x := range d.u0 {
		p.u[dof] = x
	}
	for n := range p.rot {
		p.rot[n] = expRot(vec3{p.u[6*n+3], p.u[6*n+4], p.u[6*n+5]})
	}
	moving := map[int]bool{} // the nodes whose supports move
	for dof, x := range p.fixed {
		if s.eq[dof] == -1 && x != 0 {
			moving[dof/6] = true
		}
	}
	factors := func(t float64) []float64 { return r.factors(t) }
	fext := make([]float64, N)
	external := func(t float64) {
		clear(fext)
		for c, f := range factors(t) {
			if f == 0 {
				continue
			}
			for dof, x := range caseLoads[c] {
				fext[dof] += f * x
			}
		}
	}
	fint := make([]float64, N)
	prevInt := make([]float64, N)
	fc := make([]float64, N)
	damp := make([]float64, N)
	acc := make([]float64, N)
	// forces evaluates the state now at t (u and the rotations already set, v the velocities of the half step before):
	// the internal and contact forces, the damping and the accelerations of the free degrees of freedom
	forces := func(t float64, first bool) {
		p.evaluate(motion(t))
		parallelFor(len(s.j2s), 256, func(i int) { s.j2s[i].commit() })
		copy(prevInt, fint)
		copy(fint, p.fint)
		clear(fc)
		if con != nil {
			con.forces(p, v, fc)
		}
		external(t)
		for dof := range N {
			damp[dof] = 0
			if s.eq[dof] == -2 {
				continue
			}
			mm := massOf(dof)
			damp[dof] = ray.Alpha * mm * v[dof]
			if ray.Beta != 0 && !first {
				damp[dof] += ray.Beta * (fint[dof] - prevInt[dof]) / h
			}
			if s.eq[dof] >= 0 {
				acc[dof] = (fext[dof] - fint[dof] - fc[dof] - damp[dof]) / mm
			}
		}
	}
	lam0 := motion(0)
	forces(0, true)
	conv := &Convergence{Stages: 1}
	energy := &EnergyHistory{}
	work, strain, lost := 0.0, 0.0, 0.0
	info := &ExplicitResult{Dt: h, Stable: stable, Substeps: sub}
	driveSum := [3]float64{}
	drive := func() (f [3]float64) { // the reactions of the moving supports now
		for n := range moving {
			for c := range 3 {
				if s.eq[6*n+c] == -1 {
					f[c] += fint[6*n+c] + fc[6*n+c] + damp[6*n+c] - fext[6*n+c]
				}
			}
		}
		return f
	}
	vNow := make([]float64, N) // the velocities at the instant: v(n+½) + Δt/2·a(n+1)
	velocityNow := func() {
		for dof := range N {
			vNow[dof] = v[dof]
			if s.eq[dof] >= 0 {
				vNow[dof] += h / 2 * acc[dof]
			}
		}
	}
	kinetic := func() float64 {
		k := 0.0
		for dof, x := range vNow {
			if s.eq[dof] != -2 {
				k += massOf(dof) * x * x / 2
			}
		}
		return k
	}
	// the results at an instant
	for i, piece := range s.pieces {
		q := *piece
		q.k = make([]float64, len(piece.k))
		q.f = make([]float64, len(piece.f))
		s.pieces[i] = &q
	}
	refresh := func(t float64) {
		r.mixAll(factors(t), nil)
		copy(s.u, p.u)
		s.geo = p
		s.extra = make([]float64, N)
		for dof := range N {
			s.extra[dof] = fint[dof] + fc[dof] + damp[dof]
			if s.eq[dof] >= 0 {
				s.extra[dof] += massOf(dof) * acc[dof]
			}
		}
		copy(s.nodal, fext)
	}
	eqVec := func(x []float64) []float64 {
		out := make([]float64, len(s.dofOf))
		for e, dof := range s.dofOf {
			out[e] = x[dof]
		}
		return out
	}
	next := 0
	shot := func(t float64) {
		x := s.result()
		s.j2Results(x, &PlasticSummary{})
		if con != nil {
			x.Nodes["contactPressure"] = con.pressures()
		}
		for k, name := range []string{"vx", "vy", "vz"} {
			if _, ok := x.Nodes[dofNames[k]]; !ok {
				continue
			}
			vs, as := make([]float64, nn), make([]float64, nn)
			for nd := range vs {
				vs[nd], as[nd] = vNow[6*nd+k], acc[6*nd+k]
			}
			x.Nodes[name], x.Nodes["a"+name[1:]] = vs, as
		}
		// the instant keeps its nodes, reactions and, for the viewer, the von Mises stress of the faces of the shells
		// (not their forces and moments: many instants of a large model)
		snap := Snapshot{Time: t, Nodes: x.Nodes, Reactions: x.Reactions}
		r.result.Snapshots = append(r.result.Snapshots, snap)
		lean := &Result{Nodes: x.Nodes, Reactions: x.Reactions}
		if sh := x.Shells; sh != nil {
			lean.Shells = &ShellResults{}
			for _, f := range []struct{ from, to **ShellStress }{{&sh.Top, &lean.Shells.Top}, {&sh.Mid, &lean.Shells.Mid}, {&sh.Bottom, &lean.Shells.Bottom}} {
				if *f.from != nil {
					*f.to = &ShellStress{Smoothed: (*f.from).Smoothed}
				}
			}
		}
		u := append([]float64(nil), s.u...)
		s.shots = append(s.shots, viewerShot{u: u, loads: func() {}, result: lean})
	}
	record := func(i int, t float64) {
		velocityNow()
		refresh(t)
		kept := i%d.every == 0 || i == d.steps
		track(r.series, r.values(eqVec(p.u), eqVec(vNow), eqVec(acc), factors(t), 0), i == 0, t, kept)
		if kept {
			r.result.Time = append(r.result.Time, t)
			energy.add(kinetic(), strain, work, lost)
			f := drive()
			if i > 0 {
				f = [3]float64{driveSum[0] / float64(sub), driveSum[1] / float64(sub), driveSum[2] / float64(sub)}
			}
			info.Drive = append(info.Drive, [3]float64{round6(f[0]), round6(f[1]), round6(f[2])})
		}
		driveSum = [3]float64{}
		for next < len(d.times) && int(math.Round(d.times[next]/d.dt)) <= i {
			shot(t)
			next++
		}
	}
	r.warnSpacing()
	beginSeries(r.series)
	record(0, 0)
	_ = lam0
	soft := time.Time{}
	if dl, ok := ctx.Deadline(); ok {
		soft = begin.Add(dl.Sub(begin) * 85 / 100)
	}
	before := make([]float64, N)
	fBefore := make([]float64, N) // fint + fc + damp at n, for the work
	extBefore := make([]float64, N)
	reached := d.steps
	tNow := 0.0
steps:
	for i := 1; i <= d.steps; i++ {
		for j := range sub {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			first := i == 1 && j == 0
			copy(before, p.u)
			for dof := range N {
				fBefore[dof] = fint[dof] + fc[dof] + damp[dof]
			}
			copy(extBefore, fext)
			// the velocities of the half step and the motion
			for dof := range N {
				if s.eq[dof] >= 0 {
					if first {
						v[dof] += h / 2 * acc[dof]
					} else {
						v[dof] += h * acc[dof]
					}
				}
			}
			t1 := tNow + h
			if j == sub-1 {
				t1 = float64(i) * d.dt
			}
			l0, l1 := motion(tNow), motion(t1)
			for dof := range N {
				if s.eq[dof] == -1 {
					v[dof] = (l1 - l0) * p.fixed[dof] / h
				}
			}
			for dof := range N {
				if s.eq[dof] >= 0 && dof%6 < 3 {
					p.u[dof] += h * v[dof]
				}
			}
			for n := range p.rot {
				var w vec3
				for c := range 3 {
					if s.eq[6*n+3+c] >= 0 {
						w[c] = h * v[6*n+3+c]
					}
				}
				if w != (vec3{}) {
					p.rot[n] = expRot(w).mul(p.rot[n])
				}
			}
			tNow = t1
			forces(tNow, false)
			// the work of the step: the internal (and contact, damping) forces on all the degrees of freedom, the loads
			// on the free ones and the supports on those they move
			for dof := range N {
				if s.eq[dof] == -2 {
					continue
				}
				du := p.u[dof] - before[dof]
				if dof%6 >= 3 { // a spin, not the change of the rotation vector
					du = h * v[dof]
					if s.eq[dof] == -1 {
						du = 0
					}
				}
				in := (fint[dof] + prevInt[dof]) / 2
				out := (fint[dof] + fc[dof] + damp[dof] + fBefore[dof]) / 2
				strain += du * in
				lost += du * (out - in)
				if s.eq[dof] >= 0 {
					work += du * (fext[dof] + extBefore[dof]) / 2
				} else {
					work += du * out
				}
			}
			f := drive()
			for c := range 3 {
				driveSum[c] += f[c]
			}
		}
		record(i, float64(i)*d.dt)
		if !soft.IsZero() && time.Now().After(soft) && i < d.steps {
			reached, conv.TimedOut = i, true
			// the last instant reached, as the one at the end: the results and the viewer show it
			if n := len(r.result.Snapshots); len(d.times) > 0 && (n == 0 || r.result.Snapshots[n-1].Time < (float64(i)-0.5)*d.dt) {
				shot(float64(i) * d.dt)
			}
			break steps
		}
	}
	m.loadCase(0)
	endSeries(r.series, r.result.Summary)
	energy.finish()
	res := r.result
	res.Solver, res.Convergence, res.Energy, res.Explicit = "explicit", conv, energy, info
	if res.Nodes == nil {
		res.Nodes = map[string][]float64{}
	}
	if res.Summary == nil {
		res.Summary = &Summary{}
	}
	if res.Summary.Max == nil {
		res.Summary.Max = map[string]Peak{}
	}
	res.Plastic = &PlasticSummary{}
	s.j2Results(res, res.Plastic)
	if con != nil {
		res.Contact = con.result()
		res.Nodes["contactPressure"] = con.pressures()
	}
	conv.Iterations = reached * sub
	conv.Converged = reached == d.steps
	conv.Load = float64(reached) / float64(d.steps)
	if !conv.Converged {
		res.Warnings = append(res.Warnings, fmt.Sprintf("the analysis stopped at t = %.4g, step %d of %d: the time limit stopped it; the results are those up to then (a coarser mesh, a shorter time or more density, mass scaling, take less)",
			float64(reached)*d.dt, reached, d.steps))
	}
	if k := energy.Kinetic; len(k) > 0 && strain > 0 && k[len(k)-1] > 0.1*strain && len(moving) > 0 {
		res.Warnings = append(res.Warnings, fmt.Sprintf("the kinetic energy at the end is %.0f%% of the work of the internal forces: the motion is not slow against the structure (quasi-static), if it was meant to be",
			100*k[len(k)-1]/strain))
	}
	return res, nil
}

// Explicit tells whether the model is a transient by the explicit method, which takes long.
func (m *Model) Explicit() bool { return m.Analysis == "transient" && m.dyn.method == "explicit" }

// checkExplicit tells of what the explicit method does not take.
func (m *Model) checkExplicit(e *errorList) {
	for k, el := range m.elems {
		if el.typ.kind != kindShell || len(el.nodes) != 3 {
			e.add(fmt.Sprintf("elements[%d]", k), "the explicit method takes models of shells (SHELL3D), not %s", el.typ.name)
			return
		}
	}
	if m.dyn.fromStatic {
		e.add("analysis.initial", "the explicit method starts at rest or from initial: not from the static equilibrium")
	}
	if len(m.springs) > 0 {
		e.add("springs", "the explicit method takes no springs")
	}
	if len(m.follows) > 0 {
		e.add("loads", "the explicit method takes no follower loads")
	}
	if len(m.lineHingesIn) > 0 {
		e.add("lineHinges", "the explicit method takes no line hinges")
	}
	for n, x := range m.nodeMass {
		if x.J != (vec3{}) {
			e.add("masses", "the explicit method takes masses without rotary inertia (node %d)", n)
			return
		}
	}
	if f := m.dyn.motion; f != "" && m.dyn.functions[f] == nil {
		e.add("analysis.motion", "there is no function %q", f)
	}
}

// shellContact is the contact of shells in the explicit method: each node of a slave surface against the triangles of
// its master within half the sum of their thicknesses, by a penalty from the mass of the node and the substep (stable
// with it), with some damping and Coulomb's friction (its sliding brought to rest in a substep at most).
type shellContact struct {
	s     *system
	pairs []*explicitPair
	mass  []float64
	h     float64
	area  []float64 // the area of the shells at each node, for the pressures
	press []float64 // the pressure of the last forces, at the slave nodes
	grid  contactGrid
}

type explicitPair struct {
	pair   *contactPair
	nodes  []int     // the slave nodes
	half   []float64 // their half thickness (by node)
	tris   [][3]int  // the master's triangles
	thick  []float64 // their half thickness
	near   map[int][]int
	active int
	force  vec3
	peak   float64
}

func (s *system) newShellContact(mass []float64, h float64) *shellContact {
	m := s.m
	if len(m.contacts) == 0 {
		return nil
	}
	c := &shellContact{s: s, mass: mass, h: h, area: make([]float64, len(m.Nodes)), press: make([]float64, len(m.Nodes))}
	for _, el := range m.elems {
		for _, n := range el.nodes[:3] {
			c.area[n] += el.shell.area / 3
		}
	}
	for _, pair := range m.contacts {
		ep := &explicitPair{pair: pair, near: map[int][]int{}}
		half := map[int]float64{}
		for _, f := range pair.slave {
			for _, n := range f.nodes {
				half[n] = math.Max(half[n], f.t/2)
			}
		}
		for _, n := range sortedKeys(half) {
			ep.nodes = append(ep.nodes, n)
			ep.half = append(ep.half, half[n])
		}
		for _, f := range pair.master {
			ep.tris = append(ep.tris, [3]int{f.nodes[0], f.nodes[1], f.nodes[2]})
			ep.thick = append(ep.thick, f.t/2)
		}
		if pair.self { // a node does not touch the triangles around it nor those around its neighbours
			ring := map[int]map[int]bool{}
			for _, t := range ep.tris {
				for _, a := range t {
					if ring[a] == nil {
						ring[a] = map[int]bool{}
					}
					for _, b := range t {
						ring[a][b] = true
					}
				}
			}
			for _, n := range ep.nodes {
				var list []int
				for a := range ring[n] {
					list = append(list, a)
				}
				ep.near[n] = list
			}
		}
		c.pairs = append(c.pairs, ep)
	}
	return c
}

// contactGrid finds the triangles near a point: a uniform grid of cells, each with the triangles whose box
// (widened by the reach) meets it, filled by counting.
type contactGrid struct {
	lo      vec3
	cell    float64
	nx, ny  int
	nz      int
	start   []int32
	tris    []int32
	cellsOf [][2][3]int
}

func (g *contactGrid) build(boxes [][2]vec3, cell float64) {
	lo, hi := vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for _, b := range boxes {
		for c := range 3 {
			lo[c], hi[c] = math.Min(lo[c], b[0][c]), math.Max(hi[c], b[1][c])
		}
	}
	// at most about 8 cells a triangle
	for {
		g.nx = int((hi[0]-lo[0])/cell) + 1
		g.ny = int((hi[1]-lo[1])/cell) + 1
		g.nz = int((hi[2]-lo[2])/cell) + 1
		if g.nx*g.ny*g.nz <= 8*len(boxes)+64 {
			break
		}
		cell *= 1.5
	}
	g.lo, g.cell = lo, cell
	cells := g.nx * g.ny * g.nz
	if cap(g.start) < cells+1 {
		g.start = make([]int32, cells+1)
	}
	g.start = g.start[:cells+1]
	clear(g.start)
	if cap(g.cellsOf) < len(boxes) {
		g.cellsOf = make([][2][3]int, len(boxes))
	}
	g.cellsOf = g.cellsOf[:len(boxes)]
	for t, b := range boxes {
		a, z := g.at(b[0]), g.at(b[1])
		g.cellsOf[t] = [2][3]int{a, z}
		for i := a[0]; i <= z[0]; i++ {
			for j := a[1]; j <= z[1]; j++ {
				for k := a[2]; k <= z[2]; k++ {
					g.start[g.index(i, j, k)+1]++
				}
			}
		}
	}
	for i := 1; i <= cells; i++ {
		g.start[i] += g.start[i-1]
	}
	total := int(g.start[cells])
	if cap(g.tris) < total {
		g.tris = make([]int32, total)
	}
	g.tris = g.tris[:total]
	fill := make([]int32, cells)
	for t := range boxes {
		a, z := g.cellsOf[t][0], g.cellsOf[t][1]
		for i := a[0]; i <= z[0]; i++ {
			for j := a[1]; j <= z[1]; j++ {
				for k := a[2]; k <= z[2]; k++ {
					q := g.index(i, j, k)
					g.tris[g.start[q]+fill[q]] = int32(t)
					fill[q]++
				}
			}
		}
	}
}

func (g *contactGrid) at(x vec3) (c [3]int) {
	n := [3]int{g.nx, g.ny, g.nz}
	for i := range 3 {
		c[i] = min(max(int((x[i]-g.lo[i])/g.cell), 0), n[i]-1)
	}
	return c
}

func (g *contactGrid) index(i, j, k int) int { return (k*g.ny+j)*g.nx + i }

// near gives the triangles of the cell of a point (none outside the grid).
func (g *contactGrid) near(x vec3) []int32 {
	for i, n := range [3]int{g.nx, g.ny, g.nz} {
		if x[i] < g.lo[i] || x[i] > g.lo[i]+float64(n)*g.cell {
			return nil
		}
	}
	c := g.at(x)
	q := g.index(c[0], c[1], c[2])
	return g.tris[g.start[q]:g.start[q+1]]
}

// closestBary is the point of the triangle abc nearest to x and its area coordinates (C. Ericson, *Real-Time
// Collision Detection*, §5.1.5).
func closestBary(x, a, b, c vec3) (vec3, [3]float64) {
	ab, ac, ax := b.sub(a), c.sub(a), x.sub(a)
	d1, d2 := ab.dot(ax), ac.dot(ax)
	if d1 <= 0 && d2 <= 0 {
		return a, [3]float64{1, 0, 0}
	}
	bx := x.sub(b)
	d3, d4 := ab.dot(bx), ac.dot(bx)
	if d3 >= 0 && d4 <= d3 {
		return b, [3]float64{0, 1, 0}
	}
	vc := d1*d4 - d3*d2
	if vc <= 0 && d1 >= 0 && d3 <= 0 {
		v := d1 / (d1 - d3)
		return a.add(ab.scale(v)), [3]float64{1 - v, v, 0}
	}
	cx := x.sub(c)
	d5, d6 := ab.dot(cx), ac.dot(cx)
	if d6 >= 0 && d5 <= d6 {
		return c, [3]float64{0, 0, 1}
	}
	vb := d5*d2 - d1*d6
	if vb <= 0 && d2 >= 0 && d6 <= 0 {
		w := d2 / (d2 - d6)
		return a.add(ac.scale(w)), [3]float64{1 - w, 0, w}
	}
	va := d3*d6 - d5*d4
	if va <= 0 && d4-d3 >= 0 && d5-d6 >= 0 {
		w := (d4 - d3) / ((d4 - d3) + (d5 - d6))
		return b.add(c.sub(b).scale(w)), [3]float64{0, 1 - w, w}
	}
	den := 1 / (va + vb + vc)
	v, w := vb*den, vc*den
	return a.add(ab.scale(v)).add(ac.scale(w)), [3]float64{1 - v - w, v, w}
}

// forces adds the contact forces of the state now (p) to f, from the velocities v of the half step before.
func (c *shellContact) forces(p *geoProblem, v []float64, f []float64) {
	pos := func(n int) vec3 { return p.x0[n].add(p.disp(n)) }
	vel := func(n int) vec3 { return vec3{v[6*n], v[6*n+1], v[6*n+2]} }
	clear(c.press)
	for _, ep := range c.pairs {
		ep.active, ep.force, ep.peak = 0, vec3{}, 0
		reach, size := 0.0, 0.0
		boxes := make([][2]vec3, len(ep.tris))
		widest := maxHalf(ep.half)
		for t, tri := range ep.tris {
			a, b, cc := pos(tri[0]), pos(tri[1]), pos(tri[2])
			lo, hi := a, a
			for _, x := range []vec3{b, cc} {
				for i := range 3 {
					lo[i], hi[i] = math.Min(lo[i], x[i]), math.Max(hi[i], x[i])
				}
			}
			r := ep.thick[t] + widest
			reach = math.Max(reach, r)
			size = math.Max(size, math.Max(hi[0]-lo[0], math.Max(hi[1]-lo[1], hi[2]-lo[2])))
			for i := range 3 {
				lo[i] -= r
				hi[i] += r
			}
			boxes[t] = [2]vec3{lo, hi}
		}
		c.grid.build(boxes, math.Max(size, 2*reach))
		// the nearest triangle to each node on each side of it; then the forces, in order
		type touch struct {
			t   int
			d   float64
			dir vec3
			w   [3]float64
			pen float64
		}
		touches := make([][2]touch, len(ep.nodes))
		parallelFor(len(ep.nodes), 64, func(k int) {
			n := ep.nodes[k]
			x := pos(n)
			best := &touches[k]
			best[0].t, best[1].t = -1, -1
			for _, t32 := range c.grid.near(x) {
				t := int(t32)
				tri := ep.tris[t]
				if tri[0] == n || tri[1] == n || tri[2] == n {
					continue
				}
				if ep.pair.self && touchesRing(ep.near[n], tri) {
					continue
				}
				q, w := closestBary(x, pos(tri[0]), pos(tri[1]), pos(tri[2]))
				gap := x.sub(q)
				d := gap.norm()
				reachT := ep.half[k] + ep.thick[t]
				if d >= reachT || d == 0 {
					continue
				}
				dir := gap.scale(1 / d)
				cand := touch{t, d, dir, w, reachT - d}
				switch {
				case best[0].t < 0 || d < best[0].d:
					if best[0].t >= 0 && best[0].dir.dot(dir) < 0 {
						best[1] = best[0]
					}
					best[0] = cand
				case best[0].dir.dot(dir) < 0 && (best[1].t < 0 || d < best[1].d):
					best[1] = cand
				}
			}
		})
		for k, n := range ep.nodes {
			for _, b := range touches[k] {
				if b.t < 0 {
					continue
				}
				tri := ep.tris[b.t]
				mt := b.w[0]*c.mass[tri[0]] + b.w[1]*c.mass[tri[1]] + b.w[2]*c.mass[tri[2]]
				me := c.mass[n] * mt / (c.mass[n] + mt)
				if mt <= 0 {
					me = c.mass[n]
				}
				k := contactStiffness * me / (c.h * c.h)
				rel := vel(n)
				for i, a := range tri {
					rel = rel.sub(vel(a).scale(b.w[i]))
				}
				vn := rel.dot(b.dir)
				fn := k*b.pen - 2*contactDamping*math.Sqrt(k*me)*vn
				if fn <= 0 {
					continue
				}
				force := b.dir.scale(fn)
				if mu := ep.pair.mu; mu > 0 {
					vt := rel.sub(b.dir.scale(vn))
					if st := vt.norm(); st > 0 {
						ft := math.Min(mu*fn, me*st/c.h)
						force = force.sub(vt.scale(ft / st))
					}
				}
				for i := range 3 {
					f[6*n+i] -= force[i]
					for j, a := range tri {
						f[6*a+i] += b.w[j] * force[i]
					}
				}
				ep.active++
				ep.force = ep.force.add(force)
				if c.area[n] > 0 {
					pr := fn / c.area[n]
					c.press[n] += pr
					ep.peak = math.Max(ep.peak, c.press[n])
				}
			}
		}
	}
}

func maxHalf(x []float64) float64 {
	m := 0.0
	for _, v := range x {
		m = math.Max(m, v)
	}
	return m
}

// touchesRing tells whether a triangle has a node of the ring.
func touchesRing(ring []int, tri [3]int) bool {
	for _, a := range ring {
		if tri[0] == a || tri[1] == a || tri[2] == a {
			return true
		}
	}
	return false
}

func (c *shellContact) pressures() []float64 { return append([]float64(nil), c.press...) }

func (c *shellContact) result() *ContactResult {
	out := &ContactResult{}
	for _, ep := range c.pairs {
		out.Pairs = append(out.Pairs, ContactPairResult{Path: ep.pair.path, Nodes: len(ep.nodes), Active: ep.active,
			MaxPressure: ep.peak, Force: [3]float64{ep.force[0], ep.force[1], ep.force[2]}, Points: []ContactNodeResult{}})
	}
	return out
}
