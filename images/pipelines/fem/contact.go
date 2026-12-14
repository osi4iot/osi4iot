package fem

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// Contact between surfaces (fem/FORMAT.md §5.1e): frictionless, small sliding, by the dual mortar method (B. Wohlmuth,
// 2000; S. Hüeber and B. Wohlmuth, CMAME 194, 2005; A. Popp et al., IJNME 83, 2010). Of the two surfaces of a pair,
// the slave carries the pressure λ, interpolated by the dual shape functions Φ of its facets (∫Φⱼ·Nₖ = δⱼₖ·∫Nⱼ on each
// facet); the weighted gap of a slave node j is
//
//	g̃ⱼ = nⱼ·(Σₖ Mⱼₖ·xₖ − Dⱼ·xⱼ) − offsets,  Dⱼ = ∫Φⱼ,  Mⱼₖ = ∫Φⱼ·Nₖ (master k),
//
// over the part of the slave whose projection along its normal falls on the master, nⱼ the mean normal of its node. D
// is diagonal, so the constraint of a node in contact, g̃ⱼ = 0, gives its normal displacement from those of the master:
// nⱼ·uⱼ = Σₖ cⱼₖ·nⱼ·uₖ + g0ⱼ (cⱼₖ = Mⱼₖ/Dⱼ, Σₖ cⱼₖ = 1: a rigid motion leaves it closed). Each node in contact is
// condensed out of the equations exactly (its normal displacement is not an unknown; its tangential ones are), as the
// supports, and the static analysis finds which are in contact by an active set (the primal–dual active set of Hüeber
// and Wohlmuth, which is Newton's method): a node in contact whose pressure λⱼ = −nⱼ·Rⱼ/Dⱼ pulls leaves it, one out
// of it that would pass through the master enters it. The mortar integrals are taken in the reference geometry
// (small sliding) on each slave facet by points (its sides cut into cells), each projected along its normal onto the
// master. A side of 3 nodes has its own quadratic dual functions; a triangle of 6 nodes (∫N of its corners is 0) those
// of the modified functions of Popp et al. (IJNME 91, 2012), Ñ = T·N, its middle nodes tied through the ends of their
// sides. A master or end held by a support has its part of the contact taken out of its reaction.

// contactPair is a pair of surfaces in contact.
type contactPair struct {
	path          string
	slave, master []facet
	search        float64
	nodes         []contactNode // the slave nodes within reach of the master
	ignored       int           // the slave nodes out of reach
	// the middle nodes of the slave's triangles of 6 nodes: the ends of their sides (their displacements are those of
	// the basis of Popp et al., ũ = (u − α·(u₁ + u₂))/(1 − 2α), mortar.go)
	mids map[int][2]int
	// the penalty (contact_nl.go): the friction coefficient, the penalty given (times E/h) and that of the pair, self
	// contact (slave and master the same surface), the tangential traction of each slave node at the last state reached
	mu, penalty, eps float64
	size             float64      // the lesser mean size of the facets of the two surfaces
	heat             *conductance // the heat through it (thermal_contact.go)
	self             bool
	sided            bool   // the side of its slave shells is known (sideShells)
	method           string // auto, penalty or dual (contact_dual.go)
	held             map[int]vec3
	wear             float64         // Archard: the depth worn per unit of pressure and of slip (wear.go)
	worn             map[int]float64 // by the penalty: the depth worn at each slave node
	slid             map[int]bool    // the slave nodes that slipped to the state reached
	pen              []penaltyNode   // the slave nodes that meet the master (contact_nl.go)
}

// contactNode is a node of the slave surface with the master within reach.
type contactNode struct {
	node    int
	normal  vec3 // unit, from the slave towards the master
	d       float64
	masters []int
	c       []float64
	g0      float64 // the gap at the start
	active  bool
	// the last solution: the pressure (λ, positive pushing), the gap and the force of the master on the node
	pressure, gap float64
	force         vec3
	shear         float64 // the tangential traction (friction), and whether the node slips (contact_nl.go)
	slip          bool
	worn          float64 // the depth worn (wear.go)
}

// readContacts reads the pairs of surfaces in contact.
func (m *Model) readContacts(o *object, s *selector) {
	if !o.has("contacts") {
		o.used["contacts"] = true
		return
	}
	if !m.structural() {
		o.fail("contacts", "contact is for structural problems")
		return
	}
	o.objects("contacts", func(c *object) {
		pair := &contactPair{path: strings.TrimSuffix(c.at(""), ".")}
		surface := func(key string) []facet { return m.readSurface(c, s, key) }
		if c.has("self") {
			if c.has("slave") || c.has("master") {
				c.fail("self", "self contact is of one surface: give self, or slave and master")
				return
			}
			pair.self = true
			pair.slave = surface("self")
			for _, f := range pair.slave {
				if f.shell && m.dyn.method != "explicit" {
					c.fail("self", "self contact is of the free sides or faces of the continuum, not of shells")
					return
				}
			}
			pair.master = pair.slave
		} else {
			pair.slave, pair.master = surface("slave"), surface("master")
		}
		pair.search = c.numOr("search", 0)
		if pair.search < 0 {
			c.fail("search", "must be positive")
		}
		pair.mu = c.numOr("friction", 0)
		if pair.mu < 0 {
			c.fail("friction", "is the coefficient of friction μ: 0 or more")
		}
		m.readWear(c, pair)
		if m.coupled { // of the thermal problem
			c.used["conductance"], c.used["gapConductivity"] = true, true
		}
		pair.penalty = c.numOr("penalty", defaultContactPenalty)
		if pair.penalty <= 0 {
			c.fail("penalty", "must be positive: the penalty is that times E/h")
		}
		pair.method = c.oneOf("method", "auto", "auto", "penalty", "dual")
		if pair.method == "dual" {
			m.checkDual(c, pair)
		}
		if len(pair.slave) > 0 && len(pair.master) > 0 {
			m.contacts = append(m.contacts, pair)
		}
	})
}

