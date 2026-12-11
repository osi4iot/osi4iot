package fem

import (
	"context"
	"errors"
	"math"
	"math/rand"
)

// The stability of the path of a static analysis with geometry nonlinear. At each step reached the tangent is
// factorised once more: its negative pivots are the directions in which the equilibrium is unstable (the energy has a
// saddle there), path[i].unstable. Where their number changes between two steps the path went through a critical
// point, where the tangent is singular: the point is found between the two steps by Illinois' regula falsi on the
// eigenvalue of the tangent nearest zero (by inverse iteration, its sign given by the count of pivots), each trial
// brought to equilibrium on the hyperplane through it normal to the step (Riks), the load factor an unknown. It is a
// limit point where the load has a maximum or a minimum there (the structure snaps or, in load control, cannot go on),
// a bifurcation where the load goes on growing and the shape φ of the null eigenvector is orthogonal to the loads
// (φ·q = 0): another path of equilibrium crosses this one, as a perfect column's buckled one crosses its straight one.
// With analysis.branch "secondary" the arc length leaves the path at the first bifurcation along φ (Riks; Wagner and
// Wriggers, 1988), the predictor φ at the same load, and follows the other path.

// CriticalPoint is a point of the path where the tangent stiffness is singular.
type CriticalPoint struct {
	Load     float64              `json:"load"`
	Value    float64              `json:"value"`    // the displacement of the path
	Kind     string               `json:"kind"`     // limit or bifurcation
	Unstable int                  `json:"unstable"` // the unstable directions past it
	Shape    map[string][]float64 `json:"shape"`    // the null eigenvector, its largest translation 1
}

type stability struct {
	ctx      context.Context
	ns       *nlSolver
	p        *geoProblem
	branch   bool // leave the path at the first bifurcation
	switched bool
	skip     bool // the first step on a new branch: nothing to compare with
	// the last step
	prev    any
	prevLam float64
	prevNeg int
	prevMu  float64
	vec     []float64 // the last eigenvector, to begin the next iteration
	rnd     *rand.Rand
	last    int // the unstable directions of the last step measured, for the path
	points  []CriticalPoint
	err     error
}

func newStability(ctx context.Context, ns *nlSolver, p *geoProblem, branch bool) *stability {
	w := &stability{ctx: ctx, ns: ns, p: p, branch: branch, rnd: rand.New(rand.NewSource(1))}
	p.evaluate(0)
	neg, mu, _, ok := w.measure()
	if ok {
		w.prev, w.prevNeg, w.prevMu = p.save(), neg, mu
	}
	return w
}

// measure factorises the tangent of the state evaluated: its negative pivots, its eigenvalue nearest zero and that
// eigenvector (normalised). ok is false if it could not be factorised (singular: mu 0).
func (w *stability) measure() (neg int, mu float64, phi []float64, ok bool) {
	ns := w.ns
	clear(ns.k.v)
	w.p.tangent(ns.k)
	fact, neg, err := ns.factorise(w.ctx, w.p)
	if err != nil {
		if _, singular := errors.AsType[*pivotError](err); !singular && w.err == nil {
			w.err = err
		}
		return 0, 0, w.vec, false
	}
	x := make([]float64, ns.n)
	if w.vec != nil {
		copy(x, w.vec)
	} else {
		for i := range x {
			x[i] = w.rnd.NormFloat64()
		}
	}
	normalise(x)
	old := math.Inf(1)
	for range 40 {
		y := append([]float64(nil), x...)
		fact.solve(y)
		s := dotf(x, y)
		if s == 0 || math.IsNaN(s) {
			break
		}
		mu = 1 / s
		x = y
		normalise(x)
		if math.Abs(mu-old) <= 1e-10*math.Abs(mu) {
			break
		}
		old = mu
	}
	w.vec = x
	return neg, mu, x, true
}

func normalise(x []float64) {
	if n := math.Sqrt(dotf(x, x)); n > 0 {
		for i := range x {
			x[i] /= n
		}
	}
}

// after is the solver's hook: the problem is in equilibrium at lam.
func (w *stability) after(lam float64) *branchStart {
	if w.err != nil || w.ctx.Err() != nil {
		return nil
	}
	neg, mu, phi, ok := w.measure()
	if !ok {
		neg, mu = w.prevNeg, 0
	}
	w.last = neg
	if neg != w.prevNeg && w.prev != nil && !w.skip {
		now := w.p.save()
		cp, state, dir := w.locate(lam, neg, mu, phi)
		w.points = append(w.points, cp)
		if w.branch && !w.switched && cp.Kind == "bifurcation" && state != nil {
			w.switched, w.skip, w.last = true, true, w.prevNeg
			return &branchStart{state: state, lam: cp.Load, dir: dir}
		}
		w.p.restore(now)
		w.p.evaluate(lam)
	}
	w.skip = false
	w.prev, w.prevLam, w.prevNeg, w.prevMu = w.p.save(), lam, neg, mu
	return nil
}

