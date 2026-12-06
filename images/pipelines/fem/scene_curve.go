package fem

import (
	"container/heap"
	"fmt"
	"math"
	"sort"
)

// Curved bars of a scene (fem/FORMAT.md §13): a solid swept along a curve (a bent tube, a curved leg) whose box is
// not slender. Its axis is found by cutting the mesh with planes across it; the bar follows it with straight
// elements, and is joined where its axis touches the other objects.

const (
	curveBins        = 40
	curveMaxTris     = 200_000
	curveTurnPerElem = 7.5 * math.Pi / 180
	curveMaxElems    = 48
)

// weldMesh makes one the vertices of a mesh at the same point (glTF splits them at seams).
func weldMesh(m *sceneMesh, eps float64) ([]vec3, [][3]int) {
	id := map[[3]int64]int{}
	var pts []vec3
	weld := make([]int, len(m.points))
	for i, p := range m.points {
		k := [3]int64{int64(math.Round(p[0] / eps)), int64(math.Round(p[1] / eps)), int64(math.Round(p[2] / eps))}
		n, ok := id[k]
		if !ok {
			n = len(pts)
			id[k] = n
			pts = append(pts, p)
		}
		weld[i] = n
	}
	var tris [][3]int
	for _, t := range m.triangles {
		a, b, c := weld[t[0]], weld[t[1]], weld[t[2]]
		if a != b && b != c && a != c {
			tris = append(tris, [3]int{a, b, c})
		}
	}
	return pts, tris
}

type distItem struct {
	v int
	d float64
}
type distHeap []distItem

func (h distHeap) Len() int           { return len(h) }
func (h distHeap) Less(i, j int) bool { return h[i].d < h[j].d }
func (h distHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *distHeap) Push(x any)        { *h = append(*h, x.(distItem)) }
func (h *distHeap) Pop() any {
	old := *h
	x := old[len(old)-1]
	*h = old[:len(old)-1]
	return x
}

// geodesic is the distance along the edges of the mesh from a vertex to every other one (+Inf: not reached).
func geodesic(pts []vec3, adj [][]int, from int) []float64 {
	d := make([]float64, len(pts))
	for i := range d {
		d[i] = math.Inf(1)
	}
	d[from] = 0
	h := &distHeap{{from, 0}}
	for h.Len() > 0 {
		x := heap.Pop(h).(distItem)
		if x.d > d[x.v] {
			continue
		}
		for _, w := range adj[x.v] {
			if nd := x.d + pts[w].sub(pts[x.v]).norm(); nd < d[w] {
				d[w] = nd
				heap.Push(h, distItem{w, nd})
			}
		}
	}
	return d
}

func farthest(d []float64) int {
	best := -1
	for i, x := range d {
		if !math.IsInf(x, 1) && (best < 0 || x > d[best]) {
			best = i
		}
	}
	return best
}

// basis gives two unit vectors normal to n and to each other.
func basis(n vec3) (vec3, vec3) {
	a := vec3{1, 0, 0}
	if math.Abs(n[0]) > 0.8 {
		a = vec3{0, 1, 0}
	}
	e1 := a.sub(n.scale(a.dot(n)))
	e1 = e1.scale(1 / e1.norm())
	return e1, n.cross(e1)
}

// cut is the section of a mesh by a plane: its outline (and that of its hole) about the point o, in the axes e1, e2.
type cut struct {
	centre vec3
	area   float64
	outer  []pvec
	inner  []pvec
}

func polyArea(p []pvec) (float64, pvec) {
	a, cx, cy := 0.0, 0.0, 0.0
	for i := range p {
		q, r := p[i], p[(i+1)%len(p)]
		w := q[0]*r[1] - r[0]*q[1]
		a += w
		cx += (q[0] + r[0]) * w
		cy += (q[1] + r[1]) * w
	}
	if a == 0 {
		return 0, pvec{}
	}
	return a / 2, pvec{cx / (3 * a), cy / (3 * a)}
}

