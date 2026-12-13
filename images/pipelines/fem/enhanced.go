package fem

import "math"

// HEXA8 with incompatible modes. The trilinear hexahedron alone cannot bend: its sides stay straight, so a bending
// moment shears it, and it cannot thin on one side and thicken on the other as Poisson's ratio asks; it locks, also in
// the plastic flow, which keeps the volume. Nine more modes of strain in each element, its own (Simo and Rifai, IJNME
// 29, 1990; Andelfinger and Ramm, IJNME 36, 1993, for E; for a parallelepiped the same element as the incompatible displacements
// of Wilson, Taylor, Doherty and Ghaboussi, 1973), correct it:
//
//	E = E(u) + M·α,   M = (det J₀/det J)·[ξ·g¹⊗g¹, η·g²⊗g², ζ·g³⊗g³, ξ and η in 12, η and ζ in 23, ξ and ζ in 13],
//
// gʳ = ∇ξᵣ at the centre; ∫M dV = 0, so a constant state of stress does not see them (the patch test). In geometry
// nonlinear E is Green's strain (Klinkel and Wagner, IJNME 40, 1997), so the element stays blind to the rotations. The
// parameters α of an element make Σ w·Mᵀ·S = 0; they are found within it, in closed form while it is elastic, by Newton's method
// when not, so the rest of the program sees only its displacements: the element is softer, nothing else.

const enhancedModes = 9

type enhancedM [6][enhancedModes]float64

// enhancement is what an element has for its modes.
type enhancement struct {
	m     []enhancedM                 // at each point
	g     [][enhancedModes][6]float64 // elastic: α = −Σ g·(E(u) − E₀)
	kInv  [enhancedModes][enhancedModes]float64
	alpha [enhancedModes]float64 // of the last evaluation
}

// enhance gives a HEXA8 its modes.
func (m *Model) enhance(e *geoSolid) {
	if e.el.typ.name != "HEXA8" || e.el.compatible {
		return
	}
	x := &enhancement{}
	_, grad, det0 := m.at3(e.el, gaussPoint{})
	// ∇ξᵣ at the centre: ξᵣ = Σ ξᵣᵢ·Nᵢ there
	var g [3]vec3
	for i, c := range solid3Types["HEXA8"].xi {
		for r := range 3 {
			g[r] = g[r].add(grad[i].scale(c[r]))
		}
	}
	modes := [enhancedModes][3]int{{0, 0, 0}, {1, 1, 1}, {2, 2, 2}, {0, 1, 0}, {0, 1, 1}, {1, 2, 1}, {1, 2, 2}, {0, 2, 0}, {0, 2, 2}}
	for _, p := range e.el.typ.stiffnessPoints() {
		_, _, det := m.at3(e.el, p)
		at := [3]float64{p.xi, p.eta, p.zeta}
		var mm enhancedM
		for k, mode := range modes {
			a, b := g[mode[0]], g[mode[1]]
			s := det0 / det * at[mode[2]] / (a.norm() * b.norm()) // of the size of 1
			for v, ab := range voigt3 {
				mm[v][k] = s * a[ab[0]] * b[ab[1]]
				if ab[0] != ab[1] {
					mm[v][k] = s * (a[ab[0]]*b[ab[1]] + a[ab[1]]*b[ab[0]])
				}
			}
		}
		x.m = append(x.m, mm)
	}
	e.enh = x
	var k [enhancedModes][enhancedModes]float64
	x.g = make([][enhancedModes][6]float64, len(x.m))
	for q := range x.m {
		mm := &x.m[q]
		for i := range enhancedModes {
			for v := range 6 {
				for w := range 6 {
					x.g[q][i][v] += e.pts[q].w * mm[w][i] * e.d[w][v]
				}
			}
			for j := range enhancedModes {
				for v := range 6 {
					k[i][j] += x.g[q][i][v] * mm[v][j]
				}
			}
		}
	}
	x.kInv = invertModes(k)
	for q := range x.m {
		p := x.g[q]
		for i := range enhancedModes {
			for v := range 6 {
				x.g[q][i][v] = 0
				for j := range enhancedModes {
					x.g[q][i][v] += x.kInv[i][j] * p[j][v]
				}
			}
		}
	}
}

// add adds M·α at the point q to the strain E.
func (x *enhancement) add(q int, E *[6]float64) {
	if x == nil {
		return
	}
	m := &x.m[q]
	for v := range 6 {
		for i, a := range x.alpha {
			E[v] += m[v][i] * a
		}
	}
}

