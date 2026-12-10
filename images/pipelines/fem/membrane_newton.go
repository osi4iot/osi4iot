package fem

import (
	"context"
	"errors"
	"math"
	"time"
)

// The equilibrium of the membrane analysis by Newton–Raphson on the tangent stiffness: the fabric (its material,
// with the wrinkled stiffness of membrane_solve.go's stress, and its stresses), the cables (axial when taut, and
// their tension) and the pressures that follow the surface (the symmetric part of their stiffness, which is all of
// it on a closed surface with its edges held). The air of a closed chamber adds (p + patm)/V·g·gᵀ, g = ∂V/∂x, a
// matrix of rank one over all its walls: it is solved with the factors of the rest (Sherman–Morrison–Woodbury) and
// so does not fill the profile. Each step is cut short if it would move a node too far, and halved while the
// out-of-balance forces grow; a stage that does not converge is applied in smaller load steps.

type memSystem struct {
	eq    [][3]int // equation of each degree of freedom, −1 fixed
	n     int
	first []int
	k     *skyline[float64]
}

func (s *memState) numbering(m *Model) *memSystem {
	mm := s.mm
	nn := len(m.Nodes)
	adj := make([][]int, nn)
	link := func(a, b int) {
		adj[a] = append(adj[a], b)
		adj[b] = append(adj[b], a)
	}
	for _, x := range mm.el {
		if x.cable {
			link(x.n[0], x.n[1])
		} else {
			link(x.n[0], x.n[1])
			link(x.n[1], x.n[2])
			link(x.n[2], x.n[0])
		}
	}
	order := rcm(adj)
	sys := &memSystem{eq: make([][3]int, nn)}
	for _, nd := range order {
		for d := 0; d < 3; d++ {
			if mm.fixed[nd][d] {
				sys.eq[nd][d] = -1
			} else {
				sys.eq[nd][d] = sys.n
				sys.n++
			}
		}
	}
	sys.first = make([]int, sys.n)
	for i := range sys.first {
		sys.first[i] = i
	}
	couple := func(nodes []int) {
		lo := math.MaxInt
		for _, nd := range nodes {
			for _, e := range sys.eq[nd] {
				if e >= 0 && e < lo {
					lo = e
				}
			}
		}
		for _, nd := range nodes {
			for _, e := range sys.eq[nd] {
				if e >= 0 && lo < sys.first[e] {
					sys.first[e] = lo
				}
			}
		}
	}
	for _, x := range mm.el {
		if x.cable {
			couple(x.n[:2])
		} else {
			couple(x.n[:])
		}
	}
	return sys
}

