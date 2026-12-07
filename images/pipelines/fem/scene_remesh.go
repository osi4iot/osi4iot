package fem

import (
	"fmt"
	"math"
	"sort"
)

// The mesh of the curved shells and open surfaces of a scene (fem/FORMAT.md §13): structured (rows of nearly
// equilateral triangles) where the surface is a grid of quadrilaterals, isotropic elsewhere; smaller near its borders,
// its sharp edges, where it turns fast and where other objects join it, growing away from them.

const (
	surfaceGrowth   = 0.2 // of the size, by each metre away from where it is smallest (a fifth from a triangle to the next)
	surfaceEdgeSize = 0.4 // of √(R·t): the size at borders, edges and joints
	surfaceTurn     = 1.5 // the curvature by the largest size over which the surface turns too fast for it
	surfaceMaxTris  = 8000
	surfaceMaxAsked = 30000 // with sizes asked for (meshSizes, refine)
	surfaceSagSize  = 1.5   // of √(R·t): the largest size on a curved shell
)

// sizeField is the size of the triangles at each point: h0 at the sources, growing to H; smaller near the points of
// small features (a hole), each with its size.
type sizeField struct {
	h0, H float64
	src   []vec3
	small []sizedPoint
	zones []sizeZone // the sizes asked for (refine, meshSizes of parts)
	name  string     // of the object
	q     float64
	cache map[[3]int64]float64
}

type sizedPoint struct {
	p vec3
	h float64
}

func newSizeField(h0, H float64, src []vec3, small []sizedPoint, zones []sizeZone) *sizeField {
	q := h0 / 4
	for _, s := range small {
		q = math.Min(q, s.h/4)
	}
	for _, z := range zones {
		q = math.Min(q, z.h/4)
	}
	return &sizeField{h0: h0, H: H, src: src, small: small, zones: zones, q: q, cache: map[[3]int64]float64{}}
}

func (f *sizeField) at(p vec3) float64 {
	key := [3]int64{int64(math.Floor(p[0] / f.q)), int64(math.Floor(p[1] / f.q)), int64(math.Floor(p[2] / f.q))}
	if h, ok := f.cache[key]; ok {
		return h
	}
	// (at the centre of its cell: the same whichever point of it is asked first)
	c := vec3{(float64(key[0]) + 0.5) * f.q, (float64(key[1]) + 0.5) * f.q, (float64(key[2]) + 0.5) * f.q}
	reach := (f.H - f.h0) / surfaceGrowth
	d2 := reach * reach
	for _, s := range f.src {
		x := s.sub(c)
		if v := x.dot(x); v < d2 {
			d2 = v
		}
	}
	h := math.Min(f.H, f.h0+surfaceGrowth*math.Sqrt(d2))
	for _, s := range f.small {
		if d := s.p.sub(c).norm(); s.h+surfaceGrowth*d < h {
			h = s.h + surfaceGrowth*d
		}
	}
	h = zonesAt(f.zones, f.name, c, h)
	f.cache[key] = h
	return h
}

