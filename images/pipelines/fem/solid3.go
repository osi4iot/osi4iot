package fem

import (
	"fmt"
	"math"
	"sort"
)

// The 3D continuum (fem/FORMAT.md §4.1): TETRA4, the linear tetrahedron of 4 nodes; TETRA10, the quadratic one, its
// corners and then the middle of its edges 0-1, 1-2, 2-0, 0-3, 1-3, 2-3; HEXA8, the trilinear hexahedron, a face 0 1 2 3
// and the opposite one 4 5 6 7, node 4 over 0 and so on; and the two that join them in the meshes of other programs: WEDGE6, the linear
// triangular prism, a face 0 1 2 and the opposite one 3 4 5, node 3 over 0 and so on; PYRA5, the pyramid, its base 0 1 2 3 and
// its apex 4, with the rational functions that meet those of the triangles and of the quadrilaterals on its faces (G. Bedrosian, IJNME 35,
// 1992). Isoparametric: each element has its natural coordinates
// (ξ, η, ζ: the volume coordinates of the tetrahedra, from −1 to 1 in the hexahedron; in the prism those of
// the triangle and ζ from −1 to 1; in the pyramid ζ from 0 at the base to 1 and ξ, η within ±(1 − ζ)), its points of integration and
// its faces. Their nodes have only displacements (or a temperature); bars and shells joined to them at a node are
// hinged there.

// solid3Type is what an element of the 3D continuum is made of.
type solid3Type struct {
	xi    [][3]float64 // the natural coordinates of its nodes
	faces [][]int      // seen from outside counter-clockwise (the element of positive volume): corners, then middles
	stiff []gaussPoint // the points of the stiffness, where the stresses are given
	mass  []gaussPoint // the products of shape functions
	vol   float64      // its natural volume
	// dilate: in the explicit method with plasticity its points share their change of volume (j2_finite.go)
	dilate bool
}

// tetFaces are the faces of the tetrahedra; the face k is the one opposite node k.
var tetFaces = [4][3]int{{1, 2, 3}, {0, 3, 2}, {0, 1, 3}, {0, 2, 1}}

// tet10Edges are the edges of TETRA10 whose middles are its nodes 4 to 9.
var tet10Edges = [6][2]int{{0, 1}, {1, 2}, {2, 0}, {0, 3}, {1, 3}, {2, 3}}

// tet1 is the centroid; tet4, of degree 2; tetConical, the conical product of 4 × 4 × 4 Gauss points, of degree 5.
var tet1 = []gaussPoint{{0.25, 0.25, 1.0 / 6, 0.25}}
var tet4 = func() []gaussPoint {
	a, b := 0.5854101966249685, 0.1381966011250105
	return []gaussPoint{{b, b, 1.0 / 24, b}, {a, b, 1.0 / 24, b}, {b, a, 1.0 / 24, b}, {b, b, 1.0 / 24, a}}
}()
var tetConical = func() []gaussPoint {
	x := []float64{-0.8611363115940526, -0.3399810435848563, 0.3399810435848563, 0.8611363115940526}
	w := []float64{0.3478548451374538, 0.6521451548625461, 0.6521451548625461, 0.3478548451374538}
	var out []gaussPoint
	for i := range x {
		for j := range x {
			for k := range x {
				u, v, t := (1+x[i])/2, (1+x[j])/2, (1+x[k])/2
				out = append(out, gaussPoint{u, v * (1 - u), w[i] * w[j] * w[k] / 8 * (1 - u) * (1 - u) * (1 - v), t * (1 - u) * (1 - v)})
			}
		}
	}
	return out
}()

// hexPoints are the n × n × n Gauss points of the cube.
func hexPoints(x, w []float64) []gaussPoint {
	var out []gaussPoint
	for k := range x {
		for _, g := range product(x, w) {
			out = append(out, gaussPoint{g.xi, g.eta, g.w * w[k], x[k]})
		}
	}
	return out
}

// wedgePoints are the points of a triangle by those of a line.
func wedgePoints(tri []gaussPoint, x, w []float64) []gaussPoint {
	var out []gaussPoint
	for k := range x {
		for _, g := range tri {
			out = append(out, gaussPoint{g.xi, g.eta, g.w * w[k], x[k]})
		}
	}
	return out
}

