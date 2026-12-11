package fem

import (
	"math"
	"slices"
	"sort"
)

// Elastic supports. A spring at a node holds one of its degrees of freedom with
// a stiffness; a foundation holds a frame along its length (Winkler: a force
// per unit length proportional to its displacement) or a shell over its surface
// (per unit area). They add to the stiffness, so they act in every structural
// analysis, and the force they make is part of the reactions.

// nodeSpring holds a degree of freedom of a node.
type nodeSpring struct {
	node, dof int
	k         float64
	axes      *mat3   // the local axes of dof, or nil: global
	sign      float64 // one way (unilateral.go): it only pushes along sign; 0 both ways
	off       bool    // a one-way spring that does not push now
}

// foundation is the stiffness of the ground under an element, per unit length
// of a frame or area of a shell, as a matrix on the three displacements: in
// local axes for a frame, in global ones for a shell.
type foundation [3][3]float64

// maxFoundationDivisions bounds the sub-elements of a frame on a foundation.
const maxFoundationDivisions = 200

func (m *Model) readSprings(o *object, s *selector) {
	if !m.structural() {
		// the thermal part of a thermomechanical model leaves them to the structural one
		if o.has("springs") && !m.coupled {
			o.fail("springs", "only a structural problem has springs")
		}
		o.used["springs"] = true
		return
	}
	has := m.nodeDOFs()
	o.objects("springs", func(c *object) {
		onlyTransient(c)
		if c.has("boundary") || c.has("elements") && (c.has("curve") || c.has("unilateral") || c.has("gap") || surfaceK(c)) {
			m.readSurfaceSupport(c, s) // surface.go
			return
		}
		byNodes, byElems := c.has("nodes"), c.has("elements")
		if byNodes == byElems {
			c.fail("nodes", "a spring has either nodes or elements")
			return
		}
		k, ok := c.get("k").(map[string]any)
		if !ok {
			c.fail("k", "is required: the stiffness of each degree of freedom, {ux: 1e7, …}")
			return
		}
		p := newObject(c.at("k"), k, c.e)
		values := map[int]float64{}
		for d, name := range dofNames {
			v, given := p.num(name)
			if !given {
				continue
			}
			if v < 0 {
				p.fail(name, "must not be negative")
				continue
			}
			if byElems && d >= 3 {
				p.fail(name, "a foundation holds displacements only: ux, uy, uz")
				continue
			}
			values[d] = v
		}
		p.done()
		if len(values) == 0 {
			c.fail("k", "gives no stiffness: ux, uy, uz, rx, ry or rz")
			return
		}
		r, turned := m.readAxes(c)
		sign := readOneWay(c)
		if sign != 0 && (turned || byElems) {
			c.fail("unilateral", "one-way springs are those of the nodes, in global axes (a foundation works both ways)")
		}
		local := false
		if !turned {
			local = c.oneOf("axes", "global", "global", "local") == "local"
		}
		if byNodes {
			if local {
				c.fail("axes", "the springs of the nodes are in global axes, or in axes of their own: axes {x, y} or angle")
			}
			var ax *mat3
			if turned {
				ax = &r
			}
			for _, n := range s.nodes(c, "nodes") {
				for d, v := range values {
					if !has[n][d] {
						c.fail("k", "node %d has no %s", n, dofNames[d])
						continue
					}
					if v > 0 {
						m.springs = append(m.springs, nodeSpring{node: n, dof: d, k: v, axes: ax, sign: sign})
					}
				}
			}
			return
		}
		if turned {
			c.fail("axes", "a foundation takes axes \"global\" or \"local\" (those of its element)")
			return
		}
		for _, k := range s.elements(c, "elements") {
			el := m.elems[k]
			if el.typ.kind != kindFrame && el.typ.kind != kindShell {
				c.fail("elements", "element %d is a %s: a foundation is for frames (per unit length) and shells (per unit area)", k, el.typ.name)
				return
			}
			var f foundation
			for d, v := range values {
				if m.Dim == 2 && d == 2 {
					c.fail("k", "a plane frame has no uz")
					return
				}
				f[d][d] = v
			}
			axes := [3]vec3{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}
			if el.bar != nil {
				axes = el.bar.axes
			} else if el.shell != nil {
				axes = el.shell.axes
			}
			// a frame keeps it in its local axes, a shell in the global ones
			if local == (el.bar == nil) {
				f = f.turned(axes, el.bar == nil)
			}
			if m.foundations == nil {
				m.foundations = map[int]foundation{}
			}
			old := m.foundations[k]
			for i := range f {
				for j := range f[i] {
					old[i][j] += f[i][j]
				}
			}
			m.foundations[k] = old
			if el.bar != nil {
				el.divisions = max(el.divisions, foundationDivisions(el, old))
			}
		}
	})
}