// readSurface reads one of the surfaces of a contact.
func (m *Model) readSurface(c *object, s *selector, key string) []facet {
	if !c.has(key) {
		c.fail(key, "is required: {boundary: nodes} (the free sides or faces of the continuum) or {elements: shells}")
		return nil
	}
	p := newObject(c.at(key), c.get(key), c.e)
	if p.m == nil {
		return nil
	}
	defer p.done()
	var out []facet
	if !p.has("boundary") && !p.has("elements") {
		p.fail("boundary", "give boundary (the free sides or faces of the continuum), elements (shells, or the continuum: all its free sides or faces) or both (those of the elements on the boundary)")
		return nil
	}
	var of map[int]bool // the elements of the continuum the surface is of, if given
	if p.has("elements") {
		of = map[int]bool{}
		shells := 0
		ks := s.elements(p, "elements")
		for _, k := range ks {
			switch m.elems[k].typ.kind {
			case kindShell:
				shells++
				out = append(out, m.shellFacet(k))
			case kindSolid:
				of[k] = true
			default:
				p.fail("elements", "element %d is a %s: a surface is of shells or of the continuum", k, m.elems[k].typ.name)
				return nil
			}
		}
		if shells > 0 && (shells < len(ks) || p.has("boundary")) {
			p.fail("elements", "a surface of shells is of shells only, without boundary")
			return nil
		}
		if shells > 0 {
			return out
		}
	}
	var free []edge
	if p.has("boundary") {
		free = s.boundary(p, "boundary")
	} else {
		free = append(m.freeEdges(), m.freeFaces()...)
	}
	for _, x := range free {
		if m.elems[x.elem].typ.kind == kindSolid && (of == nil || of[x.elem]) {
			out = append(out, m.facetOf(x))
		}
	}
	if len(out) == 0 {
		p.fail("boundary", "no free side or face of those elements is on it")
	}
	return out
}

// settleContacts checks the pairs and builds their mortar integrals.
func (m *Model) settleContacts(e *errorList) {
	if len(m.contacts) == 0 {
		return
	}
	switch {
	case m.Analysis == "transient" && !m.geo.on && !m.coupled:
		e.add("contacts", "contact in the transient analysis needs geometry nonlinear (analysis.geometry)")
		return
	case m.Analysis != "static" && m.Analysis != "transient":
		e.add("contacts", "contact is for the static and transient analyses (the %s analysis does not take it)", m.Analysis)
		return
	}
	if m.Analysis == "transient" && m.dyn.method == "explicit" { // the contact of explicit_contact.go
		for _, pair := range m.contacts {
			if pair.method == "dual" {
				e.add(pair.path+".method", "the explicit method takes the contact by the penalty only")
				return
			}
		}
		return
	}
	m.contactNL = m.contactNonlinear()
	for _, pair := range m.contacts {
		if pair.method != "dual" {
			continue
		}
		switch {
		case !m.geo.on && m.contactNL:
			e.add(pair.path+".method", "dual with friction, self contact, plasticity or other contacts by the penalty needs geometry nonlinear (analysis.geometry)")
		case m.geo.on && (m.geo.arc || m.geo.collapse || m.geo.push != nil):
			e.add(pair.path+".method", "dual goes by load steps, not by arc length (analysis.control, collapse and pushover)")
		default:
			continue
		}
		return
	}
	if m.contactNL && !m.settleDual(e) {
		return
	}
	if m.contactNL {
		for _, pair := range m.contacts {
			m.contactPenalty(pair)
			m.penaltyIntegrals(pair) // the nodes in reach at the start, and the search
			if len(pair.pen) == 0 && !pair.self {
				e.add(pair.path, "no node of the slave surface has the master within reach (search %g): give a larger search, or check the surfaces", pair.search)
			}
		}
		return
	}
	slaveOf := map[int]int{}
	masterOf := map[int]bool{}
	for _, pair := range m.contacts {
		for _, f := range pair.master {
			for _, n := range f.nodes {
				masterOf[n] = true
			}
		}
	}
	for i, pair := range m.contacts {
		for _, f := range pair.slave {
			for _, n := range f.nodes {
				if masterOf[n] {
					e.add(pair.path+".slave", "node %d is on a master surface too: the slave nodes are on no master surface", n)
					return
				}
				if j, ok := slaveOf[n]; ok && j != i {
					e.add(pair.path+".slave", "node %d is on the slave surfaces of contacts %d and %d", n, j, i)
					return
				}
				slaveOf[n] = i
				if _, ok := m.axes[n]; ok {
					e.add(pair.path+".slave", "node %d has supports in local axes: a slave node may be held in global axes only", n)
					return
				}
				for d, v := range m.fixed[n] {
					if d < 3 && v != 0 {
						e.add(pair.path+".slave", "node %d has a prescribed displacement: a slave node may be held only at 0", n)
						return
					}
				}
			}
		}
		m.mortar(pair)
		if len(pair.nodes) == 0 {
			e.add(pair.path, "no node of the slave surface has the master within reach (search %g): give a larger search, or check the surfaces", pair.search)
		}
	}
}

// sideArea is the area of a facet; of a side, its length by the thickness (a body of revolution: the whole turn).
func (m *Model) sideArea(f *facet) float64 {
	a := 0.0
	for _, q := range facetRule(f, 1) {
		_, _, normal := m.facetAt(f, q[0], q[1])
		a += normal.norm() * q[2]
	}
	return a
}

// facetSize is the length of a side, or the square root of the area of a face.
func (m *Model) facetSize(f *facet) float64 {
	if f.ft == nil {
		a := 0.0
		for _, q := range facetRule(f, 1) {
			_, _, t, _ := m.facetFrame(f, q[0], q[1])
			a += t.norm() * q[2]
		}
		return a
	}
	return math.Sqrt(m.sideArea(f))
}

// facetFrame gives at (a, b) the shape functions, the position and the tangents of a facet.
func (m *Model) facetFrame(f *facet, a, b float64) (n []float64, x, ta, tb vec3) {
	if f.ft == nil {
		var dn []float64
		n, dn = lineShape(len(f.nodes), a)
		for i, k := range f.nodes {
			x = x.add(m.pos(k).scale(n[i]))
			ta = ta.add(m.pos(k).scale(dn[i]))
		}
		return n, x, ta, vec3{}
	}
	n, da, db := f.ft.shape(a, b)
	for i, k := range f.nodes {
		x = x.add(m.pos(k).scale(n[i]))
		ta = ta.add(m.pos(k).scale(da[i]))
		tb = tb.add(m.pos(k).scale(db[i]))
	}
	return n, x, ta, tb
}

