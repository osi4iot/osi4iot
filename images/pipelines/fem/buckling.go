package fem

import (
	"context"
	"errors"
	"fmt"
	"math"
	"math/rand"
)

// Linear buckling (analysis.type "buckling"): the factors λ of the loads at which the structure loses its stability,
// and the shapes it buckles in. The loads give, by a linear static analysis, the stresses of each element, and with
// them the geometric stiffness K_G (the second variation of the strains, times the stresses: what makes a compressed
// member softer). The loads marked fixed (fixed: true) are not multiplied:
//
//	(K + K_G(fixed) + λ·K_G(the rest))·φ = 0,
//
// solved as the vibration modes are, with K + K_G(fixed) as the stiffness and −K_G(the rest) as the mass (modal.go:
// subspace iteration, or all of them for a small model, and Sturm's count of what was missed); only the positive
// factors, the smallest first. K_G of each element is that of its nonlinear formulation (geometric.go) in the shape
// given: N/L of a truss, the co-rotational one of shells (Felippa and Haugen), ∫∇N·S·∇N of the continuum; for the
// frames, the consistent one of the cubic beam for the axial force, N/(30L)·[36, 3L, …] (Przemieniecki), which gives
// Euler's load to a fraction of a percent with a few divisions, with the torsional term N·(Iy + Iz)/(A·L) in 3D, and
// the co-rotational one for the moments. Follower loads are taken as dead.

// BucklingMode is a buckling factor and its shape, the largest translation 1.
type BucklingMode struct {
	Factor float64              `json:"factor"`
	Shape  map[string][]float64 `json:"shape"`
}

func (s *system) buckling(ctx context.Context, opt Options) (*Result, error) {
	m := s.m
	if len(m.cases) == 0 {
		return nil, &SolveError{"the buckling analysis needs loads: it finds the factor that makes them buckle the structure"}
	}
	s.staticRHS() // K
	localMatrix(s.skew, s.k, true)
	kgF, kgV := newSkyline[float64](s.k.first), newSkyline[float64](s.k.first)
	fixed := false
	for i := range m.cases {
		m.loadCase(i)
		cs := newSystem(m)
		if err := cs.number(ctx, opt); err != nil {
			m.loadCase(0)
			return nil, err
		}
		kg := kgV
		if m.cases[i].fixed {
			kg, fixed = kgF, true
			for d, e := range cs.eq { // the prescribed displacements are multiplied with the other loads
				if e == -1 {
					cs.u[d] = 0
				}
			}
		}
		err := cs.static(ctx)
		if err == nil {
			cs.geometricStiffness(func(di, dj int, v float64) {
				if ei, ej := s.eq[di], s.eq[dj]; ei >= 0 && ej >= ei {
					kg.add(ei, ej, v)
				}
			})
		}
		cs.release()
		if err != nil {
			m.loadCase(0)
			return nil, err
		}
	}
	m.loadCase(0)
	localMatrix(s.skew, kgF, false)
	localMatrix(s.skew, kgV, false)
	if fixed && allZero(kgV.v) {
		return nil, &SolveError{"every load is fixed: the buckling analysis needs some loads to multiply"}
	}
	a := s.k
	if fixed {
		a = combine(1, s.k, 1, kgF)
	}
	neg, err := a.clone().factorise(ctx)
	if pivot, ok := errors.AsType[*pivotError](err); ok {
		msg := s.free(s.dofOf[pivot.eq])
		if fixed {
			msg += " (or the fixed loads alone are its buckling load)"
		}
		return nil, &SolveError{msg}
	} else if err != nil {
		return nil, interrupted(err)
	}
	if neg > 0 {
		return nil, &SolveError{"the fixed loads alone buckle the structure: with them it has no stiffness left in some shape"}
	}
	b := combine(-1, kgV, 0, kgV)
	if allZero(b.v) {
		return nil, &SolveError{"the loads stress nothing that can buckle: they do not change the stiffness of the structure"}
	}
	pairs, err := s.bucklingModes(ctx, a, b, m.dyn.modes)
	if err != nil {
		return nil, err
	}
	var out []eigenpair
	for _, p := range pairs {
		if p.lambda > 0 && !math.IsInf(p.lambda, 0) {
			out = append(out, p)
		}
	}
	if len(out) == 0 {
		return nil, &SolveError{"the analysis found no buckling factor"}
	}
	r := s.emptyResult()
	for i := range out {
		p := &out[i]
		p.phi = s.unitShapeVector(p.phi)
		r.Buckling = append(r.Buckling, BucklingMode{Factor: p.lambda, Shape: s.shape(p.phi)})
	}
	s.pairs = out
	r.Summary.CriticalFactor = &out[0].lambda
	if out[0].lambda < 1 {
		r.Warnings = append(r.Warnings, fmt.Sprintf("the structure buckles under %.3g times the loads (less than the loads given)", out[0].lambda))
	}
	if len(out) < m.dyn.modes {
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis found %d buckling factors of the %d asked for", len(out), m.dyn.modes))
	}
	return r, nil
}

