package fem

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// The loads and the supports in the viewer: two meshes, <name>_loads (arrows) and <name>_supports (a pyramid
// under a node held in some direction, a cube at one held in all, a spring at an elastic support or on the ground),
// which the viewer draws with their own colours, without results, and moves with the deformation. Only in
// structural models; options.symbols: false leaves them out. The bars are drawn as solids of their sections: the
// symbols on them are moved to their surface (an arrow ends on the face where its load comes in, a support is under
// the bottom face), so that the solid does not hide them; the viewer moves them back when it draws the bars as lines
// (lifts).

// maxSymbols bounds the arrows of the distributed loads and the springs of the ground, which are spread over the
// elements: the live updates must fit in a message. The pressures on the shells are fewer: they are many elements.
const (
	maxSymbols      = 200
	maxShellSymbols = 120
)

// The pieces and the sides of the arcs of the moments, by how many are drawn: many are small, and smooth arcs would take
// too much of the file and of the messages.
func arcPieces(arcs int) (pieces, sides int) {
	switch {
	case arcs <= 12:
		return 40, 6
	case arcs <= 40:
		return 24, 3
	}
	return 16, 3
}

type symbolMesh struct {
	x *viewerExporter
	v *viewerMesh
	// how many arcs it has (arcPieces)
	arcs int
}

// label names the symbol whose points come next: the pointer shows it.
func (s symbolMesh) label(text string) {
	s.v.labels = append(s.v.labels, text)
	s.v.tag = len(s.v.labels)
}

// at adds a point of the model, which moves as the given nodes (their mean), or, on a bar, as its deformed axis.
func (s symbolMesh) at(p vec3, nodes []int) int {
	i := s.v.point(s.x.place(p))
	s.v.labelOf = append(s.v.labelOf, s.v.tag)
	s.v.lifts = append(s.v.lifts, s.x.place(s.v.lift))
	for k := range s.x.states {
		st := &s.x.states[k]
		var d vec3
		if s.v.onBar > 0 && s.x.s.per == 6 {
			d = s.x.barDisp(st, s.v.onBar-1, p)
		} else {
			for _, n := range nodes {
				d = d.add(s.x.nodeDisp(st, n))
			}
			if len(nodes) > 0 {
				d = d.scale(1 / float64(len(nodes)))
			}
		}
		s.v.displace(k, s.x.place(d))
	}
	return i
}

// barDisp is the displacement of the axis of the bar k at the point nearest to p: between those of the stations
// around it, as the deformed bar is drawn (a bar of one element between two supports bends between them).
func (x *viewerExporter) barDisp(st *viewerState, k int, p vec3) vec3 {
	el := x.m.elems[k]
	at := x.stationsOf(k)
	s := math.Max(0, math.Min(el.bar.L, p.sub(el.bar.a).dot(el.bar.axes[0])))
	i := 0
	for i+2 < len(at) && s > at[i+1] {
		i++
	}
	a, b := x.motion(st, k, i, 0, 0, 0), x.motion(st, k, i+1, 0, 0, 0)
	if !(at[i+1] > at[i]) {
		return a
	}
	t := math.Max(0, math.Min(1, (s-at[i])/(at[i+1]-at[i])))
	return a.add(b.sub(a).scale(t))
}

// across gives two unit vectors perpendicular to d and to each other.
func across(d vec3) (vec3, vec3) {
	ref := vec3{0, 0, 1}
	if math.Abs(d[2]) > 0.9 {
		ref = vec3{1, 0, 0}
	}
	a := d.cross(ref)
	a = a.scale(1 / a.norm())
	return a, d.cross(a)
}

// prism adds a prism of three sides from p to q, of radius r.
func (s symbolMesh) prism(p, q vec3, r float64, nodes []int) {
	d := q.sub(p)
	if d.norm() == 0 {
		return
	}
	a, b := across(d.scale(1 / d.norm()))
	var lo, hi [3]int
	for k := range 3 {
		th := 2 * math.Pi * float64(k) / 3
		off := a.scale(r * math.Cos(th)).add(b.scale(r * math.Sin(th)))
		lo[k], hi[k] = s.at(p.add(off), nodes), s.at(q.add(off), nodes)
	}
	for k := range 3 {
		n := (k + 1) % 3
		s.v.triangle(lo[k], lo[n], hi[n])
		s.v.triangle(lo[k], hi[n], hi[k])
	}
	s.v.triangle(lo[0], lo[2], lo[1])
	s.v.triangle(hi[0], hi[1], hi[2])
}

// cone adds a cone of six sides, from a base of radius r at p to its apex at q.
func (s symbolMesh) cone(p, q vec3, r float64, nodes []int) {
	d := q.sub(p)
	if d.norm() == 0 {
		return
	}
	a, b := across(d.scale(1 / d.norm()))
	apex, centre := s.at(q, nodes), s.at(p, nodes)
	var ring [6]int
	for k := range ring {
		th := 2 * math.Pi * float64(k) / 6
		ring[k] = s.at(p.add(a.scale(r*math.Cos(th))).add(b.scale(r*math.Sin(th))), nodes)
	}
	for k := range ring {
		n := (k + 1) % 6
		s.v.triangle(ring[k], ring[n], apex)
		s.v.triangle(ring[n], ring[k], centre)
	}
}

// arrow adds an arrow of length l that ends at tip, along dir.
func (s symbolMesh) arrow(tip, dir vec3, l float64, nodes []int) {
	if dir.norm() == 0 || l <= 0 {
		return
	}
	dir = dir.scale(1 / dir.norm())
	tail, base := tip.sub(dir.scale(l)), tip.sub(dir.scale(0.3*l))
	s.prism(tail, base, 0.035*l, nodes)
	s.cone(base, tip, 0.1*l, nodes)
}

