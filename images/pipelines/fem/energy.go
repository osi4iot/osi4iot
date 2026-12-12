package fem

import (
	"context"
	"errors"
	"math"
	"slices"
)

// The energy-conserving time integration of the nonlinear dynamics (M. A. Crisfield and J. Shi, "A co-rotational
// element/time-integration strategy for non-linear dynamics", IJNME 37 (1994); Crisfield, vol. 2 §24; J. C. Simo and
// N. Tarnow, ZAMP 43 (1992); O. Gonzalez, CMAME 190 (2000)). Each step from t₀ to t₁ = t₀ + Δt is the mid-point rule
//
//	M·(v₁ − v₀)/Δt = F̄ − f̃ − C·v̄,   Δq/Δt = v̄ = (v₀ + v₁)/2,
//
// with F̄ the mean of the loads at t₀ and t₁ and f̃ the algorithmic internal forces: each part of the structure (an
// element, a spring, a chamber of air) has a strain energy W(d) of some measures of its deformation d (the Green
// strain of a truss, of the points of a solid or of a membrane; the local deformations of a co-rotational element;
// the volume of a chamber), and
//
//	f̃ = Bₘᵀ·S̃ + w·((Δd − Bₘ·Δq)·S̃)/(w·Δq),
//
// Bₘ the variation of d in the configuration at mid-step, w a direction of the part (direction: its step less the mean
// translation of its nodes, its spins weighed by its size²), S̃ = S(d̄) at the mean of the measures (with a material
// whose W is not quadratic, Gonzalez's discrete derivative S(d̄) + (ΔW − S(d̄)·Δd)/|Δd|²·Δd). Then f̃·Δq = S̃·Δd = ΔW
// exactly, and the kinetic energy changes by the work of the loads less the strain energy, whatever Δt: the total
// energy is conserved without damping (to the tolerance of Newton's iterations), so the scheme is stable where the
// trapezoidal rule of Newmark blows up in nonlinear problems. Where the measures are quadratic in the displacements (a
// Green strain) Bₘ·Δq = Δd and the second term vanishes: with a linear material f̃ = Bₘᵀ·(S₀ + S₁)/2, Crisfield's form.
// In the co-rotational elements and the chambers it corrects f̃ along w, which has no resultant, so the linear momentum
// is kept too; w does not vanish on a rigid rotation of the part, where Bₘ·Δq does.
// In 3D Δq of a node's rotation is its spin, R₁ = exp(Δθ)·R₀, and v its angular velocity; the rotary inertia is that
// of the mass matrix in the geometry given.
//
// Each step is solved by Newton with the exact Jacobian of f̃: ½·(Bₘᵀ·D·B₁ + G(S̃)) (G = Σ S̃ᵢ·∂²dᵢ at mid-step, D =
// 2·∂S̃/∂d₁, with the variation of Gonzalez's correction) and the variation of the correction along w. It is not
// symmetric: Bₘ against B₁ is the stiffness of a member turned by half the rotation of the step, most of the Jacobian
// across a stiff member with a light mass. It is factorised as L·U in the profile of the structure; the material part
// of a chamber of air, whose volume couples all its walls, enters by Woodbury's formula (and the variation of its
// correction, small, is left out).

// ecItem is a part of the structure with a strain energy.
type ecItem interface {
	dofs() []int                              // in the degrees of freedom of the problem
	strain() (d, b []float64)                 // the measures now, and their variation (len(d) × len(dofs), by rows)
	law(d []float64) (s []float64, w float64) // ∂W/∂d and W
	stiffness(d []float64) []float64          // ∂S/∂d, len(d) × len(d)
	// geometric adds Σ sᵢ·∂²dᵢ/∂q∂q in the state now, on the positions of dofs (symmetric)
	geometric(s []float64, add func(i, j int, v float64))
	linear() bool  // S is linear in d (W quadratic): S(d̄) is exact
	size() float64 // a length of the part, that weighs its rotations against its translations
}

// ecWide is an ecItem whose degrees of freedom are not all coupled in the profile of the structure (the walls of a
// chamber, joined by its volume): the part of the Jacobian of its material enters by Woodbury's formula, and its
// geometric part must couple only what the profile does.
type ecWide interface{ wide() bool }

func isWide(it ecItem) bool {
	w, ok := it.(ecWide)
	return ok && w.wide()
}

