package fem

import (
	"math"
	"sort"
)

// Isotropic remeshing of a surface given by triangles (Botsch & Kobbelt, "A remeshing approach to multiresolution
// modeling", 2004), with a size that changes over it: the sides longer than 4/3 of the size there are split, those
// shorter than 4/5 of it collapsed, the diagonals turned to give each point six neighbours (four on a border) and the
// points moved to the centre of their neighbours, along the surface. The points stay on the surface given; those of
// its features (its borders and sharp edges) stay on them, and their corners do not move.

const (
	remeshFeatureAngle = 40.0 // degrees between two faces that make a sharp edge
	remeshCornerAngle  = 40.0 // degrees a feature turns at a point that make it a corner
	remeshIterations   = 10
)

// surfRef is the surface to follow: its triangles and its features.
type surfRef struct {
	pts    []vec3
	tris   [][3]int
	grid   *triGrid
	seen   map[int]int
	stamp  int
	reach  float64
	feat   map[[2]int]int // a feature side of the triangles: its curve
	curves [][][2]vec3    // the sides of each feature curve
	corner map[int]bool
}

func ekey(u, v int) [2]int {
	if u < v {
		return [2]int{u, v}
	}
	return [2]int{v, u}
}

func triNormal(a, b, c vec3) vec3 { return b.sub(a).cross(c.sub(a)) }

func unit(v vec3) vec3 {
	if l := v.norm(); l > 0 {
		return v.scale(1 / l)
	}
	return v
}

// newSurfRef finds the features of a surface: the sides of one triangle (its borders) or of more than two, and those
// where its faces meet at more than remeshFeatureAngle; chained into curves, broken at their corners.
func newSurfRef(pts []vec3, tris [][3]int, cell float64) *surfRef {
	r := &surfRef{pts: pts, tris: tris, seen: map[int]int{}, feat: map[[2]int]int{}, corner: map[int]bool{}, reach: cell}
	r.grid = newTriGrid(pts, tris, cell)
	faces := map[[2]int][]int{}
	for i, t := range tris {
		for k := 0; k < 3; k++ {
			key := ekey(t[k], t[(k+1)%3])
			faces[key] = append(faces[key], i)
		}
	}
	cosF := math.Cos(remeshFeatureAngle * math.Pi / 180)
	var featEdges [][2]int
	for key, fs := range faces {
		sharp := len(fs) != 2
		if !sharp {
			a, b := tris[fs[0]], tris[fs[1]]
			na, nb := unit(triNormal(pts[a[0]], pts[a[1]], pts[a[2]])), unit(triNormal(pts[b[0]], pts[b[1]], pts[b[2]]))
			// (a triangle without area turns no way)
			sharp = na.norm() > 0 && nb.norm() > 0 && na.dot(nb) < cosF
		}
		if sharp {
			featEdges = append(featEdges, key)
		}
	}
	sort.Slice(featEdges, func(i, j int) bool {
		return featEdges[i][0] < featEdges[j][0] || featEdges[i][0] == featEdges[j][0] && featEdges[i][1] < featEdges[j][1]
	})
	at := map[int][]int{} // a point: its feature sides
	for i, e := range featEdges {
		at[e[0]] = append(at[e[0]], i)
		at[e[1]] = append(at[e[1]], i)
	}
	cosC := math.Cos(remeshCornerAngle * math.Pi / 180)
	for v, es := range at {
		if len(es) != 2 {
			r.corner[v] = true
			continue
		}
		e0, e1 := featEdges[es[0]], featEdges[es[1]]
		a, b := e0[0]+e0[1]-v, e1[0]+e1[1]-v
		if unit(pts[v].sub(pts[a])).dot(unit(pts[b].sub(pts[v]))) < cosC {
			r.corner[v] = true
		}
	}
	// the curves: the feature sides joined at points that are not corners
	curveOf := make([]int, len(featEdges))
	for i := range curveOf {
		curveOf[i] = -1
	}
	for i := range featEdges {
		if curveOf[i] >= 0 {
			continue
		}
		c := len(r.curves)
		r.curves = append(r.curves, nil)
		stack := []int{i}
		curveOf[i] = c
		for len(stack) > 0 {
			e := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			r.feat[featEdges[e]] = c
			r.curves[c] = append(r.curves[c], [2]vec3{pts[featEdges[e][0]], pts[featEdges[e][1]]})
			for _, v := range featEdges[e] {
				if r.corner[v] {
					continue
				}
				for _, x := range at[v] {
					if curveOf[x] < 0 {
						curveOf[x] = c
						stack = append(stack, x)
					}
				}
			}
		}
	}
	return r
}