// sectionAt cuts the mesh with the plane through o normal to n, and takes the piece of the section around o (or the
// nearest one, within reach).
func sectionAt(pts []vec3, tris [][3]int, o, n, e1, e2 vec3, reach float64) (cut, bool) {
	// a hair off: a plane through a ring of vertices would cut its sides, which lie in it, anywhere
	o = o.add(n.scale(1e-4 * reach))
	side := make(map[int]float64)
	dist := func(v int) float64 {
		if d, ok := side[v]; ok {
			return d
		}
		d := pts[v].sub(o).dot(n)
		side[v] = d
		return d
	}
	type ekey [2]int
	at := map[ekey]pvec{}
	point := func(u, v int) ekey {
		k := ekey{min(u, v), max(u, v)}
		if _, ok := at[k]; !ok {
			du, dv := dist(k[0]), dist(k[1])
			p := pts[k[0]].add(pts[k[1]].sub(pts[k[0]]).scale(du / (du - dv)))
			q := p.sub(o)
			at[k] = pvec{q.dot(e1), q.dot(e2)}
		}
		return k
	}
	links := map[ekey][]ekey{}
	for _, t := range tris {
		var pos [3]bool
		for k := 0; k < 3; k++ {
			pos[k] = dist(t[k]) >= 0
		}
		if pos[0] == pos[1] && pos[1] == pos[2] {
			continue
		}
		var ends []ekey
		for k := 0; k < 3; k++ {
			if pos[k] != pos[(k+1)%3] {
				ends = append(ends, point(t[k], t[(k+1)%3]))
			}
		}
		if len(ends) == 2 {
			links[ends[0]] = append(links[ends[0]], ends[1])
			links[ends[1]] = append(links[ends[1]], ends[0])
		}
	}
	// the closed loops
	seen := map[ekey]bool{}
	var loops [][]pvec
	keys := make([]ekey, 0, len(links))
	for k := range links {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		return keys[i][0] < keys[j][0] || keys[i][0] == keys[j][0] && keys[i][1] < keys[j][1]
	})
	for _, start := range keys {
		if seen[start] {
			continue
		}
		var loop []pvec
		prev, cur := ekey{-1, -1}, start
		closed := false
		for steps := 0; steps <= len(links); steps++ {
			seen[cur] = true
			loop = append(loop, at[cur])
			next := ekey{-1, -1}
			for _, x := range links[cur] {
				if x != prev && !seen[x] {
					next = x
					break
				}
			}
			if next[0] < 0 {
				for _, x := range links[cur] {
					if x == start && x != prev {
						closed = true
					}
				}
				break
			}
			prev, cur = cur, next
		}
		if closed && len(loop) >= 3 {
			loops = append(loops, loop)
		}
	}
	// the outer loop: the largest one around o, else the nearest one
	outer := -1
	for i, l := range loops {
		if insideLoops([][]pvec{l}, pvec{}) {
			if a, _ := polyArea(l); outer < 0 || math.Abs(a) > math.Abs(mustArea(loops[outer])) {
				outer = i
			}
		}
	}
	if outer < 0 {
		bd := reach
		for i, l := range loops {
			_, c := polyArea(l)
			if d := len2(c); d <= bd {
				outer, bd = i, d
			}
		}
	}
	if outer < 0 {
		return cut{}, false
	}
	a, c := polyArea(loops[outer])
	r := cut{outer: loops[outer], area: math.Abs(a)}
	for i, l := range loops {
		if i == outer {
			continue
		}
		ai, ci := polyArea(l)
		if math.Abs(ai) < math.Abs(a) && insideLoops([][]pvec{loops[outer]}, ci) {
			r.inner = l
			r.area -= math.Abs(ai)
			break
		}
	}
	r.centre = o.add(e1.scale(c[0])).add(e2.scale(c[1]))
	return r, true
}

func mustArea(l []pvec) float64 {
	a, _ := polyArea(l)
	return a
}

