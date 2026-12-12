package fem

import (
	"context"
	"fmt"
	"math"
	"reflect"
	"strconv"
	"time"
)

// MembraneResults are the forces per unit width of the fabric (N/m), at the end of the analysis, one value per
// element (null for the cables): in the axes of the material (x the warp) and principal, with the state of each.
type MembraneResults struct {
	Nx    []*float64 `json:"Nx"`
	Ny    []*float64 `json:"Ny"`
	Nxy   []*float64 `json:"Nxy"`
	N1    []*float64 `json:"N1"`
	N2    []*float64 `json:"N2"`
	Angle []*float64 `json:"angle"` // of N1 from the warp, in degrees
	// 0 taut, 1 wrinkled (tension in one direction only, along N1), 2 slack
	State []*float64 `json:"state"`
	// the largest principal strain (Green–Lagrange)
	Strain []*float64 `json:"strain"`
	// with a rubber (neo-Hookean): the largest principal stretch, length now / length as cut
	Stretch []*float64 `json:"stretch,omitempty"`
}

// ChamberResult is the air of a chamber at the end, and when it was closed (or at the start, if it is not).
type ChamberResult struct {
	Name   string  `json:"name"`
	Closed bool    `json:"closed"`
	P      float64 `json:"p"`
	V      float64 `json:"V"`
	P0     float64 `json:"p0"`
	V0     float64 `json:"V0"`
	// with analysis.increments: the pressure and the volume along the inflation, from the fabric as cut
	Path *ChamberPath `json:"path,omitempty"`
}

// ChamberPath is the inflation of a chamber, step by step.
type ChamberPath struct {
	P []float64 `json:"p"`
	V []float64 `json:"V"`
}

// Convergence of the iterations of a nonlinear analysis.
type Convergence struct {
	Iterations int     `json:"iterations"` // of Newton–Raphson, all the stages
	Residual   float64 `json:"residual"`   // the largest out-of-balance force on a node / the largest load on one
	Converged  bool    `json:"converged"`
	Stages     int     `json:"stages"`
	// the fraction of the loads (after inflating the chambers) at equilibrium: 1 unless it did not converge
	Load float64 `json:"load"`
	// stopped by the time limit (85 % of the time of the call), not because it found no equilibrium
	TimedOut bool `json:"timedOut,omitempty"`
}

// memState is the shape of the structure during the iterations.
type memState struct {
	mm     *membraneModel
	x      []vec3
	f      []vec3 // the out-of-balance forces (external − internal)
	ext    []vec3
	p      []float64 // the pressure of each chamber now
	closed []bool
	pv     []float64 // (p + patm)·V of each closed chamber
	// the chambers inflated to a volume: their volume as cut, and the pressure of the last equilibrium. The volume is
	// imposed by a penalty around that pressure (holding), which is moved to the pressure found until the volume is the
	// one asked (an augmented Lagrangian: holdVolume). The pressure of a rubber balloon falls past a certain size: with
	// the volume it follows that too.
	vCut   []float64
	pHeld  []float64
	airNeg int          // negative directions of the correction for the air of the last step (woodbury)
	slope  []float64    // how fast that pressure falls with the volume
	hold   [][2]float64 // κ and the largest push of each (holding), once needed
	// per element, at the last evaluation
	// dead holds the nodal loads of the pressures of the loads on elements: on the shape the structure has when the
	// stage of the loads starts (inflated) and keeping their direction. Follower loads that are not uniform over a
	// closed surface have a tangent that is not symmetric; the deflections under them are small against the size
	// of a structure that carries them, so their change of direction is neglected.
	dead []vec3
	// pf is the pressure that follows each membrane now, of the loads that do (nil: none); it acts on the shape now
	// with the factor flam of the last forces (that of the loads; 0 while the chambers are inflated)
	pf   []float64
	flam float64
	// weightFirst: without chambers, the own weight is a stage of its own before the other loads, as the inflation
	// is with chambers: a fabric or a cable cut without tension is a mechanism, which only its tension holds; the
	// weight, on a shape near its own (a cable hung as it was cut), gives that tension, and a point load far from the
	// funicular shape, applied together with it, does not let Newton start
	weightFirst bool
	S           [][3]float64
	state       []int8
	e1          []float64
	th          []float64 // direction of the wrinkles of each membrane, where stress looks for them next (NaN: none yet)
	T           []float64
}

