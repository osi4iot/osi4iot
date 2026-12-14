package fem

// Line hinges of shells: along a line of nodes the shells of one side turn freely about the line (or through a
// rotational stiffness per unit length) relative to those of the other side.
//
// At each node of the line the shells on it are grouped into sides, joined across the sides of shells through the
// node that are not on the line. The shells of every side but the first (or of the sides that "elements" names)
// take a hidden node of their own there, tied to the node as the released end of a frame (hinges.go): its axes are
// the tangent of the line t and two normals, and only the rotation about t is released. Where the line ends inside
// the shells a node has only one side, and nothing is separated there.

import (
	"fmt"
	"math"
	"sort"
)

// shellLineJoint is a node of a line hinge and the sides of shells released there.
type shellLineJoint struct {
	line  int
	node  int
	axes  mat3    // rows: the tangent of the line and two normals
	sides [][]int // the shells of each side released, each with a hidden node of its own
	k     float64 // the rotational stiffness of the node's part of the line (0: a hinge)
	kTie  float64 // the penalty of the rotations tied (3D, geometry nonlinear)
	size  float64 // the length of line the node takes
}

// lineHinge is a line hinge as given, for the viewer.
type lineHinge struct {
	edges [][2]int
	k     float64
}

func (m *Model) readLineHinges(o *object, s *selector) {
	if !o.has("lineHinges") {
		return
	}
	if !m.structural() {
		if !m.coupled {
			o.fail("lineHinges", "only a structural problem has line hinges")
		}
		o.used["lineHinges"] = true
		return
	}
	o.objects("lineHinges", func(c *object) {
		line := len(m.lineHingesIn)
		nodes := s.nodes(c, "nodes")
		k, _ := c.num("k")
		if k < 0 {
			c.fail("k", "must not be negative")
			return
		}
		var chosen map[int]bool
		if c.has("elements") {
			chosen = map[int]bool{}
			for _, e := range s.elements(c, "elements") {
				if m.elems[e].typ.kind != kindShell {
					c.fail("elements", "element %d is a %s: the sides of a line hinge are shells", e, m.elems[e].typ.name)
					return
				}
				chosen[e] = true
			}
		}
		if len(nodes) < 2 {
			c.fail("nodes", "a line hinge needs the nodes of a line, two at least")
			return
		}
		in := map[int]bool{}
		for _, n := range nodes {
			in[n] = true
		}
		// the shells on each node of the line, and the sides of shells along it
		touching := map[int][]int{}
		type pair [2]int
		key := func(a, b int) pair {
			if a > b {
				a, b = b, a
			}
			return pair{a, b}
		}
		onLine := map[pair]bool{}
		for e, el := range m.elems {
			if el.typ.kind != kindShell {
				continue
			}
			for i, n := range el.nodes[:3] {
				if !in[n] {
					continue
				}
				touching[n] = append(touching[n], e)
				if b := el.nodes[(i+1)%3]; in[b] {
					onLine[key(n, b)] = true
				}
			}
		}
		next := map[int][]int{}
		var edges [][2]int
		for _, p := range sortedPairs(onLine) {
			next[p[0]] = append(next[p[0]], p[1])
			next[p[1]] = append(next[p[1]], p[0])
			edges = append(edges, [2]int(p))
		}
		sort.Ints(nodes)
		for _, n := range nodes {
			switch {
			case len(touching[n]) == 0:
				c.fail("nodes", "node %d is on no shell", n)
				return
			case len(next[n]) == 0:
				c.fail("nodes", "node %d is not joined to another node of the line by a side of shells", n)
				return
			case len(next[n]) > 2:
				c.fail("nodes", "the line branches at node %d (it has %d neighbours on it): give each line by itself", n, len(next[n]))
				return
			}
		}
		// the tangents, turned the same way along the line
		tangent := map[int]vec3{}
		for _, n := range nodes {
			var t vec3
			for _, b := range next[n] {
				d := m.Nodes[b].sub(m.Nodes[n])
				d = d.scale(1 / d.norm())
				if len(next[n]) == 2 && b == next[n][0] {
					d = d.scale(-1)
				}
				t = t.add(d)
			}
			if t.norm() < 1e-6 {
				c.fail("nodes", "the line turns back on itself at node %d", n)
				return
			}
			tangent[n] = t.scale(1 / t.norm())
		}
		seen := map[int]bool{}
		for _, start := range nodes {
			if seen[start] {
				continue
			}
			seen[start] = true
			queue := []int{start}
			for len(queue) > 0 {
				a := queue[0]
				queue = queue[1:]
				for _, b := range next[a] {
					if seen[b] {
						continue
					}
					seen[b] = true
					if tangent[b].dot(tangent[a]) < 0 {
						tangent[b] = tangent[b].scale(-1)
					}
					queue = append(queue, b)
				}
			}
		}
		count := 0
		for _, n := range nodes {
			sides := m.shellSides(n, touching[n], func(a, b int) bool { return onLine[key(a, b)] })
			if len(sides) < 2 {
				continue // the line ends inside the shells
			}
			var released [][]int
			for i, side := range sides {
				pick := i > 0
				if chosen != nil {
					pick = false
					for _, e := range side {
						pick = pick || chosen[e]
					}
				}
				if pick {
					released = append(released, side)
				}
			}
			if len(released) == len(sides) { // one side stays with the node
				released = released[1:]
			}
			if len(released) == 0 {
				continue
			}
			trib, d := 0.0, 0.0
			for _, b := range next[n] {
				trib += m.Nodes[b].sub(m.Nodes[n]).norm() / 2
			}
			for _, e := range touching[n] {
				el := m.elems[e]
				d = math.Max(d, newShellLaw(el.mat, el.sec).d[0][0]) // (the laws are given later, in settleShells)
			}
			t := tangent[n]
			normal := m.elems[sides[0][0]].shell.axes[2]
			e1 := normal.sub(t.scale(normal.dot(t)))
			if e1.norm() < 1e-6 {
				e1 = vec3{t[1], -t[0], 0}
				if e1.norm() < 1e-6 {
					e1 = vec3{0, t[2], -t[1]}
				}
			}
			e1 = e1.scale(1 / e1.norm())
			m.lineJoints = append(m.lineJoints, shellLineJoint{line: line, node: n, axes: mat3{t, e1, t.cross(e1)}, sides: released,
				k: k * trib, kTie: 1e6 * d, size: trib})
			count++
		}
		if count == 0 {
			c.fail("nodes", "the line separates nothing: there are not shells on both sides of it at any of its nodes")
			return
		}
		m.lineHingesIn = append(m.lineHingesIn, lineHinge{edges: edges, k: k})
	})
}