// curvedBar tries a solid as a bar along a curve; true when it is one.
func (b *sceneBuilder) curvedBar(o *sobj) bool {
	pts, tris := weldMesh(o.mesh, b.merge)
	if len(tris) < 8 || len(tris) > curveMaxTris {
		return false
	}
	adj := make([][]int, len(pts))
	for _, t := range tris {
		for k := 0; k < 3; k++ {
			u, v := t[k], t[(k+1)%3]
			adj[u] = append(adj[u], v)
		}
	}
	// its ends: the two vertices farthest apart along the surface
	A := farthest(geodesic(pts, adj, 0))
	g := geodesic(pts, adj, A)
	B := farthest(g)
	L := g[B]
	if L == 0 {
		return false
	}
	// a bar k times longer than its section holds at most L³/k² (its length is less than L, along the surface)
	if k := b.opts.Slenderness; !math.IsNaN(o.vol) && o.vol > 1.35*L*L*L/(k*k) {
		return false
	}
	// a first axis: the centres of the vertices at about the same distance from A
	var sum [curveBins]vec3
	var cnt [curveBins]int
	for v, x := range g {
		if math.IsInf(x, 1) {
			continue
		}
		k := min(curveBins-1, int(x/L*curveBins))
		sum[k] = sum[k].add(pts[v])
		cnt[k]++
	}
	var axis []vec3
	var spread []float64
	for k := range sum {
		if cnt[k] == 0 {
			continue
		}
		c := sum[k].scale(1 / float64(cnt[k]))
		axis = append(axis, c)
		r := 0.0
		for v, x := range g {
			if !math.IsInf(x, 1) && min(curveBins-1, int(x/L*curveBins)) == k {
				r = math.Max(r, pts[v].sub(c).norm())
			}
		}
		spread = append(spread, r)
	}
	if len(axis) < 5 {
		return false
	}
	sort.Float64s(spread)
	reach := 2 * spread[len(spread)/2]
	// cut across it, and centre each point in its section; twice, the second time across the axis found
	tangent := func(p []vec3, i int) vec3 {
		a, c := p[max(0, i-1)], p[min(len(p)-1, i+1)]
		d := c.sub(a)
		return d.scale(1 / d.norm())
	}
	var cuts []cut
	points := axis
	for pass := 0; pass < 2; pass++ {
		from, to := 0, len(points)
		if pass == 0 {
			from, to = 1, len(points)-1 // the first and the last are at the ends, across no section
		}
		var next []vec3
		cuts = cuts[:0]
		for i := from; i < to; i++ {
			t := tangent(points, i)
			e1, e2 := basis(t)
			c, ok := sectionAt(pts, tris, points[i], t, e1, e2, reach)
			if ok {
				next = append(next, c.centre)
				cuts = append(cuts, c)
			}
		}
		if len(next) < 3 || float64(len(next)) < 0.7*float64(to-from) {
			return false
		}
		points = next
	}
	// the sections: about the same along the bar
	var areas, widths []float64
	for _, c := range cuts {
		areas = append(areas, c.area)
		w := 0.0
		_, cc := polyArea(c.outer)
		for _, p := range c.outer {
			w = math.Max(w, 2*len2(sub2(p, cc)))
		}
		widths = append(widths, w)
	}
	sorted := append([]float64{}, areas...)
	sort.Float64s(sorted)
	mid := sorted[len(sorted)/2]
	for _, a := range areas[len(areas)/5 : len(areas)-len(areas)/5] {
		if a > 3*mid || a < mid/3 {
			return false
		}
	}
	ws := append([]float64{}, widths...)
	sort.Float64s(ws)
	width := ws[len(ws)/2]
	// the ends: the centre of the end of the solid beyond the first and the last centres (the vertices as far as it
	// goes)
	end := func(c, t vec3) vec3 {
		far := 0.0
		for _, p := range pts {
			q := p.sub(c)
			s := q.dot(t)
			if s > far && q.sub(t.scale(s)).norm() <= width {
				far = s
			}
		}
		var sum vec3
		n := 0
		for _, p := range pts {
			q := p.sub(c)
			s := q.dot(t)
			if s >= far-0.15*width && q.sub(t.scale(s)).norm() <= width {
				sum, n = sum.add(p), n+1
			}
		}
		if n == 0 || far == 0 {
			return c.add(t.scale(far))
		}
		return sum.scale(1 / float64(n))
	}
	n := len(points)
	path := []vec3{end(points[0], points[0].sub(points[1]).scale(1/points[0].sub(points[1]).norm()))}
	for i := range points {
		p := points[i]
		if i > 0 && i < n-1 {
			p = points[i-1].add(p.scale(2)).add(points[i+1]).scale(0.25)
		}
		path = append(path, p)
	}
	last := points[n-1].sub(points[n-2])
	path = append(path, end(points[n-1], last.scale(1/last.norm())))
	length := 0.0
	for i := 1; i < len(path); i++ {
		length += path[i].sub(path[i-1]).norm()
	}
	k := b.opts.Slenderness
	if length < k*width*(1-1e-4) {
		return false
	}
	// curved: a straight one is taken by its box
	chord := path[len(path)-1].sub(path[0])
	bend := 0.0
	for _, p := range path {
		q := p.sub(path[0])
		if cl := chord.norm(); cl > 0 {
			bend = math.Max(bend, q.sub(chord.scale(q.dot(chord)/(cl*cl))).norm())
		}
	}
	if bend < 0.25*width {
		return false
	}
	// swept: its volume is that of its sections along it
	if !math.IsNaN(o.vol) {
		if v := mid * length; v > 1.35*o.vol || v < o.vol/1.35 {
			return false
		}
	}
	o.curved = true
	o.setPath(resampleCurve(path))
	b.curveSection(o, pts, tris, reach)
	o.notes = append(o.notes, fmt.Sprintf("curved: %d straight elements along its axis (%.3g m)", len(o.path)-1, round4(o.length())))
	return true
}