func solveMembrane(ctx context.Context, m *Model) (*Result, error) {
	if m.mem.dyn != nil {
		return solveMembraneDynamics(ctx, m)
	}
	begin := time.Now()
	mm := m.mem
	s, size := newMemState(m)
	sys, ns := s.numbering(m)
	ns.maxStep = size
	v0 := make([]float64, len(mm.chambers))
	for i := range mm.chambers {
		v0[i] = math.Abs(mm.volume(s.x, &mm.chambers[i]))
	}
	copy(s.vCut, v0)
	paths := make([]*ChamberPath, len(mm.chambers))
	track := func() {
		for i := range paths {
			if mm.increments > 0 {
				if paths[i] == nil {
					paths[i] = &ChamberPath{}
				}
				paths[i].P = append(paths[i].P, s.p[i])
				paths[i].V = append(paths[i].V, math.Abs(mm.volume(s.x, &mm.chambers[i])))
			}
		}
	}
	track()
	var frames []*Result // the states of the inflation, for the animation of the viewer
	conv := Convergence{}
	// the chambers are inflated first (with the own weight); then they keep their air, if closed, and the other
	// loads come
	// past soft (85 % of the time of the call) it stops and gives the last load it reached
	if dl, ok := ctx.Deadline(); ok {
		ns.soft = begin.Add(dl.Sub(begin) * 85 / 100)
	}
	inflated, inflation := true, 1.0
	s.weightFirst = len(mm.chambers) == 0 && mm.gravity != (vec3{})
	if len(mm.chambers) > 0 || s.weightFirst {
		err := error(nil)
		n := max(1, mm.increments)
		for i := 0; i < n && err == nil; {
			// to a volume: a fabric that is still slack crumples with a little air and may have no equilibrium Newton
			// finds, while with more air it is taut; so an increment that fails is passed over for the next ones
			// (and, if a crumpled state leads to none of them, they are tried from the fabric as cut)
			var stage *memProblem
			reached := false
			for _, from := range [][]vec3{nil, m.Nodes} {
				crumpled, held := append([]vec3{}, s.x...), append([]float64{}, s.pHeld...)
				if from != nil {
					copy(s.x, from)
					clear(s.pHeld)
				}
				for k := i; s.toVolume() && !reached && k < n; k++ {
					stage = &memProblem{s: s, sys: sys, from: float64(i) / float64(n), to: float64(k+1) / float64(n)}
					x, p := append([]vec3{}, s.x...), append([]float64{}, s.pHeld...)
					if err = ns.newton(ctx, stage, 1, &conv); err == nil {
						err = s.holdVolume(ctx, ns, stage, &conv)
					}
					if err != nil {
						copy(s.x, x)
						copy(s.pHeld, p)
						if err != errNoConvergence || conv.TimedOut {
							break
						}
					}
					if reached = err == nil; reached {
						i, conv.Load = k+1, 1
					}
				}
				if reached || !s.toVolume() || err != errNoConvergence || conv.TimedOut {
					break
				}
				copy(s.x, crumpled)
				copy(s.pHeld, held)
			}
			if !reached && (err == nil || err == errNoConvergence && !conv.TimedOut) {
				stage = &memProblem{s: s, sys: sys, from: float64(i) / float64(n), to: float64(i+1) / float64(n)}
				err = ns.ramp(ctx, stage, &conv)
				i++
			} else if !reached {
				conv.Load = 0
			}
			if err == nil {
				err = s.holdVolume(ctx, ns, stage, &conv)
			}
			conv.Load = stage.from + conv.Load*(stage.to-stage.from)
			if err == nil && mm.increments > 0 {
				s.forcesScaled(false, stage.to)
				track()
				frames = append(frames, s.results(m, v0, conv))
			}
		}
		if err != nil && err != errNoConvergence {
			return nil, err
		}
		inflated, inflation = err == nil, conv.Load
		for i := range mm.chambers {
			v0[i] = math.Abs(mm.volume(s.x, &mm.chambers[i]))
			if mm.chambers[i].closed {
				s.closed[i] = true
				p := mm.chambers[i].p
				if mm.chambers[i].byV {
					p = s.p[i]
				}
				s.pv[i] = (p + mm.patm) * v0[i]
			}
		}
	}
	// the inflated structure, for the animation of the viewer (only when other loads come after)
	var atInflation *Result
	if inflated && len(mm.chambers) > 0 {
		s.forces(false)
		atInflation = s.results(m, v0, conv)
	}
	s.dead = make([]vec3, len(s.x))
	for k, p := range mm.p {
		if x := &mm.el[k]; p != 0 && !x.cable {
			p0, p1, p2 := s.x[x.n[0]], s.x[x.n[1]], s.x[x.n[2]]
			an := p1.sub(p0).cross(p2.sub(p0)).scale(p / 6) // p · area vector / 3
			for _, nd := range x.n {
				s.dead[nd] = s.dead[nd].add(an)
			}
		}
	}
	conv.Load = 0
	if inflated {
		if err := ns.ramp(ctx, &memProblem{s: s, sys: sys, all: true, to: 1}, &conv); err != nil && err != errNoConvergence {
			return nil, err
		}
	}
	// the residual of all the loads; the reactions and the pressures, of those it reached
	s.forces(true)
	conv.Residual = s.residual()
	conv.Converged = conv.Residual <= mm.tol
	if !conv.Converged {
		s.forcesScaled(inflated, map[bool]float64{true: conv.Load, false: inflation}[inflated])
	}
	r := s.results(m, v0, conv)
	r.inflated, r.inflation = atInflation, frames
	for i := range mm.nodal {
		r.loaded = r.loaded || mm.nodal[i] != (vec3{})
	}
	for k := range mm.p {
		r.loaded = r.loaded || mm.p[k] != 0 || mm.pf != nil && mm.pf[k] != 0
	}
	for i := range r.Chambers {
		r.Chambers[i].Path = paths[i]
	}
	switch {
	case conv.Converged:
	case !inflated && s.weightFirst && conv.TimedOut:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis was stopped by the time limit while applying the own weight, at %.0f%% of it, "+
			"after %d iterations: the other loads were not applied (a coarser mesh is faster)", 100*inflation, conv.Iterations))
	case !inflated && s.weightFirst:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the structure could not carry its own weight beyond %.0f%% of it (after %d iterations): "+
			"it may be a mechanism (check the supports; a fabric or a cable without tension needs a shape that sags under its weight, "+
			"or a chamber); the other loads were not applied", 100*inflation, conv.Iterations))
	case !inflated && conv.TimedOut:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis was stopped by the time limit while inflating the chambers, at %.0f%% of their "+
			"pressure or volume, after %d iterations: the other loads were not applied (a coarser mesh is faster)", 100*inflation, conv.Iterations))
	case !inflated:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the chambers could not be inflated beyond %.0f%% of their pressure or volume (after %d iterations): "+
			"the structure may be a mechanism without the air (check the supports and that the walls close each chamber); "+
			"the other loads were not applied", 100*inflation, conv.Iterations))
	case conv.TimedOut:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis was stopped by the time limit after %d iterations, at %.0f%% of the loads: "+
			"the results are those of that fraction (a coarser mesh is faster)", conv.Iterations, 100*conv.Load))
	default:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis did not reach equilibrium (residual %.2g of the largest load on a node, tolerance %.2g, "+
			"after %d iterations): the structure may have no equilibrium under these loads (a mechanism, or slack where it must carry them); "+
			"the results are those of the last load it could take, %.0f%% of the loads", conv.Residual, mm.tol, conv.Iterations, 100*conv.Load))
	}
	if !finite(reflect.ValueOf(r)) {
		return nil, &SolveError{"the results overflow: check the magnitudes of the model"}
	}
	r.TimeMs = float64(time.Since(begin).Microseconds()) / 1000
	return r, nil
}