// pyramidPoints are, at heights ζ = 1 − r with weights w (of ∫r²·f dr from 0 to 1), the points of a square shrunk by r.
func pyramidPoints(r, w []float64, square []gaussPoint) []gaussPoint {
	var out []gaussPoint
	for k := range r {
		for _, g := range square {
			out = append(out, gaussPoint{g.xi * r[k], g.eta * r[k], g.w * w[k], 1 - r[k]})
		}
	}
	return out
}

// pyra8 has the two heights of Gauss–Jacobi for the weight r², the roots of r² − 4/3·r + 2/5: 2 × 2 × 2 points, exact for the gradients of a
// pyramid with a parallelogram for a base.
var pyra8 = func() []gaussPoint {
	d := math.Sqrt(8.0/45) / 2
	a, b := 2.0/3-d, 2.0/3+d
	wb := (1.0/4 - a/3) / (b - a)
	return pyramidPoints([]float64{a, b}, []float64{1.0/3 - wb, wb}, quad4)
}()

// pyra27 has three heights of Gauss–Legendre, the r² in their weights.
var pyra27 = func() []gaussPoint {
	var r, w []float64
	for i, x := range line3x {
		r = append(r, (1+x)/2)
		w = append(w, line3w[i]/2*r[i]*r[i])
	}
	return pyramidPoints(r, w, quad9)
}()

var solid3Types = func() map[string]*solid3Type {
	tet := [][3]float64{{0, 0, 0}, {1, 0, 0}, {0, 1, 0}, {0, 0, 1}}
	var faces4, faces10 [][]int
	middle := func(a, b int) int {
		for k, e := range tet10Edges {
			if (e[0] == a && e[1] == b) || (e[0] == b && e[1] == a) {
				return 4 + k
			}
		}
		panic("fem: TETRA10 edge") // constant data
	}
	for _, f := range tetFaces {
		faces4 = append(faces4, f[:])
		faces10 = append(faces10, []int{f[0], f[1], f[2], middle(f[0], f[1]), middle(f[1], f[2]), middle(f[2], f[0])})
	}
	tet10 := append([][3]float64{}, tet...)
	for _, e := range tet10Edges {
		var c [3]float64
		for d := range 3 {
			c[d] = (tet[e[0]][d] + tet[e[1]][d]) / 2
		}
		tet10 = append(tet10, c)
	}
	hex := [][3]float64{{-1, -1, -1}, {1, -1, -1}, {1, 1, -1}, {-1, 1, -1}, {-1, -1, 1}, {1, -1, 1}, {1, 1, 1}, {-1, 1, 1}}
	wedge := [][3]float64{{0, 0, -1}, {1, 0, -1}, {0, 1, -1}, {0, 0, 1}, {1, 0, 1}, {0, 1, 1}}
	pyra := [][3]float64{{-1, -1, 0}, {1, -1, 0}, {1, 1, 0}, {-1, 1, 0}, {0, 0, 1}}
	ones := []float64{1, 1}
	return map[string]*solid3Type{
		"TETRA4":  {xi: tet, faces: faces4, stiff: tet1, mass: tet4, vol: 1.0 / 6},
		"TETRA10": {xi: tet10, faces: faces10, stiff: tet4, mass: tetConical, vol: 1.0 / 6},
		"HEXA8": {xi: hex, faces: [][]int{{0, 3, 2, 1}, {4, 5, 6, 7}, {0, 1, 5, 4}, {1, 2, 6, 5}, {2, 3, 7, 6}, {3, 0, 4, 7}},
			stiff: hexPoints(line2, ones), mass: hexPoints(line3x, line3w), vol: 8, dilate: true},
		"WEDGE6": {xi: wedge, faces: [][]int{{0, 2, 1}, {3, 4, 5}, {0, 1, 4, 3}, {1, 2, 5, 4}, {2, 0, 3, 5}},
			stiff: wedgePoints(tri3, line2, ones), mass: wedgePoints(tri6, line3x, line3w), vol: 1, dilate: true},
		"PYRA5": {xi: pyra, faces: [][]int{{0, 3, 2, 1}, {0, 1, 4}, {1, 2, 4}, {2, 3, 4}, {3, 0, 4}},
			stiff: pyra8, mass: pyra27, vol: 4.0 / 3, dilate: true},
	}
}()

