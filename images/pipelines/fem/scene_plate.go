package fem

import (
	"errors"
	"fmt"
	"math"
	"sort"
)

// The plates of a scene (fem/FORMAT.md §13): their outline, with its holes, in their mid-plane, and their mesh of
// triangles to it. The lines along which two plates are joined, the bars along a plate and the points where a bar or
// a block meets it are in the mesh; along a joint line both plates have the same nodes.

type pvec = [2]float64

func sub2(a, b pvec) pvec             { return pvec{a[0] - b[0], a[1] - b[1]} }
func add2(a, b pvec) pvec             { return pvec{a[0] + b[0], a[1] + b[1]} }
func scale2(a pvec, s float64) pvec   { return pvec{a[0] * s, a[1] * s} }
func dot2(a, b pvec) float64          { return a[0]*b[0] + a[1]*b[1] }
func len2(a pvec) float64             { return math.Hypot(a[0], a[1]) }
func lerp2(a, b pvec, t float64) pvec { return add2(a, scale2(sub2(b, a), t)) }

// segDistance is the distance of p to the segment a b, and the parameter of its nearest point.
func segDistance(p, a, b pvec) (float64, float64) {
	d := sub2(b, a)
	t := 0.0
	if L := dot2(d, d); L > 0 {
		t = math.Max(0, math.Min(1, dot2(sub2(p, a), d)/L))
	}
	return len2(sub2(p, lerp2(a, b, t))), t
}

// insideLoops: the point is inside the outline (even–odd: the holes are out).
func insideLoops(loops [][]pvec, p pvec) bool {
	in := false
	for _, l := range loops {
		for i := range l {
			a, b := l[i], l[(i+1)%len(l)]
			if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < a[0]+(p[1]-a[1])*(b[0]-a[0])/(b[1]-a[1]) {
				in = !in
			}
		}
	}
	return in
}

// nearestOnLoops is the point of the outline nearest to p, and its distance.
func nearestOnLoops(loops [][]pvec, p pvec) (pvec, float64) {
	best, bd := p, math.Inf(1)
	for _, l := range loops {
		for i := range l {
			a, b := l[i], l[(i+1)%len(l)]
			if d, t := segDistance(p, a, b); d < bd {
				best, bd = lerp2(a, b, t), d
			}
		}
	}
	return best, bd
}

// inPlate is the point of the plate for a point of its plane: itself when it is inside (or within reach of the
// outline), else the nearest one of the outline; in tells which.
func (S *sobj) inPlate(uv pvec, reach float64) (pvec, bool) {
	if insideLoops(S.loops, uv) {
		return uv, true
	}
	q, d := nearestOnLoops(S.loops, uv)
	return q, d <= reach
}

// interval is a stretch [0] to [1] of a line.
type interval = [2]float64

func mergeIntervals(iv []interval, gap float64) []interval {
	sort.Slice(iv, func(i, j int) bool { return iv[i][0] < iv[j][0] })
	var out []interval
	for _, x := range iv {
		if x[1] < x[0] {
			continue
		}
		if n := len(out); n > 0 && x[0] <= out[n-1][1]+gap {
			out[n-1][1] = math.Max(out[n-1][1], x[1])
			continue
		}
		out = append(out, x)
	}
	return out
}

func intersectIntervals(a, b []interval) []interval {
	var out []interval
	for _, x := range a {
		for _, y := range b {
			if lo, hi := math.Max(x[0], y[0]), math.Min(x[1], y[1]); hi > lo {
				out = append(out, interval{lo, hi})
			}
		}
	}
	return out
}

// lineIntervals are the stretches of the line o + d·l (d a unit vector) that are in the outline or within reach of it.
func lineIntervals(loops [][]pvec, o, d pvec, reach float64) []interval {
	return lineStretches(loops, o, d, reach, true)
}