// box adds a cube of half side h centred at c.
func (s symbolMesh) box(c vec3, h float64, nodes []int) {
	var p [8]int
	for k := range p {
		off := vec3{-h, -h, -h}
		for a := range 3 {
			if k>>a&1 == 1 {
				off[a] = h
			}
		}
		p[k] = s.at(c.add(off), nodes)
	}
	for _, f := range [6][4]int{{0, 2, 3, 1}, {4, 5, 7, 6}, {0, 1, 5, 4}, {2, 6, 7, 3}, {0, 4, 6, 2}, {1, 3, 7, 5}} {
		s.v.triangle(p[f[0]], p[f[1]], p[f[2]])
		s.v.triangle(p[f[0]], p[f[2]], p[f[3]])
	}
}

// cylinder adds a cylinder of radius r from p to q, with the given sides.
func (s symbolMesh) cylinder(p, q vec3, r float64, sides int, nodes []int) {
	d := q.sub(p)
	a, b := across(d.scale(1 / d.norm()))
	lo, hi := make([]int, sides), make([]int, sides)
	for k := range sides {
		th := 2 * math.Pi * (float64(k) + 0.5) / float64(sides)
		off := a.scale(r * math.Cos(th)).add(b.scale(r * math.Sin(th)))
		lo[k], hi[k] = s.at(p.add(off), nodes), s.at(q.add(off), nodes)
	}
	for k := range sides {
		n := (k + 1) % sides
		s.v.triangle(lo[k], lo[n], hi[n])
		s.v.triangle(lo[k], hi[n], hi[k])
		if k > 0 && k+1 < sides {
			s.v.triangle(lo[0], lo[k+1], lo[k])
			s.v.triangle(hi[0], hi[k], hi[k+1])
		}
	}
}

// sphere adds a sphere of radius r centred at c, with the given sides around and rows of points between its poles.
func (s symbolMesh) sphere(c vec3, r float64, sides, rows int, nodes []int) {
	top, bottom := s.at(c.add(vec3{0, 0, r}), nodes), s.at(c.add(vec3{0, 0, -r}), nodes)
	ring := make([][]int, rows)
	for i := range ring {
		sin, cos := math.Sincos(math.Pi * float64(i+1) / float64(rows+1))
		for k := range sides {
			sk, ck := math.Sincos(2 * math.Pi * float64(k) / float64(sides))
			ring[i] = append(ring[i], s.at(c.add(vec3{r * sin * ck, r * sin * sk, r * cos}), nodes))
		}
	}
	for k := range sides {
		n := (k + 1) % sides
		s.v.triangle(top, ring[0][k], ring[0][n])
		for i := 0; i+1 < rows; i++ {
			s.v.triangle(ring[i][k], ring[i+1][k], ring[i+1][n])
			s.v.triangle(ring[i][k], ring[i+1][n], ring[i][n])
		}
		s.v.triangle(bottom, ring[rows-1][n], ring[rows-1][k])
	}
}

// rollerSides are the sides of the cylinders and of the spheres under the movable supports, and the rows of points of
// these: fewer when there are many supports (the symmetry plane of a solid), so that a live message stays small. 0: a
// plate in their place.
func rollerSides(supports int) (cylinder, sphere, rows int) {
	switch {
	case supports <= 30:
		return 14, 10, 5
	case supports <= 100:
		return 8, 6, 3
	case supports <= 300:
		return 4, 4, 1
	}
	return 0, 0, 0
}

// pyramid adds a pyramid of square base, half side h, at base, and its apex at apex.
func (s symbolMesh) pyramid(apex, base vec3, h float64, nodes []int) {
	d := apex.sub(base)
	a, b := across(d.scale(1 / d.norm()))
	top := s.at(apex, nodes)
	var c [4]int
	for k := range c {
		sa, sb := []float64{-1, 1, 1, -1}[k], []float64{-1, -1, 1, 1}[k]
		c[k] = s.at(base.add(a.scale(sa*h)).add(b.scale(sb*h)), nodes)
	}
	for k := range c {
		s.v.triangle(c[k], c[(k+1)%4], top)
	}
	s.v.triangle(c[0], c[2], c[1])
	s.v.triangle(c[0], c[3], c[2])
}

// filled makes sure that a mesh has a triangle (without area), so that the viewer always has the same meshes.
func (s symbolMesh) filled(at vec3) {
	if len(s.v.vertices) > 0 {
		return
	}
	p := s.at(at, nil)
	s.v.part(p, p, p, 0)
}

// surface tells how far the solids of the bars given reach from p in the direction u (a unit vector): from the
// point of the axis of each that is nearest to p, as far as its section goes that way (0 without bars).
func (x *viewerExporter) surface(p, u vec3, bars []int) float64 {
	reach := 0.0
	for _, k := range bars {
		el := x.m.elems[k]
		if el.bar == nil {
			continue
		}
		t := math.Max(0, math.Min(el.bar.L, p.sub(el.bar.a).dot(el.bar.axes[0])))
		q := el.bar.a.add(el.bar.axes[0].scale(t)).sub(p)
		for _, c := range x.profile(el) {
			reach = math.Max(reach, q.add(el.bar.toGlobal(vec3{0, c[0], c[1]})).dot(u))
		}
	}
	return reach
}

// onSurface moves a point of a symbol from p to the surface of the bars, in the direction u (any length).
func (x *viewerExporter) onSurface(p, u vec3, bars []int) vec3 {
	if u.norm() == 0 || len(bars) == 0 {
		return p
	}
	u = u.scale(1 / u.norm())
	return p.add(u.scale(x.surface(p, u, bars)))
}

// symbolSize is the size of the symbols: a part of the size of the model.
func (x *viewerExporter) symbolSize() (size float64, centre vec3) {
	lo, hi := x.m.Nodes[0], x.m.Nodes[0]
	for _, n := range x.m.Nodes {
		for a := range 3 {
			lo[a], hi[a] = math.Min(lo[a], n[a]), math.Max(hi[a], n[a])
		}
	}
	return hi.sub(lo).norm(), lo.add(hi).scale(0.5)
}

// down is the vertical downwards of the model: −z in 3D, −y in 2D.
func (x *viewerExporter) down() vec3 {
	if x.m.Dim == 2 {
		return vec3{0, -1, 0}
	}
	return vec3{0, 0, -1}
}

