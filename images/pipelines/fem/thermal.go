package fem

import (
	"context"
	"errors"
	"fmt"
	"math"
)

// The thermal transient C·Ṫ + K·T = Q(t) with the θ-method, and the
// thermomechanical analysis: each step solves it and then the structure, with
// ΔT = T − Tref.

func (m *Model) readThermalAnalysis(a *object) {
	d := &m.dyn
	if m.coupled != (m.Analysis == "thermomechanical") || !m.coupled && m.Problem != "thermal" {
		a.fail("type", "thermalTransient is for thermal problems, and thermomechanical for those with both")
		return
	}
	d.dt = positive(a, "dt")
	if math.IsNaN(d.dt) {
		a.fail("dt", "is required")
	}
	if d.steps = a.integer("steps", 0, 1, maxSteps); d.steps == 0 {
		a.fail("steps", "is required (from 1 to %d)", maxSteps)
	}
	d.theta = a.numOr("theta", 1)
	if d.theta < 0.5 || d.theta > 1 {
		a.fail("theta", "must be between 0.5 and 1 (below 0.5 the integration is only conditionally stable)")
	}
	if d.t0 = a.get("T0"); d.t0 == nil {
		a.fail("T0", "is required: the initial temperature")
	}
	if !m.coupled {
		m.Analysis = "thermalTransient"
		return
	}
	tRef, ok := a.num("Tref")
	if !ok {
		a.fail("Tref", "is required: the temperature without strains")
	}
	d.tRef = tRef
	d.quasiStatic = a.oneOf("mechanics", "quasiStatic", "quasiStatic", "dynamic") == "quasiStatic"
	m.readCoupling(a)
	if !d.quasiStatic && m.structural() {
		readDamping(a, d)
		m.Analysis = "transient" // readBase depends on it
		m.readBase(a)
		readNewmark(a, d)
		if a.has("initial") {
			d.fromStatic = a.oneOf("initial", "rest", "rest", "static") == "static"
		}
	} else if !d.quasiStatic {
		for _, k := range []string{"damping", "base", "newmark", "initial"} {
			a.used[k] = true
		}
	}
	if m.Analysis = "transient"; !m.structural() {
		m.Analysis = "thermalTransient"
	}
}

func (m *Model) readInitialTemperature(o *object, s *selector) {
	d := &m.dyn
	d.temp0 = make([]float64, len(m.Nodes))
	fill := func(v float64) {
		for i := range d.temp0 {
			d.temp0[i] = v
		}
	}
	if v, ok := toNumber(d.t0); ok {
		fill(v)
		return
	}
	holder := newObject("analysis", map[string]any{"T0": d.t0}, o.e)
	given := map[int]bool{}
	holder.objects("T0", func(c *object) {
		v, ok := c.num("T")
		if !ok && !c.has("T") {
			c.fail("T", "is required")
		}
		for _, n := range s.nodes(c, "nodes") {
			d.temp0[n] = v
			given[n] = true
		}
	})
	if len(given) < len(m.Nodes) && len(o.e.list) == 0 {
		holder.fail("T0", "does not give the temperature of every node (%d of %d): begin with one for \"all\"", len(given), len(m.Nodes))
	}
}

// capacity is the piece of C of an element.
func (m *Model) capacity(el *element) *piece {
	if el.typ.dim == 3 && el.typ.kind == kindSolid {
		return m.solid3Mass(el, el.mat.Rho*el.mat.C, 1)
	}
	p := newPiece(el.typ.nodes)
	copy(p.dofs, el.nodes)
	rc := el.mat.Rho * el.mat.C
	total := 0.0
	add := func(n []float64, w float64) {
		total += w
		for i := range n {
			for j := range n {
				p.k[i*p.n+j] += n[i] * n[j] * w
			}
		}
	}
	switch el.typ.kind {
	case kindSolid:
		for _, g := range el.typ.massPoints() {
			n, _, _, det := m.at(el, g.xi, g.eta)
			add(n, rc*el.sec.T*det*g.w*m.turnAt(el.nodes, n))
		}
	case kindShell:
		for _, z := range shellMid {
			add(z[:], rc*el.sec.T*el.shell.area/3)
		}
	default:
		m.eachLinePoint(el, func(n, _ []float64, w float64) { add(n, rc*el.sec.A*w) })
	}
	if m.dyn.lumped {
		p.lump(1, total)
	}
	return p
}

