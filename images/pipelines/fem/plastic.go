package fem

// Plastic hinges of frames (lumped plasticity) and the pushover analysis.
//
// "plasticHinges" in properties puts on the frames selected a plastic hinge at each end (and at the fractions of
// their length given in "at"): a joint as those of the releases (hinges.go), whose bending rotations (rz; in 3D ry
// and rz, about the bar's axes) are held by a rigid–plastic spring: very stiff (10⁶ times EI/L of the sub-element)
// while the moment is inside its yield surface, the moment on it once it reaches it, with a linear hardening in
// parallel. In 3D the surface is the ellipse (My/Mpy)² + (Mz/Mpz)² = 1 (associated flow, closest-point return in the
// metric of the elastic spring); torsion and the forces stay tied. The static analysis with plastic hinges is
// incremental, by the driver of the nonlinear one (geometric.go): load steps or arc length, the fixed loads first
// (the weight under a pushover), with geometry linear (internal forces K·u, rotations added) or nonlinear; the state
// of every hinge (its plastic rotation) is kept at each step reached. A pushover (analysis.pushover) follows the path
// by arc length until a displacement reaches its target, past all the loads: its path is the capacity curve.

import (
	"context"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"time"
)

// plasticSpec is what properties give of the plastic hinges of an element.
type plasticSpec struct {
	at        []float64  // fractions of the length (0 and 1: its ends)
	mp        [3]float64 // the plastic moments about the bar's x, y, z (x unused)
	hardening float64    // the slope after yielding, a fraction of 6EI/L of the bar
	capacity  float64    // the plastic rotation it may take (0: none given)
}

// plasticHinge is a hinge in a system: its law and its state.
type plasticHinge struct {
	comps     []int      // the components of the bar's axes it acts on
	k0, kh    [3]float64 // the elastic (rigid) spring and the hardening
	mp        [3]float64
	capacity  float64
	thp, trTh [3]float64 // the plastic rotation reached, and that of the last evaluation
	m         [3]float64 // the moment of the last evaluation
	onSurface [3]float64 // its part on the yield surface (without the hardening)
	ratio0    float64    // the moment against the surface (1 on it) at the last step reached
	slope     float64    // its growth with the load factor in the last step
	kt        mat3       // its tangent, in the bar's axes
	yielded   bool       // it has yielded at a step reached
	trYield   bool       // it yields in the last evaluation
	first     float64    // the load factor at which it yielded first
	firstV    float64    // and the displacement monitored then
	order     int        // its place in the sequence of yielding (1, 2…), 0 before
	beyond    bool       // its plastic rotation passed its capacity
}

// readPlastic reads plasticHinges of a property.
func (m *Model) readPlastic(c *object) (*plasticSpec, bool) {
	if !c.has("plasticHinges") {
		return nil, false
	}
	o := newObject(c.at("plasticHinges"), c.get("plasticHinges"), c.e)
	c.used["plasticHinges"] = true
	if o.m == nil {
		return nil, false
	}
	p := &plasticSpec{at: []float64{0, 1}, mp: [3]float64{math.NaN(), math.NaN(), math.NaN()}}
	if o.has("at") {
		switch v := o.get("at").(type) {
		case string:
			o.used["at"] = true
			if v != "ends" {
				o.fail("at", `is "ends" or a list of fractions of the length, from 0 to 1`)
			}
		default:
			p.at = nil
			for _, x := range o.vector("at", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10) {
				if x < 0 || x > 1 {
					o.fail("at", "the fractions are from 0 (the first node) to 1 (the second)")
				}
				p.at = append(p.at, x)
			}
			sort.Float64s(p.at)
		}
	}
	if o.has("Mp") {
		switch v := o.get("Mp").(type) {
		case float64:
			o.used["Mp"] = true
			if v <= 0 {
				o.fail("Mp", "must be greater than 0")
			}
			p.mp[1], p.mp[2] = v, v
		default:
			q := newObject(o.at("Mp"), v, o.e)
			if x, ok := q.num("y"); ok {
				p.mp[1] = x
			}
			if x, ok := q.num("z"); ok {
				p.mp[2] = x
			}
			q.done()
			o.used["Mp"] = true
		}
	}
	p.hardening = o.numOr("hardening", 0)
	p.capacity = o.numOr("capacity", 0)
	if p.hardening < 0 || p.capacity < 0 {
		o.fail("hardening", "hardening and capacity must not be negative")
	}
	o.done()
	return p, true
}

// settlePlastic checks the plastic hinges and computes their plastic moments where they are not given: fy·Z.
func (m *Model) settlePlastic(e *errorList) {
	for k, el := range m.elems {
		p := el.plastic
		if p == nil {
			continue
		}
		path := fmt.Sprintf("elements[%d]", k)
		if el.typ.kind != kindFrame {
			e.add(path, "%s has plastic hinges: they are for frames (FRAME2D, FRAME3D)", el.typ.name)
			return
		}
		for i, at := range p.at {
			if (at == 0 || at == 1) && el.releases[int(at)].set {
				e.add(path, "has releases and a plastic hinge at its %s: give one of them", [2]string{"start", "end"}[int(at)])
			}
			if i > 0 && at-p.at[i-1] < 1e-9 {
				e.add(path, "two plastic hinges at %g of its length", at)
			}
		}
		comps := []int{2}
		if el.typ.dim == 3 {
			comps = []int{1, 2}
		}
		for _, c := range comps {
			if !math.IsNaN(p.mp[c]) {
				continue
			}
			z := el.sec.Zz
			if c == 1 {
				z = el.sec.Zy
			}
			if math.IsNaN(el.mat.fy) || math.IsNaN(z) {
				e.add(path, "its plastic hinges need Mp (or the material's fy and the section's plastic modulus Z%s, or its shape)", [3]string{"x", "y", "z"}[c])
				return
			}
			p.mp[c] = el.mat.fy * z
		}
		m.plastic = true
	}
}