func (x *viewerExporter) symbols() {
	if !x.m.structural() || !x.p.symbols || len(x.m.Nodes) == 0 {
		return
	}
	size, centre := x.symbolSize()
	if size == 0 {
		size = 1
	}
	x.barsAt = map[int][]int{}
	for k, el := range x.m.elems {
		if el.bar != nil && !el.hidden() {
			for _, n := range el.nodes {
				x.barsAt[n] = append(x.barsAt[n], k)
			}
		}
	}
	x.boundaryNormals()
	if x.content != nil {
		// the loads of each case; the reactions are those of a state alone
		x.caseArrows(size, centre)
		supports := symbolMesh{x: x, v: x.mesh("_supports")}
		supports.v.symbols = "supports"
		x.spinArrow(supports, size)
		x.supportSymbols(supports, size)
		x.hingeSymbols(supports, size)
		x.lineHingeSymbols(supports, size)
		supports.filled(centre)
		return
	}
	loads := symbolMesh{x: x, v: x.mesh("_loads")}
	loads.v.symbols = "loads"
	supports := symbolMesh{x: x, v: x.mesh("_supports")}
	supports.v.symbols = "supports"
	reactions := symbolMesh{x: x, v: x.mesh("_reactions")}
	reactions.v.symbols = "reactions"
	moments := symbolMesh{x: x, v: x.mesh("_reaction_moments")}
	moments.v.symbols = "reaction_moments"
	x.loadArrows(loads, size)
	x.spinArrow(loads, size)
	x.supportSymbols(supports, size)
	x.hingeSymbols(supports, size)
	x.plasticSymbols(supports, size)
	x.lineHingeSymbols(supports, size)
	x.reactionArrows(reactions, moments, size)
	for _, s := range []symbolMesh{loads, supports, reactions, moments} {
		s.filled(centre)
	}
}

// boundaryNormals finds the outward normal of the boundary of the continuum at its nodes (not those of bars): the
// mean of the normals of the free edges of the 2D elements (the free faces of the 3D ones) on the node, of those
// whose nodes are all held if there are any (along a held side, the normal of that side, also at its ends), and the
// distance to the nearest node of those sides.
func (x *viewerExporter) boundaryNormals() {
	m := x.m
	x.outward, x.spacing = map[int]vec3{}, map[int]float64{}
	var sides []edge
	if m.Dim == 2 {
		for _, e := range m.freeEdges() {
			if m.elems[e.elem].typ.kind == kindSolid {
				sides = append(sides, e)
			}
		}
	} else {
		sides = m.freeFaces()
	}
	if len(sides) == 0 {
		return
	}
	held := map[int]bool{}
	for n := range m.fixed {
		held[n] = true
	}
	for _, sp := range m.springs {
		held[sp.node] = true
	}
	all, onHeld := map[int][]vec3{}, map[int][]vec3{}
	for _, e := range sides {
		corners := e.nodes[:faceCorners(e)]
		a, b := m.Nodes[corners[0]], m.Nodes[corners[1]]
		var normal, centre vec3
		if e.face {
			normal = b.sub(a).cross(m.Nodes[corners[2]].sub(a))
		} else {
			normal = vec3{b[1] - a[1], a[0] - b[0], 0}
		}
		for _, n := range corners {
			centre = centre.add(m.Nodes[n].scale(1 / float64(len(corners))))
		}
		// out of its element, whatever the order of its nodes
		var inside vec3
		el := m.elems[e.elem]
		for _, n := range el.nodes {
			inside = inside.add(m.Nodes[n].scale(1 / float64(len(el.nodes))))
		}
		if normal.dot(centre.sub(inside)) < 0 {
			normal = normal.scale(-1)
		}
		if l := normal.norm(); l > 0 {
			normal = normal.scale(1 / l)
		} else {
			continue
		}
		allHeld := true
		for _, n := range corners {
			allHeld = allHeld && held[n]
		}
		for _, n := range corners {
			if len(x.barsAt[n]) > 0 {
				continue
			}
			all[n] = append(all[n], normal)
			if allHeld {
				onHeld[n] = append(onHeld[n], normal)
				for _, o := range corners {
					if d := m.Nodes[o].sub(m.Nodes[n]).norm(); o != n && d > 0 {
						if s, ok := x.spacing[n]; !ok || d < s {
							x.spacing[n] = d
						}
					}
				}
			}
		}
	}
	down := x.down()
	for n, normals := range all {
		if held := onHeld[n]; len(held) > 0 {
			normals = held
		}
		if v, ok := outwardOf(normals, down); ok {
			x.outward[n] = v
		}
	}
}

// outwardOf is the outward direction of a node from the normals of its sides: their mean on a smooth boundary (all
// within 30° of it); at a corner, where they meet at an angle, the one nearest to down, so that a support there stands
// on one of its sides (under the bottom of a rectangle, not across its corner).
func outwardOf(normals []vec3, down vec3) (vec3, bool) {
	var sum vec3
	for _, v := range normals {
		sum = sum.add(v)
	}
	l := sum.norm()
	if l < 1e-9 {
		return vec3{}, false
	}
	mean := sum.scale(1 / l)
	smooth := true
	for _, v := range normals {
		smooth = smooth && v.dot(mean) >= math.Cos(math.Pi/6)
	}
	if smooth {
		return mean, true
	}
	best := normals[0]
	for _, v := range normals[1:] {
		if v.dot(down) > best.dot(down)+1e-9 {
			best = v
		}
	}
	return best, true
}

// supportSize is the half size of the support symbol of a node: h, smaller on a held side of the continuum so that
// the symbols of its nodes do not overlap (not below a third of h).
func (x *viewerExporter) supportSize(n int, h float64) float64 {
	if d, ok := x.spacing[n]; ok {
		return math.Max(0.35*h, math.Min(h, 0.4*d))
	}
	return h
}

