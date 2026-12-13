package fem

import (
	"context"
	"errors"
	"math"
	"slices"
	"time"
)

// The equilibrium of a nonlinear analysis by Newton–Raphson on the tangent stiffness, shared by the analyses that
// have one (the membrane analysis first). The problem gives its out-of-balance forces in its current state and its
// tangent; the solver keeps:
//   - Levenberg–Marquardt: mu·I (relative to the largest diagonal) is added to the tangent; it grows while the steps
//     do not lower the out-of-balance forces and falls when they do, down to plain Newton near the equilibrium. It
//     gives a stiffness to what has none yet (a flat or slack fabric, an unstretched cable) without changing the
//     equilibrium found: mu enters the direction of the step only, never the forces.
//   - a cap on the step (no node moves more than maxStep in one) and a line search along it;
//   - a linear predictor of each load step, with prescribed displacements (predict);
//   - load steps: all the load at once, a quarter of the step where Newton does not converge, twice it after one
//     that does;
//   - a soft time limit, past which it stops and gives the last load it reached.
//
// The tangent is symmetric (it is factorised as a skyline LDLᵀ), or the problem gives its symmetric part (corotational
// elements away from the equilibrium). A problem with follower loads (nlSkewed) adds what is not symmetric of their
// stiffness, and the tangent is factorised as L·U in the same profile. A term of low rank that would fill the profile
// (the air of a closed chamber) is left out of the tangent and applied by the problem in correct, with the factors of
// the rest.

// nlProblem is a nonlinear problem the Newton solver brings to equilibrium. Its state (the coordinates, and the
// rotations of nodes that have them) changes only through restore and advance.
type nlProblem interface {
	// evaluate computes the out-of-balance forces (external − internal) in the current state, under the loads of
	// the stage times lambda.
	evaluate(lambda float64)
	// residual is the measure of convergence of the last evaluation, compared with the tolerance (the largest
	// out-of-balance force on a free degree of freedom over the largest load, say).
	residual() float64
	// outOfBalance is the norm of the out-of-balance forces of the last evaluation, which a step must lower.
	outOfBalance() float64
	// outOfBalanceOn writes the out-of-balance forces of the last evaluation on the equations.
	outOfBalanceOn(r []float64)
	// tangent assembles the tangent stiffness of the last evaluation into k, cleared.
	tangent(k *skyline[float64])
	// correct turns du = K⁻¹·r (k factorised) into the solution with the terms left out of k; most do nothing.
	correct(k linSolver, du []float64)
	// save gives a copy of the state, for restore and advance.
	save() any
	restore(state any)
	// advance sets the state to the saved one moved by alpha·du (du on the equations): added to the coordinates,
	// composed with the rotations.
	advance(from any, du []float64, alpha float64)
	// stepLength is the largest move of a node in du, compared with the solver's maxStep.
	stepLength(du []float64) float64
}

// nlSkewed is a problem whose tangent has a part that is not symmetric (the stiffness of follower loads): skewed tells
// whether it has one now, and skew adds it (on both sides of the diagonal) to the symmetric part tangent gave.
type nlSkewed interface {
	skewed() bool
	skew(add func(i, j int, x float64))
}

// nlDescent is a problem with an energy, whose corrected tangent (correct) must have no negative direction for a step
// to go down it: uphill gives how many it has, neg being those of the tangent factorised.
type nlDescent interface{ uphill(neg int) int }

// nlCases is a problem with cases (the nodes in contact, sticking or slipping) between which its equations are not
// smooth: a whole step of Newton that changes some of them is accepted though the out-of-balance forces grow (semi-smooth
// Newton, an active set), a few times in a solution. nil: it has none.
type nlCases interface{ states() []int8 }

// nlPossible is a problem whose equations have solutions that no structure can take (an element of the continuum turned
// inside out, through which a body passes): possible tells whether the state of the last evaluation is not one. Newton
// does not converge to them: the load step is cut.
type nlPossible interface{ possible() bool }

