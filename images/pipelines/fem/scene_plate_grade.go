package fem

import (
	"math"
	"sort"
)

// The mesh of a plate that curved shells are glued to (the floor and the lid of a tank, under and over its wall):
// its outline goes through the nodes of their borders (one node for both, no arm), its other points along it are
// spaced as the size there asks, and its triangles grow from the size of those nodes to that of the plate, by a fifth
// at most from one to the next. A plate without them keeps its lattice of side h.

const (
	plateCorner       = 20.0 // degrees: a turn of the outline that is kept as a corner
	plateSmoothRounds = 12   // of the smoothing of the points inside
)

type sizedUV struct {
	p pvec
	h float64
}

// gradePlate finds the sizes of a plate from the glued nodes on it, and its outline for the mesh.
func (b *sceneBuilder) gradePlate(S *sobj) {
	if S.graded {
		return
	}
	S.graded = true
	var glued []pvec
	for i, p := range S.pins {
		if i < len(S.pinGlue) && S.pinGlue[i] {
			glued = append(glued, p)
		}
	}
	if len(glued) == 0 {
		// a zone of refine on it: graded from it
		if b.plateZones(S) {
			for i, l := range S.loops {
				S.loops[i] = resampleLoop(l, nil, S.hAt, 10*b.merge)
			}
		}
		return
	}
	// its largest size: its own, or the largest of the curved shells glued to it, if smaller
	H := S.h
	far := 0.0
	for _, g := range b.gluePairs {
		for _, o := range []*sobj{g.S, g.X} {
			if o != S && o.surface && (g.S == S || g.X == S) {
				h := o.hFar
				if o.hCurve > 0 {
					h = o.hCurve
				}
				far = math.Max(far, h)
			}
		}
	}
	if far > 0 {
		H = math.Min(H, far)
	}
	// the size at each glued node: the distance to the nearest other one (their spacing along the border)
	var src []sizedUV
	cell := H
	grid := map[[2]int64][]int{}
	key := func(p pvec) [2]int64 { return [2]int64{int64(math.Floor(p[0] / cell)), int64(math.Floor(p[1] / cell))} }
	for i, p := range glued {
		k := key(p)
		grid[k] = append(grid[k], i)
	}
	for i, p := range glued {
		d := H
		k := key(p)
		for dx := int64(-1); dx <= 1; dx++ {
			for dy := int64(-1); dy <= 1; dy++ {
				for _, j := range grid[[2]int64{k[0] + dx, k[1] + dy}] {
					if j != i {
						if e := len2(sub2(glued[j], p)); e > 10*b.merge {
							d = math.Min(d, e)
						}
					}
				}
			}
		}
		src = append(src, sizedUV{p, d})
	}
	S.hAt = func(p pvec) float64 {
		h := H
		for _, s := range src {
			if v := s.h + surfaceGrowth*len2(sub2(p, s.p)); v < h {
				h = v
			}
		}
		return zonesAt(b.zones, S.name, S.point(p[0], p[1]), h)
	}
	S.h = H
	for i, l := range S.loops {
		S.loops[i] = resampleLoop(l, glued, S.hAt, 10*b.merge)
	}
}