// newPlasticHinge makes the hinge of an element at a sub-element of length l.
func newPlasticHinge(el *element, l float64) *plasticHinge {
	p := el.plastic
	h := &plasticHinge{mp: p.mp, capacity: p.capacity, kt: mat3{}}
	h.comps = []int{2}
	if el.typ.dim == 3 {
		h.comps = []int{1, 2}
	}
	for _, c := range h.comps {
		ei := el.mat.E * el.sec.Iz
		if c == 1 {
			ei = el.mat.E * el.sec.Iy
		}
		h.k0[c] = 1e6 * ei / l
		h.kh[c] = p.hardening*6*ei/el.bar.L + 1e-6*ei/el.bar.L // a trace of stiffness: a mechanism is not singular
	}
	return h
}

// trial evaluates the hinge for the relative rotation rel (in the bar's axes) from its state at the last step:
// the moment and the tangent, kept in the hinge.
func (h *plasticHinge) trial(rel vec3) vec3 {
	var mtr [3]float64
	f := 0.0
	for _, c := range h.comps {
		mtr[c] = h.k0[c] * (rel[c] - h.thp[c])
		f += (mtr[c] / h.mp[c]) * (mtr[c] / h.mp[c])
	}
	h.trTh, h.kt, h.trYield = h.thp, mat3{}, false
	var mom [3]float64
	if f <= 1 {
		mom = mtr
		for _, c := range h.comps {
			h.kt[c][c] = h.k0[c]
		}
	} else {
		// M_c = Mtr_c / (1 + Δγ·k0_c/mp_c²) on the surface: g(Δγ) = Σ (M_c/mp_c)² − 1 falls with Δγ
		g := func(dg float64) (v, dv float64) {
			for _, c := range h.comps {
				a := h.k0[c] / (h.mp[c] * h.mp[c])
				q := 1 + dg*a
				x := mtr[c] / (h.mp[c] * q)
				v += x * x
				dv += -2 * x * x * a / q
			}
			return v - 1, dv
		}
		lo, hi := 0.0, 1.0
		for v, _ := g(hi); v > 0; v, _ = g(hi) {
			hi *= 4
		}
		dg := 0.0
		for range 100 {
			v, dv := g(dg)
			if math.Abs(v) < 1e-14 {
				break
			}
			if v > 0 {
				lo = dg
			} else {
				hi = dg
			}
			next := dg - v/dv
			if next <= lo || next >= hi {
				next = (lo + hi) / 2
			}
			dg = next
		}
		var xi, n [3]float64
		for _, c := range h.comps {
			a := 1 / (h.mp[c] * h.mp[c])
			mom[c] = mtr[c] / (1 + dg*h.k0[c]*a)
			n[c] = mom[c] * a
			h.trTh[c] = h.thp[c] + dg*n[c]
			xi[c] = 1 / (1/h.k0[c] + dg*a)
		}
		// the consistent tangent: Ξ − (Ξ·n)(Ξ·n)ᵀ / (nᵀ·Ξ·n)
		den := 0.0
		for _, c := range h.comps {
			den += n[c] * xi[c] * n[c]
		}
		for _, a := range h.comps {
			h.kt[a][a] = xi[a]
			for _, b := range h.comps {
				h.kt[a][b] -= xi[a] * n[a] * xi[b] * n[b] / den
			}
		}
		h.trYield = true
	}
	var out vec3
	for _, c := range h.comps {
		out[c] = mom[c] + h.kh[c]*rel[c]
		h.kt[c][c] += h.kh[c]
	}
	h.m, h.onSurface = out, mom
	return out
}

// commit keeps the state of the last evaluation, a step reached at the load factor lam.
func (h *plasticHinge) commit(lam, value float64, last *plasticSteps, order *int) {
	h.thp = h.trTh
	ratio := 0.0 // the moment against the surface now
	for _, c := range h.comps {
		x := h.onSurface[c] / h.mp[c]
		ratio += x * x
	}
	ratio = math.Sqrt(ratio)
	if h.trYield && !h.yielded {
		// where in the step it reached the surface: along the slope of its moment in the step before (the elastic
		// trial of its rigid spring says nothing of it), and the displacement along the slope of the step before
		ly, vy := lam, value
		if h.slope > 0 && last.valid {
			ly = math.Min(lam, last.lam+math.Max(0, 1-h.ratio0)/h.slope)
			if last.dl != 0 {
				vy = last.value + (ly-last.lam)*last.dv/last.dl
			}
		}
		h.yielded, h.first, h.firstV = true, ly, vy
		*order++
		h.order = *order
	}
	if last.valid && lam != last.lam {
		h.slope = (ratio - h.ratio0) / (lam - last.lam)
	}
	h.ratio0 = ratio
	if h.capacity > 0 {
		r := 0.0
		for _, c := range h.comps {
			r += h.thp[c] * h.thp[c]
		}
		h.beyond = h.beyond || math.Sqrt(r) > h.capacity
	}
}

