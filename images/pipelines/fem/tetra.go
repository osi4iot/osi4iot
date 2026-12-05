package fem

import (
	"fmt"
	"math"
)

// TETRA4: the linear tetrahedron of 4 nodes, the 3D continuum (fem/FORMAT.md §4.1). Its strains and gradients are
// constant: its stresses and fluxes are those of its centroid. Its nodes have only displacements (or a temperature);
// bars and shells joined to it at a node are hinged there.

// tetFaces are its faces, each seen from outside counter-clockwise (when the element has a positive volume); the
// face k is the one opposite node k.
var tetFaces = [4][3]int{{1, 2, 3}, {0, 3, 2}, {0, 1, 3}, {0, 2, 1}}

// tet1 is its point of stiffness and results: the centroid (xi, eta stand for the first two natural coordinates).
var tet1 = []gaussPoint{{0.25, 0.25, 1.0 / 6}}

// tetGeometry is its volume and the gradients of its shape functions.
func (m *Model) tetGeometry(el *element) (vol float64, grad [4]vec3) {
	x := [4]vec3{}
	for i, n := range el.nodes {
		x[i] = m.Nodes[n]
	}
	a, b, c := x[1].sub(x[0]), x[2].sub(x[0]), x[3].sub(x[0])
	det := a.dot(b.cross(c))
	vol = det / 6
	if det == 0 {
		return 0, grad
	}
	// the rows of the inverse of [a b c] (as columns) are the gradients of nodes 1, 2, 3
	grad[1] = b.cross(c).scale(1 / det)
	grad[2] = c.cross(a).scale(1 / det)
	grad[3] = a.cross(b).scale(1 / det)
	grad[0] = grad[1].add(grad[2]).add(grad[3]).scale(-1)
	return vol, grad
}

func checkTetra(m *Model, el *element) string {
	vol, _ := m.tetGeometry(el)
	size := 0.0
	for _, k := range el.nodes {
		for _, j := range el.nodes {
			size = math.Max(size, m.Nodes[k].sub(m.Nodes[j]).norm())
		}
	}
	if !(vol > 1e-9*size*size*size) {
		return fmt.Sprintf("its volume is not positive (%.3g): node 3 must be on the side of the face 0 1 2 from which "+
			"0 1 2 are counter-clockwise, or the element is flat", vol)
	}
	return ""
}

// elasticity3 is D of the isotropic material, in the order xx, yy, zz, xy, yz, xz (engineering shear strains).
func elasticity3(e, nu float64) [6][6]float64 {
	c := e / ((1 + nu) * (1 - 2*nu))
	g := e / (2 * (1 + nu))
	var d [6][6]float64
	for i := 0; i < 3; i++ {
		for j := 0; j < 3; j++ {
			d[i][j] = c * nu
		}
		d[i][i] = c * (1 - nu)
		d[3+i][3+i] = g
	}
	return d
}

// tetB is the strain of each degree of freedom: B[strain][3·node + direction].
func tetB(grad [4]vec3) (b [6][12]float64) {
	for i, g := range grad {
		c := 3 * i
		b[0][c], b[1][c+1], b[2][c+2] = g[0], g[1], g[2]
		b[3][c], b[3][c+1] = g[1], g[0]
		b[4][c+1], b[4][c+2] = g[2], g[1]
		b[5][c], b[5][c+2] = g[2], g[0]
	}
	return b
}

var tetCentre = []float64{0.25, 0.25, 0.25, 0.25}

func (m *Model) tetraPiece(el *element) *piece {
	vol, grad := m.tetGeometry(el)
	if !m.structural() {
		p := newPiece(4)
		copy(p.dofs, el.nodes)
		for i := range grad {
			for j := range grad {
				p.k[i*4+j] += el.mat.K * vol * grad[i].dot(grad[j])
			}
			p.f[i] += el.loads.qv * vol / 4
		}
		return p
	}
	p := newPiece(12)
	for i, k := range el.nodes {
		for d := 0; d < 3; d++ {
			p.dofs[3*i+d] = 6*k + d
		}
	}
	d := elasticity3(el.mat.E, el.mat.Nu)
	b := tetB(grad)
	var db [6][12]float64
	for r := 0; r < 6; r++ {
		for c := 0; c < 12; c++ {
			for s := 0; s < 6; s++ {
				db[r][c] += d[r][s] * b[s][c]
			}
		}
	}
	for i := 0; i < 12; i++ {
		for j := 0; j < 12; j++ {
			v := 0.0
			for r := 0; r < 6; r++ {
				v += b[r][i] * db[r][j]
			}
			p.k[i*12+j] = vol * v
		}
	}
	// the free thermal strain α·ΔT, and the body force, a quarter at each node
	if e0 := m.initialStrain(el, tetCentre); e0 != 0 {
		for i := 0; i < 12; i++ {
			p.f[i] += vol * e0 * (db[0][i] + db[1][i] + db[2][i])
		}
	}
	for i := 0; i < 4; i++ {
		for k := 0; k < 3; k++ {
			p.f[3*i+k] += el.loads.body[k] * vol / 4
		}
	}
	return p
}

