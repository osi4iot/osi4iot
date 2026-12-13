package fem

import (
	"math"
)

var tri6 = []gaussPoint{
	{0.445948490915965, 0.445948490915965, 0.111690794839005, 0}, {0.10810301816807, 0.445948490915965, 0.111690794839005, 0},
	{0.445948490915965, 0.10810301816807, 0.111690794839005, 0}, {0.091576213509771, 0.091576213509771, 0.054975871827661, 0},
	{0.816847572980459, 0.091576213509771, 0.054975871827661, 0}, {0.091576213509771, 0.816847572980459, 0.054975871827661, 0},
}

// massPoints integrate products of shape functions.
func (t *elemType) massPoints() []gaussPoint {
	if t.corners == 3 {
		return tri6
	}
	return quad9
}

// massPieces are the masses, on the same degrees of freedom as the stiffness.
func (s *system) massPieces() []*piece {
	m := s.m
	var out []*piece
	point := func(node int, mass float64, j vec3) {
		p := newPiece(6)
		for d := range 6 {
			p.dofs[d] = 6*node + d
			v := mass
			if d >= 3 {
				v = j[d-3]
			}
			p.k[7*d] = v
		}
		out = append(out, p)
	}
	element := func(p *piece) {
		out = append(out, p)
		s.elementMass = append(s.elementMass, p)
	}
	for k, el := range m.elems {
		rho := el.mat.Rho
		if math.IsNaN(rho) {
			rho = 0
		}
		line := m.massLine[k]
		if el.bar != nil {
			line += rho * el.sec.A
		}
		switch el.typ.kind {
		case kindSolid:
			if el.typ.dim == 3 {
				element(m.solid3Mass(el, rho, 3))
				break
			}
			element(m.solidMass(el, rho*el.sec.T))
		case kindShell:
			element(s.onHidden(el, m.shellMass(el)))
		case kindBar:
			element(m.barMass(el, line))
		case kindTruss:
			element(m.trussMass(el, line))
		case kindFrame:
			f := s.frames[k]
			polar := 0.0
			if el.typ.dim == 3 {
				polar = rho * (el.sec.Iy + el.sec.Iz)
			}
			for i, sub := range f.subs {
				element(sub.mass(line, polar, m.dyn.lumped, el.typ.dim == 3, sub.timoMass(el, rho)))
				for _, p := range m.massPoint[k] {
					if p.inside && p.at >= el.cuts[i] && (p.at < el.cuts[i+1] || i+1 == len(f.subs)) {
						out = append(out, sub.massAt(p.m, p.at*el.bar.L-sub.x0, el.typ.dim == 3, sub.phi(el)))
					}
				}
				if i+1 == len(f.subs) {
					break
				}
				for _, p := range m.massPoint[k] {
					if !p.inside && math.Abs(el.cuts[i+1]-p.at) <= 1e-9 {
						point(sub.piece.dofs[6]/6, p.m, vec3{})
					}
				}
			}
		}
	}
	for n, x := range m.nodeMass {
		if x != (nodeMass{}) {
			point(n, x.m, x.J)
		}
	}
	return out
}

// lump keeps the diagonal, scaled so that the total of each direction is mass
// (Hinton, Rock and Zienkiewicz: always positive, also in quadratic elements).
func (p *piece) lump(per int, mass float64) {
	for c := range per {
		sum := 0.0
		for i := c; i < p.n; i += per {
			sum += p.k[i*p.n+i]
		}
		for i := c; i < p.n; i += per {
			d := p.k[i*p.n+i]
			for j := 0; j < p.n; j++ {
				p.k[i*p.n+j] = 0
			}
			if sum > 0 {
				p.k[i*p.n+i] = d * mass / sum
			}
		}
	}
}

func (m *Model) solidMass(el *element, rho float64) *piece {
	p := newPiece(2 * el.typ.nodes)
	total := 0.0
	for _, g := range el.typ.massPoints() {
		n, _, _, det := m.at(el, g.xi, g.eta)
		w := rho * det * g.w * m.turnAt(el.nodes, n)
		total += w
		for i := range n {
			for j := range n {
				v := w * n[i] * n[j]
				p.k[2*i*p.n+2*j] += v
				p.k[(2*i+1)*p.n+2*j+1] += v
			}
		}
	}
	for i, k := range el.nodes {
		p.dofs[2*i], p.dofs[2*i+1] = 6*k, 6*k+1
	}
	if m.dyn.lumped {
		p.lump(2, total)
	}
	return p
}

func (m *Model) barMass(el *element, line float64) *piece {
	p := newPiece(el.typ.nodes)
	total := 0.0
	m.eachLinePoint(el, func(n, _ []float64, w float64) {
		total += line * w
		for i := range n {
			for j := range n {
				p.k[i*p.n+j] += line * w * n[i] * n[j]
			}
		}
	})
	for i, k := range el.nodes {
		p.dofs[i] = 6 * k
	}
	if m.dyn.lumped {
		p.lump(1, total)
	}
	return p
}

func (m *Model) trussMass(el *element, line float64) *piece {
	p := newPiece(6)
	w := line * el.bar.L / 6
	for i := range 6 {
		p.dofs[i] = 6*el.nodes[i/3] + i%3
		p.k[7*i] = 2 * w
		p.k[i*6+(i+3)%6] = w
	}
	if m.dyn.lumped {
		p.lump(3, 6*w)
	}
	return p
}