// plasticSteps is the last step reached, for the load factor at which a hinge yields inside the next.
type plasticSteps struct {
	valid      bool
	lam, value float64
	dl, dv     float64 // the change of the load factor and of the displacement monitored in it
}

// commitPlastic keeps the state of every hinge at a step reached.
func (s *system) commitPlastic(lam, value float64) {
	for _, e := range s.j2 {
		e.commit()
	}
	for _, e := range s.j2s {
		e.commit()
	}
	last := &s.plasticLast
	for _, j := range s.joints {
		if j.plastic != nil {
			j.plastic.commit(lam, value, last, &s.plasticOrder)
		}
	}
	if last.valid {
		last.dl, last.dv = lam-last.lam, value-last.value
	}
	last.valid, last.lam, last.value = true, lam, value
}

// restartPlastic begins a new stage (the loads after the fixed ones), whose load factor starts at 0 again.
func (s *system) restartPlastic(value float64) {
	s.plasticLast = plasticSteps{valid: true, value: value}
	for _, j := range s.joints {
		if j.plastic != nil {
			j.plastic.slope = 0
		}
	}
}

// plasticEvaluate adds the forces of the plastic hinges tied exactly (all but those of the penalty, 3D with geometry
// nonlinear, which the joints have) to the internal forces, from the displacements u.
func (s *system) plasticEvaluate(u, fint []float64) {
	for _, j := range s.joints {
		h := j.plastic
		if h == nil || s.penalty {
			continue
		}
		r := j.axes
		if s.m.Dim == 2 {
			r = identity3
		}
		var d vec3
		for c := range 3 {
			d[c] = u[6*j.hidden+3+c] - u[6*j.node+3+c]
		}
		mg := r.t().vec(h.trial(r.vec(d)))
		for c := range 3 {
			fint[6*j.hidden+3+c] += mg[c]
			fint[6*j.node+3+c] -= mg[c]
		}
	}
}

// plasticTangent adds their tangents.
func (s *system) plasticTangent(add func(dofs []int, kk func(i, j int) float64)) {
	for _, j := range s.joints {
		h := j.plastic
		if h == nil || s.penalty {
			continue
		}
		r := j.axes
		if s.m.Dim == 2 {
			r = identity3
		}
		kg := r.t().mul(h.kt).mul(r)
		n, hd := 6*j.node+3, 6*j.hidden+3
		dofs := []int{n, n + 1, n + 2, hd, hd + 1, hd + 2}
		add(dofs, func(a, b int) float64 {
			v := kg[a%3][b%3]
			if (a < 3) != (b < 3) {
				return -v
			}
			return v
		})
	}
}

// PlasticState is the state of a plastic hinge in the result.
type PlasticState struct {
	Yielded  bool               `json:"yielded"`
	Load     *float64           `json:"load,omitempty"`     // the load factor at which it yielded first
	Order    int                `json:"order,omitempty"`    // its place in the sequence of yielding
	Rotation map[string]float64 `json:"rotation,omitempty"` // its plastic rotation about the bar's axes (rad)
	Ratio    float64            `json:"ratio"`              // the moment over the plastic moment (1 on the surface; the ellipse in 3D)
	Beyond   bool               `json:"beyondCapacity,omitempty"`
}

func (h *plasticHinge) state() *PlasticState {
	st := &PlasticState{Yielded: h.yielded, Order: h.order, Beyond: h.beyond}
	if h.yielded {
		l := h.first
		st.Load = &l
		st.Rotation = map[string]float64{}
		for _, c := range h.comps {
			st.Rotation[releaseNames[c]] = h.thp[c]
		}
	}
	r := 0.0
	for _, c := range h.comps {
		x := h.onSurface[c] / h.mp[c]
		r += x * x
	}
	st.Ratio = math.Sqrt(r)
	return st
}

// plasticAt tells whether the element has a plastic hinge at the fraction x of its length.
func (el *element) plasticAt(x float64) bool {
	if el.plastic == nil {
		return false
	}
	for _, at := range el.plastic.at {
		if math.Abs(at-x) <= 1e-9 {
			return true
		}
	}
	return false
}

// plasticRelease is the release of a plastic hinge: its bending rotations, held by its law and not by a spring.
func (el *element) plasticRelease() endRelease {
	r := endRelease{set: true}
	r.released[2] = true
	if el.typ.dim == 3 {
		r.released[1] = true
	}
	return r
}

// plasticRun tells whether the analysis follows the plastic hinges: the static one. In the other analyses a plastic
// hinge is rigid (its elastic spring).
func (m *Model) plasticRun() bool {
	return m.plastic && (m.Analysis == "static" || m.Analysis == "transient" && (m.dyn.method == "explicit" || m.needsHot()))
}

// pushover is analysis.pushover: the path goes on past all the loads until the displacement monitored reaches target.
type pushover struct {
	dof    int // 6·node + component
	target float64
}

// fixedLinear is what the fixed loads give a system: on its equations (in their axes) and in its pieces, sub-elements
// and nodes, to be scaled with the others at the end.
type fixedLinear struct {
	rhs    []float64
	nodal  []float64
	pieces [][]float64
	subs   map[*subElement]*fixedSub
}