// tetraMass is its consistent mass, ρV/20·(1 + δij) in each direction (lumped: a quarter at each node). per: 3 for the
// displacements, 1 for a capacity (rho is then ρc).
func (m *Model) tetraMass(el *element, rho float64, per int) *piece {
	vol, _ := m.tetGeometry(el)
	p := newPiece(4 * per)
	for i, k := range el.nodes {
		for d := 0; d < per; d++ {
			p.dofs[per*i+d] = k
			if per == 3 {
				p.dofs[per*i+d] = 6*k + d
			}
		}
	}
	for i := 0; i < 4; i++ {
		for j := 0; j < 4; j++ {
			v := rho * vol / 20
			if i == j {
				v *= 2
			}
			for d := 0; d < per; d++ {
				p.k[(per*i+d)*p.n+per*j+d] = v
			}
		}
	}
	if m.dyn.lumped {
		p.lump(per, rho*vol)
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
	}
	return stressNames
}

func vonMises3(s []float64) float64 {
	return math.Sqrt(math.Max(0, (sq(s[0]-s[1])+sq(s[1]-s[2])+sq(s[2]-s[0]))/2+3*(sq(s[3])+sq(s[4])+sq(s[5]))))
}

// tetraValues are its results (solidNames), constant in it.
func (s *system) tetraValues(el *element) []float64 {
	m := s.m
	_, grad := m.tetGeometry(el)
	if !m.structural() {
		var g vec3
		for i, k := range el.nodes {
			g = g.add(grad[i].scale(s.u[k]))
		}
		return []float64{-el.mat.K * g[0], -el.mat.K * g[1], -el.mat.K * g[2]}
	}
	b := tetB(grad)
	var e [6]float64
	for i, k := range el.nodes {
		for d := 0; d < 3; d++ {
			u := s.u[6*k+d]
			for r := 0; r < 6; r++ {
				e[r] += b[r][3*i+d] * u
			}
		}
	}
	d := elasticity3(el.mat.E, el.mat.Nu)
	a := m.initialStrain(el, tetCentre)
	mech := e
	for r := 0; r < 3; r++ {
		mech[r] -= a
	}
	st := make([]float64, 6)
	for r := 0; r < 6; r++ {
		for c := 0; c < 6; c++ {
			st[r] += d[r][c] * mech[c]
		}
	}
	return append(append(st, vonMises3(st)), e[:]...)
}

// facePiece integrates a load on a free face of a tetrahedron: a pressure (p, towards the inside), a force per unit
// area (q), a flux and a convection. Exact for the linear functions of the face: each node takes a third, and the
// convection the consistent matrix, A/12·(1 + δij).
func (m *Model) facePiece(x edgeLoad) *piece {
	a, b, c := m.Nodes[x.nodes[0]], m.Nodes[x.nodes[1]], m.Nodes[x.nodes[2]]
	n := b.sub(a).cross(c.sub(a))
	area := n.norm() / 2
	if !m.structural() {
		p := newPiece(3)
		copy(p.dofs, x.nodes)
		for i := 0; i < 3; i++ {
			p.f[i] += x.flux * area / 3
			if x.conv != nil {
				h := x.conv.h
				p.f[i] += h * x.conv.tInf * area / 3
				for j := 0; j < 3; j++ {
					v := h * area / 12
					if i == j {
						v *= 2
					}
					p.k[i*3+j] += v
				}
			}
		}
		return p
	}
	p := newPiece(9)
	f := x.q.scale(area).sub(n.scale(x.p / 2)) // (|n| is twice the area)
	for i, k := range x.nodes {
		// a pressure linear over the face: ∫Nᵢ·p = A/12·(2pᵢ + pⱼ + pₖ)
		g := f.scale(1.0 / 3)
		if x.pn != nil {
			sum := x.pn[0] + x.pn[1] + x.pn[2]
			g = g.sub(n.scale((sum + x.pn[i]) / 24))
		}
		for d := 0; d < 3; d++ {
			p.dofs[3*i+d] = 6*k + d
			p.f[3*i+d] = g[d]
		}
	}
	return p
}

// freeFaces are the faces of the tetrahedra that belong to one only, seen from outside.
func (m *Model) freeFaces() []edge {
	count := map[[3]int]int{}
	var all []edge
	key := func(n []int) [3]int {
		a, b, c := n[0], n[1], n[2]
		if a > b {
			a, b = b, a
		}
		if b > c {
			b, c = c, b
		}
		if a > b {
			a, b = b, a
		}
		return [3]int{a, b, c}
	}
	for k, el := range m.elems {
		if el.typ.name != "TETRA4" {
			continue
		}
		for _, f := range tetFaces {
			n := []int{el.nodes[f[0]], el.nodes[f[1]], el.nodes[f[2]]}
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