func possible(p nlProblem) bool {
	x, ok := p.(nlPossible)
	return !ok || x.possible()
}

// nlShared is a problem some of whose equations are conditions over areas (the contact by dual multipliers): share gives
// how large that of the equation j is against the largest, 1 for the others.
type nlShared interface{ share(j int) float64 }

// share weighs the least damping of an equation, a fraction of the largest stiffness: on the condition of a node with a
// tiny area (by the axis of a body of revolution) it would outweigh it, and Newton would creep.
func share(p nlProblem, j int) float64 {
	if x, ok := p.(nlShared); ok {
		return x.share(j)
	}
	return 1
}

// linSolver is a factorised matrix.
type linSolver interface{ solve(b []float64) }

// nlSolver holds the system of equations and the controls of the iterations.
type nlSolver struct {
	// flows: the material is plastic (j2.go): a state kept lies on its yield surface, where the tangent is the elastic one
	// though the flow goes on; the arc length predicts with the tangent from before keeping it
	flows   bool
	n       int   // equations
	first   []int // the profile: the first equation coupled with each one
	k       *skyline[float64]
	lu      *luSkyline // the tangent of a problem that is not symmetric
	tol     float64
	maxIter int     // per load step
	maxStep float64 // the largest move of a node in a step (0: no cap)
	maxLoad float64 // the largest load step, as a fraction of the loads (0: no cap)
	// scaled: mu times the diagonal of each equation (Marquardt) instead of times the largest one, for structures
	// whose degrees of freedom have stiffnesses far apart (the axial and the bending of a frame); those with none
	// still get mu times a millionth of the largest
	scaled bool
	// energy: the line search accepts a step that lowers the work of the out-of-balance forces along it, |du·r(α)| ≤
	// 0.8·du·r(0) (Crisfield, §9.5), instead of their norm: the norm of a slender frame jumps with its axial forces
	// on steps that are good
	energy bool
	// downhill: for an equilibrium far from the start (an envelope inflated to several times its size), which is a
	// minimum of the energy: with energy, a step cut by the cap that still goes downhill where it ends is accepted
	// and lets the next ones be longer (the cap doubles, up to 32 times maxStep), and one that does not go down the
	// energy (nlDescent) is never taken: mu grows until it does
	downhill bool
	// watchdog: a plain Newton step that the line search rejects gets a chance with a few more (watch)
	watchdog bool
	// predictor: each load step starts along the tangent of the last equilibrium (predict), for a problem with
	// prescribed values: without it they move alone, the rest of the structure left behind
	predictor bool
	onStep    func(lambda float64) // told of each load step reached (ramp)
	// after, if not nil, is told of each step reached, the problem in equilibrium at lambda, before onStep; it may
	// move the problem and give where the arc length goes on from (a branch), else it leaves it as it was
	after func(lambda float64) *branchStart
	// past: arc length goes on past all the loads (a pushover); stop, if not nil, ends it at a step reached
	past bool
	stop func(lambda float64) bool
	soft time.Time // when to stop and give the last load reached (zero: never)
	what string    // the name of the analysis, for its errors
}

// maxCases is how many steps that change the cases of the problem (nlCases) newton accepts without a lower residual.
const maxCases = 20

// maxSame is how many times in one Newton it goes so to the same cases.
const maxSame = 2

// maxWrong is how many iterations in a row with an element inside out newton goes on with, in a problem with cases.
const maxWrong = 1

var errNoConvergence = errors.New("no convergence")

// branchStart is where the arc length goes on from after a branch switch: a state in equilibrium at lam, and the
// direction of the first step (on the equations).
type branchStart struct {
	state any
	lam   float64
	dir   []float64
}

