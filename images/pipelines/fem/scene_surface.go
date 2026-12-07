package fem

import (
	"fmt"
	"math"
	"sort"
)

// Curved shells of a scene (fem/FORMAT.md §13): a thin solid that is not flat (a vault, a dome, the wall of a tank).
// Each face of its sides sees the opposite one at its thickness; its mid-surface, the outer side moved in by half of
// it, is meshed with flat SHELL3D triangles. It is joined to bars where their axis reaches it, and glued to plates,
// shells and blocks with rigid arms.

const (
	surfaceSideShare = 0.85 // of the area of the solid in its two sides; the rest is its rim
	surfaceMaxCells  = 4_000_000
)

// triGrid finds the triangles near a point (a hash of cells).
type triGrid struct {
	cell  float64
	cells map[[3]int64][]int
}

func (g *triGrid) key(p vec3) [3]int64 {
	return [3]int64{int64(math.Floor(p[0] / g.cell)), int64(math.Floor(p[1] / g.cell)), int64(math.Floor(p[2] / g.cell))}
}

func newTriGrid(pts []vec3, tris [][3]int, cell float64) *triGrid {
	g := &triGrid{cell: cell, cells: map[[3]int64][]int{}}
	total := 0
	for i, t := range tris {
		lo, hi := pts[t[0]], pts[t[0]]
		for _, v := range t[1:] {
			for k := 0; k < 3; k++ {
				lo[k], hi[k] = math.Min(lo[k], pts[v][k]), math.Max(hi[k], pts[v][k])
			}
		}
		a, c := g.key(lo), g.key(hi)
		total += int((c[0] - a[0] + 1) * (c[1] - a[1] + 1) * (c[2] - a[2] + 1))
		if total > surfaceMaxCells {
			return nil
		}
		for x := a[0]; x <= c[0]; x++ {
			for y := a[1]; y <= c[1]; y++ {
				for z := a[2]; z <= c[2]; z++ {
					k := [3]int64{x, y, z}
					g.cells[k] = append(g.cells[k], i)
				}
			}
		}
	}
	return g
}

// near lists the triangles in the cells around the segment from p to q (each once).
func (g *triGrid) near(p, q vec3, seen map[int]int, stamp int) []int {
	lo, hi := p, p
	for k := 0; k < 3; k++ {
		lo[k], hi[k] = math.Min(p[k], q[k]), math.Max(p[k], q[k])
	}
	a, c := g.key(lo), g.key(hi)
	var out []int
	for x := a[0]; x <= c[0]; x++ {
		for y := a[1]; y <= c[1]; y++ {
			for z := a[2]; z <= c[2]; z++ {
				for _, i := range g.cells[[3]int64{x, y, z}] {
					if seen[i] != stamp {
						seen[i] = stamp
						out = append(out, i)
					}
				}
			}
		}
	}
	return out
}

// rayTriangle is the distance along the ray o + d·s to the triangle (Möller–Trumbore); ok false: it misses it.
func rayTriangle(o, d, a, b, c vec3) (float64, bool) {
	e1, e2 := b.sub(a), c.sub(a)
	p := d.cross(e2)
	det := e1.dot(p)
	if math.Abs(det) < 1e-18 {
		return 0, false
	}
	inv := 1 / det
	t := o.sub(a)
	u := t.dot(p) * inv
	if u < -1e-9 || u > 1+1e-9 {
		return 0, false
	}
	q := t.cross(e1)
	v := d.dot(q) * inv
	if v < -1e-9 || u+v > 1+1e-9 {
		return 0, false
	}
	return e2.dot(q) * inv, true
}