// surfaceSizing finds the sizes of a curved shell (its largest one H, that at its sources h0) and the sources of its
// own: its borders, its sharp edges and where it turns fast (a bevel). With its thickness, h0 is a fraction of
// √(R·t), the length over which a thin shell bends near an edge (R its usual radius of curvature).
func (b *sceneBuilder) surfaceSizing(o *sobj) {
	if o.sized {
		return
	}
	o.sized = true
	pts, tris := o.ref, o.refTris
	H := o.h
	lo, hi := pts[0], pts[0]
	for _, p := range pts {
		for k := 0; k < 3; k++ {
			lo[k], hi[k] = math.Min(lo[k], p[k]), math.Max(hi[k], p[k])
		}
	}
	long := hi.sub(lo).norm()
	faces := map[[2]int][]int{}
	n := make([]vec3, len(tris))
	c := make([]vec3, len(tris))
	area := make([]float64, len(tris))
	for i, t := range tris {
		nt := triNormal(pts[t[0]], pts[t[1]], pts[t[2]])
		n[i], area[i] = unit(nt), nt.norm()/2
		c[i] = pts[t[0]].add(pts[t[1]]).add(pts[t[2]]).scale(1.0 / 3)
		for k := 0; k < 3; k++ {
			key := ekey(t[k], t[(k+1)%3])
			faces[key] = append(faces[key], i)
		}
	}
	cosF := math.Cos(remeshFeatureAngle * math.Pi / 180)
	kFace := make([]float64, len(tris))
	var sources [][2]int
	keys := make([][2]int, 0, len(faces))
	for key := range faces {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		return keys[i][0] < keys[j][0] || keys[i][0] == keys[j][0] && keys[i][1] < keys[j][1]
	})
	for _, key := range keys {
		fs := faces[key]
		if len(fs) != 2 {
			sources = append(sources, key)
			continue
		}
		d := n[fs[0]].dot(n[fs[1]])
		// (the distance of their centres across their side: along it, as between the two halves of a long thin
		// quadrilateral, the surface does not turn)
		w := c[fs[0]].sub(c[fs[1]]).norm()
		if e := pts[key[1]].sub(pts[key[0]]); e.norm() > 0 {
			e = e.scale(1 / e.norm())
			x := c[fs[0]].sub(c[fs[1]])
			w = x.sub(e.scale(x.dot(e))).norm()
		}
		k := 0.0
		if w > 0 {
			k = math.Acos(math.Max(-1, math.Min(1, d))) / w
		}
		if d < cosF || k*H > surfaceTurn {
			sources = append(sources, key)
			continue
		}
		kFace[fs[0]] = math.Max(kFace[fs[0]], k)
		kFace[fs[1]] = math.Max(kFace[fs[1]], k)
	}
	// its usual radius: the median by area of the curvature of its curved faces, if they are a fifth of it
	type ka struct{ k, a float64 }
	var curved []ka
	total, bent := 0.0, 0.0
	for i := range tris {
		total += area[i]
		if kFace[i]*long > 0.1 {
			curved = append(curved, ka{kFace[i], area[i]})
			bent += area[i]
		}
	}
	R := long
	if bent >= 0.2*total {
		sort.Slice(curved, func(i, j int) bool { return curved[i].k < curved[j].k })
		acc := 0.0
		for _, x := range curved {
			if acc += x.a; acc >= bent/2 {
				R = 1 / x.k
				break
			}
		}
	}
	// on its curved parts, a size of their own: about 35° of their curve; on a thin wall, flat facets whose sagitta
	// (h²/8R) is under a third of the thickness (where the rows change their number of triangles, or the mesh is not
	// regular, a larger one is a dent)
	curvedSize := func(k float64) float64 {
		h := 0.6 / k
		if o.t > 0 {
			h = math.Min(h, surfaceSagSize*math.Sqrt(o.t/k))
		}
		return h
	}
	Hc := math.Min(H, curvedSize(1/R))
	h0 := Hc / 6
	if o.t > 0 {
		h0 = math.Min(math.Max(surfaceEdgeSize*math.Sqrt(R*o.t), Hc/15), Hc/2)
	}
	o.small = nil
	for i, t := range tris {
		if kFace[i]*long <= 0.1 {
			continue
		}
		hf := curvedSize(kFace[i]) / 1.2 // (sampled at that spacing: up to a fifth more between the samples)
		if hf >= H {
			continue
		}
		a, b, c := pts[t[0]], pts[t[1]], pts[t[2]]
		n := max(1, int(math.Ceil(math.Max(b.sub(a).norm(), math.Max(c.sub(b).norm(), a.sub(c).norm()))/hf)))
		for x := 0; x <= n; x++ {
			for y := 0; x+y <= n; y++ {
				p := a.add(b.sub(a).scale(float64(x) / float64(n))).add(c.sub(a).scale(float64(y) / float64(n)))
				o.small = append(o.small, sizedPoint{p, hf})
			}
		}
	}
	o.small = dedupeSized(o.small)
	o.hFar, o.h0, o.radius = H, h0, R
	if Hc < H {
		o.hCurve = Hc
	}
	// the features (borders, sharp edges) by pieces joined at their points: a small one (a hole) gets a size of an
	// eighth of its length
	parent := map[int]int{}
	var find func(int) int
	find = func(x int) int {
		if p, ok := parent[x]; ok && p != x {
			r := find(p)
			parent[x] = r
			return r
		}
		parent[x] = x
		return x
	}
	length := map[int]float64{}
	for _, e := range sources {
		parent[find(e[0])] = find(e[1])
	}
	for _, e := range sources {
		length[find(e[0])] += pts[e[1]].sub(pts[e[0]]).norm()
	}
	for _, e := range sources {
		if h := length[find(e[0])] / 8; h < h0 {
			a, d := pts[e[0]], pts[e[1]].sub(pts[e[0]])
			m := max(1, int(math.Ceil(d.norm()/h)))
			for k := 0; k <= m; k++ {
				o.small = append(o.small, sizedPoint{a.add(d.scale(float64(k) / float64(m))), h})
			}
		}
	}
	for _, e := range sources {
		a, d := pts[e[0]], pts[e[1]].sub(pts[e[0]])
		m := max(1, int(math.Ceil(d.norm()/h0)))
		for k := 0; k <= m; k++ {
			o.sources = append(o.sources, a.add(d.scale(float64(k)/float64(m))))
		}
	}
	o.sources = dedupePoints(o.sources, h0/4)
}

