package fem

import (
	"context"
	"math"
)

// arcLength follows the path of equilibrium of the problem by Crisfield's cylindrical arc-length method ("Non-linear
// Finite Element Analysis of Solids and Structures", vol. 1, §9.3; CMAME 1981): each step moves a length Δl in the
// space of the displacements, ‖Δu‖ = Δl, and the load factor λ is an unknown of it, so that the path goes on past a
// limit point (the load falls, as in a snap-through or after buckling) where load steps cannot. In each iteration
//
//	K·δuF = q (q = ∂r/∂λ, the loads, with the prescribed values and ΔT), K·δur = r,
//	δu = δur + δλ·δuF,  ‖Δu + δu‖² = Δl²,
//
// a quadratic in δλ whose root is the one that keeps the step nearest the direction it had (without roots, the δλ that
// comes nearest: a correction along a soft mode, a mechanism forming, much longer than the step). The predictor goes on in
// the direction of the last step (its product with δuF). The first step is a fraction first of the loads; Δl grows
// where the steps converge in few iterations, up to four times that of the first (the path is drawn with them), and is
// halved where they do not (or the quadratic has no root again and again). It stops where λ reaches 1, brought there by Newton at
// constant load, or after maxSteps steps. onStep, if not nil, is told of each step reached.
func (ns *nlSolver) arcLength(ctx context.Context, p nlProblem, conv *Convergence, maxSteps int, first float64,
	onStep func(lambda float64)) (peak float64, err error) {
	conv.Stages++
	n := ns.n
	if ns.k == nil {
		ns.k = newSkyline[float64](ns.first)
	}
	lam := 0.0
	p.evaluate(lam)
	// factorise the tangent of the current state; q and δuF with it
	r, q := make([]float64, n), make([]float64, n)
	uF := make([]float64, n)
	var fact linSolver
	prepare := func(lambda float64) bool {
		ns.assemble(p)
		var err error
		if fact, _, err = ns.factorise(ctx, p); err != nil {
			return false
		}
		ns.load(p, lambda, q)
		copy(uF, q)
		fact.solve(uF)
		p.correct(fact, uF)
		return true
	}
	var dl, dlMin, dlMax float64
	var last []float64   // the last step, for the direction of the next
	var branch []float64 // the direction of the first step on a new branch
	var pred []float64   // δuF at the start of the step, where the state kept there would give another (flows)
	const wanted = 5     // iterations a step should take
	for step := 0; step < maxSteps; step++ {
		if err := ns.interrupted(ctx, conv); err != nil {
			conv.Load = lam
			if conv.TimedOut {
				return peak, errNoConvergence
			}
			return peak, err
		}
		start := p.save()
		// the first step on a new branch starts at the bifurcation, where the tangent may be singular: its predictor
		// goes along the branch and does not need it, and the corrector factorises the tangent away from there
		if pred != nil { // of the plastic flow that goes on
			copy(uF, pred)
		} else if !prepare(lam) && branch == nil {
			conv.Load = lam
			return peak, errNoConvergence
		}
		if dl == 0 { // the first step: a fraction of the loads, as a load step would be
			dl = first * math.Sqrt(dotf(uF, uF))
			dlMin, dlMax = dl*1e-4, dl*4
			if ns.past {
				dlMax = dl * 16 // past the loads, as far as it goes
			}
			if dl == 0 {
				conv.Load = lam
				return peak, errNoConvergence
			}
		}
		dlam := dl / math.Sqrt(dotf(uF, uF))
		if last != nil && dotf(last, uF) < 0 {
			dlam = -dlam
		}
		total := make([]float64, n)
		for i := range total {
			total[i] = dlam * uF[i]
		}
		if branch != nil { // along the branch, at the same load
			f := dl / math.Sqrt(dotf(branch, branch))
			for i := range total {
				total[i] = f * branch[i]
			}
			dlam = 0
		}
		p.advance(start, total, 1)
		now := lam + dlam
		p.evaluate(now)
		ok, its, noRoot := false, 0, 0
		for ; its < ns.maxIter; its++ {
			conv.Residual = p.residual()
			if conv.Residual <= ns.tol {
				ok = true
				break
			}
			if math.IsNaN(conv.Residual) || !prepare(now) {
				break
			}
			conv.Iterations++
			p.outOfBalanceOn(r)
			fact.solve(r)
			p.correct(fact, r)
			// ‖total + r + δλ·uF‖² = Δl²
			var a, b, c, d float64
			for i := range n {
				x := total[i] + r[i]
				a += uF[i] * uF[i]
				b += 2 * x * uF[i]
				c += x * x
			}
			c -= dl * dl
			// without a root (the correction much longer than the step, along a soft mode: a mechanism that forms)
			// the δλ that comes nearest to the sphere, at most three times in a step
			roots := [2]float64{-b / (2 * a), -b / (2 * a)}
			if d = b*b - 4*a*c; d >= 0 {
				roots = [2]float64{(-b + math.Sqrt(d)) / (2 * a), (-b - math.Sqrt(d)) / (2 * a)}
			} else if noRoot++; noRoot > 3 {
				break
			}
			// the root whose step goes on most in the direction of the step so far
			best, along := 0.0, math.Inf(-1)
			for _, x := range roots {
				s := 0.0
				for i := range n {
					s += total[i] * (total[i] + r[i] + x*uF[i])
				}
				if s > along {
					best, along = x, s
				}
			}
			for i := range n {
				r[i] += best * uF[i]
				total[i] += r[i]
			}
			p.advance(p.save(), r, 1)
			now += best
			p.evaluate(now)
		}
		if !ok {
			p.restore(start)
			p.evaluate(lam)
			if dl /= 2; dl < dlMin {
				conv.Load = lam
				return peak, errNoConvergence
			}
			step--
			continue
		}
		before := lam
		lam, last, branch = now, total, nil
		if pred = nil; ns.flows && prepare(now) {
			pred = append([]float64(nil), uF...)
		}
		// switch goes on along another path from a bifurcation (branch secondary)
		switchTo := func(sw *branchStart) {
			p.restore(sw.state)
			lam, last, branch, pred = sw.lam, nil, sw.dir, nil
			p.evaluate(lam)
			// the steps of the new path: a fortieth of a "large" step of the problem, whatever the old ones were
			// (along a stiff path, its axial shortening, they may be far smaller than a buckled shape needs)
			if big := p.stepLength(branch) / math.Sqrt(dotf(branch, branch)); big > 0 {
				dl = 0.025 / big
				dlMin, dlMax = math.Min(dlMin, dl*1e-4), math.Max(dlMax, 8*dl)
			}
			peak = math.Max(peak, lam)
			if onStep != nil {
				onStep(lam)
			}
		}
		crossing := before < 1 && lam >= 1 && !ns.past // told of after it is brought back to the loads
		if ns.after != nil && !crossing {
			if sw := ns.after(lam); sw != nil {
				switchTo(sw)
				continue
			}
		}
		peak = math.Max(peak, lam)
		if before < 1 && lam >= 1 && !ns.past {
			// past all the loads: bring it back to them at constant load
			if err := ns.newton(ctx, p, 1, conv); err == nil {
				conv.Load = 1
				if ns.after != nil {
					// a bifurcation in the step that went past the loads (branch secondary): the path goes on from
					// it along the other one, below the loads, until it reaches them again
					if sw := ns.after(1); sw != nil {
						switchTo(sw)
						continue
					}
				}
				if onStep != nil {
					onStep(1)
				}
				return math.Max(peak, 1), nil
			} else if err != errNoConvergence {
				return peak, err
			}
			p.restore(start)
			p.evaluate(before)
			lam = before
			if dl /= 2; dl < dlMin {
				conv.Load = lam
				return peak, errNoConvergence
			}
			continue
		}
		if onStep != nil {
			onStep(lam)
		}
		if ns.stop != nil && ns.stop(lam) {
			conv.Load = lam
			return peak, nil
		}
		dl = math.Min(dlMax, dl*math.Min(2, math.Max(0.5, math.Sqrt(float64(wanted)/float64(max(its, 1))))))
	}
	conv.Load = lam
	return peak, errNoConvergence
}

// load is q = ∂r/∂λ in the state of the problem, by a forward difference: the loads, the forces of the prescribed
// values and those of the changes of temperature, which all grow with λ. It leaves the problem evaluated at lambda.
func (ns *nlSolver) load(p nlProblem, lambda float64, q []float64) {
	h := 1e-6 * math.Max(1, math.Abs(lambda))
	at := make([]float64, len(q))
	p.evaluate(lambda + h)
	p.outOfBalanceOn(q)
	p.evaluate(lambda) // forward: two evaluations (each one, with contact, its search), and the state left at lambda
	p.outOfBalanceOn(at)
	for i := range q {
		q[i] = (q[i] - at[i]) / h
	}
}