// misses tells, before the projection, that the line x + α·dir (dir of length 1) cannot meet a side (2D) within reach:
// the side, a segment or the parabola of its 3 nodes, lies in the triangle of its Bézier points (its ends and twice the
// middle minus the mean of the ends), and those are all on one side of the line, or all farther than reach along it.
func (m *Model) misses(f *facet, x, dir vec3, reach float64) bool {
	if f.ft != nil {
		return m.missesFace(f, x, dir, reach)
	}
	p0, p1 := m.pos(f.nodes[0]), m.pos(f.nodes[1])
	pts := [3]vec3{p0, p1, p0}
	if len(f.nodes) == 3 {
		pts[2] = m.pos(f.nodes[2]).scale(2).sub(p0.add(p1).scale(0.5))
	}
	eps := 1e-6 * p1.sub(p0).norm()
	sLo, sHi, aLo, aHi := math.Inf(1), math.Inf(-1), math.Inf(1), math.Inf(-1)
	for _, p := range pts {
		d := p.sub(x)
		s, a := d[0]*dir[1]-d[1]*dir[0], d.dot(dir)
		sLo, sHi, aLo, aHi = math.Min(sLo, s), math.Max(sHi, s), math.Min(aLo, a), math.Max(aHi, a)
	}
	return sLo > eps || sHi < -eps || aLo > reach+eps || aHi < -reach-eps
}

// missesFace is misses in 3D: the box of the face seen along the line, from that of its nodes (of the points whose
// hull has it in, for one of 6 nodes).
func (m *Model) missesFace(f *facet, x, dir vec3, reach float64) bool {
	least := 0
	for c := 1; c < 3; c++ {
		if math.Abs(dir[c]) < math.Abs(dir[least]) {
			least = c
		}
	}
	var e vec3
	e[least] = 1
	u := dir.cross(e)
	u = u.scale(1 / u.norm())
	v := dir.cross(u)
	lo, hi := vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for i, k := range f.nodes {
		p := m.pos(k)
		if len(f.nodes) == 6 && i > 2 {
			e := tr6Ends[i-3]
			p = p.scale(2).sub(m.pos(f.nodes[e[0]]).add(m.pos(f.nodes[e[1]])).scale(0.5))
		}
		d := p.sub(x)
		for c, s := range [3]float64{d.dot(u), d.dot(v), d.dot(dir)} {
			lo[c], hi[c] = math.Min(lo[c], s), math.Max(hi[c], s)
		}
	}
	eps := 1e-6 * (hi[0] - lo[0] + hi[1] - lo[1] + hi[2] - lo[2])
	return lo[0] > eps || hi[0] < -eps || lo[1] > eps || hi[1] < -eps || lo[2] > reach+eps || hi[2] < -reach-eps
}

// project finds where the line x + α·n meets a facet: its natural point and α, and whether it is inside the facet.
func (m *Model) project(f *facet, x, dir vec3) (a, b, alpha float64, ok bool) {
	if f.ft != nil && f.ft.corners == 3 {
		a, b = 1.0/3, 1.0/3
	}
	found := false
	for range 30 {
		_, p, ta, tb := m.facetFrame(f, a, b)
		r := p.sub(x).sub(dir.scale(alpha))
		var da, db, dal float64
		if f.ft == nil { // 2 × 2: r + ta·da − n·dα = 0
			det := -ta[0]*dir[1] + ta[1]*dir[0]
			if det == 0 {
				return 0, 0, 0, false
			}
			da = (r[0]*dir[1] - r[1]*dir[0]) / det
			dal = (ta[1]*r[0] - ta[0]*r[1]) / det
		} else { // 3 × 3: [ta tb −n]·[da db dα] = −r
			jac := [][]float64{{ta[0], tb[0], -dir[0]}, {ta[1], tb[1], -dir[1]}, {ta[2], tb[2], -dir[2]}}
			inv := invertSmall(jac)
			if inv == nil {
				return 0, 0, 0, false
			}
			for i := range 3 {
				da -= inv[0][i] * r[i]
				db -= inv[1][i] * r[i]
				dal -= inv[2][i] * r[i]
			}
		}
		a, b, alpha = a+da, b+db, alpha+dal
		if math.Abs(da)+math.Abs(db) < 1e-12 && math.Abs(dal) <= 1e-12*(math.Abs(alpha)+ta.norm()) {
			found = true
			break
		}
		if math.Abs(a) > 10 || math.Abs(b) > 10 {
			return 0, 0, 0, false
		}
	}
	if !found { // within the rounding, or lost on a bent face
		_, p, ta, _ := m.facetFrame(f, a, b)
		if !(p.sub(x).sub(dir.scale(alpha)).norm() <= 1e-9*(math.Abs(alpha)+ta.norm())) {
			return 0, 0, 0, false
		}
	}
	const tol = 1e-9
	switch {
	case f.ft == nil:
		ok = math.Abs(a) <= 1+tol
	case f.ft.corners == 3:
		ok = a >= -tol && b >= -tol && a+b <= 1+tol
	default:
		ok = math.Abs(a) <= 1+tol && math.Abs(b) <= 1+tol
	}
	return a, b, alpha, ok
}

// facetBox is the box of the nodes of a facet.
func (m *Model) facetBox(f *facet) (lo, hi vec3) {
	lo, hi = m.pos(f.nodes[0]), m.pos(f.nodes[0])
	for _, k := range f.nodes {
		for c := range 3 {
			lo[c], hi[c] = math.Min(lo[c], m.pos(k)[c]), math.Max(hi[c], m.pos(k)[c])
		}
	}
	return lo, hi
}

// facetGrid finds the facets near a point: a grid of cells, each with the facets whose box, grown by reach, meets it.
type facetGrid struct {
	cell  float64
	cells map[[3]int][]int
}