// estimateTris is about how many triangles of the sizes asked a surface takes: its area by that of an equilateral
// triangle of the size, its triangles split where the size changes within them.
func estimateTris(pts []vec3, tris [][3]int, size func(vec3) float64) float64 {
	n := 0.0
	var add func(a, b, c vec3, depth int)
	add = func(a, b, c vec3, depth int) {
		h := size(a.add(b).add(c).scale(1.0 / 3))
		long := math.Max(b.sub(a).norm(), math.Max(c.sub(b).norm(), a.sub(c).norm()))
		if long > 2*h && depth < 8 {
			ab, bc, ca := a.add(b).scale(0.5), b.add(c).scale(0.5), c.add(a).scale(0.5)
			add(a, ab, ca, depth+1)
			add(ab, b, bc, depth+1)
			add(ca, bc, c, depth+1)
			add(ab, bc, ca, depth+1)
			return
		}
		n += triNormal(a, b, c).norm() / 2 / (0.433 * h * h)
	}
	for _, t := range tris {
		add(pts[t[0]], pts[t[1]], pts[t[2]], 0)
	}
	return n
}

// dedupeSized keeps one point of each size in each cell of that size.
func dedupeSized(ps []sizedPoint) []sizedPoint {
	type key struct {
		c [3]int64
		h float64
	}
	seen := map[key]bool{}
	var out []sizedPoint
	for _, s := range ps {
		h := math.Exp(math.Round(math.Log(s.h)*8) / 8) // (sizes within 13 % of each other: one)
		k := key{[3]int64{int64(math.Floor(s.p[0] / h)), int64(math.Floor(s.p[1] / h)), int64(math.Floor(s.p[2] / h))}, h}
		if !seen[k] {
			seen[k] = true
			out = append(out, sizedPoint{s.p, math.Min(s.h, h)})
		}
	}
	return out
}

func dedupePoints(ps []vec3, cell float64) []vec3 {
	seen := map[[3]int64]bool{}
	var out []vec3
	for _, p := range ps {
		key := [3]int64{int64(math.Floor(p[0] / cell)), int64(math.Floor(p[1] / cell)), int64(math.Floor(p[2] / cell))}
		if !seen[key] {
			seen[key] = true
			out = append(out, p)
		}
	}
	return out
}