// project is the point of the surface nearest to p.
func (r *surfRef) project(p vec3) vec3 {
	if i := r.nearest(p); i >= 0 {
		t := r.tris[i]
		return closestOnTriangle(p, r.pts[t[0]], r.pts[t[1]], r.pts[t[2]])
	}
	return p
}

// nearest is the triangle nearest to p (-1: none).
func (r *surfRef) nearest(p vec3) int {
	best, bd := -1, math.Inf(1)
	if r.grid != nil {
		reach := r.reach
		for k := 0; k < 5 && math.IsInf(bd, 1); k++ {
			r.stamp++
			d := vec3{reach, reach, reach}
			for _, i := range r.grid.near(p.sub(d), p.add(d), r.seen, r.stamp) {
				t := r.tris[i]
				q := closestOnTriangle(p, r.pts[t[0]], r.pts[t[1]], r.pts[t[2]])
				if x := q.sub(p).norm(); x < bd && x <= reach {
					best, bd = i, x
				}
			}
			reach *= 4
		}
		if !math.IsInf(bd, 1) {
			return best
		}
	}
	for i, t := range r.tris {
		q := closestOnTriangle(p, r.pts[t[0]], r.pts[t[1]], r.pts[t[2]])
		if x := q.sub(p).norm(); x < bd {
			best, bd = i, x
		}
	}
	return best
}

// projectCurve is the point of a feature curve nearest to p.
func (r *surfRef) projectCurve(c int, p vec3) vec3 {
	best, bd := p, math.Inf(1)
	for _, s := range r.curves[c] {
		d := s[1].sub(s[0])
		t := 0.0
		if l := d.dot(d); l > 0 {
			t = math.Max(0, math.Min(1, p.sub(s[0]).dot(d)/l))
		}
		q := s[0].add(d.scale(t))
		if x := q.sub(p).norm(); x < bd {
			best, bd = q, x
		}
	}
	return best
}

// rmesh is the mesh being remeshed.
type rmesh struct {
	p     []vec3
	alive []bool
	kind  []int8 // 0 free, 1 on a feature curve, 2 a corner
	curve []int
	vt    [][]int // the triangles of each point
	t     [][3]int
	tdead []bool
	feat  map[[2]int]int
	// locked: sides of the border shared with a structured mesh, which keep the points of that mesh (never split)
	locked map[[2]int]bool
	ref    *surfRef
	size   func(vec3) float64
	max    int // triangles
}

func newRmesh(ref *surfRef, size func(vec3) float64, maxTris int) *rmesh {
	m := &rmesh{ref: ref, size: size, max: maxTris, feat: map[[2]int]int{}, locked: map[[2]int]bool{}}
	for i, p := range ref.pts {
		m.p = append(m.p, p)
		m.alive = append(m.alive, true)
		m.kind = append(m.kind, 0)
		m.curve = append(m.curve, -1)
		m.vt = append(m.vt, nil)
		if ref.corner[i] {
			m.kind[i] = 2
		}
	}
	for e, c := range ref.feat {
		m.feat[e] = c
		for _, v := range e {
			if m.kind[v] == 0 {
				m.kind[v], m.curve[v] = 1, c
			}
		}
	}
	for _, t := range ref.tris {
		m.addTri(t)
	}
	return m
}

func (m *rmesh) addTri(t [3]int) int {
	m.t = append(m.t, t)
	m.tdead = append(m.tdead, false)
	k := len(m.t) - 1
	for _, v := range t {
		m.vt[v] = append(m.vt[v], k)
	}
	return k
}

func (m *rmesh) addPoint(p vec3, kind int8, curve int) int {
	m.p = append(m.p, p)
	m.alive = append(m.alive, true)
	m.kind = append(m.kind, kind)
	m.curve = append(m.curve, curve)
	m.vt = append(m.vt, nil)
	return len(m.p) - 1
}

func (m *rmesh) dropVT(v, t int) {
	l := m.vt[v]
	for i, x := range l {
		if x == t {
			l[i] = l[len(l)-1]
			m.vt[v] = l[:len(l)-1]
			return
		}
	}
}

