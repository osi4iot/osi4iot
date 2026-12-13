package fem

import (
	"fmt"
	"math"
	"sort"
)

// Surfaces of the structure (fem/FORMAT.md §5.1d, §5.1e): the free sides of the 2D continuum, the free faces of the 3D
// one and the shells, on which the ground supports (surface springs, linear or not) and contact act.

// facet is a piece of a surface: a free side of a 2D element (2 or 3 nodes: end, end, middle), a free face of a 3D one
// (3, 4 or 6 nodes, seen from outside counter-clockwise) or a shell (its 3 corners).
type facet struct {
	elem  int
	nodes []int
	ft    *elemType // the type of a face or shell (TR03, QU04, TR06); nil for a side
	t     float64   // a side: the thickness of its element; a shell: its thickness
	shell bool
	sign  float64 // the side of a shell that the surface is: +1 along its normal, −1 against it (1 otherwise)
}

// facetOf makes the facet of a free side or face.
func (m *Model) facetOf(x edge) facet {
	f := facet{elem: x.elem, nodes: x.nodes, sign: 1}
	if x.face {
		f.ft = faceType(len(x.nodes))
	} else {
		f.t = m.elems[x.elem].sec.T
	}
	return f
}

// shellFacet makes the facet of a shell.
func (m *Model) shellFacet(k int) facet {
	el := m.elems[k]
	return facet{elem: k, nodes: el.nodes[:3], ft: elemTypes["TR03"], t: el.sec.T, shell: true, sign: 1}
}

// at gives at the natural point (a, b) of a facet its shape functions, its position and its normal: outward (a shell:
// along sign times its normal), its length the measure (area; a side: length times thickness) per unit natural measure.
func (m *Model) facetAt(f *facet, a, b float64) (n []float64, x, normal vec3) {
	if f.ft == nil {
		var dn []float64
		n, dn = lineShape(len(f.nodes), a)
		var t vec3
		for i, k := range f.nodes {
			x = x.add(m.pos(k).scale(n[i]))
			t = t.add(m.pos(k).scale(dn[i]))
		}
		turn := 1.0
		if m.axisymmetric() { // (never 0: its direction is asked too, at the axis)
			turn = m.turn(math.Max(x[0], 1e-9*t.norm()))
		}
		return n, x, vec3{t[1], -t[0], 0}.scale(f.t * turn) // the outward normal of a counter-clockwise side
	}
	pos := make([]vec3, len(f.nodes))
	for i, k := range f.nodes {
		pos[i] = m.pos(k)
	}
	n, _, _, _, _, normal = facePoint(pos, f.ft, gaussPoint{a, b, 0, 0})
	for i, p := range pos {
		x = x.add(p.scale(n[i]))
	}
	return n, x, normal.scale(f.sign)
}

// facetCorners are the natural coordinates of the nodes of a facet.
func facetCorners(f *facet) [][2]float64 {
	if f.ft == nil {
		if len(f.nodes) == 2 {
			return [][2]float64{{-1, 0}, {1, 0}}
		}
		return [][2]float64{{-1, 0}, {1, 0}, {0, 0}}
	}
	out := make([][2]float64, len(f.nodes))
	for i := range out {
		if f.ft.corners == 3 {
			out[i] = triXi[i]
		} else {
			out[i] = quadXi[i]
		}
	}
	return out
}