// remeshSurfaces gives the curved shells their mesh, once the joints are known: they are sources of the size too.
func (b *sceneBuilder) remeshSurfaces() {
	extra := map[*sobj][]vec3{}
	for j, p := range b.jps {
		if b.root(j) != j {
			continue
		}
		for _, s := range p.surfs {
			extra[s.o] = append(extra[s.o], s.p)
		}
	}
	for _, g := range b.glues {
		if g.S.surface {
			extra[g.S] = append(extra[g.S], g.p)
		}
		if g.X.surface {
			extra[g.X] = append(extra[g.X], g.q)
		}
	}
	for _, o := range b.objs {
		if !o.surface || o.role != "shell" {
			continue
		}
		b.surfaceSizing(o)
		// the size asked for the object: its largest one (smaller near its joints and edges, if they ask for less)
		if h := b.meshSize(o.name); h > 0 {
			o.hFar, o.h0 = h, math.Min(o.h0, h)
			if o.hCurve > 0 {
				o.hCurve = math.Min(o.hCurve, h)
			}
		}
		zones := append(append([]sizeZone(nil), b.zones...), b.partZones(o)...)
		zones = append(zones, b.plateJointZones(o)...)
		maxTris := surfaceMaxTris
		if len(zones) > 0 || b.meshSize(o.name) > 0 {
			maxTris = surfaceMaxAsked
		}
		src := append(append([]vec3(nil), o.sources...), dedupePoints(extra[o], o.h0/4)...)
		f := newSizeField(o.h0, o.hFar, src, o.small, zones)
		f.name = o.name
		// with sizes asked for zones or parts, the rest as it would be without them: as large as it would be taken
		// for the triangles of a surface without them (surfaceMaxTris)
		if len(zones) > 0 && b.meshSize(o.name) == 0 {
			plain := newSizeField(o.h0, o.hFar, src, o.small, nil)
			if n := estimateTris(o.ref, o.refTris, plain.at); n > surfaceMaxTris {
				s := 1.1 * math.Sqrt(n/surfaceMaxTris)
				f = newSizeField(o.h0*s, o.hFar*s, src, o.small, zones)
				f.name = o.name
			}
		}
		var pts []vec3
		var tris [][3]int
		rows := 0
		scale := 1.0
		for try := 0; ; try++ {
			pts, tris, rows = meshSurface(o.ref, o.refTris, f.at, maxTris, 1e-7*b.size)
			if len(tris) <= maxTris || try == 3 {
				break
			}
			s := 1.1 * math.Sqrt(float64(len(tris))/float64(maxTris))
			scale *= s
			f = newSizeField(f.h0*s, f.H*s, src, o.small, scaledZones(f.zones, s))
			f.name = o.name
		}
		if scale > 1 && maxTris == surfaceMaxAsked {
			b.warn("%s: the sizes asked for would give more than %d triangles: they were taken %.2g times larger", o.name, maxTris, scale)
		}
		if len(tris) == 0 {
			b.warn("%s: its surface could not be meshed", o.name)
			continue
		}
		o.mid, o.midTris = pts, tris
		smallest := f.h0
		for _, p := range pts {
			smallest = math.Min(smallest, f.at(p))
		}
		note := fmt.Sprintf("%d triangles of %.3g m to %.3g m", len(tris), round4(smallest), round4(f.H))
		if rows > 0 {
			note += fmt.Sprintf(", %d of them in rows", rows)
		}
		o.notes = append(o.notes, note)
	}
}