// lineStretches: with ends false, within reach only beside the sides that run along the line, and not beyond their
// ends: a line along a side stops where the side does.
func lineStretches(loops [][]pvec, o, d pvec, reach float64, ends bool) []interval {
	var iv []interval
	side := func(p pvec) float64 { return d[0]*(p[1]-o[1]) - d[1]*(p[0]-o[0]) }
	var cuts []float64
	for _, l := range loops {
		for i := range l {
			a, b := l[i], l[(i+1)%len(l)]
			sa, sb := side(a), side(b)
			if (sa > 0) != (sb > 0) {
				t := sa / (sa - sb)
				cuts = append(cuts, dot2(sub2(lerp2(a, b, t), o), d))
			}
			if reach <= 0 {
				continue
			}
			// within reach of the side: the line in the capsule about it (a convex set)
			lo, hi := math.Inf(1), math.Inf(-1)
			for _, p := range []pvec{a, b} {
				tp, dp := dot2(sub2(p, o), d), math.Abs(side(p))
				if ends && dp <= reach {
					w := math.Sqrt(reach*reach - dp*dp)
					lo, hi = math.Min(lo, tp-w), math.Max(hi, tp+w)
				}
			}
			// the band beside the side: |distance to its line| ≤ reach and the foot between a and b
			e := sub2(b, a)
			// (without ends, only beside the sides along the line: across one, the line would pass its edge)
			if L := len2(e); L > 0 && (ends || math.Abs(d[0]*e[1]-d[1]*e[0]) <= 1e-6*L) {
				e = scale2(e, 1/L)
				n := pvec{-e[1], e[0]}
				t0, t1 := math.Inf(-1), math.Inf(1)
				clip := func(c, v, lim float64) { // c + v·l in [-lim, lim]… as two half-planes
					if math.Abs(v) < 1e-15 {
						if math.Abs(c) > lim {
							t0, t1 = 1, 0
						}
						return
					}
					x, y := (-lim-c)/v, (lim-c)/v
					t0, t1 = math.Max(t0, math.Min(x, y)), math.Min(t1, math.Max(x, y))
				}
				clip(dot2(sub2(o, a), n), dot2(d, n), reach)
				clip(dot2(sub2(o, a), e)-L/2, dot2(d, e), L/2)
				if t1 >= t0 {
					lo, hi = math.Min(lo, t0), math.Max(hi, t1)
				}
			}
			if hi >= lo {
				iv = append(iv, interval{lo, hi})
			}
		}
	}
	sort.Float64s(cuts)
	for i := 0; i+1 < len(cuts); i += 2 {
		iv = append(iv, interval{cuts[i], cuts[i+1]})
	}
	return mergeIntervals(iv, 0)
}

// line2 is a line of the 3D space in the plane of a plate.
func (S *sobj) line2(O, e vec3) (pvec, pvec) {
	d := pvec{e.dot(S.ax[0]), e.dot(S.ax[1])}
	if L := len2(d); L > 0 {
		d = scale2(d, 1/L)
	}
	return S.uv(O), d
}

// outline sets the loops of a plate: its rectangle, or the edges of the faces of its footprint that are not shared.
func (b *sceneBuilder) outline(S *sobj) {
	if S.foot == nil {
		S.loops = [][]pvec{{{S.lo[0], S.lo[1]}, {S.hi[0], S.lo[1]}, {S.hi[0], S.hi[1]}, {S.lo[0], S.hi[1]}}}
		return
	}
	eps := 10 * b.merge
	reg := newReg2(eps)
	var pts []pvec
	at := func(p pvec) int {
		if i, ok := reg.find(pts, p); ok {
			return i
		}
		pts = append(pts, p)
		reg.add(pts, len(pts)-1)
		return len(pts) - 1
	}
	var edges [][2]int
	for _, t := range S.foot {
		i, j, k := at(t[0]), at(t[1]), at(t[2])
		if i == j || j == k || k == i {
			continue
		}
		edges = append(edges, [2]int{i, j}, [2]int{j, k}, [2]int{k, i})
	}
	// the sides of a face that pass by a corner of another one are cut there (a T between faces)
	var cut [][2]int
	for _, e := range edges {
		a, c := pts[e[0]], pts[e[1]]
		var on []struct {
			t float64
			i int
		}
		for _, k := range reg.near(pts, a, c, eps) {
			if k == e[0] || k == e[1] {
				continue
			}
			if d, t := segDistance(pts[k], a, c); d <= eps && t > 0 && t < 1 {
				on = append(on, struct {
					t float64
					i int
				}{t, k})
			}
		}
		sort.Slice(on, func(x, y int) bool { return on[x].t < on[y].t })
		prev := e[0]
		for _, x := range on {
			cut = append(cut, [2]int{prev, x.i})
			prev = x.i
		}
		cut = append(cut, [2]int{prev, e[1]})
	}
	count := map[[2]int]int{}
	for _, e := range cut {
		count[[2]int{min(e[0], e[1]), max(e[0], e[1])}]++
	}
	next := map[int][]int{}
	var outer [][2]int
	for _, e := range cut {
		if count[[2]int{min(e[0], e[1]), max(e[0], e[1])}] == 1 {
			outer = append(outer, e)
			next[e[0]] = append(next[e[0]], e[1])
		}
	}
	used := map[[2]int]bool{}
	for _, e := range outer {
		if used[e] {
			continue
		}
		var loop []pvec
		v := e[0]
		for {
			var w = -1
			for _, x := range next[v] {
				if !used[[2]int{v, x}] {
					w = x
					break
				}
			}
			if w < 0 {
				break
			}
			used[[2]int{v, w}] = true
			loop = append(loop, pts[v])
			v = w
			if v == e[0] {
				break
			}
		}
		if loop = straighten(loop, eps); len(loop) >= 3 {
			S.loops = append(S.loops, loop)
		}
	}
	if len(S.loops) == 0 {
		S.loops = [][]pvec{{{S.lo[0], S.lo[1]}, {S.hi[0], S.lo[1]}, {S.hi[0], S.hi[1]}, {S.lo[0], S.hi[1]}}}
	}
}