// facetRule is a rule of integration on a facet, its points (a, b) and weights in the natural measure: each side cut
// into cells parts, each with 2 points of Gauss; a triangle into cells² triangles with 3 points; a quadrilateral into
// cells² with 2 × 2.
func facetRule(f *facet, cells int) [][3]float64 {
	var out [][3]float64
	g := 1 / math.Sqrt(3)
	h := 1 / float64(cells)
	switch {
	case f.ft == nil:
		for c := range cells {
			mid := -1 + (2*float64(c)+1)*h
			for _, s := range []float64{-g, g} {
				out = append(out, [3]float64{mid + s*h, 0, h})
			}
		}
	case f.ft.corners == 3:
		for i := range cells {
			for j := range cells - i {
				// the upright triangle with its corner at (i, j)·h, and the one turned over beside it
				x0, y0 := float64(i)*h, float64(j)*h
				for _, p := range tri3 {
					out = append(out, [3]float64{x0 + p.xi*h, y0 + p.eta*h, p.w * h * h})
				}
				if i+j < cells-1 {
					for _, p := range tri3 {
						out = append(out, [3]float64{x0 + h - p.xi*h, y0 + h - p.eta*h, p.w * h * h})
					}
				}
			}
		}
	default:
		for i := range cells {
			for j := range cells {
				cx, cy := -1+(2*float64(i)+1)*h, -1+(2*float64(j)+1)*h
				for _, s := range []float64{-g, g} {
					for _, t := range []float64{-g, g} {
						out = append(out, [3]float64{cx + s*h, cy + t*h, h * h})
					}
				}
			}
		}
	}
	return out
}

// linearFacet tells whether a facet is of straight sides (its shape functions positive: it may be integrated at its
// nodes).
func linearFacet(f *facet) bool {
	return f.ft == nil && len(f.nodes) == 2 || f.ft != nil && f.ft.nodes == f.ft.corners
}

// surfaceLaw is the pressure p of the ground on a surface for its penetration δ (the displacement into it, less the
// gap): through the points of the table, beyond them along the slopes below and above.
type surfaceLaw struct {
	pts       [][2]float64
	low, high float64 // the slopes below the first point and above the last
}

// state is the part of the law where δ is: 0 below the first point, i between the points i − 1 and i, len(pts) above
// the last.
func (l *surfaceLaw) state(d float64) int {
	return sort.Search(len(l.pts), func(i int) bool { return l.pts[i][0] > d })
}

// affine is the law in a state: p = p0 + k·δ.
func (l *surfaceLaw) affine(s int) (p0, k float64) {
	n := len(l.pts)
	switch {
	case s == 0:
		k = l.low
		return l.pts[0][1] - k*l.pts[0][0], k
	case s >= n:
		k = l.high
		return l.pts[n-1][1] - k*l.pts[n-1][0], k
	}
	a, b := l.pts[s-1], l.pts[s]
	k = (b[1] - a[1]) / (b[0] - a[0])
	return a[1] - k*a[0], k
}

// bounds are the penetrations between which a state holds.
func (l *surfaceLaw) bounds(s int) (lo, hi float64) {
	lo, hi = math.Inf(-1), math.Inf(1)
	if s > 0 {
		lo = l.pts[s-1][0]
	}
	if s < len(l.pts) {
		hi = l.pts[s][0]
	}
	return lo, hi
}

// surfaceSupport is the ground under a surface.
type surfaceSupport struct {
	path    string
	law     surfaceLaw
	kt      float64 // the tangential stiffness, per unit area
	gap     float64
	oneWay  bool // it only pushes: kt acts only where it pushes
	linear  bool // linear both ways: no states
	points  []supportPoint
	initial int // the state of every point at the start, where it works (δ just above 0)
}

// supportPoint is a point of integration of a ground support.
type supportPoint struct {
	nodes  []int
	n      []float64 // the shape functions there
	normal vec3      // unit, into the ground
	w      float64   // area
	state  int
	delta  float64 // the last penetration and pressure, for the results
	p      float64
}