// linearFixed gathers the fixed loads (fixed: true) for the plastic analysis with geometry linear.
func (s *system) linearFixed(ctx context.Context, opt Options) (*fixedLinear, error) {
	m := s.m
	var out *fixedLinear
	for i, lc := range m.cases {
		if !lc.fixed {
			continue
		}
		m.loadCase(i)
		cs := newSystem(m)
		err := cs.number(ctx, opt)
		if err == nil && len(cs.pieces) != len(s.pieces) {
			err = &SolveError{"the fixed loads change the division of the model (internal)"}
		}
		if err == nil {
			cs.staticRHS()
			if out == nil {
				out = &fixedLinear{rhs: make([]float64, s.k.n), nodal: make([]float64, len(s.u)), pieces: make([][]float64, len(s.pieces)),
					subs: map[*subElement]*fixedSub{}}
			}
			for d, v := range cs.nodal {
				out.nodal[d] += v
				if e := s.eq[d]; e >= 0 {
					out.rhs[e] += v
				}
			}
			for k, piece := range cs.pieces {
				if out.pieces[k] == nil {
					out.pieces[k] = make([]float64, len(piece.f))
				}
				for j, d := range piece.dofs {
					out.pieces[k][j] += piece.f[j]
					if e := s.eq[d]; e >= 0 {
						out.rhs[e] += piece.f[j]
					}
				}
			}
			for k, f := range cs.frames {
				for j, sub := range f.subs {
					own := s.frames[k].subs[j]
					fs := out.subs[own]
					if fs == nil {
						fs = &fixedSub{}
						out.subs[own] = fs
					}
					for c := range 12 {
						fs.f[c] += sub.f[c]
					}
					for c := range 6 {
						fs.q0[c] += sub.q0[c]
						fs.q1[c] += sub.q1[c]
					}
				}
			}
		}
		cs.release()
		m.loadCase(0)
		if err != nil {
			return nil, err
		}
	}
	if out != nil {
		localVector(s.skew, out.rhs)
	}
	return out, nil
}

// plasticProblem is the static analysis with plastic hinges and geometry linear, for the nonlinear solvers: the
// internal forces K·u and those of the hinges, against λ times the loads and the fixed ones.
type plasticProblem struct {
	s      *system
	global *skyline[float64] // K in global axes, not factorised: the tangent is turned from it
	local  *skyline[float64] // K in the axes of the equations
	rhs    []float64         // the loads (with the prescribed values) on the equations
	fixed  *fixedLinear
	stage1 bool
	x      []float64 // the unknowns of the equations
	u      []float64 // the displacements of every degree of freedom
	held   []float64 // the prescribed values
	fh     []float64 // the forces of the hinges on the degrees of freedom
	r      []float64
	lam    float64
	mu     float64
	scale  float64
}

func (p *plasticProblem) evaluate(lambda float64) {
	s := p.s
	p.mu = 0
	if p.fixed != nil {
		p.mu = 1
		if p.stage1 {
			lambda, p.mu = 0, lambda
		}
	}
	p.lam = lambda
	clear(p.u)
	xg := globalCopy(s.skew, p.x)
	for e, d := range s.dofOf {
		p.u[d] = xg[e]
	}
	for d, e := range s.eq {
		if e == -1 {
			p.u[d] = lambda * p.held[d]
		}
	}
	clear(p.fh)
	s.plasticEvaluate(p.u, p.fh)
	s.j2Evaluate(p.u, lambda, p.fh)
	if s.con != nil {
		s.con.evaluate(p.u)
		s.con.forces(p.fh)
	}
	fe := make([]float64, len(p.r))
	for e, d := range s.dofOf {
		fe[e] = p.fh[d]
	}
	localVector(s.skew, fe)
	kx := p.local.mul(p.x)
	p.scale = 0
	for e := range p.r {
		ext := lambda * p.rhs[e]
		if p.fixed != nil {
			ext += p.mu * p.fixed.rhs[e]
		}
		p.r[e] = ext - kx[e] - fe[e]
		p.scale = math.Max(p.scale, math.Max(math.Abs(ext), math.Abs(kx[e])))
	}
	// and the forces of the law, also on the supports: a body all of it elastoplastic, stretched by them, has no others
	for d, e := range s.eq {
		if e != -2 {
			p.scale = math.Max(p.scale, math.Abs(p.fh[d]))
		}
	}
}

func (p *plasticProblem) residual() float64 {
	out := 0.0
	for _, v := range p.r {
		out = math.Max(out, math.Abs(v))
	}
	if p.scale == 0 {
		return out
	}
	return out / p.scale
}

func (p *plasticProblem) outOfBalance() float64      { return math.Sqrt(dotf(p.r, p.r)) }
func (p *plasticProblem) outOfBalanceOn(r []float64) { copy(r, p.r) }

func (p *plasticProblem) tangent(k *skyline[float64]) {
	s := p.s
	copy(k.v, p.global.v)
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
	s.plasticTangent(add)
	s.j2Tangent(p.u, p.lam, add)
	if s.con != nil {
		s.con.symmetric(add)
	}
	localMatrix(s.skew, k, true)
}

func (p *plasticProblem) skewed() bool { return p.s.con != nil && p.s.con.slip }

// skew adds the part of the contact's tangent that is not symmetric (friction slipping).
func (p *plasticProblem) skew(add func(i, j int, x float64)) { p.s.contactSkew(add) }

func (p *plasticProblem) correct(linSolver, []float64) {}
func (p *plasticProblem) save() any                    { return append([]float64{}, p.x...) }
func (p *plasticProblem) restore(state any)            { copy(p.x, state.([]float64)) }