// tangent assembles the tangent stiffness in the shape of the last forces().
func (s *memState) tangent(sys *memSystem, pr []float64) {
	mm := s.mm
	if sys.k == nil {
		sys.k = newSkyline[float64](sys.first)
	} else {
		clear(sys.k.v)
	}
	k := sys.k
	block := func(a, b int, m [3][3]float64) {
		for i := 0; i < 3; i++ {
			ei := sys.eq[a][i]
			if ei < 0 {
				continue
			}
			for j := 0; j < 3; j++ {
				ej := sys.eq[b][j]
				if ej < 0 || ej > ei || m[i][j] == 0 {
					continue // the lower triangle, once
				}
				k.add(ej, ei, m[i][j])
			}
		}
	}
	// a block of a pair of different nodes enters on both sides: (a, b) and its transpose as (b, a)
	pair := func(a, b int, m [3][3]float64) {
		block(a, b, m)
		var t [3][3]float64
		for i := 0; i < 3; i++ {
			for j := 0; j < 3; j++ {
				t[i][j] = m[j][i]
			}
		}
		block(b, a, t)
	}
	for kk := range mm.el {
		x := &mm.el[kk]
		if x.cable {
			d := s.x[x.n[1]].sub(s.x[x.n[0]])
			L := d.norm()
			ka := x.EA / x.L0
			if L < x.L0*(1-1e-12) {
				ka *= residualStiffness // slack: the trace of stiffness it keeps
			}
			u := d.scale(1 / L)
			var m [3][3]float64
			for i := 0; i < 3; i++ {
				for j := 0; j < 3; j++ {
					m[i][j] = (ka - s.T[kk]/L) * u[i] * u[j]
				}
				m[i][i] += s.T[kk] / L
			}
			var neg [3][3]float64
			for i := range m {
				for j := range m[i] {
					neg[i][j] = -m[i][j]
				}
			}
			block(x.n[0], x.n[0], m)
			block(x.n[1], x.n[1], m)
			pair(x.n[0], x.n[1], neg)
			continue
		}
		var F [2]vec3
		for a, nd := range x.n {
			F[0] = F[0].add(s.x[nd].scale(x.g[a][0]))
			F[1] = F[1].add(s.x[nd].scale(x.g[a][1]))
		}
		Dt := x.tangentD(s.state[kk], F, s.th[kk])
		S := s.S[kk]
		var B [3][3]vec3 // B[a][row]: the variation of E11, E22, 2E12 with the displacement of node a
		for a := 0; a < 3; a++ {
			ga := x.g[a]
			B[a][0] = F[0].scale(ga[0])
			B[a][1] = F[1].scale(ga[1])
			B[a][2] = F[1].scale(ga[0]).add(F[0].scale(ga[1]))
		}
		for a := 0; a < 3; a++ {
			for b := a; b < 3; b++ {
				var m [3][3]float64
				ga, gb := x.g[a], x.g[b]
				geo := x.A0 * (ga[0]*(S[0]*gb[0]+S[2]*gb[1]) + ga[1]*(S[2]*gb[0]+S[1]*gb[1]))
				for p := 0; p < 3; p++ {
					// row p of Dt·B_b
					db := B[b][0].scale(Dt[p][0]).add(B[b][1].scale(Dt[p][1])).add(B[b][2].scale(Dt[p][2]))
					for i := 0; i < 3; i++ {
						for j := 0; j < 3; j++ {
							m[i][j] += x.A0 * B[a][p][i] * db[j]
						}
					}
				}
				for i := 0; i < 3; i++ {
					m[i][i] += geo
				}
				// the pressure, symmetric part: −(p/12)·[e_b − e_a]×, with e_0 = x2 − x1, e_1 = x0 − x2, e_2 = x1 − x0
				if pr[kk] != 0 && a != b {
					p0, p1, p2 := s.x[x.n[0]], s.x[x.n[1]], s.x[x.n[2]]
					e := [3]vec3{p2.sub(p1), p0.sub(p2), p1.sub(p0)}
					w := e[b].sub(e[a]).scale(-pr[kk] / 12)
					m[0][1] -= w[2]
					m[0][2] += w[1]
					m[1][0] += w[2]
					m[1][2] -= w[0]
					m[2][0] -= w[1]
					m[2][1] += w[0]
				}
				if a == b {
					block(x.n[a], x.n[a], m)
				} else {
					pair(x.n[a], x.n[b], m)
				}
			}
		}
	}
}

// tangentD is the stiffness of the fabric for the variations of the strain: its own when taut; when wrinkled or
// slack, that of stress.
func (x *memElem) tangentD(state int8, F [2]vec3, hint float64) [3][3]float64 {
	if state == 0 {
		return x.D
	}
	// wrinkled or slack: dS/dE by central differences of stress (its wrinkles have no closed form), symmetrised (the
	// stress of tension field theory derives from a relaxed energy)
	E := [3]float64{(F[0].dot(F[0]) - 1) / 2, (F[1].dot(F[1]) - 1) / 2, F[0].dot(F[1])}
	h := 1e-7 * math.Max(math.Max(math.Abs(E[0]), math.Abs(E[1])), math.Max(math.Abs(E[2]), 1e-3))
	var d [3][3]float64
	for j := 0; j < 3; j++ {
		ep, em := E, E
		ep[j] += h
		em[j] -= h
		sp, _, _, _ := x.stressHint(ep, hint)
		sm, _, _, _ := x.stressHint(em, hint)
		for i := 0; i < 3; i++ {
			d[i][j] = (sp[i] - sm[i]) / (2 * h)
		}
	}
	for i := 0; i < 3; i++ {
		for j := i + 1; j < 3; j++ {
			d[i][j] = (d[i][j] + d[j][i]) / 2
			d[j][i] = d[i][j]
		}
	}
	return d
}