// resampleLoop gives the points of a loop of the outline for the mesh: its corners, the glued nodes on it (in their
// places), and between them points along it spaced as size asks (not the many points of a curve of the scene).
func resampleLoop(l []pvec, glued []pvec, size func(pvec) float64, eps float64) []pvec {
	n := len(l)
	if n < 3 {
		return l
	}
	// the length along the loop at each of its points
	at := make([]float64, n+1)
	for i := 0; i < n; i++ {
		at[i+1] = at[i] + len2(sub2(l[(i+1)%n], l[i]))
	}
	total := at[n]
	if total <= eps {
		return l
	}
	pointAt := func(s float64) pvec {
		s = math.Mod(s+total, total)
		i := sort.SearchFloat64s(at, s)
		if i > 0 {
			i--
		}
		if i >= n {
			i = n - 1
		}
		seg := at[i+1] - at[i]
		if seg <= 0 {
			return l[i]
		}
		return lerp2(l[i], l[(i+1)%n], (s-at[i])/seg)
	}
	type fixed struct {
		s   float64
		p   pvec
		pin bool
	}
	var fx []fixed
	cosC := math.Cos(plateCorner * math.Pi / 180)
	for i := 0; i < n; i++ {
		a, c := sub2(l[i], l[(i+n-1)%n]), sub2(l[(i+1)%n], l[i])
		if la, lc := len2(a), len2(c); la > eps && lc > eps && dot2(a, c)/(la*lc) < cosC {
			fx = append(fx, fixed{at[i], l[i], false})
		}
	}
	// the glued nodes near the loop (within a fifth of the size there)
	for _, g := range glued {
		best, bs := math.Inf(1), 0.0
		for i := 0; i < n; i++ {
			d, t := segDistance(g, l[i], l[(i+1)%n])
			if d < best {
				best, bs = d, at[i]+t*(at[i+1]-at[i])
			}
		}
		if best <= 0.2*size(g) {
			fx = append(fx, fixed{bs, g, true})
		}
	}
	if len(fx) == 0 {
		fx = append(fx, fixed{0, l[0], false})
	}
	sort.Slice(fx, func(i, j int) bool { return fx[i].s < fx[j].s })
	// a corner too near a glued node gives way to it
	var kept []fixed
	for i, f := range fx {
		if !f.pin {
			near := false
			for _, j := range []int{(i + len(fx) - 1) % len(fx), (i + 1) % len(fx)} {
				if fx[j].pin && len2(sub2(fx[j].p, f.p)) < 0.3*size(f.p) {
					near = true
				}
			}
			if near {
				continue
			}
		}
		kept = append(kept, f)
	}
	var out []pvec
	for i, f := range kept {
		out = append(out, f.p)
		next := kept[(i+1)%len(kept)]
		gap := next.s - f.s
		if i == len(kept)-1 {
			gap += total
		}
		if gap <= eps {
			continue
		}
		// between two glued nodes, none: a point there would be a node of the plate on the side of a triangle of the
		// curved shell, not one of its nodes (hanging: the two meshes would part between them). Unless they are far
		// apart for the sizes there, where the curved shell does not reach the outline.
		if f.pin && next.pin && gap <= 3*math.Min(size(f.p), size(next.p)) {
			continue
		}
		// as many pieces as the sizes at both ends and in the middle ask
		h := math.Min(size(f.p), math.Min(size(next.p), size(pointAt(f.s+gap/2))))
		m := int(math.Round(gap / h))
		for k := 1; k < m; k++ {
			out = append(out, pointAt(f.s+gap*float64(k)/float64(m)))
		}
	}
	// (nothing kept twice)
	var clean []pvec
	for _, p := range out {
		if len(clean) == 0 || len2(sub2(p, clean[len(clean)-1])) > eps {
			clean = append(clean, p)
		}
	}
	if len(clean) > 1 && len2(sub2(clean[0], clean[len(clean)-1])) <= eps {
		clean = clean[:len(clean)-1]
	}
	if len(clean) < 3 {
		return l
	}
	return clean
}

// firstRow is a point in front of each side of the loops, inside, at the height of an equilateral triangle on it (not
// where it falls near another segment, nor too near the point of the side before: at a corner).
func firstRow(loops [][]pvec, near *segIndex) []pvec {
	var out []pvec
	for _, l := range loops {
		n := len(l)
		for i := 0; i < n; i++ {
			a, c := l[i], l[(i+1)%n]
			d := sub2(c, a)
			L := len2(d)
			if L == 0 {
				continue
			}
			m := lerp2(a, c, 0.5)
			normal := pvec{-d[1] / L, d[0] / L}
			p := add2(m, scale2(normal, 0.866*L))
			if !insideLoops(loops, p) {
				p = sub2(m, scale2(normal, 0.866*L))
			}
			if !insideLoops(loops, p) || near.closer(p, 0.7*L) {
				continue
			}
			if k := len(out); k > 0 && len2(sub2(out[k-1], p)) < 0.6*L {
				continue
			}
			out = append(out, p)
		}
	}
	return out
}