func (m *Model) newFacetGrid(fs []facet, cell, reach float64) *facetGrid {
	g := &facetGrid{cell: cell, cells: map[[3]int][]int{}}
	for i := range fs {
		lo, hi := m.facetBox(&fs[i])
		a, b := g.at(lo.sub(vec3{reach, reach, reach})), g.at(hi.add(vec3{reach, reach, reach}))
		for x := a[0]; x <= b[0]; x++ {
			for y := a[1]; y <= b[1]; y++ {
				for z := a[2]; z <= b[2]; z++ {
					g.cells[[3]int{x, y, z}] = append(g.cells[[3]int{x, y, z}], i)
				}
			}
		}
	}
	return g
}

func (g *facetGrid) at(p vec3) [3]int {
	return [3]int{int(math.Floor(p[0] / g.cell)), int(math.Floor(p[1] / g.cell)), int(math.Floor(p[2] / g.cell))}
}

// quadAlpha is the α of the modified basis of the triangles of 6 nodes (Popp et al., IJNME 91, 2012): Ñ of a corner is
// its N plus α times those of the middles of its two sides, Ñ of a middle (1 − 2α)·N, so that every ∫Ñ is positive
// (∫N of a corner is 0) and the dual basis exists.
const quadAlpha = 0.2

// tr6Ends are the ends of the sides of a triangle of 6 nodes whose middles are its nodes 3, 4 and 5.
var tr6Ends = [3][2]int{{0, 1}, {1, 2}, {2, 0}}

// modifiedTR6 are the functions Ñ of a triangle of 6 nodes.
func modifiedTR6(n []float64) []float64 {
	out := make([]float64, 6)
	for i := range 3 {
		out[3+i] = (1 - 2*quadAlpha) * n[3+i]
	}
	for i, e := range tr6Ends {
		out[e[0]] += n[e[0]]*0 + quadAlpha*n[3+i]
		out[e[1]] += quadAlpha * n[3+i]
	}
	for i := range 3 {
		out[i] += n[i]
	}
	return out
}

// modifiedAt is the position of a slave node in the modified basis: x̃ = (x − α·(x₁ + x₂))/(1 − 2α) of a middle node.
func (pair *contactPair) modifiedAt(m *Model, k int) vec3 {
	ends, mid := pair.mids[k]
	if !mid {
		return m.pos(k)
	}
	return m.pos(k).sub(m.pos(ends[0]).add(m.pos(ends[1])).scale(quadAlpha)).scale(1 / (1 - 2*quadAlpha))
}

// contactSearch is what the integrals of a pair need: the master point that a line from a slave point meets, and the
// normals of the slave nodes (in the configuration now).
type contactSearch struct {
	dim     int
	own     []int // the nodes of the slave facet being integrated (self contact leaves out the master facets with them)
	hit     func(x, dir vec3) (facet int, a, b, alpha float64, ok bool)
	normals map[int]vec3 // unit, of the slave nodes not held along all of it
	order   []int        // the slave nodes, as found
}

// contactSearch prepares the search of a pair (and sets its search if not given, and the side of its slave shells).
func (m *Model) contactSearch(pair *contactPair) *contactSearch {
	dim := m.surfaceDim()
	size := 0.0
	for i := range pair.master {
		size += m.facetSize(&pair.master[i]) / float64(len(pair.master))
	}
	slaveSize := 0.0
	for i := range pair.slave {
		slaveSize += m.facetSize(&pair.slave[i]) / float64(len(pair.slave))
	}
	if pair.search == 0 {
		pair.search = math.Max(size, slaveSize)
	}
	thick := 0.0
	for _, f := range append(append([]facet(nil), pair.slave...), pair.master...) {
		if f.shell {
			thick = math.Max(thick, f.t)
		}
	}
	reach := pair.search + thick
	grid := m.newFacetGrid(pair.master, math.Max(size, reach), reach)
	cs := &contactSearch{dim: dim}
	solids := true // the slave has no shells (whose side towards the master is found by the search below)
	for i := range pair.slave {
		solids = solids && !pair.slave[i].shell
	}
	// the master point that the line x + α·dir meets nearest to x, within reach, on a facet that faces the slave (of
	// the continuum, both); in self contact not on the facets that share a node with the slave's (own), and no deeper
	// than a third of the slave's facets
	hit := func(x, dir vec3) (int, float64, float64, float64, bool) {
		best, ba, bb, bal := -1, 0.0, 0.0, math.Inf(1)
	next:
		for _, i := range grid.cells[grid.at(x)] {
			mf := &pair.master[i]
			if pair.self {
				for _, k := range mf.nodes {
					for _, o := range cs.own {
						if k == o {
							continue next
						}
					}
				}
			}
			if m.misses(mf, x, dir, reach) {
				continue
			}
			a, b, al, ok := m.project(mf, x, dir)
			if !ok || math.Abs(al) > reach || math.Abs(al) >= math.Abs(bal) {
				continue
			}
			switch {
			case pair.self:
				_, _, nm := m.facetAt(mf, a, b)
				if nm.dot(dir) >= 0 || al < -slaveSize/3 {
					continue
				}
			case solids && !mf.shell:
				// the faces of two bodies that touch face each other: one that faces away is the far side of a body
				// (the plate on the other side of a thin wall, seen through it), not a penetration
				if _, _, nm := m.facetAt(mf, a, b); nm.dot(dir) >= 0 {
					continue
				}
			}
			best, ba, bb, bal = i, a, b, al
		}
		return best, ba, bb, bal, best >= 0
	}
	// shells: each facet of the slave turned towards the master, once
	if !pair.sided {
		found := make([]bool, len(pair.slave))
		for i := range pair.slave {
			f := &pair.slave[i]
			if !f.shell {
				continue
			}
			_, x, normal := m.facetAt(f, 1.0/3, 1.0/3)
			if _, _, _, al, ok := hit(x, normal.scale(1/normal.norm())); ok {
				found[i] = true
				if al < 0 {
					f.sign = -1
				}
			}
		}
		if !pair.self { // (one that folds over itself finds its side as it does)
			m.sideShells(pair, found)
			pair.sided = true
		}
	}
	// the normals of the nodes: the mean of those of their facets, by area, without the directions held
	normals := map[int]vec3{}
	var order []int
	for i := range pair.slave {
		f := &pair.slave[i]
		area := math.Pow(m.facetSize(f), float64(dim-1))
		if f.ft == nil {
			area = m.sideArea(f)
		}
		for j, c := range facetCorners(f) {
			_, _, normal := m.facetAt(f, c[0], c[1])
			k := f.nodes[j]
			if _, ok := normals[k]; !ok {
				order = append(order, k)
			}
			normals[k] = normals[k].add(normal.scale(area / normal.norm()))
		}
	}
	for k, n := range normals {
		for d := range dim {
			if _, held := m.fixed[k][d]; held && !pair.penaltyMode() {
				n[d] = 0 // the exact contact ties the normal displacement: not along a direction held
			}
		}
		if n.norm() < 1e-9 {
			delete(normals, k) // held along all its normal
			continue
		}
		normals[k] = n.scale(1 / n.norm())
	}
	cs.hit, cs.normals, cs.order = hit, normals, order
	return cs
}