// newMemState is the structure as given, and the largest move of a node in a step of Newton: a quarter of the mean
// length of the sides of the elements (a pressure on an unstressed fabric bends it far in a linear step: only its
// tension stiffens it).
func newMemState(m *Model) (*memState, float64) {
	mm := m.mem
	n := len(m.Nodes)
	s := &memState{mm: mm, x: append([]vec3{}, m.Nodes...), f: make([]vec3, n), ext: make([]vec3, n), pf: mm.pf,
		p: make([]float64, len(mm.chambers)), closed: make([]bool, len(mm.chambers)), pv: make([]float64, len(mm.chambers)),
		S: make([][3]float64, len(mm.el)), state: make([]int8, len(mm.el)), e1: make([]float64, len(mm.el)), th: nanSlice(len(mm.el)),
		T: make([]float64, len(mm.el)), vCut: make([]float64, len(mm.chambers)), pHeld: make([]float64, len(mm.chambers)),
		slope: make([]float64, len(mm.chambers))}
	size, sides := 0.0, 0
	for _, x := range mm.el {
		k := 3
		if x.cable {
			k = 2
		}
		for a := 0; a < k; a++ {
			size += m.Nodes[x.n[(a+1)%k]].sub(m.Nodes[x.n[a]]).norm()
			sides++
		}
	}
	size = 0.25 * size / float64(sides)
	return s, size
}