// numberDofs numbers the free degrees of freedom of the nodes in the order of Reverse Cuthill–McKee on adj (each
// node's neighbours), dofs a node, fixed telling the ones held; eq is −1 on those. first is the profile of the
// stiffness of elements on the nodes of each of cliques.
func numberDofs(adj [][]int, dofs int, fixed func(nd, d int) bool, cliques [][]int) (eq [][]int, n int, first []int) {
	eq = make([][]int, len(adj))
	for _, nd := range rcm(adj) {
		eq[nd] = make([]int, dofs)
		for d := range dofs {
			if fixed(nd, d) {
				eq[nd][d] = -1
			} else {
				eq[nd][d] = n
				n++
			}
		}
	}
	first = make([]int, n)
	for i := range first {
		first[i] = i
	}
	for _, nodes := range cliques {
		lo := math.MaxInt
		for _, nd := range nodes {
			for _, e := range eq[nd] {
				if e >= 0 && e < lo {
					lo = e
				}
			}
		}
		for _, nd := range nodes {
			for _, e := range eq[nd] {
				if e >= 0 && lo < first[e] {
					first[e] = lo
				}
			}
		}
	}
	return eq, n, first
}

// ramp applies the loads of the problem's stage, from none to all of them, in one step or in smaller ones where
// Newton does not converge. conv.Load is the fraction reached; errNoConvergence when it is not all of them.
func (ns *nlSolver) ramp(ctx context.Context, p nlProblem, conv *Convergence) error {
	conv.Stages++
	lambda, step := 0.0, 1.0
	if ns.maxLoad > 0 {
		step = math.Min(1, ns.maxLoad)
	}
	for lambda < 1 {
		try := math.Min(1, lambda+step)
		start := p.save()
		if ns.predictor {
			ns.predict(ctx, p, lambda, try, conv)
		}
		err := ns.newton(ctx, p, try, conv)
		if sp, ok := p.(nlSoftened); ok && err == errNoConvergence && !conv.TimedOut && sp.soften(softStages[0]) {
			err = ns.harden(ctx, p, sp, try, conv)
		}
		if err == nil {
			lambda = try
			if ns.after != nil {
				ns.after(lambda)
			}
			if ns.onStep != nil {
				ns.onStep(lambda)
			}
			if step *= 2; ns.maxLoad > 0 {
				step = math.Min(step, ns.maxLoad)
			}
			continue
		}
		if err != errNoConvergence {
			return err
		}
		if ns.predictor {
			p.restore(start) // the last equilibrium, not the prediction newton began from
		}
		if conv.TimedOut {
			conv.Load = lambda
			return errNoConvergence
		}
		if step /= 4; step < 1e-3 {
			conv.Load = lambda
			return errNoConvergence
		}
	}
	conv.Load = 1
	return nil
}

// nlSoftened is a problem with exact conditions (the contact by dual multipliers) that can be made softer: with soften(r)
// they give way by what r times a soft stiffness allows; 0: exact. It returns false when it has none.
type nlSoftened interface {
	soften(r float64) bool
	// contactStep is a step (as stepLength measures it) of the size of the elements in contact: a body held by few
	// nodes yet moves no more than that at a time, so that the ones next to them come into contact
	contactStep() float64
}

// softStages are the stiffnesses that harden goes through.
var softStages = []float64{1, 10}

// harden brings to equilibrium a load step where Newton did not converge with the exact conditions: many nodes that come
// into contact at once (a ball that flattens on a plane), from a state far from the solution. With soft conditions (a
// penalty) Newton converges from afar; then they are made stiffer, each solution the start of the next, until they are
// exact.
func (ns *nlSolver) harden(ctx context.Context, p nlProblem, sp nlSoftened, lambda float64, conv *Convergence) error {
	start, tol, maxStep := p.save(), ns.tol, ns.maxStep
	defer func() { ns.tol, ns.maxStep = tol, maxStep; sp.soften(0) }()
	ns.maxStep = sp.contactStep()
	for _, r := range softStages {
		sp.soften(r)
		ns.tol = math.Max(tol, 1e-2) // only a start for the next
		if err := ns.newton(ctx, p, lambda, conv); err != nil {
			p.restore(start)
			return err
		}
	}
	ns.tol, ns.maxStep = tol, maxStep
	sp.soften(0)
	err := ns.newton(ctx, p, lambda, conv)
	if err != nil {
		p.restore(start)
	}
	return err
}