// ecBody is the state of a structure whose internal forces come from ecItems.
type ecBody interface {
	items() []ecItem
	equation(dof int) int             // the equation of a degree of freedom, or −1
	component(dof int) int            // 0, 1, 2 the translations, 3, 4, 5 the rotations
	increment(from any, dq []float64) // the state now less from, on the equations (spins for the rotations in 3D)
	save() any
	restore(state any)
	advance(from any, du []float64, alpha float64)
	stepLength(du []float64) float64
	roundingFloor() float64 // the rounding of the internal forces, over the tolerance (a floor of the scale)
}

// ecFollower is a body with follower loads: addFollowers adds to f (on the equations, if not nil) what they add in the state
// now to the dead loads, the loads of each case times scale(case), and with add their derivative ∂f/∂u.
type ecFollower interface {
	following() bool
	addFollowers(scale func(cas int) float64, f []float64, add func(i, j int, x float64))
}

// ecContact is a body with contact (contact_nl.go): addContact adds to f (on the equations, if not nil) the forces of
// the contact on the structure in the state now, and with add their derivative ∂f/∂q; commitContact keeps the state
// now as the one reached (its friction). In a step the contact acts in the shape at mid-step, as the followers; its
// work goes with the damping's (lost): the energy its penalty keeps for a while, and what its friction takes.
type ecContact interface {
	contacting() bool
	addContact(f []float64, add func(i, j int, x float64))
	commitContact()
}

type ecPart struct {
	item   ecItem
	eqs    []int
	d0, d1 []float64
	w0, w1 float64
	b1, bm []float64 // the variations at the end and at mid-step, of the last evaluation
	s      []float64 // S̃
	dbar   []float64
	s1     []float64 // S at the end
	// Gonzalez's correction, S̃ = S(d̄) + gc·Δd (gonz: applied)
	gonz bool
	gc   float64
	dd   []float64
	// the correction of f̃ along w (the step of the part less its mean translation, its spins times size²): miss =
	// Δd − Bₘ·Δq, corr = miss·S̃/(w·Δq) (wd = w·Δq; 0: none)
	miss, w  []float64
	wd, corr float64
	comps    []int
}

// ecDynamics is the step of the energy-conserving integration.
type ecDynamics struct {
	body        ecBody
	n           int
	first       []int             // the profile of the equations
	m           *skyline[float64] // the mass on the equations, or
	lumped      []float64         // its diagonal
	dt          float64
	alpha, beta float64 // Rayleigh's damping, C = α·M + β·K (β by the change of the internal forces)
	parts       []*ecPart
	// the step
	start     any
	v0, fbar  []float64
	fint0     []float64
	dq, r     []float64
	fint1     []float64
	scale     float64
	strainNow float64 // the strain energy of the last evaluation
	// the follower loads: factor is the factor of the loads of a case at an instant (nil: 1); in a step they act with
	// the mean of their factors at its ends, in the shape at mid-step (fol, of the last evaluation), so their work
	// in it is fol·Δq
	factor   func(t float64, cas int) float64
	follower ecFollower
	fscale   func(cas int) float64
	fol      []float64
	contact  ecContact
	con      []float64 // the forces of the contact, of the last evaluation
	// the contact by dual multipliers (contact_dual_dyn.go; nil: none), in the shape at the end of the step: r has its
	// equations after those of the displacements
	dual      ecMultipliers
	dualFirst []int
	// the supports in local axes: the step is in the global axes, its equations (the residual, the Jacobian and
	// what solves them) in the local ones, without the components held; the body's increment and advance in the local ones
	axes skewSet
}

func newECDynamics(body ecBody, n int, first []int, m *skyline[float64], lumped []float64, alpha, beta float64) *ecDynamics {
	ec := &ecDynamics{body: body, n: n, first: first, m: m, lumped: lumped, alpha: alpha, beta: beta,
		v0: make([]float64, n), fbar: make([]float64, n), fint0: make([]float64, n), dq: make([]float64, n),
		r: make([]float64, n), fint1: make([]float64, n)}
	for _, it := range body.items() {
		pt := &ecPart{item: it}
		for _, d := range it.dofs() {
			pt.eqs = append(pt.eqs, body.equation(d))
			pt.comps = append(pt.comps, body.component(d))
		}
		ec.parts = append(ec.parts, pt)
	}
	if f, ok := body.(ecFollower); ok && f.following() {
		ec.follower, ec.fol = f, make([]float64, n)
	}
	if c, ok := body.(ecContact); ok && c.contacting() {
		ec.contact, ec.con = c, make([]float64, n)
	}
	if d, ok := body.(ecMultipliers); ok && d.dual() != nil {
		dc := d.dual()
		ec.dual, ec.r = d, make([]float64, n+dc.dim*len(dc.nodes))
		ec.dualFirst = append([]int(nil), first...)
		for e := n; e < len(ec.r); e++ {
			ec.dualFirst = append(ec.dualFirst, e)
		}
	}
	return ec
}