// residual is the largest out-of-balance force on a free degree of freedom, as a fraction of the largest load on a
// node (the internal forces where there is no load).
func (s *memState) residual() float64 {
	big, out := 0.0, 0.0
	for i := range s.x {
		big = math.Max(big, s.ext[i].norm())
		for _, f := range s.freeForces(i) {
			out = math.Max(out, math.Abs(f))
		}
	}
	if big == 0 {
		return out
	}
	return out / big
}

// forces computes, in the shape x, the external forces (pressures on the surface as it is now, the air of closed
// chambers at their volume now, own weight, nodal loads) and the out-of-balance ones: those minus the forces of the
// fabric and the cables.
func (s *memState) forces(all bool) { s.forcesScaled(all, 1) }

// forcesScaled is forces with the loads of the stage times lambda: the nodal loads and pressures (all), or the
// pressure of the chambers being inflated (not all).
func (s *memState) forcesScaled(all bool, lambda float64) {
	mm := s.mm
	s.flam = 0
	if all {
		s.flam = lambda
	}
	for i := range s.f {
		s.ext[i] = vec3{}
		if all {
			s.ext[i] = mm.nodal[i].add(s.dead[i]).scale(lambda)
		}
	}
	for i, ch := range mm.chambers {
		s.p[i] = ch.p
		if !all {
			s.p[i] = lambda * ch.p
		}
		if ch.byV && !s.closed[i] {
			s.p[i], s.slope[i] = s.holding(i, s.wanted(i, !all, lambda), math.Abs(mm.volume(s.x, &mm.chambers[i])))
		}
		if s.closed[i] {
			if v := math.Abs(mm.volume(s.x, &mm.chambers[i])); v > 0 {
				s.p[i] = s.pv[i]/v - mm.patm
			}
		}
	}
	pr := s.pressures() // along the normal of each membrane
	// the own weight grows with the pressure while the chambers are inflated (a fabric without air cannot carry
	// it), alone in a stage of its own if there are no chambers (weightFirst), or else with the other loads; then
	// it is all there
	gravity := mm.gravity
	if !all || len(mm.chambers) == 0 && !s.weightFirst {
		gravity = gravity.scale(lambda)
	}
	add := func(n int, v vec3) { s.ext[n] = s.ext[n].add(v) }
	for k := range mm.el {
		x := &mm.el[k]
		if x.cable {
			if x.mu > 0 {
				w := gravity.scale(x.mu * x.L0 / 2)
				add(x.n[0], w)
				add(x.n[1], w)
			}
			continue
		}
		p0, p1, p2 := s.x[x.n[0]], s.x[x.n[1]], s.x[x.n[2]]
		if pr[k] != 0 {
			an := p1.sub(p0).cross(p2.sub(p0)).scale(pr[k] / 6) // p · area vector / 3
			for _, nd := range x.n {
				add(nd, an)
			}
		}
		if x.mu > 0 {
			w := gravity.scale(x.mu * x.A0 / 3)
			for _, nd := range x.n {
				add(nd, w)
			}
		}
	}
	copy(s.f, s.ext)
	for k := range mm.el {
		x := &mm.el[k]
		if x.cable {
			a, b := s.x[x.n[0]], s.x[x.n[1]]
			d := b.sub(a)
			L := d.norm()
			T := x.EA * (L - x.L0) / x.L0
			if L < x.L0 {
				T *= residualStiffness // slack: it keeps a trace of its stiffness, as the fabric
			}
			s.T[k] = math.Max(T, 0)
			if T != 0 { // it pulls its ends towards each other (pushes them apart, a trace, when slack)
				f := d.scale(T / L)
				s.f[x.n[0]] = s.f[x.n[0]].add(f)
				s.f[x.n[1]] = s.f[x.n[1]].sub(f)
			}
			continue
		}
		// F = Σ x_a ⊗ g_a (3 × 2), E = (FᵀF − I)/2, S = D·E with wrinkling, f_a = A0·F·S·g_a
		var F [2]vec3
		for a, nd := range x.n {
			F[0] = F[0].add(s.x[nd].scale(x.g[a][0]))
			F[1] = F[1].add(s.x[nd].scale(x.g[a][1]))
		}
		E := [3]float64{(F[0].dot(F[0]) - 1) / 2, (F[1].dot(F[1]) - 1) / 2, F[0].dot(F[1])} // E11, E22, 2E12
		S, st, e1, th := x.stressHint(E, s.th[k])
		s.S[k], s.state[k], s.e1[k] = S, st, e1
		if st == 1 {
			s.th[k] = th
		}
		P0 := F[0].scale(S[0]).add(F[1].scale(S[2]))
		P1 := F[0].scale(S[2]).add(F[1].scale(S[1]))
		for a, nd := range x.n {
			s.f[nd] = s.f[nd].sub(P0.scale(x.A0 * x.g[a][0]).add(P1.scale(x.A0 * x.g[a][1])))
		}
	}
}

