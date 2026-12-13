package fem

import (
	"fmt"
	"math"

	"gonum.org/v1/gonum/mat"
)

// gaussPoint is a point of integration: its natural coordinates (zeta, the third, in the 3D continuum) and weight.
type gaussPoint struct{ xi, eta, w, zeta float64 }

var line2 = []float64{-1 / math.Sqrt(3), 1 / math.Sqrt(3)}
var line3x = []float64{-math.Sqrt(0.6), 0, math.Sqrt(0.6)}
var line3w = []float64{5.0 / 9, 8.0 / 9, 5.0 / 9}

var tri1 = []gaussPoint{{1.0 / 3, 1.0 / 3, 0.5, 0}}
var tri3 = []gaussPoint{{1.0 / 6, 1.0 / 6, 1.0 / 6, 0}, {2.0 / 3, 1.0 / 6, 1.0 / 6, 0}, {1.0 / 6, 2.0 / 3, 1.0 / 6, 0}}
var quad4 = product(line2, []float64{1, 1})
var quad9 = product(line3x, line3w)

func product(x, w []float64) []gaussPoint {
	var out []gaussPoint
	for j := range x {
		for i := range x {
			out = append(out, gaussPoint{x[i], x[j], w[i] * w[j], 0})
		}
	}
	return out
}

// stiffnessPoints is the quadrature of the stiffness, where stresses are given.
func (t *elemType) stiffnessPoints() []gaussPoint {
	switch t.name {
	case "TR03":
		return tri1
	case "TR06":
		return tri3
	case "QU04":
		return quad4
	}
	if t3 := solid3Types[t.name]; t3 != nil {
		return t3.stiff
	}
	return quad9
}

// loadPoints integrates the body loads, which need a higher degree in triangles.
func (t *elemType) loadPoints() []gaussPoint {
	if t.corners == 3 {
		return tri3
	}
	return t.stiffnessPoints()
}

// corner coordinates of the quadrilaterals, then mid-sides and centre.
var quadXi = [9][2]float64{{-1, -1}, {1, -1}, {1, 1}, {-1, 1}, {0, -1}, {1, 0}, {0, 1}, {-1, 0}, {0, 0}}
var triXi = [6][2]float64{{0, 0}, {1, 0}, {0, 1}, {0.5, 0}, {0.5, 0.5}, {0, 0.5}}

func (t *elemType) natural(i int) (xi, eta float64) {
	if t.corners == 3 {
		return triXi[i][0], triXi[i][1]
	}
	return quadXi[i][0], quadXi[i][1]
}

// shape gives the shape functions and their natural derivatives.
func (t *elemType) shape(x, y float64) (n, dx, dy []float64) {
	n, dx, dy = make([]float64, t.nodes), make([]float64, t.nodes), make([]float64, t.nodes)
	set := func(i int, v, a, b float64) { n[i], dx[i], dy[i] = v, a, b }
	switch t.name {
	case "TR03":
		set(0, 1-x-y, -1, -1)
		set(1, x, 1, 0)
		set(2, y, 0, 1)
	case "TR06":
		l := 1 - x - y
		set(0, l*(2*l-1), 1-4*l, 1-4*l)
		set(1, x*(2*x-1), 4*x-1, 0)
		set(2, y*(2*y-1), 0, 4*y-1)
		set(3, 4*l*x, 4*(l-x), -4*x)
		set(4, 4*x*y, 4*y, 4*x)
		set(5, 4*y*l, -4*y, 4*(l-y))
	case "QU04":
		for i := range n {
			a, b := quadXi[i][0], quadXi[i][1]
			set(i, (1+a*x)*(1+b*y)/4, a*(1+b*y)/4, b*(1+a*x)/4)
		}
	case "QU08":
		for i := range n {
			a, b := quadXi[i][0], quadXi[i][1]
			switch {
			case i < 4:
				set(i, (1+a*x)*(1+b*y)*(a*x+b*y-1)/4, a*(1+b*y)*(2*a*x+b*y)/4, b*(1+a*x)*(a*x+2*b*y)/4)
			case a == 0:
				set(i, (1-x*x)*(1+b*y)/2, -x*(1+b*y), b*(1-x*x)/2)
			default:
				set(i, (1+a*x)*(1-y*y)/2, a*(1-y*y)/2, -y*(1+a*x))
			}
		}
	case "QU09":
		lag := func(a, x float64) (float64, float64) {
			if a == 0 {
				return 1 - x*x, -2 * x
			}
			return x * (x + a) / 2, x + a/2
		}
		for i := range n {
			fx, gx := lag(quadXi[i][0], x)
			fy, gy := lag(quadXi[i][1], y)
			set(i, fx*fy, gx*fy, fx*gy)
		}
	}
	return n, dx, dy
}

