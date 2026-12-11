package fem

import (
	"math"
	"slices"
)

// piece is the contribution of an element (or part of one, or a load) to the
// system. Its dofs are 6·node + component, or the node in the field problems.
type piece struct {
	n    int
	dofs []int
	k    []float64 // n×n by rows
	f    []float64
}

func newPiece(n int) *piece {
	return &piece{n: n, dofs: make([]int, n), k: make([]float64, n*n), f: make([]float64, n)}
}

// residual is K·u − f: the forces that the rest of the structure makes on it.
func (p *piece) residual(u []float64) []float64 {
	r := make([]float64, p.n)
	for i := range r {
		r[i] = -p.f[i]
		for j, d := range p.dofs {
			r[i] += p.k[i*p.n+j] * u[d]
		}
	}
	return r
}

// fieldLine is the thermal or electrical piece of a bar, truss or frame.
func (m *Model) fieldLine(el *element) *piece {
	nn := el.typ.nodes
	p := newPiece(nn)
	copy(p.dofs, el.nodes)
	c := el.mat.K
	if m.Problem == "electrical" {
		c = el.mat.Sigma
	}
	m.eachLinePoint(el, func(n, dn []float64, w float64) {
		for i := range n {
			p.f[i] += n[i] * el.loads.qv * el.sec.A * w
			for j := range n {
				p.k[i*nn+j] += c * el.sec.A * dn[i] * dn[j] * w
			}
			for _, x := range el.conv {
				if x.load == m.current {
					p.f[i] += n[i] * x.h * el.sec.P * x.tInf * w
				}
				for j := range n {
					p.k[i*nn+j] += x.h * el.sec.P * n[i] * n[j] * w
				}
			}
		}
	})
	return p
}

// eachLinePoint integrates along a bar; dn are derivatives along its axis.
func (m *Model) eachLinePoint(el *element, f func(n, dn []float64, w float64)) {
	for g, s := range line3x {
		n, dn, jac := m.lineAt(el, s)
		f(n, dn, line3w[g]*jac)
	}
}

func (m *Model) lineAt(el *element, s float64) (n, dn []float64, jac float64) {
	n, dn = lineShape(el.typ.nodes, s)
	for i, k := range el.nodes {
		jac += dn[i] * m.Nodes[k].sub(el.bar.a).dot(el.bar.axes[0])
	}
	for i := range dn {
		dn[i] /= jac
	}
	return n, dn, jac
}

// barPiece is the structural piece of BAR02 and BAR03: one displacement per
// node, along the axis of the model.
func (m *Model) barPiece(el *element) *piece {
	nn := el.typ.nodes
	p := newPiece(nn)
	for i, k := range el.nodes {
		p.dofs[i] = 6 * k
	}
	sign := el.bar.axes[0].dot(m.barAxis)
	ea := el.mat.E * el.sec.A
	n0 := m.thermalForce(el)
	q := el.loads.body.dot(el.bar.axes[0]) * el.sec.A
	m.eachLinePoint(el, func(n, dn []float64, w float64) {
		x := 0.0
		for i, k := range el.nodes {
			x += n[i] * m.Nodes[k].sub(el.bar.a).dot(el.bar.axes[0]) / el.bar.L
		}
		load := q
		for _, d := range el.loads.dist {
			load += d.q0[0] + (d.q1[0]-d.q0[0])*x
		}
		for i := range n {
			p.f[i] += sign * (n[i]*load + dn[i]*n0) * w
			for j := range n {
				p.k[i*nn+j] += ea * dn[i] * dn[j] * w
			}
		}
	})
	return p
}

func (m *Model) thermalForce(el *element) float64 {
	if el.loads.dT[0] == 0 {
		return 0
	}
	return el.mat.E * el.sec.A * el.mat.Alpha * el.loads.dT[0]
}

func (m *Model) trussPiece(el *element) *piece {
	p := newPiece(6)
	x := el.bar.axes[0]
	ea := el.mat.E * el.sec.A / el.bar.L
	n0 := m.thermalForce(el)
	if el.slack { // a one-way truss that does not work: only its loads
		ea, n0 = 0, 0
	}
	w := el.loads.body.scale(el.sec.A * el.bar.L / 2)
	for i := range 6 {
		si := float64(2*(i/3) - 1)
		p.dofs[i] = 6*el.nodes[i/3] + i%3
		p.f[i] = w[i%3] + si*x[i%3]*n0
		for j := range 6 {
			sj := float64(2*(j/3) - 1)
			p.k[i*6+j] = si * sj * ea * x[i%3] * x[j%3]
		}
	}
	return p
}