// pressures along the normal of each membrane now (loads and chambers).
func (s *memState) pressures(all bool, lambda float64) []float64 {
	mm := s.mm
	pr := make([]float64, len(mm.el))
	for i, ch := range mm.chambers {
		for _, k := range ch.elems {
			pr[k] += ch.sign * s.p[i]
		}
	}
	return pr
}

// chamberGradient is ∂V/∂x of a chamber on the equations: a third of the area vector of each wall at its nodes (the
// load of a unit pressure).
func (s *memState) chamberGradient(sys *memSystem, i int) []float64 {
	mm := s.mm
	g := make([]float64, sys.n)
	ch := mm.chambers[i]
	for _, k := range ch.elems {
		n := mm.el[k].n
		p0, p1, p2 := s.x[n[0]], s.x[n[1]], s.x[n[2]]
		av := p1.sub(p0).cross(p2.sub(p0)).scale(ch.sign / 6)
		for _, nd := range n {
			for d := 0; d < 3; d++ {
				if e := sys.eq[nd][d]; e >= 0 {
					g[e] += av[d]
				}
			}
		}
	}
	return g
}

var errNoConvergence = errors.New("no convergence")

// newton brings the structure to equilibrium under the loads of the stage (all: every load times lambda; else the
// chambers and the own weight). It returns errNoConvergence, leaving x as it was, when it does not get there.
func (s *memState) newton(ctx context.Context, sys *memSystem, all bool, lambda float64, conv *Convergence, size float64) error {
	mm := s.mm
	start := append([]vec3{}, s.x...)
	fail := func() error {
		copy(s.x, start)
		s.forcesScaled(all, lambda)
		return errNoConvergence
	}
	s.forcesScaled(all, lambda)
	res := s.residual()
	// Levenberg–Marquardt: mu·I (relative to the largest diagonal) is added to the tangent; it grows while the steps
	// do not lower the out-of-balance forces and falls when they do, down to plain Newton near the equilibrium. It
	// gives a stiffness to what has none yet (a flat or slack fabric, an unstretched cable) without changing the
	// equilibrium found.
	mu := 1e-9
	for it := 0; it < mm.maxIter; it++ {
		if err := s.interrupted(ctx, conv); err != nil {
			if conv.TimedOut {
				return fail()
			}
			return err
		}
		conv.Residual = res
		if res <= mm.tol {
			return nil
		}
		conv.Iterations++
		s.tangent(sys, s.pressures(all, lambda))
		maxd := 0.0
		for j := 0; j < sys.n; j++ {
			maxd = math.Max(maxd, math.Abs(sys.k.diag(j)))
		}
		k0 := sys.k.clone()
		r := make([]float64, sys.n)
		for nd := range s.x {
			for d := 0; d < 3; d++ {
				if e := sys.eq[nd][d]; e >= 0 {
					r[e] = s.f[nd][d]
				}
			}
		}
		before := append([]vec3{}, s.x...)
		norm0 := s.outOfBalance()
		accepted := false
		for tries := 0; tries < 14 && !accepted; tries++ {
			if tries > 0 {
				copy(sys.k.v, k0.v)
			}
			for j := 0; j < sys.n; j++ {
				sys.k.add(j, j, mu*maxd)
			}
			if _, err := sys.k.factorise(ctx); err != nil {
				if err := s.interrupted(ctx, conv); err != nil {
					if conv.TimedOut {
						return fail()
					}
					return err
				}
				mu *= 16
				continue
			}
			du := append([]float64{}, r...)
			sys.k.solve(du)
			s.woodbury(sys, du)
			// a step that would move a node more than size is cut to that
			big := 0.0
			for _, v := range du {
				big = math.Max(big, math.Abs(v))
			}
			alpha := 1.0
			if big > size {
				alpha = size / big
			}
			// a line search along the step (an evaluation of the forces is much cheaper than a factorisation): the
			// step, half, a quarter; if none lowers the out-of-balance forces, a larger mu
			for ls := 0; ls < 3 && !accepted; ls, alpha = ls+1, alpha/2 {
				for nd := range s.x {
					for d := 0; d < 3; d++ {
						if e := sys.eq[nd][d]; e >= 0 {
							s.x[nd][d] = before[nd][d] + alpha*du[e]
						}
					}
				}
				s.forcesScaled(all, lambda)
				if n := s.outOfBalance(); n < norm0 && !math.IsNaN(n) {
					accepted = true
				}
			}
			if accepted {
				mu = math.Max(mu/4, 1e-12)
			} else {
				mu *= 16
			}
		}
		if !accepted {
			copy(s.x, before)
			return fail()
		}
		res = s.residual()
		if math.IsNaN(res) {
			return fail()
		}
	}
	conv.Residual = res
	if res <= mm.tol {
		return nil
	}
	return fail()
}

