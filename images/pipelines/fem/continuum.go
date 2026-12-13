package fem

import "math"

// The continuum in the nonlinear static analysis (geometric.go): the 2D elements (TR03, TR06, QU04, QU08, QU09, plane
// stress or strain) and the 3D one (solid3.go), total Lagrangian (Crisfield vol. 1 §5; Bathe §6.2), with Saint Venant–Kirchhoff's
// material: the linear elasticity D between the Green strain and the second Piola–Kirchhoff stress, which is the
// linear material for small strains with any rotation:
//
//	F = I + ∇₀u,   E = ½·(FᵀF − I),   S = D·(E − E₀) (E₀ the free thermal strain),
//	f = ∫ Bᵀ·S dV₀,   K = ∫ Bᵀ·D·B dV₀ + ∫ (∇₀Nᵢ·S·∇₀Nⱼ)·I dV₀,
//
// B the variation of E (the linear B with F in it); on the points of the linear element, in the geometry given. The
// tangent is exact and symmetric. The stresses given are Cauchy's, σ = F·S·Fᵀ/J, in the global axes; the strains
// Green's. In plane stress the thickness does not change (its strain is small).

// geoSolid is an element of the continuum.
type geoSolid struct {
	el   *element
	dim  int   // 2 or 3
	dofs []int // dim per node
	pts  []solidPoint
	d    [6][6]float64 // in Voigt's order: xx, yy, xy (2D); xx, yy, zz, xy, yz, xz
	th   float64       // the in-plane free strain of a unit α·ΔT (plane strain: 1 + ν)
	// the last evaluation, per point
	F [][3][3]float64
	S [][6]float64
	E [][6]float64 // the total strain (engineering shears)
	// J2 plasticity (j2.go): the law, the state of each point at the last step reached and that of the last
	// evaluation, σzz of the 2D points and whether each yields now; linear: geometry linear (the strain ε, the
	// stress σ, no geometric stiffness)
	law     *j2Law
	linear  bool
	state   []j2State
	trial   []j2State
	sz      []float64
	yielded []bool
	ever    []bool       // it has yielded at a step reached
	flowing []bool       // it yielded in the last step reached
	at      []float64    // (brick) the displacements and temperatures it was evaluated for
	axis    bool         // of a body of revolution (axisymmetric.go)
	mean    bool         // HEXA8, WEDGE6, PYRA5: one mean change of volume (j2_finite.go)
	enh     *enhancement // HEXA8: its incompatible modes (enhanced.go)
}

// solidPoint is a point of integration: the gradients of the shape functions in the geometry given, its weight
// (thickness and Jacobian in it) and α·ΔT there, at full load.
type solidPoint struct {
	n    []float64 // the shape functions
	grad []vec3
	w    float64
	a    float64
	hoop []float64 // a body of revolution: N/r, the hoop strain of a unit radial displacement
}

// voigt are the pairs of the components of the strain, in the order of D.
var voigt2 = [][2]int{{0, 0}, {1, 1}, {0, 1}}
var voigtAxis = [][2]int{{0, 0}, {1, 1}, {0, 1}, {2, 2}} // a body of revolution: z the hoop direction
var voigt3 = [][2]int{{0, 0}, {1, 1}, {2, 2}, {0, 1}, {1, 2}, {0, 2}}

func (e *geoSolid) voigt() [][2]int {
	if e.axis {
		return voigtAxis
	}
	if e.dim == 2 {
		return voigt2
	}
	return voigt3
}