// factorAt is the factor of the loads of a case at t.
func (ec *ecDynamics) factorAt(t float64, cas int) float64 {
	if ec.factor == nil {
		return 1
	}
	return ec.factor(t, cas)
}

// mass is M·x.
func (ec *ecDynamics) mass(x []float64) []float64 {
	if ec.m != nil {
		return ec.m.mul(x)
	}
	y := make([]float64, len(x))
	for i, v := range x {
		y[i] = ec.lumped[i] * v
	}
	return y
}

// measure takes the measures and the energy of each part in the state now, and the internal forces (into f, if not
// nil). It returns the strain energy.
func (ec *ecDynamics) measure(f []float64, into func(p *ecPart, d, b, s []float64, w float64)) float64 {
	if f != nil {
		clear(f)
	}
	total := 0.0
	for _, pt := range ec.parts {
		d, b := pt.item.strain()
		s, w := pt.item.law(d)
		total += w
		into(pt, d, b, s, w)
		if f == nil {
			continue
		}
		nd := len(pt.eqs)
		for j, e := range pt.eqs {
			if e < 0 {
				continue
			}
			for i := range d {
				f[e] += b[i*nd+j] * s[i]
			}
		}
	}
	return total
}

// begin starts a step from the state now, with velocities v0 (on the equations).
func (ec *ecDynamics) begin(v0 []float64) {
	ec.start = ec.body.save()
	copy(ec.v0, v0)
	ec.strainNow = ec.measure(ec.fint0, func(p *ecPart, d, _, _ []float64, w float64) {
		p.d0, p.w0 = append(p.d0[:0], d...), w
	})
}

func (ec *ecDynamics) evaluate() {
	body := ec.body
	body.increment(ec.start, ec.dq)
	globalVector(ec.axes, ec.dq)
	ec.strainNow = ec.measure(ec.fint1, func(p *ecPart, d, b, s []float64, w float64) {
		p.d1, p.w1, p.b1, p.s1 = append(p.d1[:0], d...), w, b, s
	})
	// the variations of the measures in the configuration at mid-step
	now := body.save()
	body.advance(ec.start, ec.longer(localDispCopy(ec.axes, ec.dq)), 0.5)
	alg := make([]float64, ec.n)
	for _, pt := range ec.parts {
		_, b := pt.item.strain()
		pt.bm = b
		nd, nm := len(pt.eqs), len(pt.d0)
		dd := make([]float64, nm)
		pt.dbar = make([]float64, nm)
		for i := range nm {
			dd[i] = pt.d1[i] - pt.d0[i]
			pt.dbar[i] = (pt.d0[i] + pt.d1[i]) / 2
		}
		s, _ := pt.item.law(pt.dbar)
		pt.gonz, pt.dd = false, dd
		if !pt.item.linear() {
			// Gonzalez's discrete derivative: S·Δd = ΔW
			dd2, sd, big := 0.0, 0.0, 0.0
			for i := range nm {
				dd2 += dd[i] * dd[i]
				sd += s[i] * dd[i]
				big = math.Max(big, math.Abs(pt.dbar[i]))
			}
			if dd2 > 1e-24*math.Max(big*big, 1e-30) {
				c := (pt.w1 - pt.w0 - sd) / dd2
				for i := range nm {
					s[i] += c * dd[i]
				}
				pt.gonz, pt.gc = true, c
			}
		}
		pt.s = s
		// Bₘ·Δq, and what it misses of Δd: the correction along w
		dqe := make([]float64, nd)
		for j, e := range pt.eqs {
			if e >= 0 {
				dqe[j] = ec.dq[e]
			}
		}
		missS := 0.0
		pt.wd, pt.corr = 0, 0
		if pt.miss == nil {
			pt.miss = make([]float64, nm)
		}
		for i := range nm {
			g := 0.0
			for j := range nd {
				g += b[i*nd+j] * dqe[j]
			}
			pt.miss[i] = dd[i] - g
			missS += pt.miss[i] * s[i]
		}
		if missS != 0 {
			pt.w = ec.direction(pt, dqe)
			if wd := dotf(pt.w, dqe); wd > 0 {
				pt.wd, pt.corr = wd, missS/wd
			}
		}
		for j, e := range pt.eqs {
			if e < 0 {
				continue
			}
			v := 0.0
			for i := range nm {
				v += b[i*nd+j] * s[i]
			}
			if pt.wd > 0 {
				v += pt.corr * pt.w[j]
			}
			alg[e] += v
		}
	}
	if ec.follower != nil {
		clear(ec.fol)
		ec.follower.addFollowers(ec.fscale, ec.fol, nil)
	}
	if ec.contact != nil {
		clear(ec.con)
		ec.contact.addContact(ec.con, nil)
	}
	body.restore(now)
	if ec.dual != nil {
		ec.dual.dualEvaluate(false)
		ec.dual.dualForces(ec.con)
		copy(ec.r[ec.n:], ec.dual.dual().f)
	}
	// the residual: F̄ − f̃ − M·(v₁ − v₀)/Δt − C·v̄, v₁ = 2·Δq/Δt − v₀
	dt := ec.dt
	acc := make([]float64, ec.n)
	for i := range acc {
		acc[i] = (2*ec.dq[i]/dt-2*ec.v0[i])/dt + ec.alpha*ec.dq[i]/dt
	}
	ma := ec.mass(acc)
	ec.scale = 0
	for i := range ec.n {
		damp := ec.beta * (ec.fint1[i] - ec.fint0[i]) / dt
		f := ec.fbar[i]
		if ec.follower != nil {
			f += ec.fol[i]
		}
		if ec.contact != nil {
			f += ec.con[i]
		}
		ec.r[i] = f - alg[i] - ma[i] - damp
		ec.scale = math.Max(ec.scale, math.Max(math.Abs(f), math.Max(math.Abs(alg[i]), math.Abs(ma[i]))))
	}
	ec.scale = math.Max(ec.scale, body.roundingFloor())
	localVector(ec.axes, ec.r)
}