// straighten takes out the corners of a loop that are on the line of their neighbours.
func straighten(loop []pvec, eps float64) []pvec {
	for changed := true; changed && len(loop) >= 3; {
		changed = false
		for i := 0; i < len(loop) && len(loop) >= 3; i++ {
			a, p, c := loop[(i+len(loop)-1)%len(loop)], loop[i], loop[(i+1)%len(loop)]
			if d, _ := segDistance(p, a, c); d <= eps {
				loop = append(loop[:i], loop[i+1:]...)
				changed = true
				i--
			}
		}
	}
	return loop
}

// reg2 finds the points near a point (a grid of cells of side 4·eps).
type reg2 struct {
	eps   float64
	cells map[[2]int64][]int
}

func newReg2(eps float64) *reg2 { return &reg2{eps: eps, cells: map[[2]int64][]int{}} }

func (r *reg2) cell(p pvec) [2]int64 {
	q := 4 * r.eps
	return [2]int64{int64(math.Floor(p[0] / q)), int64(math.Floor(p[1] / q))}
}

func (r *reg2) add(pts []pvec, i int) {
	c := r.cell(pts[i])
	r.cells[c] = append(r.cells[c], i)
}

func (r *reg2) find(pts []pvec, p pvec) (int, bool) {
	c := r.cell(p)
	for dx := int64(-1); dx <= 1; dx++ {
		for dy := int64(-1); dy <= 1; dy++ {
			for _, i := range r.cells[[2]int64{c[0] + dx, c[1] + dy}] {
				if len2(sub2(pts[i], p)) <= r.eps {
					return i, true
				}
			}
		}
	}
	return -1, false
}

// near lists the points in the cells along a segment (and some more): those that may be on it.
func (r *reg2) near(pts []pvec, a, b pvec, eps float64) []int {
	ca, cb := r.cell(a), r.cell(b)
	lo := [2]int64{min(ca[0], cb[0]) - 1, min(ca[1], cb[1]) - 1}
	hi := [2]int64{max(ca[0], cb[0]) + 1, max(ca[1], cb[1]) + 1}
	if (hi[0]-lo[0])*(hi[1]-lo[1]) > int64(4*len(pts)+16) {
		out := make([]int, len(pts))
		for i := range out {
			out[i] = i
		}
		return out
	}
	var out []int
	for x := lo[0]; x <= hi[0]; x++ {
		for y := lo[1]; y <= hi[1]; y++ {
			out = append(out, r.cells[[2]int64{x, y}]...)
		}
	}
	return out
}