// newSolid gathers the points of an element.
func (m *Model) newSolid(el *element) *geoSolid {
	e := &geoSolid{el: el, dim: el.typ.dim}
	for _, k := range el.nodes {
		for c := range e.dim {
			e.dofs = append(e.dofs, 6*k+c)
		}
	}
	if e.dim == 3 {
		for _, g := range el.typ.stiffnessPoints() {
			n, grad, det := m.at3(el, g)
			e.pts = append(e.pts, solidPoint{n: n, grad: grad, w: det * g.w, a: m.initialStrain(el, n)})
		}
		e.d, e.th = elasticity3(el.mat.E, el.mat.Nu), 1
	} else {
		d, th := m.elasticity(el)
		for i := range 3 {
			copy(e.d[i][:3], d[i][:])
		}
		e.th = th
		if e.axis = m.axisymmetric(); e.axis {
			d3 := elasticity3(el.mat.E, el.mat.Nu)
			for i, v := range axisOf3 {
				for j, w := range axisOf3 {
					e.d[i][j] = d3[v][w]
				}
			}
			e.th = 1
		}
		for _, g := range el.typ.stiffnessPoints() {
			n, dx, dy, det := m.at(el, g.xi, g.eta)
			pt := solidPoint{n: n, w: el.sec.T * det * g.w, a: m.initialStrain(el, n)}
			for i := range dx {
				pt.grad = append(pt.grad, vec3{dx[i], dy[i]})
			}
			if e.axis {
				turn := m.turnAt(el.nodes, n)
				pt.w *= turn
				for _, v := range n {
					pt.hoop = append(pt.hoop, v*2*math.Pi/turn)
				}
			}
			e.pts = append(e.pts, pt)
		}
	}
	e.F, e.S, e.E = make([][3][3]float64, len(e.pts)), make([][6]float64, len(e.pts)), make([][6]float64, len(e.pts))
	if el.j2 != nil && m.plasticRun() {
		n := len(e.pts)
		e.law, e.state, e.trial, e.sz, e.yielded, e.ever, e.flowing = el.j2, make([]j2State, n), make([]j2State, n), make([]float64, n), make([]bool, n),
			make([]bool, n), make([]bool, n)
	}
	if e.law != nil && e.law.finite && solid3Types[el.typ.name] != nil && solid3Types[el.typ.name].dilate && m.dyn.method == "explicit" && !el.modesGiven {
		e.mean = true
	} else {
		m.enhance(e)
	}
	return e
}

// commit keeps the state of the last evaluation, a step reached.
func (e *geoSolid) commit() {
	if e.law == nil {
		return
	}
	copy(e.state, e.trial)
	copy(e.flowing, e.yielded)
	for q, y := range e.yielded {
		e.ever[q] = e.ever[q] || y
	}
}

// solid evaluates an element: its internal forces on its degrees of freedom and, if k is not nil, its tangent there
// (by rows).
func (p *geoProblem) solid(e *geoSolid, lam float64, k []float64) []float64 {
	return e.eval(p.u, lam, k, p.s.m.planeType == "planeStrain")
}

// eval evaluates an element for the displacements u (of every degree of freedom) at the load factor lam: its internal
// forces and, if k is not nil, its tangent (by rows).
func (e *geoSolid) eval(u []float64, lam float64, k []float64, planeStrain bool) []float64 {
	if k == nil && !e.linear {
		return e.forces(u, lam, planeStrain)
	}
	dim, nd := e.dim, len(e.dofs)
	vg := e.voigt()
	nv := len(vg)
	f := make([]float64, nd)
	b := make([][]float64, nv)
	for i := range b {
		b[i] = make([]float64, nd)
	}
	e.settle(u, lam)
	var cond *condensing
	if k != nil && e.enh != nil {
		cond = &condensing{l: make([][enhancedModes]float64, nd)}
	}
	for q, pt := range e.pts {
		F, E := e.point(u, q, b)
		e.enh.add(q, &E)
		e.E[q] = E
		var S [6]float64
		d := &e.d
		if e.law != nil { // the law of the point, from its state at the last step reached
			var c [6][6]float64
			switch {
			case e.axis:
				S, c, e.trial[q], e.yielded[q] = e.law.axis(E, lam*pt.a, e.state[q], k != nil)
			case dim == 2:
				var s2 [3]float64
				var c2 [3][3]float64
				s2, c2, e.sz[q], e.trial[q], e.yielded[q] = e.law.plane([3]float64{E[0], E[1], E[2]}, lam*pt.a, planeStrain, e.state[q])
				copy(S[:3], s2[:])
				for i := range 3 {
					copy(c[i][:3], c2[i][:])
				}
			default:
				var e3 [6]float64
				copy(e3[:], E[:])
				S, c, e.trial[q], e.yielded[q] = e.law.update(e3, lam*pt.a, e.state[q], k != nil)
			}
			d = &c
		} else {
			// S = D·(E − E₀)
			for v, ab := range vg {
				if ab[0] == ab[1] {
					E[v] -= lam * e.th * pt.a
				}
			}
			for v := range nv {
				for w := range nv {
					S[v] += e.d[v][w] * E[w]
				}
			}
		}
		e.F[q], e.S[q] = F, S
		for j := range nd {
			for v := range nv {
				f[j] += pt.w * b[v][j] * S[v]
			}
		}
		if k == nil {
			continue
		}
		var st [3][3]float64 // S as a tensor
		for v, ab := range vg {
			st[ab[0]][ab[1]], st[ab[1]][ab[0]] = S[v], S[v]
		}
		db := make([][]float64, nv)
		for v := range nv {
			db[v] = make([]float64, nd)
			for w := range nv {
				for j := range nd {
					db[v][j] += d[v][w] * b[w][j]
				}
			}
		}
		if cond != nil {
			cond.add(&e.enh.m[q], d, pt.w, b)
		}
		for i := range nd {
			for j := range nd {
				x := 0.0
				for v := range nv {
					x += b[v][i] * db[v][j]
				}
				k[i*nd+j] += pt.w * x
			}
		}
		if e.linear {
			continue
		}
		for i, gi := range pt.grad {
			for j, gj := range pt.grad {
				x := 0.0
				for a := range dim {
					for c := range dim {
						x += gi[a] * st[a][c] * gj[c]
					}
				}
				for c := range dim {
					k[(dim*i+c)*nd+dim*j+c] += pt.w * x
				}
				if e.axis {
					k[dim*i*nd+dim*j] += pt.w * pt.hoop[i] * st[2][2] * pt.hoop[j]
				}
			}
		}
	}
	if cond != nil {
		cond.take(k)
	}
	return f
}

