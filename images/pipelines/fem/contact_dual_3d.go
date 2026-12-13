package fem

import (
	"cmp"
	"math"
	"slices"
)

// The contact by dual multipliers in 3D (contact_dual.go; A. Popp, M. Gitterle, M. W. Gee and W. A. Wall, IJNME 83
// (2010), after M. Puso and T. Laursen, CMAME 193 (2004)): each face of the slave is put on its own plane, the faces of
// the master near it are projected onto it along its normal and cut by it, and the polygons that they have in common
// are integrated by triangles. A face of 6 nodes is cut into 4 flat triangles for this, its shape functions those of the
// whole face (Popp et al. 2012).
//
// The exact derivatives: the integrals of a polygon are functions of the places on the plane of the vertices of the two
// faces, at most 16 numbers, about which they are differentiated as they are computed (pnum); then those of the places
// about the nodes: e·dx of each vertex and, as the plane turns with the face, −h·(e·dn) of a vertex at a height h over
// it. How the plane slides or turns on itself does not count: it does not change the integrals.

type dvec3 [3]dnum

func (a dvec3) add(b dvec3, dim int) (out dvec3) {
	for c := range dim {
		out[c] = a[c].add(b[c])
	}
	return out
}

func (a dvec3) sub(b dvec3, dim int) (out dvec3) {
	for c := range dim {
		out[c] = a[c].sub(b[c])
	}
	return out
}

// norm is the length of its values.
func (a dvec3) norm(dim int) float64 {
	sum := 0.0
	for c := range dim {
		sum += a[c].v * a[c].v
	}
	return math.Sqrt(sum)
}

func (a dvec3) scale(k dnum, dim int) (out dvec3) {
	for c := range dim {
		out[c] = a[c].mul(k)
	}
	return out
}

func (a dvec3) times(k float64, dim int) (out dvec3) {
	for c := range dim {
		out[c] = a[c].times(k)
	}
	return out
}

func (a dvec3) dot(b dvec3, dim int) (out dnum) {
	for c := range dim {
		out = out.add(a[c].mul(b[c]))
	}
	return out
}

// normal3 is the normal of a slave node in 3D: the mean of those of its faces there, by their area.
func (dn *dualNode) normal3(position func(n int) dvec3, tangent bool, size int, index map[int]int) dvec3 {
	var v vec3
	at := func(n int) vec3 { p := position(n); return vec3{p[0].v, p[1].v, p[2].v} }
	x := at(dn.node)
	var g [3][]float64
	if tangent {
		for c := range 3 {
			g[c] = make([]float64, size)
		}
	}
	// ∂(a × b)/∂a and ∂b, by the unit vectors
	turn := func(n int, b vec3, sign float64) {
		for j := range 3 {
			var e vec3
			e[j] = sign
			d := e.cross(b)
			for c := range 3 {
				g[c][3*index[n]+j] += d[c]
				g[c][3*index[dn.node]+j] -= d[c]
			}
		}
	}
	for _, f := range dn.fan {
		a, b := at(f[0]).sub(x), at(f[1]).sub(x)
		v = v.add(a.cross(b))
		if tangent {
			turn(f[0], b, 1)
			turn(f[1], a, -1)
		}
	}
	n := dvec3{{v[0], g[0]}, {v[1], g[1]}, {v[2], g[2]}}
	return n.scale(dconst(1).div(n.dot(n, 3).sqrt()), 3)
}

// pnum is a number with its derivatives about the places on the plane of the vertices of a face of the slave (0–7) and
// one of the master (8–15).
type pnum struct {
	v float64
	g [16]float64
}

// paste adds k·a.
func (to *pnum) paste(k float64, a *pnum) {
	to.v += k * a.v
	for i := range to.g {
		to.g[i] += k * a.g[i]
	}
}

// more adds a·b.
func (to *pnum) more(a, b *pnum) {
	to.v += a.v * b.v
	for i := range to.g {
		to.g[i] += a.v*b.g[i] + b.v*a.g[i]
	}
}

