package fem

import (
	"fmt"
	"math"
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

type symbolMesh struct {
	x *viewerExporter
	v *viewerMesh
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
	for k := 0; k < 3; k++ {
		th := 2 * math.Pi * float64(k) / 3
		off := a.scale(r * math.Cos(th)).add(b.scale(r * math.Sin(th)))
		lo[k], hi[k] = s.at(p.add(off), nodes), s.at(q.add(off), nodes)
	}
	for k := 0; k < 3; k++ {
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
		for a := 0; a < 3; a++ {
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
	s.v.triangle(p, p, p)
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
		for a := 0; a < 3; a++ {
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
	loads := symbolMesh{x, x.mesh("_loads")}
	loads.v.symbols = "loads"
	supports := symbolMesh{x, x.mesh("_supports")}
	supports.v.symbols = "supports"
	reactions := symbolMesh{x, x.mesh("_reactions")}
	reactions.v.symbols = "reactions"
	x.loadArrows(loads, size)
	x.supportSymbols(supports, size)
	x.reactionArrows(reactions, size)
	loads.filled(centre)
	supports.filled(centre)
	reactions.filled(centre)
}

// reactionArrows draws the reactions (forces of the supports and of the springs of the nodes on the structure) as
// green arrows, one for each component, that end at the support symbol of their node: Rx, Ry and, in 3D, Rz; their
// moments are told in the label. Only with one state (a static result): those of modes or instants are not drawn.
func (x *viewerExporter) reactionArrows(s symbolMesh, size float64) {
	if len(x.states) != 1 || x.states[0].r == nil {
		return
	}
	r := x.states[0].r
	m := x.m
	forces, moments := []string{"fx", "fy", "fz"}, []string{"mx", "my", "mz"}
	if m.Dim == 2 {
		forces, moments = forces[:2], moments[2:]
	}
	at := map[int]*[6]float64{}
	add := func(set map[string]map[string]float64, name string, d int) {
		for key, v := range set[name] {
			n, err := strconv.Atoi(key)
			if err != nil || n < 0 || n >= len(m.Nodes) {
				continue
			}
			if at[n] == nil {
				at[n] = &[6]float64{}
			}
			at[n][d] += v
		}
	}
	for d, name := range forces {
		add(r.Reactions, name, d)
		add(r.SpringReactions, name, d)
	}
	for d, name := range moments {
		add(r.Reactions, name, 3+d)
		add(r.SpringReactions, name, 3+d)
	}
	nodes := make([]int, 0, len(at))
	top := 0.0
	for n, v := range at {
		nodes = append(nodes, n)
		for d := range forces {
			top = math.Max(top, math.Abs(v[d]))
		}
	}
	if top == 0 {
		return
	}
	sort.Ints(nodes)
	type reaction struct {
		node, d int
		v       float64
	}
	var list []reaction
	for _, n := range nodes {
		for d := range forces {
			if v := at[n][d]; math.Abs(v) > 1e-6*top {
				list = append(list, reaction{n, d, v})
			}
		}
	}
	if len(list) > maxSymbols {
		out := make([]reaction, maxSymbols)
		for i := range out {
			out[i] = list[i*len(list)/maxSymbols]
		}
		list = out
	}
	axes := []string{"x", "y", "z"}
	h := 0.02 * size
	for _, a := range list {
		var dir vec3
		dir[a.d] = math.Copysign(1, a.v)
		text := fmt.Sprintf("R%s = %s (node %d)", axes[a.d], siValue(a.v, "N"), a.node)
		var ms []string
		for d, name := range moments {
			if v := at[a.node][3+d]; math.Abs(v) > 1e-9*top {
				ms = append(ms, fmt.Sprintf("M%s = %s", name[1:], siValue(v, "N·m")))
			}
		}
		if len(ms) > 0 {
			text += "; " + strings.Join(ms, ", ")
		}
		s.label(text)
		// its tip clear of the support drawn at the node, on the side the force comes from
		p := m.Nodes[a.node]
		tip := x.onSurface(p, dir.scale(-1), x.barsAt[a.node]).sub(dir.scale(2.5 * h))
		s.v.lift = tip.sub(p)
		s.arrow(tip, dir, 0.1*size*(0.35+0.65*math.Abs(a.v)/top), []int{a.node})
	}
	s.v.lift = vec3{}
}

type arrowAt struct {
	tip, f vec3
	nodes  []int
	kind   int // 0 force, 1 per unit length, 2 per unit area
	label  string
	group  int   // the arrows of a distributed load on a bar (> 0): a line joins their tails
	bars   []int // the bars whose surface the tip goes to
	bar    int   // 1 + the bar it is on, whose deformed axis it moves with (0: it moves with its nodes)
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
	for a := 0; a < 3; a++ {
		if math.Abs(v[a]) > 1e-9*v.norm() {
			parts = append(parts, fmt.Sprintf("%s%s = %s", name, axes[a], siValue(v[a], unit)))
		}
	}
	_ = dim
	return strings.Join(parts, ", ")
}

func (x *viewerExporter) loadArrows(s symbolMesh, size float64) {
	m := x.m
	var list []arrowAt
	current := m.current
	defer m.loadCase(current)
	var shells, bars, faces []arrowAt
	group := 0
	for c := range m.cases {
		m.loadCase(c)
		for _, e := range m.edges {
			if a, ok := m.edgeArrow(e); ok {
				faces = append(faces, a)
			}
		}
		for n, f := range m.nodal {
			if g := (vec3{f[0], f[1], f[2]}); g.norm() > 0 {
				list = append(list, arrowAt{m.Nodes[n], g, []int{n}, 0, components("F", g, "N", m.Dim), 0, x.barsAt[n], 0})
			}
		}
		for k, el := range m.elems {
			ends := el.nodes
			if el.bar != nil {
				ends = []int{el.nodes[0], el.nodes[1]}
				for _, p := range el.loads.point {
					g := el.bar.toGlobal(vec3{p.f[0], p.f[1], p.f[2]})
					if g.norm() > 0 {
						list = append(list, arrowAt{m.alongBar(k, p.at), g, ends, 0, components("F", g, "N", m.Dim), 0, []int{k}, k + 1})
					}
				}
				for _, q := range el.loads.dist {
					// a rectangle (or a trapezium) of small arrows, joined at their tails
					group++
					g0, g1 := el.bar.toGlobal(vec3{q.q0[0], q.q0[1], q.q0[2]}), el.bar.toGlobal(vec3{q.q1[0], q.q1[1], q.q1[2]})
					text := components("q", g0, "N/m", m.Dim)
					if g0 != g1 {
						text = components("q", g0, "N/m", m.Dim) + " … " + components("q", g1, "N/m", m.Dim)
					}
					for i := 0; i <= 6; i++ {
						t := float64(i) / 6
						g := g0.add(g1.sub(g0).scale(t))
						if g.norm() > 0 {
							bars = append(bars, arrowAt{m.alongBar(k, q.a+t*(q.b-q.a)), g, ends, 1, text, group, []int{k}, k + 1})
						}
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
					shells = append(shells, arrowAt{c, g, el.nodes[:3], 2, text, 0, nil, 0})
				}
			}
		}
	}
	list = append(list, thin(bars, maxSymbols)...)
	list = append(list, thin(shells, maxShellSymbols)...)
	list = append(list, thin(faces, maxShellSymbols)...)
	var top [3]float64
	for _, a := range list {
		top[a.kind] = math.Max(top[a.kind], a.f.norm())
	}
	tails := make([]vec3, len(list))
	for i, a := range list {
		l := 0.08 * size
		if a.kind != 0 {
			l *= 0.6
		}
		l *= 0.35 + 0.65*a.f.norm()/top[a.kind]
		s.label(a.label)
		// the tip on the face where the load comes in
		tip := x.onSurface(a.tip, a.f.scale(-1), a.bars)
		s.v.lift = tip.sub(a.tip)
		s.v.onBar = a.bar
		s.arrow(tip, a.f, l, a.nodes)
		tails[i] = tip.sub(a.f.scale(l / a.f.norm()))
		// the line along the tails of the arrows of a distributed load
		if a.group > 0 && i > 0 && list[i-1].group == a.group {
			s.prism(tails[i-1], tails[i], 0.002*size, append(append([]int{}, list[i-1].nodes...), a.nodes...))
		}
	}
	s.v.lift = vec3{}
	s.v.onBar = 0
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
	for n, dofs := range m.fixed {
		held := func(list []int) (count int) {
			for _, d := range list {
				if _, ok := dofs[d]; ok {
					count++
				}
			}
			return
		}
		t, r := held(translations), held(rotations)
		// under the bottom face of the bars on the node
		p := x.onSurface(m.Nodes[n], down, x.barsAt[n])
		under := p != m.Nodes[n]
		s.v.lift = p.sub(m.Nodes[n])
		var names []string
		for d := 0; d < 6; d++ {
			if _, ok := dofs[d]; ok {
				names = append(names, dofNames[d])
			}
		}
		if t == len(translations) && r == len(rotations) {
			s.label(fmt.Sprintf("Fixed (node %d)", n))
		} else {
			s.label(fmt.Sprintf("Support (node %d): %s", n, strings.Join(names, ", ")))
		}
		switch {
		case t == len(translations) && r == len(rotations):
			c := p
			if under {
				c = p.add(down.scale(h))
			}
			s.v.lift = c.sub(m.Nodes[n])
			s.box(c, h, []int{n})
		case t > 0:
			base := p.add(down.scale(2 * h))
			s.pyramid(p, base, 1.2*h, []int{n})
			if t < len(translations) {
				// a roller: a plate under it
				s.box(base.add(down.scale(0.4*h)), 0.25*h, []int{n})
			}
		}
	}
	for _, sp := range m.springs {
		if sp.dof > 2 {
			continue
		}
		var d vec3
		d[sp.dof] = 1
		p := x.onSurface(m.Nodes[sp.node], d.scale(-1), x.barsAt[sp.node])
		s.v.lift = p.sub(m.Nodes[sp.node])
		s.label(fmt.Sprintf("Spring k%s = %s (node %d)", []string{"x", "y", "z"}[sp.dof], siValue(sp.k, "N/m"), sp.node))
		s.prism(p, p.sub(d.scale(3*h)), 0.3*h, []int{sp.node})
	}
	// the ground: a spring under some nodes of the elements on it
	var ground []int
	seen := map[int]bool{}
	for k := range m.foundations {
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
		s.prism(p, p.add(down.scale(2*h)), 0.25*h, []int{ground[i]})
	}
	s.v.lift = vec3{}
}

// groundLabel tells the stiffness of the ground under a node (that of the first element on it).
func (x *viewerExporter) groundLabel(node int) string {
	for k, f := range x.m.foundations {
		el := x.m.elems[k]
		for _, n := range el.nodes {
			if n != node {
				continue
			}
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
			return "Ground: " + strings.Join(parts, ", ")
		}
	}
	return "Ground"
}

// edgeArrow is the arrow of a load on a face of a tetrahedron or an edge of the 2D continuum, at its centre: per unit
// area (per unit length on an edge with qx, qy).
func (m *Model) edgeArrow(e edgeLoad) (arrowAt, bool) {
	if e.flux != 0 || e.conv != nil {
		return arrowAt{}, false
	}
	k := len(e.nodes)
	if !e.face && k == 3 {
		k = 2 // (the middle node of a quadratic edge)
	}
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
	return arrowAt{centre, f, append([]int{}, e.nodes...), 2, text, 0, nil, 0}, true
}