// snapToLine brings the corners of a plate that are within reach of a joint line onto it (between l1 and l2, and a
// little beyond its ends): the plate then reaches the line (a wall up to the mid-plane of the slab on it), or does not
// leave a thin strip beside it.
func (b *sceneBuilder) snapToLine(S *sobj, O, e vec3, l1, l2, reach float64) {
	o, d := S.line2(O, e)
	for _, l := range S.loops {
		for i, p := range l {
			t := dot2(sub2(p, o), d)
			dist := math.Abs(d[0]*(p[1]-o[1]) - d[1]*(p[0]-o[0]))
			if dist > b.merge && dist <= reach && t >= l1-reach && t <= l2+reach {
				l[i] = add2(o, scale2(d, t))
			}
		}
	}
}

// joinAlong joins two plates along a line of both planes, where it is in both (or within reach of each one).
func (b *sceneBuilder) joinAlong(A, B *sobj, O, e vec3, tol, reachA, reachB float64, kind string) bool {
	oA, dA := A.line2(O, e)
	oB, dB := B.line2(O, e)
	// (the same parameter l along the line in both planes: O + e·l)
	common := intersectIntervals(lineIntervals(A.loops, oA, dA, reachA), lineIntervals(B.loops, oB, dB, reachB))
	joined := false
	for _, iv := range common {
		if iv[1]-iv[0] <= 2*tol {
			continue
		}
		for _, x := range []struct {
			S     *sobj
			reach float64
		}{{A, reachA}, {B, reachB}} {
			// a plate is brought to the line where it does not reach it, or where it is just beside it
			o, d := x.S.line2(O, e)
			inside := 0.0
			for _, in := range intersectIntervals(lineIntervals(x.S.loops, o, d, 0), []interval{iv}) {
				inside += in[1] - in[0]
			}
			reach := x.reach
			if inside > 0.5*(iv[1]-iv[0]) {
				reach = math.Min(reach, 0.1*b.shellSize(x.S))
			}
			b.snapToLine(x.S, O, e, iv[0], iv[1], reach)
		}
		b.lines = append(b.lines, &lineJoint{A: A, B: B, O: O, e: e, tol: tol})
		b.joint(A, B, kind, O.add(e.scale((iv[0]+iv[1])/2)))
		joined = true
		break // one line of the pair: finishLines finds all its stretches
	}
	return joined
}

// finishLines finds the stretches of each joint line in both plates, as they are after every plate was brought to
// its lines.
func (b *sceneBuilder) finishLines() {
	var out []*lineJoint
	seen := map[*sobj]map[*sobj][]*lineJoint{}
	for _, J := range b.lines {
		// a line found twice (two sides of the same pair of plates in one plane)
		dup := false
		for _, K := range seen[J.A][J.B] {
			if math.Abs(math.Abs(J.e.dot(K.e))-1) < 1e-9 && J.O.sub(K.O).cross(K.e).norm() <= b.merge {
				dup = true
			}
		}
		if dup {
			continue
		}
		if seen[J.A] == nil {
			seen[J.A] = map[*sobj][]*lineJoint{}
		}
		seen[J.A][J.B] = append(seen[J.A][J.B], J)
		oA, dA := J.A.line2(J.O, J.e)
		oB, dB := J.B.line2(J.O, J.e)
		reach := 10 * b.merge
		for _, iv := range intersectIntervals(lineStretches(J.A.loops, oA, dA, reach, false), lineStretches(J.B.loops, oB, dB, reach, false)) {
			if iv[1]-iv[0] <= 2*J.tol {
				continue
			}
			K := *J
			K.l1, K.l2 = iv[0], iv[1]
			out = append(out, &K)
			J.A.joints, J.B.joints = append(J.A.joints, &K), append(J.B.joints, &K)
		}
	}
	b.lines = out
}

// station adds a point of a joint line; true when it is new.
func (J *lineJoint) station(l, eps float64) bool {
	i := sort.SearchFloat64s(J.stations, l-eps)
	if i < len(J.stations) && J.stations[i] <= l+eps {
		return false
	}
	J.stations = append(J.stations, 0)
	copy(J.stations[i+1:], J.stations[i:])
	J.stations[i] = l
	return true
}