// settle finds the parameters of the element for its displacements u, at the load factor lam.
func (e *geoSolid) settle(u []float64, lam float64) {
	x := e.enh
	if x == nil {
		return
	}
	n := len(e.pts)
	E := make([][6]float64, n)
	for q := range e.pts {
		_, E[q] = e.strain(u, q)
	}
	if e.law == nil {
		for q := range E {
			for v := range 3 {
				E[q][v] -= lam * e.pts[q].a // (3D: th = 1)
			}
		}
		x.alpha = [enhancedModes]float64{}
		for q := range E {
			for i := range enhancedModes {
				for v := range 6 {
					x.alpha[i] -= x.g[q][i][v] * E[q][v]
				}
			}
		}
		return
	}
	// Newton on Σ w·Mᵀ·S(E + M·α) = 0, from the parameters before
	type state struct {
		r     [enhancedModes]float64
		k     [enhancedModes][enhancedModes]float64
		norm  float64
		scale float64
	}
	eval := func() (s state) {
		for q := range E {
			m := &x.m[q]
			now := E[q]
			x.add(q, &now)
			S, c, _, _ := e.law.update(now, lam*e.pts[q].a, e.state[q], true)
			w := e.pts[q].w
			for i := range enhancedModes {
				var mc [6]float64
				for v := range 6 {
					s.r[i] += w * m[v][i] * S[v]
					s.scale += math.Abs(w * m[v][i] * S[v])
					for a := range 6 {
						mc[v] += m[a][i] * c[a][v]
					}
				}
				for j := range enhancedModes {
					for v := range 6 {
						s.k[i][j] += w * mc[v] * m[v][j]
					}
				}
			}
		}
		for _, r := range s.r {
			s.norm += r * r
		}
		s.norm = math.Sqrt(s.norm)
		return s
	}
	now := eval()
	for range 30 {
		if !(now.norm > 1e-11*now.scale) || now.scale == 0 {
			return
		}
		inv := invertModes(now.k)
		from := x.alpha
		var d [enhancedModes]float64
		for i := range d {
			for j := range d {
				d[i] -= inv[i][j] * now.r[j]
			}
		}
		step := 1.0
		for {
			for i := range d {
				x.alpha[i] = from[i] + step*d[i]
			}
			next := eval()
			if next.norm < now.norm || step < 1e-3 {
				if !(next.norm < now.norm) { // the rounding, or a state far out: as near as it got
					x.alpha = from
					return
				}
				now = next
				break
			}
			step /= 2
		}
	}
}

// invertModes inverts a symmetric positive definite matrix (Gauss–Jordan with pivots).
func invertModes(a [enhancedModes][enhancedModes]float64) (inv [enhancedModes][enhancedModes]float64) {
	const n = enhancedModes
	for i := range n {
		inv[i][i] = 1
	}
	for c := range n {
		p := c
		for r := c + 1; r < n; r++ {
			if math.Abs(a[r][c]) > math.Abs(a[p][c]) {
				p = r
			}
		}
		a[c], a[p], inv[c], inv[p] = a[p], a[c], inv[p], inv[c]
		d := a[c][c]
		if d == 0 {
			return [n][n]float64{} // without them
		}
		for j := range n {
			a[c][j] /= d
			inv[c][j] /= d
		}
		for r := range n {
			if f := a[r][c]; r != c && f != 0 {
				for j := range n {
					a[r][j] -= f * a[c][j]
					inv[r][j] -= f * inv[c][j]
				}
			}
		}
	}
	return inv
}

// condensing takes the parameters out of the tangent k (by rows): k − L·A⁻¹·Lᵀ, L = Σ w·Bᵀ·c·M and A = Σ w·Mᵀ·c·M.
type condensing struct {
	l [][enhancedModes]float64
	a [enhancedModes][enhancedModes]float64
}

// add adds a point: its modes m, its tangent d, its weight and its B by rows.
func (c *condensing) add(m *enhancedM, d *[6][6]float64, w float64, b [][]float64) {
	var cm enhancedM
	for v := range 6 {
		for i := range enhancedModes {
			for a := range 6 {
				cm[v][i] += w * d[v][a] * m[a][i]
			}
		}
	}
	for i := range enhancedModes {
		for v := range 6 {
			x := cm[v][i]
			for j := range c.l {
				c.l[j][i] += b[v][j] * x
			}
			for j := range enhancedModes {
				c.a[j][i] += m[v][j] * x
			}
		}
	}
}

func (c *condensing) take(k []float64) {
	inv := invertModes(c.a)
	n := len(c.l)
	for i := range n {
		var li [enhancedModes]float64
		for a := range enhancedModes {
			for b := range enhancedModes {
				li[a] += c.l[i][b] * inv[b][a]
			}
		}
		for j := range n {
			x := 0.0
			for a := range enhancedModes {
				x += li[a] * c.l[j][a]
			}
			k[i*n+j] -= x
		}
	}
}

// brick evaluates a HEXA8 with its modes (or an element of a body of revolution) in the linear analyses, for its results: at the displacements and temperatures
// of the system now.
func (s *system) brick(el *element) *geoSolid {
	if s.brickNow != nil && s.brickNow.el == el && s.brickNow.same(s) {
		return s.brickNow
	}
	e := s.m.newSolid(el)
	e.linear, e.law = true, nil
	e.eval(s.u, 1, nil, false)
	e.at = e.at[:0]
	for _, d := range e.dofs {
		e.at = append(e.at, s.u[d])
	}
	for _, k := range el.nodes {
		e.at = append(e.at, s.m.dT[k])
	}
	s.brickNow = e
	return e
}

func (e *geoSolid) same(s *system) bool {
	for i, d := range e.dofs {
		if e.at[i] != s.u[d] {
			return false
		}
	}
	for i, k := range e.el.nodes {
		if e.at[len(e.dofs)+i] != s.m.dT[k] {
			return false
		}
	}
	return true
}

// readIncompatible reads "incompatibleModes" of a property: true (the default of HEXA8) or false.
func readIncompatible(c *object) (compatible, given bool) {
	if !c.has("incompatibleModes") {
		return false, false
	}
	b, ok := c.get("incompatibleModes").(bool)
	if !ok {
		c.fail("incompatibleModes", "must be true or false")
	}
	return !b, ok
}
