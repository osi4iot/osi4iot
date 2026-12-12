package fem

import "math"

// The membrane analysis as a problem of the Newton solver (newton.go): the tangent stiffness of the fabric (its
// material, with the wrinkled stiffness of membrane_solve.go's stress, and its stresses), the cables (axial when
// taut, and their tension) and the pressures that follow the surface (the symmetric part of their stiffness, which is
// all of it on a closed surface with its edges held). The air of a closed chamber adds (p + patm)/V·g·gᵀ, g = ∂V/∂x, a
// matrix of rank one over all its walls: it is solved with the factors of the rest (Sherman–Morrison–Woodbury) and so
// does not fill the profile.

type memSystem struct {
	eq   [][]int // equation of each degree of freedom, −1 fixed
	n    int
	skew skewSet // the nodes held in local axes (local_axes.go)
}

// numbering numbers the equations of the membrane analysis and gives the Newton solver of its stages.
func (s *memState) numbering(m *Model) (*memSystem, *nlSolver) {
	mm := s.mm
	nn := len(m.Nodes)
	adj := make([][]int, nn)
	link := func(a, b int) {
		adj[a] = append(adj[a], b)
		adj[b] = append(adj[b], a)
	}
	cliques := make([][]int, len(mm.el))
	for k, x := range mm.el {
		if x.cable {
			link(x.n[0], x.n[1])
			cliques[k] = x.n[:2]
		} else {
			link(x.n[0], x.n[1])
			link(x.n[1], x.n[2])
			link(x.n[2], x.n[0])
			cliques[k] = x.n[:]
		}
	}
	eq, n, first := numberDofs(adj, 3, func(nd, d int) bool { return mm.fixed[nd][d] }, cliques)
	sys := &memSystem{eq: eq, n: n}
	for _, nd := range sortedKeys(mm.axes) {
		sk := skewNode{node: nd, r: mm.axes[nd], blocks: [2][3]int{{eq[nd][0], eq[nd][1], eq[nd][2]}, {-1, -1, -1}}}
		sk.eqs = []int{eq[nd][0], eq[nd][1], eq[nd][2], -1, -1, -1}
		sk.a, sk.ai = blockMatrix(sk.r, false), blockMatrix(sk.r, true)
		for c, h := range mm.held[nd] {
			if h {
				sk.held = append(sk.held, eq[nd][c])
			}
		}
		sys.skew = append(sys.skew, sk)
	}
	sys.skew.link(first)
	// the line search on the work of the out-of-balance forces (energy): their norm rejects the steps that bring a
	// cable or a fabric towards its new shape under a load far from the old one, while its tension grows, and Newton
	// crawls with a large regularisation
	return sys, &nlSolver{n: n, first: first, tol: mm.tol, maxIter: mm.maxIter, what: "membrane", energy: true, downhill: s.toVolume()}
}

// memProblem is a stage of the membrane analysis for the Newton solver: all its loads, or (not all) the chambers
// being inflated and the own weight.
type memProblem struct {
	s   *memState
	sys *memSystem
	all bool
	// the part of the loads of the stage it goes through
	from, to float64
}

func (p *memProblem) evaluate(lambda float64) { p.s.forcesScaled(p.all, p.from+lambda*(p.to-p.from)) }
func (p *memProblem) residual() float64       { return p.s.residual() }
func (p *memProblem) outOfBalance() float64   { return p.s.outOfBalance() }

func (p *memProblem) outOfBalanceOn(r []float64) {
	for nd := range p.s.x {
		for d := 0; d < 3; d++ {
			if e := p.sys.eq[nd][d]; e >= 0 {
				r[e] = p.s.f[nd][d]
			}
		}
	}
	localVector(p.sys.skew, r)
}

func (p *memProblem) tangent(k *skyline[float64]) {
	p.s.tangent(p.sys, k, p.s.pressures())
	localMatrix(p.sys.skew, k, true)
}
func (p *memProblem) correct(k linSolver, du []float64) { p.s.woodbury(p.sys, k, du) }
func (p *memProblem) save() any                         { return append([]vec3{}, p.s.x...) }
func (p *memProblem) restore(state any)                 { copy(p.s.x, state.([]vec3)) }