// predict moves the problem, in equilibrium at lambda, to the first guess of its state at to: along the tangent of that
// equilibrium, Δu = Δλ·K⁻¹·∂r/∂λ. With loads alone it is what the first iteration of Newton does. With prescribed
// displacements it is not: they would jump by the whole increment while the nodes next to them stay where they were,
// and Newton would begin from a distorted mesh, with the contact open or far too deep, from which it needs more
// iterations and may reach another equilibrium. A tangent that cannot be factorised leaves the state as it was.
func (ns *nlSolver) predict(ctx context.Context, p nlProblem, lambda, to float64, conv *Convergence) {
	if ns.k == nil {
		ns.k = newSkyline[float64](ns.first)
	}
	du := make([]float64, ns.n)
	ns.load(p, lambda, du) // and the problem evaluated at lambda
	ns.assemble(p)
	maxd := 0.0
	for j := range ns.n {
		maxd = math.Max(maxd, math.Abs(ns.k.diag(j)))
	}
	for j := range ns.n { // as the first iteration of newton
		ns.k.add(j, j, 1e-9*math.Max(math.Abs(ns.k.diag(j)), 1e-6*maxd*share(p, j)))
	}
	fact, _, err := ns.factorise(ctx, p)
	if err != nil {
		return
	}
	conv.Iterations++
	fact.solve(du)
	p.correct(fact, du)
	alpha := to - lambda
	if big := alpha * p.stepLength(du); math.IsNaN(big) || math.IsInf(big, 0) {
		return
	} else if ns.maxStep > 0 && big > ns.maxStep {
		alpha *= ns.maxStep / big
	}
	p.advance(p.save(), du, alpha)
}

// contactProfiled is a problem whose tangent couples, through the contact, only the nodes that meet now: the profile
// of its tangent follows them (contactProfile gives the new one, nil when the current one is still right).
type contactProfiled interface{ contactProfile(current []int) []int }

// assemble assembles the tangent of the last evaluation into ns.k, its profile first fitted to the contact.
func (ns *nlSolver) assemble(p nlProblem) {
	if cp, ok := p.(contactProfiled); ok {
		if first := cp.contactProfile(ns.k.first); first != nil {
			ns.first, ns.k, ns.lu = first, newSkyline[float64](first), nil
		}
	}
	clear(ns.k.v)
	p.tangent(ns.k)
}

// widen widens the profile of the tangent assembled in ns.k to the contact of the last evaluation, keeping its values:
// the part that is not symmetric is added with it, and a line search between two tries may have moved it since.
func (ns *nlSolver) widen(p nlProblem) {
	cp, ok := p.(contactProfiled)
	if !ok {
		return
	}
	need := cp.contactProfile(ns.k.first)
	if need == nil {
		return
	}
	first, wider := make([]int, len(need)), false
	for j, f := range need {
		first[j] = min(f, ns.k.first[j])
		wider = wider || first[j] < ns.k.first[j]
	}
	if !wider {
		return
	}
	k := newSkyline[float64](first)
	for j := range first {
		old := ns.k.first[j]
		copy(k.v[k.start[j]+old-first[j]:k.start[j+1]], ns.k.v[ns.k.start[j]:ns.k.start[j+1]])
	}
	ns.first, ns.k, ns.lu = first, k, nil
}

