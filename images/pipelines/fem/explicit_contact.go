package fem

import "math"

// explicitContact is the contact in the explicit method: each node of a slave surface against the sides (2D) or the
// triangles (3D; those that the faces are cut into) of its master, by a penalty from the mass of the node and the substep
// (stable with it), with some damping and Coulomb's friction (its sliding brought to rest in a substep at most). A shell
// touches at half its thickness, on both its sides. A face of the continuum has an outside: a node is in contact when
// it is behind it, less than a part of the size of the face (and of the thickness of its wall, for a surface that touches
// itself). Where one of the surfaces is of the continuum the nodes of the master go against the slave too: both
// share the pressure, and neither goes through a face of the other between its nodes.
type explicitContact struct {
	s      *system
	pairs  []*explicitPair
	mass   []float64
	held   []bool    // the nodes that the forces do not move
	area   []float64 // the area of the surface at each node, for the pressures
	press  []float64 // the pressure of the last forces, at the nodes
	normal []vec3    // the normal forces of the pairs with faces of the continuum, at each node
	grid   contactGrid
}

type explicitPair struct {
	pair   *contactPair
	sign   float64   // −1: the master against the slave
	nodes  []int     // the slave nodes
	half   []float64 // their half thickness (by node)
	tris   [][3]int  // the master's triangles (in 2D, sides: the third is −1)
	thick  []float64 // their half thickness
	depth  []float64 // of the continuum: how far behind a node may be; 0: a shell
	solids bool      // either surface is of the continuum
	near   map[int][]int
	active int
	force  vec3
	peak   float64
}

// solidDepth is how far behind a face of the continuum a node may be in contact with it, over the size of the least of
// the faces, and over the thickness of its wall.
const solidDepth = 0.4

func (s *system) newExplicitContact(mass []float64) *explicitContact {
	m := s.m
	if len(m.contacts) == 0 {
		return nil
	}
	nn := len(m.Nodes)
	c := &explicitContact{s: s, mass: mass, held: make([]bool, nn), area: make([]float64, nn), press: make([]float64, nn), normal: make([]vec3, nn)}
	for n := range nn {
		c.held[n] = s.eq[6*n] < 0 && s.eq[6*n+1] < 0 && s.eq[6*n+2] < 0
	}
	for _, el := range m.elems {
		if el.typ.kind != kindShell {
			continue
		}
		for _, n := range el.nodes[:3] {
			c.area[n] += el.shell.area / 3
		}
	}
	seen := map[[4]int]bool{} // the faces of the continuum whose area is counted
	for _, pair := range m.contacts {
		solids := false
		for _, fs := range [][]facet{pair.slave, pair.master} {
			for i := range fs {
				f := &fs[i]
				if f.shell {
					continue
				}
				solids = true
				key := [4]int{f.elem, f.nodes[0], f.nodes[1], f.nodes[len(f.nodes)-1]}
				if seen[key] {
					continue
				}
				seen[key] = true
				size := m.facetSize(f)
				if f.ft == nil {
					size = m.sideArea(f)
				} else {
					size *= size
				}
				for _, n := range f.nodes {
					c.area[n] += size / float64(len(f.nodes))
				}
			}
		}
		c.pairs = append(c.pairs, m.newExplicitPair(pair, pair.slave, pair.master, 1, solids))
		if solids && !pair.self {
			c.pairs = append(c.pairs, m.newExplicitPair(pair, pair.master, pair.slave, -1, solids))
		}
	}
	return c
}

