package utils

import (
	"math"
	"slices"
	"strconv"
)

// How the elements of GiD are drawn, as go.fem draws its own (fem/viewer.go): the surfaces as they are, the volumes by the
// faces that are only of one element, and the bars as thin prisms with a ring of points at each station, with a strip for
// the diagram of each of their forces.

// gidPoint is a point of a drawn mesh. Its nodal values are between two nodes, and those of the elements, in the bars,
// between two slots.
type gidPoint struct {
	at      [3]float64
	node    [2]int // their places
	along   float64
	slot    [2]int
	between float64
}

func (p gidPoint) nodal(values []float32) float32 { return gidLerp(values, p.node, p.along) }
func (p gidPoint) ofBar(values []float32) float32 { return gidLerp(values, p.slot, p.between) }

func gidLerp(values []float32, i [2]int, t float64) float32 {
	if t == 0 || i[0] == i[1] {
		return values[i[0]]
	}
	return float32(float64(values[i[0]])*(1-t) + float64(values[i[1]])*t)
}

// gidDrawn is a mesh of the viewer
type gidDrawn struct {
	mesh     *gidMesh
	name     string
	points   []gidPoint
	vertices []int // the point of each one, three for each triangle
	slots    []int // of each vertex, where its value is when the results are on the elements
	edges    []byte
	rings    []int
	barAxes  []float32
	localX   []float32
	// a strip: the result it draws, and where each point moves to
	strip   *gidItem
	scale   float64
	offsets []float32
}

func (d *gidDrawn) triangle(points, slots [3]int, edges byte) {
	d.vertices = append(d.vertices, points[:]...)
	d.slots = append(d.slots, slots[:]...)
	d.edges = append(d.edges, '0'+edges)
}

// elementEdges is as MeshResult.Edges: the digits of the triangles, without those that only repeat
func (d *gidDrawn) elementEdges() string {
	for n := 1; n <= 64 && n <= len(d.edges); n++ {
		repeats := true
		for i := n; i < len(d.edges) && repeats; i++ {
			repeats = d.edges[i] == d.edges[i-n]
		}
		if repeats {
			if n == 1 && d.edges[0] == '7' {
				return ""
			}
			return string(d.edges[:n])
		}
	}
	return string(d.edges)
}

// the axes of the glTF have y up
func gidUp(v [3]float64) [3]float64 { return [3]float64{v[0], v[2], 0 - v[1]} }

func gidAppend(to []float32, v [3]float64) []float32 {
	v = gidUp(v)
	return append(to, float32(v[0]), float32(v[1]), float32(v[2]))
}

func gidSub(a, b [3]float64) [3]float64 { return [3]float64{a[0] - b[0], a[1] - b[1], a[2] - b[2]} }
func gidDot(a, b [3]float64) float64    { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }
func gidCross(a, b [3]float64) [3]float64 {
	return [3]float64{a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]}
}
func gidMove(a, d [3]float64, t float64) [3]float64 {
	return [3]float64{a[0] + t*d[0], a[1] + t*d[1], a[2] + t*d[2]}
}

// gidUnit: the vector itself when it has no length
func gidUnit(v [3]float64) [3]float64 {
	if l := math.Sqrt(gidDot(v, v)); l > 0 {
		return [3]float64{v[0] / l, v[1] / l, v[2] / l}
	}
	return v
}

// gidFace is a face that is drawn: its element and its nodes in it (gidShape.onFace)
type gidFace struct {
	element int
	nodes   []int
}

// facesOf gives the faces that a mesh of surfaces or volumes is drawn with, those of a volume seen from outside.
func (g *gidMeshes) facesOf(m *gidMesh) []gidFace {
	if faces, ok := g.faces[m]; ok {
		return faces
	}
	var out []gidFace
	if m.shape.dim == 2 {
		nodes := gidCount(m.per)
		for i := range m.ids {
			out = append(out, gidFace{i, nodes})
		}
	} else if m.shape.dim == 3 {
		times := map[gidKey]int{}
		for i := range m.ids {
			for _, f := range m.shape.faces {
				times[newGidKey(m.of(i), f)]++
			}
		}
		// of each face, its nodes in both directions
		var ways [][2][]int
		for _, f := range m.shape.faces {
			back := slices.Clone(f)
			slices.Reverse(back)
			ways = append(ways, [2][]int{m.shape.onFace(f, m.per), m.shape.onFace(back, m.per)})
		}
		for i := range m.ids {
			of := m.of(i)
			for k, f := range m.shape.faces {
				if times[newGidKey(of, f)] != 1 {
					continue
				}
				var middle, face [3]float64
				for c := range m.shape.corners {
					middle = gidMove(middle, g.nodes[of[c]], 1/float64(len(m.shape.corners)))
				}
				for _, c := range f {
					face = gidMove(face, g.nodes[of[c]], 1/float64(len(f)))
				}
				a := g.nodes[of[f[0]]]
				way := 0
				if gidDot(gidCross(gidSub(g.nodes[of[f[1]]], a), gidSub(g.nodes[of[f[2]]], a)), gidSub(face, middle)) < 0 {
					way = 1
				}
				out = append(out, gidFace{i, ways[k][way]})
			}
		}
	}
	if g.faces == nil {
		g.faces = map[*gidMesh][]gidFace{}
	}
	g.faces[m] = out
	return out
}