// curvedShell tries a solid as a curved shell; true when it is one.
func (b *sceneBuilder) curvedShell(o *sobj) bool {
	if math.IsNaN(o.vol) || o.vol <= 0 {
		return false // its sides are found inside a closed solid
	}
	pts, tris := weldMesh(o.mesh, b.merge)
	if len(tris) < 8 || len(tris) > curveMaxTris {
		return false
	}
	n := make([]vec3, len(tris))
	area := make([]float64, len(tris))
	total, signed := 0.0, 0.0
	for i, t := range tris {
		c := pts[t[1]].sub(pts[t[0]]).cross(pts[t[2]].sub(pts[t[0]]))
		area[i] = c.norm() / 2
		if area[i] > 0 {
			n[i] = c.scale(1 / c.norm())
		}
		total += area[i]
		signed += pts[t[0]].dot(pts[t[1]].cross(pts[t[2]])) / 6
	}
	if signed < 0 { // faces turned in: out
		for i := range n {
			n[i] = n[i].scale(-1)
		}
	}
	tEst := 2 * o.vol / total
	if tEst <= 0 {
		return false
	}
	g := newTriGrid(pts, tris, math.Max(2*tEst, 1e-3*b.size))
	if g == nil {
		return false
	}
	// each face: the opposite one, inside, at about the thickness
	hit := make([]float64, len(tris))
	seen := make(map[int]int)
	side := 0.0
	for i, t := range tris {
		hit[i] = math.NaN()
		if area[i] == 0 {
			continue
		}
		c := pts[t[0]].add(pts[t[1]]).add(pts[t[2]]).scale(1.0 / 3)
		reach := 3 * tEst
		best := math.Inf(1)
		for _, j := range g.near(c, c.sub(n[i].scale(reach)), seen, i+1) {
			if j == i || n[j].dot(n[i]) > -0.5 {
				continue
			}
			u := tris[j]
			if s, ok := rayTriangle(c, n[i].scale(-1), pts[u[0]], pts[u[1]], pts[u[2]]); ok && s > 1e-9 && s < best && s <= reach {
				best = s
			}
		}
		if !math.IsInf(best, 1) {
			hit[i] = best
			side += area[i]
		}
	}
	if side < surfaceSideShare*total {
		return false
	}
	// the two sides: the faces with a hit, joined by their sides
	edgeFaces := map[[2]int][]int{}
	for i, t := range tris {
		if math.IsNaN(hit[i]) {
			continue
		}
		for k := 0; k < 3; k++ {
			u, v := t[k], t[(k+1)%3]
			key := [2]int{min(u, v), max(u, v)}
			edgeFaces[key] = append(edgeFaces[key], i)
		}
	}
	comp := make([]int, len(tris))
	for i := range comp {
		comp[i] = -1
	}
	var compArea []float64
	for i := range tris {
		if math.IsNaN(hit[i]) || comp[i] >= 0 {
			continue
		}
		c := len(compArea)
		compArea = append(compArea, 0)
		stack := []int{i}
		comp[i] = c
		for len(stack) > 0 {
			f := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			compArea[c] += area[f]
			t := tris[f]
			for k := 0; k < 3; k++ {
				u, v := t[k], t[(k+1)%3]
				for _, x := range edgeFaces[[2]int{min(u, v), max(u, v)}] {
					if comp[x] < 0 {
						comp[x] = c
						stack = append(stack, x)
					}
				}
			}
		}
	}
	// two sides of about the same area (small bits of side on the rim are left out)
	order := make([]int, len(compArea))
	for i := range order {
		order[i] = i
	}
	sort.Slice(order, func(i, j int) bool { return compArea[order[i]] > compArea[order[j]] })
	if len(order) < 2 || compArea[order[1]] < 0.6*compArea[order[0]] || compArea[order[0]]+compArea[order[1]] < surfaceSideShare*total {
		return false
	}
	outer := order[0]
	// its thickness: the hits of its faces, by their area
	type wd struct{ d, w float64 }
	var ds []wd
	sumW := 0.0
	for i := range tris {
		if comp[i] == outer {
			ds = append(ds, wd{hit[i], area[i]})
			sumW += area[i]
		}
	}
	sort.Slice(ds, func(i, j int) bool { return ds[i].d < ds[j].d })
	t, acc := ds[len(ds)-1].d, 0.0
	for _, x := range ds {
		if acc += x.w; acc >= sumW/2 {
			t = x.d
			break
		}
	}
	// thin: k times wider than thick (the largest size of its side over its area is its width)
	lo, hi := vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for i, tr := range tris {
		if comp[i] != outer {
			continue
		}
		for _, v := range tr {
			for k := 0; k < 3; k++ {
				lo[k], hi[k] = math.Min(lo[k], pts[v][k]), math.Max(hi[k], pts[v][k])
			}
		}
	}
	long := hi.sub(lo).norm()
	wide := compArea[outer] / long
	if wide < b.opts.Slenderness*t*(1-1e-4) {
		return false
	}
	// the mid-surface: each vertex of the outer side moved in by half the thickness there
	index := map[int]int{}
	var mid []vec3
	var midTris [][3]int
	normal := map[int]vec3{}
	depth := map[int][2]float64{}
	for i, tr := range tris {
		if comp[i] != outer {
			continue
		}
		var m [3]int
		for k, v := range tr {
			if _, ok := index[v]; !ok {
				index[v] = len(mid)
				mid = append(mid, pts[v])
			}
			m[k] = index[v]
			normal[v] = normal[v].add(n[i].scale(area[i]))
			d := depth[v]
			depth[v] = [2]float64{d[0] + hit[i]*area[i], d[1] + area[i]}
		}
		midTris = append(midTris, m)
	}
	if signed < 0 {
		for i := range midTris {
			midTris[i][1], midTris[i][2] = midTris[i][2], midTris[i][1]
		}
	}
	for v, k := range index {
		nv := normal[v]
		if l := nv.norm(); l > 0 {
			d := depth[v]
			mid[k] = mid[k].sub(nv.scale(d[0] / d[1] / 2 / l))
		}
	}
	o.t = round4(t)
	b.setSurface(o, mid, midTris, compArea[outer], long)
	o.notes = append(o.notes, "curved: meshed on its mid-surface")
	return true
}

