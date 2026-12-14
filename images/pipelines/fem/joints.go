package fem

import "math"

// The joints of the frames in the viewer. Each bar is a prism from node to node,
// so where two bars meet at an angle only their axes touch: a corner misses a
// piece on its outer side. A joint of two bars of the same section is cut as a
// mitre, by the plane that halves their angle; one of three or more bars, or of
// two different sections, is a block, in the axes of its largest bar, into which
// every bar ends.

// barEnd is an end of a frame at a node: its element, which end (0: the first
// node, 1: the second) and the direction from the node into the bar.
type barEnd struct {
	k, end int
	dir    vec3
}

// jointBlock fills a node where three or more frames meet: a box centred at the
// node, in the axes of one of its bars (ref), which moves with that bar's end.
type jointBlock struct {
	node int
	ref  barEnd
	half [3]float64 // along the axes of ref
}

// endCut is where an end of a bar is cut: by a plane through its node of normal
// mitre (pointing out of the bar), or square to the axis at trim from the node.
type endCut struct {
	mitre vec3
	trim  float64
}

// maxJointCut is how much of a bar a cut may take, as a fraction of its length:
// the cuts of both ends must not cross.
const maxJointCut = 0.45

// inward is how far from the node, along the bar, the cut is at a point of the
// section (offsets c in its local y and z): negative, the bar is lengthened.
func (c endCut) inward(el *element, e barEnd, p [2]float64) float64 {
	if c.mitre == (vec3{}) {
		return c.trim
	}
	q := el.bar.toGlobal(vec3{0, p[0], p[1]})
	return -q.dot(c.mitre) / e.dir.dot(c.mitre)
}

// extent is how far the section of a bar reaches in a direction.
func (x *viewerExporter) extent(el *element, u vec3) float64 {
	out := 0.0
	for _, p := range x.profile(el) {
		out = math.Max(out, math.Abs(el.bar.toGlobal(vec3{0, p[0], p[1]}).dot(u)))
	}
	return out
}

// joints gives the cuts of the ends of the bars of a kind and the blocks of
// their joints. Only frames are joined: trusses are pinned, and a node with an
// offset end is left as it is.
func (x *viewerExporter) joints(kind elemKind) (map[[2]int]endCut, []jointBlock) {
	cuts := map[[2]int]endCut{}
	if kind != kindFrame {
		return cuts, nil
	}
	at := map[int][]barEnd{}
	nodes := []int{}
	offset := map[int]bool{}
	for k, el := range x.m.elems {
		if el.typ.kind != kind || el.bar == nil || el.hidden() || len(el.nodes) != 2 || el.bar.L <= 0 {
			continue
		}
		for end, n := range el.nodes[:2] {
			dir := el.bar.axes[0]
			if end == 1 {
				dir = dir.scale(-1)
			}
			if at[n] == nil {
				nodes = append(nodes, n)
			}
			at[n] = append(at[n], barEnd{k, end, dir})
			if el.bar.arm[end].norm() > 1e-12 {
				offset[n] = true
			}
		}
	}
	var blocks []jointBlock
	for _, n := range nodes {
		ends := at[n]
		if offset[n] || len(ends) < 2 {
			continue
		}
		if len(ends) == 2 {
			if x.alike(ends[0], ends[1]) {
				x.mitre(ends[0], ends[1], cuts)
				continue
			}
			// sections that differ: a mitre would leave their faces apart
			if !angled(ends[0], ends[1]) {
				continue
			}
		}
		blocks = append(blocks, x.block(n, ends, cuts))
	}
	return cuts, blocks
}

// angled is whether two bars meet at an angle to be joined: they do not go on in
// a line, and the angle is not so sharp that a cut would take too much of a bar.
func angled(a, b barEnd) bool {
	c := a.dir.dot(b.dir)
	return c >= -0.999 && c <= math.Cos(15*math.Pi/180)
}

// alike is whether the sections of two bars meet face to face when cut as a
// mitre: as deep as each other in the plane of the bars, and as wide across it.
func (x *viewerExporter) alike(a, b barEnd) bool {
	across := a.dir.cross(b.dir)
	if across.norm() < 1e-9 {
		return true
	}
	across = across.scale(1 / across.norm())
	// in the plane, square to each bar
	inA := b.dir.sub(a.dir.scale(a.dir.dot(b.dir)))
	inB := a.dir.sub(b.dir.scale(a.dir.dot(b.dir)))
	inA, inB = inA.scale(1/inA.norm()), inB.scale(1/inB.norm())
	ea, eb := x.m.elems[a.k], x.m.elems[b.k]
	same := func(p, q float64) bool { return math.Abs(p-q) <= 1e-3*math.Max(p, q) }
	return same(x.extent(ea, inA), x.extent(eb, inB)) && same(x.extent(ea, across), x.extent(eb, across))
}