// turned takes a matrix from the global axes to local ones (toLocal) or back.
func (f foundation) turned(axes [3]vec3, toGlobal bool) foundation {
	var out foundation
	for i := range 3 {
		for j := range 3 {
			for a := range 3 {
				for b := range 3 {
					// R[i][a] = axes[i][a]: local = R·global
					if toGlobal {
						out[i][j] += axes[a][i] * f[a][b] * axes[b][j]
					} else {
						out[i][j] += axes[i][a] * f[a][b] * axes[j][b]
					}
				}
			}
		}
	}
	return out
}

// foundationDivisions is how many sub-elements a frame on a foundation needs: a
// beam on elastic ground bends in waves of length 2π/λ, λ = (k/4EI)^¼, and each
// sub-element must be a small part of one.
func foundationDivisions(el *element, f foundation) int {
	n := 8
	for _, c := range [][2]float64{{f[1][1], el.sec.Iz}, {f[2][2], el.sec.Iy}} {
		if c[0] > 0 && c[1] > 0 {
			lambda := math.Pow(c[0]/(4*el.mat.E*c[1]), 0.25)
			n = max(n, int(math.Ceil(2*lambda*el.bar.L)))
		}
	}
	return min(n, maxFoundationDivisions)
}

// hermite are the shapes of a sub-element of length L, in x from its start:
// the displacement and the slope at each end.
func hermite(L float64) [4]poly {
	return [4]poly{
		{1, 0, -3 / (L * L), 2 / (L * L * L)},
		{0, 1, -2 / L, 1 / (L * L)},
		{0, 0, 3 / (L * L), -2 / (L * L * L)},
		{0, 0, -1 / L, 1 / (L * L)},
	}
}

// shapes are the displacements along a sub-element, in local axes, as
// polynomials of x on its twelve local degrees of freedom: linear along the
// axis, cubic across (θz = v', θy = −w').
func (s *subElement) shapes() [3][12]poly {
	var n [3][12]poly
	L := s.L
	n[0][0], n[0][6] = poly{1, -1 / L}, poly{0, 1 / L}
	h := hermite(L)
	n[1][1], n[1][5], n[1][7], n[1][11] = h[0], h[1], h[2], h[3]
	n[2][2], n[2][4], n[2][8], n[2][10] = h[0], h[1].scale(-1), h[2], h[3].scale(-1)
	return n
}

// foundationStiffness is ∫ Nᵀ·k·N dx of a sub-element, in local axes, by Gauss
// (exact: the integrand is of degree 6).
func (s *subElement) foundationStiffness(f foundation) [12][12]float64 {
	var out [12][12]float64
	n := s.shapes()
	points := [4][2]float64{{-0.861136311594053, 0.347854845137454}, {-0.339981043584856, 0.652145154862546},
		{0.339981043584856, 0.652145154862546}, {0.861136311594053, 0.347854845137454}}
	for _, g := range points {
		x, w := s.L*(1+g[0])/2, s.L*g[1]/2
		var at [3][12]float64
		for c := range n {
			for i, p := range n[c] {
				if p != nil {
					at[c][i] = p.at(x)
				}
			}
		}
		for a := range 3 {
			for b := range 3 {
				if f[a][b] == 0 {
					continue
				}
				for i := range 12 {
					if at[a][i] == 0 {
						continue
					}
					for j := range 12 {
						out[i][j] += w * at[a][i] * f[a][b] * at[b][j]
					}
				}
			}
		}
	}
	return out
}

// groundLoad is the force of the foundation along a sub-element, in local axes,
// for its local displacements: −k·u(x).
func (s *subElement) groundLoad(local [12]float64) [3]poly {
	var out [3]poly
	n := s.shapes()
	var u [3]poly
	for c := range n {
		u[c] = poly{0}
		for i, p := range n[c] {
			if p != nil && local[i] != 0 {
				u[c] = u[c].add(p.scale(local[i]))
			}
		}
	}
	for a := range 3 {
		out[a] = poly{0}
		for b := range 3 {
			if s.ground[a][b] != 0 {
				out[a] = out[a].add(u[b].scale(-s.ground[a][b]))
			}
		}
	}
	return out
}