// setSurface gives a curved shell its mesh: the triangles of its surface, split until their sides are under its size
// (a sixth of its width, at least a thirtieth of its size, at most a tenth).
func (b *sceneBuilder) setSurface(o *sobj, pts []vec3, tris [][3]int, area, long float64) {
	h := math.Min(math.Max(area/long/6, long/30), long/10)
	if b.opts.ShellSize > 0 {
		h = b.opts.ShellSize
	}
	// holes under half the size of its triangles (the gaps a bevel of Blender may leave): closed
	if n := 0; true {
		tris, n = closeSmallHoles(pts, tris, h/2)
		if n > 0 {
			o.notes = append(o.notes, fmt.Sprintf("%d holes smaller than its triangles closed", n))
		}
	}
	// (its triangles split to that size, to find the joints; it is meshed once they are known)
	o.mid, o.midTris = refineTriangles(pts, tris, h, sceneMaxNodes)
	o.ref, o.refTris = pts, tris
	o.surface = true
	o.h = h
	if t := b.opts.Thicknesses[o.name]; t > 0 {
		o.t = t
	}
}

// openSurface takes a mesh that does not close a volume (a surface of Blender without thickness: the wall of a tank,
// a roof) as a shell on that surface. Its thickness is not known: it is to be given.
func (b *sceneBuilder) openSurface(o *sobj) bool {
	if !math.IsNaN(o.vol) {
		return false
	}
	pts, tris := weldMesh(o.mesh, b.merge)
	var kept [][3]int
	area := 0.0
	for _, t := range tris {
		a := pts[t[1]].sub(pts[t[0]]).cross(pts[t[2]].sub(pts[t[0]])).norm() / 2
		if a > 0 {
			kept = append(kept, t)
			area += a
		}
	}
	if len(kept) == 0 || len(kept) > curveMaxTris {
		return false
	}
	lo, hi := pts[0], pts[0]
	for _, p := range pts {
		for k := 0; k < 3; k++ {
			lo[k], hi[k] = math.Min(lo[k], p[k]), math.Max(hi[k], p[k])
		}
	}
	o.t = 0
	b.setSurface(o, pts, kept, area, hi.sub(lo).norm())
	if o.t > 0 {
		o.notes = append(o.notes, "an open surface, of the thickness given")
	} else {
		o.notes = append(o.notes, "an open surface, without thickness: give its thickness")
	}
	return true
}

