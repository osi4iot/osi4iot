package fem

import (
	"context"
	"fmt"
	"math"
)

// Radiation of a surface to its surroundings: q = ε·σ·(T⁴ − Tsur⁴) leaving the body, the temperatures absolute (T −
// absoluteZero). It is lumped at the nodes: each takes the area of its part of the surface (the row sums of the
// consistent matrix of a convection with h = 1), so its tangent, 4·ε·σ·A·T³, is diagonal and does not change the
// profile. The steady state is solved by Newton (newton.go); the transient one by a few iterations per step on the
// matrix of the θ-method with that diagonal.

const stefanBoltzmannSI = 5.670374419e-8 // W/(m²·K⁴)

// radiation is what a load gives: the emissivity and the temperature of the surroundings (on the model's scale).
type radiation struct {
	eps, tSur float64
}

// radSource is where a radiation load acts: a boundary (a side, a face of a tetrahedron, an edge of a shell), the
// faces of a shell (sides 1 or 2) or the lateral surface of a bar (elem), or the free end of a bar (node, area).
type radSource struct {
	edge  *edge
	elem  int
	node  int
	area  float64
	sides float64
	radiation
}

// radTerm is the radiation of a node: ea = ε·area.
type radTerm struct {
	node     int
	ea, tSur float64
}

// readRadiation reads emissivity and Tsur of a thermal load; nil if it has neither. Tsur defaults to the Tinf of a
// convection of the same load.
func readRadiation(c *object, conv *convection) *radiation {
	if !c.has("emissivity") && !c.has("Tsur") {
		return nil
	}
	eps, ok := c.num("emissivity")
	switch {
	case !ok:
		c.fail("emissivity", "is required with Tsur")
	case eps <= 0 || eps > 1:
		c.fail("emissivity", "must be greater than 0 and at most 1")
	}
	t, ok := c.num("Tsur")
	if !ok {
		if conv == nil {
			c.fail("Tsur", "is required with emissivity (or Tinf, which it then takes)")
			return nil
		}
		t = conv.tInf
	}
	return &radiation{eps, t}
}

// radiationTerms lumps the radiation of the model at its nodes.
func (m *Model) radiationTerms() []radTerm {
	var out []radTerm
	add := func(node int, area float64, r radiation) {
		if area != 0 {
			out = append(out, radTerm{node: node, ea: r.eps * area, tSur: r.tSur})
		}
	}
	for _, src := range m.rad {
		switch {
		case src.edge != nil:
			p := m.edgePiece(edgeLoad{edge: *src.edge, conv: &convection{h: 1, load: -1}})
			for i, d := range p.dofs {
				a := 0.0
				for j := range p.dofs {
					a += p.k[i*p.n+j]
				}
				add(d, a, src.radiation)
			}
		case src.node >= 0:
			add(src.node, src.area, src.radiation)
		default:
			el := m.elems[src.elem]
			if el.typ.kind == kindShell {
				for _, n := range el.nodes {
					add(n, src.sides*el.shell.area/3, src.radiation)
				}
				continue
			}
			area := make([]float64, len(el.nodes))
			m.eachLinePoint(el, func(n, _ []float64, w float64) {
				for i := range n {
					area[i] += n[i] * el.sec.P * w
				}
			})
			for i, n := range el.nodes {
				add(n, area[i], src.radiation)
			}
		}
	}
	return out
}

// checkRadiation tells of surroundings at or below absolute zero, the usual sign of temperatures in °C without
// analysis.absoluteZero.
func (m *Model) checkRadiation(terms []radTerm) error {
	for _, t := range terms {
		if t.tSur-m.zero <= 0 {
			return &SolveError{fmt.Sprintf("the radiation needs absolute temperatures: Tsur = %g is not above absolute zero (%g); "+
				"with temperatures in °C give analysis.absoluteZero: -273.15", t.tSur, m.zero)}
		}
	}
	return nil
}

// radHeat is the heat a term radiates at the temperature T (on the model's scale), and its derivative. Below absolute
// zero, which only an iteration on its way or wrong units reach, it is continued as an odd function (a·|a|³), so that
// it keeps growing with T and the equations keep a single solution.
func (m *Model) radHeat(t radTerm, T float64) (q, dq float64) {
	a, s := T-m.zero, t.tSur-m.zero
	q = m.sigma * t.ea * (a*math.Abs(a)*a*a - s*s*s*s)
	dq = 4 * m.sigma * t.ea * math.Abs(a) * a * a
	return q, dq
}