// meshSurface meshes a surface: its grids of quadrilaterals in rows, the rest with the isotropic remesher, sharing
// the points of their borders; the triangles in rows are counted apart.
func meshSurface(pts []vec3, tris [][3]int, size func(vec3) float64, maxTris int, eps float64) ([]vec3, [][3]int, int) {
	quads, of := pairQuads(pts, tris)
	used := make([]bool, len(tris))
	taken := map[int]bool{} // the points of the blocks kept
	edgeTris := map[[2]int][]int{}
	for i, t := range tris {
		for k := 0; k < 3; k++ {
			key := ekey(t[k], t[(k+1)%3])
			edgeTris[key] = append(edgeTris[key], i)
		}
	}
	pointTris := map[int][]int{}
	for i, t := range tris {
		for _, v := range t {
			pointTris[v] = append(pointTris[v], i)
		}
	}
	var blocks []gridBlock
	for _, blk := range gridBlocks(quads) {
		in := map[int]bool{}
		for _, q := range blk.quads() {
			in[of[q][0]], in[of[q][1]] = true, true
		}
		if !coverMissing(pts, tris, pointTris, blk, in, used) {
			continue
		}
		if !blk.trim(func(u, v int) bool {
			for _, t := range edgeTris[ekey(u, v)] {
				if !in[t] {
					return true
				}
			}
			return false
		}) {
			continue
		}
		clash := false
		for _, row := range blk.v {
			for _, x := range row {
				clash = clash || taken[x]
			}
		}
		if clash {
			continue // next to a block kept already: their rows would not meet
		}
		for _, row := range blk.v {
			for _, x := range row {
				taken[x] = true
			}
		}
		// (its rows after trimming: the triangles of the cells left, and of the defects they cover)
		kept := map[int]bool{}
		for _, q := range blk.quads() {
			kept[of[q][0]], kept[of[q][1]] = true, true
		}
		coverMissing(pts, tris, pointTris, blk, kept, used)
		for t := range kept {
			used[t] = true
		}
		blocks = append(blocks, blk)
	}
	var rest [][3]int
	inRest := map[[2]int]bool{}
	for i, t := range tris {
		if !used[i] {
			rest = append(rest, t)
			for k := 0; k < 3; k++ {
				inRest[ekey(t[k], t[(k+1)%3])] = true
			}
		}
	}
	var outP []vec3
	var outT [][3]int
	var border []vec3
	var locked [][2]int
	rows := 0
	for _, blk := range blocks {
		if !blk.periodic && sizeChange(pts, blk.v, size, true) > sizeChange(pts, blk.v, size, false) {
			blk.transpose() // the size changes along the rows: they go the other way
		}
		v := blk.v
		last, nc := len(v)-1, len(v[0])
		// the sides it shares with the rest
		var sh shared
		side := func(e [2]int, on *bool) {
			if inRest[ekey(e[0], e[1])] {
				*on = true
				locked = append(locked, e)
			}
		}
		for i := 0; i < nc; i++ {
			if i+1 < nc || blk.periodic {
				side([2]int{v[0][i], v[0][(i+1)%nc]}, &sh.first)
				side([2]int{v[last][i], v[last][(i+1)%nc]}, &sh.last)
			}
		}
		if !blk.periodic {
			for j := 0; j < last; j++ {
				side([2]int{v[j][0], v[j+1][0]}, &sh.sides)
				side([2]int{v[j][nc-1], v[j+1][nc-1]}, &sh.sides)
			}
		}
		pn := triNormal(pts[v[0][0]], pts[v[0][1]], pts[v[1][0]])
		ref := vec3{}
		for _, q := range blk.quads() {
			for _, t := range of[q] {
				tr := tris[t]
				if has(tr, v[0][0]) && has(tr, v[0][1]) {
					ref = triNormal(pts[tr[0]], pts[tr[1]], pts[tr[2]])
				}
			}
		}
		st := meshBlock(newBlockMap(pts, blk), size, pn.dot(ref) < 0, sh)
		base := len(outP)
		outP = append(outP, st.pts...)
		for _, t := range st.tris {
			outT = append(outT, [3]int{t[0] + base, t[1] + base, t[2] + base})
		}
		rows += len(st.tris)
		border = append(border, st.border...)
	}
	if len(rest) > 0 {
		cell := math.Max(size(pts[rest[0][0]]), eps*1e4)
		rp, rt := remesh(newSurfRef(pts, rest, cell), size, 3*maxTris, locked, border, eps)
		base := len(outP)
		outP = append(outP, rp...)
		for _, t := range rt {
			outT = append(outT, [3]int{t[0] + base, t[1] + base, t[2] + base})
		}
	}
	// one point where both meshes have it
	index := map[vec3]int{}
	var P []vec3
	remap := make([]int, len(outP))
	for i, p := range outP {
		k, ok := index[p]
		if !ok {
			k = len(P)
			index[p] = k
			P = append(P, p)
		}
		remap[i] = k
	}
	var T [][3]int
	for _, t := range outT {
		a, b, c := remap[t[0]], remap[t[1]], remap[t[2]]
		if a != b && b != c && a != c {
			T = append(T, [3]int{a, b, c})
		}
	}
	orientLike(P, T, pts, tris)
	return P, T, rows
}