// refineTriangles splits the sides longer than h at their middle until none is (at most max points), keeping the
// mesh conforming: each triangle is divided by the sides of it that were split.
func refineTriangles(pts []vec3, tris [][3]int, h float64, max int) ([]vec3, [][3]int) {
	for round := 0; round < 12; round++ {
		midOf := map[[2]int]int{}
		for _, t := range tris {
			for k := 0; k < 3; k++ {
				u, v := t[k], t[(k+1)%3]
				key := [2]int{min(u, v), max2(u, v)}
				if _, ok := midOf[key]; !ok && pts[u].sub(pts[v]).norm() > h {
					midOf[key] = -1
				}
			}
		}
		if len(midOf) == 0 || len(pts)+len(midOf) > max {
			break
		}
		keys := make([][2]int, 0, len(midOf))
		for k := range midOf {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			return keys[i][0] < keys[j][0] || keys[i][0] == keys[j][0] && keys[i][1] < keys[j][1]
		})
		for _, k := range keys {
			midOf[k] = len(pts)
			pts = append(pts, pts[k[0]].add(pts[k[1]]).scale(0.5))
		}
		var next [][3]int
		for _, t := range tris {
			var m [3]int
			split := 0
			for k := 0; k < 3; k++ {
				u, v := t[k], t[(k+1)%3]
				m[k] = -1
				if x, ok := midOf[[2]int{min(u, v), max2(u, v)}]; ok {
					m[k] = x
					split++
				}
			}
			a, b, c := t[0], t[1], t[2]
			switch {
			case split == 0:
				next = append(next, t)
			case split == 3:
				next = append(next, [3]int{a, m[0], m[2]}, [3]int{m[0], b, m[1]}, [3]int{m[2], m[1], c}, [3]int{m[0], m[1], m[2]})
			default:
				// turn the triangle so that its first side (a b) is split
				for m[0] < 0 {
					a, b, c = b, c, a
					m = [3]int{m[1], m[2], m[0]}
				}
				if split == 1 {
					next = append(next, [3]int{a, m[0], c}, [3]int{m[0], b, c})
				} else if m[1] >= 0 { // a b and b c
					next = append(next, [3]int{a, m[0], c}, [3]int{m[0], b, m[1]}, [3]int{m[0], m[1], c})
				} else { // a b and c a
					next = append(next, [3]int{a, m[0], m[2]}, [3]int{m[0], b, c}, [3]int{m[0], c, m[2]})
				}
			}
		}
		tris = flipDelaunay(pts, next)
	}
	return pts, tris
}

// flipDelaunay turns the diagonal of two triangles in one plane when the opposite angles add up to more than π (the
// fans of Blender's n-gons, the long triangles that splitting them leaves): the same surface, better triangles.
func flipDelaunay(pts []vec3, tris [][3]int) [][3]int {
	normal := func(t [3]int) vec3 {
		return pts[t[1]].sub(pts[t[0]]).cross(pts[t[2]].sub(pts[t[0]]))
	}
	angle := func(a, b, c vec3) float64 { // at a
		u, v := b.sub(a), c.sub(a)
		return math.Atan2(u.cross(v).norm(), u.dot(v))
	}
	for round := 0; round < 20; round++ {
		of := map[[2]int][]int{}
		for i, t := range tris {
			for k := 0; k < 3; k++ {
				u, v := t[k], t[(k+1)%3]
				key := [2]int{min(u, v), max2(u, v)}
				of[key] = append(of[key], i)
			}
		}
		keys := make([][2]int, 0, len(of))
		for k := range of {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			return keys[i][0] < keys[j][0] || keys[i][0] == keys[j][0] && keys[i][1] < keys[j][1]
		})
		touched := map[int]bool{}
		flips := 0
		for _, key := range keys {
			fs := of[key]
			if len(fs) != 2 || touched[fs[0]] || touched[fs[1]] {
				continue
			}
			A, B := tris[fs[0]], tris[fs[1]]
			// A = (u, v, a) and B = (v, u, c), the shared side u v
			var u, v, a, c int
			ok := false
			for k := 0; k < 3; k++ {
				if x, y := A[k], A[(k+1)%3]; (x == key[0] || x == key[1]) && (y == key[0] || y == key[1]) {
					u, v, a = x, y, A[(k+2)%3]
					ok = true
				}
			}
			if !ok {
				continue
			}
			found := false
			for k := 0; k < 3; k++ {
				if B[k] == v && B[(k+1)%3] == u {
					c, found = B[(k+2)%3], true
				}
			}
			if !found {
				continue // opposite orientations
			}
			na, nb := normal(A), normal(B)
			if na.norm() == 0 || nb.norm() == 0 || na.dot(nb) < (1-1e-8)*na.norm()*nb.norm() {
				continue // not in one plane
			}
			if angle(pts[a], pts[u], pts[v])+angle(pts[c], pts[v], pts[u]) <= math.Pi+1e-9 {
				continue
			}
			A2, B2 := [3]int{a, u, c}, [3]int{c, v, a}
			n2a, n2b := normal(A2), normal(B2)
			if n2a.dot(na) <= 0 || n2b.dot(na) <= 0 {
				continue // the quadrilateral is not convex
			}
			tris[fs[0]], tris[fs[1]] = A2, B2
			touched[fs[0]], touched[fs[1]] = true, true
			flips++
		}
		if flips == 0 {
			break
		}
	}
	return tris
}