func has(t [3]int, v int) bool { return t[0] == v || t[1] == v || t[2] == v }

// edgeTris are the triangles of the side u v.
func (m *rmesh) edgeTris(u, v int) []int {
	var out []int
	for _, t := range m.vt[u] {
		if has(m.t[t], v) {
			out = append(out, t)
		}
	}
	return out
}

func (m *rmesh) neighbours(u int) map[int]bool {
	n := map[int]bool{}
	for _, t := range m.vt[u] {
		for _, x := range m.t[t] {
			if x != u {
				n[x] = true
			}
		}
	}
	return n
}

func (m *rmesh) normal(t [3]int) vec3 { return triNormal(m.p[t[0]], m.p[t[1]], m.p[t[2]]) }

// good tells a triangle that turns about as before (n0, the normal it had) and is not a sliver: its shape (ratio) at
// least 0.05, or than floor, the worst of those it replaces (a change that does not make them worse).
func (m *rmesh) good(a, b, c vec3, n0 vec3, floor float64) bool {
	if ratio(a, b, c) < math.Min(remeshSliver, floor) {
		return false
	}
	return n0.norm() == 0 || unit(triNormal(a, b, c)).dot(unit(n0)) > 0.5
}

const remeshSliver = 0.05

// ratio is twice the area of a triangle over its longest side squared: √3/2 equilateral, 0 flat.
func ratio(a, b, c vec3) float64 {
	l := math.Max(b.sub(a).norm(), math.Max(c.sub(b).norm(), a.sub(c).norm()))
	if l == 0 {
		return 0
	}
	return triNormal(a, b, c).norm() / (l * l)
}

func (m *rmesh) ratioOf(t int) float64 {
	tr := m.t[t]
	return ratio(m.p[tr[0]], m.p[tr[1]], m.p[tr[2]])
}

// worst is the shape of the worst triangle of a point.
func (m *rmesh) worst(v int) float64 {
	w := math.Inf(1)
	for _, t := range m.vt[v] {
		w = math.Min(w, m.ratioOf(t))
	}
	return w
}

type redge struct {
	u, v int
	l    float64
}

func (m *rmesh) edges() []redge {
	seen := map[[2]int]bool{}
	var out []redge
	for k, t := range m.t {
		if m.tdead[k] {
			continue
		}
		for i := 0; i < 3; i++ {
			key := ekey(t[i], t[(i+1)%3])
			if !seen[key] {
				seen[key] = true
				out = append(out, redge{key[0], key[1], m.p[key[0]].sub(m.p[key[1]]).norm()})
			}
		}
	}
	return out
}

func (m *rmesh) count() int {
	n := 0
	for _, d := range m.tdead {
		if !d {
			n++
		}
	}
	return n
}

func (m *rmesh) mid(u, v int) vec3 { return m.p[u].add(m.p[v]).scale(0.5) }

// splitLong splits the sides longer than 4/3 of the size, the longest first, until there are none.
func (m *rmesh) splitLong() {
	for round := 0; round < 30; round++ {
		var long []redge
		for _, e := range m.edges() {
			if e.l > 4.0/3*m.size(m.mid(e.u, e.v)) {
				long = append(long, e)
			}
		}
		if len(long) == 0 {
			return
		}
		sort.SliceStable(long, func(i, j int) bool { return long[i].l > long[j].l })
		for _, e := range long {
			if m.count() > m.max {
				return
			}
			if m.locked[ekey(e.u, e.v)] {
				continue
			}
			m.split(e.u, e.v)
		}
	}
}

func (m *rmesh) split(u, v int) {
	ts := m.edgeTris(u, v)
	if len(ts) == 0 {
		return
	}
	key := ekey(u, v)
	c, isFeat := m.feat[key]
	var x int
	if isFeat {
		x = m.addPoint(m.ref.projectCurve(c, m.mid(u, v)), 1, c)
		delete(m.feat, key)
		m.feat[ekey(u, x)] = c
		m.feat[ekey(x, v)] = c
	} else {
		x = m.addPoint(m.ref.project(m.mid(u, v)), 0, -1)
	}
	if m.locked[key] {
		delete(m.locked, key)
		m.locked[ekey(u, x)] = true
		m.locked[ekey(x, v)] = true
	}
	for _, t := range ts {
		a, b := m.t[t], m.t[t]
		for k := 0; k < 3; k++ {
			if a[k] == v {
				a[k] = x
			}
			if b[k] == u {
				b[k] = x
			}
		}
		m.t[t] = a
		m.dropVT(v, t)
		m.vt[x] = append(m.vt[x], t)
		m.addTri(b)
	}
}

