package fem

import (
	"context"
	"errors"
	"fmt"
	"math"
)

// The heat equation where it is not linear: the conductivity and the specific heat depend on the temperature (warm.go),
// with radiation (radiation.go), the conductance of the contacts (thermal_contact.go) and heat made by the structure
// (thermomechanics.go). Steady, or a step of the θ-method with the properties at T* = θ·T + (1 − θ)·T₀:
//
//	C(T*)·(T − T₀)/Δt + K(T*)·T* + θ·q(T) + (1 − θ)·q(T₀) = θ·f₁ + (1 − θ)·f₀.
//
// Newton's method on it: its tangent has the derivative of the conductivity, which is not symmetric, so it is
// factorised as L·U; it is used again while the residual falls by five at each iteration.

// heatStep is a step (dt > 0) or a steady state (dt = 0).
type heatStep struct {
	s         *system
	k, c      []*piece // of the elements, with the properties of their materials as given
	edges     []*piece // the convection: its conductance
	links     []*piece // the contacts
	rad       []radTerm
	T0        []float64 // of every node, at the start (steady: a first guess)
	load      []float64 // on every node: θ·f₁ + (1 − θ)·f₀
	dt, theta float64
	warm      bool // some element has tables
	flows     []float64
	scale     float64
}

// star is T* of an element's nodes.
func (h *heatStep) star(T []float64, n int) float64 { return h.theta*T[n] + (1-h.theta)*h.T0[n] }

// mean is T* of an element.
func (h *heatStep) mean(T []float64, el *element) float64 {
	sum := 0.0
	for _, n := range el.nodes {
		sum += h.star(T, n)
	}
	return sum / float64(len(el.nodes))
}

// balance gives the heat that each node lacks at the temperatures T (of every node), on the equations: the largest against
// the largest flow of a piece, and the norm.
func (h *heatStep) balance(T, res []float64) (rel, norm float64) {
	s := h.s
	if h.flows == nil {
		h.flows = make([]float64, len(T))
	}
	out := h.flows
	h.scale = 0
	for d, f := range h.load {
		out[d] = f
		h.scale = math.Max(h.scale, math.Abs(f))
	}
	take := func(d int, q float64) {
		out[d] -= q
		h.scale = math.Max(h.scale, math.Abs(q))
	}
	most := 0.0 // the largest of the terms that a flow is the sum of: a body at one temperature has only their rounding
	for k, p := range h.k {
		kr, cr := 1.0, 1.0
		if h.warm {
			el := s.m.elems[k]
			if el.base != nil {
				T := h.mean(T, el)
				kr, _ = el.ratio("k", T)
				cr, _ = el.ratio("c", T)
			}
		}
		for i, di := range p.dofs {
			q := 0.0
			for j, dj := range p.dofs {
				x := kr * p.k[i*p.n+j] * h.star(T, dj)
				q += x
				most = math.Max(most, math.Abs(x))
			}
			if h.dt > 0 {
				for j, dj := range p.dofs {
					q += cr / h.dt * h.c[k].k[i*p.n+j] * (T[dj] - h.T0[dj])
				}
			}
			take(di, q)
		}
	}
	for _, list := range [][]*piece{h.edges, h.links} {
		for _, p := range list {
			for i, di := range p.dofs {
				q := 0.0
				for j, dj := range p.dofs {
					x := p.k[i*p.n+j] * h.star(T, dj)
					q += x
					most = math.Max(most, math.Abs(x))
				}
				take(di, q)
			}
		}
	}
	for _, t := range h.rad {
		q, _ := s.m.radHeat(t, T[t.node])
		q *= h.theta
		if h.theta < 1 {
			q0, _ := s.m.radHeat(t, h.T0[t.node])
			q += (1 - h.theta) * q0
		}
		take(t.node, q)
	}
	h.scale = math.Max(h.scale, 1e-3*most)
	most = 0
	for e, d := range s.dofOf {
		res[e] = out[d]
		most = math.Max(most, math.Abs(out[d]))
		norm += out[d] * out[d]
	}
	if h.scale > 0 {
		most /= h.scale
	}
	return most, math.Sqrt(norm)
}

