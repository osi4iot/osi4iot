package fem

import (
	"context"
	"fmt"
	"math"
	"slices"
)

// The thermomechanical analysis of the continuum where the structure is not linear (fem/FORMAT.md §6.7b): its properties
// depend on the temperature, it yields, it has large displacements or contact; and, with coupling "twoWay", it gives heat
// to the thermal problem. Quasi-static: at each step the temperatures (conduction.go) and the structure in equilibrium under
// the loads and the temperatures of the instant, one after the other until neither changes (the isothermal split: the heat
// the structure makes is small against that it holds, so a few turns are enough). The heat of a step Δt:
//   - of the plastic flow, χ·σy·Δα (χ the part of the plastic work that heats, Taylor and Quinney, 0.9 by default);
//   - of the elastic strain (Kelvin), −Tabs·α·Δ(tr σ), with c the specific heat at constant pressure, that of the tables;
//   - of the friction, t·Δs, half to each surface;
// and the conductance of the contacts with the pressure and the gap they have (thermal_contact.go).

// hotStructure is the structure of the analysis.
type hotStructure struct {
	s      *system
	m      *Model
	p      *geoProblem
	ns     *nlSolver
	conv   *Convergence
	twoWay bool
	// the last state reached: the temperatures and the loads it is in equilibrium with
	T, F  []float64
	moved float64     // the part of their values that the supports have moved (motion)
	fixed []float64   // those values
	floor float64     // the scale of the forces without temperatures
	trace [][]float64 // of each element, the mean stress (times 3) of its points then
	heat  []float64   // what the last run has made, at each node (J)
}

// needsHot tells whether the structure of a thermomechanical model is to be solved by this file.
func (m *Model) needsHot() bool {
	return m.coupled && m.structural() && (m.geo.on || m.yields() || len(m.contacts) > 0 || m.twoWay || m.warmed(true))
}

// yields tells whether some element has plasticity (j2.go).
func (m *Model) yields() bool {
	return slices.ContainsFunc(m.elems, func(el *element) bool { return el.j2 != nil })
}

// readCoupling reads coupling and plasticHeat of the analysis.
func (m *Model) readCoupling(a *object) {
	m.twoWay = a.oneOf("coupling", "oneWay", "oneWay", "twoWay") == "twoWay"
	m.plasticHeat = a.numOr("plasticHeat", 0.9)
	m.dyn.motion = a.str("motion")
	if m.plasticHeat < 0 || m.plasticHeat > 1 {
		a.fail("plasticHeat", "is the part of the plastic work that turns into heat, from 0 to 1 (about 0.9 in metals)")
	}
	if a.has("plasticHeat") && !m.twoWay {
		a.fail("plasticHeat", "goes with coupling twoWay: the structure heats")
	}
	if m.twoWay && !a.has("absoluteZero") && m.structural() && m.tRefOf(a) < 150 {
		a.fail("absoluteZero", "is required by coupling twoWay with the temperatures in °C (-273.15): what the elastic strain heats goes by the absolute temperature")
	}
}

func (m *Model) tRefOf(a *object) float64 { return a.numOr("Tref", math.Inf(1)) }

// checkHot tells of what it does not take.
func (m *Model) checkHot(e *errorList) {
	if !m.needsHot() {
		if m.coupled && m.structural() && m.dyn.motion != "" {
			e.add("analysis.motion", "in the thermomechanical analysis it goes with geometry nonlinear, plasticity, contact, coupling twoWay or properties by temperatures")
		}
		return
	}
	why := "with geometry nonlinear, plasticity, contact, coupling twoWay or E, nu, alpha or fy by temperatures"
	for k, el := range m.elems {
		if el.typ.kind != kindSolid {
			e.add(fmt.Sprintf("elements[%d]", k), "the thermomechanical analysis %s is of the continuum (2D and 3D): it does not take %s", why, el.typ.name)
			return
		}
	}
	switch {
	case !m.dyn.quasiStatic:
		e.add("analysis.mechanics", "must be quasiStatic %s", why)
	case m.dyn.method == "explicit":
		e.add("analysis.method", "the explicit method does not take the thermomechanical analysis")
	case m.dyn.motion != "" && m.dyn.functions[m.dyn.motion] == nil:
		e.add("analysis.motion", "there is no function %q", m.dyn.motion)
	case m.geo.arc:
		e.add("analysis.control", "the thermomechanical analysis goes by its time steps, not by arc length")
	case m.uni != nil:
		e.add("analysis", "the thermomechanical analysis %s does not take one-way supports", why)
	}
}