// resampleCurve divides the axis in equal pieces, each one turning at most curveTurnPerElem (at least 4).
func resampleCurve(path []vec3) []vec3 {
	turn := 0.0
	for i := 1; i+1 < len(path); i++ {
		a, c := path[i].sub(path[i-1]), path[i+1].sub(path[i])
		if a.norm() > 0 && c.norm() > 0 {
			turn += math.Acos(math.Max(-1, math.Min(1, a.dot(c)/(a.norm()*c.norm()))))
		}
	}
	m := min(curveMaxElems, max(4, int(math.Ceil(turn/curveTurnPerElem))))
	cum := []float64{0}
	for i := 1; i < len(path); i++ {
		cum = append(cum, cum[i-1]+path[i].sub(path[i-1]).norm())
	}
	L := cum[len(cum)-1]
	out := []vec3{path[0]}
	j := 0
	for i := 1; i < m; i++ {
		s := L * float64(i) / float64(m)
		for j+1 < len(cum)-1 && cum[j+1] < s {
			j++
		}
		t := (s - cum[j]) / (cum[j+1] - cum[j])
		out = append(out, path[j].add(path[j+1].sub(path[j]).scale(t)))
	}
	return append(out, path[len(path)-1])
}

func (o *sobj) setPath(path []vec3) {
	o.path = path
	o.cum = []float64{0}
	for i := 1; i < len(path); i++ {
		o.cum = append(o.cum, o.cum[i-1]+path[i].sub(path[i-1]).norm())
	}
	o.a, o.b = path[0], path[len(path)-1]
}

// segmentAt is the piece of the axis of a curved bar at s.
func (o *sobj) segmentAt(s float64) int {
	k := sort.SearchFloat64s(o.cum, s) - 1
	return max(0, min(len(o.path)-2, k))
}

func (o *sobj) tangentAt(s float64) vec3 {
	if !o.curved {
		return o.dir()
	}
	k := o.segmentAt(s)
	d := o.path[k+1].sub(o.path[k])
	return d.scale(1 / d.norm())
}