// mitre cuts two bars by the plane that halves their angle, unless they go on in
// a line, or the angle is so sharp that the cut would take too much of a bar.
func (x *viewerExporter) mitre(a, b barEnd, cuts map[[2]int]endCut) {
	if !angled(a, b) {
		return
	}
	n := a.dir.sub(b.dir)
	n = n.scale(1 / n.norm())
	ca, cb := endCut{mitre: n}, endCut{mitre: n.scale(-1)}
	for _, e := range []struct {
		end barEnd
		cut endCut
	}{{a, ca}, {b, cb}} {
		el := x.m.elems[e.end.k]
		for _, p := range x.profile(el) {
			if math.Abs(e.cut.inward(el, e.end, p)) > maxJointCut*el.bar.L {
				return
			}
		}
	}
	cuts[[2]int{a.k, a.end}] = ca
	cuts[[2]int{b.k, b.end}] = cb
}

// block makes the box of a joint, as large as the sections that reach it, and
// cuts each bar where it enters the box.
func (x *viewerExporter) block(n int, ends []barEnd, cuts map[[2]int]endCut) jointBlock {
	ref := ends[0]
	for _, e := range ends[1:] {
		if x.m.elems[e.k].sec.A > x.m.elems[ref.k].sec.A {
			ref = e
		}
	}
	axes := x.m.elems[ref.k].bar.axes
	b := jointBlock{node: n, ref: ref}
	for i, u := range axes {
		for _, e := range ends {
			b.half[i] = math.Max(b.half[i], x.extent(x.m.elems[e.k], u))
		}
	}
	for _, e := range ends {
		t := math.Inf(1)
		for i, u := range axes {
			if d := math.Abs(e.dir.dot(u)); d > 1e-9 {
				t = math.Min(t, b.half[i]/d)
			}
		}
		cuts[[2]int{e.k, e.end}] = endCut{trim: math.Min(t, maxJointCut*x.m.elems[e.k].bar.L)}
	}
	return b
}

// blocks draws the boxes of the joints. Each one moves as the end of its bar, as
// a rigid body, and has the values of that end.
func (x *viewerExporter) blocks(v *viewerMesh, blocks []jointBlock, section int, value func(k int, stations ...int)) {
	for _, b := range blocks {
		section++
		el := x.m.elems[b.ref.k]
		station := 0
		if b.ref.end == 1 {
			station = len(x.stationsOf(b.ref.k)) - 1
		}
		centre := x.m.Nodes[b.node]
		base := len(v.points)
		for c := range 8 {
			local := vec3{}
			for i := range local {
				local[i] = b.half[i]
				if c>>i&1 == 0 {
					local[i] = -local[i]
				}
			}
			v.point(x.place(centre.add(el.bar.toGlobal(local))))
			v.rings = append(v.rings, section)
			for s := range x.states {
				st := &x.states[s]
				var d vec3
				if x.s.per == 6 {
					d = x.place(x.motion(st, b.ref.k, station, local[0], local[1], local[2]))
				}
				v.displace(s, d)
				if st.temp != nil {
					v.push(v.onPoints, x.potential(), s, st.temp[b.node])
				}
			}
		}
		mid := x.place(centre)
		// the six faces, by their corners (bit i of a corner: + along axis i)
		for _, f := range [6][4]int{{0, 2, 6, 4}, {1, 3, 7, 5}, {0, 1, 5, 4}, {2, 3, 7, 6}, {0, 1, 3, 2}, {4, 5, 7, 6}} {
			for i, t := range [2][3]int{{f[0], f[1], f[2]}, {f[0], f[2], f[3]}} {
				edges := [2]byte{1 | 2, 2 | 4}[i] // not the diagonal
				p := [3]int{base + t[0], base + t[1], base + t[2]}
				// outwards
				n := v.points[p[1]].sub(v.points[p[0]]).cross(v.points[p[2]].sub(v.points[p[0]]))
				if n.dot(v.points[p[0]].sub(mid)) < 0 {
					p[1], p[2] = p[2], p[1]
					edges = edges&2 | edges&1<<2 | edges&4>>2
				}
				v.part(p[0], p[1], p[2], edges)
				value(b.ref.k, station, station, station)
			}
		}
	}
}

// potential is the name of the field of the nodes of a thermal or an electrical
// model.
func (x *viewerExporter) potential() string {
	if x.m.Problem == "electrical" {
		return "Voltage"
	}
	return "Temperature"
}