// profile is that of the equations with the contacts in it.
func (h *heatStep) profile() []int {
	first := append([]int(nil), h.s.k.first...)
	for _, p := range h.links {
		lo := math.MaxInt
		for _, d := range p.dofs {
			if e := h.s.eq[d]; e >= 0 {
				lo = min(lo, e)
			}
		}
		for _, d := range p.dofs {
			if e := h.s.eq[d]; e >= 0 {
				first[e] = min(first[e], lo)
			}
		}
	}
	return first
}

func (h *heatStep) tangent(T []float64, first []int) *luSkyline {
	s := h.s
	a := newLUSkyline(first)
	add := func(p *piece, f float64) {
		for i, di := range p.dofs {
			ei := s.eq[di]
			if ei < 0 {
				continue
			}
			for j, dj := range p.dofs {
				if ej := s.eq[dj]; ej >= 0 {
					a.add(ei, ej, f*p.k[i*p.n+j])
				}
			}
		}
	}
	for k, p := range h.k {
		kr, cr := 1.0, 1.0
		el := s.m.elems[k]
		if h.warm && el.base != nil {
			var dk, dc float64
			Tm := h.mean(T, el)
			kr, dk = el.ratio("k", Tm)
			cr, dc = el.ratio("c", Tm)
			if dk != 0 || dc != 0 && h.dt > 0 { // what the properties change with the temperature of the element
				for i, di := range p.dofs {
					ei := s.eq[di]
					if ei < 0 {
						continue
					}
					q := 0.0
					for j, dj := range p.dofs {
						q += dk * p.k[i*p.n+j] * h.star(T, dj)
						if h.dt > 0 {
							q += dc / h.dt * h.c[k].k[i*p.n+j] * (T[dj] - h.T0[dj])
						}
					}
					for _, n := range el.nodes {
						if ej := s.eq[n]; ej >= 0 {
							a.add(ei, ej, q*h.theta/float64(len(el.nodes)))
						}
					}
				}
			}
		}
		add(p, h.theta*kr)
		if h.dt > 0 {
			add(h.c[k], cr/h.dt)
		}
	}
	for _, p := range h.edges {
		add(p, h.theta)
	}
	for _, p := range h.links {
		add(p, h.theta)
	}
	for _, t := range h.rad {
		if e := s.eq[t.node]; e >= 0 {
			_, dq := s.m.radHeat(t, T[t.node])
			a.add(e, e, h.theta*dq)
		}
	}
	return a
}

// solve brings T (with the prescribed temperatures in it) to the balance.
func (h *heatStep) solve(ctx context.Context, T []float64, conv *Convergence) error {
	s := h.s
	n := len(s.dofOf)
	res, dir := make([]float64, n), make([]float64, n)
	first := h.profile()
	var a *luSkyline
	fresh := false
	try := append([]float64(nil), T...)
	rel, norm := h.balance(T, res)
	for it := 0; it < 200 && !math.IsNaN(norm); it++ {
		conv.Residual = rel
		if rel <= 1e-10 {
			return nil
		}
		if ctx.Err() != nil {
			return interrupted(ctx.Err())
		}
		conv.Iterations++
		if a == nil {
			a = h.tangent(T, first)
			fresh = true
			if err := a.factorise(ctx); err != nil {
				if pivot, ok := errors.AsType[*pivotError](err); ok {
					return &SolveError{s.free(s.dofOf[pivot.eq])}
				}
				return interrupted(err)
			}
		}
		copy(dir, res)
		a.solve(dir)
		was, accepted := norm, false
		for alpha, ls := 1.0, 0; ls < 12 && !accepted; alpha, ls = alpha/2, ls+1 {
			for e, d := range s.dofOf {
				try[d] = T[d] + alpha*dir[e]
			}
			if r2, n2 := h.balance(try, res); n2 < norm {
				copy(T, try)
				rel, norm, accepted = r2, n2, true
			}
		}
		if !accepted {
			if rel <= 1e-7 { // the rounding
				return nil
			}
			if fresh {
				break
			}
			rel, norm = h.balance(T, res)
			a = nil
			continue
		}
		fresh = false
		if norm > was/5 {
			a = nil
		}
	}
	return errNoConvergence
}