func (g *gidMeshes) places(stations int) gidPlaces {
	p := gidPlaces{node: map[int]int{}, elem: map[string]map[int][]gidSlot{}, stations: stations, found: map[*gidMesh]bool{}}
	node := func(n int) {
		if _, ok := p.node[n]; !ok {
			p.node[n] = len(p.node)
		}
	}
	for _, m := range g.meshes {
		of := p.elem[m.shape.family]
		if of == nil {
			of = map[int][]gidSlot{}
			p.elem[m.shape.family] = of
		}
		element := func(i, slots int) {
			of[m.ids[i]] = append(of[m.ids[i]], gidSlot{p.slots, m})
			p.slots += slots
		}
		if m.shape.dim == 1 {
			for i := range m.ids {
				element(i, stations)
				for _, n := range m.of(i) {
					node(n)
				}
			}
			continue
		}
		last := -1
		for _, f := range g.facesOf(m) {
			if f.element != last { // (those of an element are together)
				element(f.element, m.per)
				last = f.element
			}
			for _, n := range f.nodes {
				node(m.of(f.element)[n])
			}
		}
	}
	return p
}

// first is the first slot of an element of a mesh
func (p *gidPlaces) first(m *gidMesh, element int) int {
	for _, s := range p.elem[m.shape.family][m.ids[element]] {
		if s.mesh == m {
			return s.first
		}
	}
	return 0
}

// draw makes the meshes of the viewer: those of the model, in the order of the file, and the strips of the bars.
func (g *gidMeshes) draw(results *gidResults, items []*gidItem) []*gidDrawn {
	low, high := [3]float64{}, [3]float64{}
	first := true
	for n := range results.places.node {
		for c, x := range g.nodes[n] {
			if first || x < low[c] {
				low[c] = x
			}
			if first || x > high[c] {
				high[c] = x
			}
		}
		first = false
	}
	size := gidSub(high, low)
	span := max(math.Sqrt(gidDot(size, size)), 1e-9)

	var out, strips []*gidDrawn
	scales := g.stripScales(results, items, span)
	for _, m := range g.meshes {
		if m.shape.dim == 1 {
			bars := g.drawBars(m, results, span)
			out = append(out, bars)
			for _, i := range items {
				if scale, ok := scales[i]; ok {
					if s := g.drawStrip(m, results, i, scale); s != nil {
						strips = append(strips, s)
					}
				}
			}
			continue
		}
		d := &gidDrawn{mesh: m, name: m.name}
		at := map[int]int{}
		for _, f := range g.facesOf(m) {
			nodes, slot := m.of(f.element), results.places.first(m, f.element)
			for _, part := range gidParts[len(f.nodes)] {
				var points, slots [3]int
				for k, v := range part.nodes {
					n := nodes[f.nodes[v]]
					if _, ok := at[n]; !ok {
						at[n] = len(d.points)
						place := results.places.node[n]
						d.points = append(d.points, gidPoint{at: g.nodes[n], node: [2]int{place, place}})
					}
					points[k], slots[k] = at[n], slot+f.nodes[v]
				}
				d.triangle(points, slots, part.edges)
				if m.shape.dim == 2 && len(results.shellAxes) > 0 {
					d.localX = gidAppend(d.localX, results.shellAxes[m.ids[f.element]][0]) // none: 0, 0, 0
				}
			}
		}
		out = append(out, d)
	}
	// (after the model: the first mesh is always one of it)
	return append(out, strips...)
}