// sideShells turns the shells of a slave whose normal line does not meet the master (the sides of a curved sheet, one far
// from it) as those next to them that do: with the other side, the normals of the nodes between both would cancel out.
// Where none of a sheet does, all go as the one nearest to the master, towards it.
func (m *Model) sideShells(pair *contactPair, found []bool) {
	type side struct {
		facet int
		along bool // it goes from the lower node to the higher one
	}
	edges := map[[2]int][]side{}
	corners := func(i int) [3][2]int {
		n := pair.slave[i].nodes
		return [3][2]int{{n[0], n[1]}, {n[1], n[2]}, {n[2], n[0]}}
	}
	for i := range pair.slave {
		if pair.slave[i].shell {
			for _, e := range corners(i) {
				k := [2]int{min(e[0], e[1]), max(e[0], e[1])}
				edges[k] = append(edges[k], side{i, e[0] < e[1]})
			}
		}
	}
	// those known give theirs to the ones beside them
	spread := func(from []int) []int {
		for at := 0; at < len(from); at++ {
			i := from[at]
			for _, e := range corners(i) {
				both := edges[[2]int{min(e[0], e[1]), max(e[0], e[1])}]
				if len(both) != 2 { // a free edge, or a junction of several sheets
					continue
				}
				for _, o := range both {
					if found[o.facet] {
						continue
					}
					found[o.facet] = true
					pair.slave[o.facet].sign = pair.slave[i].sign
					if o.along == (e[0] < e[1]) { // numbered the other way round
						pair.slave[o.facet].sign *= -1
					}
					from = append(from, o.facet)
				}
			}
		}
		return from
	}
	var known []int
	for i := range found {
		if found[i] {
			known = append(known, i)
		}
	}
	spread(known)
	if !slices.ContainsFunc(pair.slave, func(f facet) bool { return f.shell }) {
		return
	}
	var to []vec3
	for i := range pair.master {
		_, x, _ := m.facetAt(&pair.master[i], middle(&pair.master[i]), middle(&pair.master[i]))
		to = append(to, x)
	}
	for i := range pair.slave {
		if !pair.slave[i].shell || found[i] {
			continue
		}
		// a sheet that does not see the master: its facets, with their sides relative to the first
		found[i] = true
		sheet := spread([]int{i})
		best, turn := math.Inf(1), 1.0
		for _, k := range sheet {
			_, x, normal := m.facetAt(&pair.slave[k], 1.0/3, 1.0/3)
			for _, y := range to {
				if d := y.sub(x); d.norm() < best {
					best, turn = d.norm(), math.Copysign(1, d.dot(normal))
				}
			}
		}
		for _, k := range sheet {
			pair.slave[k].sign *= turn
		}
	}
}

// middle is the natural coordinate of the middle of a facet.
func middle(f *facet) float64 {
	if f.ft != nil && f.ft.corners == 3 {
		return 1.0 / 3
	}
	return 0
}

// mortarCells is how many parts each side of a slave facet is cut into to integrate the mortar matrices.
const mortarCells = 4

// mortar builds the nodes of the slave of a pair, with their weights, masters and gaps.
func (m *Model) mortar(pair *contactPair) {
	cs := m.contactSearch(pair)
	hit, normals, order := cs.hit, cs.normals, cs.order
	type sums struct {
		d, full, off float64
		m            map[int]float64
	}
	acc := map[int]*sums{}
	for _, k := range order {
		acc[k] = &sums{m: map[int]float64{}}
	}
	for _, f := range pair.slave {
		nn := len(f.nodes)
		cs.own = f.nodes
		modified := f.ft != nil && f.ft.name == "TR06"
		if modified {
			if pair.mids == nil {
				pair.mids = map[int][2]int{}
			}
			for i, e := range tr6Ends {
				pair.mids[f.nodes[3+i]] = [2]int{f.nodes[e[0]], f.nodes[e[1]]}
			}
		}
		// the shape functions of the slave (Ñ = T·N for a triangle of 6 nodes) and position and normal there
		shape := func(a, b float64) ([]float64, vec3, vec3) {
			n, x, normal := m.facetAt(&f, a, b)
			if modified {
				n = modifiedTR6(n)
			}
			return n, x, normal
		}
		// the dual functions Φ = A·N, A = D·M⁻¹ on this facet
		me := make([][]float64, nn)
		for i := range me {
			me[i] = make([]float64, nn)
		}
		de := make([]float64, nn)
		for _, q := range facetRule(&f, 3) {
			n, _, normal := shape(q[0], q[1])
			w := normal.norm() * q[2]
			for i := range nn {
				de[i] += n[i] * w
				for j := range nn {
					me[i][j] += n[i] * n[j] * w
				}
			}
		}
		inv := invertSmall(me)
		a := make([][]float64, nn)
		for i := range a {
			a[i] = make([]float64, nn)
			for j := range nn {
				a[i][j] = de[i] * inv[i][j]
			}
		}
		for _, q := range facetRule(&f, mortarCells) {
			n, x, normal := shape(q[0], q[1])
			nr, _, _ := m.facetAt(&f, q[0], q[1])
			w := normal.norm() * q[2]
			var dir vec3
			for i, k := range f.nodes {
				dir = dir.add(normals[k].scale(nr[i]))
			}
			for i, k := range f.nodes {
				if _, ok := normals[k]; ok {
					acc[k].full += n[i] * w
				}
			}
			if dir.norm() == 0 {
				continue
			}
			dir = dir.scale(1 / dir.norm())
			if dir.dot(normal) < 0.5*normal.norm() {
				continue // a facet that does not face the master (the side of a symmetry plane, a corner)
			}
			mi, ma, mb, _, ok := hit(x, dir)
			if !ok {
				continue
			}
			mf := &pair.master[mi]
			nm, _, _ := m.facetAt(mf, ma, mb)
			off := 0.0
			if f.shell {
				off += f.t / 2
			}
			if mf.shell {
				off += mf.t / 2
			}
			for i, k := range f.nodes {
				if _, ok := normals[k]; !ok {
					continue
				}
				phi := 0.0
				for l := range nn {
					phi += a[i][l] * n[l]
				}
				s := acc[k]
				s.d += phi * w
				s.off += phi * w * off
				for j, km := range mf.nodes {
					s.m[km] += phi * nm[j] * w
				}
			}
		}
	}
	sort.Ints(order)
	for _, k := range order {
		n, ok := normals[k]
		s := acc[k]
		if !ok || s.full <= 0 || s.d < 0.3*s.full {
			pair.ignored++
			continue
		}
		node := contactNode{node: k, normal: n, d: s.d}
		keys := make([]int, 0, len(s.m))
		for km := range s.m {
			keys = append(keys, km)
		}
		sort.Ints(keys)
		var xm vec3
		for _, km := range keys {
			c := s.m[km] / s.d
			if c == 0 {
				continue
			}
			node.masters, node.c = append(node.masters, km), append(node.c, c)
			xm = xm.add(m.pos(km).scale(c))
		}
		node.g0 = n.dot(xm.sub(pair.modifiedAt(m, k))) - s.off/s.d
		pair.nodes = append(pair.nodes, node)
	}
}