func (p *memProblem) advance(from any, du []float64, alpha float64) {
	x0 := from.([]vec3)
	du = globalCopy(p.sys.skew, du)
	for nd := range p.s.x {
		for d := 0; d < 3; d++ {
			if e := p.sys.eq[nd][d]; e >= 0 {
				p.s.x[nd][d] = x0[nd][d] + alpha*du[e]
			}
		}
	}
}

// stepLength: every degree of freedom is a translation.
func (p *memProblem) stepLength(du []float64) float64 {
	big := 0.0
	for _, v := range du {
		big = math.Max(big, math.Abs(v))
	}
	return big
}

// tangent assembles the tangent stiffness in the shape of the last forces() into k, cleared.
func (s *memState) tangent(sys *memSystem, k *skyline[float64], pr []float64) {
	mm := s.mm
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
	if state == 0 && x.nh == 0 {
		return x.D
	}
	return x.dStressOf([3]float64{(F[0].dot(F[0]) - 1) / 2, (F[1].dot(F[1]) - 1) / 2, F[0].dot(F[1])}, hint)
}

// dStress is dS/dE of the fabric under the strain E.
func (x *memElem) dStress(E [3]float64, hint float64) [3][3]float64 {
	_, state, _, _ := x.stressHint(E, hint)
	if state == 0 && x.nh == 0 {
		return x.D
	}
	return x.dStressOf(E, hint)
}