// bucklingModes finds the smallest positive factors λ of a·φ = λ·b·φ, a positive definite, b = −K_G (not definite:
// the parts in tension have negative factors, and lateral–torsional buckling has no diagonal at all), as eigen does
// the modes: all of them for a small model, else subspace iteration with Sturm's count of what it missed.
func (s *system) bucklingModes(ctx context.Context, a, b *skyline[float64], count int) ([]eigenpair, error) {
	n := a.n
	fact := a.clone()
	if _, err := fact.factorise(ctx); err != nil {
		return nil, interrupted(err)
	}
	positive := func(pairs []eigenpair) []eigenpair {
		var out []eigenpair
		for _, p := range pairs {
			if p.lambda > 0 && !math.IsInf(p.lambda, 0) && !math.IsNaN(p.lambda) {
				out = append(out, p)
			}
		}
		return out
	}
	want := min(count, n)
	rnd := rand.New(rand.NewSource(1))
	var pairs []eigenpair
	extra := 0
	for round := 0; ; round++ {
		asked := min(max(2*want, want+8)+extra, n)
		if n <= s.denseMax || asked > n/3 && n <= 1200 {
			all, err := denseModes(a, b, 0)
			if err != nil {
				return nil, err
			}
			all = positive(all)
			return all[:min(len(all), want)], nil
		}
		// the start: the shapes found and random ones, times b
		var y [][]float64
		for _, p := range pairs {
			if len(y) < asked {
				y = append(y, b.mul(p.phi))
			}
		}
		for len(y) < asked {
			v := make([]float64, n)
			for j := range v {
				v[j] = rnd.NormFloat64()
			}
			y = append(y, b.mul(v))
		}
		found, err := subspace(ctx, fact, a, b, y, 0, min(want, asked))
		if err != nil {
			return nil, err
		}
		pairs = positive(found)
		if len(pairs) < want {
			if round > 8 || asked == n {
				if len(pairs) == 0 {
					return nil, &SolveError{"the analysis found no buckling factor: the loads may not buckle the structure (reversed, they might)"}
				}
				return pairs, nil
			}
			extra += 8
			continue
		}
		missed, err := s.sturm(ctx, a, b, pairs, want)
		if err != nil {
			return nil, err
		}
		if missed == 0 {
			return pairs[:want], nil
		}
		if round > 8 || asked == n {
			return nil, &SolveError{fmt.Sprintf("%d buckling factors could not be found below the last one", missed)}
		}
		extra += missed + 4
	}
}

// geometricStiffness gives, through add (degrees of freedom of the system, both orders), the geometric stiffness of
// the elements with the stresses of the displacements s.u (a linear static solution) and the loads of the system.
func (s *system) geometricStiffness(add func(di, dj int, v float64)) {
	p := s.newGeoProblem()
	for _, it := range p.items() {
		dofs := it.dofs()
		nd := len(dofs)
		d0, b := it.strain()
		d := append([]float64(nil), d0...)
		for i := range d {
			for j, dj := range dofs {
				d[i] += b[i*nd+j] * s.u[dj]
			}
		}
		st, _ := it.law(d)
		k := make([]float64, nd*nd)
		into := func(sign float64) func(i, j int, v float64) {
			return func(i, j int, v float64) { k[i*nd+j] += sign * v }
		}
		switch x := it.(type) {
		case beamItem: // the axial force by the consistent matrix instead of the chord's
			x.geometric(st, into(1))
			x.geometric([]float64{st[0], 0, 0}, into(-1))
			consistent2D(x.b, st[0], into(1))
		case corotItem:
			if x.c.sub == nil {
				x.geometric(st, into(1))
				break
			}
			// the end forces on the element: those of its deformation less the nodal equivalents of its loads
			end := make([]float64, len(st))
			for i := range end {
				end[i] = st[i] - x.c.load[i]
			}
			consistent3D(x.c, end, into(1))
		default:
			it.geometric(st, into(1))
		}
		for i, di := range dofs {
			for j, dj := range dofs {
				if v := k[i*nd+j]; v != 0 {
					add(di, dj, v)
				}
			}
		}
	}
}

// beamGeometric is the consistent geometric stiffness of a beam of length L under the axial force N (tension
// positive) for a deflection v and rotation θ = v′ at its ends (v₁, θ₁, v₂, θ₂).
func beamGeometric(N, L, phi float64) [4][4]float64 {
	if phi != 0 { // Timoshenko: of its exact shape functions (timoshenko.go)
		g, _, _ := timoMatrices(L, phi)
		for i := range g {
			for j := range g[i] {
				g[i][j] *= N
			}
		}
		return g
	}
	c := N / (30 * L)
	return [4][4]float64{
		{36 * c, 3 * L * c, -36 * c, 3 * L * c},
		{3 * L * c, 4 * L * L * c, -3 * L * c, -L * L * c},
		{-36 * c, -3 * L * c, 36 * c, -3 * L * c},
		{3 * L * c, -L * L * c, -3 * L * c, 4 * L * L * c},
	}
}