// curveSection finds the section of a curved bar at its middle, and its orientation: the normal of the plane of the
// axis when it is in a plane, else carried along the axis turning as little as it can.
func (b *sceneBuilder) curveSection(o *sobj, pts []vec3, tris [][3]int, reach float64) {
	var mean vec3
	for _, p := range o.path {
		mean = mean.add(p)
	}
	mean = mean.scale(1 / float64(len(o.path)))
	var cov [3][3]float64
	for _, p := range o.path {
		q := p.sub(mean)
		for i := 0; i < 3; i++ {
			for j := 0; j < 3; j++ {
				cov[i][j] += q[i] * q[j]
			}
		}
	}
	vs := eigenvectors3(cov)
	normal, least := vs[0], math.Inf(1)
	for _, v := range vs {
		var cv vec3
		for i := 0; i < 3; i++ {
			cv[i] = cov[i][0]*v[0] + cov[i][1]*v[1] + cov[i][2]*v[2]
		}
		if l := v.dot(cv); l < least {
			normal, least = v, l
		}
	}
	// the orientation of each piece of the axis
	ys := make([]vec3, len(o.path)-1)
	for k := range ys {
		t := o.path[k+1].sub(o.path[k])
		t = t.scale(1 / t.norm())
		y := normal
		if k > 0 {
			y = ys[k-1]
		}
		y = y.sub(t.scale(y.dot(t)))
		if y.norm() < 1e-9 {
			y, _ = basis(t)
		}
		ys[k] = y.scale(1 / y.norm())
	}
	// the middle section, in those axes: at the middle of the middle piece, where it goes along the curve
	k := o.segmentAt(o.length() / 2)
	s := (o.cum[k] + o.cum[k+1]) / 2
	t := o.tangentAt(s)
	y := ys[k]
	z := t.cross(y)
	c, ok := sectionAt(pts, tris, o.at(s), t, y, z, reach)
	o.secHalf = reach / 4
	o.sec = map[string]any{"shape": map[string]any{"rect": []float64{round4(reach / 2), round4(reach / 2)}}}
	if ok {
		_, cc := polyArea(c.outer)
		rmin, rmax, rmean := math.Inf(1), 0.0, 0.0
		for _, p := range c.outer {
			r := len2(sub2(p, cc))
			rmin, rmax, rmean = math.Min(rmin, r), math.Max(rmax, r), rmean+r/float64(len(c.outer))
		}
		if len(c.outer) >= 12 && rmax-rmin < 0.12*rmax {
			D := 2 * rmean
			o.secHalf = D / 2
			o.sec = map[string]any{"shape": map[string]any{"circle": round4(D)}}
			if c.inner != nil {
				_, ci := polyArea(c.inner)
				rin := 0.0
				for _, p := range c.inner {
					rin += len2(sub2(p, ci)) / float64(len(c.inner))
				}
				if th := D/2 - rin; th > 0 && th < D/2 {
					o.sec = map[string]any{"shape": map[string]any{"tube": []float64{round4(D), round4(th)}}}
				}
			}
		} else {
			// along the principal axes of the section: the one nearer to y gives its height
			phi := principalAngle(c.outer, cc)
			if math.Abs(math.Cos(phi)) < math.Abs(math.Sin(phi)) {
				phi += math.Pi / 2
			}
			ay, az := pvec{math.Cos(phi), math.Sin(phi)}, pvec{-math.Sin(phi), math.Cos(phi)}
			ext := func(a pvec) float64 {
				lo, hi := math.Inf(1), math.Inf(-1)
				for _, p := range c.outer {
					x := dot2(sub2(p, cc), a)
					lo, hi = math.Min(lo, x), math.Max(hi, x)
				}
				return hi - lo
			}
			h, w := ext(ay), ext(az)
			o.secHalf = math.Max(h, w) / 2
			o.sec = map[string]any{"shape": map[string]any{"rect": []float64{round4(w), round4(h)}}}
			if c.inner != nil {
				o.notes = append(o.notes, "a hollow section, taken as a solid rectangle")
			}
			// the section turned in its plane: so are the orientations
			if math.Abs(phi) > 1e-9 {
				for i, yk := range ys {
					tk := o.path[i+1].sub(o.path[i])
					tk = tk.scale(1 / tk.norm())
					ys[i] = yk.scale(math.Cos(phi)).add(tk.cross(yk).scale(math.Sin(phi)))
				}
				normal = ys[k]
			}
		}
	}
	planar := true
	for _, p := range o.path {
		if math.Abs(p.sub(mean).dot(normal)) > 0.1*math.Max(o.secHalf, b.merge) {
			planar = false
		}
	}
	if planar {
		o.orient = normal
	} else {
		o.orients = ys
	}
}

// nearest is the point of the axis of a bar nearest to p: its s, and the distance.
func (o *sobj) nearest(p vec3) (float64, float64) {
	if !o.curved {
		s := math.Max(0, math.Min(o.length(), o.dir().dot(p.sub(o.a))))
		return s, o.at(s).sub(p).norm()
	}
	best, bd := 0.0, math.Inf(1)
	for k := 0; k+1 < len(o.path); k++ {
		a, c := o.path[k], o.path[k+1]
		d := c.sub(a)
		t := math.Max(0, math.Min(1, p.sub(a).dot(d)/d.dot(d)))
		if x := a.add(d.scale(t)).sub(p).norm(); x < bd {
			best, bd = o.cum[k]+t*(o.cum[k+1]-o.cum[k]), x
		}
	}
	return best, bd
}