func (m *Model) newExplicitPair(pair *contactPair, slave, master []facet, sign float64, solids bool) *explicitPair {
	ep := &explicitPair{pair: pair, sign: sign, solids: solids, near: map[int][]int{}}
	half := map[int]float64{}
	for _, f := range slave {
		for _, n := range f.nodes {
			t := 0.0
			if f.shell {
				t = f.t / 2
			}
			half[n] = math.Max(half[n], t)
		}
	}
	for _, n := range sortedKeys(half) {
		ep.nodes = append(ep.nodes, n)
		ep.half = append(ep.half, half[n])
	}
	least := math.Inf(1)
	for i := range master {
		least = math.Min(least, m.facetSize(&master[i]))
	}
	walls := make([]float64, len(master))
	for i := range walls {
		walls[i] = solidDepth * least
	}
	if pair.self && solids {
		_, at, normals := m.smoothPatches(master)
		for i, d := range m.wallDepths(master, at, normals, solidDepth*least) {
			walls[i] = math.Min(walls[i], d*solidDepth/selfDepth)
		}
	}
	for i := range master {
		f := &master[i]
		_, _, outward := m.facetAt(f, middle(f), middle(f))
		add := func(a, b, c int) {
			t, depth := [3]int{a, b, c}, 0.0
			half := f.t / 2
			if !f.shell {
				half, depth = 0, walls[i]
				if c >= 0 && m.pos(b).sub(m.pos(a)).cross(m.pos(c).sub(m.pos(a))).dot(outward) < 0 {
					t = [3]int{a, c, b}
				}
			}
			ep.tris, ep.thick, ep.depth = append(ep.tris, t), append(ep.thick, half), append(ep.depth, depth)
		}
		for _, part := range f.parts() {
			v := part.of(f)
			switch len(v) {
			case 2:
				add(v[0], v[1], -1)
			case 3:
				add(v[0], v[1], v[2])
			case 4:
				add(v[0], v[1], v[2])
				add(v[0], v[2], v[3])
			}
		}
	}
	if pair.self { // a node does not touch the triangles around it nor those around its neighbours
		ring := map[int]map[int]bool{}
		for _, t := range ep.tris {
			for _, a := range t {
				if ring[a] == nil {
					ring[a] = map[int]bool{}
				}
				for _, b := range t {
					if b >= 0 {
						ring[a][b] = true
					}
				}
			}
		}
		for _, n := range ep.nodes {
			var list []int
			for a := range ring[n] {
				list = append(list, a)
			}
			ep.near[n] = list
		}
	}
	return ep
}

// contactGrid finds the triangles near a point: a uniform grid of cells, each with the triangles whose box
// (widened by the reach) meets it, filled by counting.
type contactGrid struct {
	lo      vec3
	cell    float64
	nx, ny  int
	nz      int
	start   []int32
	tris    []int32
	cellsOf [][2][3]int
}

func (g *contactGrid) build(boxes [][2]vec3, cell float64) {
	lo, hi := vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for _, b := range boxes {
		for c := range 3 {
			lo[c], hi[c] = math.Min(lo[c], b[0][c]), math.Max(hi[c], b[1][c])
		}
	}
	// at most about 8 cells a triangle
	for {
		g.nx = int((hi[0]-lo[0])/cell) + 1
		g.ny = int((hi[1]-lo[1])/cell) + 1
		g.nz = int((hi[2]-lo[2])/cell) + 1
		if g.nx*g.ny*g.nz <= 8*len(boxes)+64 {
			break
		}
		cell *= 1.5
	}
	g.lo, g.cell = lo, cell
	cells := g.nx * g.ny * g.nz
	if cap(g.start) < cells+1 {
		g.start = make([]int32, cells+1)
	}
	g.start = g.start[:cells+1]
	clear(g.start)
	if cap(g.cellsOf) < len(boxes) {
		g.cellsOf = make([][2][3]int, len(boxes))
	}
	g.cellsOf = g.cellsOf[:len(boxes)]
	for t, b := range boxes {
		a, z := g.at(b[0]), g.at(b[1])
		g.cellsOf[t] = [2][3]int{a, z}
		for i := a[0]; i <= z[0]; i++ {
			for j := a[1]; j <= z[1]; j++ {
				for k := a[2]; k <= z[2]; k++ {
					g.start[g.index(i, j, k)+1]++
				}
			}
		}
	}
	for i := 1; i <= cells; i++ {
		g.start[i] += g.start[i-1]
	}
	total := int(g.start[cells])
	if cap(g.tris) < total {
		g.tris = make([]int32, total)
	}
	g.tris = g.tris[:total]
	fill := make([]int32, cells)
	for t := range boxes {
		a, z := g.cellsOf[t][0], g.cellsOf[t][1]
		for i := a[0]; i <= z[0]; i++ {
			for j := a[1]; j <= z[1]; j++ {
				for k := a[2]; k <= z[2]; k++ {
					q := g.index(i, j, k)
					g.tris[g.start[q]+fill[q]] = int32(t)
					fill[q]++
				}
			}
		}
	}
}