// at gives the shape functions, their global derivatives and the Jacobian.
func (m *Model) at(el *element, xi, eta float64) (n, dx, dy []float64, det float64) {
	n, a, b := el.typ.shape(xi, eta)
	var j11, j12, j21, j22 float64
	for i, k := range el.nodes {
		p := m.Nodes[k]
		j11 += a[i] * p[0]
		j12 += a[i] * p[1]
		j21 += b[i] * p[0]
		j22 += b[i] * p[1]
	}
	det = j11*j22 - j12*j21
	dx, dy = make([]float64, len(n)), make([]float64, len(n))
	for i := range n {
		dx[i] = (j22*a[i] - j12*b[i]) / det
		dy[i] = (j11*b[i] - j21*a[i]) / det
	}
	return n, dx, dy, det
}

func checkJacobian(m *Model, el *element) string {
	points := append([]gaussPoint{}, el.typ.stiffnessPoints()...)
	points = append(points, el.typ.loadPoints()...)
	size := 0.0
	for _, k := range el.nodes {
		size = math.Max(size, m.Nodes[k].sub(m.Nodes[el.nodes[0]]).norm())
	}
	for _, g := range points {
		_, _, _, det := m.at(el, g.xi, g.eta)
		if !(det > 1e-10*size*size) {
			return fmt.Sprintf("its Jacobian is not positive (%.3g): nodes in clockwise order, or a distorted element", det)
		}
	}
	return ""
}

// elasticity returns D and the in-plane initial strain of a unit α·ΔT.
func (m *Model) elasticity(el *element) (d [3][3]float64, thermal float64) {
	e, nu := el.mat.E, el.mat.Nu
	g := e / (2 * (1 + nu))
	if m.planeType == "planeStrain" {
		c := e / ((1 + nu) * (1 - 2*nu))
		return [3][3]float64{{c * (1 - nu), c * nu, 0}, {c * nu, c * (1 - nu), 0}, {0, 0, g}}, 1 + nu
	}
	c := e / (1 - nu*nu)
	return [3][3]float64{{c, c * nu, 0}, {c * nu, c, 0}, {0, 0, g}}, 1
}

// initialStrain is α·ΔT at a point.
func (m *Model) initialStrain(el *element, n []float64) float64 {
	dT := 0.0
	for i, k := range el.nodes {
		dT += n[i] * m.dT[k]
	}
	if dT == 0 {
		return 0
	}
	return el.mat.Alpha * dT
}

func (m *Model) solidPiece(el *element) *piece {
	if el.typ.dim == 3 {
		return m.solid3Piece(el)
	}
	nn := el.typ.nodes
	if !m.structural() {
		p := newPiece(nn)
		copy(p.dofs, el.nodes)
		for _, g := range el.typ.stiffnessPoints() {
			n, dx, dy, det := m.at(el, g.xi, g.eta)
			c := el.mat.K * el.sec.T * det * g.w * m.turnAt(el.nodes, n)
			for i := range dx {
				for j := range dx {
					p.k[i*nn+j] += c * (dx[i]*dx[j] + dy[i]*dy[j])
				}
			}
		}
		for _, g := range el.typ.loadPoints() {
			n, _, _, det := m.at(el, g.xi, g.eta)
			det *= m.turnAt(el.nodes, n)
			for i := range n {
				p.f[i] += n[i] * el.loads.qv * el.sec.T * det * g.w
			}
		}
		return p
	}
	p := newPiece(2 * nn)
	for i, k := range el.nodes {
		p.dofs[2*i], p.dofs[2*i+1] = 6*k, 6*k+1
	}
	d, th := m.elasticity(el)
	points := el.typ.stiffnessPoints()
	if m.axisymmetric() { // with its hoop strain, as the continuum of the nonlinear analyses
		e := m.newSolid(el)
		e.linear, e.law, points = true, nil, nil
		zero := make([]float64, p.n)
		for i := range e.dofs {
			e.dofs[i] = i
		}
		for i, f := range e.eval(zero, 1, p.k, false) {
			p.f[i] -= f
		}
	}
	for _, g := range points {
		n, dx, dy, det := m.at(el, g.xi, g.eta)
		w := el.sec.T * det * g.w
		e0 := th * m.initialStrain(el, n)
		s0 := (d[0][0] + d[0][1]) * e0
		for i := range n {
			p.f[2*i] += dx[i] * s0 * w
			p.f[2*i+1] += dy[i] * s0 * w
			for j := range n {
				p.k[2*i*p.n+2*j] += w * (dx[i]*d[0][0]*dx[j] + dy[i]*d[2][2]*dy[j])
				p.k[2*i*p.n+2*j+1] += w * (dx[i]*d[0][1]*dy[j] + dy[i]*d[2][2]*dx[j])
				p.k[(2*i+1)*p.n+2*j] += w * (dy[i]*d[0][1]*dx[j] + dx[i]*d[2][2]*dy[j])
				p.k[(2*i+1)*p.n+2*j+1] += w * (dy[i]*d[1][1]*dy[j] + dx[i]*d[2][2]*dx[j])
			}
		}
	}
	for _, g := range el.typ.loadPoints() {
		n, _, _, det := m.at(el, g.xi, g.eta)
		bx, turn := el.loads.body[0], m.turnAt(el.nodes, n)
		det *= turn
		if el.loads.spin != 0 {
			bx += el.loads.spin * turn / (2 * math.Pi)
		}
		for i := range n {
			p.f[2*i] += n[i] * bx * el.sec.T * det * g.w
			p.f[2*i+1] += n[i] * el.loads.body[1] * el.sec.T * det * g.w
		}
	}
	return p
}