// forces is eval without the tangent, which is not needed to know the forces (the explicit dynamics evaluates them many
// times): f = ∫ P·∇₀N, P = F·S, the same numbers without the matrix B.
func (e *geoSolid) forces(u []float64, lam float64, planeStrain bool) []float64 {
	dim := e.dim
	vg := e.voigt()
	f := make([]float64, len(e.dofs))
	var local [60]float64
	for i, d := range e.dofs {
		local[i] = u[d]
	}
	e.settle(u, lam)
	var press [8]float64
	if e.mean && e.law != nil {
		press = e.meanDilatation(u)
	}
	for q := range e.pts {
		pt := &e.pts[q]
		var H, F, st, P [3][3]float64
		for i := range pt.grad {
			g := &pt.grad[i]
			for a := range dim {
				ui := local[dim*i+a]
				for c := range dim {
					H[a][c] += ui * g[c]
				}
			}
			if e.axis {
				H[2][2] += local[dim*i] * pt.hoop[i]
			}
		}
		F = H
		for a := range 3 {
			F[a][a]++
		}
		var E, S [6]float64
		for v, ab := range vg {
			a, c := ab[0], ab[1]
			E[v] = H[a][c] + H[c][a]
			for k := range 3 {
				E[v] += H[k][a] * H[k][c]
			}
			if a == c {
				E[v] /= 2
			}
		}
		e.enh.add(q, &E)
		e.E[q] = E
		switch {
		case e.law != nil && e.axis:
			S, _, e.trial[q], e.yielded[q] = e.law.axis(E, lam*pt.a, e.state[q], false)
		case e.law != nil && dim == 2:
			var s2 [3]float64
			s2, _, e.sz[q], e.trial[q], e.yielded[q] = e.law.plane([3]float64{E[0], E[1], E[2]}, lam*pt.a, planeStrain, e.state[q])
			copy(S[:3], s2[:])
		case e.law != nil:
			S, _, e.trial[q], e.yielded[q] = e.law.update(E, lam*pt.a, e.state[q], false)
			if e.mean {
				pressInverse(&S, press[q], E)
			}
		default:
			for v, ab := range vg {
				if ab[0] == ab[1] {
					E[v] -= lam * e.th * pt.a
				}
			}
			for v := range vg {
				for w := range vg {
					S[v] += e.d[v][w] * E[w]
				}
			}
		}
		e.F[q], e.S[q] = F, S
		for v, ab := range vg {
			st[ab[0]][ab[1]], st[ab[1]][ab[0]] = S[v], S[v]
		}
		for a := range dim {
			for c := range dim {
				for k := range dim {
					P[a][c] += pt.w * F[a][k] * st[k][c]
				}
			}
		}
		for i := range pt.grad {
			g := &pt.grad[i]
			for a := range dim {
				for c := range dim {
					f[dim*i+a] += P[a][c] * g[c]
				}
			}
			if e.axis {
				f[dim*i] += pt.w * F[2][2] * st[2][2] * pt.hoop[i]
			}
		}
	}
	return f
}

// solidForces evaluates the internal forces of every element of the continuum, among several goroutines when they are
// thousands: each takes about a microsecond, and for a few hundred to wake the goroutines costs more than it saves.
func (p *geoProblem) solidForces(lam float64) [][]float64 {
	out := make([][]float64, len(p.solids))
	block := 512
	if len(p.solids) > 0 && p.solids[0].law != nil { // the plastic ones take some ten times more
		block = 48
	}
	parallelFor(len(p.solids), block, func(k int) { out[k] = p.solid(p.solids[k], lam, nil) })
	return out
}