// mass of a sub-element: Euler–Bernoulli, with the polar inertia of torsion.
func (s *subElement) mass(line, polar float64, lumped, space bool, timo timoMass) *piece {
	var k [12][12]float64
	set := func(i, j int, v float64) { k[i][j], k[j][i] = v, v }
	L := s.L
	a := line * L
	bend := func(v, r int, sg float64) {
		plane := 0 // (xy: v = 1, θz = 5; xz: w = 2, θy = 4)
		if v == 2 {
			plane = 1
		}
		if lumped {
			set(v, v, a/2)
			set(v+6, v+6, a/2)
			set(r, r, a*L*L/78+timo.rotary[plane]*L/2)
			set(r+6, r+6, a*L*L/78+timo.rotary[plane]*L/2)
			return
		}
		if timo.on[plane] { // Timoshenko: the exact shape functions, with the rotary inertia (timoshenko.go)
			_, mw, mt := timoMatrices(L, timo.phi[plane])
			idx, sgn := [4]int{v, r, v + 6, r + 6}, [4]float64{1, sg, 1, sg}
			for i := range 4 {
				for j := range 4 {
					k[idx[i]][idx[j]] = sgn[i] * sgn[j] * (line*mw[i][j] + timo.rotary[plane]*mt[i][j])
				}
			}
			return
		}
		c := a / 420
		set(v, v, 156*c)
		set(v+6, v+6, 156*c)
		set(v, v+6, 54*c)
		set(v, r, sg*22*L*c)
		set(v+6, r+6, -sg*22*L*c)
		set(v, r+6, -sg*13*L*c)
		set(r, v+6, sg*13*L*c)
		set(r, r, 4*L*L*c)
		set(r+6, r+6, 4*L*L*c)
		set(r, r+6, -3*L*L*c)
	}
	axial := func(c int, total float64) {
		if lumped {
			set(c, c, total/2)
			set(c+6, c+6, total/2)
			return
		}
		set(c, c, total/3)
		set(c+6, c+6, total/3)
		set(c, c+6, total/6)
	}
	axial(0, a)
	bend(1, 5, 1)
	if space {
		bend(2, 4, -1)
		axial(3, polar*L)
	}
	p := newPiece(12)
	copy(p.dofs, s.piece.dofs)
	var kt [12][12]float64
	for i := range kt {
		for j := range kt {
			for l := range k {
				kt[i][j] += k[i][l] * s.t[l][j]
			}
		}
	}
	for i := range k {
		for j := range k {
			for l := range k {
				p.k[i*12+j] += s.t[l][i] * kt[l][j]
			}
		}
	}
	return p
}

// massAt is a point mass inside a sub-element: m·Nᵀ·N, with its shape functions.
func (s *subElement) massAt(m, x float64, space bool, phi [2]float64) *piece {
	e, L := x/s.L, s.L
	h, _, _ := timoShapes(e, L, phi[0]) // (Hermite's without shear deformation)
	var n [3][12]float64
	n[0][0], n[0][6] = 1-e, e
	n[1][1], n[1][5], n[1][7], n[1][11] = h[0], h[1], h[2], h[3]
	if space { // θy = −w'
		h, _, _ = timoShapes(e, L, phi[1])
		n[2][2], n[2][4], n[2][8], n[2][10] = h[0], -h[1], h[2], -h[3]
	}
	p := newPiece(12)
	copy(p.dofs, s.piece.dofs)
	for c := range n {
		var t [12]float64
		for j := range t {
			for l := range t {
				t[j] += n[c][l] * s.t[l][j]
			}
		}
		for i := range t {
			for j := range t {
				p.k[i*12+j] += m * t[i] * t[j]
			}
		}
	}
	return p
}

// assembleInto adds pieces to a matrix with the profile of the stiffness.
func (s *system) assembleInto(a *skyline[float64], pieces []*piece) {
	for _, p := range pieces {
		for i, di := range p.dofs {
			ei := s.eq[di]
			if ei < 0 {
				continue
			}
			for j, dj := range p.dofs {
				if ej := s.eq[dj]; ej >= ei {
					a.add(ei, ej, p.k[i*p.n+j])
				}
			}
		}
	}
}

// matrices assembles the stiffness and the mass of a dynamic analysis.
func (s *system) matrices() (k, mass *skyline[float64]) {
	s.mass = s.massPieces()
	k = s.k
	s.assembleInto(k, s.stiffness())
	mass = newSkyline[float64](k.first)
	s.assembleInto(mass, s.mass)
	if len(s.skew) > 0 {
		s.globalMass = mass.clone()
	}
	localMatrix(s.skew, k, true)
	localMatrix(s.skew, mass, false)
	return k, mass
}

// influence is the vector of a unit translation of the whole model: 1 in the
// translations along dir, in every degree of freedom (also the supports).
func (s *system) influence(dir vec3) []float64 {
	v := make([]float64, len(s.u))
	for d, e := range s.eq {
		if e == -2 || d%6 > 2 {
			continue
		}
		v[d] = dir[d%6]
	}
	return v
}

// massTimes is M·v on the equations, with v on all the degrees of freedom.
func (s *system) massTimes(v []float64) (free []float64, total float64) {
	free = make([]float64, len(s.dofOf))
	for _, p := range s.mass {
		for i, di := range p.dofs {
			sum := 0.0
			for j, dj := range p.dofs {
				if s.eq[dj] != -2 {
					sum += p.k[i*p.n+j] * v[dj]
				}
			}
			if s.eq[di] == -2 {
				continue
			}
			total += sum * v[di]
			if e := s.eq[di]; e >= 0 {
				free[e] += sum
			}
		}
	}
	localVector(s.skew, free)
	return free, total
}