// shape3 gives the shape functions of an element of the 3D continuum and their natural derivatives.
func (t *elemType) shape3(x, y, z float64) (n []float64, d []vec3) {
	n, d = make([]float64, t.nodes), make([]vec3, t.nodes)
	switch t.name {
	case "HEXA8":
		for i, c := range solid3Types["HEXA8"].xi {
			a, b, e := 1+c[0]*x, 1+c[1]*y, 1+c[2]*z
			n[i] = a * b * e / 8
			d[i] = vec3{c[0] * b * e / 8, a * c[1] * e / 8, a * b * c[2] / 8}
		}
	case "WEDGE6":
		l := [3]float64{1 - x - y, x, y}
		dl := [3]vec3{{-1, -1, 0}, {1, 0, 0}, {0, 1, 0}}
		for i := range 6 {
			s := float64(2*(i/3) - 1)
			h := (1 + s*z) / 2
			n[i], d[i] = l[i%3]*h, dl[i%3].scale(h).add(vec3{0, 0, l[i%3] * s / 2})
		}
	case "PYRA5":
		r := 1 - z
		p, q := 0.0, 0.0 // ξ/r and η/r: on the axis 0, also at the apex
		if r > 1e-12 {
			p, q = x/r, y/r
		}
		for i, c := range solid3Types["PYRA5"].xi[:4] { // (r + ξᵢ·ξ)·(r + ηᵢ·η)/(4·r)
			a, b := 1+c[0]*p, 1+c[1]*q
			n[i] = r * a * b / 4
			d[i] = vec3{c[0] * b / 4, a * c[1] / 4, (c[0]*c[1]*p*q - 1) / 4}
		}
		n[4], d[4] = z, vec3{0, 0, 1}
	default:
		l := [4]float64{1 - x - y - z, x, y, z}
		dl := [4]vec3{{-1, -1, -1}, {1, 0, 0}, {0, 1, 0}, {0, 0, 1}}
		if t.name == "TETRA4" {
			copy(n, l[:])
			copy(d, dl[:])
			break
		}
		for i := range 4 {
			n[i], d[i] = l[i]*(2*l[i]-1), dl[i].scale(4*l[i]-1)
		}
		for k, e := range tet10Edges {
			a, b := e[0], e[1]
			n[4+k], d[4+k] = 4*l[a]*l[b], dl[b].scale(4*l[a]).add(dl[a].scale(4*l[b]))
		}
	}
	return n, d
}

// at3 gives the shape functions at a point, their gradients and the Jacobian (the volume per unit natural volume).
func (m *Model) at3(el *element, g gaussPoint) (n []float64, grad []vec3, det float64) {
	n, d := el.typ.shape3(g.xi, g.eta, g.zeta)
	var j mat3 // ∂x_c/∂ξ_r
	for i, k := range el.nodes {
		x := m.Nodes[k]
		for r := range 3 {
			for c := range 3 {
				j[r][c] += d[i][r] * x[c]
			}
		}
	}
	r0, r1, r2 := vec3(j[0]), vec3(j[1]), vec3(j[2])
	c0, c1, c2 := r1.cross(r2), r2.cross(r0), r0.cross(r1)
	det = r0.dot(c0)
	grad = make([]vec3, len(n))
	if det == 0 {
		return n, grad, 0
	}
	// J⁻¹ has the columns (r1 × r2, r2 × r0, r0 × r1)/det: ∇Nᵢ = J⁻¹·∂Nᵢ/∂ξ
	for i, v := range d {
		grad[i] = c0.scale(v[0] / det).add(c1.scale(v[1] / det)).add(c2.scale(v[2] / det))
	}
	return n, grad, det
}