// pseg is a segment of the mesh of a plate: a side of its outline, a joint line or a bar along it.
type pseg struct {
	a, b pvec
	line *lineJoint // a joint line: its points are its stations
	key  [4]int64   // own: where its splits are kept
	pts  []float64  // its points, from 0 (a) to 1 (b)
}

func (s *pseg) at(t float64) pvec { return lerp2(s.a, s.b, t) }

func (b *sceneBuilder) segKey(a, c pvec) [4]int64 {
	q := 100 * b.merge
	k := [4]int64{int64(math.Round(a[0] / q)), int64(math.Round(a[1] / q)), int64(math.Round(c[0] / q)), int64(math.Round(c[1] / q))}
	if k[2] < k[0] || k[2] == k[0] && k[3] < k[1] {
		k = [4]int64{k[2], k[3], k[0], k[1]}
	}
	return k
}

// segments are those of a plate: the joint lines and the bars along it, and the sides of its outline but where they
// run along one of them.
func (b *sceneBuilder) segments(S *sobj) []pseg {
	var inner []pseg
	for _, J := range S.joints {
		o, d := S.line2(J.O, J.e)
		inner = append(inner, pseg{a: add2(o, scale2(d, J.l1)), b: add2(o, scale2(d, J.l2)), line: J})
	}
	for _, st := range S.stiffeners {
		inner = append(inner, pseg{a: st.a, b: st.b, key: b.segKey(st.a, st.b)})
	}
	eps := 10 * b.merge
	segs := append([]pseg{}, inner...)
	for _, l := range S.loops {
		for i := range l {
			a, c := l[i], l[(i+1)%len(l)]
			L := len2(sub2(c, a))
			if L <= eps {
				continue
			}
			// the stretches of the side that no inner segment runs along
			keep := []interval{{0, 1}}
			for _, s := range inner {
				da, ta := segLine(s.a, a, c)
				db, tb := segLine(s.b, a, c)
				if da > eps || db > eps {
					continue
				}
				lo, hi := math.Min(ta, tb), math.Max(ta, tb)
				var next []interval
				for _, k := range keep {
					if hi <= k[0] || lo >= k[1] {
						next = append(next, k)
						continue
					}
					if lo > k[0] {
						next = append(next, interval{k[0], lo})
					}
					if hi < k[1] {
						next = append(next, interval{hi, k[1]})
					}
				}
				keep = next
			}
			for _, k := range keep {
				if (k[1]-k[0])*L > eps {
					p, q := lerp2(a, c, k[0]), lerp2(a, c, k[1])
					segs = append(segs, pseg{a: p, b: q, key: b.segKey(p, q)})
				}
			}
		}
	}
	return segs
}

// segLine is the distance of p to the line of a c, and its parameter along a c.
func segLine(p, a, c pvec) (float64, float64) {
	d := sub2(c, a)
	L := dot2(d, d)
	if L == 0 {
		return len2(sub2(p, a)), 0
	}
	t := dot2(sub2(p, a), d) / L
	return len2(sub2(p, lerp2(a, c, t))), t
}

// crossing is where two segments meet (their parameters), touching included.
func crossing(s, r *pseg, eps float64) (float64, float64, bool) {
	d, e := sub2(s.b, s.a), sub2(r.b, r.a)
	den := d[0]*e[1] - d[1]*e[0]
	Ld, Le := len2(d), len2(e)
	if Ld == 0 || Le == 0 {
		return 0, 0, false
	}
	if math.Abs(den) <= 1e-12*Ld*Le {
		// parallel: the ends of one on the other
		for _, x := range []struct {
			p pvec
			u float64
		}{{r.a, 0}, {r.b, 1}} {
			if dist, t := segDistance(x.p, s.a, s.b); dist <= eps {
				return t, x.u, true
			}
		}
		for _, x := range []struct {
			p pvec
			t float64
		}{{s.a, 0}, {s.b, 1}} {
			if dist, u := segDistance(x.p, r.a, r.b); dist <= eps {
				return x.t, u, true
			}
		}
		return 0, 0, false
	}
	w := sub2(r.a, s.a)
	t := (w[0]*e[1] - w[1]*e[0]) / den
	u := (w[0]*d[1] - w[1]*d[0]) / den
	et, eu := eps/Ld, eps/Le
	if t < -et || t > 1+et || u < -eu || u > 1+eu {
		return 0, 0, false
	}
	return math.Max(0, math.Min(1, t)), math.Max(0, math.Min(1, u)), true
}