// gapOf is the weighted gap of a slave node for the displacements u (6 per node).
func (pair *contactPair) gapOf(c *contactNode, u []float64, dim int) float64 {
	g := c.g0
	ends, mid := pair.mids[c.node]
	for d := range dim {
		un := u[6*c.node+d]
		if mid {
			un = (un - quadAlpha*(u[6*ends[0]+d]+u[6*ends[1]+d])) / (1 - 2*quadAlpha)
		}
		g -= c.normal[d] * un
		for i, k := range c.masters {
			g += c.c[i] * c.normal[d] * u[6*k+d]
		}
	}
	return g
}

// tieNode is a slave node in contact in the equations: its normal displacement given by those of the master, its
// tangential ones the unknowns of slots (its own degrees of freedom along the axes that are not held, reused).
type tieNode struct {
	node    int
	basis   []vec3 // the tangential directions, one per slot
	slots   []int
	gone    int // the degree of freedom of the node that is not an equation
	normal  vec3
	masters []int
	c       []float64
	h       float64
	late    bool // a middle node: its masters include slave nodes, recovered first
}

// tieSet are the slave nodes in contact.
type tieSet struct {
	dim   int
	nodes map[int]*tieNode
}

// newTies gathers the slave nodes in contact of the model.
func (m *Model) newTies() *tieSet {
	t := &tieSet{dim: m.surfaceDim(), nodes: map[int]*tieNode{}}
	for _, pair := range m.contacts {
		for i := range pair.nodes {
			c := &pair.nodes[i]
			if !c.active {
				continue
			}
			tn := &tieNode{node: c.node, normal: c.normal, masters: c.masters, c: c.c, h: c.g0}
			if ends, mid := pair.mids[c.node]; mid {
				// n·u = (1 − 2α)·(Σ c·n·uₖ + g0) + α·n·(u₁ + u₂), the ends tied in their turn if in contact
				f := 1 - 2*quadAlpha
				tn.masters, tn.c, tn.h = nil, nil, f*c.g0
				for i, k := range c.masters {
					tn.masters, tn.c = append(tn.masters, k), append(tn.c, f*c.c[i])
				}
				tn.masters, tn.c = append(tn.masters, ends[0], ends[1]), append(tn.c, quadAlpha, quadAlpha)
				tn.late = true
			}
			var free []int
			for d := range t.dim {
				if _, held := m.fixed[c.node][d]; !held {
					free = append(free, d)
				}
			}
			for _, d := range free {
				var e vec3
				e[d] = 1
				e = e.sub(c.normal.scale(c.normal.dot(e)))
				for _, b := range tn.basis {
					e = e.sub(b.scale(b.dot(e)))
				}
				if e.norm() > 1e-6 && len(tn.basis) < len(free)-1 {
					tn.basis = append(tn.basis, e.scale(1/e.norm()))
				}
			}
			for i := range tn.basis {
				tn.slots = append(tn.slots, 6*c.node+free[i])
			}
			tn.gone = 6*c.node + free[len(tn.basis)]
			t.nodes[c.node] = tn
		}
	}
	if len(t.nodes) == 0 {
		return nil
	}
	return t
}

// expand is a degree of freedom of a piece in the unknowns: u_d = Σ coef·u(dof) + g (a master that is a slave node
// in contact, the end of a side of a middle node, expanded in its turn).
func (t *tieSet) expand(d int) (dofs []int, coef []float64, g float64) {
	tn := t.nodes[d/6]
	c := d % 6
	if tn == nil || c >= t.dim {
		return []int{d}, []float64{1}, 0
	}
	for i, s := range tn.slots {
		dofs, coef = append(dofs, s), append(coef, tn.basis[i][c])
	}
	g = tn.normal[c] * tn.h
	for i, k := range tn.masters {
		for e := range t.dim {
			w := tn.normal[c] * tn.c[i] * tn.normal[e]
			ds, cs, ge := t.expand(6*k + e)
			for a := range ds {
				dofs, coef = append(dofs, ds[a]), append(coef, w*cs[a])
			}
			g += w * ge
		}
	}
	return dofs, coef, g
}