// radProblem is the steady state with radiation for the Newton solver: K·T + q(T) = f on the equations. lambda goes
// from the radiation linearised about Tsur (0: a linear problem) to the real one (1).
type radProblem struct {
	s     *system
	a     *skyline[float64] // K, not factorised
	rhs   []float64         // f, with the prescribed temperatures moved to it
	terms []radTerm
	x     []float64 // the temperatures of the equations
	r     []float64 // the out-of-balance heat, f − K·T − q
	scale float64
	lam   float64
}

func (p *radProblem) heat(t radTerm, T float64) (q, dq float64) {
	m := p.s.m
	q, dq = m.radHeat(t, T)
	if p.lam == 1 {
		return q, dq
	}
	s := t.tSur - m.zero
	h := 4 * m.sigma * t.ea * s * s * s // the linearised radiation, h·(T − Tsur)
	return p.lam*q + (1-p.lam)*h*(T-t.tSur), p.lam*dq + (1-p.lam)*h
}

func (p *radProblem) evaluate(lambda float64) {
	p.lam = lambda
	kx := p.a.mul(p.x)
	p.scale = 0
	for e := range p.r {
		p.r[e] = p.rhs[e] - kx[e]
		p.scale = math.Max(p.scale, math.Max(math.Abs(p.rhs[e]), math.Abs(kx[e])))
	}
	for _, t := range p.terms {
		if e := p.s.eq[t.node]; e >= 0 {
			q, _ := p.heat(t, p.x[e])
			p.r[e] -= q
			p.scale = math.Max(p.scale, math.Abs(q))
		}
	}
}

func (p *radProblem) residual() float64 {
	out := 0.0
	for _, v := range p.r {
		out = math.Max(out, math.Abs(v))
	}
	if p.scale == 0 {
		return out
	}
	return out / p.scale
}

func (p *radProblem) outOfBalance() float64      { return math.Sqrt(dotf(p.r, p.r)) }
func (p *radProblem) outOfBalanceOn(r []float64) { copy(r, p.r) }

func (p *radProblem) tangent(k *skyline[float64]) {
	copy(k.v, p.a.v)
	for _, t := range p.terms {
		if e := p.s.eq[t.node]; e >= 0 {
			_, dq := p.heat(t, p.x[e])
			k.add(e, e, dq)
		}
	}
}

func (p *radProblem) correct(*skyline[float64], []float64) {}
func (p *radProblem) save() any                            { return append([]float64{}, p.x...) }
func (p *radProblem) restore(state any)                    { copy(p.x, state.([]float64)) }

func (p *radProblem) advance(from any, du []float64, alpha float64) {
	x0 := from.([]float64)
	for e := range p.x {
		p.x[e] = x0[e] + alpha*du[e]
	}
}

func (p *radProblem) stepLength(du []float64) float64 {
	big := 0.0
	for _, v := range du {
		big = math.Max(big, math.Abs(v))
	}
	return big
}

// staticRadiation is the steady state of a thermal model with radiation.
func (s *system) staticRadiation(ctx context.Context, terms []radTerm) (*Convergence, error) {
	if err := s.m.checkRadiation(terms); err != nil {
		return nil, err
	}
	rhs := s.staticRHS()
	p := &radProblem{s: s, a: s.k.clone(), rhs: rhs, terms: terms, x: make([]float64, s.k.n), r: make([]float64, s.k.n)}
	ns := &nlSolver{n: s.k.n, k: s.k, tol: 1e-9, maxIter: 50, what: "thermal"}
	conv := &Convergence{}
	// the linearised problem first (one step), then the radiation as it is
	if err := ns.newton(ctx, p, 0, conv); err != nil && err != errNoConvergence {
		return nil, err
	}
	conv.Stages = 0
	err := ns.ramp(ctx, p, conv)
	if err != nil && err != errNoConvergence {
		return nil, err
	}
	p.evaluate(1)
	conv.Residual, conv.Converged = p.residual(), err == nil
	if err != nil {
		return nil, &SolveError{fmt.Sprintf("the radiation did not converge (after %d iterations, at %.0f%% of the way from the linearised "+
			"radiation to the real one): check the units of the temperatures, emissivity and stefanBoltzmann", conv.Iterations, 100*conv.Load)}
	}
	s.extra = make([]float64, len(s.u))
	for e, d := range s.dofOf {
		if math.IsNaN(p.x[e]) || math.IsInf(p.x[e], 0) {
			return nil, &SolveError{"the solution overflows: check the magnitudes of the model"}
		}
		s.u[d] = p.x[e]
	}
	s.addRadiation(terms, s.u, s.extra)
	return conv, nil
}

// addRadiation adds the heat that each node radiates at the temperatures T (of every node) to out.
func (s *system) addRadiation(terms []radTerm, T, out []float64) {
	for _, t := range terms {
		q, _ := s.m.radHeat(t, T[t.node])
		out[t.node] += q
	}
}