// readSurfaceSupport reads springs on the free sides or faces of the continuum (boundary) or on shells (elements):
// k {n, t} per unit area, along the normal and across it, unilateral, gap, curve [[δ, p], …].
func (m *Model) readSurfaceSupport(c *object, s *selector) {
	sup := &surfaceSupport{path: c.at("")}
	var facets []facet
	shells := c.has("elements")
	if shells {
		for _, k := range s.elements(c, "elements") {
			if m.elems[k].typ.kind != kindShell {
				c.fail("elements", "element %d is a %s: a ground support with n, t, unilateral, gap or curve is on shells (elements) or on the free sides and faces of the continuum (boundary); a foundation works both ways on frames", k, m.elems[k].typ.name)
				for _, key := range []string{"k", "unilateral", "gap", "curve", "axes"} {
					c.used[key] = true
				}
				return
			}
			facets = append(facets, m.shellFacet(k))
		}
	} else {
		for _, x := range s.boundary(c, "boundary") {
			if m.elems[x.elem].typ.kind != kindSolid {
				continue
			}
			facets = append(facets, m.facetOf(x))
		}
	}
	var kn float64
	hasN := false
	if c.has("k") {
		p := newObject(c.at("k"), c.get("k"), c.e)
		if p.m == nil {
			return
		}
		kn, hasN = p.num("n")
		sup.kt, _ = p.num("t")
		p.done()
		if kn < 0 || sup.kt < 0 {
			c.fail("k", "must not be negative")
		}
	}
	curve := c.array("curve")
	switch {
	case hasN && curve != nil:
		c.fail("k", "give the normal stiffness k.n or the curve, not both")
	case !hasN && curve == nil:
		c.fail("k", "a ground support on a surface needs k.n (per unit area, along its normal) or a curve")
	}
	sup.gap = c.numOr("gap", 0)
	if sup.gap < 0 {
		c.fail("gap", "must not be negative")
	}
	sign := 1.0
	if shells {
		// the side of the ground: + pushes along the normal of the shells (the ground below them), − against it
		switch c.str("unilateral") {
		case "+":
			sign = -1
		case "-":
		case "":
			c.fail("unilateral", `a ground support on shells needs the side of the ground: "+" (it pushes along their normal) or "-"`)
		default:
			c.fail("unilateral", `must be "+" (it pushes along the normal of the shells) or "-"`)
		}
		sup.oneWay = true
	} else if c.has("unilateral") {
		b, ok := c.get("unilateral").(bool)
		if !ok {
			c.fail("unilateral", "must be true or false on a boundary: the ground is outside it, and pushes only")
		}
		sup.oneWay = b
	}
	if curve != nil {
		for i, v := range curve {
			pt, ok := toVector(v)
			if !ok || len(pt) != 2 {
				c.fail("curve", "must be an array of [penetration, pressure] points")
				return
			}
			if i > 0 && pt[0] <= sup.law.pts[i-1][0] {
				c.fail("curve", "its penetrations must grow")
				return
			}
			if i > 0 && pt[1] < sup.law.pts[i-1][1] {
				c.fail("curve", "its pressures must not fall (a ground that softens has no unique solution here)")
				return
			}
			sup.law.pts = append(sup.law.pts, [2]float64{pt[0], pt[1]})
		}
		has0 := false
		for _, pt := range sup.law.pts {
			has0 = has0 || pt[0] == 0 && pt[1] == 0
		}
		if !has0 || len(sup.law.pts) < 2 {
			c.fail("curve", "needs two points at least, one of them [0, 0]")
			return
		}
		if sup.oneWay && sup.law.pts[0][0] < 0 {
			c.fail("curve", "a ground that only pushes starts at [0, 0]: no points of negative penetration")
			return
		}
	} else {
		sup.law = surfaceLaw{pts: [][2]float64{{0, 0}}, low: kn, high: kn}
	}
	if sup.oneWay {
		sup.law.low = 0
	}
	sup.linear = !sup.oneWay && curve == nil && sup.gap == 0
	sup.initial = sup.law.state(0) // working: just past no penetration
	for i := range facets {
		f := &facets[i]
		if shells {
			f.sign = sign
		}
		sup.points = append(sup.points, m.facetPoints(f, -1)...)
	}
	if len(sup.points) == 0 {
		return
	}
	for i := range sup.points {
		sup.points[i].state = sup.initial
	}
	if sup.gap > 0 && !sup.oneWay {
		c.fail("gap", "a gap is for a ground that only pushes (unilateral)")
	}
	m.surfaceSupports = append(m.surfaceSupports, sup)
}