func (a *pnum) over(b *pnum) (out pnum) {
	out.v = a.v / b.v
	for i := range out.g {
		out.g[i] = (a.g[i] - out.v*b.g[i]) / b.v
	}
	return out
}

type ppoint [2]pnum

// turning is (b − a) × (p − a).
func turning(a, b, p *ppoint) (out pnum) {
	var ab, ap ppoint
	for c := range 2 {
		ab[c], ap[c] = b[c], p[c]
		ab[c].paste(-1, &a[c])
		ap[c].paste(-1, &a[c])
	}
	out.more(&ab[0], &ap[1])
	var other pnum
	other.more(&ab[1], &ap[0])
	out.paste(-1, &other)
	return out
}

// clip cuts a convex polygon by another, both counter-clockwise (Sutherland and Hodgman).
func clip(poly, by []ppoint) []ppoint {
	for i := range by {
		if len(poly) == 0 {
			return nil
		}
		a, b := &by[i], &by[(i+1)%len(by)]
		sides := make([]pnum, len(poly))
		for j := range poly {
			sides[j] = turning(a, b, &poly[j])
		}
		var out []ppoint
		for j := range poly {
			k := (j + 1) % len(poly)
			in, next := sides[j].v >= 0, sides[k].v >= 0
			if in {
				out = append(out, poly[j])
			}
			if in != next {
				down := sides[j]
				down.paste(-1, &sides[k])
				s := sides[j].over(&down)
				var p ppoint
				for c := range 2 {
					along := poly[k][c]
					along.paste(-1, &poly[j][c])
					p[c] = poly[j][c]
					p[c].more(&s, &along)
				}
				out = append(out, p)
			}
		}
		poly = out
	}
	return poly
}

// triFour is the rule of 6 points of a triangle, exact to degree 4 (D. A. Dunavant, 1985): its points by their areas.
var triFour = func() (out [6]struct {
	l [3]float64
	w float64
}) {
	for i, r := range [2][2]float64{{0.445948490915965, 0.223381589678011}, {0.091576213509771, 0.109951743655322}} {
		for j := range 3 {
			p := &out[3*i+j]
			p.l, p.w = [3]float64{r[0], r[0], r[0]}, r[1]
			p.l[j] = 1 - 2*r[0]
		}
	}
	return out
}()

// flatFace is a flat part of a face on the plane of the slave's.
type flatFace struct {
	f      *facet
	part   facetPart // its vertices, counter-clockwise on the plane
	p      []ppoint
	height [4]float64 // of its vertices over the plane
	area   pnum       // twice its area on the plane (a triangle's)
}

// areas are the area coordinates of a point in a triangle.
func (pl *flatFace) areas(p *ppoint) (l [3]pnum) {
	for i := range 3 {
		t := turning(&pl.p[(i+1)%3], &pl.p[(i+2)%3], p)
		l[i] = t.over(&pl.area)
	}
	return l
}