// thermalRun integrates the temperatures.
type thermalRun struct {
	s        *system
	capacity []*piece
	cases    []*caseSystem
	k, c     *skyline[float64]
	fact     *skyline[float64]
	fixed    []couplingTerm
	temp     []float64 // of every node
	before   []float64 // at the previous step
	load     []float64 // of the equations, at the last instant
	t        float64
	// radiation: its terms, C/dt + θ·K not factorised, the matrix of its iterations (with θ times the diagonal of
	// the radiation, diag) and the first error of a step
	rad  []radTerm
	a    *skyline[float64]
	radM *skyline[float64]
	diag []float64
	err  error
	ctx  context.Context
	// the heat that is not linear (conduction.go): the step, the pieces of the elements as given, the heat that the
	// structure makes at each node (W) and the conductances of the contacts now
	bent   *heatStep
	source []float64
	links  []*piece
	start  []float64 // the temperatures at the start of the last step
}

// couplingTerm is an entry of the matrices between an equation and a prescribed
// temperature.
type couplingTerm struct {
	eq, dof int
	k, c    float64
}

func (s *system) newThermalRun(ctx context.Context) (*thermalRun, error) {
	m, d := s.m, &s.m.dyn
	r := &thermalRun{s: s}
	for _, el := range m.elems {
		r.capacity = append(r.capacity, m.capacity(el))
	}
	var edges []*piece // the convection of the edges and nodes of every case
	for i := range m.cases {
		m.loadCase(i)
		c := &caseSystem{sys: newSystem(m)}
		if name := m.cases[i].function; name != "" {
			c.function = d.functions[name]
		}
		c.nodal = append([]float64(nil), c.sys.nodal...)
		for _, p := range c.sys.pieces[c.sys.nElem:] {
			for j, dof := range p.dofs {
				c.nodal[dof] += p.f[j]
			}
			edges = append(edges, p)
		}
		c.f = append([]float64(nil), c.nodal...)
		for _, p := range c.sys.pieces[:c.sys.nElem] {
			for j, dof := range p.dofs {
				c.f[dof] += p.f[j]
			}
		}
		r.cases = append(r.cases, c)
	}
	m.loadCase(0)
	// The edges only bring conductance to the system: their loads are nodal.
	s.pieces = s.pieces[:s.nElem]
	for _, p := range edges {
		q := *p
		q.f = make([]float64, p.n)
		s.pieces = append(s.pieces, &q)
	}
	r.k = s.k
	s.assembleInto(r.k, s.pieces)
	r.c = newSkyline[float64](r.k.first)
	s.assembleInto(r.c, r.capacity)
	index := map[[2]int]int{}
	for which, list := range [][]*piece{s.pieces, r.capacity} {
		for _, p := range list {
			for i, di := range p.dofs {
				for j, dj := range p.dofs {
					if s.eq[di] < 0 || s.eq[dj] >= 0 {
						continue
					}
					key := [2]int{di, dj}
					at, ok := index[key]
					if !ok {
						at = len(r.fixed)
						index[key] = at
						r.fixed = append(r.fixed, couplingTerm{eq: s.eq[di], dof: dj})
					}
					if which == 0 {
						r.fixed[at].k += p.k[i*p.n+j]
					} else {
						r.fixed[at].c += p.k[i*p.n+j]
					}
				}
			}
		}
	}
	if m.heatBent() || m.heatSource {
		if err := m.checkRadiation(m.radiationTerms()); err != nil {
			return nil, err
		}
		r.ctx, r.links = ctx, m.heatLinks(nil)
		r.bent = &heatStep{s: s, k: append([]*piece(nil), s.pieces[:s.nElem]...), c: append([]*piece(nil), r.capacity...),
			edges: s.pieces[s.nElem:], rad: m.radiationTerms(), dt: d.dt, theta: d.theta, warm: m.warmed(false)}
		r.source = make([]float64, len(s.u))
		r.temp = append([]float64(nil), d.temp0...)
		r.prescribe(r.temp, 0)
		r.before, r.start = r.temp, r.temp
		r.load = r.loadAt(0)
		return r, nil
	}
	r.fact = combine(1/d.dt, r.c, d.theta, r.k)
	if r.rad = m.radiationTerms(); len(r.rad) > 0 {
		if err := m.checkRadiation(r.rad); err != nil {
			return nil, err
		}
		r.a, r.ctx = r.fact.clone(), ctx
	}
	var pivot *pivotError
	if _, err := r.fact.factorise(ctx); errors.As(err, &pivot) {
		return nil, &SolveError{s.free(s.dofOf[pivot.eq])}
	} else if err != nil {
		return nil, interrupted(err)
	}
	r.temp = append([]float64(nil), d.temp0...)
	r.prescribe(r.temp, 0)
	r.before = append([]float64(nil), r.temp...)
	r.load = r.loadAt(0)
	return r, nil
}