// springPieces are the stiffnesses of the springs and foundations, on the
// degrees of freedom of the system.
func (s *system) springPieces() []*piece {
	m := s.m
	var out []*piece
	var has [][6]bool
	for _, sp := range m.springs {
		if sp.axes != nil && has == nil {
			has = m.nodeDOFs()
		}
		if sp.axes == nil || sp.axes[sp.dof%3][sp.dof%3] == 1 {
			p := newPiece(1)
			p.dofs[0], p.k[0] = 6*sp.node+sp.dof, sp.k
			out = append(out, p)
			continue
		}
		// k along the local axis l, on the global components of its translations (or rotations): k·rₗ·rₗᵀ
		l, b := sp.dof%3, 3*(sp.dof/3)
		var comps []int
		for c := range 3 {
			if has[sp.node][b+c] {
				comps = append(comps, c)
			}
		}
		p := newPiece(len(comps))
		for i, ci := range comps {
			p.dofs[i] = 6*sp.node + b + ci
			for j, cj := range comps {
				p.k[i*p.n+j] = sp.k * sp.axes[l][ci] * sp.axes[l][cj]
			}
		}
		out = append(out, p)
	}
	keys := make([]int, 0, len(m.foundations))
	for k := range m.foundations {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	for _, k := range keys {
		f := m.foundations[k]
		el := m.elems[k]
		if fr := s.frames[k]; fr != nil {
			for _, sub := range fr.subs {
				out = append(out, sub.groundPiece())
			}
			continue
		}
		// a shell: a third of its area to each corner (as its loads)
		p := newPiece(9)
		w := el.shell.area / 3
		for a := range 3 {
			for i := range 3 {
				p.dofs[3*a+i] = 6*el.nodes[a] + i
				for j := range 3 {
					p.k[(3*a+i)*9+3*a+j] = w * f[i][j]
				}
			}
		}
		out = append(out, p)
	}
	for _, sup := range m.surfaceSupports {
		out = append(out, sup.pieces(m.surfaceDim(), m.Analysis == "static" || m.Analysis == "buckling")...)
	}
	return out
}

// groundPiece is the foundation of a sub-element on the degrees of freedom of
// its nodes.
func (s *subElement) groundPiece() *piece {
	kf := s.groundK
	p := newPiece(12)
	copy(p.dofs, s.piece.dofs)
	var kt [12][12]float64
	for i := range kt {
		for j := range kt {
			for l := range 12 {
				kt[i][j] += kf[i][l] * s.t[l][j]
			}
		}
	}
	for i := range 12 {
		for l := range 12 {
			if s.t[l][i] == 0 {
				continue
			}
			for j := range 12 {
				p.k[i*12+j] += s.t[l][i] * kt[l][j]
			}
		}
	}
	return p
}

// stiffness is what makes the stiffness matrix: the elements and the springs.
func (s *system) stiffness() []*piece {
	all := append(append(slices.Clip(s.pieces), s.springs...), s.jointK...)
	if s.tie == nil {
		return all
	}
	if s.tied == nil { // contact: on the unknowns, with the loads of the slave nodes in it (contact.go)
		for _, p := range all {
			s.tied = append(s.tied, s.tie.transform(p))
		}
		s.tied = append(s.tied, s.tie.loads(s.nodal)...)
	}
	return s.tied
}

// springForces are the forces the springs and foundations make on the
// structure, −K·u, on each degree of freedom.
func (s *system) springForces() []float64 {
	if len(s.springs) == 0 {
		return nil
	}
	out := make([]float64, len(s.u))
	for _, p := range s.springs {
		for i, d := range p.dofs {
			out[d] += p.f[i]
			for j, e := range p.dofs {
				out[d] -= p.k[i*p.n+j] * s.u[e]
			}
		}
	}
	return out
}

// springsOfElements shares the stiffness of the springs among the first n
// pieces (the elements): for each, the part that goes to it, on its dofs (nil
// when none).
func (s *system) springsOfElements(n int) ([][]float64, error) {
	out := make([][]float64, n)
	if len(s.springs) == 0 {
		return out, nil
	}
	at := map[int][]int{} // the elements of each degree of freedom
	for i, p := range s.pieces[:n] {
		for _, d := range p.dofs {
			at[d] = append(at[d], i)
		}
	}
	for _, sp := range s.springs {
		var held []int // its degrees of freedom that move
		for _, d := range sp.dofs {
			if s.eq[d] >= 0 {
				held = append(held, d)
			}
		}
		if len(held) == 0 {
			continue
		}
		var owners []int
		for _, e := range at[held[0]] {
			if all := s.pieces[e].has(held); all {
				owners = append(owners, e)
			}
		}
		if len(owners) == 0 {
			return nil, &SolveError{"the stability limit cannot be computed (a spring outside the elements): use 2·beta ≥ gamma, which is stable for any dt"}
		}
		share := 1 / float64(len(owners))
		for _, e := range owners {
			p := s.pieces[e]
			if out[e] == nil {
				out[e] = make([]float64, len(p.k))
			}
			for a, da := range sp.dofs {
				for b, db := range sp.dofs {
					if ia, ib := p.index(da), p.index(db); ia >= 0 && ib >= 0 {
						out[e][ia*p.n+ib] += share * sp.k[a*sp.n+b]
					}
				}
			}
		}
	}
	return out, nil
}

// has tells whether a piece acts on all those degrees of freedom.
func (p *piece) has(dofs []int) bool {
	for _, d := range dofs {
		if p.index(d) < 0 {
			return false
		}
	}
	return true
}

// index is the place of a degree of freedom in a piece, or -1.
func (p *piece) index(d int) int {
	for i, x := range p.dofs {
		if x == d {
			return i
		}
	}
	return -1
}

// surfaceK tells whether the stiffness of springs is that of a surface: along its normal (n) and across it (t).
func surfaceK(c *object) bool {
	k, _ := c.m["k"].(map[string]any)
	_, n := k["n"]
	_, t := k["t"]
	return n || t
}