// barAxes are the axis of a bar from its first node, its length and its local y and z: those of the file or, without them,
// the z as upwards as it can be.
func (g *gidMeshes) barAxes(m *gidMesh, element int, results *gidResults) (a, x, y, z [3]float64, length float64) {
	nodes := m.of(element)
	a = g.nodes[nodes[0]]
	d := gidSub(g.nodes[nodes[1]], a)
	length = math.Sqrt(gidDot(d, d))
	x = gidUnit(d)
	if given, ok := results.barAxes[m.ids[element]]; ok && math.Abs(gidDot(given[0], x)) > 0.9 {
		y = given[1]
		if gidDot(given[0], x) < 0 { // (the bar goes the other way: its z stays)
			y = [3]float64{0 - y[0], 0 - y[1], 0 - y[2]}
		}
		y = gidUnit(gidMove(y, x, 0-gidDot(y, x)))
	} else {
		up := [3]float64{0, 0, 1}
		if math.Abs(x[2]) > 0.999 {
			up = [3]float64{0, 1, 0}
		}
		y = gidUnit(gidCross(up, x))
	}
	return a, x, y, gidCross(x, y), length
}

// station is a point of the axis of a bar, t (0 to 1) from its start
func (g *gidMeshes) station(m *gidMesh, element int, results *gidResults, t float64) gidPoint {
	nodes := m.of(element)
	p := gidPoint{}
	from, to := nodes[0], nodes[1]
	p.along = t
	if m.per == 3 {
		if t <= 0.5 {
			to, p.along = nodes[2], 2*t
		} else {
			from, p.along = nodes[2], 2*t-1
		}
	}
	p.node = [2]int{results.places.node[from], results.places.node[to]}
	p.at = gidMove(g.nodes[from], gidSub(g.nodes[to], g.nodes[from]), p.along)
	first, last := results.places.first(m, element), results.places.stations-1
	i := min(int(t*float64(last)), last-1)
	p.slot, p.between = [2]int{first + i, first + i + 1}, t*float64(last)-float64(i)
	if p.along == 1 {
		p.node[0], p.along = p.node[1], 0
	}
	if p.between > 1-1e-9 {
		p.slot[0], p.between = p.slot[1], 0
	}
	return p
}

const gidBarSides = 8

// The file does not say the sections: the bars are drawn with one that can be seen.
func (g *gidMeshes) drawBars(m *gidMesh, results *gidResults, span float64) *gidDrawn {
	d := &gidDrawn{mesh: m, name: m.name}
	stations := results.places.stations
	radius := 0.005 * span
	for e := range m.ids {
		_, x, y, z, length := g.barAxes(m, e, results)
		base, slot, section := len(d.points), results.places.first(m, e), e*stations
		size := min(0.3*length, 0.05*span)
		if length > 0 {
			d.barAxes = append(d.barAxes, float32(section+stations/2))
			for _, axis := range [][3]float64{x, y} {
				d.barAxes = gidAppend(d.barAxes, gidMove([3]float64{}, axis, size))
			}
		}
		for s := range stations {
			p := g.station(m, e, results, float64(s)/float64(stations-1))
			centre := p.at
			for k := range gidBarSides {
				sin, cos := math.Sincos(2 * math.Pi * float64(k) / gidBarSides)
				p.at = gidMove(gidMove(centre, y, radius*cos), z, radius*sin)
				d.points = append(d.points, p)
				d.rings = append(d.rings, section+s)
			}
		}
		for s := range stations - 1 {
			for k := range gidBarSides {
				a1, a2 := base+s*gidBarSides+k, base+s*gidBarSides+(k+1)%gidBarSides
				b1, b2 := a1+gidBarSides, a2+gidBarSides
				one, two := byte(2), byte(4) // the sections only at the ends of the element
				if s == 0 {
					one |= 1
				}
				if s == stations-2 {
					two |= 2
				}
				d.triangle([3]int{a1, a2, b2}, [3]int{slot + s, slot + s, slot + s + 1}, one)
				d.triangle([3]int{a1, b2, b1}, [3]int{slot + s, slot + s + 1, slot + s + 1}, two)
			}
		}
		end, last := base+(stations-1)*gidBarSides, slot+stations-1
		for k := 1; k+1 < gidBarSides; k++ {
			d.triangle([3]int{base, base + k + 1, base + k}, [3]int{slot, slot, slot}, 0)
			d.triangle([3]int{end, end + k, end + k + 1}, [3]int{last, last, last}, 0)
		}
	}
	return d
}