// gradedPoints are the points inside a plate whose size changes: from lattices of sides growing by half, each where
// the size is about its side, at least about the size apart from each other and from the points given.
func gradedPoints(loops [][]pvec, size func(pvec) float64, given []pvec, near *segIndex) []pvec {
	lo, hi := pvec{math.Inf(1), math.Inf(1)}, pvec{math.Inf(-1), math.Inf(-1)}
	for _, l := range loops {
		for _, p := range l {
			lo, hi = pvec{math.Min(lo[0], p[0]), math.Min(lo[1], p[1])}, pvec{math.Max(hi[0], p[0]), math.Max(hi[1], p[1])}
		}
	}
	hmin, hmax := math.Inf(1), 0.0
	for _, l := range loops {
		for _, p := range l {
			hmin = math.Min(hmin, size(p))
		}
	}
	// (and inside: a zone of refine may ask for less there)
	for i := 0; i <= 64; i++ {
		for j := 0; j <= 64; j++ {
			p := pvec{lo[0] + (hi[0]-lo[0])*float64(i)/64, lo[1] + (hi[1]-lo[1])*float64(j)/64}
			if insideLoops(loops, p) {
				hmin = math.Min(hmin, size(p))
			}
		}
	}
	c := pvec{(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2}
	hmax = math.Max(size(c), hmin)
	for _, l := range loops {
		for _, p := range l {
			hmax = math.Max(hmax, size(p))
		}
	}
	// (the size anywhere is at most that of the plate: the largest of the samples, or more)
	hmax = math.Max(hmax, size(lo))
	hmax = math.Max(hmax, size(hi))
	cell := hmin
	grid := map[[2]int64][]pvec{}
	key := func(p pvec) [2]int64 { return [2]int64{int64(math.Floor(p[0] / cell)), int64(math.Floor(p[1] / cell))} }
	far := func(p pvec, r float64) bool {
		k := key(p)
		reach := int64(math.Ceil(r / cell))
		for dx := -reach; dx <= reach; dx++ {
			for dy := -reach; dy <= reach; dy++ {
				for _, q := range grid[[2]int64{k[0] + dx, k[1] + dy}] {
					if len2(sub2(p, q)) < r {
						return false
					}
				}
			}
		}
		return true
	}
	add := func(p pvec) { k := key(p); grid[k] = append(grid[k], p) }
	for _, p := range given {
		add(p)
	}
	var out []pvec
	// from the smallest lattice up: where the size is about its side
	for side := hmin; side < 3*hmax; side *= 1.5 {
		dy := side * math.Sqrt(3) / 2
		for j := 0; ; j++ {
			y := lo[1] + (float64(j)+0.5)*dy
			if y >= hi[1] {
				break
			}
			for i := 0; ; i++ {
				x := lo[0] + (float64(i)+0.25+0.5*float64(j%2))*side
				if x >= hi[0] {
					break
				}
				p := pvec{x + 1e-3*side*jitter(i, j, 2), y + 1e-3*side*jitter(i, j, 3)}
				h := size(p)
				if h < side && side > hmin || h >= 1.5*side && side*1.5 < 3*hmax {
					continue
				}
				if !insideLoops(loops, p) || near.closer(p, 0.55*h) || !far(p, 0.75*h) {
					continue
				}
				add(p)
				out = append(out, p)
			}
		}
	}
	return out
}

// smoothPlate moves the points of a plate from first on, a few times, keeping them inside and away from its
// segments: each to the middle of its neighbours, when that does not make the worst angle of its triangles smaller;
// it gives the triangulation of the points.
func smoothPlate(uvs []pvec, first int, loops [][]pvec, size func(pvec) float64, near *segIndex) [][3]int {
	tris := delaunay(uvs)
	for round := 0; round < plateSmoothRounds && first < len(uvs); round++ {
		sum := make([]pvec, len(uvs))
		count := make([]int, len(uvs))
		around := make([][]int, len(uvs))
		for ti, t := range tris {
			a, b, c := uvs[t[0]], uvs[t[1]], uvs[t[2]]
			if !insideLoops(loops, pvec{(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3}) {
				continue
			}
			for k := 0; k < 3; k++ {
				around[t[k]] = append(around[t[k]], ti)
				for _, o := range []int{t[(k+1)%3], t[(k+2)%3]} {
					sum[t[k]] = add2(sum[t[k]], uvs[o])
					count[t[k]]++
				}
			}
		}
		worst := func(i int) float64 {
			w := math.Inf(1)
			for _, ti := range around[i] {
				t := tris[ti]
				a, b, c := uvs[t[0]], uvs[t[1]], uvs[t[2]]
				if orient2(a, b, c) <= 0 {
					return -1
				}
				w = math.Min(w, minAngle2(a, b, c))
			}
			return w
		}
		moved := false
		for i := first; i < len(uvs); i++ {
			if count[i] == 0 {
				continue
			}
			p := scale2(sum[i], 1/float64(count[i]))
			if !insideLoops(loops, p) || near.closer(p, 0.4*size(p)) {
				continue
			}
			old, before := uvs[i], worst(i)
			uvs[i] = p
			if worst(i) < before {
				uvs[i] = old
				continue
			}
			moved = true
		}
		if !moved {
			break
		}
		tris = delaunay(uvs)
	}
	return tris
}

// minAngle2 is the smallest angle of a triangle (radians).
func minAngle2(a, b, c pvec) float64 {
	m := math.Inf(1)
	ps := [3]pvec{a, b, c}
	for k := 0; k < 3; k++ {
		u, v := sub2(ps[(k+1)%3], ps[k]), sub2(ps[(k+2)%3], ps[k])
		if lu, lv := len2(u), len2(v); lu > 0 && lv > 0 {
			m = math.Min(m, math.Acos(math.Max(-1, math.Min(1, dot2(u, v)/(lu*lv)))))
		}
	}
	return m
}

// circumcentre is the centre of the circle through three points.
func circumcentre(a, b, c pvec) (pvec, bool) {
	bx, by := b[0]-a[0], b[1]-a[1]
	cx, cy := c[0]-a[0], c[1]-a[1]
	d := 2 * (bx*cy - by*cx)
	if d == 0 {
		return pvec{}, false
	}
	b2, c2 := bx*bx+by*by, cx*cx+cy*cy
	return pvec{a[0] + (cy*b2-by*c2)/d, a[1] + (bx*c2-cx*b2)/d}, true
}