func (p *plasticProblem) advance(from any, du []float64, alpha float64) {
	x0 := from.([]float64)
	for e := range p.x {
		p.x[e] = x0[e] + alpha*du[e]
	}
}

func (p *plasticProblem) stepLength(du []float64) float64 {
	big := 0.0
	for _, v := range du {
		big = math.Max(big, math.Abs(v))
	}
	return big
}

// monitored is the displacement of the path: that of analysis.monitor (or the pushover's), or the largest
// translation of a node.
func (m *Model) monitoredOf(u []float64) float64 {
	if d := m.geo.monitor; d >= 0 {
		return u[d]
	}
	big := 0.0
	for n := range len(u) / 6 { // the nodes inside the frames too
		big = math.Max(big, math.Hypot(math.Hypot(u[6*n], u[6*n+1]), u[6*n+2]))
	}
	return big
}

// pathWatch ends the path of a plastic analysis: at the pushover's target, or where the structure has no stiffness
// left (a mechanism: the load factor no longer grows with the displacement, or falls).
type pathWatch struct {
	m         *Model
	monitored func() float64
	k0        float64 // the stiffness of the first step, Δλ/Δv
	lastL     float64
	lastV     float64
	steps     int
	mechanism bool
	reached   bool
	ref       float64 // the sum of the loads along the pushover's direction
}

func (w *pathWatch) stop(lam float64) bool {
	v := w.monitored()
	dl, dv := lam-w.lastL, v-w.lastV
	w.lastL, w.lastV = lam, v
	w.steps++
	if w.m.geo.push != nil {
		t := w.m.geo.push.target
		if v*math.Copysign(1, t) >= math.Abs(t) {
			w.reached = true
			return true
		}
		return false
	}
	if w.steps == 1 || w.k0 == 0 {
		if dv != 0 {
			w.k0 = math.Abs(dl / dv)
		}
		return false
	}
	if dl <= 0 || math.Abs(dl/dv) < 1e-3*w.k0 {
		w.mechanism = true
		return true
	}
	return false
}

// plasticStatic is the static analysis with plastic hinges and geometry linear: the fixed loads in load steps, then
// the loads by arc length to all of them (or to the pushover's target, or a mechanism).
func (s *system) plasticStatic(ctx context.Context, opt Options) (*Result, error) {
	m := s.m
	begin := time.Now()
	s.linearJ2()
	rhs := s.staticRHS()
	global := s.k.clone()
	localMatrix(s.skew, s.k, true)
	localVector(s.skew, rhs)
	p := &plasticProblem{s: s, global: global, local: s.k.clone(), rhs: rhs, x: make([]float64, s.k.n), u: make([]float64, len(s.u)),
		held: append([]float64(nil), s.u...), fh: make([]float64, len(s.u)), r: make([]float64, s.k.n)}
	var err error
	if p.fixed, err = s.linearFixed(ctx, opt); err != nil {
		return nil, err
	}
	ns := &nlSolver{n: s.k.n, k: s.k, tol: m.geo.tol, maxIter: m.geo.maxIter, what: "plastic", scaled: true, energy: m.plastic, watchdog: s.m.contactNL,
		maxLoad: 1 / float64(m.geo.increments)}
	ns.flows = len(s.j2)+len(s.j2s) > 0
	if dl, ok := ctx.Deadline(); ok {
		ns.soft = begin.Add(dl.Sub(begin) * 85 / 100)
	}
	conv := &Convergence{}
	s.con = newContactRun(m, len(s.u))
	ns.after = func(lam float64) *branchStart {
		p.evaluate(lam)
		s.commitPlastic(lam, m.monitoredOf(p.u))
		if s.con != nil {
			s.con.commit(p.u)
		}
		return nil
	}
	fixedReached := 1.0
	if p.fixed != nil {
		p.stage1 = true
		err := ns.ramp(ctx, p, conv)
		p.stage1 = false
		if err != nil && err != errNoConvergence {
			return nil, err
		}
		if err != nil {
			fixedReached = conv.Load
		}
		conv.Load = 0
		p.evaluate(0)
		s.restartPlastic(m.monitoredOf(p.u))
	}
	ns.predictor = slices.ContainsFunc(p.held, func(v float64) bool { return v != 0 })
	var path []PathPoint
	w := &pathWatch{m: m, monitored: func() float64 { return m.monitoredOf(p.u) }, ref: s.loadAlong()}
	// the results at a load factor: the displacements reached; the loads scaled to them, and the forces of the hinges
	// as extra forces. The loads are kept as they are, to be scaled again for each step of an animation.
	loads := func() {}
	settle := func(lam float64) {
		loads()
		copy(s.u, p.u)
		s.extra = append([]float64(nil), p.fh...)
		s.scaleLoads(lam, p.mu, p.fixed)
	}
	// a step reached, kept for an animation in the viewer (path_animation.go)
	keep := func(lambda float64) {
		if s.path == nil {
			return
		}
		state, plastic, contact := p.save(), s.savePlastic(), s.saveContact()
		s.keepStep(lambda, m.monitoredOf(p.u), func() {
			p.restore(state)
			if plastic != nil {
				plastic()
			}
			if contact != nil {
				contact()
			}
			p.evaluate(lambda)
			settle(lambda)
		})
	}
	onStep := func(lambda float64) {
		path = append(path, PathPoint{Load: lambda, Value: m.monitoredOf(p.u), Contact: s.pairForces()})
		keep(lambda)
	}
	if fixedReached < 1 {
		err = errNoConvergence
	} else {
		p.evaluate(0)
		if s.startPath(); s.path != nil {
			loads = s.saveLoads()
			keep(0)
		}
		w.lastV = m.monitoredOf(p.u)
		if m.plastic && m.geo.arc {
			ns.past, ns.stop = m.geo.push != nil || m.geo.collapse, w.stop
			_, err = ns.arcLength(ctx, p, conv, m.geo.maxSteps, 1/float64(m.geo.increments), onStep)
		} else { // contact alone, or control "load": in load steps
			ns.onStep = onStep
			err = ns.ramp(ctx, p, conv)
		}
	}
	if err != nil && err != errNoConvergence {
		return nil, err
	}
	lam := conv.Load
	if fixedReached < 1 {
		p.stage1 = true
		p.evaluate(fixedReached)
		lam = 0
	} else {
		p.evaluate(lam)
	}
	conv.Residual = p.residual()
	conv.Converged = err == nil && !w.mechanism && (m.geo.push == nil || w.reached)
	settle(lam)
	if s.path != nil {
		state, plastic, contact := p.save(), s.savePlastic(), s.saveContact()
		s.endPath(func() {
			p.restore(state)
			if plastic != nil {
				plastic()
			}
			if contact != nil {
				contact()
			}
			p.evaluate(lam)
			settle(lam)
		})
	}
	r := s.result()
	r.Solver, r.Convergence, r.Path = "arc-length", conv, path
	if !m.plastic {
		r.Solver = "Newton-Raphson"
		return r, nil
	}
	s.plasticSummary(r, w, lam, fixedReached, err)
	return r, nil
}