// natural finds the natural point of a point on a quadrilateral: with the values, and one more step of Newton gives its
// derivatives. ok is false if it is not found.
func (pl *flatFace) natural(p *ppoint) (xi [2]pnum, ok bool) {
	var a, b float64
	var inv [2][2]float64
	corner := func(i int) (float64, float64) { c := quadXi[pl.part[i]]; return c[0], c[1] }
	for it := range 30 {
		var r [2]float64
		var j [2][2]float64
		for c := range 2 {
			r[c] = p[c].v
		}
		for i := range 4 {
			s, t := corner(i)
			n, ds, dt := (1+s*a)*(1+t*b)/4, s*(1+t*b)/4, t*(1+s*a)/4
			for c := range 2 {
				r[c] -= n * pl.p[i][c].v
				j[c][0] += ds * pl.p[i][c].v
				j[c][1] += dt * pl.p[i][c].v
			}
		}
		det := j[0][0]*j[1][1] - j[0][1]*j[1][0]
		inv = [2][2]float64{{j[1][1] / det, -j[0][1] / det}, {-j[1][0] / det, j[0][0] / det}}
		da, db := inv[0][0]*r[0]+inv[0][1]*r[1], inv[1][0]*r[0]+inv[1][1]*r[1]
		a, b = a+da, b+db
		if math.IsNaN(a) || math.IsNaN(b) || math.Abs(a)+math.Abs(b) > 100 || it == 29 {
			return xi, false
		}
		if math.Abs(da)+math.Abs(db) < 1e-14 {
			break
		}
	}
	var r ppoint
	for c := range 2 {
		r[c].paste(1, &p[c])
	}
	for i := range 4 {
		s, t := corner(i)
		for c := range 2 {
			r[c].paste(-(1+s*a)*(1+t*b)/4, &pl.p[i][c])
		}
	}
	xi[0].v, xi[1].v = a, b
	for k := range 2 {
		r[k].v = 0
	}
	for k := range 2 {
		xi[k].paste(inv[k][0], &r[0])
		xi[k].paste(inv[k][1], &r[1])
	}
	return xi, true
}

// functions gives the functions B (or N) of the whole face at a point of it: from its area coordinates in it,
// or its natural point in a quadrilateral.
func (pl *flatFace) functions(l *[3]pnum, xi *[2]pnum, bernstein bool, out *[6]pnum) {
	*out = [6]pnum{}
	switch len(pl.f.nodes) {
	case 4:
		for i := range 4 {
			c := quadXi[i]
			var a, b pnum
			a.paste(c[0]/2, &xi[0])
			b.paste(c[1]/2, &xi[1])
			a.v, b.v = a.v+0.5, b.v+0.5
			out[i].more(&a, &b)
		}
	case 3:
		for i, a := range pl.part {
			out[a] = l[i]
		}
	case 6:
		// the area coordinates in the whole face: each vertex of the flat part is a corner or the middle of a side
		var w [3]pnum
		for i, a := range pl.part {
			if a < 3 {
				w[a].paste(1, &l[i])
				continue
			}
			for _, e := range tr6Ends[a-3] {
				w[e].paste(0.5, &l[i])
			}
		}
		for i := range 3 {
			out[i].more(&w[i], &w[i])
		}
		for i, e := range tr6Ends {
			out[3+i].more(&w[e[0]], &w[e[1]])
			m := out[3+i]
			out[3+i].paste(1, &m) // 2·La·Lb
			if bernstein {
				continue
			}
			m = out[3+i]
			out[3+i].paste(1, &m) // 4·La·Lb
			out[e[0]].paste(-0.5, &m)
			out[e[1]].paste(-0.5, &m)
		}
	}
}

// plane is that of a flat part of a face of the slave: its origin, its axes, the cross product that gives its normal.
type facePlane struct {
	o, e1, e2, n vec3
	long         float64 // of the cross product: twice the area
	x            []vec3  // the vertices
	nodes        []int
}

func (dc *dualContact) planeOf(f *facet, part facetPart) (pl facePlane, turned facetPart) {
	turned = slices.Clone(part)
	if f.sign < 0 {
		slices.Reverse(turned)
	}
	pl.nodes = turned.of(f)
	for _, n := range pl.nodes {
		x, _ := dc.x(n)
		pl.x = append(pl.x, x)
		pl.o = pl.o.add(x.scale(1 / float64(len(part))))
	}
	a, b := pl.sides()
	c := a.cross(b)
	pl.long = c.norm()
	pl.n = c.scale(1 / pl.long)
	pl.e1 = a.scale(1 / a.norm())
	pl.e2 = pl.n.cross(pl.e1)
	return pl, turned
}