// collapseShort joins the sides shorter than 4/5 of the size into one point, the shortest first.
func (m *rmesh) collapseShort() {
	var short []redge
	for _, e := range m.edges() {
		if e.l < 0.8*m.size(m.mid(e.u, e.v)) {
			short = append(short, e)
		}
	}
	sort.SliceStable(short, func(i, j int) bool { return short[i].l < short[j].l })
	for _, e := range short {
		if !m.alive[e.u] || !m.alive[e.v] || len(m.edgeTris(e.u, e.v)) == 0 {
			continue
		}
		if m.p[e.u].sub(m.p[e.v]).norm() >= 0.8*m.size(m.mid(e.u, e.v)) {
			continue
		}
		u, v := e.u, e.v
		if m.kind[u] > m.kind[v] {
			u, v = v, u
		}
		if m.canCollapse(u, v) {
			m.collapse(u, v)
		} else if m.canCollapse(v, u) {
			m.collapse(v, u)
		}
	}
}

// canCollapse tells whether u can go into v: a corner stays, a point of a curve only goes along it, the mesh stays a
// surface (the neighbours both have are those of the triangles of the side), no side gets too long and no triangle
// turns over.
func (m *rmesh) canCollapse(u, v int) bool {
	if m.kind[u] == 2 {
		return false
	}
	c, isFeat := m.feat[ekey(u, v)]
	if m.kind[u] == 1 && (!isFeat || m.curve[u] != c) {
		return false
	}
	shared := m.edgeTris(u, v)
	nu, nv := m.neighbours(u), m.neighbours(v)
	common := 0
	for x := range nu {
		if nv[x] {
			common++
		}
	}
	if common != len(shared) || len(nu)+len(nv)-2-common < 3 {
		return false
	}
	for x := range nu {
		if x != v && m.p[v].sub(m.p[x]).norm() > 4.0/3*m.size(m.mid(v, x)) {
			return false
		}
	}
	floor := m.worst(u)
	for _, t := range m.vt[u] {
		tr := m.t[t]
		if has(tr, v) {
			continue
		}
		n0 := m.normal(tr)
		var q [3]vec3
		for k, x := range tr {
			q[k] = m.p[x]
			if x == u {
				q[k] = m.p[v]
			}
		}
		if !m.good(q[0], q[1], q[2], n0, floor) {
			return false
		}
	}
	return true
}

func (m *rmesh) collapse(u, v int) {
	nu := m.neighbours(u)
	_, isFeat := m.feat[ekey(u, v)]
	for _, t := range append([]int(nil), m.vt[u]...) {
		tr := m.t[t]
		if has(tr, v) {
			m.tdead[t] = true
			for _, x := range tr {
				if x != u {
					m.dropVT(x, t)
				}
			}
			continue
		}
		for k := range tr {
			if tr[k] == u {
				tr[k] = v
			}
		}
		m.t[t] = tr
		m.vt[v] = append(m.vt[v], t)
	}
	m.vt[u] = nil
	m.alive[u] = false
	if isFeat {
		delete(m.feat, ekey(u, v))
		delete(m.locked, ekey(u, v))
		for x := range nu {
			if cx, ok := m.feat[ekey(u, x)]; ok {
				delete(m.feat, ekey(u, x))
				m.feat[ekey(v, x)] = cx
			}
			if m.locked[ekey(u, x)] {
				delete(m.locked, ekey(u, x))
				m.locked[ekey(v, x)] = true
			}
		}
	}
}