// pvert is a point of the mesh of a plate; p3, that of a joint line, the same in both plates.
type pvert struct {
	uv   pvec
	p3   *vec3
	node int
}

const plateMaxRounds = 12

// psub is a piece of a segment between two of its vertices; t, its middle.
type psub struct {
	a, b int
	seg  int
	t    float64
}

// planPlate meshes a plate in its plane (its vertices and triangles, without nodes yet). It returns true when it
// added stations to its joint lines: the other plates of those lines must be meshed again.
func (b *sceneBuilder) planPlate(S *sobj) (bool, error) {
	eps := 10 * b.merge
	b.gradePlate(S)
	h := S.h
	size := func(p pvec) float64 { return h }
	if S.hAt != nil {
		size = S.hAt
	}
	area := 0.0
	for _, l := range S.loops {
		a := 0.0
		for i := range l {
			p, q := l[i], l[(i+1)%len(l)]
			a += p[0]*q[1] - q[0]*p[1]
		}
		area += a / 2
	}
	if n := math.Abs(area) / (0.866 * h * h); n > sceneMaxNodes {
		return false, fmt.Errorf("%s would have about %.0f nodes: at most %d (give a larger shellSize)", S.name, n, sceneMaxNodes)
	}
	changed := false
	if S.splits == nil {
		S.splits = map[[4]int64][]float64{}
	}
	for round := 0; ; round++ {
		segs := b.segments(S)
		for i := range segs {
			segs[i].pts = []float64{0, 1}
		}
		for i := range segs {
			for j := i + 1; j < len(segs); j++ {
				if t, u, ok := crossing(&segs[i], &segs[j], eps); ok {
					segs[i].pts = append(segs[i].pts, t)
					segs[j].pts = append(segs[j].pts, u)
				}
			}
			for _, p := range S.pins {
				if d, t := segDistance(p, segs[i].a, segs[i].b); d <= eps {
					segs[i].pts = append(segs[i].pts, t)
				}
			}
		}
		// the points of each segment: of a joint line, its stations (with those it needs here); of the others,
		// theirs and a division of side h between them
		for i := range segs {
			s := &segs[i]
			if J := s.line; J != nil {
				for _, t := range s.pts {
					if J.station(J.l1+t*(J.l2-J.l1), eps) {
						changed = true
					}
				}
				s.pts = s.pts[:0]
				for _, l := range J.stations {
					if l >= J.l1-eps && l <= J.l2+eps {
						s.pts = append(s.pts, (l-J.l1)/(J.l2-J.l1))
					}
				}
				continue
			}
			pts := uniqueSorted(append(s.pts, S.splits[s.key]...), eps/math.Max(len2(sub2(s.b, s.a)), eps))
			L := len2(sub2(s.b, s.a))
			var all []float64
			for k := 0; k+1 < len(pts); k++ {
				hs := math.Min(size(s.at(pts[k])), size(s.at(pts[k+1])))
				n := max(1, int(math.Ceil((pts[k+1]-pts[k])*L/hs-1e-9)))
				// between two nodes of a curved shell glued to it, none of its own (see resampleLoop)
				if n > 1 && (pts[k+1]-pts[k])*L <= 3*hs && S.gluedAt(s.at(pts[k]), eps) && S.gluedAt(s.at(pts[k+1]), eps) {
					n = 1
				}
				for m := 0; m < n; m++ {
					all = append(all, pts[k]+(pts[k+1]-pts[k])*float64(m)/float64(n))
				}
			}
			s.pts = append(all, 1)
		}
		// the vertices, once each
		reg := newReg2(eps)
		var uvs []pvec
		var verts []pvert
		vertex := func(p pvec, p3 *vec3) int {
			if i, ok := reg.find(uvs, p); ok {
				if p3 != nil && verts[i].p3 == nil {
					verts[i].p3 = p3
				}
				return i
			}
			uvs = append(uvs, p)
			verts = append(verts, pvert{uv: p, p3: p3, node: -1})
			reg.add(uvs, len(uvs)-1)
			return len(uvs) - 1
		}
		var subs []psub
		for i := range segs {
			s := &segs[i]
			prev := -1
			prevT := 0.0
			for _, t := range s.pts {
				var p3 *vec3
				if J := s.line; J != nil {
					x := J.O.add(J.e.scale(J.l1 + t*(J.l2-J.l1)))
					p3 = &x
				}
				v := vertex(s.at(t), p3)
				if prev >= 0 && v != prev {
					subs = append(subs, psub{prev, v, i, (prevT + t) / 2})
				}
				prev, prevT = v, t
			}
		}
		for i, p := range S.pins {
			var at *vec3
			if i < len(S.pin3) {
				at = S.pin3[i]
			}
			vertex(p, at)
		}
		// inside, a triangular lattice of side h away from the segments (out of the circles on them, which keeps them
		// sides of the triangulation) and from the points
		lo, hi := pvec{math.Inf(1), math.Inf(1)}, pvec{math.Inf(-1), math.Inf(-1)}
		for _, l := range S.loops {
			for _, p := range l {
				lo, hi = pvec{math.Min(lo[0], p[0]), math.Min(lo[1], p[1])}, pvec{math.Max(hi[0], p[0]), math.Max(hi[1], p[1])}
			}
		}
		ends := make([][2]int, len(subs))
		for i, sb := range subs {
			ends[i] = [2]int{sb.a, sb.b}
		}
		near := newSegIndex(uvs, ends, h)
		first := len(uvs)
		if S.hAt != nil {
			// graded: points spaced as the size asks, from the glued nodes inward
			// a first row of points inside, each in front of the middle of a side of the outline, at the height of an
			// equilateral triangle on it: the first row of triangles of the mesh, along it
			for _, p := range firstRow(S.loops, near) {
				vertex(p, nil)
			}
			for _, p := range gradedPoints(S.loops, size, append(append([]pvec{}, uvs...), S.pins...), near) {
				vertex(p, nil)
			}
		}
		dy := h * math.Sqrt(3) / 2
		for j := 0; S.hAt == nil; j++ {
			y := lo[1] + (float64(j)+0.5)*dy
			if y >= hi[1] {
				break
			}
			for i := 0; ; i++ {
				x := lo[0] + (float64(i)+0.25+0.5*float64(j%2))*h
				if x >= hi[0] {
					break
				}
				// a little off the lattice: no four points on a circle
				p := pvec{x + 1e-3*h*jitter(i, j, 0), y + 1e-3*h*jitter(i, j, 1)}
				if !insideLoops(S.loops, p) || near.closer(p, 0.55*h) {
					continue
				}
				far := true
				for _, q := range S.pins {
					if len2(sub2(p, q)) < 0.5*h {
						far = false
					}
				}
				if far {
					vertex(p, nil)
				}
			}
		}
		var tris [][3]int
		if S.hAt != nil {
			tris = smoothPlate(uvs, first, S.loops, size, near)
			for i := first; i < len(verts); i++ {
				verts[i].uv = uvs[i]
			}
		} else {
			tris = delaunay(uvs)
		}
		have := map[[2]int]bool{}
		for _, t := range tris {
			for k := 0; k < 3; k++ {
				a, c := t[k], t[(k+1)%3]
				have[[2]int{min(a, c), max(a, c)}] = true
			}
		}
		missing := false
		for _, sb := range subs {
			if have[[2]int{min(sb.a, sb.b), max(sb.a, sb.b)}] {
				continue
			}
			if len2(sub2(uvs[sb.a], uvs[sb.b])) < 1e-3*h {
				continue // too short to split again: left to the check of the mesh
			}
			missing = true
			s := &segs[sb.seg]
			if J := s.line; J != nil {
				if J.station(J.l1+sb.t*(J.l2-J.l1), eps) {
					changed = true
				}
			} else {
				S.splits[s.key] = append(S.splits[s.key], sb.t)
			}
		}
		if missing && round < plateMaxRounds {
			continue
		}
		if missing {
			b.warn("%s: its mesh does not follow some of its sides or joint lines exactly (give a smaller shellSize)", S.name)
		}
		S.verts = verts
		S.tris = S.tris[:0]
		for _, t := range tris {
			a, bb, c := uvs[t[0]], uvs[t[1]], uvs[t[2]]
			if orient2(a, bb, c) <= 1e-9*h*h {
				continue
			}
			if insideLoops(S.loops, pvec{(a[0] + bb[0] + c[0]) / 3, (a[1] + bb[1] + c[1]) / 3}) {
				S.tris = append(S.tris, t)
			}
		}
		return changed, nil
	}
}