// transform gives a piece on the unknowns: K̃ = Tᵀ·K·T, f̃ = Tᵀ·(f − K·g) for its degrees of freedom u = T·ũ + g.
func (t *tieSet) transform(p *piece) *piece {
	tied := false
	for _, d := range p.dofs {
		if tn := t.nodes[d/6]; tn != nil && d%6 < t.dim {
			tied = true
			break
		}
	}
	if !tied {
		return p
	}
	index := map[int]int{}
	var dofs []int
	type term struct {
		j int
		c float64
	}
	rows := make([][]term, p.n)
	g := make([]float64, p.n)
	for i, d := range p.dofs {
		ds, cs, gi := t.expand(d)
		g[i] = gi
		for a, x := range ds {
			j, ok := index[x]
			if !ok {
				j = len(dofs)
				index[x] = j
				dofs = append(dofs, x)
			}
			rows[i] = append(rows[i], term{j, cs[a]})
		}
	}
	q := newPiece(len(dofs))
	copy(q.dofs, dofs)
	for i := range p.n {
		fi := p.f[i]
		for j := range p.n {
			fi -= p.k[i*p.n+j] * g[j]
		}
		for _, a := range rows[i] {
			q.f[a.j] += a.c * fi
		}
		for j := range p.n {
			k := p.k[i*p.n+j]
			if k == 0 {
				continue
			}
			for _, a := range rows[i] {
				for _, b := range rows[j] {
					q.k[a.j*q.n+b.j] += a.c * k * b.c
				}
			}
		}
	}
	return q
}

// loads are the nodal loads of the slave nodes in contact, as pieces (they go to the unknowns through the transform).
func (t *tieSet) loads(nodal []float64) []*piece {
	var out []*piece
	for k := range t.nodes {
		p := newPiece(t.dim)
		any := false
		for c := range t.dim {
			p.dofs[c] = 6*k + c
			p.f[c] = nodal[6*k+c]
			any = any || p.f[c] != 0
		}
		if any {
			out = append(out, t.transform(p))
		}
	}
	return out
}

// tiedLoad tells whether a nodal load is of a slave node in contact (it goes through loads).
func (t *tieSet) tiedLoad(d int) bool {
	return t != nil && t.nodes[d/6] != nil && d%6 < t.dim
}

// recover gives the slave nodes in contact their displacements, from their slots and the master.
func (t *tieSet) recover(u []float64) {
	params := map[int][]float64{} // the slots hold the tangential unknowns until their node is recovered
	for _, tn := range t.nodes {
		for _, sl := range tn.slots {
			params[tn.node] = append(params[tn.node], u[sl])
		}
	}
	for _, late := range []bool{false, true} {
		for _, tn := range t.nodes {
			if tn.late == late {
				t.recoverNode(tn, params[tn.node], u)
			}
		}
	}
}

// recoverNode gives a slave node in contact its displacement.
func (t *tieSet) recoverNode(tn *tieNode, params []float64, u []float64) {
	{
		var v vec3
		for i := range tn.slots {
			v = v.add(tn.basis[i].scale(params[i]))
		}
		un := tn.h
		for i, k := range tn.masters {
			for e := range t.dim {
				un += tn.c[i] * tn.normal[e] * u[6*k+e]
			}
		}
		v = v.add(tn.normal.scale(un))
		for c := range t.dim {
			u[6*tn.node+c] = v[c]
		}
	}
}

// contactForces keeps, for each slave node, the force of the master on it (the residual of its equations, react) and
// its pressure and gap.
func (s *system) contactForces(react []float64) {
	dim := s.m.surfaceDim()
	if s.tie != nil {
		// a master (or the end of the side of a middle node) held by a support takes its part of the contact, cₖ·λ̂·n,
		// in its residual: out of its reaction
		for _, tn := range s.tie.nodes {
			lam := 0.0
			for d := range dim {
				lam += tn.normal[d] * react[6*tn.node+d]
			}
			for i, k := range tn.masters {
				for e := range dim {
					if d := 6*k + e; s.eq[d] == -1 || s.skewHeld(k, e) {
						react[d] += tn.c[i] * tn.normal[e] * lam
					}
				}
			}
		}
	}
	for _, pair := range s.m.contacts {
		for i := range pair.nodes {
			c := &pair.nodes[i]
			c.force = vec3{}
			for d := range dim {
				c.force[d] = react[6*c.node+d]
			}
			c.gap = pair.gapOf(c, s.u, dim)
			c.pressure = 0
			if c.active {
				c.pressure = -c.normal.dot(c.force) / c.d
				c.gap = 0
			} else {
				c.force = vec3{}
			}
		}
		if pair.mids != nil { // the forces on the modified basis: R̃ = Tᵀ·R
			for i := range pair.nodes {
				c := &pair.nodes[i]
				if !c.active {
					continue
				}
				r := c.normal.dot(c.force)
				if _, mid := pair.mids[c.node]; mid {
					r *= 1 - 2*quadAlpha
				} else {
					for m, ends := range pair.mids {
						if ends[0] == c.node || ends[1] == c.node {
							r += quadAlpha * c.normal.dot(vec3{react[6*m], react[6*m+1], react[6*m+2]})
						}
					}
				}
				c.pressure = -r / c.d
			}
		}
	}
}

// resetContacts puts every slave node within reach in contact.
func (m *Model) resetContacts() {
	for _, pair := range m.contacts {
		for i := range pair.nodes {
			pair.nodes[i].active = true
		}
	}
}

// updateContacts gives the slave nodes whose state is wrong: in contact and pulling, or out of it and through the
// master (how far, against the largest pressure or displacement).
func (m *Model) updateContacts(uMax float64) []uniChange {
	pMax := 0.0
	for _, pair := range m.contacts {
		for _, c := range pair.nodes {
			pMax = math.Max(pMax, math.Abs(c.pressure))
		}
	}
	var out []uniChange
	for _, pair := range m.contacts {
		for i := range pair.nodes {
			c := &pair.nodes[i]
			switch {
			case c.active && c.pressure < -1e-9*pMax-1e-300:
				out = append(out, uniChange{-c.pressure / pMax, func() { c.active = false }})
			case !c.active && c.gap < -1e-9*uMax-1e-300:
				out = append(out, uniChange{-c.gap / uMax, func() { c.active = true }})
			}
		}
	}
	return out
}

// ContactResult tells how the pairs of surfaces touch.
type ContactResult struct {
	Pairs []ContactPairResult `json:"pairs"`
	// where the surface of each worn node is now, from the node: the depth worn, into the body (the viewer draws it)
	lost map[int]vec3
}

