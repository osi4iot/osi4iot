package fem

import (
	"context"
	"fmt"
	"math"
	"time"
)

// maxInstantShells is up to how many shells, all the instants kept together, these keep their forces and moments for
// the viewer (some 400 bytes each).
const maxInstantShells = 500_000

// Explicit dynamics (fem/FORMAT.md §6.4b): the transient with geometry nonlinear and method "explicit" integrates a
// model of any elements by central differences with the mass lumped (T. Belytschko, W. K. Liu and B. Moran, *Nonlinear
// Finite Elements for Continua and Structures*, §6.2): each substep
//
//	v(n+½) = v(n−½) + Δt·a(n),  u(n+1) = u(n) + Δt·v(n+½),  R(n+1) = exp(Δt·ω(n+½))·R(n),
//	a(n+1) = M⁻¹·(f_ext − f_int − f_contact − f_damping)(n+1),
//
// without any system to solve: the internal forces of the co-rotational shells and frames (corotational.go), of the
// continuum (continuum.go) and of the trusses, elastic or elastoplastic (every substep is a step reached), the contact
// (explicit_contact.go) and the loads. The spins are those of the nodes in global axes, with a rotary inertia the same about any axis (so
// Euler's equations have no gyroscopic term); it is raised to explicitInertia·m·A of each shell at its nodes, so that
// the rotations, the drilling one among them, do not make the stable step smaller than that of the translations (as
// the explicit codes do: the inertia of the rotations of a thin shell, ρ·t³/12, is a small part of its kinetic
// energy); for the frames explicit_elements.go. The stable step is 2/ω_max (less with stiffness damping), ω_max bounded by the greatest of the frequencies
// of each element alone with its share of the lumped mass (Irons; Hughes, *The Finite Element Method*, §9.2), found
// by power iteration on its elastic stiffness, and raised as the continuum and the trusses stretch (explicit_elements.go);
// the substep is explicitSafety of it, dt of the results divided evenly.

const (
	explicitSafety   = 0.85
	explicitInertia  = 1.0 / 8
	explicitMaxSteps = 500_000_000 // substeps × elements
	explicitCollapse = 50          // how many times shorter than the first the stable step may become
	contactStiffness = 0.1         // the penalty of the contact of shells: this times the mass of the node over Δt²
	solidStiffness   = 0.25        // and of the continuum
	contactDamping   = 0.2         // and its damping, a ratio of the critical one
)