func (g *contactGrid) at(x vec3) (c [3]int) {
	n := [3]int{g.nx, g.ny, g.nz}
	for i := range 3 {
		c[i] = min(max(int((x[i]-g.lo[i])/g.cell), 0), n[i]-1)
	}
	return c
}

func (g *contactGrid) index(i, j, k int) int { return (k*g.ny+j)*g.nx + i }

// near gives the triangles of the cell of a point (none outside the grid).
func (g *contactGrid) near(x vec3) []int32 {
	for i, n := range [3]int{g.nx, g.ny, g.nz} {
		if x[i] < g.lo[i] || x[i] > g.lo[i]+float64(n)*g.cell {
			return nil
		}
	}
	c := g.at(x)
	q := g.index(c[0], c[1], c[2])
	return g.tris[g.start[q]:g.start[q+1]]
}

// closestBary is the point of the triangle abc nearest to x and its area coordinates (C. Ericson, *Real-Time
// Collision Detection*, §5.1.5).
func closestBary(x, a, b, c vec3) (vec3, [3]float64) {
	ab, ac, ax := b.sub(a), c.sub(a), x.sub(a)
	d1, d2 := ab.dot(ax), ac.dot(ax)
	if d1 <= 0 && d2 <= 0 {
		return a, [3]float64{1, 0, 0}
	}
	bx := x.sub(b)
	d3, d4 := ab.dot(bx), ac.dot(bx)
	if d3 >= 0 && d4 <= d3 {
		return b, [3]float64{0, 1, 0}
	}
	vc := d1*d4 - d3*d2
	if vc <= 0 && d1 >= 0 && d3 <= 0 {
		v := d1 / (d1 - d3)
		return a.add(ab.scale(v)), [3]float64{1 - v, v, 0}
	}
	cx := x.sub(c)
	d5, d6 := ab.dot(cx), ac.dot(cx)
	if d6 >= 0 && d5 <= d6 {
		return c, [3]float64{0, 0, 1}
	}
	vb := d5*d2 - d1*d6
	if vb <= 0 && d2 >= 0 && d6 <= 0 {
		w := d2 / (d2 - d6)
		return a.add(ac.scale(w)), [3]float64{1 - w, 0, w}
	}
	va := d3*d6 - d5*d4
	if va <= 0 && d4-d3 >= 0 && d5-d6 >= 0 {
		w := (d4 - d3) / ((d4 - d3) + (d5 - d6))
		return b.add(c.sub(b).scale(w)), [3]float64{0, 1 - w, w}
	}
	den := 1 / (va + vb + vc)
	v, w := vb*den, vc*den
	return a.add(ab.scale(v)).add(ac.scale(w)), [3]float64{1 - v - w, v, w}
}

// touch is a slave node against a triangle.
type touch struct {
	t   int
	d   float64 // the distance to it
	dir vec3    // where it is pushed towards
	w   [3]float64
	pen float64 // how deep it is (of the continuum: less than 0, how far in front of it)
}

// solid finds how a node at x is against a face of the continuum: in front of it or behind, by the normal of the face or, at
// a side or a corner of it, the mean of those that meet there (normals, by node).
func (ep *explicitPair) solid(t int, x, q, face vec3, w [3]float64, half float64, normals map[int]vec3) (touch, bool) {
	const edge = 1e-9
	n := face
	tri := ep.tris[t]
	if w[0] < edge || w[1] < edge || tri[2] >= 0 && w[2] < edge {
		n = vec3{}
		for i, a := range tri {
			if a >= 0 {
				n = n.add(normals[a].scale(w[i]))
			}
		}
		n = n.scale(1 / n.norm())
		// behind a side, but beside it: past the border of a surface that ends there, not in the body
		if v := x.sub(q); v.dot(n) < 0 && -v.dot(n) < 0.7*v.norm() {
			return touch{}, false
		}
	}
	gap := x.sub(q)
	d := gap.norm()
	dir := face
	side := 1.0
	if d > 0 {
		dir = gap.scale(1 / d)
		if gap.dot(n) < 0 {
			side, dir = -1, dir.scale(-1)
		}
	}
	if side < 0 && d > ep.depth[t] || side > 0 && d > half+ep.depth[t] {
		return touch{}, false
	}
	return touch{t, d, dir, w, half - side*d}, true
}