// facetPoints are the points of integration of a facet for a ground support: its nodes (each with the area its
// shape function takes) if its sides are straight, else its points of Gauss. The normal into the ground is the
// outward one of a facet (shells: of its side).
func (m *Model) facetPoints(f *facet, cells int) []supportPoint {
	var out []supportPoint
	if linearFacet(f) && cells < 0 {
		corners := facetCorners(f)
		area := make([]float64, len(f.nodes))
		for _, q := range facetRule(f, 2) {
			n, _, normal := m.facetAt(f, q[0], q[1])
			for i := range n {
				area[i] += n[i] * normal.norm() * q[2]
			}
		}
		for i, c := range corners {
			_, _, normal := m.facetAt(f, c[0], c[1])
			n := make([]float64, len(f.nodes))
			n[i] = 1
			out = append(out, supportPoint{nodes: f.nodes, n: n, normal: normal.scale(1 / normal.norm()), w: area[i]})
		}
		return out
	}
	rule := facetRule(f, 1)
	if f.ft == nil {
		rule = nil
		for g, x := range line3x {
			rule = append(rule, [3]float64{x, 0, line3w[g]})
		}
	} else {
		rule = nil
		for _, g := range f.ft.massPoints() {
			rule = append(rule, [3]float64{g.xi, g.eta, g.w})
		}
	}
	for _, q := range rule {
		n, _, normal := m.facetAt(f, q[0], q[1])
		out = append(out, supportPoint{nodes: f.nodes, n: n, normal: normal.scale(1 / normal.norm()), w: normal.norm() * q[2]})
	}
	return out
}

// surfaceDim is the number of translations of the nodes of a surface.
func (m *Model) surfaceDim() int {
	if m.Dim == 2 {
		return 2
	}
	return 3
}

// penetration is the displacement of a point into the ground, less the gap, for the displacements u (6 per node).
func (sp *supportPoint) penetration(u []float64, dim int, gap float64) float64 {
	d := -gap
	for i, k := range sp.nodes {
		for c := range dim {
			d += sp.n[i] * sp.normal[c] * u[6*k+c]
		}
	}
	return d
}

// pieces are the stiffness and forces of a ground support in its present states (all as working, below its plateau,
// in an analysis other than the static one): k·N·Nᵀ·n·nᵀ along the normal, kt across it where it works, and the
// forces −p0·N·n of the affine part of its law.
func (sup *surfaceSupport) pieces(dim int, static bool) []*piece {
	var out []*piece
	for i := range sup.points {
		sp := &sup.points[i]
		state := sp.state
		if !static {
			state = sup.initial
		}
		p0, k := sup.law.affine(state)
		gap := sup.gap
		if !static {
			p0, gap = 0, 0
		}
		works := !sup.oneWay || state > 0 || k > 0
		kt := 0.0
		if works {
			kt = sup.kt
		}
		if k == 0 && kt == 0 && p0 == 0 {
			continue
		}
		nn := len(sp.nodes)
		p := newPiece(dim * nn)
		for a, na := range sp.nodes {
			for c := range dim {
				p.dofs[dim*a+c] = 6*na + c
				// the force −(p0 + k·(n·u − gap))·n per unit area
				p.f[dim*a+c] = -sp.w * sp.n[a] * sp.normal[c] * (p0 - k*gap)
			}
		}
		for a := range nn {
			for b := range nn {
				nab := sp.w * sp.n[a] * sp.n[b]
				if nab == 0 {
					continue
				}
				for c := range dim {
					for d := range dim {
						v := (k - kt) * sp.normal[c] * sp.normal[d]
						if c == d {
							v += kt
						}
						p.k[(dim*a+c)*p.n+dim*b+d] += nab * v
					}
				}
			}
		}
		out = append(out, p)
	}
	return out
}

// resetSurfaces puts every point of the ground supports where they work at the start.
func (m *Model) resetSurfaces() {
	for _, sup := range m.surfaceSupports {
		for i := range sup.points {
			sup.points[i].state = sup.initial
		}
	}
}