// reactionArrows draws the reactions (forces and moments of the supports and of the springs of the nodes on the
// structure) of a static result, each component by itself: the forces Rx, Ry and, in 3D, Rz as green arrows that end
// at the support symbol of their node, and the moments Mx, My, Mz (only Mz in 2D) as purple arcs around their axis
// (right hand), in a mesh of their own. Those of modes or instants are not drawn.
func (x *viewerExporter) reactionArrows(forcesMesh, momentsMesh symbolMesh, size float64) {
	if len(x.states) != 1 || x.states[0].r == nil {
		return
	}
	r := x.states[0].r
	m := x.m
	names := []string{"fx", "fy", "fz", "mx", "my", "mz"}
	dofs := []int{0, 1, 2, 3, 4, 5}
	if m.Dim == 2 {
		dofs = []int{0, 1, 5}
	}
	at := map[int]*[6]float64{}
	for _, d := range dofs {
		for _, set := range []map[string]map[string]float64{r.Reactions, r.SpringReactions} {
			for key, v := range set[names[d]] {
				n, err := strconv.Atoi(key)
				if err != nil || n < 0 || n >= len(m.Nodes) {
					continue
				}
				if d == 0 && m.axisHeld[n] { // the axis of a body of revolution: no support (supportSymbols)
					continue
				}
				if at[n] == nil {
					at[n] = &[6]float64{}
				}
				at[n][d] += v
			}
		}
	}
	type reaction struct {
		node, d int
		v       float64
	}
	var top [2]float64 // of the forces and of the moments
	for _, v := range at {
		for _, d := range dofs {
			top[d/3] = math.Max(top[d/3], math.Abs(v[d]))
		}
	}
	nodes := make([]int, 0, len(at))
	for n := range at {
		nodes = append(nodes, n)
	}
	sort.Ints(nodes)
	var lists [2][]reaction
	for _, n := range nodes {
		for _, d := range dofs {
			if v := at[n][d]; top[d/3] > 0 && math.Abs(v) > 1e-6*top[d/3] {
				lists[d/3] = append(lists[d/3], reaction{n, d, v})
			}
		}
	}
	h := 0.02 * size
	// on the boundary of the continuum, a force across it (normal) or along it (tangential)
	normalTo := func(n, axis int) (out vec3, across, continuum bool) {
		out, continuum = x.outward[n]
		_, boxed := x.supportBox[n]
		continuum = continuum && boxed
		return out, continuum && math.Abs(out[axis]) >= 0.7, continuum
	}
	length := func(v float64) float64 { return 0.1 * size * (0.35 + 0.65*math.Abs(v)/top[0]) }
	// the tangential ones go beyond the longest normal one, in a row along the side
	longest, alongTop := 0.0, 0.0
	for _, a := range lists[0] {
		if _, across, continuum := normalTo(a.node, a.d%3); across {
			longest = math.Max(longest, length(a.v))
		} else if continuum {
			alongTop = math.Max(alongTop, math.Abs(a.v))
		}
	}
	for kind, list := range lists {
		if len(list) > maxSymbols {
			out := make([]reaction, maxSymbols)
			for i := range out {
				out[i] = list[i*len(list)/maxSymbols]
			}
			list = out
		}
		s := []symbolMesh{forcesMesh, momentsMesh}[kind]
		s.arcs = len(list)
		for _, a := range list {
			p := m.Nodes[a.node]
			axis := a.d % 3
			// the support symbol of the node (or the bars on it)
			lo, hi := p, p
			if box, ok := x.supportBox[a.node]; ok {
				lo, hi = box[0], box[1]
			}
			c := lo.add(hi).scale(0.5)
			if kind == 0 {
				s.label(fmt.Sprintf("R%s = %s (node %d)", names[a.d][1:], siValue(a.v, "N"), a.node+1))
				var dir vec3
				dir[axis] = math.Copysign(1, a.v)
				l := length(a.v)
				if out, across, continuum := normalTo(a.node, axis); continuum {
					s.v.lift = x.supportLift[a.node]
					// how far the symbol goes out of the boundary
					reach := 0.0
					for k := range 8 {
						corner := vec3{lo[0], lo[1], lo[2]}
						for b := range 3 {
							if k>>b&1 == 1 {
								corner[b] = hi[b]
							}
						}
						reach = math.Max(reach, corner.sub(p).dot(out))
					}
					if across {
						// outside, on the axis through the centre of the symbol: it ends on its outer face when it
						// pushes, it starts there when it pulls
						tip := c
						tip[axis] = map[bool]float64{true: lo[axis], false: hi[axis]}[out[axis] < 0]
						if dir[axis]*out[axis] > 0 {
							tip = tip.add(dir.scale(l))
						}
						s.arrow(tip, dir, l, []int{a.node})
						continue
					}
					// along the boundary: beyond the symbols and the normal arrows, centred on its node, not longer
					// than the distance to the next node (in proportion to the largest one along the boundary)
					if d, ok := x.spacing[a.node]; ok {
						l = math.Min(0.1*size, 0.9*d) * (0.35 + 0.65*math.Abs(a.v)/alongTop)
					}
					centre := p.add(out.scale(reach + longest + 0.5*h))
					s.arrow(centre.add(dir.scale(0.5*l)), dir, l, []int{a.node})
					continue
				}
				// on the axis through the centre of the symbol, its tip on the face the force comes in through; it is
				// moved as the symbol, so that it stays there also when the bars are lines
				tip := c
				if _, ok := x.supportBox[a.node]; ok {
					tip[axis] = map[bool]float64{true: lo[axis], false: hi[axis]}[dir[axis] > 0]
					s.v.lift = x.supportLift[a.node]
				} else {
					tip = x.onSurface(p, dir.scale(-1), x.barsAt[a.node])
					s.v.lift = tip.sub(p)
				}
				s.arrow(tip, dir, l, []int{a.node})
				continue
			}
			s.label(fmt.Sprintf("M%s = %s (node %d)", names[a.d][1:], siValue(a.v, "N·m"), a.node+1))
			var axisDir vec3
			axisDir[axis] = 1
			e1, e2 := across(axisDir)
			// around the symbol: a radius beyond the corners of its section across the axis
			half := hi.sub(lo).scale(0.5)
			half[axis] = 0
			rad := math.Max(half.norm(), h)*1.15 + h*(0.3+0.9*math.Abs(a.v)/top[1])
			s.v.lift = c.sub(p)
			if _, ok := x.supportBox[a.node]; ok {
				s.v.lift = x.supportLift[a.node]
			}
			s.arc(c, e1, e2, rad, math.Copysign(1.5*math.Pi, a.v), 0.1*h, []int{a.node})
		}
	}
	forcesMesh.v.lift = vec3{}
	momentsMesh.v.lift = vec3{}
}