func checkSolid3(m *Model, el *element) string {
	size := 0.0
	for _, k := range el.nodes {
		for _, j := range el.nodes {
			size = math.Max(size, m.Nodes[k].sub(m.Nodes[j]).norm())
		}
	}
	t := solid3Types[el.typ.name]
	points := append([]gaussPoint{}, t.stiff...)
	for _, c := range t.xi {
		points = append(points, gaussPoint{c[0], c[1], 0, c[2]})
	}
	for _, g := range points {
		_, _, det := m.at3(el, g)
		det *= t.vol
		if !(det > 1e-9*size*size*size) {
			switch el.typ.name {
			case "TETRA4":
				return fmt.Sprintf("its volume is not positive (%.3g): node 3 must be on the side of the face 0 1 2 from which "+
					"0 1 2 are counter-clockwise, or the element is flat", det)
			case "WEDGE6":
				return fmt.Sprintf("its Jacobian is not positive (%.3g): 3 4 5 must be over 0 1 2, on the side from which 0 1 2 "+
					"are counter-clockwise, or the element is too distorted", det)
			case "PYRA5":
				return fmt.Sprintf("its Jacobian is not positive (%.3g): its apex, node 4, must be on the side of its base 0 1 2 3 from which "+
					"they are counter-clockwise, or the element is flat or too distorted", det)
			case "TETRA10":
				return fmt.Sprintf("its Jacobian is not positive (%.3g): node 3 must be on the side of the face 0 1 2 from which "+
					"0 1 2 are counter-clockwise, the middle nodes near the middle of the edges 0-1, 1-2, 2-0, 0-3, 1-3, 2-3", det)
			}
			return fmt.Sprintf("its Jacobian is not positive (%.3g): 4 5 6 7 must be over 0 1 2 3, on the side from which 0 1 2 3 "+
				"are counter-clockwise, or the element is too distorted", det)
		}
	}
	return ""
}

// elasticity3 is D of the isotropic material, in the order xx, yy, zz, xy, yz, xz (engineering shear strains).
func elasticity3(e, nu float64) [6][6]float64 {
	c := e / ((1 + nu) * (1 - 2*nu))
	g := e / (2 * (1 + nu))
	var d [6][6]float64
	for i := range 3 {
		for j := range 3 {
			d[i][j] = c * nu
		}
		d[i][i] = c * (1 - nu)
		d[3+i][3+i] = g
	}
	return d
}

// solidB3 is the strain of each degree of freedom: B[strain][3·node + direction].
func solidB3(grad []vec3) [6][]float64 {
	var b [6][]float64
	for r := range b {
		b[r] = make([]float64, 3*len(grad))
	}
	for i, g := range grad {
		c := 3 * i
		b[0][c], b[1][c+1], b[2][c+2] = g[0], g[1], g[2]
		b[3][c], b[3][c+1] = g[1], g[0]
		b[4][c+1], b[4][c+2] = g[2], g[1]
		b[5][c], b[5][c+2] = g[2], g[0]
	}
	return b
}

func (m *Model) solid3Piece(el *element) *piece {
	nn := el.typ.nodes
	t := solid3Types[el.typ.name]
	if !m.structural() {
		p := newPiece(nn)
		copy(p.dofs, el.nodes)
		for _, g := range t.stiff {
			_, grad, det := m.at3(el, g)
			for i := range grad {
				for j := range grad {
					p.k[i*nn+j] += el.mat.K * det * g.w * grad[i].dot(grad[j])
				}
			}
		}
		for _, g := range t.stiff {
			n, _, det := m.at3(el, g)
			for i := range n {
				p.f[i] += el.loads.qv * n[i] * det * g.w
			}
		}
		return p
	}
	nd := 3 * nn
	p := newPiece(nd)
	for i, k := range el.nodes {
		for d := range 3 {
			p.dofs[3*i+d] = 6*k + d
		}
	}
	if el.typ.name == "HEXA8" && !el.compatible { // with its incompatible modes (enhanced.go)
		e := m.newSolid(el)
		e.linear, e.law = true, nil
		zero := make([]float64, nd)
		for i := range nd {
			e.dofs[i] = i
		}
		for i, f := range e.eval(zero, 1, p.k, false) {
			p.f[i] -= f // the free thermal strain
		}
		for _, g := range t.stiff {
			n, _, det := m.at3(el, g)
			for i := range nn {
				for k := range 3 {
					p.f[3*i+k] += el.loads.body[k] * n[i] * det * g.w
				}
			}
		}
		return p
	}
	d := elasticity3(el.mat.E, el.mat.Nu)
	db := make([][]float64, 6)
	for _, g := range t.stiff {
		n, grad, det := m.at3(el, g)
		w := det * g.w
		b := solidB3(grad)
		for r := range 6 {
			db[r] = make([]float64, nd)
			for c := range nd {
				for s := range 6 {
					db[r][c] += d[r][s] * b[s][c]
				}
			}
		}
		for i := range nd {
			for j := range nd {
				v := 0.0
				for r := range 6 {
					v += b[r][i] * db[r][j]
				}
				p.k[i*nd+j] += w * v
			}
		}
		// the free thermal strain α·ΔT, and the body force
		if e0 := m.initialStrain(el, n); e0 != 0 {
			for i := range nd {
				p.f[i] += w * e0 * (db[0][i] + db[1][i] + db[2][i])
			}
		}
		for i := range nn {
			for k := range 3 {
				p.f[3*i+k] += el.loads.body[k] * n[i] * w
			}
		}
	}
	return p
}