func jitter(i, j, k int) float64 {
	x := uint32(i*73856093) ^ uint32(j*19349663) ^ uint32(k*83492791)
	x ^= x >> 13
	x *= 0x5bd1e995
	x ^= x >> 15
	return float64(x%2001)/1000 - 1
}

// segIndex finds whether a point is near a sub-segment (cells of side h).
type segIndex struct {
	pts   []pvec
	segs  [][2]int
	h     float64
	cells map[[2]int64][]int
}

func newSegIndex(pts []pvec, segs [][2]int, h float64) *segIndex {
	x := &segIndex{pts: pts, segs: segs, h: h, cells: map[[2]int64][]int{}}
	for i, s := range segs {
		a, c := pts[s[0]], pts[s[1]]
		lo := [2]int64{int64(math.Floor(math.Min(a[0], c[0]) / h)), int64(math.Floor(math.Min(a[1], c[1]) / h))}
		hi := [2]int64{int64(math.Floor(math.Max(a[0], c[0]) / h)), int64(math.Floor(math.Max(a[1], c[1]) / h))}
		for u := lo[0]; u <= hi[0]; u++ {
			for v := lo[1]; v <= hi[1]; v++ {
				x.cells[[2]int64{u, v}] = append(x.cells[[2]int64{u, v}], i)
			}
		}
	}
	return x
}