// stress gives the second Piola–Kirchhoff stress per width of a membrane under the Green strain E, its state (0
// taut, 1 wrinkled, 2 slack) and its larger principal strain.
func (x *memElem) stress(E [3]float64) (S [3]float64, state int8, e1 float64) {
	S, state, e1, _ = x.stressHint(E, math.NaN())
	return S, state, e1
}

// stressHint is stress, with the direction of the wrinkles where it looks for them first (NaN: none) and the
// direction it found. A wrinkled fabric carries a stress σ along a direction t only (tension field theory,
// Roddeman): its strain is that of the stress plus the shortening across t that the wrinkles take, E = σ·C·a(θ) +
// w·m(θ), w ≤ 0, a = (c², s², c·s), m = (s², c², −2c·s). θ is the root of det[E, C·a, m]: at the onset of the wrinkles
// (σ2 = 0) it is the direction of the stress of the taut fabric and w = 0, so the stress does not jump there, which
// an orthotropic fabric with little shear stiffness needs (the directions of its principal stresses and strains
// differ). No root with σ > 0 is slack.
func (x *memElem) stressHint(E [3]float64, hint float64) (S [3]float64, state int8, e1, th float64) {
	if x.nh > 0 {
		return x.stressRubber(E)
	}
	S = mul3(x.D, E)
	h := (S[0] + S[1]) / 2
	r := math.Hypot((S[0]-S[1])/2, S[2])
	ed := math.Hypot((E[0]-E[1])/2, E[2]/2)
	e1 = (E[0]+E[1])/2 + ed
	ts := math.Atan2(2*S[2], S[0]-S[1]) / 2 // of the larger principal stress of the taut fabric
	// unstrained (to the rounding of the coordinates) is taut: else the unloaded fabric would have no stiffness
	if h-r >= -1e-10*x.D[0][0] {
		return S, 0, e1, ts
	}
	// slack and wrinkled fabric keep a residual stiffness, residualStiffness of its own: the equilibrium hardly
	// changes and Newton's tangent does not vanish where the fabric crosses into those states
	res := [3]float64{residualStiffness * S[0], residualStiffness * S[1], residualStiffness * S[2]}
	if math.IsNaN(hint) {
		hint = ts
	}
	if th, sig, ok := x.wrinkle(E, hint); ok {
		c, sn := math.Cos(th), math.Sin(th)
		// (1 − residualStiffness)·σ·a + residualStiffness·D·E: continuous with the taut fabric (σ·a = D·E at the
		// onset of the wrinkles) and with the slack one (σ = 0)
		sig *= 1 - residualStiffness
		return [3]float64{sig*c*c + res[0], sig*sn*sn + res[1], sig*c*sn + res[2]}, 1, e1, th
	}
	return res, 2, e1, hint
}