// sides are the two whose cross product gives the normal: two sides of a triangle, the diagonals of a quadrilateral.
func (pl *facePlane) sides() (a, b vec3) {
	if len(pl.x) == 3 {
		return pl.x[1].sub(pl.x[0]), pl.x[2].sub(pl.x[0])
	}
	return pl.x[2].sub(pl.x[0]), pl.x[3].sub(pl.x[1])
}

// put puts a vertex on the plane, its derivatives about the places from at.
func (pl *facePlane) put(x vec3, at int) (p ppoint, height float64) {
	r := x.sub(pl.o)
	p[0].v, p[1].v = r.dot(pl.e1), r.dot(pl.e2)
	p[0].g[at], p[1].g[at+1] = 1, 1
	return p, r.dot(pl.n)
}

// spread adds the derivatives about the places on the plane as those about the nodes, 3 each.
func (pl *facePlane) spread(x *pnum, master *flatFace, index map[int]int, to []float64, slave *flatFace) {
	var tilt vec3
	one := func(q int, n int, h float64) {
		v := pl.e1.scale(x.g[q]).add(pl.e2.scale(x.g[q+1]))
		at := 3 * index[n]
		for c := range 3 {
			to[at+c] += v[c]
		}
		tilt = tilt.add(v.scale(h))
	}
	for i, n := range pl.nodes {
		one(2*i, n, slave.height[i])
	}
	if master != nil {
		for i, a := range master.part {
			one(8+2*i, master.f.nodes[a], master.height[i])
		}
	}
	// −tilt·dn, dn = (I − n·nᵀ)·dc/|c| (tilt is on the plane), c = a × b
	tilt = tilt.scale(-1 / pl.long)
	a, b := pl.sides()
	da, db := b.cross(tilt), tilt.cross(a)
	ends := [4]int{1, 0, 2, 0}
	if len(pl.x) == 4 {
		ends = [4]int{2, 0, 3, 1}
	}
	for c := range 3 {
		to[3*index[pl.nodes[ends[0]]]+c] += da[c]
		to[3*index[pl.nodes[ends[1]]]+c] -= da[c]
		to[3*index[pl.nodes[ends[2]]]+c] += db[c]
		to[3*index[pl.nodes[ends[3]]]+c] -= db[c]
	}
}

// inside tells whether a point is inside a convex polygon.
func inside(poly []ppoint, x, y float64) bool {
	for i := range poly {
		a, b := &poly[i], &poly[(i+1)%len(poly)]
		if (b[0].v-a[0].v)*(y-a[1].v)-(b[1].v-a[1].v)*(x-a[0].v) <= 0 {
			return false
		}
	}
	return true
}