// curvedJoints joins a curved bar C to an object where its axis touches it: once for each stretch of the axis that
// does, at its nearest point (at the end of the bar, when the stretch reaches it).
func (b *sceneBuilder) curvedJoints(C, X *sobj, tol float64) {
	var near func(p vec3) (float64, bool)
	switch X.role {
	case "frame":
		reach := C.secHalf + X.secHalf + tol
		near = func(p vec3) (float64, bool) {
			_, d := X.nearest(p)
			return d, d <= reach
		}
	case "shell":
		near = func(p vec3) (float64, bool) {
			if X.surface {
				_, d := X.surfNearest(p)
				return d, d <= X.t/2+C.secHalf+tol
			}
			d := math.Abs(p.sub(X.c).dot(X.ax[2]))
			_, in := X.inPlate(X.uv(p), C.secHalf+tol)
			return d, in && d <= X.t/2+C.secHalf+tol
		}
	case "rigid":
		near = func(p vec3) (float64, bool) {
			q := p.sub(X.c)
			d := math.Inf(-1)
			for k := 0; k < 3; k++ {
				d = math.Max(d, math.Abs(q.dot(X.ax[k]))-X.half[k])
			}
			return d, d <= C.secHalf+tol
		}
	default:
		return
	}
	L := C.length()
	n := int(math.Ceil(L / math.Max(C.secHalf/2, L/2000)))
	// the stretches of the axis that touch it, with their nearest point
	type stretch struct{ from, to, best float64 }
	var touching []stretch
	start, best, bestD := -1, 0.0, math.Inf(1)
	for i := 0; i <= n+1; i++ {
		in := false
		var d float64
		s := L * float64(i) / float64(n)
		if i <= n {
			d, in = near(C.at(s))
		}
		if in {
			if start < 0 {
				start, bestD = i, math.Inf(1)
			}
			if d < bestD {
				best, bestD = s, d
			}
			continue
		}
		if start >= 0 {
			touching = append(touching, stretch{L * float64(start) / float64(n), L * float64(i-1) / float64(n), best})
			start = -1
		}
	}
	var contacts [][]float64 // of each stretch
	for _, st := range touching {
		var at []float64
		long := st.to-st.from > 4*C.secHalf
		switch {
		case long && X.role == "shell":
			// along a plate: joined all along, about every side of its triangles
			h := b.shellSize(X)
			if X.surface {
				b.surfaceSizing(X)
				h = X.h0
			}
			m := max(1, int(math.Ceil((st.to-st.from)/h)))
			for i := 0; i <= m; i++ {
				at = append(at, st.from+(st.to-st.from)*float64(i)/float64(m))
			}
		case long && X.role == "frame":
			// side by side with a bar: at both ends of the stretch
			at = append(at, st.from, st.to)
		case st.from == 0 && st.to < L:
			at = append(at, 0) // the end of the bar is in it
		case st.to == L && st.from > 0:
			at = append(at, L)
		default:
			at = append(at, st.best)
		}
		contacts = append(contacts, at)
	}
	for _, at := range contacts {
		kind := "frame-" + X.role + " (curved)"
		for _, s := range at {
			p := C.at(s)
			j := b.newJoint()
			b.jps[j].frames = []frameAt{{C, s}}
			switch X.role {
			case "frame":
				t, _ := X.nearest(p)
				if !X.curved {
					t = snap(X, X.dir().dot(p.sub(X.a)), C.secHalf+tol)
				}
				b.jps[j].frames = append(b.jps[j].frames, frameAt{X, t})
			case "shell":
				if X.surface {
					q, _ := X.surfNearest(p)
					b.jps[j].surfs = []surfAt{{X, q}}
					break
				}
				uv, _ := X.inPlate(X.uv(p), math.Inf(1))
				b.jps[j].shells = []shellAt{{X, uv[0], uv[1]}}
				X.pins = append(X.pins, uv)
			case "rigid":
				b.jps[j].block = X
			}
		}
		if len(at) > 1 {
			kind += " along it"
		}
		b.joint(C, X, kind, C.at(at[len(at)/2]))
	}
}

// principalAngle is the angle of a principal axis of the area of a polygon (about its centroid c).
func principalAngle(p []pvec, c pvec) float64 {
	var ixx, iyy, ixy float64
	for i := range p {
		a, b := sub2(p[i], c), sub2(p[(i+1)%len(p)], c)
		w := a[0]*b[1] - b[0]*a[1]
		ixx += (a[1]*a[1] + a[1]*b[1] + b[1]*b[1]) * w
		iyy += (a[0]*a[0] + a[0]*b[0] + b[0]*b[0]) * w
		ixy += (a[0]*b[1] + 2*a[0]*a[1] + 2*b[0]*b[1] + b[0]*a[1]) * w
	}
	return 0.5 * math.Atan2(2*ixy/24, (iyy-ixx)/12)
}