func sortedPairs[P ~[2]int](set map[P]bool) []P {
	out := make([]P, 0, len(set))
	for p := range set {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i][0] != out[j][0] {
			return out[i][0] < out[j][0]
		}
		return out[i][1] < out[j][1]
	})
	return out
}

// shellSides groups the shells on node n: two are on the same side when they share a side through n that is not on
// the line. The sides come by their first shell.
func (m *Model) shellSides(n int, shells []int, onLine func(a, b int) bool) [][]int {
	parent := make([]int, len(shells))
	for i := range parent {
		parent[i] = i
	}
	var find func(int) int
	find = func(i int) int {
		if parent[i] != i {
			parent[i] = find(parent[i])
		}
		return parent[i]
	}
	others := func(e int) []int {
		var out []int
		for _, x := range m.elems[e].nodes[:3] {
			if x != n {
				out = append(out, x)
			}
		}
		return out
	}
	for i := range shells {
		for j := i + 1; j < len(shells); j++ {
			for _, a := range others(shells[i]) {
				for _, b := range others(shells[j]) {
					if a == b && !onLine(n, a) {
						parent[find(i)] = find(j)
					}
				}
			}
		}
	}
	groups := map[int][]int{}
	var roots []int
	for i, e := range shells {
		r := find(i)
		if _, ok := groups[r]; !ok {
			roots = append(roots, r)
		}
		groups[r] = append(groups[r], e)
	}
	out := make([][]int, 0, len(roots))
	for _, r := range roots {
		sort.Ints(groups[r])
		out = append(out, groups[r])
	}
	sort.Slice(out, func(i, j int) bool { return out[i][0] < out[j][0] })
	return out
}

// lineHingeNodes gives the shells of the released sides their hidden nodes, and the joints that tie them.
func (s *system) lineHingeNodes(hidden func() int) {
	m := s.m
	if len(m.lineJoints) == 0 {
		return
	}
	s.shellNodes = map[*element][]int{}
	for _, lj := range m.lineJoints {
		for _, side := range lj.sides {
			h := hidden()
			for _, e := range side {
				el := m.elems[e]
				nodes, ok := s.shellNodes[el]
				if !ok {
					nodes = append([]int(nil), el.nodes...)
				}
				for i := range nodes {
					if el.nodes[i] == lj.node {
						nodes[i] = h
					}
				}
				s.shellNodes[el] = nodes
			}
			rel := endRelease{set: true}
			rel.released[0], rel.k[0] = true, lj.k
			s.lineJoints = append(s.lineJoints, frameJoint{elem: side[0], end: -1, line: lj.line, node: lj.node, hidden: h,
				axes: lj.axes, rel: rel, kTie: lj.kTie, size: lj.size})
		}
	}
}

// nodesOf are the nodes of an element in the system: those of the model, or the hidden ones of a line hinge.
func (s *system) nodesOf(el *element) []int {
	if n, ok := s.shellNodes[el]; ok {
		return n
	}
	return el.nodes
}

// onHidden moves the degrees of freedom of a shell's piece to the hidden nodes of its line hinges.
func (s *system) onHidden(el *element, p *piece) *piece {
	nodes, ok := s.shellNodes[el]
	if !ok || p == nil {
		return p
	}
	for i, d := range p.dofs {
		for a, n := range el.nodes {
			if d/6 == n {
				p.dofs[i] = 6*nodes[a] + d%6
			}
		}
	}
	return p
}

// lineHingeSymbols draws the line hinges: a thin bar along each, labelled.
func (x *viewerExporter) lineHingeSymbols(s symbolMesh, size float64) {
	h := 0.02 * size
	for i, lh := range x.m.lineHingesIn {
		s.v.lift = vec3{}
		what := "free about the line"
		if lh.k > 0 {
			what = "semi-rigid, k = " + siValue(lh.k, "N·m/rad/m")
		}
		s.label(fmt.Sprintf("Line hinge %d: %s", i+1, what))
		for _, e := range lh.edges {
			s.prism(x.m.Nodes[e[0]], x.m.Nodes[e[1]], 0.15*h, []int{e[0], e[1]})
		}
	}
}