func (r *thermalRun) prescribe(temp []float64, t float64) {
	m := r.s.m
	for n, fix := range m.fixed {
		temp[n] = fix[0] * m.dyn.functions[m.fixedBy[n]].at(t)
	}
}

func (r *thermalRun) factors(t float64) []float64 {
	f := make([]float64, len(r.cases))
	for c, x := range r.cases {
		f[c] = x.function.at(t)
	}
	return f
}

// loadAt is Q(t), on the equations.
func (r *thermalRun) loadAt(t float64) []float64 {
	f := make([]float64, len(r.s.dofOf))
	for c, k := range r.factors(t) {
		if k == 0 {
			continue
		}
		for e, d := range r.s.dofOf {
			f[e] += k * r.cases[c].f[d]
		}
	}
	return f
}

func (r *thermalRun) step(t float64) {
	if r.bent != nil {
		next, err := r.attempt(t)
		if err != nil {
			r.err = err
			return
		}
		r.accept(t, next)
		return
	}
	s, d := r.s, &r.s.m.dyn
	x := make([]float64, len(s.dofOf))
	for e, dof := range s.dofOf {
		x[e] = r.temp[dof]
	}
	next := append([]float64(nil), r.temp...)
	r.prescribe(next, t)
	load := r.loadAt(t)
	ct, kt := r.c.mul(x), r.k.mul(x)
	for e := range x {
		x[e] = ct[e]/d.dt - (1-d.theta)*kt[e] + d.theta*load[e] + (1-d.theta)*r.load[e]
	}
	for _, f := range r.fixed {
		x[f.eq] -= f.c/d.dt*(next[f.dof]-r.temp[f.dof]) + f.k*(d.theta*next[f.dof]+(1-d.theta)*r.temp[f.dof])
	}
	if len(r.rad) > 0 {
		x = r.radiate(x)
	} else {
		r.fact.solve(x)
	}
	for e, dof := range s.dofOf {
		next[dof] = x[e]
	}
	r.before, r.temp, r.load, r.t = r.temp, next, load, t
}

// full is the load of the instant on every node.
func (r *thermalRun) full(t, f float64, out []float64) {
	for c, k := range r.factors(t) {
		for d := range out {
			out[d] += f * k * r.cases[c].f[d]
		}
	}
}

// attempt gives the temperatures of every node at t, from those of the last step, with the heat and the contacts of now.
func (r *thermalRun) attempt(t float64) ([]float64, error) {
	h, d := r.bent, &r.s.m.dyn
	h.T0, h.links = r.temp, r.links
	h.load = append([]float64(nil), r.source...)
	r.full(t, d.theta, h.load)
	if d.theta < 1 {
		r.full(r.t, 1-d.theta, h.load)
	}
	next := append([]float64(nil), r.temp...)
	r.prescribe(next, t)
	conv := &Convergence{}
	if err := h.solve(r.ctx, next, conv); err == errNoConvergence {
		return nil, &SolveError{fmt.Sprintf("the temperatures did not converge in the step to t = %g (residual %.2g): a smaller dt, or check the "+
			"tables of k and c, the units of the temperatures, emissivity and stefanBoltzmann", t, conv.Residual)}
	} else if err != nil {
		return nil, err
	}
	return next, nil
}

// accept takes them as those of the step.
func (r *thermalRun) accept(t float64, next []float64) {
	r.before, r.temp, r.start, r.t = r.temp, next, r.temp, t
}

// set leaves the system with the temperatures and loads of the instant.
func (r *thermalRun) set() {
	s := r.s
	copy(s.u, r.temp)
	if h := r.bent; h != nil {
		h.T0, h.links = r.start, r.links
		h.leave(r.temp)
		s.extra = nil
		if h.warm {
			for k, el := range s.m.elems {
				if el.base == nil {
					continue
				}
				if cr, _ := el.ratio("c", h.mean(r.temp, el)); cr != 1 || r.capacity[k] != h.c[k] {
					p := *h.c[k]
					p.k = scaled(p.k, cr)
					r.capacity = append([]*piece(nil), r.capacity...)
					r.capacity[k] = &p
				}
			}
		}
	}
	f := r.factors(r.t)
	for d := range s.nodal {
		s.nodal[d] = 0
		for c, k := range f {
			s.nodal[d] += k * r.cases[c].nodal[d]
		}
	}
	for i, p := range s.pieces[:s.nElem] {
		for j := range p.f {
			p.f[j] = 0
			for c, k := range f {
				p.f[j] += k * r.cases[c].sys.pieces[i].f[j]
			}
		}
	}
}