// wrinkle finds the direction θ of the stress σ > 0 of a wrinkled fabric under the strain E (see stressHint),
// looking from hint outwards; ok false when there is none (slack).
func (x *memElem) wrinkle(E [3]float64, hint float64) (th, sig float64, ok bool) {
	g := func(t float64) float64 {
		c, s := math.Cos(t), math.Sin(t)
		ca := mul3(x.C, [3]float64{c * c, s * s, c * s})
		m := [3]float64{s * s, c * c, -2 * c * s}
		return E[0]*(ca[1]*m[2]-ca[2]*m[1]) - E[1]*(ca[0]*m[2]-ca[2]*m[0]) + E[2]*(ca[0]*m[1]-ca[1]*m[0])
	}
	// σ and w of a direction: least squares of E = σ·C·a + w·m (exact at a root)
	solve := func(t float64) (sig, w float64) {
		c, s := math.Cos(t), math.Sin(t)
		ca := mul3(x.C, [3]float64{c * c, s * s, c * s})
		m := [3]float64{s * s, c * c, -2 * c * s}
		aa, am, mm := dot3(ca, ca), dot3(ca, m), dot3(m, m)
		ae, me := dot3(ca, E), dot3(m, E)
		det := aa*mm - am*am
		if det == 0 {
			return 0, 0
		}
		return (ae*mm - am*me) / det, (aa*me - am*ae) / det
	}
	const n = 96 // steps of π/96 each way from hint
	da := math.Pi / n
	try := func(a, b, ga, gb float64) bool {
		for it := 0; it < 60 && b-a > 1e-13; it++ { // Illinois
			t := b - gb*(b-a)/(gb-ga)
			if !(t > a && t < b) {
				t = (a + b) / 2
			}
			gt := g(t)
			if gt == 0 {
				a, b = t, t
				break
			}
			if (gt > 0) == (gb > 0) {
				b, gb = t, gt
				ga /= 2
			} else {
				a, ga = t, gt
				gb /= 2
			}
		}
		th = (a + b) / 2
		var w float64
		sig, w = solve(th)
		return sig > 0 && w <= 1e-9*math.Abs(sig)*x.C[0][0]
	}
	g0 := g(hint)
	if g0 == 0 {
		var w float64
		sig, w = solve(hint)
		if sig > 0 && w <= 1e-9*math.Abs(sig)*x.C[0][0] {
			return hint, sig, true
		}
	}
	lo, glo, hi, ghi := hint, g0, hint, g0
	for k := 1; k <= n/2; k++ {
		t := hint + float64(k)*da
		if gt := g(t); (gt > 0) != (ghi > 0) || gt == 0 {
			if try(hi, t, ghi, gt) {
				return th, sig, true
			}
			hi, ghi = t, gt
		} else {
			hi, ghi = t, gt
		}
		t = hint - float64(k)*da
		if gt := g(t); (gt > 0) != (glo > 0) || gt == 0 {
			if try(t, lo, gt, glo) {
				return th, sig, true
			}
			lo, glo = t, gt
		} else {
			lo, glo = t, gt
		}
	}
	return 0, 0, false
}