// orientLike turns the triangles of a mesh so that those that share a side go the same way round (their normals to
// the same side, and so the signs of their bending moments), each piece of it as the most of the reference surface
// under it (Blender's normals: outward on a closed solid).
func orientLike(pts []vec3, tris [][3]int, refPts []vec3, refTris [][3]int) {
	sides := map[[2]int][]int{}
	for i, t := range tris {
		for k := 0; k < 3; k++ {
			key := ekey(t[k], t[(k+1)%3])
			sides[key] = append(sides[key], i)
		}
	}
	// way: whether t goes u→v
	way := func(t [3]int, u, v int) bool {
		for k := 0; k < 3; k++ {
			if t[k] == u && t[(k+1)%3] == v {
				return true
			}
		}
		return false
	}
	flip := func(i int) { tris[i][1], tris[i][2] = tris[i][2], tris[i][1] }
	var ref *surfRef
	done := make([]bool, len(tris))
	for start := range tris {
		if done[start] {
			continue
		}
		piece := []int{start}
		done[start] = true
		for q := 0; q < len(piece); q++ {
			t := tris[piece[q]]
			for k := 0; k < 3; k++ {
				u, v := t[k], t[(k+1)%3]
				list := sides[ekey(u, v)]
				if len(list) != 2 {
					continue // a border, or a side of three: no way to follow
				}
				for _, o := range list {
					if done[o] {
						continue
					}
					// a neighbour that goes the same way round goes v→u
					if way(tris[o], u, v) {
						flip(o)
					}
					done[o] = true
					piece = append(piece, o)
				}
			}
		}
		if len(refTris) == 0 {
			continue
		}
		if ref == nil {
			cell := 0.0
			for _, t := range refTris {
				cell += refPts[t[1]].sub(refPts[t[0]]).norm()
			}
			ref = newSurfRef(refPts, refTris, math.Max(cell/float64(len(refTris)), 1e-9))
		}
		agree := 0.0
		for _, i := range piece {
			t := tris[i]
			c := pts[t[0]].add(pts[t[1]]).add(pts[t[2]]).scale(1.0 / 3)
			if r := ref.nearest(c); r >= 0 {
				rt := refTris[r]
				agree += triNormal(pts[t[0]], pts[t[1]], pts[t[2]]).dot(unit(triNormal(refPts[rt[0]], refPts[rt[1]], refPts[rt[2]])))
			}
		}
		if agree < 0 {
			for _, i := range piece {
				flip(i)
			}
		}
	}
}