// forces adds the contact forces of the state now (p) to f, from the velocities v of the half step before; h is the
// substep.
func (c *explicitContact) forces(p *geoProblem, v []float64, f []float64, h float64) {
	pos := func(n int) vec3 { return p.x0[n].add(p.disp(n)) }
	vel := func(n int) vec3 { return vec3{v[6*n], v[6*n+1], v[6*n+2]} }
	clear(c.press)
	clear(c.normal)
	for _, ep := range c.pairs {
		ep.active, ep.force, ep.peak = 0, vec3{}, 0
		reach, size := 0.0, 0.0
		boxes := make([][2]vec3, len(ep.tris))
		faces := make([]vec3, len(ep.tris)) // their unit normals (of the continuum)
		normals := map[int]vec3{}
		widest := maxHalf(ep.half)
		for t, tri := range ep.tris {
			a, b := pos(tri[0]), pos(tri[1])
			cc := b
			if tri[2] >= 0 {
				cc = pos(tri[2])
			}
			lo, hi := a, a
			for _, x := range []vec3{b, cc} {
				for i := range 3 {
					lo[i], hi[i] = math.Min(lo[i], x[i]), math.Max(hi[i], x[i])
				}
			}
			r := ep.thick[t] + ep.depth[t] + widest
			reach = math.Max(reach, r)
			size = math.Max(size, math.Max(hi[0]-lo[0], math.Max(hi[1]-lo[1], hi[2]-lo[2])))
			for i := range 3 {
				lo[i] -= r
				hi[i] += r
			}
			boxes[t] = [2]vec3{lo, hi}
			if ep.depth[t] == 0 {
				continue
			}
			if tri[2] < 0 {
				e := b.sub(a)
				faces[t] = vec3{e[1], -e[0]}.scale(1 / e.norm())
				normals[tri[0]], normals[tri[1]] = normals[tri[0]].add(faces[t]), normals[tri[1]].add(faces[t])
				continue
			}
			n := b.sub(a).cross(cc.sub(a))
			faces[t] = n.scale(1 / n.norm())
			x := [3]vec3{a, b, cc}
			for i, k := range tri { // by the angle of the face there (Bærentzen and Aanæs, IEEE TVCG 11, 2005)
				e1, e2 := x[(i+1)%3].sub(x[i]), x[(i+2)%3].sub(x[i])
				normals[k] = normals[k].add(faces[t].scale(math.Atan2(e1.cross(e2).norm(), e1.dot(e2))))
			}
		}
		c.grid.build(boxes, math.Max(size, 2*reach))
		// the nearest triangle to each node on each side of it; then the forces, in order
		touches := make([][2]touch, len(ep.nodes))
		parallelFor(len(ep.nodes), 64, func(k int) {
			n := ep.nodes[k]
			x := pos(n)
			best := &touches[k]
			best[0].t, best[1].t = -1, -1
			for _, t32 := range c.grid.near(x) {
				t := int(t32)
				tri := ep.tris[t]
				if tri[0] == n || tri[1] == n || tri[2] == n {
					continue
				}
				if ep.pair.self && touchesRing(ep.near[n], tri) {
					continue
				}
				var q vec3
				var w [3]float64
				if tri[2] < 0 {
					q, w = closestOnSide(x, pos(tri[0]), pos(tri[1]))
				} else {
					q, w = closestBary(x, pos(tri[0]), pos(tri[1]), pos(tri[2]))
				}
				var cand touch
				apart := 0.0 // two faces push a node at once if their directions are apart: by more than a right angle (shells)
				if ep.depth[t] > 0 {
					var ok bool
					if cand, ok = ep.solid(t, x, q, faces[t], w, ep.half[k], normals); !ok {
						continue
					}
					apart = 0.5 // the two faces of a corner that goes inwards
				} else {
					gap := x.sub(q)
					d := gap.norm()
					reachT := ep.half[k] + ep.thick[t]
					if d >= reachT || d == 0 {
						continue
					}
					cand = touch{t, d, gap.scale(1 / d), w, reachT - d}
				}
				switch {
				case best[0].t < 0 || cand.d < best[0].d:
					if best[0].t >= 0 && best[0].dir.dot(cand.dir) < apart {
						best[1] = best[0]
					}
					best[0] = cand
				case best[0].dir.dot(cand.dir) < apart && (best[1].t < 0 || cand.d < best[1].d):
					best[1] = cand
				}
			}
		})
		stiffness := contactStiffness
		if ep.solids {
			stiffness = solidStiffness
		}
		for k, n := range ep.nodes {
			for _, b := range touches[k] {
				if b.t < 0 || b.pen <= 0 {
					if ep.solids {
						break // in front of the nearest face: behind none
					}
					continue
				}
				tri := ep.tris[b.t]
				mt, rigid := 0.0, true
				for i, a := range tri {
					if a >= 0 && b.w[i] > 0 {
						mt += b.w[i] * c.mass[a]
						rigid = rigid && c.held[a]
					}
				}
				me := c.mass[n] * mt / (c.mass[n] + mt)
				switch {
				case c.held[n] && rigid:
					continue
				case mt <= 0 || rigid:
					me = c.mass[n]
				case c.mass[n] <= 0 || c.held[n]:
					me = mt
				}
				k := stiffness * me / (h * h)
				rel := vel(n)
				for i, a := range tri {
					if a >= 0 {
						rel = rel.sub(vel(a).scale(b.w[i]))
					}
				}
				vn := rel.dot(b.dir)
				fn := k*b.pen - 2*contactDamping*math.Sqrt(k*me)*vn
				if fn <= 0 {
					continue
				}
				force := b.dir.scale(fn)
				if mu := ep.pair.mu; mu > 0 {
					vt := rel.sub(b.dir.scale(vn))
					if st := vt.norm(); st > 0 {
						ft := math.Min(mu*fn, me*st/h)
						force = force.sub(vt.scale(ft / st))
					}
				}
				if ep.solids {
					c.normal[n] = c.normal[n].add(b.dir.scale(fn))
				}
				for i := range 3 {
					f[6*n+i] -= force[i]
					for j, a := range tri {
						if a >= 0 {
							f[6*a+i] += b.w[j] * force[i]
							if ep.solids {
								c.normal[a][i] -= b.w[j] * fn * b.dir[i]
							}
						}
					}
				}
				ep.active++
				ep.force = ep.force.add(force)
				if c.area[n] > 0 && !ep.solids {
					pr := fn / c.area[n]
					c.press[n] += pr
					ep.peak = math.Max(ep.peak, c.press[n])
				}
			}
		}
	}
	for n, f := range c.normal {
		if f != (vec3{}) && c.area[n] > 0 {
			c.press[n] += f.norm() / c.area[n]
		}
	}
}