// subElement is a part of a frame bar, with loads linear along it.
type subElement struct {
	x0, L  float64 // start along the bar, and length
	piece  *piece  // in global axes, on the nodes
	t      [12][12]float64
	k      [12][12]float64
	f      [12]float64
	q0, q1 [6]float64
	dT     [3]float64
	fields *barFields
	// the elastic ground under it, per unit length in local axes, and its stiffness
	ground    foundation
	groundK   [12][12]float64
	hasGround bool
}

// frameBar is a frame element divided into sub-elements.
type frameBar struct {
	el     *element
	subs   []*subElement
	point  map[int][6]float64 // loads at the end of sub-element i
	joints []frameJoint       // its released ends (hinges.go)
}

// frame divides a bar at its cuts. hidden gives the number of a new internal node.
func (m *Model) frame(k int, hidden func() int) *frameBar {
	el := m.elems[k]
	b := &frameBar{el: el, point: map[int][6]float64{}}
	const tol = 1e-9
	cuts := el.cuts
	g := el.bar
	// the ends of the bar with a joint: released, or with a plastic hinge (plastic.go)
	rel := el.releases
	for j := range 2 {
		if el.plasticAt(float64(j)) {
			rel[j] = el.plasticRelease()
		}
	}
	start := el.nodes[0]
	if rel[0].set {
		start = hidden()
	}
	body := g.toLocal(el.loads.body.scale(el.sec.A))
	for i := 0; i+1 < len(cuts); i++ {
		s := &subElement{x0: cuts[i] * g.L, L: (cuts[i+1] - cuts[i]) * g.L}
		// a released end is a node of its own at the end of the bar, which the joint ties to its node through the offset
		var arm [2]vec3
		end := el.nodes[1]
		if i == 0 && !rel[0].set {
			arm[0] = g.arm[0]
		}
		if i > 0 && el.plasticAt(cuts[i]) {
			// a plastic hinge inside the bar: the sub-element starts at a node of its own, tied to the end of the last
			prev := start
			start = hidden()
			b.joints = append(b.joints, frameJoint{elem: k, end: 2, at: cuts[i], node: prev, hidden: start,
				axes: mat3{g.axes[0], g.axes[1], g.axes[2]}, rel: el.plasticRelease(), kTie: 1e6 * jointStiffness(el) / s.L, size: s.L,
				plastic: newPlasticHinge(el, s.L)})
		}
		if i+2 < len(cuts) {
			end = hidden()
		} else if rel[1].set {
			end = hidden()
		} else {
			arm[1] = g.arm[1]
		}
		for c := range 3 {
			s.q0[c], s.q1[c] = body[c], body[c]
		}
		for _, d := range el.loads.dist {
			mid := (cuts[i] + cuts[i+1]) / 2
			if mid < d.a || mid > d.b {
				continue
			}
			for c := range s.q0 {
				slope := (d.q1[c] - d.q0[c]) / (d.b - d.a)
				s.q0[c] += d.q0[c] + slope*(cuts[i]-d.a)
				s.q1[c] += d.q0[c] + slope*(cuts[i+1]-d.a)
			}
		}
		s.build(el, start, end, arm)
		if f, ok := m.foundations[k]; ok {
			s.ground, s.hasGround = f, true
			s.groundK = s.foundationStiffness(f)
		}
		b.subs = append(b.subs, s)
		for j, at := range [2]bool{i == 0, i+2 == len(cuts)} {
			if !at || !rel[j].set {
				continue
			}
			h := s.piece.dofs[6*j] / 6
			fj := frameJoint{elem: k, end: j, at: float64(j), node: el.nodes[j], hidden: h,
				axes: mat3{g.axes[0], g.axes[1], g.axes[2]}, rel: rel[j], kTie: 1e6 * jointStiffness(el) / s.L, size: s.L, arm: g.arm[j]}
			if el.plasticAt(float64(j)) {
				fj.plastic = newPlasticHinge(el, s.L)
			}
			b.joints = append(b.joints, fj)
		}
		start = end
	}
	for _, p := range el.loads.point {
		for i := 0; i+1 < len(b.subs); i++ {
			if math.Abs(cuts[i+1]-p.at) <= tol {
				f := b.point[i]
				for c := range f {
					f[c] += p.f[c]
				}
				b.point[i] = f
				break
			}
		}
	}
	// The point loads act on the internal nodes: they enter with the sub-element
	// that ends there, but are not part of its own end forces (s.f).
	for i, f := range b.point {
		p := b.subs[i].piece
		v := g.toGlobal(vec3{f[0], f[1], f[2]})
		w := g.toGlobal(vec3{f[3], f[4], f[5]})
		for c := range 3 {
			p.f[6+c] += v[c]
			p.f[9+c] += w[c]
		}
	}
	return b
}