func (r *thermalRun) result() *Result {
	r.set()
	s := r.s
	s.extra = make([]float64, len(s.u))
	for _, p := range r.capacity {
		for i, di := range p.dofs {
			for j, dj := range p.dofs {
				s.extra[di] += p.k[i*p.n+j] * (r.temp[dj] - r.before[dj]) / s.m.dyn.dt
			}
		}
	}
	// the stored heat and the radiated one may cancel at each node: the scale of the balance is theirs
	stored := s.extra
	s.extra = make([]float64, len(s.u))
	s.addRadiation(r.rad, r.temp, s.extra)
	if h := r.bent; h != nil {
		h.leave(r.temp)
		for d, v := range r.source {
			s.extra[d] -= v
		}
	}
	for d, v := range stored {
		s.extraScale = math.Max(s.extraScale, math.Max(math.Abs(v), math.Abs(s.extra[d])))
		s.extra[d] += v
	}
	x := s.result()
	s.extra, s.extraScale = nil, 0
	return x
}

func temperatureSeries(m *Model, warn *[]string) []*Series {
	var list []*Series
	for _, h := range m.dyn.history {
		list = append(list, &Series{Nodes: h.nodes, Field: "T", spec: h})
	}
	if len(list) == 0 && !m.coupled {
		at := 0 // a node that can change, in the middle of the list
		for i := range m.Nodes {
			if _, fixed := m.fixed[i]; !fixed && (at == 0 || i <= len(m.Nodes)/2) {
				at = i
			}
		}
		h := historySpec{nodes: []int{at}, field: "T"}
		list = append(list, &Series{Nodes: h.nodes, Field: "T", spec: h})
		*warn = append(*warn, fmt.Sprintf("output.history was not given: showing T of node %d", at))
	}
	return list
}

func (r *thermalRun) values(list []*Series) (out []float64) {
	for _, x := range list {
		for _, n := range x.spec.nodes {
			out = append(out, r.temp[n])
		}
	}
	return out
}

// warnStep compares the step with the functions of the thermal problem.
func (r *thermalRun) warnStep(warn *[]string) {
	used := map[string]float64{}
	for i, c := range r.cases {
		if c.function != nil {
			used[r.s.m.cases[i].function] = c.function.spacing()
		}
	}
	for _, name := range r.s.m.fixedBy {
		if f := r.s.m.dyn.functions[name]; f != nil {
			used[name] = f.spacing()
		}
	}
	for _, name := range sortedNames(used) {
		if sp := used[name]; sp > 0 && r.s.m.dyn.dt > sp*(1+1e-9) {
			*warn = append(*warn, fmt.Sprintf("dt is too large for the function %q: use %.3g or less", name, sp))
		}
	}
}

func (s *system) thermalTransient(ctx context.Context) (*Result, error) {
	m, d := s.m, &s.m.dyn
	res := s.emptyResult()
	r, err := s.newThermalRun(ctx)
	if err != nil {
		return nil, err
	}
	r.warnStep(&res.Warnings)
	res.History = temperatureSeries(m, &res.Warnings)
	beginSeries(res.History)
	lo, hi := math.Inf(1), math.Inf(-1)
	next := 0
	for i := 0; i <= d.steps; i++ {
		if ctx.Err() != nil {
			return nil, interrupted(ctx.Err())
		}
		t := float64(i) * d.dt
		if i > 0 {
			if r.step(t); r.err != nil {
				return nil, r.err
			}
		}
		for _, v := range r.temp {
			lo, hi = math.Min(lo, v), math.Max(hi, v)
		}
		kept := i%d.every == 0 || i == d.steps
		track(res.History, r.values(res.History), i == 0, t, kept)
		if kept {
			res.Time = append(res.Time, t)
		}
		for next < len(d.times) && int(math.Round(d.times[next]/d.dt)) <= i {
			x := r.result()
			shot := Snapshot{Time: t, Nodes: x.Nodes, Reactions: x.Reactions, Elements: x.Elements, Gauss: x.Gauss, Shells: x.Shells}
			if d.theta == 1 && i > 0 { // the balance of a step is at its end
				e := x.Summary.Equilibrium
				shot.Equilibrium = &e
			}
			res.Snapshots = append(res.Snapshots, shot)
			s.shot = append([]float64(nil), s.u...)
			keep := *r
			s.shotLoads = func() { keep.set() }
			s.shots = append(s.shots, viewerShot{u: s.shot, loads: s.shotLoads})
			next++
		}
	}
	m.loadCase(0)
	endSeries(res.History, res.Summary)
	res.Summary.Max = map[string]Peak{"T max": {Value: hi}, "T min": {Value: lo}}
	return res, nil
}