func (s *system) newHotStructure(r *response) *hotStructure {
	m := s.m
	h := &hotStructure{s: s, m: m, conv: &Convergence{Stages: 1}, twoWay: m.twoWay}
	h.p = s.newGeoProblem()
	h.ns = &nlSolver{n: s.k.n, first: s.k.first, k: newSkyline[float64](s.k.first), tol: m.geo.tol, maxIter: m.geo.maxIter, maxStep: 1, what: "thermomechanical",
		scaled: true, energy: true, watchdog: true}
	s.con = newContactRun(m, len(s.u))
	h.p.addDual(h.ns)
	h.p.fscale = r.factors(0)
	h.T, h.F = make([]float64, len(m.Nodes)), make([]float64, len(s.u))
	h.fixed, h.floor = append([]float64(nil), h.p.fixed...), h.p.floor
	for _, e := range h.p.solids {
		e.linear = !m.geo.on
	}
	h.moved = h.motion(0)
	for i := range h.T {
		h.T[i] = m.dyn.tRef
	}
	return h
}

// motion is the part of their values that the supports have moved at t: all of it without analysis.motion.
func (h *hotStructure) motion(t float64) float64 {
	if f := h.m.dyn.functions[h.m.dyn.motion]; f != nil {
		return f.at(t)
	}
	return 1
}

// set gives the structure some temperatures, loads and displacements of its supports: its elements again, with their state.
func (h *hotStructure) set(T, F []float64, moved float64) {
	m, p, s := h.m, h.p, h.s
	for d, v := range h.fixed {
		p.fixed[d] = moved * v
	}
	p.floor = h.floor
	for n := range m.dT {
		m.dT[n] = T[n] - m.dyn.tRef
	}
	copy(p.F, F)
	s.j2 = s.j2[:0]
	for i, e := range p.solids {
		el := e.el
		if el.base != nil {
			el.mat = el.base.heated(el.meanOf(T))
			if el.j2 != nil {
				law := *el.j2
				law.K, law.G = el.mat.E/(3*(1-2*el.mat.Nu)), el.mat.E/(2*(1+el.mat.Nu))
				if math.IsNaN(el.j2spec.fy) {
					law.fy = el.mat.fy
				}
				el.j2 = &law
			}
		}
		x := m.newSolid(el)
		x.linear = !m.geo.on
		// a structure that expands freely has no forces: their scale is that of its thermal strains if they were held
		for _, pt := range x.pts {
			for _, g := range pt.grad {
				p.floor = math.Max(p.floor, el.mat.E*math.Abs(pt.a)*pt.w*g.norm())
			}
		}
		if x.law != nil {
			x.state, x.trial, x.flowing, x.ever, x.yielded, x.sz = e.state, e.trial, e.flowing, e.ever, e.yielded, e.sz
			s.j2 = append(s.j2, x)
		}
		if x.enh != nil && e.enh != nil {
			x.enh.alpha = e.enh.alpha
		}
		p.solids[i], p.solidOf[el] = x, x
	}
}

// hotState puts the structure back as it was.
type hotState struct {
	geo              any
	plastic, contact func()
	T, F             []float64
	moved            float64
	trace            [][]float64
}

func (h *hotStructure) save() hotState {
	return hotState{h.p.save(), h.s.savePlastic(), h.s.saveContact(), h.T, h.F, h.moved, h.trace}
}

func (h *hotStructure) restore(x hotState) {
	h.p.restore(x.geo)
	if x.plastic != nil {
		x.plastic()
	}
	if x.contact != nil {
		x.contact()
	}
	h.T, h.F, h.moved, h.trace = x.T, x.F, x.moved, x.trace
}

// equilibrium brings the structure to equilibrium under what set gave it.
func (h *hotStructure) equilibrium(ctx context.Context) error {
	err := h.ns.newton(ctx, h.p, 1, h.conv)
	if err == errNoConvergence && !h.conv.TimedOut && h.p.soften(softStages[0]) {
		err = h.ns.harden(ctx, h.p, h.p, 1, h.conv)
	}
	return err
}

// hotMove is the structure as its supports move and its loads change from the last state reached (0) to those of the
// step (1): what its first guess follows (nlSolver.predict).
type hotMove struct {
	*geoProblem
	fixed          []float64
	from, to       float64
	before, loaded []float64
}

