package fem

// The continuum in the nonlinear static analysis (geometric.go): the 2D elements (TR03, TR06, QU04, QU08, QU09, plane
// stress or strain) and TETRA4, total Lagrangian (Crisfield vol. 1 §5; Bathe §6.2), with Saint Venant–Kirchhoff's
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
}

// solidPoint is a point of integration: the gradients of the shape functions in the geometry given, its weight
// (thickness and Jacobian in it) and α·ΔT there, at full load.
type solidPoint struct {
	grad []vec3
	w    float64
	a    float64
}

// voigt are the pairs of the components of the strain, in the order of D.
var voigt2 = [][2]int{{0, 0}, {1, 1}, {0, 1}}
var voigt3 = [][2]int{{0, 0}, {1, 1}, {2, 2}, {0, 1}, {1, 2}, {0, 2}}

func (e *geoSolid) voigt() [][2]int {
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
		vol, grad := m.tetGeometry(el)
		e.pts = []solidPoint{{grad: grad[:], w: vol, a: m.initialStrain(el, tetCentre)}}
		e.d, e.th = elasticity3(el.mat.E, el.mat.Nu), 1
	} else {
		d, th := m.elasticity(el)
		for i := range 3 {
			copy(e.d[i][:3], d[i][:])
		}
		e.th = th
		for _, g := range el.typ.stiffnessPoints() {
			n, dx, dy, det := m.at(el, g.xi, g.eta)
			pt := solidPoint{w: el.sec.T * det * g.w, a: m.initialStrain(el, n)}
			for i := range dx {
				pt.grad = append(pt.grad, vec3{dx[i], dy[i]})
			}
			e.pts = append(e.pts, pt)
		}
	}
	e.F, e.S = make([][3][3]float64, len(e.pts)), make([][6]float64, len(e.pts))
	return e
}

// solid evaluates an element: its internal forces on its degrees of freedom and, if k is not nil, its tangent there
// (by rows).
func (p *geoProblem) solid(e *geoSolid, lam float64, k []float64) []float64 {
	dim, nd := e.dim, len(e.dofs)
	vg := e.voigt()
	nv := len(vg)
	f := make([]float64, nd)
	b := make([][]float64, nv)
	for i := range b {
		b[i] = make([]float64, nd)
	}
	for q, pt := range e.pts {
		F, E := p.solidPoint(e, q, b)
		// S = D·(E − E₀)
		var S [6]float64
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
					db[v][j] += e.d[v][w] * b[w][j]
				}
			}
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
			}
		}
	}
	return f
}

// solidPoint gives, at a point of a solid, F = I + Σ uᵢ ⊗ ∇Nᵢ, the Green strain E (engineering shears) and in b its
// variation on the degrees of freedom of the element (δE = B·δu).
func (p *geoProblem) solidPoint(e *geoSolid, q int, b [][]float64) (F [3][3]float64, E [6]float64) {
	dim, pt, vg := e.dim, e.pts[q], e.voigt()
	// H = ∇₀u, F = I + H; E = ½·(H + Hᵀ + Hᵀ·H) from H, without the cancellation of FᵀF − I under small strains
	var H [3][3]float64
	for i, g := range pt.grad {
		for a := range dim {
			u := p.u[e.dofs[dim*i+a]]
			for c := range dim {
				H[a][c] += u * g[c]
			}
		}
	}
	F = H
	for a := range 3 {
		F[a][a]++
	}
	for v, ab := range vg {
		a, c := ab[0], ab[1]
		E[v] = H[a][c] + H[c][a]
		for k := range dim {
			E[v] += H[k][a] * H[k][c]
		}
		if a == c {
			E[v] /= 2
		}
	}
	for v, ab := range vg {
		for i, g := range pt.grad {
			for c := range dim {
				x := F[c][ab[0]] * g[ab[1]]
				if ab[0] != ab[1] {
					x += F[c][ab[1]] * g[ab[0]]
				}
				b[v][dim*i+c] = x
			}
		}
	}
	return F, E
}

// solidValues are the results of a point of an element of the last evaluation, as pointValues and tetraValues give
// them: Cauchy's stresses (szz of plane strain too), von Mises and Green's strains.
func (p *geoProblem) solidValues(el *element, q int) []float64 {
	e := p.solidOf[el]
	F, S := e.F[q], e.S[q]
	var st [3][3]float64
	for v, ab := range e.voigt() {
		st[ab[0]][ab[1]], st[ab[1]][ab[0]] = S[v], S[v]
	}
	// the strains back from S: E = D⁻¹·S + E₀ would need D⁻¹; from F directly
	var E [6]float64
	for v, ab := range e.voigt() {
		for c := range e.dim {
			E[v] += F[c][ab[0]] * F[c][ab[1]]
		}
		if ab[0] == ab[1] {
			E[v] = (E[v] - 1) / 2
		}
	}
	if e.dim == 2 {
		F[2][2] = 1
		if p.s.m.planeType == "planeStrain" {
			st[2][2] = el.mat.Nu*(S[0]+S[1]) - el.mat.E*p.lam*e.pts[q].a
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
		return []float64{sx, sy, txy, sz, vonMises(sx, sy, sz, txy), E[0], E[1], E[2]}
	}
	s := []float64{sig[0][0], sig[1][1], sig[2][2], sig[0][1], sig[1][2], sig[0][2]}
	return append(append(s, vonMises3(s)), E[:]...)
}