// locate finds the critical point between the last step and the state now (at lam, with neg negative pivots and mu
// the eigenvalue nearest zero): its point, the state there (nil if it could not be brought to equilibrium) and φ.
func (w *stability) locate(lam float64, neg int, mu float64, phi []float64) (CriticalPoint, any, []float64) {
	p, ns := w.p, w.ns
	a, b := w.prev, p.save()
	dq := make([]float64, ns.n)
	p.increment(a, dq)
	lamA, lamB := w.prevLam, lam
	// g > 0 on the side of the last step, < 0 on this one
	lo, hi := 0.0, 1.0
	glo, ghi := math.Abs(w.prevMu), -math.Abs(mu)
	if glo == 0 && ghi == 0 {
		glo = 1
	}
	best := struct {
		state any
		lam   float64
		g     float64
		phi   []float64
		t     float64
	}{b, lamB, math.Abs(mu), append([]float64(nil), phi...), 1}
	side := 0
	for range 30 {
		if w.ctx.Err() != nil {
			break
		}
		t := lo + (hi-lo)*glo/(glo-ghi)
		if span := hi - lo; !(t > lo+1e-3*span && t < hi-1e-3*span) {
			t = (lo + hi) / 2
		}
		lt, ok := w.equilibriumAt(a, dq, lamA, lamB, t)
		if !ok {
			break
		}
		n, m, v, fine := w.measure()
		if !fine {
			best.state, best.lam, best.g, best.phi, best.t = p.save(), lt, 0, append([]float64(nil), w.vec...), t
			break
		}
		g := math.Abs(m)
		if n != w.prevNeg {
			g = -g
		}
		if math.Abs(g) <= best.g || best.state == nil {
			best.state, best.lam, best.g, best.phi, best.t = p.save(), lt, math.Abs(g), append([]float64(nil), v...), t
		}
		if g > 0 {
			lo, glo = t, g
			if side == 1 {
				ghi /= 2 // Illinois: the end that stays has its value halved
			}
			side = 1
		} else {
			hi, ghi = t, g
			if side == -1 {
				glo /= 2
			}
			side = -1
		}
		if hi-lo < 1e-6 {
			break
		}
	}
	p.restore(best.state)
	p.evaluate(best.lam)
	q := make([]float64, ns.n)
	ns.load(p, best.lam, q)
	along := math.Abs(dotf(best.phi, q)) / math.Sqrt(dotf(q, q)+1e-300)
	kind := "bifurcation"
	if (best.lam-lamA)*(best.lam-lamB) > 0 && along > 1e-3 {
		kind = "limit"
	}
	dir := w.p.s.unitShapeVector(best.phi)
	cp := CriticalPoint{Load: best.lam, Value: p.monitored(), Kind: kind, Unstable: neg, Shape: p.s.shape(dir)}
	w.vec = append([]float64(nil), best.phi...)
	return cp, best.state, dir
}

// equilibriumAt brings the problem to equilibrium near the point t of the step dq from the state a (at lamA, the end
// at lamB), on the hyperplane through it normal to the step: dq·δu = 0, the load factor an unknown.
func (w *stability) equilibriumAt(a any, dq []float64, lamA, lamB, t float64) (float64, bool) {
	p, ns := w.p, w.ns
	p.advance(a, dq, t)
	lam := lamA + t*(lamB-lamA)
	p.evaluate(lam)
	r, q := make([]float64, ns.n), make([]float64, ns.n)
	for range ns.maxIter {
		if res := p.residual(); res <= ns.tol {
			return lam, true
		} else if math.IsNaN(res) {
			return lam, false
		}
		p.outOfBalanceOn(r)
		ns.load(p, lam, q)
		clear(ns.k.v)
		p.tangent(ns.k)
		fact, _, err := ns.factorise(w.ctx, p)
		if err != nil {
			return lam, false
		}
		fact.solve(r)
		p.correct(fact, r)
		fact.solve(q)
		p.correct(fact, q)
		dl := 0.0
		if den := dotf(dq, q); math.Abs(den) > 1e-12*math.Sqrt(dotf(dq, dq)*dotf(q, q)) {
			dl = -dotf(dq, r) / den
		}
		for i := range r {
			r[i] += dl * q[i]
		}
		p.advance(p.save(), r, 1)
		lam += dl
		p.evaluate(lam)
	}
	return lam, p.residual() <= ns.tol
}

// unitShapeVector scales a vector on the equations so that its largest translation is 1 (its largest value, if it
// has no translation), and positive.
func (s *system) unitShapeVector(x []float64) []float64 {
	big := 0.0
	g := globalCopy(s.skew, x) // measured in the global axes
	for e, d := range s.dofOf {
		if d%6 < 3 && math.Abs(g[e]) > math.Abs(big)*(1+1e-9) {
			big = g[e]
		}
	}
	if big == 0 {
		for _, v := range x {
			if math.Abs(v) > math.Abs(big)*(1+1e-9) {
				big = v
			}
		}
	}
	out := append([]float64(nil), x...)
	if big != 0 {
		for i := range out {
			out[i] /= big
		}
	}
	return out
}