// newton brings the problem to equilibrium under its loads times lambda. It returns errNoConvergence, leaving the
// state as it was, when it does not get there.
func (ns *nlSolver) newton(ctx context.Context, p nlProblem, lambda float64, conv *Convergence) error {
	start := p.save()
	fail := func() error {
		p.restore(start)
		p.evaluate(lambda)
		return errNoConvergence
	}
	if ns.k == nil {
		ns.k = newSkyline[float64](ns.first)
	}
	p.evaluate(lambda)
	res := p.residual()
	mu := 1e-9
	casesLeft := maxCases
	most := 14 // the tries of each iteration, with mu larger and larger; with harden to go to, few
	if c, ok := p.(nlCases); ok && c.states() != nil {
		most = 4
	}
	seen := map[string]int{} // the cases gone to
	wrong := 0               // the iterations since an element turned inside out, with cases
	reach := ns.maxStep      // the cap on the step, which grows while the steps go downhill (downhill)
	for it := 0; it < ns.maxIter; it++ {
		if err := ns.interrupted(ctx, conv); err != nil {
			if conv.TimedOut {
				return fail()
			}
			return err
		}
		conv.Residual = res
		if res <= ns.tol {
			if !possible(p) {
				return fail()
			}
			return nil
		}
		if c, ok := p.(nlCases); ok && c.states() != nil { // it seldom comes back from there: a smaller load step is cheaper
			if wrong++; possible(p) {
				wrong = 0
			} else if wrong > maxWrong {
				return fail()
			}
		}
		conv.Iterations++
		ns.assemble(p)
		maxd := 0.0
		for j := 0; j < ns.n; j++ {
			maxd = math.Max(maxd, math.Abs(ns.k.diag(j)))
		}
		k0 := ns.k.clone()
		r := make([]float64, ns.n)
		p.outOfBalanceOn(r)
		trial := make([]float64, ns.n)
		before := p.save()
		var cases []int8
		if c, ok := p.(nlCases); ok {
			cases = c.states()
		}
		norm0 := p.outOfBalance()
		accepted := false
		for tries := 0; tries < most && !accepted; tries++ {
			if tries > 0 {
				if !slices.Equal(ns.k.first, k0.first) { // the watchdog fitted the profile to another contact
					ns.first, ns.k, ns.lu = k0.first, newSkyline[float64](k0.first), nil
				}
				copy(ns.k.v, k0.v)
			}
			for j := 0; j < ns.n; j++ {
				if ns.scaled {
					ns.k.add(j, j, mu*math.Max(math.Abs(k0.diag(j)), 1e-6*maxd*share(p, j)))
				} else {
					ns.k.add(j, j, mu*maxd)
				}
			}
			fact, neg, err := ns.factorise(ctx, p)
			if err != nil {
				if err := ns.interrupted(ctx, conv); err != nil {
					if conv.TimedOut {
						return fail()
					}
					return err
				}
				mu *= 16
				continue
			}
			du := append([]float64{}, r...)
			fact.solve(du)
			p.correct(fact, du)
			if d, ok := p.(nlDescent); ok && ns.downhill && d.uphill(neg) > 0 {
				mu = math.Max(16*mu, 1e-7) // not a minimum of the energy that this step goes to
				continue
			}
			alpha := 1.0
			if big := p.stepLength(du); reach > 0 && big > reach {
				alpha = reach / big
			}
			// a line search along the step (an evaluation of the forces is much cheaper than a factorisation): the
			// step, half, a quarter; if none lowers the out-of-balance forces, a larger mu
			work0 := dotf(du, r)
			full := alpha
			for ls := 0; ls < 3 && !accepted; ls, alpha = ls+1, alpha/2 {
				p.advance(before, du, alpha)
				p.evaluate(lambda)
				n := p.outOfBalance()
				switch {
				case math.IsNaN(n):
				case ns.energy && work0 > 0:
					p.outOfBalanceOn(trial)
					work := dotf(du, trial)
					accepted = math.Abs(work) <= 0.8*work0
					// a step cut short by the cap that still goes downhill when it ends: the equilibrium is far, and
					// the work hardly changes along so short a step
					if !accepted && ns.downhill && full < 1 {
						accepted = work > 0 && work <= 1.2*work0
					}
				default:
					accepted = n < norm0
					// where no node changed of case the problem is a smooth one, whose out-of-balance forces may grow on
					// the way (a thin body that bends stretches first): the work of the step tells it better
					if !accepted && cases != nil && slices.Equal(cases, p.(nlCases).states()) {
						p.outOfBalanceOn(trial)
						accepted = math.Abs(dotf(du, trial)) <= 0.5*math.Abs(work0) && possible(p)
					}
				}
				if !accepted && cases != nil && ls == 0 && tries == 0 && casesLeft > 0 && !math.IsNaN(n) &&
					!slices.Equal(cases, p.(nlCases).states()) && possible(p) {
					// as often as it goes to new ones: one that comes back again and again goes round in circles
					now := p.(nlCases).states()
					key := make([]byte, len(now))
					for i, c := range now {
						key[i] = byte(c)
					}
					if seen[string(key)]++; seen[string(key)] <= maxSame {
						accepted = true
						casesLeft--
					}
				}
			}
			if !accepted && tries == 0 && ns.watchdog {
				accepted = ns.watch(ctx, p, lambda, before, du, full, norm0, conv)
			}
			if accepted {
				mu = math.Max(mu/4, 1e-12)
			} else {
				mu *= 16
			}
			if ns.downhill {
				if accepted && full < 1 && alpha >= full/2 { // (alpha was halved once after the try accepted)
					reach = math.Min(2*reach, 32*ns.maxStep)
				} else if !accepted {
					reach = math.Max(reach/2, ns.maxStep)
				}
			}
		}
		if !accepted {
			p.restore(before)
			return fail()
		}
		res = p.residual()
		if math.IsNaN(res) {
			return fail()
		}
	}
	conv.Residual = res
	if res <= ns.tol && possible(p) {
		return nil
	}
	return fail()
}