func (x *hotMove) evaluate(lam float64) {
	for d, v := range x.fixed {
		x.geoProblem.fixed[d] = (x.from + lam*(x.to-x.from)) * v
	}
	for d := range x.F {
		x.F[d] = x.before[d] + lam*(x.loaded[d]-x.before[d])
	}
	x.geoProblem.evaluate(1)
}

// run takes the structure from the state reached to the temperatures T, the loads F and the supports at moved, in as many parts as it needs, with guess
// the displacements it begins from (nil: those of the state reached).
func (h *hotStructure) run(ctx context.Context, T, F []float64, moved float64, guess any) error {
	T0, F0, m0 := h.T, h.F, h.moved
	h.heat = make([]float64, len(h.m.Nodes))
	mix := func(a, b []float64, x float64) []float64 {
		if x == 1 {
			return b
		}
		out := make([]float64, len(a))
		for i := range a {
			out[i] = a[i] + x*(b[i]-a[i])
		}
		return out
	}
	done, step := 0.0, 1.0
	for done < 1 {
		to := math.Min(1, done+step)
		start := h.p.save()
		Tn, Fn := mix(T0, T, to), mix(F0, F, to)
		now := m0 + to*(moved-m0)
		h.set(Tn, Fn, now)
		if guess != nil {
			h.p.restore(guess)
			guess = nil
		} else if now != h.moved {
			h.ns.predict(ctx, &hotMove{h.p, h.fixed, h.moved, now, h.F, Fn}, 0, 1, h.conv)
			h.set(Tn, Fn, now)
		}
		err := h.equilibrium(ctx)
		if err == errNoConvergence && !h.conv.TimedOut {
			h.p.restore(start)
			if step /= 4; step < 1e-3 {
				return err
			}
			continue
		}
		if err != nil {
			return err
		}
		h.p.evaluate(1)
		h.warmth(Tn)
		h.commit()
		h.T, h.F, h.moved = Tn, Fn, now
		done = to
		step *= 2
	}
	return nil
}

// commit keeps the state as reached.
func (h *hotStructure) commit() {
	if h.s.con != nil {
		h.s.con.commit(h.p.u)
	}
	h.trace = make([][]float64, len(h.p.solids))
	for i, e := range h.p.solids {
		e.commit()
		for q := range e.pts {
			h.trace[i] = append(h.trace[i], e.traceAt(q, h.m.planeType == "planeStrain"))
		}
	}
}

// traceAt is three times the mean stress of a point.
func (e *geoSolid) traceAt(q int, planeStrain bool) float64 {
	v := e.values(q, planeStrain, 1)
	if e.dim == 3 {
		return v[0] + v[1] + v[2]
	}
	return v[0] + v[1] + v[3]
}

// warmth adds to heat what the structure makes from the last state kept to the one of the last evaluation, at the temperatures T.
func (h *hotStructure) warmth(T []float64) {
	if !h.twoWay {
		return
	}
	m := h.m
	planeStrain := m.planeType == "planeStrain"
	for i, e := range h.p.solids {
		el := e.el
		for q, pt := range e.pts {
			w := 0.0
			if e.law != nil {
				d := e.trial[q].alpha - e.state[q].alpha
				w += m.plasticHeat * (e.law.fy + e.law.H*e.trial[q].alpha) * d * pt.w
			}
			Tq := 0.0
			for a, n := range el.nodes {
				Tq += pt.n[a] * T[n]
			}
			al := el.mat.Alpha
			if el.base != nil {
				if t, ok := el.base.tables["alpha"]; ok { // the tangent coefficient from the secant one
					al += t.slope(el.meanOf(T)) * (Tq - m.dyn.tRef)
				}
			}
			was := 0.0
			if h.trace != nil {
				was = h.trace[i][q]
			}
			w -= (Tq - m.zero) * al * (e.traceAt(q, planeStrain) - was) * pt.w
			for a, n := range el.nodes {
				h.heat[n] += pt.n[a] * w
			}
		}
	}
	if h.s.con != nil {
		h.s.con.rubbed(func(node int, work float64) { h.heat[node] += work })
	}
}