// warnRadiation tells of nodes that radiate below absolute zero at the end, which only wrong units give.
func (s *system) warnRadiation(terms []radTerm, r *Result) {
	for _, t := range terms {
		if s.u[t.node]-s.m.zero < 0 {
			r.Warnings = append(r.Warnings, fmt.Sprintf("node %d radiates at T = %g, below absolute zero (%g): check the units "+
				"of the temperatures (analysis.absoluteZero: -273.15 for °C)", t.node, s.u[t.node], s.m.zero))
			return
		}
	}
}

// radiate solves a step of the θ-method with radiation, (C/dt + θ·K)·T + θ·q(T) = b − (1 − θ)·q(Tn), b the right
// side of the linear step and Tn the temperatures of the previous one. Newton on C/dt + θ·(K + D), D the derivative of
// the radiation (diagonal), factorised again only when D has changed by more than a tenth since the last time (so a
// slow transient keeps one factorisation), with a line search along each step. A step that does not converge leaves
// r.err.
func (r *thermalRun) radiate(b []float64) []float64 {
	s, m, theta := r.s, r.s.m, r.s.m.dyn.theta
	y := make([]float64, len(b))
	for e, dof := range s.dofOf {
		y[e] = r.temp[dof]
	}
	for _, t := range r.rad {
		if e := s.eq[t.node]; e >= 0 {
			q, _ := m.radHeat(t, r.temp[t.node])
			b[e] -= (1 - theta) * q
		}
	}
	// the out-of-balance heat at x, its largest value against the largest term, and its norm
	res := make([]float64, len(b))
	balance := func(x []float64) (rel, norm float64) {
		ax := r.a.mul(x)
		scale, out := 0.0, 0.0
		for e := range res {
			res[e] = b[e] - ax[e]
			scale = math.Max(scale, math.Max(math.Abs(b[e]), math.Abs(ax[e])))
		}
		for _, t := range r.rad {
			if e := s.eq[t.node]; e >= 0 {
				q, _ := m.radHeat(t, x[e])
				res[e] -= theta * q
				scale = math.Max(scale, theta*math.Abs(q))
			}
		}
		for _, v := range res {
			out = math.Max(out, math.Abs(v))
		}
		if scale > 0 {
			out /= scale
		}
		return out, math.Sqrt(dotf(res, res))
	}
	d := make([]float64, len(b))
	// tangent factorises C/dt + θ·(K + D) at x if D has changed since the last time (or always)
	tangent := func(x []float64, always bool) error {
		clear(d)
		for _, t := range r.rad {
			if e := s.eq[t.node]; e >= 0 {
				_, dq := m.radHeat(t, x[e])
				d[e] += theta * dq
			}
		}
		stale := always || r.radM == nil
		for e := 0; e < len(d) && !stale; e++ {
			stale = math.Abs(d[e]-r.diag[e]) > 0.1*math.Abs(r.diag[e])
		}
		if !stale {
			return nil
		}
		if r.radM == nil {
			r.radM = r.a.clone()
		} else {
			copy(r.radM.v, r.a.v)
		}
		for e, v := range d {
			r.radM.add(e, e, v)
		}
		r.diag = append(r.diag[:0], d...)
		if _, err := r.radM.factorise(r.ctx); err != nil {
			return interrupted(err)
		}
		return nil
	}
	try := make([]float64, len(y))
	rel, norm := balance(y)
	fresh := false // the factorisation is that of y
	for it := 0; it < 60 && !math.IsNaN(norm); it++ {
		if rel <= 1e-10 {
			return y
		}
		if !fresh {
			if r.err = tangent(y, false); r.err != nil {
				return y
			}
		}
		dir := append([]float64(nil), res...)
		r.radM.solve(dir)
		accepted := false
		for alpha, ls := 1.0, 0; ls < 30 && !accepted; alpha, ls = alpha/2, ls+1 {
			for e := range y {
				try[e] = y[e] + alpha*dir[e]
			}
			if r2, n2 := balance(try); n2 < norm {
				copy(y, try)
				rel, norm, accepted = r2, n2, true
			}
		}
		if !accepted {
			if fresh { // not even the tangent of now lowers it
				break
			}
			if r.err = tangent(y, true); r.err != nil {
				return y
			}
			rel, norm = balance(y)
			fresh = true
			continue
		}
		fresh = false
	}
	r.err = &SolveError{fmt.Sprintf("the radiation did not converge in the step to t = %g: a smaller dt, or check the units of the "+
		"temperatures, emissivity and stefanBoltzmann", r.t+m.dyn.dt)}
	return y
}