// solid3Mass is its consistent mass, ∫ρ·NᵢNⱼ in each direction (lumped: the diagonal scaled to the whole mass). per: 3
// for the displacements, 1 for a capacity (rho is then ρc).
func (m *Model) solid3Mass(el *element, rho float64, per int) *piece {
	nn := el.typ.nodes
	p := newPiece(nn * per)
	for i, k := range el.nodes {
		for d := range per {
			p.dofs[per*i+d] = k
			if per == 3 {
				p.dofs[per*i+d] = 6*k + d
			}
		}
	}
	total := 0.0
	for _, g := range solid3Types[el.typ.name].mass {
		n, _, det := m.at3(el, g)
		w := rho * det * g.w
		total += w
		for i := range nn {
			for j := range nn {
				for d := range per {
					p.k[(per*i+d)*p.n+per*j+d] += w * n[i] * n[j]
				}
			}
		}
	}
	if m.dyn.lumped {
		p.lump(per, total)
	}
	return p
}

var stressNames3 = []string{"sxx", "syy", "szz", "sxy", "syz", "sxz", "vonMises", "exx", "eyy", "ezz", "gxy", "gyz", "gxz"}

// solidNames are the results of the continuum at its points.
func (m *Model) solidNames() []string {
	switch {
	case !m.structural() && m.Dim == 3:
		return []string{"qx", "qy", "qz"}
	case !m.structural():
		return []string{"qx", "qy"}
	case m.Dim == 3:
		return stressNames3
	case m.axisymmetric():
		return stressNamesAxis
	}
	return stressNames
}

func vonMises3(s []float64) float64 {
	return math.Sqrt(math.Max(0, (sq(s[0]-s[1])+sq(s[1]-s[2])+sq(s[2]-s[0]))/2+3*(sq(s[3])+sq(s[4])+sq(s[5]))))
}

// solid3Values are its results at a point (solidNames).
func (s *system) solid3Values(el *element, g gaussPoint) []float64 {
	m := s.m
	n, grad, _ := m.at3(el, g)
	if !m.structural() {
		var q vec3
		for i, k := range el.nodes {
			q = q.add(grad[i].scale(s.u[k]))
		}
		return []float64{-el.mat.K * q[0], -el.mat.K * q[1], -el.mat.K * q[2]}
	}
	if el.typ.name == "HEXA8" && !el.compatible {
		x := s.brick(el)
		for q, p := range el.typ.stiffnessPoints() {
			if p == g {
				return x.values(q, false, 1)
			}
		}
	}
	b := solidB3(grad)
	var e [6]float64
	for i, k := range el.nodes {
		for d := range 3 {
			u := s.u[6*k+d]
			for r := range 6 {
				e[r] += b[r][3*i+d] * u
			}
		}
	}
	d := elasticity3(el.mat.E, el.mat.Nu)
	a := m.initialStrain(el, n)
	mech := e
	for r := range 3 {
		mech[r] -= a
	}
	st := make([]float64, 6)
	for r := range 6 {
		for c := range 6 {
			st[r] += d[r][c] * mech[c]
		}
	}
	return append(append(st, vonMises3(st)), e[:]...)
}

// faceType is the surface element of a face of the 3D continuum: a triangle of 3 or 6 nodes or a quadrilateral.
func faceType(nodes int) *elemType {
	switch nodes {
	case 6:
		return elemTypes["TR06"]
	case 4:
		return elemTypes["QU04"]
	}
	return elemTypes["TR03"]
}