// closestOnSide is the point of the segment ab nearest to x and its coordinates.
func closestOnSide(x, a, b vec3) (vec3, [3]float64) {
	e := b.sub(a)
	s := math.Max(0, math.Min(1, x.sub(a).dot(e)/e.dot(e)))
	return a.add(e.scale(s)), [3]float64{1 - s, s, 0}
}

func maxHalf(x []float64) float64 {
	m := 0.0
	for _, v := range x {
		m = math.Max(m, v)
	}
	return m
}

// touchesRing tells whether a triangle has a node of the ring.
func touchesRing(ring []int, tri [3]int) bool {
	for _, a := range ring {
		if tri[0] == a || tri[1] == a || tri[2] == a {
			return true
		}
	}
	return false
}

func (c *explicitContact) pressures() []float64 { return append([]float64(nil), c.press...) }

func (c *explicitContact) result() *ContactResult {
	out := &ContactResult{}
	for _, ep := range c.pairs {
		if ep.sign < 0 { // the master against the slave: of the pair before
			last := &out.Pairs[len(out.Pairs)-1]
			for i := range 3 {
				last.Force[i] -= ep.force[i]
			}
			continue
		}
		r := ContactPairResult{Path: ep.pair.path, Nodes: len(ep.nodes), Active: ep.active,
			MaxPressure: ep.peak, Force: [3]float64{ep.force[0], ep.force[1], ep.force[2]}, Points: []ContactNodeResult{}}
		if ep.solids { // with what the nodes of the master press on them
			r.Active = 0
			for _, n := range ep.nodes {
				if c.press[n] > 0 {
					r.Active++
					r.MaxPressure = math.Max(r.MaxPressure, c.press[n])
				}
			}
		}
		out.Pairs = append(out.Pairs, r)
	}
	return out
}