// ExplicitResult tells how the explicit integration went: the substep and the stable one it comes from (the shortest), the
// substeps in each step of the results (the most), and drive, the force of the supports that move (the sum of their reactions, global
// axes) at each instant, its mean over the substeps of the step before it.
type ExplicitResult struct {
	Dt       float64      `json:"dt"`
	Stable   float64      `json:"stable"`
	Substeps int          `json:"substeps"`
	Drive    [][3]float64 `json:"drive,omitempty"`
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
	nn := s.nodes // with those inside the frames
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
	parts := s.explicitParts()
	mass, inertia := s.explicitMasses(parts)
	ties := s.newExplicitTies(p, mass, inertia)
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
	stable := s.explicitStable(p, parts, mass, inertia, ray.Beta)
	sub := max(1, int(math.Ceil(d.dt/(explicitSafety*stable))))
	if total := float64(sub) * float64(d.steps) * float64(len(m.elems)); total > explicitMaxSteps {
		return nil, &SolveError{fmt.Sprintf("the explicit integration would take %d substeps (the stable step is %.3g s) of %d elements: at most %d substeps × elements; give a shorter time, a coarser mesh or more density (mass scaling)",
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
	con := s.newExplicitContact(ties.whole())
	conv := &Convergence{Stages: 1}
	if d.fromStatic {
		loads := make([]float64, N)
		for c, f := range r.factors(0) {
			for dof, x := range caseLoads[c] {
				loads[dof] += f * x
			}
		}
		if err := s.explicitStatic(ctx, p, loads, r.factors(0), motion(0), conv); err != nil {
			return nil, err
		}
	}
	p.loose()
	// the initial state
	v := make([]float64, N)
	for dof, x := range d.v0 {
		v[dof] = x
	}
	for dof, x := range d.u0 {
		p.u[dof] = x
	}
	ties.start(v)
	if !d.fromStatic {
		ties.start(p.u)
		for n := range p.rot {
			p.rot[n] = expRot(vec3{p.u[6*n+3], p.u[6*n+4], p.u[6*n+5]})
		}
	}
	ties.square()
	ties.project(v)
	moving := map[int]bool{} // the nodes whose supports move
	for dof, x := range p.fixed {
		if s.eq[dof] == -1 && x != 0 {
			moving[dof/6] = true
		}
	}
	factors := func(t float64) []float64 { return r.factors(t) }
	fext := make([]float64, N)
	ground := 0.0
	external := func(t float64) {
		clear(fext)
		if ground = r.ground(t); ground != 0 { // the displacements are relative to the base
			for dof, x := range r.iota {
				if s.eq[dof] != -2 && x != 0 {
					fext[dof] -= massOf(dof) * ground * x
				}
			}
		}
		if p.fol != nil { // what the follower loads add in the shape now (p.evaluate)
			for dof, x := range p.fol {
				fext[dof] += x
			}
		}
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
	hOld := h // the substep before
	forces := func(t float64, first bool) {
		p.fscale = factors(t)
		p.evaluate(motion(t))
		parallelFor(len(s.j2s), 256, func(i int) { s.j2s[i].commit() })
		for _, e := range s.j2 {
			e.commit()
		}
		copy(prevInt, fint)
		copy(fint, p.fint)
		clear(fc)
		if con != nil {
			con.forces(p, v, fc, h)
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
				damp[dof] += ray.Beta * (fint[dof] - prevInt[dof]) / hOld
			}
			if s.eq[dof] >= 0 {
				acc[dof] = (fext[dof] - fint[dof] - fc[dof] - damp[dof]) / mm
			}
		}
		ties.project(acc)
	}
	forces(0, true)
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
	springs := s.linearSprings()
	for i, piece := range s.pieces {
		q := *piece
		q.k = make([]float64, len(piece.k))
		q.f = make([]float64, len(piece.f))
		s.pieces[i] = &q
	}
	lines := len(p.trusses)+len(s.frames) > 0
	atLoads := func(t float64) { // the loads along the frames at t
		r.mixAll(factors(t), nil)
		for _, b := range p.beams {
			copy(b.load[:], b.sub.f[:])
		}
		for _, c := range p.corots {
			if c.sub != nil {
				copy(c.load, c.sub.f[:])
			}
		}
	}
	refresh := func(t float64) {
		atLoads(t)
		copy(s.u, p.u)
		s.geo = p
		s.extra = make([]float64, N)
		for dof := range N {
			s.extra[dof] = fint[dof] + fc[dof] + damp[dof]
			if s.eq[dof] >= 0 {
				s.extra[dof] += massOf(dof) * acc[dof]
			}
		}
		for _, sp := range springs { // theirs are found with the results
			for i, di := range sp.dofs {
				for j, dj := range sp.dofs {
					s.extra[di] -= sp.k[i*sp.n+j] * p.u[dj]
				}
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
			vs, as := make([]float64, len(m.Nodes)), make([]float64, len(m.Nodes))
			for nd := range vs {
				vs[nd], as[nd] = vNow[6*nd+k], acc[6*nd+k]
			}
			x.Nodes[name], x.Nodes["a"+name[1:]] = vs, as
		}
		// the instant keeps its nodes, reactions, the forces of the bars and, for the viewer, the von Mises stress of the
		// faces of the shells, with their forces and moments if they do not take too much memory (many instants of a
		// large model)
		snap := Snapshot{Time: t, Nodes: x.Nodes, Reactions: x.Reactions}
		lean := &Result{Nodes: x.Nodes, Reactions: x.Reactions}
		if lines {
			snap.Elements, lean.Elements = x.Elements, x.Elements
		}
		r.result.Snapshots = append(r.result.Snapshots, snap)
		if sh := x.Shells; sh != nil {
			lean.Shells = &ShellResults{instant: true}
			if len(d.times)*len(m.elems) <= maxInstantShells {
				lean.Shells.smooth, lean.Shells.smoothQ = sh.smooth, sh.smoothQ
			}
			for _, f := range []struct{ from, to **ShellStress }{{&sh.Top, &lean.Shells.Top}, {&sh.Mid, &lean.Shells.Mid}, {&sh.Bottom, &lean.Shells.Bottom}} {
				if *f.from != nil {
					*f.to = &ShellStress{Smoothed: (*f.from).Smoothed}
				}
			}
		}
		u := append([]float64(nil), s.u...)
		again := func() {}
		if len(s.frames) > 0 { // the viewer takes the deformed axis of the frames from the system
			state, lam := p.save(), motion(t)
			again = func() {
				p.restore(state)
				p.fscale = factors(t)
				atLoads(t)
				p.evaluate(lam)
				copy(s.u, u)
				s.geo = p
				s.result()
			}
		}
		s.shots = append(s.shots, viewerShot{u: u, loads: again, result: lean})
	}
	record := func(i int, t float64) {
		velocityNow()
		refresh(t)
		kept := i%d.every == 0 || i == d.steps
		track(r.series, r.values(eqVec(p.u), eqVec(vNow), eqVec(acc), factors(t), ground), i == 0, t, kept)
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
	soft := time.Time{}
	if dl, ok := ctx.Deadline(); ok {
		soft = begin.Add(dl.Sub(begin) * 85 / 100)
	}
	before := make([]float64, N)
	fBefore := make([]float64, N) // fint + fc + damp at n, for the work
	extBefore := make([]float64, N)
	reached := d.steps
	tNow := 0.0
	total := 0
steps:
	for i := 1; i <= d.steps; i++ {
		if i > 1 && p.deforms() { // the stable step in the shape now
			now := s.explicitStable(p, parts, mass, inertia, ray.Beta)
			if math.IsNaN(now) || now < stable/explicitCollapse {
				return nil, &SolveError{fmt.Sprintf("the explicit integration fails at t = %.4g: an element of the continuum (or a truss) deforms without limit, until its stable step is less than 1/%d of the first; check the loads and the material, or give a finer mesh there",
					tNow, explicitCollapse)}
			}
			sub = max(1, int(math.Ceil(d.dt/(explicitSafety*now))))
			h = d.dt / float64(sub)
			info.Stable, info.Dt, info.Substeps = math.Min(info.Stable, now), math.Min(info.Dt, h), max(info.Substeps, sub)
		}
		total += sub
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
						v[dof] += (hOld + h) / 2 * acc[dof]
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
			ties.project(v)
			for dof := range N {
				if s.eq[dof] >= 0 && (dof%6 < 3 || p.rot == nil) {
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
			for n, v := range p.fixedRot {
				p.rot[n] = expRot(v.scale(l1))
			}
			ties.square()
			tNow, hOld = t1, h
			forces(tNow, false)
			// the work of the step: the internal (and contact, damping) forces on all the degrees of freedom, the loads
			// on the free ones and the supports on those they move
			for dof := range N {
				if s.eq[dof] == -2 {
					continue
				}
				du := p.u[dof] - before[dof]
				if dof%6 >= 3 && p.rot != nil { // a spin, not the change of the rotation vector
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
		if math.IsNaN(strain) || math.IsInf(strain, 0) {
			return nil, &SolveError{fmt.Sprintf("the explicit integration fails at t = %.4g: the displacements grow without limit; check the loads, the supports and the density", tNow)}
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
	conv.Iterations += total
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
		if el.plastic != nil {
			e.add(fmt.Sprintf("elements[%d]", k), "the explicit method takes no plastic hinges in the frames (the plasticity of the shells and of the continuum, yes)")
			return
		}
	}
	if m.dyn.fromStatic && len(m.contacts) > 0 {
		e.add("analysis.initial", "the explicit method does not start from the static equilibrium of a model with contact: begin at rest and raise the loads by a function")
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