// faceCorners is the number of corners of a face (3 or 4) or of a side of the 2D continuum (2).
func faceCorners(x edge) int {
	if !x.face {
		return 2
	}
	return faceType(len(x.nodes)).corners
}

// facePoint is a point of a face: its shape functions, their natural derivatives and the normal x,ξ × x,η (outward, of
// the length of the area per unit natural area).
func facePoint(x []vec3, ft *elemType, g gaussPoint) (n, dx, dy []float64, tx, ty, normal vec3) {
	n, dx, dy = ft.shape(g.xi, g.eta)
	for i, p := range x {
		tx, ty = tx.add(p.scale(dx[i])), ty.add(p.scale(dy[i]))
	}
	return n, dx, dy, tx, ty, tx.cross(ty)
}

// facePiece integrates a load on a free face of the 3D continuum: a pressure (p, towards the inside, pn at the nodes
// added), a force per unit area (q), a flux and a convection (its consistent matrix ∫h·NᵢNⱼ).
func (m *Model) facePiece(x edgeLoad) *piece {
	nn := len(x.nodes)
	ft := faceType(nn)
	pos := make([]vec3, nn)
	for i, k := range x.nodes {
		pos[i] = m.Nodes[k]
	}
	per := 1
	if m.structural() {
		per = 3
	}
	p := newPiece(per * nn)
	for i, k := range x.nodes {
		for d := range per {
			p.dofs[per*i+d] = k
			if per == 3 {
				p.dofs[per*i+d] = 6*k + d
			}
		}
	}
	for _, g := range ft.massPoints() {
		n, _, _, _, _, normal := facePoint(pos, ft, g)
		area := normal.norm() * g.w
		if per == 1 {
			for i := range nn {
				p.f[i] += x.flux * n[i] * area
				if x.conv != nil {
					h := x.conv.h
					p.f[i] += h * x.conv.tInf * n[i] * area
					for j := range nn {
						p.k[i*nn+j] += h * n[i] * n[j] * area
					}
				}
			}
			continue
		}
		pr := x.p
		for i := range x.pn {
			pr += n[i] * x.pn[i]
		}
		f := x.q.scale(area).sub(normal.scale(pr * g.w))
		for i := range nn {
			for d := range 3 {
				p.f[3*i+d] += n[i] * f[d]
			}
		}
	}
	return p
}

// freeFaces are the faces of the 3D continuum that belong to one element only, seen from outside.
func (m *Model) freeFaces() []edge {
	count := map[[4]int]int{}
	var all []edge
	key := func(n []int) [4]int {
		c := append([]int{}, n[:faceType(len(n)).corners]...)
		sort.Ints(c)
		k := [4]int{-1, -1, -1, -1}
		copy(k[:], c)
		return k
	}
	for k, el := range m.elems {
		t := solid3Types[el.typ.name]
		if t == nil {
			continue
		}
		for _, f := range t.faces {
			n := make([]int, len(f))
			for i, c := range f {
				n[i] = el.nodes[c]
			}
			all = append(all, edge{elem: k, nodes: n, face: true})
			count[key(n)]++
		}
	}
	free := all[:0]
	for _, x := range all {
		if count[key(x.nodes)] == 1 {
			free = append(free, x)
		}
	}
	return free
}

// faceTriangles cuts a face into triangles, by the positions of its nodes in it, seen from outside counter-clockwise.
func faceTriangles(nodes int) [][3]int {
	switch nodes {
	case 6:
		return [][3]int{{0, 3, 5}, {3, 1, 4}, {5, 4, 2}, {3, 4, 5}}
	case 4:
		return [][3]int{{0, 1, 2}, {0, 2, 3}}
	}
	return [][3]int{{0, 1, 2}}
}

// edgesOfPart tells which edges of a triangle of faceTriangles are (pieces of) edges of the face, as viewerMesh.part.
func edgesOfPart(nodes int, t [3]int) (edges byte) {
	for i := range 3 {
		a, b := min(t[i], t[(i+1)%3]), max(t[i], t[(i+1)%3])
		side := true
		switch nodes {
		case 6: // the node 3+i is in the middle of the side i, i+1
			side = a < 3 && b >= 3 && (a == b-3 || a == (b-2)%3)
		case 4:
			side = b-a != 2
		}
		if side {
			edges |= 1 << i
		}
	}
	return edges
}