// dStressOf: wrinkled or slack, dS/dE by central differences of stress (its wrinkles have no closed form),
// symmetrised (the stress of tension field theory derives from a relaxed energy).
func (x *memElem) dStressOf(E [3]float64, hint float64) [3][3]float64 {
	if x.nh > 0 {
		if d, ok := x.rubberTangent(E); ok {
			return d
		}
	}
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
func (s *memState) pressures() []float64 {
	mm := s.mm
	pr := make([]float64, len(mm.el))
	for i, ch := range mm.chambers {
		for _, k := range ch.elems {
			pr[k] += ch.sign * s.p[i]
		}
	}
	if s.pf != nil && s.flam != 0 {
		for k, p := range s.pf {
			pr[k] += s.flam * p
		}
	}
	return pr
}

func (p *memProblem) skewed() bool { return p.s.pf != nil && p.s.flam != 0 }

// skew adds the part of the stiffness of the follower pressures that tangent leaves out: the stiffness of p·c/6 at
// each node (c = (x₁ − x₀) × (x₂ − x₀)) is −(p/6)·Spin(e_b) on the block of nodes a, b (e_b = x_{b+2} − x_{b+1}); its
// symmetric part is in tangent, the rest is −(p/12)·Spin(e_a + e_b).
func (p *memProblem) skew(add func(i, j int, x float64)) {
	s := p.s
	for k, pk := range s.pf {
		x := &s.mm.el[k]
		if pk == 0 || x.cable {
			continue
		}
		s.pressureBlocks(x, s.flam*pk, true, func(a, b int, m mat3) {
			for i := range 3 {
				ei := p.sys.eq[x.n[a]][i]
				if ei < 0 {
					continue
				}
				for j := range 3 {
					if ej := p.sys.eq[x.n[b]][j]; ej >= 0 && m[i][j] != 0 {
						add(ei, ej, m[i][j])
					}
				}
			}
		})
	}
}

// pressureBlocks gives, for each pair of nodes a, b of membrane x, the derivative of the nodal forces p·c/6 at a with
// the position of b, (p/6)·Spin(e_b); with skew, instead the part of −(that) that is not symmetric.
func (s *memState) pressureBlocks(x *memElem, p float64, skew bool, out func(a, b int, m mat3)) {
	p0, p1, p2 := s.x[x.n[0]], s.x[x.n[1]], s.x[x.n[2]]
	e := [3]vec3{p2.sub(p1), p0.sub(p2), p1.sub(p0)}
	for a := range 3 {
		for b := range 3 {
			if skew {
				out(a, b, spinOf(e[a].add(e[b]).scale(-p/12)))
			} else {
				out(a, b, spinOf(e[b].scale(p/6)))
			}
		}
	}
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

// outOfBalance is the norm of the out-of-balance forces on the free degrees of freedom.
func (s *memState) outOfBalance() float64 {
	sum := 0.0
	for nd := range s.x {
		for _, f := range s.freeForces(nd) {
			sum += f * f
		}
	}
	return math.Sqrt(sum)
}

// freeForces are the out-of-balance forces of a node along the directions it is free in: the global ones, or the
// local ones of its supports in local axes.
func (s *memState) freeForces(nd int) []float64 {
	mm := s.mm
	var out []float64
	if r, ok := mm.axes[nd]; ok {
		fl := r.vec(s.f[nd])
		for c := range 3 {
			if !mm.held[nd][c] {
				out = append(out, fl[c])
			}
		}
		return out
	}
	for d := range 3 {
		if !mm.fixed[nd][d] {
			out = append(out, s.f[nd][d])
		}
	}
	return out
}

// skewReaction is the reaction of the supports in local axes of a node, in the global axes and in the local ones
// (the components held).
func (s *memState) skewReaction(nd int) (global vec3, local map[string]float64) {
	mm := s.mm
	r := mm.axes[nd]
	fl := r.vec(s.f[nd])
	local = map[string]float64{}
	for c, name := range []string{"fx", "fy", "fz"} {
		if mm.held[nd][c] {
			local[name] = -fl[c]
			global = global.add(vec3(r[c]).scale(-fl[c]))
		}
	}
	return global, local
}

// uphill (nlDescent): the air adds its stiffness to a tangent with neg negative directions, and takes as many of them
// as the matrix of its correction has (the inertia of a Schur complement).
func (p *memProblem) uphill(neg int) int { return neg - p.s.airNeg }

// negatives is the number of negative eigenvalues of a small symmetric matrix: that of its pivots.
func negatives(m [][]float64) int {
	n, out := len(m), 0
	a := make([][]float64, n)
	for i := range a {
		a[i] = append([]float64{}, m[i]...)
	}
	for c := range n {
		if a[c][c] < 0 {
			out++
		}
		if a[c][c] == 0 {
			continue
		}
		for r := c + 1; r < n; r++ {
			f := a[r][c] / a[c][c]
			for k := c; k < n; k++ {
				a[r][k] -= f * a[c][k]
			}
		}
	}
	return out
}

// woodbury corrects the solution of K·du = r for the air of the closed chambers: (K + Σ cᵢ·gᵢ·gᵢᵀ)·du = r, with
// cᵢ = (pᵢ + patm)/Vᵢ, K already factorised and du = K⁻¹·r on entry.
func (s *memState) woodbury(sys *memSystem, k linSolver, du []float64) {
	mm := s.mm
	var G [][]float64 // the gradients
	var W [][]float64 // K⁻¹·gᵢ
	var c []float64
	for i := range mm.chambers {
		if !s.closed[i] && !mm.chambers[i].byV {
			continue
		}
		v := math.Abs(mm.volume(s.x, &mm.chambers[i]))
		g := s.chamberGradient(sys, i)
		localVector(sys.skew, g)
		w := append([]float64{}, g...)
		k.solve(w)
		G, W, c = append(G, g), append(W, w), append(c, map[bool]float64{true: (s.p[i] + mm.patm) / v, false: s.slope[i]}[s.closed[i]])
	}
	q := len(G)
	s.airNeg = 0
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
	s.airNeg = negatives(a)
	y := solveSmall(a, b)
	for i := 0; i < q; i++ {
		for e := range du {
			du[e] -= W[i][e] * y[i]
		}
	}
}