// the forces of the bars that have a diagram
var gidBarForces = map[string]string{"Axial_Force": "N", "Shear_Y": "Vy", "Shear_Z": "Vz", "Torsion": "T", "Bending_Moment_Y": "My", "Bending_Moment_Z": "Mz"}

// stripScales gives the length of the diagram of each force for each unit of it: the largest of all the steps takes a
// twentieth of the model, or a fifth of the longest bar.
func (g *gidMeshes) stripScales(results *gidResults, items []*gidItem, span float64) map[*gidItem]float64 {
	longest := 0.0
	var slots [][2]int
	for _, m := range g.meshes {
		if m.shape.dim != 1 {
			continue
		}
		for e := range m.ids {
			_, _, _, _, length := g.barAxes(m, e, results)
			longest = max(longest, length)
			first := results.places.first(m, e)
			slots = append(slots, [2]int{first, first + results.places.stations})
		}
	}
	out := map[*gidItem]float64{}
	if longest == 0 {
		return out
	}
	tops, largest := map[*gidItem]float64{}, 0.0
	sizeOf := func(i *gidItem) float64 { // a moment as a force
		if n := gidBarForces[i.name]; n == "T" || n == "My" || n == "Mz" {
			return tops[i] / longest
		}
		return tops[i]
	}
	for _, i := range items {
		if gidBarForces[i.name] == "" || i.derived != nil || i.series.onNodes {
			continue
		}
		tops[i] = 0
		for _, columns := range i.series.values {
			if i.column >= len(columns) {
				continue
			}
			for _, s := range slots {
				for _, v := range columns[i.column][s[0]:s[1]] {
					if v == v {
						tops[i] = max(tops[i], math.Abs(float64(v)))
					}
				}
			}
		}
		largest = max(largest, sizeOf(i))
	}
	for i, top := range tops {
		out[i] = 0
		if sizeOf(i) > 1e-9*largest { // (not what is only the rounding of the others)
			out[i] = max(0.2*longest, 0.05*span) / top
		}
	}
	return out
}

// drawStrip makes the diagram of a force along the bars, flat: the viewer moves its points. Nil: these bars do not have it.
// Its name says whose it is (frontend, ownerIndex), without what three.js takes out of the names.
// The moments are drawn on the side in tension, as those of go.fem: the same signs (checked with the results of RamSeries
// for the moment about z).
func (g *gidMeshes) drawStrip(m *gidMesh, results *gidResults, i *gidItem, scale float64) *gidDrawn {
	d := &gidDrawn{mesh: m, name: "_" + gidBarForces[i.name] + "-" + gidNotInName.ReplaceAllString(m.name, "_"), strip: i, scale: scale}
	// the zeros are those of the last step
	last := -1
	for frame, columns := range i.series.values {
		if i.column < len(columns) {
			last = max(last, frame)
		}
	}
	if last < 0 {
		return nil
	}
	values, stations, some := i.series.values[last][i.column], results.places.stations, false
	for e := range m.ids {
		_, _, y, z, _ := g.barAxes(m, e, results)
		side := y
		switch gidBarForces[i.name] {
		case "Vz", "My":
			side = z
		case "Mz": // a positive moment has tension at −y
			side = [3]float64{0 - y[0], 0 - y[1], 0 - y[2]}
		}
		first := results.places.first(m, e)
		var at []float64
		for s := range stations {
			a := float64(values[first+s])
			some = some || a == a
			at = append(at, float64(s)/float64(stations-1))
			if s+1 < stations {
				if b := float64(values[first+s+1]); a*b < 0 {
					at = append(at, (float64(s)+a/(a-b))/float64(stations-1))
				}
			}
		}
		base := len(d.points)
		for k, t := range at {
			p := g.station(m, e, results, t)
			d.points = append(d.points, p, p)
			d.offsets = gidAppend(append(d.offsets, 0, 0, 0), side)
			if k > 0 {
				a, b := base+2*k-2, base+2*k
				d.triangle([3]int{a, b, b + 1}, [3]int{}, 3)
				d.triangle([3]int{a, b + 1, a + 1}, [3]int{}, 6)
			}
		}
	}
	if !some {
		return nil
	}
	return d
}