// integrate3 computes a face of the slave of a pair; masters are the faces of the master that may be near.
func (dc *dualContact) integrate3(pair *contactPair, slave int, masters []int, tangent bool) *dualPart {
	f := &pair.slave[slave]
	out := &dualPart{slaves: f.nodes}
	index := map[int]int{}
	use := func(n int) {
		if _, ok := index[n]; !ok {
			index[n] = len(out.nodes)
			out.nodes = append(out.nodes, n)
		}
	}
	for _, n := range f.nodes {
		use(n)
	}
	type segment struct {
		plane  *facePlane
		slave  *flatFace
		master *flatFace
		poly   []ppoint
		gap    float64
	}
	var all []segment
	full := dnum{}
	type piece struct {
		plane *facePlane
		own   *flatFace
	}
	var pieces []piece
	for _, part := range f.parts() {
		pl, turned := dc.planeOf(f, part)
		own := &flatFace{f: f, part: turned}
		for i, x := range pl.x {
			p, h := pl.put(x, 2*i)
			own.p, own.height[i] = append(own.p, p), h
		}
		own.area = turning(&own.p[0], &own.p[1], &own.p[2])
		pieces = append(pieces, piece{&pl, own})
		full.v += pl.long / 2
		var segs []segment
		for _, j := range masters {
			mf := &pair.master[j]
			for _, mp := range mf.parts() {
				pm := &flatFace{f: mf, part: slices.Clone(mp)}
				sum := 0.0
				for i, a := range mp {
					x, _ := dc.x(mf.nodes[a])
					p, h := pl.put(x, 8+2*i)
					pm.p, pm.height[i] = append(pm.p, p), h
				}
				for i := range pm.p {
					a, b := &pm.p[i], &pm.p[(i+1)%len(pm.p)]
					sum += a[0].v*b[1].v - a[1].v*b[0].v
				}
				x0, _ := dc.x(mf.nodes[mp[0]])
				x1, _ := dc.x(mf.nodes[mp[1]])
				x2, _ := dc.x(mf.nodes[mp[2]])
				steep := math.Abs(sum) < dualFacing*x1.sub(x0).cross(x2.sub(x0)).norm()
				if steep || sum > 0 && !mf.shell { // it does not face the slave
					continue
				}
				if sum < 0 { // it is seen from behind: the other way round
					slices.Reverse(pm.part)
					slices.Reverse(pm.p)
					for i, j := 0, len(mp)-1; i < j; i, j = i+1, j-1 {
						pm.height[i], pm.height[j] = pm.height[j], pm.height[i]
					}
					for i := range pm.p { // their derivatives are about their new places
						for c := range 2 {
							pm.p[i][c].g = [16]float64{}
							pm.p[i][c].g[8+2*i+c] = 1
						}
					}
				}
				pm.area = turning(&pm.p[0], &pm.p[1], &pm.p[2])
				poly := clip(pm.p, own.p)
				if len(poly) < 3 {
					continue
				}
				var cx, cy, area float64
				for i := range poly {
					cx, cy = cx+poly[i][0].v/float64(len(poly)), cy+poly[i][1].v/float64(len(poly))
					a, b := &poly[i], &poly[(i+1)%len(poly)]
					area += (a[0].v*b[1].v - a[1].v*b[0].v) / 2
				}
				if area < 1e-12*pl.long {
					continue
				}
				// how far the master is there
				c := ppoint{{v: cx}, {v: cy}}
				gap := 0.0
				if len(pm.p) == 3 {
					for i, l := range pm.areas(&c) {
						gap += l.v * pm.height[i]
					}
				} else {
					for _, h := range pm.height {
						gap += h / 4
					}
				}
				off := 0.0
				if f.shell {
					off += f.t / 2
				}
				if mf.shell {
					off += mf.t / 2
				}
				if dc.far(pair, slave, j, gap-off) {
					continue
				}
				segs = append(segs, segment{&pl, own, pm, poly, math.Abs(gap - off)})
			}
		}
		// where two faces of the master are before the same point (an edge, a thin body), the nearest
		slices.SortStableFunc(segs, func(a, b segment) int { return cmp.Compare(a.gap, b.gap) })
	next:
		for i, s := range segs {
			var cx, cy float64
			for j := range s.poly {
				cx, cy = cx+s.poly[j][0].v/float64(len(s.poly)), cy+s.poly[j][1].v/float64(len(s.poly))
			}
			for _, o := range segs[:i] {
				if inside(o.poly, cx, cy) {
					continue next
				}
			}
			for _, n := range s.master.f.nodes {
				use(n)
			}
			all = append(all, s)
		}
	}
	if len(all) == 0 {
		return nil
	}
	ns, size := len(f.nodes), 3*len(out.nodes)
	sums := newDualSums(ns)
	covered := dnum{}
	if tangent {
		full.g, covered.g = make([]float64, size), make([]float64, size)
		for i := range ns {
			sums.d[i].g, sums.off[i].g = make([]float64, size), make([]float64, size)
			for j := range ns {
				sums.me[i][j].g = make([]float64, size)
			}
		}
		for _, p := range pieces { // |c|/2, of the plane as it is: n·dc/2
			a, b := p.plane.sides()
			half := p.plane.n.scale(0.5)
			da, db := b.cross(half), half.cross(a)
			ends := [4]int{1, 0, 2, 0}
			if len(p.plane.x) == 4 {
				ends = [4]int{2, 0, 3, 1}
			}
			for c := range 3 {
				full.g[3*index[p.plane.nodes[ends[0]]]+c] += da[c]
				full.g[3*index[p.plane.nodes[ends[1]]]+c] -= da[c]
				full.g[3*index[p.plane.nodes[ends[2]]]+c] += db[c]
				full.g[3*index[p.plane.nodes[ends[3]]]+c] -= db[c]
			}
		}
	}
	for _, s := range all {
		var area pnum
		var d [6]pnum
		var me [6][6]pnum
		var r [6][6]pnum
		nm := len(s.master.f.nodes)
		// the area coordinates go straight between the corners of the polygon
		ls, lm := make([][3]pnum, len(s.poly)), make([][3]pnum, len(s.poly))
		for i := range s.poly {
			if len(s.slave.p) == 3 {
				ls[i] = s.slave.areas(&s.poly[i])
			}
			if len(s.master.p) == 3 {
				lm[i] = s.master.areas(&s.poly[i])
			}
		}
		for t := 1; t+1 < len(s.poly); t++ {
			corners := [3]int{0, t, t + 1}
			twice := turning(&s.poly[0], &s.poly[t], &s.poly[t+1])
			area.paste(0.5, &twice)
			for _, q := range triFour {
				var p ppoint
				var l1, l2 [3]pnum
				var xi1, xi2 [2]pnum
				for i, c := range corners {
					for e := range 2 {
						p[e].paste(q.l[i], &s.poly[c][e])
					}
					for e := range 3 {
						l1[e].paste(q.l[i], &ls[c][e])
						l2[e].paste(q.l[i], &lm[c][e])
					}
				}
				ok1, ok2 := true, true
				if len(s.slave.p) == 4 {
					xi1, ok1 = s.slave.natural(&p)
				}
				if len(s.master.p) == 4 {
					xi2, ok2 = s.master.natural(&p)
				}
				if !ok1 || !ok2 {
					continue // a quadrilateral folded on itself
				}
				var b, n [6]pnum
				s.slave.functions(&l1, &xi1, true, &b)
				s.master.functions(&l2, &xi2, false, &n)
				for i := range ns {
					var wb pnum
					wb.more(&twice, &b[i])
					d[i].paste(q.w/2, &wb)
					var half pnum
					half.paste(q.w/2, &wb)
					for j := i; j < ns; j++ {
						me[i][j].more(&half, &b[j])
					}
					for j := range nm {
						r[i][j].more(&half, &n[j])
					}
				}
			}
		}
		add := func(to *dnum, x *pnum) {
			to.v += x.v
			if tangent {
				if to.g == nil {
					to.g = make([]float64, size)
				}
				s.plane.spread(x, s.master, index, to.g, s.slave)
			}
		}
		off := 0.0
		if f.shell {
			off += f.t / 2
		}
		if s.master.f.shell {
			off += s.master.f.t / 2
		}
		add(&covered, &area)
		for i := range ns {
			add(&sums.d[i], &d[i])
			if off > 0 {
				var o pnum
				o.paste(off, &d[i])
				add(&sums.off[i], &o)
			}
			for j := i; j < ns; j++ {
				add(&sums.me[i][j], &me[i][j])
			}
			for j, k := range s.master.f.nodes {
				if sums.r[k] == nil {
					sums.r[k] = make([]dnum, ns)
				}
				add(&sums.r[k][i], &r[i][j])
			}
		}
	}
	for i := range ns {
		for j := range i {
			sums.me[i][j] = sums.me[j][i]
		}
	}
	sums.part = covered.div(full)
	if sums.part.v < 1e-8 || !out.combine(f, sums, true, tangent, 3) {
		return nil
	}
	return out
}