func (s *subElement) build(el *element, n0, n1 int, arm [2]vec3) {
	L := s.L
	e := el.mat.E
	set := func(i, j int, v float64) {
		s.k[i][j] = v
		s.k[j][i] = v
	}
	ea := e * el.sec.A / L
	set(0, 0, ea)
	set(6, 6, ea)
	set(0, 6, -ea)
	// What FRAME2D does not have stays at zero: its degrees of freedom do not exist.
	if el.typ.dim == 3 {
		gj := el.mat.G * el.sec.J / L
		set(3, 3, gj)
		set(9, 9, gj)
		set(3, 9, -gj)
	}
	// bend fills the bending in a plane: sg is the sign of the rotation against
	// the derivative of the displacement.
	// (Timoshenko, timoshenko.go: Φ the shear flexibility; Euler–Bernoulli with Φ = 0)
	bend := func(v, r int, ei, sg, phi float64) {
		c := ei / (L * (1 + phi))
		a, b := 12*c/(L*L), sg*6*c/L
		set(v, v, a)
		set(v+6, v+6, a)
		set(v, v+6, -a)
		set(v, r, b)
		set(v, r+6, b)
		set(r, v+6, -b)
		set(v+6, r+6, -b)
		set(r, r, (4+phi)*c)
		set(r+6, r+6, (4+phi)*c)
		set(r, r+6, (2-phi)*c)
	}
	phi := s.phi(el)
	bend(1, 5, e*el.sec.Iz, 1, phi[0])
	if el.typ.dim == 3 {
		bend(2, 4, e*el.sec.Iy, -1, phi[1])
	}
	// the loads along it (s.f is empty until now)
	s.f = barEquivalents(L, s.q0, s.q1, el.typ.dim, phi)
	s.dT = el.loads.dT
	n, my, mz := thermalActions(el, s.dT)
	s.f[0] -= n
	s.f[6] += n
	s.f[5] -= mz
	s.f[11] += mz
	s.f[4] -= my
	s.f[10] += my

	// u_end = u + θ × r, in local axes.
	for end := range 2 {
		r := arm[end]
		for i := range 3 {
			ax := el.bar.axes[i]
			lever := r.cross(ax) // axes[i]·(θ × r) = θ·(r × axes[i])
			for j := range 3 {
				s.t[6*end+i][6*end+j] = ax[j]
				s.t[6*end+i][6*end+3+j] = lever[j]
				s.t[6*end+3+i][6*end+3+j] = ax[j]
			}
		}
	}
	p := newPiece(12)
	var kt [12][12]float64
	for i := range kt {
		for j := range kt {
			for l := range 12 {
				kt[i][j] += s.k[i][l] * s.t[l][j]
			}
		}
	}
	for i := range 12 {
		node := n0
		if i >= 6 {
			node = n1
		}
		p.dofs[i] = 6*node + i%6
		for l := range 12 {
			p.f[i] += s.t[l][i] * s.f[l]
			for j := range 12 {
				p.k[i*12+j] += s.t[l][i] * kt[l][j]
			}
		}
	}
	s.piece = p
}

// thermalActions are the axial force and the moments of a bar that is free to
// expand, as if they were loads: N0 = EAα·ΔT, M0 = EI·κ0.
func thermalActions(el *element, d [3]float64) (n, my, mz float64) {
	if d != [3]float64{} {
		ea := el.mat.E * el.mat.Alpha
		n = ea * el.sec.A * d[0]
		if d[1] != 0 { // a hotter +y fibre curves the bar down: v'' < 0
			mz = -ea * el.sec.Iz * d[1] / el.sec.Hy
		}
		if d[2] != 0 {
			my = ea * el.sec.Iy * d[2] / el.sec.Hz
		}
	}
	return n, my, mz
}

// poly is a polynomial, from the lowest degree.
type poly []float64

func (p poly) at(x float64) float64 {
	v := 0.0
	for _, v0 := range slices.Backward(p) {
		v = v*x + v0
	}
	return v
}

func (p poly) derivative() poly {
	d := poly{}
	for i := 1; i < len(p); i++ {
		d = append(d, float64(i)*p[i])
	}
	return d
}

func (p poly) integral(c float64) poly {
	q := poly{c}
	for i, v := range p {
		q = append(q, v/float64(i+1))
	}
	return q
}

func (p poly) scale(s float64) poly {
	q := make(poly, len(p))
	for i, v := range p {
		q[i] = s * v
	}
	return q
}

func (p poly) add(o poly) poly {
	q := make(poly, max(len(p), len(o)))
	copy(q, p)
	for i, v := range o {
		q[i] += v
	}
	return q
}