// nlOrdered is a problem (not symmetric) whose equations are factorised in another order: the place of each one (nil: as
// they are). The pivots that are negative are then not counted.
type nlOrdered interface{ order() []int }

// orderedSolver solves with the factors of the equations in another order.
type orderedSolver struct {
	lu    *luSkyline
	place []int
}

func (o *orderedSolver) solve(b []float64) {
	x := make([]float64, len(b))
	for i, p := range o.place {
		x[p] = b[i]
	}
	o.lu.solve(x)
	for i, p := range o.place {
		b[i] = x[p]
	}
}

// ordered is the matrix with its equations in other places, with the profile of what is not zero in it.
func (a *luSkyline) ordered(place []int) *luSkyline {
	first := make([]int, a.n)
	for i := range first {
		first[i] = i
	}
	each := func(do func(i, j int, u, l float64)) {
		for j, f := range a.first {
			for i := f; i <= j; i++ {
				if u, l := a.u[a.start[j]+i-f], a.l[a.start[j]+i-f]; u != 0 || l != 0 {
					do(i, j, u, l)
				}
			}
		}
	}
	each(func(i, j int, _, _ float64) {
		p, q := min(place[i], place[j]), max(place[i], place[j])
		first[q] = min(first[q], p)
	})
	out := newLUSkyline(first)
	each(func(i, j int, u, l float64) {
		out.add(place[i], place[j], u)
		if i != j {
			out.add(place[j], place[i], l)
		}
	})
	return out
}

