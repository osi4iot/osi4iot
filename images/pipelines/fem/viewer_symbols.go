package fem

import (
	"math"
	"sort"
)

// The loads and the supports in the viewer: two meshes, <name>_loads (arrows) and <name>_supports (a pyramid
// under a node held in some direction, a cube at one held in all, a spring at an elastic support or on the ground),
// which the viewer draws with their own colours, without results, and moves with the deformation. Only in
// structural models; options.symbols: false leaves them out.

// maxSymbols bounds the arrows of the distributed loads and the springs of the ground, which are spread over the
// elements: the live updates must fit in a message.
const maxSymbols = 200

type symbolMesh struct {
	x *viewerExporter
	v *viewerMesh
}

// at adds a point of the model, which moves as the given nodes (their mean).
func (s symbolMesh) at(p vec3, nodes []int) int {
	i := s.v.point(s.x.place(p))
	for k := range s.x.states {
		st := &s.x.states[k]
		var d vec3
		for _, n := range nodes {
			d = d.add(s.x.nodeDisp(st, n))
		}
		if len(nodes) > 0 {
			d = d.scale(1 / float64(len(nodes)))
		}
		s.v.displace(k, s.x.place(d))
	}
	return i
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
	loads := symbolMesh{x, x.mesh("_loads")}
	loads.v.symbols = "loads"
	supports := symbolMesh{x, x.mesh("_supports")}
	supports.v.symbols = "supports"
	x.loadArrows(loads, size)
	x.supportSymbols(supports, size)
	loads.filled(centre)
	supports.filled(centre)
}

type arrowAt struct {
	tip, f vec3
	nodes  []int
	kind   int // 0 force, 1 per unit length, 2 per unit area
}

func (x *viewerExporter) loadArrows(s symbolMesh, size float64) {
	m := x.m
	var list []arrowAt
	current := m.current
	defer m.loadCase(current)
	var shells, bars []arrowAt
	for c := range m.cases {
		m.loadCase(c)
		for n, f := range m.nodal {
			if g := (vec3{f[0], f[1], f[2]}); g.norm() > 0 {
				list = append(list, arrowAt{m.Nodes[n], g, []int{n}, 0})
			}
		}
		for k, el := range m.elems {
			ends := el.nodes
			if el.bar != nil {
				ends = []int{el.nodes[0], el.nodes[1]}
				for _, p := range el.loads.point {
					g := el.bar.toGlobal(vec3{p.f[0], p.f[1], p.f[2]})
					if g.norm() > 0 {
						list = append(list, arrowAt{m.alongBar(k, p.at), g, ends, 0})
					}
				}
				for _, q := range el.loads.dist {
					for i := 0; i <= 4; i++ {
						t := float64(i) / 4
						var v vec3
						for a := 0; a < 3; a++ {
							v[a] = q.q0[a] + t*(q.q1[a]-q.q0[a])
						}
						if g := el.bar.toGlobal(v); g.norm() > 0 {
							bars = append(bars, arrowAt{m.alongBar(k, q.a+t*(q.b-q.a)), g, ends, 1})
						}
					}
				}
			}
			if el.shell != nil {
				pc := el.loads.corners
				local := el.loads.surface.add(vec3{0, 0, (pc[0] + pc[1] + pc[2]) / 3})
				if g := el.shell.toGlobal(local); g.norm() > 0 {
					c := m.Nodes[el.nodes[0]].add(m.Nodes[el.nodes[1]]).add(m.Nodes[el.nodes[2]]).scale(1.0 / 3)
					shells = append(shells, arrowAt{c, g, el.nodes[:3], 2})
				}
			}
		}
	}
	list = append(list, thin(bars)...)
	list = append(list, thin(shells)...)
	var top [3]float64
	for _, a := range list {
		top[a.kind] = math.Max(top[a.kind], a.f.norm())
	}
	for _, a := range list {
		l := 0.08 * size
		if a.kind != 0 {
			l *= 0.6
		}
		l *= 0.35 + 0.65*a.f.norm()/top[a.kind]
		s.arrow(a.tip, a.f, l, a.nodes)
	}
}

// thin keeps at most maxSymbols of a list, evenly.
func thin(list []arrowAt) []arrowAt {
	if len(list) <= maxSymbols {
		return list
	}
	var out []arrowAt
	step := float64(len(list)) / maxSymbols
	for i := 0.0; int(i) < len(list); i += step {
		out = append(out, list[int(i)])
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
		p := m.Nodes[n]
		switch {
		case t == len(translations) && r == len(rotations):
			s.box(p, h, []int{n})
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
		p := m.Nodes[sp.node]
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
		p := m.Nodes[ground[i]]
		s.prism(p, p.add(down.scale(2*h)), 0.25*h, []int{ground[i]})
	}
}