// edgePiece integrates a load on the side of a 2D element.
func (m *Model) edgePiece(x edgeLoad) *piece {
	el := m.elems[x.elem]
	if el.typ.kind == kindShell {
		return m.shellEdge(x)
	}
	if x.face {
		return m.facePiece(x)
	}
	nn := len(x.nodes)
	per := 1
	if m.structural() {
		per = 2
	}
	p := newPiece(per * nn)
	for i, k := range x.nodes {
		if per == 1 {
			p.dofs[i] = k
		} else {
			p.dofs[2*i], p.dofs[2*i+1] = 6*k, 6*k+1
		}
	}
	for g, s := range line3x {
		n, dn := lineShape(nn, s)
		pr := x.p
		for i := range x.pn {
			pr += n[i] * x.pn[i]
		}
		var tx, ty float64
		for i, k := range x.nodes {
			tx += dn[i] * m.Nodes[k][0]
			ty += dn[i] * m.Nodes[k][1]
		}
		ds := math.Hypot(tx, ty) * line3w[g]
		turn := m.turnAt(x.nodes, n)
		tx, ty, ds = tx*turn, ty*turn, ds*turn
		for i := range n {
			if per == 2 {
				// The outward normal of a counter-clockwise side is (ty, -tx).
				p.f[2*i] += n[i] * (x.q[0]*ds - pr*el.sec.T*ty*line3w[g])
				p.f[2*i+1] += n[i] * (x.q[1]*ds + pr*el.sec.T*tx*line3w[g])
				continue
			}
			p.f[i] += n[i] * x.flux * el.sec.T * ds
			if x.conv != nil {
				h := x.conv.h * el.sec.T * ds
				p.f[i] += n[i] * h * x.conv.tInf
				for j := range n {
					p.k[i*nn+j] += n[i] * n[j] * h
				}
			}
		}
	}
	return p
}

// lineShape are the functions of a line of 2 or 3 nodes (end, end, middle).
func lineShape(nn int, s float64) (n, dn []float64) {
	if nn == 2 {
		return []float64{(1 - s) / 2, (1 + s) / 2}, []float64{-0.5, 0.5}
	}
	return []float64{s * (s - 1) / 2, s * (s + 1) / 2, 1 - s*s}, []float64{s - 0.5, s + 0.5, -2 * s}
}

// extrapolation gives the matrix [node][gauss point] that takes the values at
// the stiffness points to the nodes, with the polynomial that passes through them.
func (t *elemType) extrapolation() [][]float64 {
	basis := func(x, y, z float64) []float64 {
		switch len(t.stiffnessPoints()) {
		case 1:
			return []float64{1}
		case 3:
			return []float64{1, x, y}
		case 4:
			if t.dim == 3 {
				return []float64{1, x, y, z}
			}
			return []float64{1, x, y, x * y}
		case 6:
			return []float64{1, x, y, z, x * z, y * z}
		case 8:
			return []float64{1, x, y, z, x * y, y * z, x * z, x * y * z}
		}
		return []float64{1, x, y, x * y, x * x, y * y, x * x * y, x * y * y, x * x * y * y}
	}
	points := t.stiffnessPoints()
	ng := len(points)
	v := mat.NewDense(ng, ng, nil)
	for i, g := range points {
		v.SetRow(i, basis(g.xi, g.eta, g.zeta))
	}
	var inv mat.Dense
	if err := inv.Inverse(v); err != nil {
		panic("fem: extrapolation of " + t.name) // constant data
	}
	out := make([][]float64, t.nodes)
	for k := range out {
		var b []float64
		if t3 := solid3Types[t.name]; t3 != nil {
			b = basis(t3.xi[k][0], t3.xi[k][1], t3.xi[k][2])
		} else {
			xi, eta := t.natural(k)
			b = basis(xi, eta, 0)
		}
		out[k] = make([]float64, ng)
		for g := range out[k] {
			for i := range b {
				out[k][g] += b[i] * inv.At(i, g)
			}
		}
	}
	return out
}