// ringBar tries a closed solid as a ring (a hoop, the stiffening ring of a tank, a torus): a curved bar whose axis
// closes on itself, about a centre outside it. Its axis: the centres of its sections by half-planes through the axis
// of the ring, turning about it.
func (b *sceneBuilder) ringBar(o *sobj) bool {
	if math.IsNaN(o.vol) || o.vol <= 0 {
		return false
	}
	pts, tris := weldMesh(o.mesh, b.merge)
	if len(tris) < 16 || len(tris) > curveMaxTris {
		return false
	}
	var c vec3
	for _, p := range pts {
		c = c.add(p)
	}
	c = c.scale(1 / float64(len(pts)))
	var cov [3][3]float64
	for _, p := range pts {
		q := p.sub(c)
		for i := 0; i < 3; i++ {
			for j := 0; j < 3; j++ {
				cov[i][j] += q[i] * q[j]
			}
		}
	}
	vs := eigenvectors3(cov)
	normal, least := vs[0], math.Inf(1)
	for _, v := range vs {
		var cv vec3
		for i := 0; i < 3; i++ {
			cv[i] = cov[i][0]*v[0] + cov[i][1]*v[1] + cov[i][2]*v[2]
		}
		if l := v.dot(cv); l < least {
			normal, least = v, l
		}
	}
	e1, e2 := basis(normal)
	// its radius and the size of its section: of the points in the plane, about the centre
	var rs []float64
	hmax := 0.0
	for _, p := range pts {
		q := p.sub(c)
		hmax = math.Max(hmax, math.Abs(q.dot(normal)))
		rs = append(rs, math.Hypot(q.dot(e1), q.dot(e2)))
	}
	sort.Float64s(rs)
	rin, rout := rs[0], rs[len(rs)-1]
	R := (rin + rout) / 2
	if rin <= 0.2*R { // no hole: not a ring
		return false
	}
	reach := 2 * math.Max(rout-rin, 2*hmax)
	const n = 48
	// the half-plane at angle θ: through the axis of the ring, towards u(θ); its section is centred twice
	at := func(th float64) vec3 { return e1.scale(math.Cos(th)).add(e2.scale(math.Sin(th))) }
	points := make([]vec3, n)
	for i := range points {
		points[i] = c.add(at(2 * math.Pi * float64(i) / n).scale(R))
	}
	var cuts []cut
	for pass := 0; pass < 2; pass++ {
		cuts = cuts[:0]
		next := make([]vec3, n)
		for i := range points {
			t := points[(i+1)%n].sub(points[(i+n-1)%n])
			t = t.scale(1 / t.norm())
			u, v := basis(t)
			cu, ok := sectionAt(pts, tris, points[i], t, u, v, reach)
			if !ok {
				return false
			}
			next[i] = cu.centre
			cuts = append(cuts, cu)
		}
		points = next
	}
	var areas, widths []float64
	for _, cu := range cuts {
		areas = append(areas, cu.area)
		w := 0.0
		_, cc := polyArea(cu.outer)
		for _, p := range cu.outer {
			w = math.Max(w, 2*len2(sub2(p, cc)))
		}
		widths = append(widths, w)
	}
	sort.Float64s(areas)
	sort.Float64s(widths)
	mid, width := areas[n/2], widths[n/2]
	if areas[0] < mid/3 || areas[n-1] > 3*mid {
		return false
	}
	path := append(append([]vec3{}, points...), points[0])
	length := 0.0
	for i := 1; i < len(path); i++ {
		length += path[i].sub(path[i-1]).norm()
	}
	if length < b.opts.Slenderness*width*(1-1e-4) {
		return false
	}
	if v := mid * length; v > 1.35*o.vol || v < o.vol/1.35 {
		return false
	}
	o.curved, o.ring = true, true
	o.setPath(resampleCurve(path))
	b.curveSection(o, pts, tris, reach)
	o.notes = append(o.notes, fmt.Sprintf("a ring: %d straight elements along its axis (%.3g m), closed", len(o.path)-1, round4(o.length())))
	return true
}