// direction is w for a part: its step less the mean translation of its nodes (so that the correction has no
// resultant), and its spins times size² (so that it does not vanish on a rigid rotation, where Bₘ·Δq does). w·Δq > 0
// unless the part only translates, and then Δd and Bₘ·Δq are both nothing.
func (ec *ecDynamics) direction(pt *ecPart, dq []float64) []float64 {
	var mean [3]float64
	var count [3]int
	for j, c := range pt.comps {
		if c < 3 {
			mean[c] += dq[j]
			count[c]++
		}
	}
	l2 := pt.item.size() * pt.item.size()
	w := make([]float64, len(dq))
	for j, c := range pt.comps {
		if c < 3 {
			w[j] = dq[j] - mean[c]/float64(count[c])
		} else {
			w[j] = l2 * dq[j]
		}
	}
	return w
}

func (ec *ecDynamics) residual() float64 {
	out := 0.0
	for _, v := range ec.r {
		out = math.Max(out, math.Abs(v))
	}
	if ec.scale == 0 {
		return out
	}
	return out / ec.scale
}

// lowRank is the part of the Jacobian u·vᵀ (n × r each, by columns) that enters by Woodbury's formula.
type lowRank struct{ u, v [][]float64 }

// jacobian assembles (½ + β/Δt)·(Bₘᵀ·D·B₁ + G) + (2/Δt² + α/Δt)·M after an evaluation.
func (ec *ecDynamics) jacobian(a *luSkyline) lowRank {
	body := ec.body
	c := 0.5 + ec.beta/ec.dt
	var low lowRank
	if ec.dual != nil {
		ec.addDualTangent(a)
	}
	now := body.save()
	body.advance(ec.start, ec.longer(localDispCopy(ec.axes, ec.dq)), 0.5)
	for _, pt := range ec.parts {
		nd, nm := len(pt.eqs), len(pt.d0)
		dmat := ec.stressDerivative(pt)
		// D·B₁
		db := make([]float64, nm*nd)
		for i := range nm {
			for l := range nm {
				if x := dmat[i*nm+l]; x != 0 {
					for j := range nd {
						db[i*nd+j] += x * pt.b1[l*nd+j]
					}
				}
			}
		}
		wide := isWide(pt.item)
		if wide { // u = c·Bₘᵀ (by measures), v = (D·B₁)ᵀ
			for i := range nm {
				if allZero(db[i*nd : (i+1)*nd]) {
					continue
				}
				u, v := make([]float64, ec.n), make([]float64, ec.n)
				for j, e := range pt.eqs {
					if e >= 0 {
						u[e], v[e] = c*pt.bm[i*nd+j], db[i*nd+j]
					}
				}
				low.u, low.v = append(low.u, u), append(low.v, v)
			}
		} else {
			for j, ej := range pt.eqs {
				if ej < 0 {
					continue
				}
				for l, el := range pt.eqs {
					if el < 0 {
						continue
					}
					x := 0.0
					for i := range nm {
						x += pt.bm[i*nd+j] * db[i*nd+l]
					}
					if x != 0 {
						a.add(ej, el, c*x)
					}
				}
			}
		}
		// the variation of the correction, corr·w: through S̃, (w/(w·Δq))⊗(missᵀ·D·B₁) (as large as the stiffness of a
		// member times its rotation in the step over its length), and through w
		if pt.wd > 0 && !wide {
			a2 := make([]float64, nd)
			for j := range nd {
				for i := range nm {
					a2[j] += pt.miss[i] * db[i*nd+j]
				}
			}
			var count [3]int
			for _, cc := range pt.comps {
				if cc < 3 {
					count[cc]++
				}
			}
			l2 := pt.item.size() * pt.item.size()
			for j, ej := range pt.eqs {
				if ej < 0 {
					continue
				}
				for l, el := range pt.eqs {
					if el < 0 {
						continue
					}
					x := c*pt.w[j]*a2[l]/pt.wd - 2*pt.corr*pt.w[j]*pt.w[l]/pt.wd
					switch cj := pt.comps[j]; {
					case cj < 3 && pt.comps[l] == cj:
						x -= pt.corr / float64(count[cj])
						if j == l {
							x += pt.corr
						}
					case cj >= 3 && j == l:
						x += pt.corr * l2
					}
					if x != 0 {
						a.add(ej, el, x)
					}
				}
			}
		}
		pt.item.geometric(pt.s, func(i, j int, x float64) {
			if ei, ej := pt.eqs[i], pt.eqs[j]; ei >= 0 && ej >= 0 && x != 0 {
				a.add(ei, ej, c*x)
			}
		})
	}
	if ec.follower != nil { // they act in the shape at mid-step: ∂/∂Δq is half their derivative
		ec.follower.addFollowers(ec.fscale, nil, func(i, j int, x float64) { a.add(i, j, -0.5*x) })
	}
	if ec.contact != nil {
		ec.contact.addContact(nil, func(i, j int, x float64) { a.add(i, j, -0.5*x) })
	}
	body.restore(now)
	k := 2/(ec.dt*ec.dt) + ec.alpha/ec.dt
	if len(ec.axes) > 0 {
		defer func() {
			localLU(ec.axes, a, true)
			for i := range low.u {
				localVector(ec.axes, low.u[i])
				localVector(ec.axes, low.v[i])
			}
		}()
	}
	ec.addMass(a, k)
	return low
}