// scaleLoads leaves the loads of the system at lam times its own plus mu times the fixed ones: those the results
// take (reactions, the forces along the frames).
func (s *system) scaleLoads(lam, mu float64, fixed *fixedLinear) {
	for d := range s.nodal {
		s.nodal[d] *= lam
		if fixed != nil {
			s.nodal[d] += mu * fixed.nodal[d]
		}
	}
	for k, piece := range s.pieces {
		for j := range piece.f {
			piece.f[j] *= lam
			if fixed != nil && fixed.pieces[k] != nil {
				piece.f[j] += mu * fixed.pieces[k][j]
			}
		}
	}
	for _, f := range s.frames {
		for _, sub := range f.subs {
			for c := range 12 {
				sub.f[c] *= lam
			}
			for c := range 6 {
				sub.q0[c] *= lam
				sub.q1[c] *= lam
			}
			if fixed == nil {
				continue
			}
			if fs := fixed.subs[sub]; fs != nil {
				for c := range 12 {
					sub.f[c] += mu * fs.f[c]
				}
				for c := range 6 {
					sub.q0[c] += mu * fs.q0[c]
					sub.q1[c] += mu * fs.q1[c]
				}
			}
		}
	}
}

// PlasticSummary is the result of a static analysis with plastic hinges.
type PlasticSummary struct {
	Hinges    int     `json:"hinges"`    // the plastic hinges of the model
	Yielded   int     `json:"yielded"`   // those that yielded
	Mechanism bool    `json:"mechanism"` // the path ended where the structure had no stiffness left (a mechanism, or a limit load)
	Peak      float64 `json:"peakFactor"`
	// the load factor reached at the end, the largest on the path (the collapse load factor, where Mechanism), and the
	// displacement monitored at the end
	Load     float64         `json:"loadFactor"`
	Value    float64         `json:"value"`
	Sequence []PlasticEvent  `json:"sequence,omitempty"`
	Pushover *PushoverResult `json:"pushover,omitempty"`
	Beyond   []int           `json:"beyondCapacity,omitempty"` // the elements with a hinge past its capacity
	// the continuum with plasticity: its points of integration, those that have yielded and those yielding at the end,
	// and the largest equivalent plastic strain
	Points           int     `json:"points,omitempty"`
	YieldedPoints    int     `json:"yieldedPoints,omitempty"`
	YieldingPoints   int     `json:"yieldingPoints,omitempty"`
	MaxPlasticStrain float64 `json:"maxPlasticStrain,omitempty"`
}

// PlasticEvent is a hinge yielding: its place in the sequence, the load factor and the displacement monitored then.
type PlasticEvent struct {
	Order   int      `json:"order"`
	Element int      `json:"element"`
	End     string   `json:"end"`
	Node    int      `json:"node"`
	At      *float64 `json:"at,omitempty"`
	Load    float64  `json:"load"`
	Value   float64  `json:"value"`
}

// PushoverResult tells of analysis.pushover.
type PushoverResult struct {
	Node      int     `json:"node"`
	Dof       string  `json:"dof"`
	Target    float64 `json:"target"`
	Reached   bool    `json:"reached"`
	BaseShear float64 `json:"peakBaseShear"` // the sum of the loads (not the fixed ones) along the dof, at the peak factor
}