// arc adds an arc of radius rad around c, in the plane of e1 and e2, from e1 through the angle turn (from e1 towards
// e2 when it is positive), of thickness r, with an arrowhead at its end.
func (s symbolMesh) arc(c, e1, e2 vec3, rad, turn, r float64, nodes []int) {
	at := func(th float64) vec3 {
		return c.add(e1.scale(rad * math.Cos(th))).add(e2.scale(rad * math.Sin(th)))
	}
	// a tube whose pieces share their rings, in the axes of the arc (towards its centre and along
	// its axis), so that it does not twist
	pieces, sides := arcPieces(s.arcs)
	head := math.Copysign(math.Min(0.35*math.Abs(turn), 0.25*math.Pi), turn) // the angle of the arrowhead
	axis := e1.cross(e2)
	last := make([]int, sides)
	for k := range pieces + 1 {
		th := (turn - head) * float64(k) / float64(pieces)
		p, out := at(th), e1.scale(math.Cos(th)).add(e2.scale(math.Sin(th)))
		ring := make([]int, sides)
		for j := range ring {
			a := 2 * math.Pi * float64(j) / float64(sides)
			ring[j] = s.at(p.add(out.scale(r*math.Cos(a))).add(axis.scale(r*math.Sin(a))), nodes)
		}
		if k == 0 {
			for j := 2; j < sides; j++ { // its start (its end is in the arrowhead)
				s.v.triangle(ring[0], ring[j], ring[j-1])
			}
		} else {
			for j := range ring {
				n := (j + 1) % sides
				s.v.triangle(last[j], last[n], ring[n])
				s.v.triangle(last[j], ring[n], ring[j])
			}
		}
		last = ring
	}
	s.cone(at(turn-head), at(turn), 3.5*r, nodes)
}

type arrowAt struct {
	tip, f vec3
	nodes  []int
	kind   int // 0 force, 1 per unit length, 2 per unit area
	label  string
	bars   []int // the bars whose surface the tip goes to
	bar    int   // 1 + the bar it is on, whose deformed axis it moves with (0: it moves with its nodes)
	// of a load on an edge of the 2D continuum or a face of the 3D one: the outward normal of the side, and its
	// shortest side
	out  vec3
	side float64
}

// siValue writes a value with three significant digits, in k, M or G of its unit when it is large.
func siValue(v float64, unit string) string {
	shown, prefix := v, ""
	for _, p := range []struct {
		size float64
		name string
	}{{1e9, "G"}, {1e6, "M"}, {1e3, "k"}} {
		if math.Abs(v) >= p.size {
			shown, prefix = v/p.size, p.name
			break
		}
	}
	digits := 2
	if math.Abs(shown) >= 100 || shown == 0 {
		digits = 0
	} else if math.Abs(shown) >= 10 {
		digits = 1
	}
	text := strings.Replace(fmt.Sprintf("%.*f", digits, shown), "-", "−", 1)
	return text + " " + prefix + unit
}

// components names the components of a vector that are not zero: "Fz = −15 kN", or "Fx = 2 kN, Fz = −15 kN".
func components(name string, v vec3, unit string, dim int) string {
	axes := []string{"x", "y", "z"}
	var parts []string
	for a := range 3 {
		if math.Abs(v[a]) > 1e-9*v.norm() {
			parts = append(parts, fmt.Sprintf("%s%s = %s", name, axes[a], siValue(v[a], unit)))
		}
	}
	_ = dim
	return strings.Join(parts, ", ")
}

// spinArrow draws the spin of a body of revolution: an arrow that turns about its axis (y), over the body.
func (x *viewerExporter) spinArrow(s symbolMesh, size float64) {
	w := x.m.spin
	if w == 0 {
		return
	}
	top, inner, outer := math.Inf(-1), math.Inf(1), 0.0
	for _, n := range x.m.Nodes {
		top, inner, outer = math.Max(top, n[1]), math.Min(inner, n[0]), math.Max(outer, n[0])
	}
	s.label(fmt.Sprintf("Spin: %.4g rpm (%.4g rad/s)", w*30/math.Pi, w))
	// over the hole, or over a solid body, about its middle
	rad := math.Max(inner, 0.3*outer)
	s.arcs = 1
	s.arc(vec3{0, top + 0.08*size, 0}, vec3{0, 0, 1}, vec3{1, 0, 0}, rad, math.Copysign(1.5*math.Pi, w), 0.012*size, nil)
}