// closer: a sub-segment is nearer than r (r ≤ h) to p.
func (x *segIndex) closer(p pvec, r float64) bool {
	c := [2]int64{int64(math.Floor(p[0] / x.h)), int64(math.Floor(p[1] / x.h))}
	for du := int64(-1); du <= 1; du++ {
		for dv := int64(-1); dv <= 1; dv++ {
			for _, i := range x.cells[[2]int64{c[0] + du, c[1] + dv}] {
				if d, _ := segDistance(p, x.pts[x.segs[i][0]], x.pts[x.segs[i][1]]); d < r {
					return true
				}
			}
		}
	}
	return false
}

// meshPlates meshes every plate until their joint lines have the same stations in both, and then gives them nodes
// and elements.
func (b *sceneBuilder) meshPlates() error {
	for _, J := range b.lines {
		h := math.Min(J.A.h, J.B.h)
		n := max(1, int(math.Ceil((J.l2-J.l1)/h-1e-9)))
		for i := 0; i <= n; i++ {
			J.station(J.l1+float64(i)*(J.l2-J.l1)/float64(n), 10*b.merge)
		}
	}
	for it := 0; ; it++ {
		if it == sceneMaxIteration {
			return errors.New("the meshes of the plates joined along lines did not agree: give a shellSize")
		}
		changed := false
		for _, S := range b.objs {
			if S.role != "shell" || S.surface {
				continue
			}
			c, err := b.planPlate(S)
			if err != nil {
				return err
			}
			changed = changed || c
		}
		if !changed {
			break
		}
	}
	for _, S := range b.objs {
		if S.role != "shell" || S.surface {
			continue
		}
		for _, t := range S.tris {
			var n [3]int
			for k, v := range t {
				x := &S.verts[v]
				if x.node < 0 {
					p := S.point(x.uv[0], x.uv[1])
					if x.p3 != nil {
						p = *x.p3
					}
					x.node = b.node(p)
				}
				n[k] = x.node
			}
			b.element(S, "SHELL3D", n[0], n[1], n[2])
		}
		if len(S.elems) == 0 {
			b.warn("%s: its mesh has no elements (give a smaller shellSize)", S.name)
		}
	}
	return nil
}

// gluedAt tells whether p is a node of a curved shell glued to the plate.
func (S *sobj) gluedAt(p pvec, eps float64) bool {
	for i, q := range S.pins {
		if i < len(S.pinGlue) && S.pinGlue[i] && len2(sub2(q, p)) <= eps {
			return true
		}
	}
	return false
}