// coverMissing finds the triangles inside the cells of a block that are not quadrilaterals (a defect of the mesh): those
// near the cell (within its box, a bit larger) that are not of the block yet nor of another one; in gets them. false:
// their area is not about that of the cells, so they are not all inside them.
func coverMissing(pts []vec3, tris [][3]int, pointTris map[int][]int, blk gridBlock, in map[int]bool, used []bool) bool {
	nc := len(blk.v[0])
	area, cellArea := 0.0, 0.0
	var found []int
	for j, row := range blk.cells {
		for i, q := range row {
			if q >= 0 {
				continue
			}
			corners := [4]int{blk.v[j][i], blk.v[j][(i+1)%nc], blk.v[j+1][(i+1)%nc], blk.v[j+1][i]}
			lo, hi := pts[corners[0]], pts[corners[0]]
			for _, c := range corners[1:] {
				for k := 0; k < 3; k++ {
					lo[k], hi[k] = math.Min(lo[k], pts[c][k]), math.Max(hi[k], pts[c][k])
				}
			}
			pad := 0.25 * hi.sub(lo).norm()
			inside := func(p vec3) bool {
				for k := 0; k < 3; k++ {
					if p[k] < lo[k]-pad || p[k] > hi[k]+pad {
						return false
					}
				}
				return true
			}
			cellArea += triNormal(pts[corners[0]], pts[corners[1]], pts[corners[2]]).norm()/2 +
				triNormal(pts[corners[0]], pts[corners[2]], pts[corners[3]]).norm()/2
			// from the corners, through the triangles all inside its box
			seen := map[int]bool{}
			stack := append([]int(nil), corners[:]...)
			for len(stack) > 0 {
				v := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				for _, t := range pointTris[v] {
					if seen[t] || in[t] || used[t] {
						continue
					}
					seen[t] = true
					tr := tris[t]
					if !inside(pts[tr[0]]) || !inside(pts[tr[1]]) || !inside(pts[tr[2]]) {
						continue
					}
					found = append(found, t)
					in[t] = true
					area += triNormal(pts[tr[0]], pts[tr[1]], pts[tr[2]]).norm() / 2
					stack = append(stack, tr[0], tr[1], tr[2])
				}
			}
		}
	}
	if area < 0.7*cellArea || area > 1.3*cellArea {
		for _, t := range found {
			delete(in, t)
		}
		return false
	}
	return true
}

// sizeChange is how much the size changes across the rows of a grid (along its columns), or along them.
func sizeChange(pts []vec3, v [][]int, size func(vec3) float64, alongRows bool) float64 {
	var mins []float64
	if alongRows {
		for i := range v[0] {
			h := math.Inf(1)
			for j := range v {
				h = math.Min(h, size(pts[v[j][i]]))
			}
			mins = append(mins, h)
		}
	} else {
		for j := range v {
			h := math.Inf(1)
			for _, x := range v[j] {
				h = math.Min(h, size(pts[x]))
			}
			mins = append(mins, h)
		}
	}
	lo, hi := math.Inf(1), 0.0
	for _, h := range mins {
		lo, hi = math.Min(lo, h), math.Max(hi, h)
	}
	return hi / lo
}

// plateJointZones: near a plate meshed finer than the curved shell (its size asked for, or a zone of refine on it),
// the curved shell takes the size of the plate, so that the plate's outline has the nodes of the shell and no others
// between them (glueShells, resampleLoop); it grows from there as from its joints.
func (b *sceneBuilder) plateJointZones(o *sobj) []sizeZone {
	var out []sizeZone
	for _, g := range b.gluePairs {
		X := g.X
		if g.X == o {
			X = g.S
		} else if g.S != o {
			continue
		}
		if X.surface || X.role != "shell" || X.mesh == nil {
			continue
		}
		h := b.meshSize(X.name)
		if h <= 0 {
			h = math.Inf(1)
		}
		for _, gl := range b.glues {
			if gl.X == X && gl.S == o {
				h = zonesAt(b.zones, X.name, gl.q, h)
			}
		}
		if math.IsInf(h, 1) || h >= o.h0 {
			continue
		}
		z := sizeZone{h: h, only: map[string]bool{o.name: true}, lo: vec3{math.Inf(1), math.Inf(1), math.Inf(1)},
			hi: vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}}
		for _, t := range X.mesh.triangles {
			p := [3]vec3{X.mesh.points[t[0]], X.mesh.points[t[1]], X.mesh.points[t[2]]}
			z.tris = append(z.tris, p)
			for _, q := range p {
				for k := 0; k < 3; k++ {
					z.lo[k], z.hi[k] = math.Min(z.lo[k], q[k]), math.Max(z.hi[k], q[k])
				}
			}
		}
		out = append(out, z)
	}
	return out
}