// rubbed gives the work of the friction since the last state kept, half on each surface, by nodes.
func (c *contactRun) rubbed(add func(node int, work float64)) {
	give := func(nodes []int, w []float64, work float64) {
		sum := 0.0
		for _, v := range w {
			sum += math.Abs(v)
		}
		for k, n := range nodes {
			if sum > 0 {
				add(n, work*math.Abs(w[k])/sum)
			}
		}
	}
	for i := range c.items {
		it := &c.items[i]
		if !it.slip {
			continue
		}
		give(it.nodes, it.w, it.t.norm()*it.slid*it.d)
	}
	if c.dual == nil {
		return
	}
	for _, dn := range c.dual.nodes {
		if dn.slip {
			t := dn.lh.sub(dn.n.scale(dn.lh.dot(dn.n))).norm()
			give(dn.nodes, dn.w, t*dn.slid*dn.d)
		}
	}
}

// links gives the thermal problem the conductances of the contacts as they are now.
func (h *hotStructure) links(th *Model) []*piece {
	if len(th.heatContacts) == 0 {
		return nil
	}
	m := h.m
	type found struct {
		p, gap float64
		closed bool
	}
	state := make([]map[int]found, len(th.heatContacts))
	if h.s.con != nil {
		if dc := h.s.con.dual; dc != nil {
			dc.report()
		}
	}
	cur := make([]vec3, len(m.Nodes))
	for k, x := range m.Nodes {
		cur[k] = x.add(vec3{h.p.u[6*k], h.p.u[6*k+1], h.p.u[6*k+2]})
	}
	th.cur = cur
	defer func() { th.cur = nil }()
	for i, pair := range th.heatContacts {
		if m.geo.on {
			th.penaltyIntegrals(pair)
		}
		state[i] = map[int]found{}
		for _, own := range m.contacts {
			if own.path == pair.path {
				for _, cn := range own.nodes {
					state[i][cn.node] = found{cn.pressure, cn.gap, cn.active}
				}
			}
		}
	}
	return th.heatLinks(func(pair, node int) (float64, float64, bool) {
		x, ok := state[pair][node]
		if !ok {
			return 0, math.Inf(1), false
		}
		return x.p, x.gap, x.closed
	})
}