// solidPoint gives, at a point of a solid, F = I + Σ uᵢ ⊗ ∇Nᵢ, the Green strain E (engineering shears) and in b its
// variation on the degrees of freedom of the element (δE = B·δu).
func (e *geoSolid) point(u []float64, q int, b [][]float64) (F [3][3]float64, E [6]float64) {
	dim, pt, vg := e.dim, e.pts[q], e.voigt()
	F, E = e.strain(u, q)
	for v, ab := range vg {
		for i, g := range pt.grad {
			for c := range dim {
				x := F[c][ab[0]] * g[ab[1]]
				if ab[0] != ab[1] {
					x += F[c][ab[1]] * g[ab[0]]
				}
				b[v][dim*i+c] = x
			}
			if e.axis && ab[0] == 2 {
				b[v][dim*i] = F[2][2] * pt.hoop[i]
			}
		}
	}
	return F, E
}

// strain is F and E of point, without the variation.
func (e *geoSolid) strain(u []float64, q int) (F [3][3]float64, E [6]float64) {
	dim, pt, vg := e.dim, e.pts[q], e.voigt()
	// H = ∇₀u, F = I + H; E = ½·(H + Hᵀ + Hᵀ·H) from H, without the cancellation of FᵀF − I under small strains
	var H [3][3]float64
	for i, g := range pt.grad {
		for a := range dim {
			ui := u[e.dofs[dim*i+a]]
			for c := range dim {
				H[a][c] += ui * g[c]
			}
		}
		if e.axis {
			H[2][2] += u[e.dofs[dim*i]] * pt.hoop[i]
		}
	}
	F = H
	if e.linear { // the small strain: F = I in E and B
		F = [3][3]float64{}
	}
	for a := range 3 {
		F[a][a]++
	}
	for v, ab := range vg {
		a, c := ab[0], ab[1]
		E[v] = H[a][c] + H[c][a]
		if !e.linear {
			for k := range 3 {
				E[v] += H[k][a] * H[k][c]
			}
		}
		if a == c {
			E[v] /= 2
		}
	}
	return F, E
}

// solidValues are the results of a point of an element of the last evaluation, as pointValues and solid3Values give
// them: Cauchy's stresses (szz of plane strain too), von Mises and Green's strains.
func (p *geoProblem) solidValues(el *element, q int) []float64 {
	return p.solidOf[el].values(q, p.s.m.planeType == "planeStrain", p.lam)
}

// values are the results of a point of the last evaluation: Cauchy's stresses (σ in geometry linear), von Mises and
// the strains.
func (e *geoSolid) values(q int, planeStrain bool, lam float64) []float64 {
	el := e.el
	F, S := e.F[q], e.S[q]
	var st [3][3]float64
	for v, ab := range e.voigt() {
		st[ab[0]][ab[1]], st[ab[1]][ab[0]] = S[v], S[v]
	}
	E := e.E[q]
	if e.dim == 2 && !e.axis {
		F[2][2] = 1
		switch {
		case e.law != nil:
			st[2][2] = e.sz[q]
			if e.law.finite && !planeStrain {
				F[2][2] = math.Sqrt(1 + 2*e.trial[q].ezz)
			}
		case planeStrain:
			st[2][2] = el.mat.Nu*(S[0]+S[1]) - el.mat.E*lam*e.pts[q].a
		}
	}
	J := F[0][0]*(F[1][1]*F[2][2]-F[1][2]*F[2][1]) - F[0][1]*(F[1][0]*F[2][2]-F[1][2]*F[2][0]) + F[0][2]*(F[1][0]*F[2][1]-F[1][1]*F[2][0])
	var sig [3][3]float64
	for a := range 3 {
		for c := range 3 {
			for i := range 3 {
				for j := range 3 {
					sig[a][c] += F[a][i] * st[i][j] * F[c][j]
				}
			}
			sig[a][c] /= J
		}
	}
	if e.dim == 2 {
		sx, sy, txy, sz := sig[0][0], sig[1][1], sig[0][1], sig[2][2]
		out := []float64{sx, sy, txy, sz, vonMises(sx, sy, sz, txy), E[0], E[1], E[2]}
		if e.axis {
			out = append(out, E[3])
		}
		return out
	}
	s := []float64{sig[0][0], sig[1][1], sig[2][2], sig[0][1], sig[1][2], sig[0][2]}
	return append(append(s, vonMises3(s)), E[:]...)
}