// updateSurfaces gives the points of the ground supports whose state is not that of their penetration in u, how far
// from it (against the largest displacement), with the change.
func (m *Model) updateSurfaces(u []float64, uMax float64) []uniChange {
	dim := m.surfaceDim()
	var out []uniChange
	for _, sup := range m.surfaceSupports {
		if sup.linear {
			continue
		}
		for i := range sup.points {
			sp := &sup.points[i]
			d := sp.penetration(u, dim, sup.gap)
			p0, k := sup.law.affine(sp.state)
			sp.delta, sp.p = d, p0+k*d
			s := sup.law.state(d)
			if s == sp.state {
				continue
			}
			lo, hi := sup.law.bounds(sp.state)
			how := math.Max(lo-d, d-hi)
			if how <= 1e-9*uMax {
				continue
			}
			out = append(out, uniChange{how / uMax, func() { sp.state = s }})
		}
	}
	return out
}

// SurfaceSupportResult tells how a ground support on a surface works: its points that push and those that do not, the
// greatest pressure and the force it makes on the structure.
type SurfaceSupportResult struct {
	Path        string     `json:"path"`
	Points      int        `json:"points"`
	Pressing    int        `json:"pressing"` // the points that push (penetration above 0)
	MaxPressure float64    `json:"maxPressure"`
	Force       [3]float64 `json:"force"`
}

// surfaceResults gives the results of the ground supports: each one's summary and the pressure at the nodes (the mean
// of its points, by the area each gives the node), nodes.groundPressure.
func (m *Model) surfaceResults(r *Result, u []float64) {
	if len(m.surfaceSupports) == 0 {
		return
	}
	dim := m.surfaceDim()
	sum, weight := make([]float64, len(m.Nodes)), make([]float64, len(m.Nodes))
	for _, sup := range m.surfaceSupports {
		out := SurfaceSupportResult{Path: sup.path, Points: len(sup.points)}
		for i := range sup.points {
			sp := &sup.points[i]
			d := sp.penetration(u, dim, sup.gap)
			p0, k := sup.law.affine(sp.state)
			if sup.linear {
				p0, k = 0, sup.law.low
			}
			p := p0 + k*d
			sp.delta, sp.p = d, p
			if d > 0 || sup.linear && p > 0 {
				out.Pressing++
			}
			out.MaxPressure = math.Max(out.MaxPressure, p)
			for c := range dim {
				out.Force[c] -= p * sp.w * sp.normal[c]
			}
			for a, na := range sp.nodes {
				if w := sp.w * math.Max(sp.n[a], 0); w > 0 {
					sum[na] += w * p
					weight[na] += w
				}
			}
		}
		r.SurfaceSupports = append(r.SurfaceSupports, out)
	}
	nodal := make([]float64, len(m.Nodes))
	for i := range nodal {
		if weight[i] > 0 {
			nodal[i] = sum[i] / weight[i]
			node := i
			r.peak("groundPressure", nodal[i], Peak{Node: &node})
		}
	}
	r.Nodes["groundPressure"] = nodal
}

// checkSurfaces tells of what the ground supports cannot do in an analysis.
func (m *Model) checkSurfaces(e *errorList) {
	nonlinear := false
	for _, sup := range m.surfaceSupports {
		nonlinear = nonlinear || !sup.linear
	}
	if !nonlinear {
		return
	}
	switch {
	case m.plastic:
		e.add("springs", "ground supports that only push, with a gap or a curve are not taken with plastic hinges or plasticity")
	case m.geo.on:
		e.add("springs", "ground supports that only push, with a gap or a curve are for geometry linear")
	case m.Analysis != "static" && m.Analysis != "buckling":
		m.warnings = append(m.warnings, fmt.Sprintf("the %s analysis takes the ground supports on surfaces as linear, with their stiffness at no penetration, both ways", m.Analysis))
	}
}

// pos is the position of a node: where the contact is being evaluated (cur, the configuration now in a nonlinear
// analysis), or as given.
func (m *Model) pos(k int) vec3 {
	if m.cur != nil {
		return m.cur[k]
	}
	return m.Nodes[k]
}