// result gives the values of a result in a mesh for a step, and whether they are on its points or on its vertices; nil:
// it does not have it.
func (d *gidDrawn) result(i *gidItem, frame int, displacement bool, barDisplacement *gidSeries) (values []float32, onPoints bool) {
	if d.strip != nil && d.strip != i && !displacement {
		return nil, false
	}
	columns := i.series.values[frame]
	if i.column >= len(columns) {
		return nil, false
	}
	from := columns[i.column]
	switch {
	case i.series.onNodes:
		if i.dim != 0 && i.dim != d.mesh.shape.dim {
			return nil, false
		}
		// the bars have their own, also between their nodes
		var own []float32
		if displacement && d.mesh.shape.dim == 1 && barDisplacement != nil {
			if c := barDisplacement.values[frame]; i.column < len(c) {
				own = c[i.column]
			}
		}
		values = make([]float32, len(d.points))
		for k, p := range d.points {
			values[k] = p.nodal(from)
			if own != nil {
				if v := p.ofBar(own); v == v {
					values[k] = v
				}
			}
		}
		return values, true
	case d.strip != nil:
		values = make([]float32, len(d.points))
		for k, p := range d.points {
			values[k] = p.ofBar(from)
		}
		return values, true
	}
	values = make([]float32, len(d.vertices))
	for k, s := range d.slots {
		values[k] = from[s]
	}
	return values, false
}

// merge joins what RamSeries gives twice because its elements are of two kinds: "Beams//Axial_Force" of the beams and
// "Beams//Axial_Force_2" of the cables, or "Shells//…" of the shells and "…_2" of the membranes. Those of a kind that are
// always 0 where the others are not (the moments of a cable) are not a result of it. The displacements on the Gauss points
// of the bars, besides those of the nodes, are taken to move them.
func (r *gidResults) merge() {
	byPath := map[string]*gidSeries{}
	for _, s := range r.series {
		byPath[gidFlat(s.path)] = s
	}
	groups := map[*gidSeries][]*gidSeries{}
	gone := map[*gidSeries]bool{}
	for _, s := range r.series {
		suffix := gidAgain.FindString(s.path)
		if s.onNodes || suffix == "" {
			continue
		}
		base := byPath[gidFlat(s.path[:len(s.path)-len(suffix)])]
		if base == nil || base == s {
			continue
		}
		if n, _ := strconv.Atoi(suffix[1:]); n < 2 {
			continue
		}
		switch {
		case base.onNodes && base.kind == "vector" && gidDisplacement.MatchString(base.path):
			gone[s] = true
			if s.family != "linear" {
				continue
			}
			if r.barDisplacement == nil {
				r.barDisplacement = s
			} else {
				r.barDisplacement.add(s)
			}
		case !base.onNodes && base.kind == s.kind && base.columns() == s.columns():
			groups[base] = append(groups[base], s)
		}
	}
	for base, others := range groups {
		all := []*gidSeries{base}
		for _, s := range others {
			if !slices.ContainsFunc(all, s.meets) {
				all = append(all, s)
				gone[s] = true
			}
		}
		if len(all) == 1 {
			continue
		}
		if all = slices.DeleteFunc(all, (*gidSeries).zero); len(all) == 0 {
			all = append(all, base)
		}
		joined := &gidSeries{values: map[int][][]float32{}}
		for _, s := range all {
			joined.add(s)
		}
		base.values = joined.values
	}
	r.series = slices.DeleteFunc(r.series, func(s *gidSeries) bool { return gone[s] })
}

// add takes the values of another series where this one has none
func (s *gidSeries) add(o *gidSeries) {
	for frame, columns := range o.values {
		if s.values[frame] == nil {
			s.values[frame] = columns
			continue
		}
		for c, from := range columns {
			if c >= len(s.values[frame]) {
				break
			}
			for i, v := range from {
				if to := s.values[frame][c]; to[i] != to[i] {
					to[i] = v
				}
			}
		}
	}
}

// meets says whether two series have values in the same place
func (s *gidSeries) meets(o *gidSeries) bool {
	for frame, a := range s.values {
		for c, b := range o.values[frame] {
			if c >= len(a) {
				break
			}
			for i := range b {
				if a[c][i] == a[c][i] && b[i] == b[i] {
					return true
				}
			}
		}
	}
	return false
}

func (s *gidSeries) zero() bool {
	for _, columns := range s.values {
		for _, values := range columns {
			if slices.ContainsFunc(values, func(v float32) bool { return v == v && v != 0 }) {
				return false
			}
		}
	}
	return true
}

// leaveParts leaves out the meshes that only repeat the faces or the edges of others and have no results of their own
func (g *gidMeshes) leaveParts(found map[*gidMesh]bool) {
	parts := g.onOthers()
	g.meshes = slices.DeleteFunc(g.meshes, func(m *gidMesh) bool { return parts[m] && !found[m] })
}