func max2(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// surfNearest is the point of the mid-surface of a curved shell nearest to p, and its distance.
func (o *sobj) surfNearest(p vec3) (vec3, float64) {
	best, bd := p, math.Inf(1)
	for _, t := range o.midTris {
		q := closestOnTriangle(p, o.mid[t[0]], o.mid[t[1]], o.mid[t[2]])
		if d := q.sub(p).norm(); d < bd {
			best, bd = q, d
		}
	}
	return best, bd
}

// meshDistance is how far p is from the faces of a mesh.
func meshDistance(m *sceneMesh, p vec3) float64 {
	best := math.Inf(1)
	for _, t := range m.triangles {
		if d := closestOnTriangle(p, m.points[t[0]], m.points[t[1]], m.points[t[2]]).sub(p).norm(); d < best {
			best = d
		}
	}
	return best
}

// closestOnTriangle (Ericson, Real-Time Collision Detection 5.1.5).
func closestOnTriangle(p, a, b, c vec3) vec3 {
	ab, ac, ap := b.sub(a), c.sub(a), p.sub(a)
	d1, d2 := ab.dot(ap), ac.dot(ap)
	if d1 <= 0 && d2 <= 0 {
		return a
	}
	bp := p.sub(b)
	d3, d4 := ab.dot(bp), ac.dot(bp)
	if d3 >= 0 && d4 <= d3 {
		return b
	}
	vc := d1*d4 - d3*d2
	if vc <= 0 && d1 >= 0 && d3 <= 0 {
		return a.add(ab.scale(d1 / (d1 - d3)))
	}
	cp := p.sub(c)
	d5, d6 := ab.dot(cp), ac.dot(cp)
	if d6 >= 0 && d5 <= d6 {
		return c
	}
	vb := d5*d2 - d1*d6
	if vb <= 0 && d2 >= 0 && d6 <= 0 {
		return a.add(ac.scale(d2 / (d2 - d6)))
	}
	va := d3*d6 - d5*d4
	if va <= 0 && d4-d3 >= 0 && d5-d6 >= 0 {
		return b.add(c.sub(b).scale((d4 - d3) / ((d4 - d3) + (d5 - d6))))
	}
	den := 1 / (va + vb + vc)
	v, w := vb*den, vc*den
	return a.add(ab.scale(v)).add(ac.scale(w))
}

// glue is a point of a shell within reach of another one: joined by a rigid arm to its nearest node there.
type glue struct {
	S    *sobj
	p    vec3 // the point of S (a vertex of a curved shell)
	X    *sobj
	q    vec3 // the point of X
	vert int  // the vertex of S (curved), else -1
}

type gluePair struct {
	S, X *sobj
	tol  float64
}

// reglue glues the shells again with the points of the meshes of the curved shells, made after the first glue (whose
// points were those of the scene): every node of their borders on a plate becomes a node of its mesh, and the plate's
// mesh grows from their size.
func (b *sceneBuilder) reglue() {
	b.glues = nil
	b.glueFinal = true
	for _, g := range b.gluePairs {
		b.glueShells(g.S, g.X, g.tol)
	}
}

// glueShells joins a curved shell to a plate or another curved shell where they are within reach of each other: first
// with the points of the scene (only where, for the size of the meshes), at last with those of the meshes.
func (b *sceneBuilder) glueShells(S, X *sobj, tol float64) {
	if !b.glueFinal {
		b.gluePairs = append(b.gluePairs, gluePair{S, X, tol})
	}
	reach := (S.t+X.t)/2 + tol
	count := 0
	add := func(from, to *sobj, p vec3, vert int) {
		if to.surface {
			q, d := to.surfNearest(p)
			if d <= reach {
				b.glues = append(b.glues, glue{S: from, p: p, X: to, q: q, vert: vert})
				count++
			}
			return
		}
		if d := math.Abs(p.sub(to.c).dot(to.ax[2])); d > reach {
			return
		}
		uv, in := to.inPlate(to.uv(p), tol)
		if !in {
			// beyond its outline at the mid-plane, but on the solid as drawn: the edge of a bevelled or rounded
			// plate, which reaches farther than its mid-plane (the wall of a tank that ends at the rim of its lid)
			if to.mesh == nil || meshDistance(to.mesh, p) > from.t/2+tol {
				return
			}
			uv, _ = to.inPlate(to.uv(p), math.Inf(1))
		}
		if !b.glueFinal {
			b.glues = append(b.glues, glue{S: from, p: p, X: to, q: to.point(uv[0], uv[1]), vert: vert})
			count++
			return
		}
		for len(to.pin3) < len(to.pins) {
			to.pin3 = append(to.pin3, nil) // (pin3 goes with pins, nil for the others)
		}
		for len(to.pinGlue) < len(to.pins) {
			to.pinGlue = append(to.pinGlue, false)
		}
		to.pins = append(to.pins, uv)
		to.pinGlue = append(to.pinGlue, true)
		// (practically on the plate, a hundredth of its cells or of its thickness: its node is that of the shell, not
		// one beside it with a tiny arm, whose stiffness would leave the equations without precision)
		var at *vec3
		if to.point(uv[0], uv[1]).sub(p).norm() <= 1e-2*math.Max(b.shellSize(to), math.Max(to.t, b.opts.Thicknesses[to.name])) {
			x := p
			at = &x
		}
		to.pin3 = append(to.pin3, at)
		b.glues = append(b.glues, glue{S: from, p: p, X: to, q: to.point(uv[0], uv[1]), vert: vert})
		count++
	}
	for _, i := range nearestRow(S, X, reach) {
		add(S, X, S.mid[i], i)
	}
	if X.surface {
		for _, i := range nearestRow(X, S, reach) {
			add(X, S, X.mid[i], i)
		}
	}
	if count > 0 && !b.glueFinal {
		at := b.glues[len(b.glues)-count/2-1].p
		b.joint(S, X, "shell-shell (curved)", at)
	}
}

// nearestRow are the points of the mesh of the curved shell from within reach of to, and nearer to it than the points
// next to them: its row along the joint, not the rows over it that a fine mesh has within the thickness (which would
// be held to it as if the joint were that thick).
func nearestRow(from, to *sobj, reach float64) []int {
	d := make([]float64, len(from.mid))
	for i, p := range from.mid {
		if to.surface {
			_, d[i] = to.surfNearest(p)
		} else {
			d[i] = math.Abs(p.sub(to.c).dot(to.ax[2]))
		}
	}
	nearer := make([]bool, len(from.mid)) // a point next to it is nearer
	for _, t := range from.midTris {
		for k := 0; k < 3; k++ {
			a, c := t[k], t[(k+1)%3]
			// (by more than a thousandth of their distance: those of a row along it are as near)
			eps := 1e-3 * from.mid[a].sub(from.mid[c]).norm()
			if d[c] < d[a]-eps {
				nearer[a] = true
			}
			if d[a] < d[c]-eps {
				nearer[c] = true
			}
		}
	}
	var out []int
	for i := range from.mid {
		if d[i] <= reach && !nearer[i] {
			out = append(out, i)
		}
	}
	return out
}

// meshSurfaces gives the curved shells their nodes and elements.
func (b *sceneBuilder) meshSurfaces() {
	for _, S := range b.objs {
		if !S.surface || S.role != "shell" {
			continue
		}
		S.midNodes = make([]int, len(S.mid))
		for i, p := range S.mid {
			// (another curved shell with a node practically there: the same one)
			S.midNodes[i] = b.nodeWithin(p, 1e-3*S.h)
		}
		for _, t := range S.midTris {
			b.element(S, "SHELL3D", S.midNodes[t[0]], S.midNodes[t[1]], S.midNodes[t[2]])
		}
	}
}

// nearestNode3 is the node of a curved shell nearest to a point.
func (S *sobj) nearestNode3(p vec3) int {
	best, bd := -1, math.Inf(1)
	for i, q := range S.mid {
		if d := q.sub(p).norm(); d < bd {
			best, bd = S.midNodes[i], d
		}
	}
	return best
}

// glueArms makes the rigid arms of the glued shells, once every plate has its nodes.
func (b *sceneBuilder) glueArms() {
	seen := map[[2]int]bool{}
	for _, g := range b.glues {
		// (the points of a curved shell are those of its mesh, made after the glue was found)
		from, to := g.S.nearestNode3(g.p), -1
		if g.X.surface {
			to = g.X.nearestNode3(g.q)
		} else {
			uv := g.X.uv(g.q)
			to = g.X.nearestNode(uv[0], uv[1])
		}
		if from >= 0 && to >= 0 && from != to && !seen[ekey(from, to)] {
			seen[ekey(from, to)] = true
			b.arms = append(b.arms, [2]int{from, to})
		}
	}
}

// nodeWithin is the node at p: an existing one within r (the nearest), or a new one.
func (b *sceneBuilder) nodeWithin(p vec3, r float64) int {
	q := b.merge * 4
	reach := int64(math.Ceil(r / q))
	if r <= b.merge || reach > 8 {
		return b.node(p)
	}
	key := [3]int64{int64(math.Floor(p[0] / q)), int64(math.Floor(p[1] / q)), int64(math.Floor(p[2] / q))}
	best, bd := -1, r
	for dx := -reach; dx <= reach; dx++ {
		for dy := -reach; dy <= reach; dy++ {
			for dz := -reach; dz <= reach; dz++ {
				for _, n := range b.reg[[3]int64{key[0] + dx, key[1] + dy, key[2] + dz}] {
					if d := b.nodes[n].sub(p).norm(); d <= bd {
						best, bd = n, d
					}
				}
			}
		}
	}
	if best >= 0 {
		return best
	}
	return b.node(p)
}

// closeSmallHoles closes with triangles the holes of a surface (the loops of sides of one triangle) whose points are
// all within size of each other; the number closed.
func closeSmallHoles(pts []vec3, tris [][3]int, size float64) ([][3]int, int) {
	count := map[[2]int]int{}
	for _, t := range tris {
		for k := 0; k < 3; k++ {
			count[ekey(t[k], t[(k+1)%3])]++
		}
	}
	// a side u→v of a triangle on the border: the hole goes v→u
	succ := map[int]int{}
	bad := map[int]bool{}
	for _, t := range tris {
		for k := 0; k < 3; k++ {
			u, v := t[k], t[(k+1)%3]
			if count[ekey(u, v)] != 1 {
				continue
			}
			if _, ok := succ[v]; ok {
				bad[v] = true // two holes meet there
			}
			succ[v] = u
		}
	}
	starts := make([]int, 0, len(succ))
	for v := range succ {
		starts = append(starts, v)
	}
	sort.Ints(starts)
	done := map[int]bool{}
	closed := 0
	out := append([][3]int(nil), tris...)
	for _, s := range starts {
		if done[s] {
			continue
		}
		var loop []int
		ok := true
		for v := s; ; {
			if done[v] || bad[v] {
				ok = ok && v == s && len(loop) > 0
				break
			}
			done[v] = true
			loop = append(loop, v)
			next, has := succ[v]
			if !has {
				ok = false
				break
			}
			v = next
		}
		if !ok || len(loop) < 3 {
			continue
		}
		small := true
		for _, a := range loop {
			for _, b := range loop {
				small = small && pts[a].sub(pts[b]).norm() <= size
			}
		}
		if !small {
			continue
		}
		// the ear of the best shape each time (not three points in a line)
		for len(loop) > 3 {
			best, br := 0, -1.0
			for k := range loop {
				a, b, c := loop[(k+len(loop)-1)%len(loop)], loop[k], loop[(k+1)%len(loop)]
				if r := ratio(pts[a], pts[b], pts[c]); r > br {
					best, br = k, r
				}
			}
			n := len(loop)
			out = append(out, [3]int{loop[(best+n-1)%n], loop[best], loop[(best+1)%n]})
			loop = append(loop[:best:best], loop[best+1:]...)
		}
		out = append(out, [3]int{loop[0], loop[1], loop[2]})
		closed++
	}
	return out, closed
}