func (x *viewerExporter) loadArrows(s symbolMesh, size float64) {
	m := x.m
	var list []arrowAt
	current := m.current
	defer m.loadCase(current)
	var shells, bars, faces []arrowAt
	var lines [][2]arrowAt // the first and the last arrow of each distributed load on a bar: a line joins their tails
	for c := range m.cases {
		m.loadCase(c)
		for _, e := range m.edges {
			if a, ok := m.edgeArrow(e); ok {
				faces = append(faces, a)
			}
		}
		for n, f := range m.nodal {
			if g := (vec3{f[0], f[1], f[2]}); g.norm() > 0 {
				list = append(list, arrowAt{m.Nodes[n], g, []int{n}, 0, components("F", g, "N", m.Dim), x.barsAt[n], 0, vec3{}, 0})
			}
		}
		for k, el := range m.elems {
			ends := el.nodes
			if el.bar != nil {
				ends = []int{el.nodes[0], el.nodes[1]}
				for _, p := range el.loads.point {
					g := el.bar.toGlobal(vec3{p.f[0], p.f[1], p.f[2]})
					if g.norm() > 0 {
						list = append(list, arrowAt{m.alongBar(k, p.at), g, ends, 0, components("F", g, "N", m.Dim), []int{k}, k + 1, vec3{}, 0})
					}
				}
				for _, q := range el.loads.dist {
					// a rectangle (or a trapezium) of small arrows, joined at their tails
					g0, g1 := el.bar.toGlobal(vec3{q.q0[0], q.q0[1], q.q0[2]}), el.bar.toGlobal(vec3{q.q1[0], q.q1[1], q.q1[2]})
					text := components("q", g0, "N/m", m.Dim)
					if g0 != g1 {
						text = components("q", g0, "N/m", m.Dim) + " … " + components("q", g1, "N/m", m.Dim)
					}
					first := len(bars)
					for i := 0; i <= 6; i++ {
						t := float64(i) / 6
						g := g0.add(g1.sub(g0).scale(t))
						if g.norm() > 0 {
							bars = append(bars, arrowAt{m.alongBar(k, q.a+t*(q.b-q.a)), g, ends, 1, text, []int{k}, k + 1, vec3{}, 0})
						}
					}
					if len(bars)-first > 1 {
						lines = append(lines, [2]arrowAt{bars[first], bars[len(bars)-1]})
					}
				}
			}
			if el.shell != nil {
				pc := el.loads.corners
				local := el.loads.surface.add(vec3{0, 0, (pc[0] + pc[1] + pc[2]) / 3})
				if g := el.shell.toGlobal(local); g.norm() > 0 {
					c := m.Nodes[el.nodes[0]].add(m.Nodes[el.nodes[1]]).add(m.Nodes[el.nodes[2]]).scale(1.0 / 3)
					text := "p = " + siValue(math.Abs(local[2]), "Pa")
					if local[0] != 0 || local[1] != 0 {
						text = components("q", g, "Pa", m.Dim)
					}
					shells = append(shells, arrowAt{c, g, el.nodes[:3], 2, text, nil, 0, vec3{}, 0})
				}
			}
		}
	}
	var top [3]float64
	for _, a := range append(append(append(list, bars...), shells...), faces...) {
		top[a.kind] = math.Max(top[a.kind], a.f.norm())
	}
	list = append(list, thin(bars, maxSymbols)...)
	list = append(list, thin(shells, maxShellSymbols)...)
	list = append(list, thin(faces, maxShellSymbols)...)
	// the tip on the face where the load comes in, and the tail
	ends := func(a arrowAt) (tip, tail vec3, l float64) {
		l = 0.08 * size
		if a.kind != 0 {
			l *= 0.6
		}
		l *= 0.35 + 0.65*a.f.norm()/top[a.kind]
		dir := a.f.scale(1 / a.f.norm())
		if a.out != (vec3{}) && math.Abs(dir.dot(a.out)) < 0.7 {
			// along the boundary: beside it, outside, centred on its side and not longer than it, so that the
			// arrows of the next sides do not run into each other
			l = math.Min(l, 0.9*a.side)
			centre := a.tip.add(a.out.scale(0.15*l + 0.005*size))
			tip = centre.add(dir.scale(0.5 * l))
			return tip, tip.sub(dir.scale(l)), l
		}
		tip = x.onSurface(a.tip, a.f.scale(-1), a.bars)
		return tip, tip.sub(dir.scale(l)), l
	}
	for _, a := range list {
		tip, _, l := ends(a)
		s.label(a.label)
		s.v.lift = tip.sub(a.tip)
		s.v.onBar = a.bar
		s.arrow(tip, a.f, l, a.nodes)
	}
	// the line along the tails of the arrows of each distributed load, whole even when some arrows are left out:
	// those of the pieces of a beam meet
	lines = thinLines(lines, maxSymbols)
	// in pieces, which follow the deformed bar
	pieces := 1
	if len(lines) > 0 {
		pieces = max(1, min(24, maxSymbols/len(lines)))
	}
	for _, ab := range lines {
		a, b := ab[0], ab[1]
		tipA, tailA, _ := ends(a)
		_, tailB, _ := ends(b)
		s.label(a.label)
		s.v.lift = tipA.sub(a.tip)
		s.v.onBar = a.bar
		along := tailB.sub(tailA)
		for i := range pieces {
			s.prism(tailA.add(along.scale(float64(i)/float64(pieces))), tailA.add(along.scale(float64(i+1)/float64(pieces))), 0.002*size, a.nodes)
		}
	}
	s.v.lift = vec3{}
	s.v.onBar = 0
}

// thinLines keeps at most most lines, evenly.
func thinLines(list [][2]arrowAt, most int) [][2]arrowAt {
	if len(list) <= most {
		return list
	}
	out := make([][2]arrowAt, most)
	for i := range out {
		out[i] = list[i*len(list)/most]
	}
	return out
}

// thin keeps at most most of a list, evenly.
func thin(list []arrowAt, most int) []arrowAt {
	if len(list) <= most {
		return list
	}
	out := make([]arrowAt, most)
	for i := range out {
		out[i] = list[i*len(list)/most]
	}
	return out
}