// thermoNonlinear is the analysis.
func (s *system) thermoNonlinear(ctx context.Context, th *thermalRun) (*Result, error) {
	m, d := s.m, &s.m.dyn
	for _, el := range m.elems {
		if el.base != nil {
			el.mat = el.base.heated(d.tRef)
		}
	}
	for n := range m.dT {
		m.dT[n] = 0
	}
	for _, c := range m.cases {
		if slices.ContainsFunc(c.dT, func(v float64) bool { return v != 0 }) {
			return nil, &SolveError{"the temperatures of a thermomechanical analysis of the continuum are those of its thermal problem: it takes no loads dT here"}
		}
	}
	r, err := s.newResponse(ctx)
	if err != nil {
		return nil, err
	}
	res := r.result
	res.Problem, res.Analysis = "thermomechanical", "thermomechanical"
	th.warnStep(&res.Warnings)
	r.warnSpacing()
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
	loads := func(t float64) []float64 {
		F := make([]float64, len(s.u))
		for c, f := range r.factors(t) {
			for dof := range F {
				F[dof] += f * caseLoads[c][dof]
			}
		}
		return F
	}
	h := s.newHotStructure(r)
	feedback := h.twoWay || len(m.thermal.heatContacts) > 0
	temps := temperatureSeries(m.thermal, &res.Warnings)
	beginSeries(temps)
	beginSeries(r.series)
	var plastic *PlasticSummary
	// refresh sets the system to the state now at t, for its results
	refresh := func(t float64) {
		h.p.fscale = r.factors(t)
		h.p.evaluate(1)
		if dc := h.p.dual(); dc != nil {
			dc.report()
		}
		copy(s.u, h.p.u)
		s.geo, s.temps = h.p, h.T
		s.extra = append([]float64(nil), h.p.fint...)
		for _, sp := range s.linearSprings() {
			for i, di := range sp.dofs {
				for j, dj := range sp.dofs {
					s.extra[di] -= sp.k[i*sp.n+j] * h.p.u[dj]
				}
			}
		}
		for dof := range s.nodal {
			s.nodal[dof] = h.p.external(dof)
		}
		for i, piece := range s.pieces {
			q := *piece
			q.k, q.f = make([]float64, len(piece.k)), make([]float64, len(piece.f))
			s.pieces[i] = &q
		}
	}
	fill := func() *Result {
		x := s.result()
		x.Nodes["T"] = append([]float64(nil), h.T[:len(m.Nodes)]...)
		if m.yields() {
			plastic = &PlasticSummary{Load: 1, Peak: 1}
			s.j2Results(x, plastic)
		}
		if len(m.contacts) > 0 {
			m.contactResults(x)
		}
		return x
	}
	shot := func(t float64) {
		state := h.save()
		T, F, moved := h.T, h.F, h.moved
		apply := func() {
			h.restore(state)
			h.set(T, F, moved)
			refresh(t)
		}
		apply()
		s.shot, s.shotLoads = append([]float64(nil), s.u...), apply
		x := fill()
		s.shots = append(s.shots, viewerShot{u: s.shot, loads: apply, temps: T, result: x})
		res.Snapshots = append(res.Snapshots, Snapshot{Time: t, Nodes: x.Nodes, Reactions: x.Reactions, Elements: x.Elements, Gauss: x.Gauss, Shells: x.Shells})
		res.Contact = x.Contact
	}
	u, zero := make([]float64, s.k.n), make([]float64, s.k.n)
	next := 0
	record := func(i int, t float64) {
		kept := i%d.every == 0 || i == d.steps
		for e, dof := range s.dofOf {
			u[e] = h.p.u[dof]
		}
		refresh(t)
		track(r.series, r.values(u, zero, zero, r.factors(t), 0), i == 0, t, kept)
		track(temps, th.values(temps), i == 0, t, kept)
		if kept {
			res.Time = append(res.Time, t)
		}
		for next < len(d.times) && int(math.Round(d.times[next]/d.dt)) <= i {
			shot(t)
			next++
		}
	}
	finish := func(reached int) *Result {
		m.loadCase(0)
		m.thermal.loadCase(0)
		endSeries(r.series, res.Summary)
		endSeries(temps, res.Summary)
		res.History = append(res.History, temps...)
		res.Solver, res.Convergence = "Newton-Raphson", h.conv
		h.conv.Converged, h.conv.Load = reached == d.steps, float64(reached)/float64(d.steps)
		if m.yields() {
			fill()
			res.Plastic = plastic
		}
		return res
	}
	stopped := func(reached int) *Result {
		why := "no equilibrium was found, even with a smaller step (a collapse, or a structure that is loose)"
		if h.conv.TimedOut {
			why = "the time limit stopped it"
		}
		res.Warnings = append(res.Warnings, fmt.Sprintf("the analysis stopped at t = %.4g, step %d of %d: %s; the results are those up to then",
			float64(reached)*d.dt, reached, d.steps, why))
		return finish(reached)
	}
	// the state at the start, in equilibrium with the first temperatures
	if err := h.run(ctx, th.temp, loads(0), h.moved, nil); err == errNoConvergence {
		return nil, &SolveError{"the structure has no equilibrium under the loads and the temperatures of the start"}
	} else if err != nil {
		return nil, err
	}
	th.links = h.links(m.thermal)
	record(0, 0)
	const most = 30
	for i := 1; i <= d.steps; i++ {
		t := float64(i) * d.dt
		start, F := h.save(), loads(t)
		h.p.fscale = r.factors(t)
		T, err := th.attempt(t) // with the heat and the contacts of the step before
		if err != nil {
			return nil, err
		}
		var guess any
		for turn := 0; ; turn++ {
			if turn > 0 {
				h.restore(start)
			}
			err := h.run(ctx, T, F, h.motion(t), guess)
			if err == errNoConvergence {
				h.restore(start)
				h.set(h.T, h.F, h.moved)
				refresh(float64(i-1) * d.dt)
				return stopped(i - 1), nil
			}
			if err != nil {
				return nil, err
			}
			if !feedback {
				break
			}
			guess = h.p.save()
			for n, q := range h.heat {
				th.source[n] = q / d.dt
			}
			th.links = h.links(m.thermal)
			T2, err := th.attempt(t)
			if err != nil {
				return nil, err
			}
			change, span := 0.0, 1e-6
			for n := range T2 {
				change = math.Max(change, math.Abs(T2[n]-T[n]))
				span = math.Max(span, math.Abs(T2[n]-d.tRef))
			}
			T = T2
			if change <= 1e-6*span {
				break
			}
			if turn == most {
				res.Warnings = append(res.Warnings, fmt.Sprintf("at t = %.4g the temperatures and the structure still changed by %.2g after %d turns: "+
					"a smaller dt", t, change, most))
				break
			}
		}
		th.accept(t, T)
		record(i, t)
	}
	return finish(d.steps), nil
}