// interrupted tells whether to stop: past the soft limit, or at the deadline of a call that has one (TimedOut: give
// the last load reached), or when the call is cancelled (an error).
func (s *memState) interrupted(ctx context.Context, conv *Convergence) error {
	err := ctx.Err()
	if !s.soft.IsZero() && (err == context.DeadlineExceeded || err == nil && time.Now().After(s.soft)) {
		conv.TimedOut = true
		return errNoConvergence
	}
	if err != nil {
		return &SolveError{"the membrane analysis was stopped: it took too long (" + err.Error() + ")"}
	}
	return nil
}

// outOfBalance is the norm of the out-of-balance forces on the free degrees of freedom.
func (s *memState) outOfBalance() float64 {
	sum := 0.0
	for nd := range s.x {
		for d := 0; d < 3; d++ {
			if !s.mm.fixed[nd][d] {
				sum += s.f[nd][d] * s.f[nd][d]
			}
		}
	}
	return math.Sqrt(sum)
}

// woodbury corrects the solution of K·du = r for the air of the closed chambers: (K + Σ cᵢ·gᵢ·gᵢᵀ)·du = r, with
// cᵢ = (pᵢ + patm)/Vᵢ, K already factorised and du = K⁻¹·r on entry.
func (s *memState) woodbury(sys *memSystem, du []float64) {
	mm := s.mm
	var G [][]float64 // the gradients
	var W [][]float64 // K⁻¹·gᵢ
	var c []float64
	for i := range mm.chambers {
		if !s.closed[i] {
			continue
		}
		v := math.Abs(mm.volume(s.x, &mm.chambers[i]))
		g := s.chamberGradient(sys, i)
		w := append([]float64{}, g...)
		sys.k.solve(w)
		G, W, c = append(G, g), append(W, w), append(c, (s.p[i]+mm.patm)/v)
	}
	q := len(G)
	if q == 0 {
		return
	}
	// (C⁻¹ + Gᵀ·K⁻¹·G)·y = Gᵀ·du, du −= K⁻¹·G·y
	a := make([][]float64, q)
	b := make([]float64, q)
	for i := 0; i < q; i++ {
		a[i] = make([]float64, q)
		for j := 0; j < q; j++ {
			a[i][j] = dotf(G[i], W[j])
		}
		a[i][i] += 1 / c[i]
		b[i] = dotf(G[i], du)
	}
	y := solveSmall(a, b)
	for i := 0; i < q; i++ {
		for e := range du {
			du[e] -= W[i][e] * y[i]
		}
	}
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