// addMass adds k·M.
func (ec *ecDynamics) addMass(a *luSkyline, k float64) {
	if ec.m == nil {
		for j, v := range ec.lumped {
			a.add(j, j, k*v)
		}
		return
	}
	for j := 0; j < ec.n; j++ {
		col, f := ec.m.column(j), ec.m.first[j]
		for i, v := range col {
			if v != 0 {
				a.add(f+i, j, k*v)
				if f+i != j {
					a.add(j, f+i, k*v)
				}
			}
		}
	}
}

// stressDerivative is 2·∂S̃/∂d₁: D(d̄), and with Gonzalez's correction S̃ = S(d̄) + c·Δd, c = (ΔW − S(d̄)·Δd)/|Δd|²,
// also 2·(c·I + Δd ⊗ (S₁ − S(d̄) − ½·D·Δd − 2c·Δd)/|Δd|²): where a part changes its law in the step (a fabric that
// wrinkles, a cable that goes slack) it is most of the Jacobian, and without it Newton converges linearly.
func (ec *ecDynamics) stressDerivative(pt *ecPart) []float64 {
	nm := len(pt.d0)
	dmat := append([]float64(nil), pt.item.stiffness(pt.dbar)...)
	if !pt.gonz {
		return dmat
	}
	sm, _ := pt.item.law(pt.dbar)
	dd2 := dotf(pt.dd, pt.dd)
	g := make([]float64, nm)
	for i := range nm {
		x := pt.s1[i] - sm[i] - 2*pt.gc*pt.dd[i]
		for l := range nm {
			x -= dmat[i*nm+l] * pt.dd[l] / 2
		}
		g[i] = x / dd2
	}
	for i := range nm {
		dmat[i*nm+i] += 2 * pt.gc
		for l := range nm {
			dmat[i*nm+l] += 2 * pt.dd[i] * g[l]
		}
	}
	return dmat
}