func nanSlice(n int) []float64 {
	v := make([]float64, n)
	for i := range v {
		v[i] = math.NaN()
	}
	return v
}

func dot3(a, b [3]float64) float64 { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }

// residualStiffness is the fraction of their stiffness that slack and wrinkled fabric and slack cables keep.
const residualStiffness = 1e-3

func mul3(a [3][3]float64, v [3]float64) [3]float64 {
	return [3]float64{a[0][0]*v[0] + a[0][1]*v[1] + a[0][2]*v[2], a[1][0]*v[0] + a[1][1]*v[1] + a[1][2]*v[2],
		a[2][0]*v[0] + a[2][1]*v[1] + a[2][2]*v[2]}
}

func (s *memState) results(m *Model, v0 []float64, conv Convergence) *Result {
	mm := s.mm
	n := len(m.Nodes)
	r := &Result{Problem: "structural", Analysis: "membrane", ElemType: m.elemType, Solver: "Newton-Raphson",
		Nodes: map[string][]float64{}, Reactions: map[string]map[string]float64{}, Warnings: append([]string{}, m.warnings...)}
	r.Summary = &Summary{Max: map[string]Peak{}, Range: map[string]Range{}, Applied: map[string]float64{}, Reactions: map[string]float64{}}
	for i, f := range mm.fixed {
		for d := 0; d < 3; d++ {
			if !f[d] && !mm.held[i][d] {
				r.FreeDOFs++
			}
		}
	}
	r.DOFs = 3 * n
	names := []string{"ux", "uy", "uz"}
	for d, name := range names {
		u := make([]float64, n)
		for i := range u {
			u[i] = s.x[i][d] - m.Nodes[i][d]
		}
		r.Nodes[name] = u
	}
	mag := make([]float64, n)
	for i := range mag {
		mag[i] = s.x[i].sub(m.Nodes[i]).norm()
	}
	r.Nodes["u"] = mag
	for _, name := range append(names, "u") {
		for i, v := range r.Nodes[name] {
			node := i
			r.peak(name, v, Peak{Node: &node})
		}
	}
	// reactions: the forces of the supports on the structure, against the out-of-balance forces there
	total := vec3{}
	for _, i := range sortedKeys(mm.axes) {
		g, local := s.skewReaction(i)
		r.Reactions[strconv.Itoa(i)] = map[string]float64{"fx": g[0], "fy": g[1], "fz": g[2]}
		total = total.add(g)
		if r.LocalReactions == nil {
			r.LocalReactions = map[string]map[string]float64{}
		}
		r.LocalReactions[strconv.Itoa(i)] = local
	}
	for i, f := range mm.fixed {
		if !(f[0] || f[1] || f[2]) {
			continue
		}
		rx := map[string]float64{}
		for d, name := range []string{"fx", "fy", "fz"} {
			if f[d] {
				rx[name] = -s.f[i][d]
				total[d] += -s.f[i][d]
			}
		}
		r.Reactions[strconv.Itoa(i)] = rx
	}
	applied := vec3{}
	for i := range s.ext {
		applied = applied.add(s.ext[i])
	}
	for d, name := range []string{"fx", "fy", "fz"} {
		r.Summary.Applied[name] = applied[d]
		r.Summary.Reactions[name] = total[d]
	}
	scale := math.Max(applied.norm(), 1e-30)
	for i := range s.ext {
		scale = math.Max(scale, s.ext[i].norm())
	}
	r.Summary.Equilibrium = applied.add(total).norm() / scale
	// fabric and cables
	ne := len(mm.el)
	mr := &MembraneResults{Nx: make([]*float64, ne), Ny: make([]*float64, ne), Nxy: make([]*float64, ne), N1: make([]*float64, ne),
		N2: make([]*float64, ne), Angle: make([]*float64, ne), State: make([]*float64, ne), Strain: make([]*float64, ne)}
	if mm.rubber {
		mr.Stretch = make([]*float64, ne)
	}
	er := &ElementResults{N: make([][]float64, ne)}
	hasCable, hasMembrane := false, false
	wrinkled, slack, area := 0.0, 0.0, 0.0
	slackCables := 0
	for k := range mm.el {
		x := &mm.el[k]
		el := k
		if x.cable {
			hasCable = true
			er.N[k] = []float64{s.T[k], s.T[k]}
			r.peak("N", s.T[k], Peak{Element: &el})
			if s.T[k] == 0 {
				slackCables++
			}
			continue
		}
		hasMembrane = true
		S := s.S[k]
		if mm.rubber {
			l := math.Sqrt(math.Max(0, 1+2*s.e1[k]))
			mr.Stretch[k] = &l
		}
		if x.nh > 0 {
			S = x.trueForces(S, s.strainOf(x))
		}
		h, rr := (S[0]+S[1])/2, math.Hypot((S[0]-S[1])/2, S[2])
		ang := math.Atan2(2*S[2], S[0]-S[1]) / 2 * 180 / math.Pi
		st := float64(s.state[k])
		vals := []float64{S[0], S[1], S[2], h + rr, h - rr, ang, st, s.e1[k]}
		dst := []*[]*float64{&mr.Nx, &mr.Ny, &mr.Nxy, &mr.N1, &mr.N2, &mr.Angle, &mr.State, &mr.Strain}
		for i, v := range vals {
			v := v
			(*dst[i])[k] = &v
		}
		r.peak("N1", h+rr, Peak{Element: &el})
		r.peak("N2", h-rr, Peak{Element: &el})
		area += x.A0
		switch s.state[k] {
		case 1:
			wrinkled += x.A0
		case 2:
			slack += x.A0
		}
	}
	if hasMembrane {
		r.Membranes = mr
		r.Summary.Membrane = &MembraneSummary{WrinkledArea: wrinkled / area, SlackArea: slack / area}
	}
	if hasCable {
		r.Elements = er
		if r.Summary.Membrane == nil {
			r.Summary.Membrane = &MembraneSummary{}
		}
		r.Summary.Membrane.SlackCables = slackCables
	}
	for i, ch := range mm.chambers {
		v := math.Abs(mm.volume(s.x, &mm.chambers[i]))
		r.Chambers = append(r.Chambers, ChamberResult{Name: ch.name, Closed: ch.closed, P: s.p[i], V: v, P0: map[bool]float64{false: ch.p, true: s.p[i]}[ch.byV], V0: v0[i]})
	}
	c := conv
	r.Convergence = &c
	return r
}

// MembraneSummary: how much of the fabric is wrinkled or slack (fractions of its area) and how many cables are slack.
type MembraneSummary struct {
	WrinkledArea float64 `json:"wrinkledArea"`
	SlackArea    float64 `json:"slackArea"`
	SlackCables  int     `json:"slackCables"`
}