// heating turns temperatures into loads of the structure. Each element has the
// forces of a unit ΔT: at each node in the 2D continuum, uniform in the rest.
type heating struct {
	s    *system
	ref  float64
	temp []float64
	unit []heatUnit // of each element
}

type heatUnit struct {
	f   [][]float64   // [column][degree of freedom of the piece]
	sub [][12]float64 // frames: of each sub-element, local
	all [][]float64   // frames: and in the axes of its piece
}

func (s *system) newHeating(ref float64) *heating {
	m := s.m
	h := &heating{s: s, ref: ref, unit: make([]heatUnit, len(m.elems))}
	for k, el := range m.elems {
		saved := el.loads
		el.loads = elementLoads{}
		savedT := m.dT
		m.dT = make([]float64, len(m.Nodes))
		u := &h.unit[k]
		switch el.typ.kind {
		case kindSolid:
			for _, n := range el.nodes {
				m.dT[n] = 1
				u.f = append(u.f, m.solidPiece(el).f)
				m.dT[n] = 0
			}
		case kindFrame:
			el.loads.dT[0] = 1
			n, _, _ := thermalActions(el, el.loads.dT)
			for _, sub := range s.frames[k].subs {
				var f [12]float64
				f[0], f[6] = -n, n
				g := make([]float64, 12)
				for i := range g {
					g[i] = sub.t[0][i]*f[0] + sub.t[6][i]*f[6]
				}
				u.sub = append(u.sub, f)
				u.all = append(u.all, g)
			}
		default:
			el.loads.dT[0] = 1
			var p *piece
			switch el.typ.kind {
			case kindBar:
				p = m.barPiece(el)
			case kindTruss:
				p = m.trussPiece(el)
			default:
				p = m.shellPiece(el)
			}
			u.f = [][]float64{p.f}
		}
		el.loads, m.dT = saved, savedT
	}
	return h
}

func (h *heating) copy() *heating {
	c := *h
	c.temp = append([]float64(nil), h.temp...)
	return &c
}

// mean is the uniform ΔT of an element that is not a solid.
func (h *heating) mean(el *element) float64 {
	sum := 0.0
	for _, n := range el.nodes {
		sum += h.temp[n]
	}
	sum /= float64(len(el.nodes))
	if el.typ.name == "BAR03" {
		sum = (h.temp[el.nodes[0]] + h.temp[el.nodes[1]] + 4*h.temp[el.nodes[2]]) / 6
	}
	return sum - h.ref
}

// each gives the thermal forces of the pieces of some elements (nil: all).
func (h *heating) each(only []int, f func(el *element, p *piece, sub *subElement, force []float64, local *[12]float64, dT float64)) {
	m := h.s.m
	if only == nil {
		only = sequence(0, len(m.elems)-1, 1)
	}
	for _, k := range only {
		el, u := m.elems[k], &h.unit[k]
		if el.typ.kind == kindFrame {
			dT := h.mean(el)
			for i, sub := range h.s.frames[k].subs {
				f(el, sub.piece, sub, scaled(u.all[i], dT), &u.sub[i], dT)
			}
			continue
		}
		p := h.s.byElem[k]
		if el.typ.kind != kindSolid {
			dT := h.mean(el)
			f(el, p, nil, scaled(u.f[0], dT), nil, dT)
			continue
		}
		sum := make([]float64, p.n)
		for c, n := range el.nodes {
			for i, v := range u.f[c] {
				sum[i] += v * (h.temp[n] - h.ref)
			}
		}
		f(el, p, nil, sum, nil, 0)
	}
}