// solveStep brings the step to equilibrium by Newton from the state now (the predictor).
func (ec *ecDynamics) solveStep(ctx context.Context, ns *nlSolver, conv *Convergence) error {
	start := ec.body.save()
	fail := func() error {
		ec.body.restore(start)
		return errNoConvergence
	}
	var a *luSkyline
	if ec.dual == nil {
		a = newLUSkyline(ec.first)
	}
	casesLeft := maxCases
	ec.evaluate()
	res := ec.residual()
	for it := 0; it < ns.maxIter; it++ {
		if err := ns.interrupted(ctx, conv); err != nil {
			if conv.TimedOut {
				return fail()
			}
			return err
		}
		conv.Residual = res
		if res <= ns.tol {
			return nil
		}
		conv.Iterations++
		var low lowRank
		var err error
		var cases []int8
		du := append([]float64(nil), ec.r...)
		if ec.dual != nil { // (its bodies have no part of low rank)
			cases = ec.dual.dual().states()
			a = ec.dualMatrix()
			ec.jacobian(a)
			err = ec.solveDual(ctx, a, du)
		} else {
			clear(a.u)
			clear(a.l)
			low = ec.jacobian(a)
			err = a.factorise(ctx)
		}
		if err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				return err
			}
			return fail()
		}
		if ec.dual == nil {
			a.solveLow(du, low)
		}
		alpha := 1.0
		if big := ec.body.stepLength(du); ns.maxStep > 0 && big > ns.maxStep {
			alpha = ns.maxStep / big
		}
		before := ec.body.save()
		norm0 := math.Sqrt(dotf(ec.r, ec.r))
		accepted := false
		for ls := 0; ls < 4 && !accepted; ls, alpha = ls+1, alpha/2 {
			ec.body.advance(before, du, alpha)
			ec.evaluate()
			n := math.Sqrt(dotf(ec.r, ec.r))
			// the Jacobian is nearly exact: the full step, unless it blows up (the out-of-balance forces of a stiff
			// member may grow on a step that is good, as its axial force jumps)
			accepted = !math.IsNaN(n) && (n < norm0 || ls == 0 && ec.residual() <= ns.tol)
			// semi-smooth: a whole step that opens or closes nodes, or makes them slip (nlCases)
			if !accepted && cases != nil && ls == 0 && casesLeft > 0 && !math.IsNaN(n) && !slices.Equal(cases, ec.dual.dual().states()) {
				accepted = true
				casesLeft--
			}
		}
		if !accepted {
			return fail()
		}
		res = ec.residual()
	}
	conv.Residual = res
	if res <= ns.tol {
		return nil
	}
	return fail()
}

// step integrates from t0 to t0 + dt, with the loads given by load, from the velocities v0; it splits the step in
// halves (to a 64th) where Newton does not converge. It returns the velocities and accelerations at its end, the work
// of the loads and that of the damping in it.
func (ec *ecDynamics) step(ctx context.Context, ns *nlSolver, conv *Convergence, t0, dt float64, v0 []float64,
	load func(t float64) []float64, depth int) (v, a []float64, work, lost float64, err error) {
	f0, f1 := load(t0), load(t0+dt)
	ec.dt = dt
	ec.fscale = func(cas int) float64 { return (ec.factorAt(t0, cas) + ec.factorAt(t0+dt, cas)) / 2 }
	ec.begin(v0)
	for i := range ec.fbar {
		ec.fbar[i] = (f0[i] + f1[i]) / 2
	}
	// the predictor: on with the velocities
	pred := make([]float64, ec.n)
	for i, x := range v0 {
		pred[i] = dt * x
	}
	ec.body.advance(ec.start, ec.longer(localDispCopy(ec.axes, pred)), 1)
	err = ec.solveStep(ctx, ns, conv)
	if err == errNoConvergence && depth < 6 && !conv.TimedOut {
		ec.body.restore(ec.start)
		v1, _, w1, l1, err := ec.step(ctx, ns, conv, t0, dt/2, v0, load, depth+1)
		if err != nil {
			return nil, nil, 0, 0, err
		}
		v2, a2, w2, l2, err := ec.step(ctx, ns, conv, t0+dt/2, dt/2, v1, load, depth+1)
		return v2, a2, w1 + w2, l1 + l2, err
	}
	if err != nil {
		ec.body.restore(ec.start)
		return nil, nil, 0, 0, err
	}
	v, a = make([]float64, ec.n), make([]float64, ec.n)
	cv := make([]float64, ec.n)
	for i := range v {
		v[i] = 2*ec.dq[i]/dt - v0[i]
		a[i] = (v[i] - v0[i]) / dt
		cv[i] = ec.dq[i] / dt
	}
	mv := ec.mass(cv)
	for i := range ec.dq {
		work += ec.fbar[i] * ec.dq[i]
		if ec.follower != nil {
			work += ec.fol[i] * ec.dq[i]
		}
		lost += ec.alpha*mv[i]*ec.dq[i] + ec.beta*(ec.fint1[i]-ec.fint0[i])/dt*ec.dq[i]
		if ec.contact != nil {
			lost -= ec.con[i] * ec.dq[i]
		}
	}
	if ec.dual != nil {
		out, err := ec.persist(ctx, v)
		if err != nil {
			return nil, nil, 0, 0, err
		}
		lost += out
	}
	if ec.contact != nil {
		ec.contact.commitContact()
	}
	return v, a, work, lost, nil
}