// fix keeps the sides of the border shared with a structured mesh (locked, by their points) with their points, and
// puts there the points of that mesh (which has those of the sides too): then both have the same points there.
func (m *rmesh) fix(locked [][2]int, points []vec3, eps float64) {
	for _, e := range locked {
		m.locked[ekey(e[0], e[1])] = true
		m.kind[e[0]], m.kind[e[1]] = 2, 2
	}
	// (the points of the structured mesh are on the smooth surface: a bit off the sides, by their sagitta)
	for _, f := range points {
		keys := make([][2]int, 0, len(m.locked))
		for e := range m.locked {
			keys = append(keys, e)
		}
		sort.Slice(keys, func(i, j int) bool {
			return keys[i][0] < keys[j][0] || keys[i][0] == keys[j][0] && keys[i][1] < keys[j][1]
		})
		best, bd, at := [2]int{-1, -1}, math.Inf(1), false
		for _, e := range keys {
			a, b := m.p[e[0]], m.p[e[1]]
			if f.sub(a).norm() <= eps || f.sub(b).norm() <= eps {
				at = true
				break
			}
			d := b.sub(a)
			t := f.sub(a).dot(d) / d.dot(d)
			if t <= 0 || t >= 1 {
				continue
			}
			if x := a.add(d.scale(t)).sub(f).norm(); x < bd && x <= math.Max(eps, 0.02*d.norm()) {
				best, bd = e, x
			}
		}
		if at || best[0] < 0 {
			continue
		}
		n := len(m.p)
		m.split(best[0], best[1])
		if len(m.p) == n+1 {
			m.p[n] = f
			m.kind[n] = 2
		}
	}
}

// flipEdges turns the diagonal of two triangles when it brings their points nearer six neighbours each (four on a
// border), or, with delaunay, when the angles in front of it add up to more than π.
func (m *rmesh) flipEdges(delaunay bool) {
	count := map[[2]int]int{}
	for k, t := range m.t {
		if m.tdead[k] {
			continue
		}
		for i := 0; i < 3; i++ {
			count[ekey(t[i], t[(i+1)%3])]++
		}
	}
	border := map[int]bool{}
	valence := map[int]int{}
	for e, n := range count {
		valence[e[0]]++
		valence[e[1]]++
		if n == 1 {
			border[e[0]], border[e[1]] = true, true
		}
	}
	target := func(v int) int {
		if border[v] {
			return 4
		}
		return 6
	}
	angle := func(a, b, c vec3) float64 { // at a
		x, y := b.sub(a), c.sub(a)
		return math.Atan2(x.cross(y).norm(), x.dot(y))
	}
	for _, e := range m.edges() {
		u, v := e.u, e.v
		if _, f := m.feat[ekey(u, v)]; f {
			continue
		}
		ts := m.edgeTris(u, v)
		if len(ts) != 2 {
			continue
		}
		A, B := m.t[ts[0]], m.t[ts[1]]
		// A = (u, v, a), B = (v, u, c)
		for k := 0; k < 3; k++ {
			if A[k] == v && A[(k+1)%3] == u {
				u, v = v, u
				break
			}
		}
		var a, c int
		for k := 0; k < 3; k++ {
			if A[k] == u {
				a = A[(k+2)%3]
			}
			if B[k] == u {
				c = B[(k+1)%3]
			}
		}
		if a == c || m.neighbours(a)[c] {
			continue
		}
		if delaunay {
			if angle(m.p[a], m.p[u], m.p[v])+angle(m.p[c], m.p[v], m.p[u]) <= math.Pi+1e-9 {
				continue
			}
		} else {
			dev := func(du, dv, da, dc int) int {
				s := 0
				for i, x := range [4]int{u, v, a, c} {
					d := valence[x] + [4]int{du, dv, da, dc}[i] - target(x)
					s += d * d
				}
				return s
			}
			if dev(-1, -1, 1, 1) >= dev(0, 0, 0, 0) {
				continue
			}
		}
		na, nb := m.normal(A), m.normal(B)
		if unit(na).dot(unit(nb)) < 0.8 {
			continue // not flat enough there: turning it would change the surface
		}
		n0 := na.add(nb)
		floor := math.Min(m.ratioOf(ts[0]), m.ratioOf(ts[1]))
		if !m.good(m.p[u], m.p[c], m.p[a], n0, floor) || !m.good(m.p[c], m.p[v], m.p[a], n0, floor) {
			continue
		}
		m.t[ts[0]] = [3]int{u, c, a}
		m.t[ts[1]] = [3]int{c, v, a}
		m.dropVT(v, ts[0])
		m.vt[c] = append(m.vt[c], ts[0])
		m.dropVT(u, ts[1])
		m.vt[a] = append(m.vt[a], ts[1])
		valence[u]--
		valence[v]--
		valence[a]++
		valence[c]++
	}
}