// factorise factorises the tangent assembled in ns.k, with the part that is not symmetric of a problem that has one
// (then as L·U, in ns.lu). It gives the factors and the number of negative pivots.
func (ns *nlSolver) factorise(ctx context.Context, p nlProblem) (linSolver, int, error) {
	if sk, ok := p.(nlSkewed); ok && sk.skewed() {
		ns.widen(p)
		if ns.lu == nil {
			ns.lu = newLUSkyline(ns.k.first)
		}
		copy(ns.lu.u, ns.k.v) // the profiles are the same: (i, j) and (j, i) at the same place
		copy(ns.lu.l, ns.k.v)
		sk.skew(ns.lu.add)
		if o, ok := p.(nlOrdered); ok {
			if place := o.order(); place != nil {
				lu := ns.lu.ordered(place)
				if err := lu.factorise(ctx); err != nil {
					return nil, 0, err
				}
				return &orderedSolver{lu, place}, 0, nil
			}
		}
		if err := ns.lu.factorise(ctx); err != nil {
			return nil, 0, err
		}
		neg := 0
		for j := range ns.n {
			if ns.lu.u[ns.lu.start[j+1]-1] < 0 {
				neg++
			}
		}
		return ns.lu, neg, nil
	}
	neg, err := ns.k.factorise(ctx)
	if err != nil {
		return nil, 0, err
	}
	return ns.k, neg, nil
}

// watch is the watchdog of Chamberlain, Powell, Lemarechal and Pedersen (1982): a Newton step that the line search
// rejects is taken all the same, followed by up to six more without damping, if they bring the out-of-balance
// forces below where they began. A step that turns a stiff member stretches its chord (the predictor moves its end
// along the tangent of its arc), and its axial forces jump; the next step takes the stretch back, which a line search
// on a single step cannot see, and Levenberg–Marquardt would only shorten the steps.
func (ns *nlSolver) watch(ctx context.Context, p nlProblem, lambda float64, before any, du []float64, alpha, norm0 float64,
	conv *Convergence) bool {
	p.advance(before, du, alpha)
	p.evaluate(lambda)
	r := make([]float64, ns.n)
	for range 6 {
		if ctx.Err() != nil || (!ns.soft.IsZero() && time.Now().After(ns.soft)) {
			break
		}
		ns.assemble(p)
		fact, _, err := ns.factorise(ctx, p)
		if err != nil {
			break
		}
		p.outOfBalanceOn(r)
		fact.solve(r)
		p.correct(fact, r)
		a := 1.0
		if big := p.stepLength(r); ns.maxStep > 0 && big > ns.maxStep {
			a = ns.maxStep / big
		}
		conv.Iterations++
		p.advance(p.save(), r, a)
		p.evaluate(lambda)
		if p.outOfBalance() < norm0 {
			return true
		}
	}
	p.restore(before)
	p.evaluate(lambda)
	return false
}

// interrupted tells whether to stop: past the soft limit, or at the deadline of a call that has one (TimedOut: give
// the last load reached), or when the call is cancelled (an error).
func (ns *nlSolver) interrupted(ctx context.Context, conv *Convergence) error {
	err := ctx.Err()
	if !ns.soft.IsZero() && (err == context.DeadlineExceeded || err == nil && time.Now().After(ns.soft)) {
		conv.TimedOut = true
		return errNoConvergence
	}
	if err != nil {
		return &SolveError{"the " + ns.what + " analysis was stopped: it took too long (" + err.Error() + ")"}
	}
	return nil
}

func dotf(a, b []float64) float64 {
	s := 0.0
	for i := range a {
		s += a[i] * b[i]
	}
	return s
}

// solveSmall solves a small dense system by Gaussian elimination with partial pivoting.
func solveSmall(a [][]float64, b []float64) []float64 {
	n := len(b)
	for c := 0; c < n; c++ {
		p := c
		for r := c + 1; r < n; r++ {
			if math.Abs(a[r][c]) > math.Abs(a[p][c]) {
				p = r
			}
		}
		a[c], a[p] = a[p], a[c]
		b[c], b[p] = b[p], b[c]
		for r := c + 1; r < n; r++ {
			f := a[r][c] / a[c][c]
			for k := c; k < n; k++ {
				a[r][k] -= f * a[c][k]
			}
			b[r] -= f * b[c]
		}
	}
	x := make([]float64, n)
	for r := n - 1; r >= 0; r-- {
		s := b[r]
		for k := r + 1; k < n; k++ {
			s -= a[r][k] * x[k]
		}
		x[r] = s / a[r][r]
	}
	return x
}