// initial gives the accelerations at the start, M·a₀ = F(0) − f(q₀) − C·v₀ (nothing where there is no mass), and
// keeps f(q₀) for the damping of the first step.
func (ec *ecDynamics) initial(ctx context.Context, f0, v []float64) []float64 {
	f := make([]float64, ec.n)
	ec.measure(f, func(*ecPart, []float64, []float64, []float64, float64) {})
	copy(ec.fint0, f)
	mv := ec.mass(v)
	acc := make([]float64, ec.n)
	for i := range acc {
		acc[i] = f0[i] - f[i] - ec.alpha*mv[i]
	}
	if ec.follower != nil {
		ff := make([]float64, ec.n)
		ec.follower.addFollowers(func(cas int) float64 { return ec.factorAt(0, cas) }, ff, nil)
		for i, x := range ff {
			acc[i] += x
		}
	}
	if ec.contact != nil {
		fc := make([]float64, ec.n)
		ec.contact.addContact(fc, nil)
		if ec.dual != nil {
			ec.dual.dualEvaluate(false)
			ec.dual.dualForces(fc)
		}
		for i, x := range fc {
			acc[i] += x
		}
	}
	if ec.m == nil {
		for i, m := range ec.lumped {
			if m > 0 {
				acc[i] /= m
			} else {
				acc[i] = 0
			}
		}
		if len(ec.axes) > 0 { // the lumped masses of a node are the same in its three translations: in any axes
			localVector(ec.axes, acc)
			globalVector(ec.axes, acc)
		}
		return acc
	}
	fact := ec.m.clone()
	localMatrix(ec.axes, fact, false)
	ec.axes.holdDiag(fact)
	if _, err := fact.factorise(ctx); err != nil {
		clear(acc)
		return acc
	}
	localVector(ec.axes, acc)
	fact.solve(acc)
	globalVector(ec.axes, acc)
	return acc
}

// kinetic is ½·vᵀ·M·v.
func (ec *ecDynamics) kinetic(v []float64) float64 { return dotf(v, ec.mass(v)) / 2 }

// strainEnergy is the strain energy of the state now.
func (ec *ecDynamics) strainEnergy() float64 {
	return ec.measure(nil, func(*ecPart, []float64, []float64, []float64, float64) {})
}

// luSkyline is a matrix that is not symmetric with a symmetric profile, factorised as L·U without pivoting: U by
// columns, L (unit diagonal) by rows, each from the first coupled equation.
type luSkyline struct {
	n     int
	first []int
	start []int
	u, l  []float64
}

func newLUSkyline(first []int) *luSkyline {
	a := &luSkyline{n: len(first), first: first, start: make([]int, len(first)+1)}
	for j, f := range first {
		a.start[j+1] = a.start[j] + j - f + 1
	}
	a.u, a.l = make([]float64, a.start[a.n]), make([]float64, a.start[a.n])
	return a
}

// add accumulates on (i, j), inside the profile.
func (a *luSkyline) add(i, j int, x float64) {
	if i <= j {
		a.u[a.start[j]+i-a.first[j]] += x
	} else {
		a.l[a.start[i]+j-a.first[i]] += x
	}
}

func (a *luSkyline) factorise(ctx context.Context) error {
	for j := 0; j < a.n; j++ {
		if j%64 == 0 && ctx.Err() != nil {
			return ctx.Err()
		}
		fj, sj := a.first[j], a.start[j]
		uj, lj := a.u[sj:a.start[j+1]], a.l[sj:a.start[j+1]]
		scale := math.Abs(uj[j-fj])
		// the column of U above the diagonal, then the row of L
		for i := fj; i < j; i++ {
			fi, si := a.first[i], a.start[i]
			if from := max(fi, fj); from < i {
				uj[i-fj] -= dot4(a.l[si+from-fi:si+i-fi], uj[from-fj:i-fj])
			}
		}
		for i := fj; i < j; i++ {
			fi, si := a.first[i], a.start[i]
			sum := 0.0
			if from := max(fi, fj); from < i {
				sum = dot4(lj[from-fj:i-fj], a.u[si+from-fi:si+i-fi])
			}
			lj[i-fj] = (lj[i-fj] - sum) / a.u[a.start[i+1]-1]
		}
		d := uj[j-fj] - dot4(lj[:j-fj], uj[:j-fj])
		uj[j-fj] = d
		if !(math.Abs(d) > pivotTol*scale) || math.IsInf(d, 0) {
			return &pivotError{j}
		}
	}
	return nil
}