// relax moves each point towards the centre of its triangles (by their area), along the surface; a point of a curve
// towards the middle of its two neighbours on it, along the curve.
func (m *rmesh) relax() {
	for v := range m.p {
		if !m.alive[v] || m.kind[v] == 2 || len(m.vt[v]) == 0 {
			continue
		}
		p := m.p[v]
		var to vec3
		if m.kind[v] == 1 {
			var ends []int
			for x := range m.neighbours(v) {
				if c, ok := m.feat[ekey(v, x)]; ok && c == m.curve[v] {
					ends = append(ends, x)
				}
			}
			if len(ends) != 2 {
				continue
			}
			to = m.ref.projectCurve(m.curve[v], p.add(m.mid(ends[0], ends[1]).sub(p).scale(0.5)))
		} else {
			var c, n vec3
			area := 0.0
			for _, t := range m.vt[v] {
				tr := m.t[t]
				nt := m.normal(tr)
				a := nt.norm() / 2
				c = c.add(m.p[tr[0]].add(m.p[tr[1]]).add(m.p[tr[2]]).scale(a / 3))
				n = n.add(nt)
				area += a
			}
			if area == 0 {
				continue
			}
			n = unit(n)
			d := c.scale(1 / area).sub(p)
			d = d.sub(n.scale(n.dot(d)))
			to = m.ref.project(p.add(d))
		}
		ok := true
		floor := m.worst(v)
		for _, t := range m.vt[v] {
			tr := m.t[t]
			var q [3]vec3
			for k, x := range tr {
				q[k] = m.p[x]
				if x == v {
					q[k] = to
				}
			}
			if !m.good(q[0], q[1], q[2], m.normal(tr), floor) {
				ok = false
				break
			}
		}
		if ok {
			m.p[v] = to
		}
	}
}

// clean takes away the slivers left (next to points that cannot move): the shortest side of each goes into one point,
// or the diagonal in front of its widest angle is turned.
func (m *rmesh) clean() {
	for round := 0; round < 5; round++ {
		changed := false
		for k := range m.t {
			if m.tdead[k] || m.ratioOf(k) >= remeshSliver {
				continue
			}
			tr := m.t[k]
			sides := [3][2]int{{tr[0], tr[1]}, {tr[1], tr[2]}, {tr[2], tr[0]}}
			sort.Slice(sides[:], func(i, j int) bool {
				return m.p[sides[i][0]].sub(m.p[sides[i][1]]).norm() < m.p[sides[j][0]].sub(m.p[sides[j][1]]).norm()
			})
			u, v := sides[0][0], sides[0][1]
			if m.kind[u] > m.kind[v] {
				u, v = v, u
			}
			if m.canCollapse(u, v) {
				m.collapse(u, v)
				changed = true
			} else if m.canCollapse(v, u) {
				m.collapse(v, u)
				changed = true
			}
		}
		m.flipEdges(true)
		if !changed {
			return
		}
	}
}

// result is the mesh with its points and triangles renumbered.
func (m *rmesh) result() ([]vec3, [][3]int) {
	index := make([]int, len(m.p))
	for i := range index {
		index[i] = -1
	}
	var pts []vec3
	var tris [][3]int
	for k, t := range m.t {
		if m.tdead[k] {
			continue
		}
		var n [3]int
		for i, v := range t {
			if index[v] < 0 {
				index[v] = len(pts)
				pts = append(pts, m.p[v])
			}
			n[i] = index[v]
		}
		tris = append(tris, n)
	}
	return pts, tris
}

// remesh gives a surface triangles of about the size asked at each point (at most maxTris). locked and fixed: the
// sides of its border shared with a structured mesh and the points of that mesh on them, kept.
func remesh(ref *surfRef, size func(vec3) float64, maxTris int, locked [][2]int, fixed []vec3, eps float64) ([]vec3, [][3]int) {
	m := newRmesh(ref, size, maxTris)
	m.fix(locked, fixed, eps)
	for it := 0; it < remeshIterations; it++ {
		m.splitLong()
		m.collapseShort()
		m.flipEdges(false)
		m.relax()
	}
	m.flipEdges(true)
	m.relax()
	m.flipEdges(true)
	m.clean()
	return m.result()
}