func (x *viewerExporter) supportSymbols(s symbolMesh, size float64) {
	m := x.m
	h := 0.02 * size
	down := x.down()
	translations, rotations := []int{0, 1, 2}, []int{3, 4, 5}
	if m.Dim == 2 {
		translations, rotations = []int{0, 1}, []int{5}
	}
	x.supportBox = map[int][2]vec3{}
	x.supportLift = map[int]vec3{}
	// grow takes in the box around a segment from p to q, of radius r
	grow := func(n int, p, q vec3, r float64) {
		box, ok := x.supportBox[n]
		if !ok {
			box = [2]vec3{p, p}
		}
		for a := range 3 {
			box[0][a] = math.Min(box[0][a], math.Min(p[a], q[a])-r)
			box[1][a] = math.Max(box[1][a], math.Max(p[a], q[a])+r)
		}
		if m.Dim == 2 {
			box[0][2], box[1][2] = math.Min(p[2], q[2]), math.Max(p[2], q[2])
		}
		x.supportBox[n] = box
		x.supportLift[n] = s.v.lift
	}
	// (not the nodes of the axis of a body of revolution, which cannot leave it: nobody gave them a support)
	supports := map[int]map[int]float64{}
	for n, dofs := range m.fixed {
		if m.axisHeld[n] {
			given := map[int]float64{}
			for d, v := range dofs {
				if d != 0 {
					given[d] = v
				}
			}
			dofs = given
		}
		if len(dofs) > 0 {
			supports[n] = dofs
		}
	}
	rolling := 0
	for _, dofs := range supports {
		count := 0
		for _, d := range translations {
			if _, ok := dofs[d]; ok {
				count++
			}
		}
		if count > 0 && count < len(translations) {
			rolling++
		}
	}
	sides, round, rows := rollerSides(rolling)
	for n, dofs := range supports {
		held := func(list []int) (count int) {
			for _, d := range list {
				if _, ok := dofs[d]; ok {
					count++
				}
			}
			return
		}
		t, r := held(translations), held(rotations)
		// under the bottom face of the bars on the node; on the boundary of the continuum, outside it
		away, h := down, h
		out, continuum := x.outward[n]
		if continuum {
			away, h = out, x.supportSize(n, h)
		}
		// a support that holds one translation (a roller) stands against it: on an inclined plane in local axes, on
		// the side of the bar when it holds the horizontal one; from below, or from the negative side
		rot, local := m.axes[n]
		if t == 1 && !continuum {
			for c := range 3 {
				if _, ok := dofs[c]; ok {
					away = vec3{}
					away[c] = -1
					if local {
						away = vec3(rot[c]).scale(-1)
					}
					if away.dot(down) < -1e-9 {
						away = away.scale(-1)
					}
				}
			}
		}
		// where it is free to move
		var free []vec3
		for c := range translations {
			if _, ok := dofs[c]; !ok {
				var d vec3
				if d[c] = 1; local {
					d = vec3(rot[c])
				}
				free = append(free, d)
			}
		}
		if t == 2 && len(free) == 1 && !continuum && math.Abs(free[0].dot(away)) > 0.9 {
			// it goes up and down (3D): against a wall
			for c := range 3 {
				if _, ok := dofs[c]; ok {
					away = vec3{}
					if away[c] = -1; local {
						away = vec3(rot[c]).scale(-1)
					}
					break
				}
			}
		}
		p := x.onSurface(m.Nodes[n], away, x.barsAt[n])
		under := p != m.Nodes[n] || continuum
		s.v.lift = p.sub(m.Nodes[n])
		var names []string
		for d := range 6 {
			if _, ok := dofs[d]; ok {
				names = append(names, dofNames[d])
			}
		}
		if t == len(translations) && r == len(rotations) {
			s.label(fmt.Sprintf("Fixed (node %d)", n+1))
		} else if local {
			s.label(fmt.Sprintf("Support (node %d): %s in local axes", n+1, strings.Join(names, ", ")))
		} else {
			s.label(fmt.Sprintf("Support (node %d): %s", n+1, strings.Join(names, ", ")))
		}
		switch {
		case t == len(translations) && r == len(rotations):
			c := p
			if under {
				c = p.add(away.scale(h))
			}
			s.v.lift = c.sub(m.Nodes[n])
			s.box(c, h, []int{n})
			grow(n, c, c, h)
		case t > 0:
			base := p.add(away.scale(2 * h))
			s.pyramid(p, base, 1.2*h, []int{n})
			grow(n, p, base, 0)
			// (its base is flat: the arrow of the reaction ends on it)
			a, b := across(away.scale(-1))
			for _, c := range [][2]float64{{-1, -1}, {1, -1}, {1, 1}, {-1, 1}} {
				corner := base.add(a.scale(1.2 * h * c[0])).add(b.scale(1.2 * h * c[1]))
				grow(n, corner, corner, 0)
			}
			if t == len(translations) {
				continue
			}
			// it moves in one direction: two cylinders that roll along it; in two: four spheres
			r := 0.4 * h
			c := base.add(away.scale(r))
			var axis vec3
			if len(free) == 1 {
				axis = away.cross(free[0])
			}
			switch {
			case sides == 0:
				r = 0.25 * h
				c = base.add(away.scale(0.4 * h))
				s.box(c, r, []int{n})
			case axis.norm() > 1e-6:
				axis = axis.scale(1 / axis.norm())
				along := axis.cross(away).scale(0.65 * h)
				half := axis.scale(1.2 * h)
				for _, sign := range []float64{-1, 1} {
					at := c.add(along.scale(sign))
					s.cylinder(at.sub(half), at.add(half), r, sides, []int{n})
				}
			default:
				for _, k := range [][2]float64{{-1, -1}, {1, -1}, {1, 1}, {-1, 1}} {
					s.sphere(c.add(a.scale(0.7*h*k[0])).add(b.scale(0.7*h*k[1])), r, round, rows, []int{n})
				}
			}
			grow(n, c, c, r)
		}
	}
	for _, sp := range m.springs {
		if sp.dof > 2 {
			continue
		}
		var d vec3
		d[sp.dof] = 1
		axes := ""
		if sp.axes != nil {
			d, axes = vec3(sp.axes[sp.dof]), " in local axes"
		}
		p := x.onSurface(m.Nodes[sp.node], d.scale(-1), x.barsAt[sp.node])
		s.v.lift = p.sub(m.Nodes[sp.node])
		s.label(fmt.Sprintf("Spring k%s = %s%s (node %d)", []string{"x", "y", "z"}[sp.dof], siValue(sp.k, "N/m"), axes, sp.node+1))
		side, _ := across(d)
		s.spring(p, d.scale(-1), side, 3*h, 1.2*h, []int{sp.node})
		grow(sp.node, p, p.sub(d.scale(3*h)), 0.8*h)
	}
	// the ground under the bars: springs spread along them, at about the same spacing, each moving with its bar
	var bars []int
	length := 0.0
	for k := range m.foundations {
		if el := m.elems[k]; el.bar != nil {
			bars = append(bars, k)
			length += el.bar.L
		}
	}
	sort.Ints(bars)
	for _, k := range bars {
		el := m.elems[k]
		a, b := m.Nodes[el.nodes[0]], m.Nodes[el.nodes[1]]
		axis := b.sub(a).scale(1 / el.bar.L)
		side := axis.sub(down.scale(axis.dot(down)))
		if side.norm() < 1e-6 {
			side, _ = across(down)
		}
		side = side.scale(1 / side.norm())
		count := max(1, int(math.Round(groundSprings*el.bar.L/length)))
		for i := range count {
			p := a.add(b.sub(a).scale((float64(i) + 0.5) / float64(count)))
			top := x.onSurface(p, down, []int{k})
			s.v.lift = top.sub(p)
			if x.s.per == 6 {
				s.v.onBar = k + 1
			}
			s.label(x.groundElemLabel(k))
			s.spring(top, down, side, 2.5*h, 1.2*h, []int{el.nodes[0], el.nodes[1]})
			s.v.onBar = 0
		}
	}
	// the ground under shells and the continuum: a spring under some nodes of the elements on it
	var ground []int
	seen := map[int]bool{}
	for k := range m.foundations {
		if m.elems[k].bar != nil {
			continue
		}
		for _, n := range m.elems[k].nodes {
			if !seen[n] {
				seen[n] = true
				ground = append(ground, n)
			}
		}
	}
	sort.Ints(ground)
	step := max(1, (len(ground)+maxSymbols-1)/maxSymbols)
	for i := 0; i < len(ground); i += step {
		p := x.onSurface(m.Nodes[ground[i]], down, x.barsAt[ground[i]])
		s.v.lift = p.sub(m.Nodes[ground[i]])
		s.label(x.groundLabel(ground[i]))
		side, _ := across(down)
		s.spring(p, down, side, 2.5*h, 1.2*h, []int{ground[i]})
	}
	s.v.lift = vec3{}
}