// consistent2D adds the consistent geometric stiffness of a FRAME2D sub-element on (x₁, y₁, θ₁, x₂, y₂, θ₂).
func consistent2D(b *geoBeam, N float64, add func(i, j int, v float64)) {
	kg := beamGeometric(N, b.L, b.sub.phi(b.el)[0])
	c, s := math.Cos(b.beta0), math.Sin(b.beta0)
	// v = −s·x + c·y at each end; θ as it is
	var t [4][6]float64
	t[0][0], t[0][1] = -s, c
	t[1][2] = 1
	t[2][3], t[2][4] = -s, c
	t[3][5] = 1
	for i := range 6 {
		for j := range 6 {
			v := 0.0
			for a := range 4 {
				for q := range 4 {
					v += t[a][i] * kg[a][q] * t[q][j]
				}
			}
			if v != 0 {
				add(i, j, v)
			}
		}
	}
}

// consistent3D adds the geometric stiffness of a FRAME3D sub-element (local axes E₀, the 12 degrees of freedom of its
// nodes in global axes) from its end forces f (local, on the element): that of the cubic beam for the axial force in
// both planes (θz = v′, θy = −w′), Wagner's torsional term F·Iₚ/(A·L) (Iₚ = Iy + Iz: the shear centre at the
// centroid), and the terms of the torque and of the end moments that couple bending and twist, which give
// lateral–torsional buckling (Y.-B. Yang and W. McGuire, J. Struct. Eng. 112 (1986); McGuire, Gallagher and Ziemian,
// "Matrix Structural Analysis", §9.3).
func consistent3D(c *geoCorot, f []float64, add func(i, j int, v float64)) {
	L, sec := c.sub.L, c.el.sec
	F, Mx := f[6], f[9]
	My1, Mz1, My2, Mz2 := f[4], f[5], f[10], f[11]
	ip := 0.0
	if sec.A > 0 && !math.IsNaN(sec.Iy) && !math.IsNaN(sec.Iz) {
		ip = (sec.Iy + sec.Iz) / sec.A
	}
	var kl [12][12]float64
	set := func(i, j int, v float64) { kl[i][j], kl[j][i] = v, v }
	a, b, cc := 6*F/(5*L), F/10, 2*F*L/15
	set(1, 1, a)
	set(1, 3, My1/L)
	set(1, 4, Mx/L)
	set(1, 5, b)
	set(1, 7, -a)
	set(1, 9, My2/L)
	set(1, 10, -Mx/L)
	set(1, 11, b)
	set(2, 2, a)
	set(2, 3, Mz1/L)
	set(2, 4, -b)
	set(2, 5, Mx/L)
	set(2, 8, -a)
	set(2, 9, Mz2/L)
	set(2, 10, -b)
	set(2, 11, -Mx/L)
	set(3, 3, F*ip/L)
	set(3, 4, -(2*Mz1-Mz2)/6)
	set(3, 5, (2*My1-My2)/6)
	set(3, 7, -My1/L)
	set(3, 8, -Mz1/L)
	set(3, 9, -F*ip/L)
	set(3, 10, -(Mz1+Mz2)/6)
	set(3, 11, (My1+My2)/6)
	set(4, 4, cc)
	set(4, 7, -Mx/L)
	set(4, 8, b)
	set(4, 9, -(Mz1+Mz2)/6)
	set(4, 10, -F*L/30)
	set(4, 11, Mx/2)
	set(5, 5, cc)
	set(5, 7, -b)
	set(5, 8, -Mx/L)
	set(5, 9, (My1+My2)/6)
	set(5, 10, -Mx/2)
	set(5, 11, -F*L/30)
	set(7, 7, a)
	set(7, 9, -My2/L)
	set(7, 10, Mx/L)
	set(7, 11, -b)
	set(8, 8, a)
	set(8, 9, -Mz2/L)
	set(8, 10, b)
	set(8, 11, Mx/L)
	set(9, 9, F*ip/L)
	set(9, 10, (Mz1-2*Mz2)/6)
	set(9, 11, -(My1-2*My2)/6)
	set(10, 10, cc)
	set(11, 11, cc)
	// Timoshenko: the axial force's terms of each plane by its exact shape functions (timoshenko.go)
	phi := c.sub.phi(c.el)
	for plane, dofs := range [2][4]int{{1, 5, 7, 11}, {2, 4, 8, 10}} {
		if phi[plane] == 0 {
			continue
		}
		sg := [4]float64{1, 1, 1, 1}
		if plane == 1 { // θy = −w′
			sg = [4]float64{1, -1, 1, -1}
		}
		eb, tb := beamGeometric(F, L, 0), beamGeometric(F, L, phi[plane])
		for i := range 4 {
			for j := range 4 {
				kl[dofs[i]][dofs[j]] += sg[i] * sg[j] * (tb[i][j] - eb[i][j])
			}
		}
	}
	e := c.E0
	for ba := range 4 {
		for bb := range 4 {
			for i := range 3 {
				for j := range 3 {
					v := 0.0
					for l := range 3 {
						for q := range 3 {
							v += e[l][i] * kl[3*ba+l][3*bb+q] * e[q][j]
						}
					}
					if v != 0 {
						add(3*ba+i, 3*bb+j, v)
					}
				}
			}
		}
	}
}