// solve overwrites b with the solution.
func (a *luSkyline) solve(b []float64) {
	for i := 0; i < a.n; i++ {
		fi, si := a.first[i], a.start[i]
		sum := 0.0
		for k := fi; k < i; k++ {
			sum += a.l[si+k-fi] * b[k]
		}
		b[i] -= sum
	}
	for j := a.n - 1; j >= 0; j-- {
		fj, sj := a.first[j], a.start[j]
		b[j] /= a.u[a.start[j+1]-1]
		x := b[j]
		for i := fj; i < j; i++ {
			b[i] -= a.u[sj+i-fj] * x
		}
	}
}

// solveLow solves (A + U·Vᵀ)·x = b, A factorised (Woodbury): y = A⁻¹·b, Z = A⁻¹·U, x = y − Z·(I + Vᵀ·Z)⁻¹·Vᵀ·y.
func (a *luSkyline) solveLow(b []float64, low lowRank) {
	a.solve(b)
	q := len(low.u)
	if q == 0 {
		return
	}
	z := make([][]float64, q)
	for j := range q {
		z[j] = append([]float64(nil), low.u[j]...)
		a.solve(z[j])
	}
	m := make([][]float64, q)
	rhs := make([]float64, q)
	for i := range q {
		m[i] = make([]float64, q)
		m[i][i] = 1
		for j := range q {
			m[i][j] += dotf(low.v[i], z[j])
		}
		rhs[i] = dotf(low.v[i], b)
	}
	c := solveSmall(m, rhs)
	for j := range q {
		for i := range b {
			b[i] -= z[j][i] * c[j]
		}
	}
}

// EnergyHistory is the balance of energy of a nonlinear dynamic analysis at each instant kept: the kinetic and the
// strain energy, the work of the loads and that taken by the damping from the start. Without damping kinetic +
// strain − work stays as it began; balance is the largest change of kinetic + strain + dissipated − work, over the
// largest of those terms.
type EnergyHistory struct {
	Kinetic    []float64 `json:"kinetic"`
	Strain     []float64 `json:"strain"`
	Work       []float64 `json:"work"`
	Dissipated []float64 `json:"dissipated"`
	Balance    float64   `json:"balance"`
}

func (h *EnergyHistory) add(kinetic, strain, work, lost float64) {
	h.Kinetic = append(h.Kinetic, kinetic)
	h.Strain = append(h.Strain, strain)
	h.Work = append(h.Work, work)
	h.Dissipated = append(h.Dissipated, lost)
}

func (h *EnergyHistory) finish() {
	if len(h.Kinetic) == 0 {
		return
	}
	e0 := h.Kinetic[0] + h.Strain[0] + h.Dissipated[0] - h.Work[0]
	worst, big := 0.0, 0.0
	for i := range h.Kinetic {
		e := h.Kinetic[i] + h.Strain[i] + h.Dissipated[i] - h.Work[i]
		worst = math.Max(worst, math.Abs(e-e0))
		for _, x := range []float64{h.Kinetic[i], h.Strain[i], h.Work[i], h.Dissipated[i]} {
			big = math.Max(big, math.Abs(x))
		}
	}
	if big > 0 {
		h.Balance = worst / big
	}
}

func allZero(x []float64) bool {
	for _, v := range x {
		if v != 0 {
			return false
		}
	}
	return true
}

// dot4 is a·b, len(a) = len(b), in four sums.
func dot4(a, b []float64) float64 {
	b = b[:len(a)]
	var s0, s1, s2, s3 float64
	i := 0
	for ; i+4 <= len(a); i += 4 {
		s0 += a[i] * b[i]
		s1 += a[i+1] * b[i+1]
		s2 += a[i+2] * b[i+2]
		s3 += a[i+3] * b[i+3]
	}
	for ; i < len(a); i++ {
		s0 += a[i] * b[i]
	}
	return (s0 + s1) + (s2 + s3)
}