// roots finds the sign changes of p inside (0, L).
func (p poly) roots(L float64) []float64 {
	const steps = 40
	var out []float64
	a, fa := 0.0, p.at(0)
	for i := 1; i <= steps; i++ {
		b := L * float64(i) / steps
		fb := p.at(b)
		if fa*fb < 0 {
			lo, hi, flo := a, b, fa
			for range 60 {
				mid := (lo + hi) / 2
				if f := p.at(mid); f*flo > 0 {
					lo = mid
				} else {
					hi = mid
				}
			}
			out = append(out, (lo+hi)/2)
		} else if fb == 0 && i < steps {
			out = append(out, b)
		}
		a, fa = b, fb
	}
	return out
}

// barFields are the internal forces and displacements along a sub-element, by
// the statics of its part from the start: exact for its loads.
type barFields struct{ f [10]poly }

var barFieldNames = [10]string{"N", "Vy", "Vz", "T", "My", "Mz", "ux", "uy", "uz", "rx"}

func (s *subElement) recover(el *element, u []float64) {
	var local, end [12]float64
	for i := range local {
		for j, d := range s.piece.dofs {
			local[i] += s.t[i][j] * u[d]
		}
	}
	for i := range end {
		end[i] = -s.f[i]
		for j := range local {
			end[i] += (s.k[i][j] + s.groundK[i][j]) * local[j]
		}
	}
	var ground [3]poly
	if s.hasGround {
		ground = s.groundLoad(local)
	}
	load := func(c int) poly {
		q := poly{s.q0[c], (s.q1[c] - s.q0[c]) / s.L}
		if c < 3 && ground[c] != nil {
			q = q.add(ground[c])
		}
		return q
	}
	b := &barFields{}
	n := load(0).integral(end[0]).scale(-1)
	vy := load(1).integral(end[1])
	vz := load(2).integral(end[2])
	tq := load(3).integral(end[3]).scale(-1)
	mz := vy.integral(-end[5]).add(load(5).integral(0).scale(-1))
	my := vz.integral(end[4]).add(load(4).integral(0)).scale(-1)
	n0, my0, mz0 := thermalActions(el, s.dT)
	e := el.mat.E
	ux := n.add(poly{n0}).scale(1 / (e * el.sec.A)).integral(local[0])
	uy := mz.add(poly{mz0}).scale(1 / (e * el.sec.Iz)).integral(local[5]).integral(local[1])
	// the shear strain: v' = θ − V/(G·Av) (timoshenko.go)
	if g := el.gav[0]; g > 0 {
		uy = uy.add(vy.scale(-1 / g).integral(0))
	}
	b.f = [10]poly{n, vy, nil, nil, nil, mz, ux, uy, nil, nil}
	if el.typ.dim == 3 {
		uz := my.add(poly{my0}).scale(1 / (e * el.sec.Iy)).integral(local[4]).scale(-1).integral(local[2])
		if g := el.gav[1]; g > 0 {
			uz = uz.add(vz.scale(-1 / g).integral(0))
		}
		rx := tq.scale(1 / (el.mat.G * el.sec.J)).integral(local[3])
		b.f[2], b.f[3], b.f[4], b.f[8], b.f[9] = vz, tq, my, uz, rx
	}
	s.fields = b
}

// Extreme is the range of a field along a bar.
type Extreme struct {
	Max  float64 `json:"max"`
	XMax float64 `json:"xMax"`
	Min  float64 `json:"min"`
	XMin float64 `json:"xMin"`
}

func (b *frameBar) extreme(field int) Extreme {
	r := Extreme{Max: math.Inf(-1), Min: math.Inf(1)}
	for _, s := range b.subs {
		p := s.fields.f[field]
		for _, x := range append([]float64{0, s.L}, p.derivative().roots(s.L)...) {
			v := p.at(x)
			if v > r.Max {
				r.Max, r.XMax = v, s.x0+x
			}
			if v < r.Min {
				r.Min, r.XMin = v, s.x0+x
			}
		}
	}
	return r
}

type station struct {
	x   float64
	sub int
}

// stations are the points where the fields are given: the point loads appear
// twice, as the end of a sub-element and the start of the next.
func (b *frameBar) stations(intervals int) []station {
	var out []station
	L := b.el.bar.L
	for i, s := range b.subs {
		if i == 0 {
			out = append(out, station{0, 0})
		} else if _, ok := b.point[i-1]; ok {
			out = append(out, station{s.x0, i})
		}
		for k := 1; k < intervals; k++ {
			x := L * float64(k) / float64(intervals)
			if x > s.x0+1e-9*L && x < s.x0+s.L-1e-9*L {
				out = append(out, station{x, i})
			}
		}
		out = append(out, station{s.x0 + s.L, i})
	}
	return out
}