// plasticSummary fills the result's plastic summary, and its warnings.
func (s *system) plasticSummary(r *Result, w *pathWatch, lam, fixedReached float64, err error) {
	m := s.m
	// the largest load factor of the steps reached (arc length's peak counts the step past all the loads too)
	ps := &PlasticSummary{Load: lam, Value: m.monitoredOf(s.u), Mechanism: w.mechanism}
	for _, pt := range r.Path {
		ps.Peak = math.Max(ps.Peak, pt.Load)
	}
	ps.Peak = math.Max(ps.Peak, lam)
	if w.mechanism && r.Summary != nil {
		c := ps.Peak
		r.Summary.CriticalFactor = &c
	}
	beyond := map[int]bool{}
	for _, j := range s.joints {
		h := j.plastic
		if h == nil {
			continue
		}
		ps.Hinges++
		if h.beyond && !beyond[j.elem] {
			beyond[j.elem] = true
			ps.Beyond = append(ps.Beyond, j.elem)
		}
		if !h.yielded {
			continue
		}
		ps.Yielded++
		ev := PlasticEvent{Order: h.order, Element: j.elem, End: j.endName(), Node: j.node, Load: h.first, Value: h.firstV}
		if j.end == 2 {
			at := j.at
			ev.At = &at
		}
		ps.Sequence = append(ps.Sequence, ev)
	}
	sort.Slice(ps.Sequence, func(a, b int) bool { return ps.Sequence[a].Order < ps.Sequence[b].Order })
	s.j2Results(r, ps)
	sort.Ints(ps.Beyond)
	if push := m.geo.push; push != nil {
		c := push.dof % 6
		ps.Pushover = &PushoverResult{Node: push.dof / 6, Dof: dofNames[c], Target: push.target, Reached: w.reached, BaseShear: ps.Peak * w.ref}
	}
	r.Plastic = ps
	switch {
	case fixedReached < 1:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the fixed loads alone could not be reached: the analysis stopped at %.0f%% of them; "+
			"the structure collapses under them, or is a mechanism", 100*fixedReached))
	case w.mechanism:
		what := fmt.Sprintf("%d plastic hinges yielded", ps.Yielded)
		if ps.Points > 0 {
			what = fmt.Sprintf("%d of %d points of the continuum yielding", ps.YieldingPoints, ps.Points)
			if ps.Hinges > 0 {
				what = fmt.Sprintf("%d plastic hinges yielded, %s", ps.Yielded, what)
			}
		}
		r.Warnings = append(r.Warnings, fmt.Sprintf("plastic collapse: the structure became a mechanism (or reached a limit load) at %.4g "+
			"times the loads (%s); the results are those of that point", ps.Peak, what))
	case m.geo.push != nil && !w.reached:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the pushover did not reach its target (%g) after %d steps: it stopped at %g, at %.4g "+
			"times the loads (raise maxSteps)", m.geo.push.target, len(r.Path), ps.Value, lam))
	case err != nil:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis did not converge beyond %.0f%% of the loads: the results are those of "+
			"that fraction", 100*lam))
	}
	if len(ps.Beyond) > 0 {
		r.Warnings = append(r.Warnings, fmt.Sprintf("plastic hinges of elements %v rotated past their capacity", ps.Beyond))
	}
}

// loadAlong is the sum of the system's loads along the pushover's direction.
func (s *system) loadAlong() float64 {
	push := s.m.geo.push
	if push == nil {
		return 0
	}
	c := push.dof % 6
	sum := 0.0
	for d := c; d < len(s.nodal); d += 6 {
		sum += s.nodal[d]
	}
	for _, piece := range s.pieces {
		for j, d := range piece.dofs {
			if d%6 == c {
				sum += piece.f[j]
			}
		}
	}
	return sum
}

// readSteps reads the keys of the steps of a static analysis with geometry linear: they apply to the plastic hinges
// only, which checkSteps tells once the properties are known.
func (m *Model) readSteps(a *object) {
	m.geo.monitor = -1
	for _, k := range []string{"branch", "imperfection"} {
		if a.has(k) {
			a.used[k] = true
			a.fail(k, "applies to geometry nonlinear only")
		}
	}
	for _, k := range []string{"increments", "tolerance", "maxIterations", "control", "maxSteps", "monitor", "pushover", "collapse"} {
		if a.has(k) {
			m.geo.given = append(m.geo.given, k)
		}
	}
	m.geo.incGiven = a.has("increments")
	m.geo.increments = a.integer("increments", 10, 1, 10000)
	m.geo.maxIter = a.integer("maxIterations", 50, 1, 10000)
	m.geo.tol = a.numOr("tolerance", 1e-8)
	if m.geo.tol <= 0 || m.geo.tol >= 1 {
		a.fail("tolerance", "must be between 0 and 1")
	}
	m.geo.loadGiven = a.oneOf("control", "arcLength", "load", "arcLength") == "load"
	m.geo.arc = !m.geo.loadGiven // load steps: a path driven by prescribed displacements, through contact
	m.geo.maxSteps = a.integer("maxSteps", 200, 1, 100000)
	m.readPushover(a)
	m.readMonitor(a)
}

// fixedLoadsApply tells where fixed: true applies.
const fixedLoadsApply = "applies to the buckling analysis, to the static one with geometry nonlinear and to that of a model with plastic " +
	"hinges (the loads not multiplied by the load factor)"