// ContactPairResult is a pair: its slave nodes within reach of the master and out of it, those in contact, the
// greatest pressure, the force of the master on the slave and each node's pressure and gap (positive, open).
type ContactPairResult struct {
	Path        string              `json:"path"`
	Nodes       int                 `json:"nodes"`
	OutOfReach  int                 `json:"outOfReach"`
	Active      int                 `json:"active"`
	Slipping    int                 `json:"slipping,omitempty"` // of those in contact, the ones that slip (friction)
	MaxPressure float64             `json:"maxPressure"`
	Force       [3]float64          `json:"force"`
	MaxWear     float64             `json:"maxWear,omitempty"`    // the largest depth worn and the volume
	WornVolume  float64             `json:"wornVolume,omitempty"` // (per unit thickness in 2D, as the force)
	Points      []ContactNodeResult `json:"points"`
}

// ContactNodeResult is a slave node.
type ContactNodeResult struct {
	Node     int     `json:"node"`
	Pressure float64 `json:"pressure"`
	Gap      float64 `json:"gap"`
	// with friction: the tangential traction and whether the node slips
	Shear float64 `json:"shear,omitempty"`
	Slip  bool    `json:"slip,omitempty"`
	Wear  float64 `json:"wear,omitempty"` // the depth worn
}

// contactResults adds the contact to a result: contact, nodes.contactPressure and its peak.
func (m *Model) contactResults(r *Result) {
	if len(m.contacts) == 0 {
		return
	}
	out := &ContactResult{}
	nodal, worn, wears := make([]float64, len(m.Nodes)), make([]float64, len(m.Nodes)), false
	out.lost = map[int]vec3{}
	for _, pair := range m.contacts {
		wears = wears || pair.wear > 0
		pr := ContactPairResult{Path: pair.path, Nodes: len(pair.nodes), OutOfReach: pair.ignored, Points: []ContactNodeResult{}}
		for _, c := range pair.nodes {
			if c.active {
				pr.Active++
			}
			pr.MaxPressure = math.Max(pr.MaxPressure, c.pressure)
			for d := range 3 {
				pr.Force[d] += c.force[d]
			}
			if c.pressure != 0 { // a node may be on two pairs
				nodal[c.node] = c.pressure
			}
			node := c.node
			r.peak("contactPressure", c.pressure, Peak{Node: &node})
			pr.Points = append(pr.Points, ContactNodeResult{c.node, c.pressure, c.gap, c.shear, c.slip, c.worn})
			if c.worn > 0 {
				pr.MaxWear = math.Max(pr.MaxWear, c.worn)
				pr.WornVolume += c.worn * c.d
				if c.worn > worn[c.node] {
					worn[c.node], out.lost[c.node] = c.worn, c.normal.scale(-c.worn)
				}
			}
			if c.slip {
				pr.Slipping++
			}
		}
		out.Pairs = append(out.Pairs, pr)
	}
	r.Nodes["contactPressure"] = nodal
	if wears {
		r.Nodes["wear"] = worn
		for n, w := range worn {
			r.peak("wear", w, Peak{Node: &n})
		}
	}
	r.Contact = out
}

// warnPenetration warns when, with geometry linear, the two surfaces of a pair go into each other once they are moved:
// the gap is only that of the geometry given, along its normals, so where the bodies turn, slide or flatten they can pass
// through each other though no node does in the equations. More than a tenth of the size of their sides is told.
func (m *Model) warnPenetration(r *Result) {
	ux, uy, uz := r.Nodes["ux"], r.Nodes["uy"], r.Nodes["uz"]
	if m.geo.on || ux == nil || uy == nil {
		return
	}
	m.cur = make([]vec3, len(m.Nodes))
	defer func() { m.cur = nil }()
	for k, x := range m.Nodes {
		m.cur[k] = x.add(vec3{ux[k], uy[k], 0})
		if uz != nil {
			m.cur[k][2] += uz[k]
		}
	}
	shell := func(fs []facet) bool { return slices.ContainsFunc(fs, func(f facet) bool { return f.shell }) }
	for _, pair := range m.contacts {
		size := math.Inf(1)
		for _, fs := range [][]facet{pair.slave, pair.master} {
			mean := 0.0
			for i := range fs {
				mean += m.facetSize(&fs[i]) / float64(len(fs))
			}
			size = math.Min(size, mean)
		}
		if pair.self || !(size > 0) || shell(pair.slave) || shell(pair.master) {
			continue
		}
		normals := map[int]vec3{}
		for i := range pair.slave {
			f := &pair.slave[i]
			a, b := 0.0, 0.0
			if f.ft != nil && f.ft.corners == 3 {
				a, b = 1.0/3, 1.0/3
			}
			_, _, n := m.facetAt(f, a, b)
			for _, k := range f.nodes {
				normals[k] = normals[k].add(n)
			}
		}
		// as deep as the sides of the two surfaces: farther behind, it is the other side of a thin body
		reach := size
		grid := m.newFacetGrid(pair.master, 2*size, reach)
		deepest, at := 0.0, 0
		for k, n := range normals {
			if n.norm() == 0 {
				continue
			}
			n = n.scale(1 / n.norm())
			x := m.pos(k)
			for _, i := range grid.cells[grid.at(x)] {
				f := &pair.master[i]
				if m.misses(f, x, n, reach) {
					continue
				}
				a, b, alpha, ok := m.project(f, x, n)
				if !ok || -alpha > reach || -alpha <= deepest {
					continue
				}
				if _, _, out := m.facetAt(f, a, b); out.dot(n) < 0 { // it faces the slave
					deepest, at = -alpha, k
				}
			}
		}
		if deepest > 0.1*size {
			r.Warnings = append(r.Warnings, fmt.Sprintf("%s: the two surfaces go %.3g m into each other at node %d once they are moved: with geometry linear the contact is "+
				"that of the geometry given. For these displacements use analysis.geometry \"nonlinear\" with \"method\": \"dual\" in the pair: no penetration", pair.path, deepest, at))
		}
	}
}

// describeContacts tells, for an error, the contacts that are open.
func (m *Model) describeContacts() string {
	open := 0
	for _, pair := range m.contacts {
		for _, c := range pair.nodes {
			if !c.active {
				open++
			}
		}
	}
	if open == 0 {
		return ""
	}
	return strconv.Itoa(open) + " slave nodes out of contact"
}