// bent tells whether the heat of the model is not linear: properties by tables or contacts (with them the radiation is
// solved here too).
func (m *Model) heatBent() bool {
	return m.Problem == "thermal" && (m.warmed(false) || len(m.heatContacts) > 0)
}

// staticHeat is the steady state.
func (s *system) staticHeat(ctx context.Context) (*Result, error) {
	m := s.m
	h := &heatStep{s: s, k: s.pieces[:s.nElem], edges: s.pieces[s.nElem:], rad: m.radiationTerms(), T0: make([]float64, len(s.u)),
		load: append([]float64(nil), s.nodal...), theta: 1, warm: m.warmed(false), links: m.heatLinks(nil)}
	if err := m.checkRadiation(h.rad); err != nil {
		return nil, err
	}
	for _, p := range s.pieces {
		for i, d := range p.dofs {
			h.load[d] += p.f[i]
		}
	}
	T := m.firstGuess(h)
	for d, e := range s.eq {
		if e == -1 {
			T[d] = s.u[d]
		}
	}
	conv := &Convergence{Stages: 1, Load: 1}
	if err := h.solve(ctx, T, conv); err == errNoConvergence {
		return nil, &SolveError{fmt.Sprintf("the temperatures did not converge (after %d iterations, residual %.2g): check the tables of k, "+
			"the units of the temperatures, emissivity and stefanBoltzmann", conv.Iterations, conv.Residual)}
	} else if err != nil {
		return nil, err
	}
	conv.Converged = true
	copy(s.u, T)
	h.leave(T)
	r := s.result()
	s.extra = nil
	r.Solver, r.Convergence = "Newton-Raphson", conv
	s.warnRadiation(h.rad, r)
	return r, nil
}

// firstGuess is a uniform temperature: the mean of those prescribed, or of what the surfaces see.
func (m *Model) firstGuess(h *heatStep) []float64 {
	sum, n := 0.0, 0.0
	for _, fix := range m.fixed {
		sum, n = sum+fix[0], n+1
	}
	if n == 0 {
		for _, t := range h.rad {
			sum, n = sum+t.tSur, n+1
		}
		for _, x := range m.edges {
			if x.conv != nil {
				sum, n = sum+x.conv.tInf, n+1
			}
		}
	}
	T := make([]float64, len(h.T0))
	if n > 0 {
		for i := range T {
			T[i] = sum / n
		}
	}
	return T
}

// leave sets the system for its results at T: the pieces and the materials of the elements at their temperature, and
// what goes through the contacts and is radiated.
func (h *heatStep) leave(T []float64) {
	s := h.s
	if h.warm {
		for k, el := range s.m.elems {
			if el.base == nil {
				continue
			}
			Tm := h.mean(T, el)
			kr, _ := el.ratio("k", Tm)
			p := *h.k[k]
			p.k = scaled(p.k, kr)
			s.pieces[k], s.byElem[k] = &p, &p
			el.mat = el.base.heated(Tm)
		}
	}
	s.extra = make([]float64, len(s.u))
	for _, p := range h.links {
		for i, di := range p.dofs {
			for j, dj := range p.dofs {
				s.extra[di] += p.k[i*p.n+j] * T[dj]
			}
		}
	}
	s.addRadiation(h.rad, T, s.extra)
}