// readPushover reads analysis.pushover: {node, dof, target}.
func (m *Model) readPushover(a *object) {
	if b, ok := a.get("collapse").(bool); a.has("collapse") {
		a.used["collapse"] = true
		if !ok {
			a.fail("collapse", "must be true or false")
		}
		m.geo.collapse = b
	}
	if !a.has("pushover") {
		return
	}
	if m.geo.collapse {
		a.fail("collapse", "give the pushover or collapse, not both")
	}
	o := newObject(a.at("pushover"), a.get("pushover"), a.e)
	a.used["pushover"] = true
	if o.m == nil {
		return
	}
	node := o.integer("node", -1, 0, 1<<30)
	dof := o.oneOf("dof", "", "ux", "uy", "uz")
	target, _ := o.num("target")
	if !o.has("node") || !o.has("dof") || !o.has("target") {
		o.fail("node", "the pushover needs node, dof and target (the displacement to reach)")
	} else if target == 0 {
		o.fail("target", "must not be 0")
	}
	o.done()
	if a.has("monitor") {
		a.used["monitor"] = true
		a.fail("monitor", "the pushover monitors its own node and dof")
	}
	for c, name := range dofNames {
		if name == dof && node >= 0 {
			m.geo.push = &pushover{dof: 6*node + c, target: target}
			m.geo.monitor = 6*node + c
		}
	}
}

// checkSteps checks the keys of the steps against what the model is: the plastic hinges are followed by arc length.
func (m *Model) checkSteps(e *errorList) {
	if m.Analysis != "static" || m.Problem != "structural" {
		return
	}
	if !m.geo.on && !m.plastic && !m.contactNL {
		for _, k := range m.geo.given {
			e.add("analysis."+k, "applies to geometry nonlinear, to a model with plastic hinges, or to contact with friction or self contact")
		}
		for i, lc := range m.cases {
			if lc.fixed {
				e.add(fmt.Sprintf("loads (case %d)", i), "%s", fixedLoadsApply)
				break
			}
		}
		return
	}
	if m.geo.collapse && !m.plastic {
		e.add("analysis.collapse", "applies to a model with plastic hinges")
	}
	if !m.plastic && m.geo.push == nil {
		return
	}
	if m.geo.loadGiven && (m.geo.collapse || m.geo.push != nil) {
		e.add("analysis.control", "the collapse and the pushover follow the path by arc length: leave control out")
	}
	if m.geo.branch {
		e.add("analysis.branch", "takes no plastic hinges nor pushover")
	}
	if m.geo.push != nil && len(m.combos) > 0 {
		e.add("analysis.pushover", "takes no combinations: give the lateral loads as the loads, and the others as fixed loads")
	}
	if d := m.geo.monitor; d >= 0 && d/6 >= len(m.Nodes) {
		e.add("analysis.monitor.node", "there is no node %d", d/6)
	}
	m.geo.arc = !m.geo.loadGiven
	for _, pair := range m.contacts {
		if pair.method == "dual" { // by load steps (settleContacts)
			m.geo.arc = false
		}
	}
	if !m.geo.incGiven {
		m.geo.increments = 10
	}
}

// plasticSymbols draws a small cube on the bar at each plastic hinge, labelled with its plastic moments and, after
// the static analysis, its state.
func (x *viewerExporter) plasticSymbols(s symbolMesh, size float64) {
	if x.s == nil {
		return
	}
	h := 0.02 * size
	for _, j := range x.s.joints {
		pl := j.plastic
		if pl == nil {
			continue
		}
		el := x.m.elems[j.elem]
		g := el.bar
		rad := math.Min(0.8*h, 0.1*g.L)
		at := g.a.add(g.axes[0].scale(j.at * g.L))
		switch j.end {
		case 0:
			at = at.add(g.axes[0].scale(rad))
		case 1:
			at = at.add(g.axes[0].scale(-rad))
		}
		var mp []string
		for _, c := range pl.comps {
			mp = append(mp, fmt.Sprintf("Mp%s = %s", [3]string{"x", "y", "z"}[c], siValue(pl.mp[c], "N·m")))
		}
		where := fmt.Sprintf("%s at node %d", j.endName(), j.node+1)
		if j.end == 2 {
			where = fmt.Sprintf("at %.3g of its length", j.at)
		}
		state := ""
		if x.m.plasticRun() {
			st := pl.state()
			switch {
			case st.Yielded:
				state = fmt.Sprintf("; yielded %s at %.4g times the loads", ordinal(st.Order), *st.Load)
				var rot []string
				for _, c := range pl.comps {
					rot = append(rot, fmt.Sprintf("%s %.3g", releaseNames[c], st.Rotation[releaseNames[c]]))
				}
				state += ", plastic rotation " + strings.Join(rot, ", ") + " rad"
				if st.Beyond {
					state += ", past its capacity"
				}
			default:
				state = fmt.Sprintf("; elastic, at %.0f%% of its plastic moment", 100*st.Ratio)
			}
		}
		s.label(fmt.Sprintf("Plastic hinge (element %d, %s): %s%s", j.elem+1, where, strings.Join(mp, ", "), state))
		s.v.lift = vec3{}
		s.v.onBar = j.elem + 1
		s.box(at, 0.5*rad, []int{el.nodes[0], el.nodes[1]})
		s.v.onBar = 0
	}
}

// ordinal is 1st, 2nd, 3rd, 4th…
func ordinal(n int) string {
	suffix := "th"
	switch {
	case n%100 >= 11 && n%100 <= 13:
	case n%10 == 1:
		suffix = "st"
	case n%10 == 2:
		suffix = "nd"
	case n%10 == 3:
		suffix = "rd"
	}
	return fmt.Sprintf("%d%s", n, suffix)
}