// groundLabel tells the stiffness of the ground under a node (that of the first element on it).
func (x *viewerExporter) groundLabel(node int) string {
	ks := make([]int, 0, len(x.m.foundations))
	for k := range x.m.foundations {
		ks = append(ks, k)
	}
	sort.Ints(ks)
	for _, k := range ks {
		if slices.Contains(x.m.elems[k].nodes, node) {
			return x.groundElemLabel(k)
		}
	}
	return "Ground"
}

// groundElemLabel tells the stiffness of the ground under an element: per unit length under a bar, per unit area
// under a shell or a face.
func (x *viewerExporter) groundElemLabel(k int) string {
	f, el := x.m.foundations[k], x.m.elems[k]
	unit := "N/m³"
	if el.bar != nil {
		unit = "N/m²"
	}
	var parts []string
	for a, name := range []string{"x", "y", "z"} {
		if f[a][a] != 0 {
			parts = append(parts, fmt.Sprintf("k%s = %s", name, siValue(f[a][a], unit)))
		}
	}
	return "Elastic ground: " + strings.Join(parts, ", ")
}

// groundSprings is about how many springs are drawn under the bars on the ground, spread over their length.
const groundSprings = 24

// spring adds a spring from top along dir (a unit vector) of length l: a zigzag across (a unit vector) of width w
// between two straight ends, and a plate at its foot, so that it reads as an elastic support.
func (s symbolMesh) spring(top, dir, across vec3, l, w float64, nodes []int) {
	const zigs = 6
	r := 0.08 * w
	points := []vec3{top, top.add(dir.scale(0.15 * l))}
	for k := range zigs {
		side := []float64{1, -1}[k%2]
		points = append(points, top.add(dir.scale((0.15+0.7*(float64(k)+0.5)/zigs)*l)).add(across.scale(side*w/2)))
	}
	foot := top.add(dir.scale(l))
	points = append(points, top.add(dir.scale(0.85*l)), foot)
	for i := range len(points) - 1 {
		s.prism(points[i], points[i+1], r, nodes)
	}
	s.prism(foot.sub(across.scale(0.7*w)), foot.add(across.scale(0.7*w)), 1.5*r, nodes)
}

// edgeArrow is the arrow of a load on a face of the 3D continuum or an edge of the 2D continuum, at its centre: per unit
// area (per unit length on an edge with qx, qy).
func (m *Model) edgeArrow(e edgeLoad) (arrowAt, bool) {
	if e.flux != 0 || e.conv != nil {
		return arrowAt{}, false
	}
	k := faceCorners(e.edge) // (not the middle nodes of quadratic sides and faces)
	var centre vec3
	for _, n := range e.nodes[:k] {
		centre = centre.add(m.Nodes[n].scale(1 / float64(k)))
	}
	p, pmin, pmax := e.p, math.Inf(1), math.Inf(-1)
	for _, v := range e.pn {
		p += v / float64(len(e.pn))
		pmin, pmax = math.Min(pmin, e.p+v), math.Max(pmax, e.p+v)
	}
	var normal vec3 // out of the element
	a, b := m.Nodes[e.nodes[0]], m.Nodes[e.nodes[1]]
	if e.face {
		normal = b.sub(a).cross(m.Nodes[e.nodes[2]].sub(a))
	} else {
		normal = vec3{b[1] - a[1], a[0] - b[0], 0}
	}
	if l := normal.norm(); l > 0 {
		normal = normal.scale(1 / l)
	}
	unit := "Pa"
	if !e.face {
		unit = "N/m"
	}
	f := e.q
	text := components("q", e.q, unit, m.Dim)
	if e.q == (vec3{}) {
		f = vec3{}
		switch {
		case e.pn != nil && pmax-pmin > 1e-9*math.Abs(pmax):
			lo, hi := siValue(pmin, "Pa"), siValue(pmax, "Pa")
			if i, j := strings.LastIndex(lo, " "), strings.LastIndex(hi, " "); lo[i:] == hi[j:] || pmin == 0 {
				lo = lo[:i] // the unit once: 14.7 … 19.6 kPa
			}
			text = "p = " + lo + " … " + hi
		default:
			text = "p = " + siValue(p, "Pa")
		}
	}
	f = f.sub(normal.scale(p))
	if f.norm() == 0 {
		return arrowAt{}, false
	}
	side := math.Inf(1)
	for i := 0; i < k; i++ {
		side = math.Min(side, m.Nodes[e.nodes[(i+1)%k]].sub(m.Nodes[e.nodes[i]]).norm())
	}
	return arrowAt{centre, f, append([]int{}, e.nodes...), 2, text, nil, 0, normal, side}, true
}