func scaled(a []float64, k float64) []float64 {
	b := make([]float64, len(a))
	for i, v := range a {
		b[i] = k * v
	}
	return b
}

// addLoad adds the thermal forces to a vector on the equations.
func (h *heating) addLoad(f []float64) {
	h.each(nil, func(_ *element, p *piece, _ *subElement, force []float64, _ *[12]float64, _ float64) {
		for i, d := range p.dofs {
			if e := h.s.eq[d]; e >= 0 {
				f[e] += force[i]
			}
		}
	})
}

// addTo adds them to the loads of the system, for its fields.
func (h *heating) addTo(only []int) {
	h.each(only, func(el *element, p *piece, sub *subElement, force []float64, local *[12]float64, dT float64) {
		for i, v := range force {
			p.f[i] += v
		}
		if sub != nil {
			for i, v := range local {
				sub.f[i] += v * dT
			}
			sub.dT[0] += dT
		}
	})
	m := h.s.m
	if only == nil {
		only = sequence(0, len(m.elems)-1, 1)
	}
	for _, k := range only {
		if el := m.elems[k]; el.typ.kind != kindSolid {
			el.loads.dT[0] += h.mean(el)
		}
	}
	for n := range m.dT {
		m.dT[n] += h.temp[n] - h.ref
	}
}

// quasi solves the structure statically at each step.
type quasi struct {
	r       *response
	fact    *skyline[float64]
	u, zero []float64
}

func (q *quasi) state() (u, v, a []float64) { return q.u, q.zero, q.zero }
func (q *quasi) coordinates() []float64     { return nil }
func (q *quasi) step(t float64) {
	q.u = q.r.load(t, false)
	q.fact.solve(q.u)
}

func (s *system) thermomechanical(ctx context.Context, opt Options) (*Result, error) {
	m, d := s.m, &s.m.dyn
	ts := newSystem(m.thermal)
	defer func() { ts.release() }()
	if err := ts.number(ctx, opt); err != nil {
		return nil, err
	}
	m.thermal.heatSource = m.needsHot()
	th, err := ts.newThermalRun(ctx)
	if err != nil {
		return nil, err
	}
	if m.needsHot() {
		return s.thermoNonlinear(ctx, th)
	}
	r, err := s.newResponse(ctx)
	if err != nil {
		return nil, err
	}
	r.result.Problem, r.result.Analysis = "thermomechanical", "thermomechanical"
	th.warnStep(&r.result.Warnings)
	r.warnSpacing()
	r.heat = s.newHeating(d.tRef)
	r.heat.temp = th.temp
	temps := temperatureSeries(m.thermal, &r.result.Warnings)
	beginSeries(temps)
	track(temps, th.values(temps), true, 0, true)
	var st stepper
	var ray *Rayleigh
	static := func(fail string) (*skyline[float64], error) {
		fact := r.k.clone()
		var pivot *pivotError
		if _, err := fact.factorise(ctx); errors.As(err, &pivot) {
			return nil, &SolveError{fail + s.free(s.dofOf[pivot.eq])}
		} else if err != nil {
			return nil, interrupted(err)
		}
		return fact, nil
	}
	if d.quasiStatic {
		fact, err := static("")
		if err != nil {
			return nil, err
		}
		q := &quasi{r: r, fact: fact, zero: make([]float64, r.k.n)}
		q.step(0)
		st = q
		ray = &Rayleigh{}
	} else {
		u0, v0 := make([]float64, r.k.n), make([]float64, r.k.n)
		for e, dof := range s.dofOf {
			u0[e], v0[e] = d.u0[dof], d.v0[dof]
		}
		if d.fromStatic {
			fact, err := static("initial: static needs a static solution, but ")
			if err != nil {
				return nil, err
			}
			u0 = r.load(0, false)
			fact.solve(u0)
		}
		if ray, err = r.rayleigh(ctx); err != nil {
			return nil, err
		}
		if st, err = r.newNewmark(ctx, ray, u0, v0); err != nil {
			return nil, err
		}
	}
	res, err := r.integrate(ctx, st, ray, func(t float64, kept bool) {
		if th.err != nil {
			return
		}
		th.step(t)
		r.heat.temp = th.temp
		track(temps, th.values(temps), false, t, kept)
	})
	if err == nil {
		err = th.err
	}
	if err != nil {
		return nil, err
	}
	m.thermal.loadCase(0)
	endSeries(temps, res.Summary)
	res.History = append(res.History, temps...)
	return res, nil
}
