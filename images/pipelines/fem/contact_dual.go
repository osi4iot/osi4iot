package fem

import (
	"cmp"
	"math"
	"slices"
)

// Contact by dual Lagrange multipliers with friction and large sliding, in 2D (contacts[].method "dual"; fem/FORMAT.md
// §5.1e): M. Gitterle, "A dual mortar formulation for finite deformation frictional contact problems" (TU München,
// 2012), ch. 4; A. Popp, M. W. Gee and W. A. Wall, IJNME 79 (2009); M. Gitterle et al., IJNME 84 (2010). Without a
// penalty: the nodes in contact neither go through the master nor, sticking, slip at all.
//
// Each slave node j has a multiplier λⱼ (the traction of the master on it, two components), interpolated by the dual
// functions Φ of its sides. In the shape now, over the part of the slave that meets the master, cut into the segments
// where one side of the slave meets one of the master (so that the integrals change smoothly as they slide),
//
//	Dⱼ = ∫Φⱼ·Nⱼ = ∫Nⱼ,  Mⱼₖ = ∫Φⱼ·Nₖ,  cⱼₖ = Mⱼₖ/Dⱼ,
//	Gⱼ = nⱼ·(Σₖ cⱼₖ·yₖ − xⱼ),  sⱼ = τⱼ·(Δxⱼ − Σₖ cⱼₖ·Δyₖ),
//
// the gap and the slip since the last state reached. With λ = −p·n + t·τ the conditions of contact and of Coulomb are
// the equations λ = λ̂ of the projection of the augmented traction (P. Alart and A. Curnier, CMAME 92 (1991); it is the
// primal–dual active set of S. Hüeber and B. Wohlmuth),
//
//	p̂ = max(0, p − c·G),  t̂ = t − c·s cut to ±μ·p̂,  λ̂ = −p̂·n + t̂·τ,
//
// whose solution does not depend on c: G = 0 in contact, p = 0 out of it, s = 0 sticking, |t| = μ·p slipping. λ̂ is the
// traction of the forces of the contact, D·λ̂ on the slave node and −M·λ̂ on the master's. The equations of the
// multipliers, D·(λ̂ − λ) = 0, go after those of the displacements and Newton solves them together (semi-smooth: each
// node by the case it is in), with the exact tangent: the normals, the segments, the projections and the dual functions
// are differentiated as they are computed (dnum, forward automatic differentiation).

// dnum is a number with its derivatives with respect to the unknowns of a piece of the contact (nil: a constant).
type dnum struct {
	v float64
	g []float64
}

func dconst(v float64) dnum { return dnum{v: v} }

// dlin is a·x + b·y with its value given.
func dlin(v, a float64, x []float64, b float64, y []float64) dnum {
	if x == nil && y == nil {
		return dnum{v: v}
	}
	g := make([]float64, max(len(x), len(y)))
	for i, d := range x {
		g[i] = a * d
	}
	for i, d := range y {
		g[i] += b * d
	}
	return dnum{v, g}
}

func (a dnum) add(b dnum) dnum      { return dlin(a.v+b.v, 1, a.g, 1, b.g) }
func (a dnum) sub(b dnum) dnum      { return dlin(a.v-b.v, 1, a.g, -1, b.g) }
func (a dnum) mul(b dnum) dnum      { return dlin(a.v*b.v, b.v, a.g, a.v, b.g) }
func (a dnum) div(b dnum) dnum      { return dlin(a.v/b.v, 1/b.v, a.g, -a.v/(b.v*b.v), b.g) }
func (a dnum) times(k float64) dnum { return dlin(a.v*k, k, a.g, 0, nil) }
func (a dnum) sqrt() dnum           { r := math.Sqrt(a.v); return dlin(r, 0.5/r, a.g, 0, nil) }

type dvec [2]dnum

func (a dvec) add(b dvec) dvec      { return dvec{a[0].add(b[0]), a[1].add(b[1])} }
func (a dvec) sub(b dvec) dvec      { return dvec{a[0].sub(b[0]), a[1].sub(b[1])} }
func (a dvec) scale(k dnum) dvec    { return dvec{a[0].mul(k), a[1].mul(k)} }
func (a dvec) dot(b dvec) dnum      { return a[0].mul(b[0]).add(a[1].mul(b[1])) }
func (a dvec) cross(b dvec) dnum    { return a[0].mul(b[1]).sub(a[1].mul(b[0])) }
func (a dvec) unit() dvec           { l := a.dot(a).sqrt(); return dvec{a[0].div(l), a[1].div(l)} }
func (a dvec) outward() dvec        { return dvec{a[1], a[0].times(-1)} } // of a side that goes along a
func (a dvec) times(k float64) dvec { return dvec{a[0].times(k), a[1].times(k)} }

// dualNode is a slave node: its neighbours along the surface (−1: none) and its multiplier.
type dualNode struct {
	pair       *contactPair
	node       int
	prev, next int
	full       float64 // ∫N over all its sides, in the shape given
	lam        [2]float64
	// the last evaluation
	d, p, gap     float64
	on, slip, out bool    // in contact, slipping, out of reach of the master
	side          float64 // where it slips towards
	lh            [2]float64
	n             [2]float64
	nodes         []int     // the nodes it couples, itself the first
	w             []float64 // the weights of the force on each: D, −M
}

// dualContact is the contact by dual multipliers of a nonlinear static analysis.
type dualContact struct {
	m     *Model
	at    int // the equation of the first multiplier
	nodes []*dualNode
	of    map[*contactPair]map[int]*dualNode
	f     []float64 // the residual of the multipliers, D·(λ̂ − λ)
	// the tangent of each node: ∂fint/∂(x, λ) and −∂F/∂(x, λ), on the displacements of its nodes then (kn: a line search
	// may have moved the contact since) and its multiplier
	k  [][]float64
	kn [][]int
	x  func(n int) ([2]float64, [2]float64) // where a node is now, and was in the last state reached
}

// newDualContact gathers the slave nodes of the pairs by dual multipliers (nil: there are none).
func newDualContact(m *Model, at int) *dualContact {
	dc := &dualContact{m: m, at: at, of: map[*contactPair]map[int]*dualNode{}}
	for _, pair := range m.contacts {
		if !pair.dual() {
			continue
		}
		of := map[int]*dualNode{}
		get := func(n int) *dualNode {
			if of[n] == nil {
				of[n] = &dualNode{pair: pair, node: n, prev: -1, next: -1}
				dc.nodes = append(dc.nodes, of[n])
			}
			return of[n]
		}
		for _, f := range pair.slave {
			a, b := get(f.nodes[0]), get(f.nodes[1])
			a.next, b.prev = b.node, a.node
			half := m.Nodes[a.node].sub(m.Nodes[b.node]).norm() * f.t / 2
			a.full, b.full = a.full+half, b.full+half
		}
		dc.of[pair] = of
	}
	if len(dc.nodes) == 0 {
		return nil
	}
	dc.f, dc.k, dc.kn = make([]float64, 2*len(dc.nodes)), make([][]float64, len(dc.nodes)), make([][]int, len(dc.nodes))
	return dc
}

// dualSide is what a side of the slave gives to its two nodes: D, M (by master node) and the nodes its derivatives are
// about (two unknowns each).
type dualSide struct {
	nodes   []int
	d       [2]dnum
	m       [2]map[int]dnum
	n       [2]dvec // the normals of its nodes
	nothing bool
}

var dualGauss = [4][2]float64{{-0.8611363115940526, 0.34785484513745385}, {-0.33998104358485626, 0.6521451548625461},
	{0.33998104358485626, 0.6521451548625461}, {0.8611363115940526, 0.34785484513745385}}

// normalAt is the normal of a slave node: that of the chord between its neighbours.
func (dn *dualNode) normalAt(x func(n int) dvec) dvec {
	a, b := dn.node, dn.node
	if dn.prev >= 0 {
		a = dn.prev
	}
	if dn.next >= 0 {
		b = dn.next
	}
	return x(b).sub(x(a)).outward().unit()
}

// integrate computes a side of the slave of a pair; masters are the sides of the master that may be near.
func (dc *dualContact) integrate(pair *contactPair, f *facet, masters []int, tangent bool) *dualSide {
	a, b := dc.of[pair][f.nodes[0]], dc.of[pair][f.nodes[1]]
	out := &dualSide{m: [2]map[int]dnum{{}, {}}}
	index := map[int]int{}
	use := func(n int) {
		if _, ok := index[n]; !ok && n >= 0 {
			index[n] = len(out.nodes)
			out.nodes = append(out.nodes, n)
		}
	}
	for _, n := range []int{a.node, b.node, a.prev, b.next} {
		use(n)
	}
	for _, i := range masters {
		use(pair.master[i].nodes[0])
		use(pair.master[i].nodes[1])
	}
	at := func(n int) dvec {
		x, _ := dc.x(n)
		v := dvec{dconst(x[0]), dconst(x[1])}
		if tangent {
			for c := range 2 {
				v[c].g = make([]float64, 2*len(out.nodes))
				v[c].g[2*index[n]+c] = 1
			}
		}
		return v
	}
	xa, xb := at(a.node), at(b.node)
	na, nb := a.normalAt(at), b.normalAt(at)
	out.n = [2]dvec{na, nb}
	long := xb.sub(xa)
	jac := long.dot(long).sqrt().times(f.t / 2)
	shape := func(xi dnum) (dnum, dnum) {
		return dconst(0.5).sub(xi.times(0.5)), dconst(0.5).add(xi.times(0.5))
	}
	point := func(xi dnum) (dvec, dvec) {
		n1, n2 := shape(xi)
		return xa.scale(n1).add(xb.scale(n2)), na.scale(n1).add(nb.scale(n2))
	}
	// where a point of the master falls on the side, along the normal there: cross(y − x(ξ), n(ξ)) = 0. Found with
	// the values, and one more step of Newton gives its derivatives
	plain := func(v dvec) dvec { return dvec{dconst(v[0].v), dconst(v[1].v)} }
	pa, pb, qa, qb := plain(xa), plain(xb), plain(na), plain(nb)
	foot := func(y dvec) dnum {
		yv := plain(y)
		t := pb.sub(pa)
		xi := 2*yv.sub(pa).dot(t).v/t.dot(t).v - 1
		value := func(xi float64) (float64, float64) {
			x := pa.times((1 - xi) / 2).add(pb.times((1 + xi) / 2))
			n := qa.times((1 - xi) / 2).add(qb.times((1 + xi) / 2))
			r := yv.sub(x)
			return r.cross(n).v, r.cross(qb.sub(qa).times(0.5)).v - t.times(0.5).cross(n).v
		}
		guess := xi
		for range 30 {
			v, d := value(xi)
			step := v / d
			xi -= step
			if math.Abs(step) < 1e-15*(1+math.Abs(xi)) {
				break
			}
		}
		if v, d := value(xi); math.IsNaN(xi) || math.Abs(v) > 1e-9*math.Abs(d) || math.Abs(xi) > 1 {
			if math.Abs(guess) < 1 && !(math.Abs(xi) < 3) {
				return dconst(math.Copysign(2, guess))
			}
			return dconst(xi)
		}
		if !tangent {
			return dconst(xi)
		}
		_, d := value(xi)
		x, n := point(dconst(xi))
		return dconst(xi).sub(y.sub(x).cross(n).times(1 / d))
	}
	type segment struct {
		y1, y2 dvec
		k1, k2 int
		lo, hi dnum
		off    float64
	}
	var segs []segment
	for _, i := range masters {
		mf := &pair.master[i]
		y1, y2 := at(mf.nodes[0]), at(mf.nodes[1])
		lo, hi := foot(y2), foot(y1) // the master goes the other way
		if math.IsNaN(lo.v) || math.IsNaN(hi.v) {
			continue
		}
		if lo.v < -1 {
			lo = dconst(-1)
		}
		if hi.v > 1 {
			hi = dconst(1)
		}
		if hi.v-lo.v < 1e-12 {
			continue
		}
		x, n := point(dconst((lo.v + hi.v) / 2))
		n = n.unit()
		t := y2.sub(y1)
		if t.outward().dot(n).v >= 0 {
			continue // it does not face the slave
		}
		s := x.sub(y1).cross(n).v / t.cross(n).v
		gap := y1.add(t.times(s)).sub(x).dot(n).v
		if math.Abs(gap) > pair.search {
			continue
		}
		segs = append(segs, segment{y1, y2, mf.nodes[0], mf.nodes[1], lo, hi, math.Abs(gap)})
	}
	// where two sides of the master are before the same point (a corner, a thin body), the nearest
	slices.SortStableFunc(segs, func(a, b segment) int { return cmp.Compare(a.off, b.off) })
	covered := 0.0
	var me [2][2]dnum
	var mm [2]map[int]dnum
	mm[0], mm[1] = map[int]dnum{}, map[int]dnum{}
next:
	for i, s := range segs {
		mid := (s.lo.v + s.hi.v) / 2
		for _, o := range segs[:i] {
			if mid > o.lo.v && mid < o.hi.v {
				continue next
			}
		}
		covered += (s.hi.v - s.lo.v) / 2
		half := s.hi.sub(s.lo).times(0.5)
		center := s.hi.add(s.lo).times(0.5)
		t := s.y2.sub(s.y1)
		for _, q := range dualGauss {
			xi := center.add(half.times(q[0]))
			w := half.mul(jac).times(q[1])
			n1, n2 := shape(xi)
			x, n := point(xi)
			e := x.sub(s.y1).cross(n).div(t.cross(n))
			for i, ni := range [2]dnum{n1, n2} {
				wi := w.mul(ni)
				out.d[i] = out.d[i].add(wi)
				me[i][0], me[i][1] = me[i][0].add(wi.mul(n1)), me[i][1].add(wi.mul(n2))
				m2 := wi.mul(e)
				mm[i][s.k1] = mm[i][s.k1].add(wi.sub(m2))
				mm[i][s.k2] = mm[i][s.k2].add(m2)
			}
		}
	}
	if covered < 1e-3 {
		out.nothing = true
		return out
	}
	// the dual functions Φ = A·N of the part covered, A = diag(D)·Me⁻¹, so that ∫Φᵢ·Nⱼ = δᵢⱼ·Dᵢ there
	det := me[0][0].mul(me[1][1]).sub(me[0][1].mul(me[1][0]))
	for i := range 2 {
		o := 1 - i
		own, other := me[o][o].mul(out.d[i]).div(det), me[0][1].mul(out.d[i]).div(det).times(-1)
		for k := range mm[0] {
			out.m[i][k] = own.mul(mm[i][k]).add(other.mul(mm[o][k]))
		}
	}
	return out
}

// evaluate finds the contact for the displacements and multipliers now, with its tangent if asked.
func (dc *dualContact) evaluate(u, uc []float64, tangent bool) {
	m := dc.m
	dc.x = func(n int) (now, was [2]float64) {
		for c := range 2 {
			now[c], was[c] = m.Nodes[n][c]+u[6*n+c], m.Nodes[n][c]+uc[6*n+c]
		}
		return now, was
	}
	type part struct {
		side *dualSide
		i    int
	}
	parts := map[*dualNode][]part{}
	for _, pair := range m.contacts {
		if !pair.dual() {
			continue
		}
		// the sides of the master near each side of the slave: those whose boxes, grown by the search, meet
		box := func(f *facet, by float64) (lo, hi [2]float64) {
			p, _ := dc.x(f.nodes[0])
			q, _ := dc.x(f.nodes[1])
			for c := range 2 {
				lo[c], hi[c] = math.Min(p[c], q[c])-by, math.Max(p[c], q[c])+by
			}
			return lo, hi
		}
		for i := range pair.slave {
			f := &pair.slave[i]
			lo, hi := box(f, 1.5*pair.search)
			var near []int
			for j := range pair.master {
				l, h := box(&pair.master[j], 0)
				if l[0] <= hi[0] && h[0] >= lo[0] && l[1] <= hi[1] && h[1] >= lo[1] {
					near = append(near, j)
				}
			}
			side := dc.integrate(pair, f, near, tangent)
			for e, n := range f.nodes {
				dn := dc.of[pair][n]
				if !side.nothing {
					parts[dn] = append(parts[dn], part{side, e})
				}
			}
		}
	}
	for i, dn := range dc.nodes {
		ps := parts[dn]
		sum := 0.0
		for _, p := range ps {
			sum += p.side.d[p.i].v
		}
		if sum < 1e-3*dn.full { // no master before it: λ = 0
			dn.out, dn.on, dn.slip, dn.d, dn.p, dn.gap, dn.lh = true, false, false, 0, 0, 0, [2]float64{}
			dn.nodes, dn.w = append(dn.nodes[:0], dn.node), append(dn.w[:0], 0)
			for c := range 2 {
				dc.f[2*i+c] = -dn.full * dn.lam[c]
			}
			if tangent {
				k := make([]float64, 16)
				k[2*4+2], k[3*4+3] = dn.full, dn.full
				dc.k[i], dc.kn[i] = k, []int{dn.node}
			}
			continue
		}
		dn.out = false
		dc.node(i, dn, func(yield func(*dualSide, int)) {
			for _, p := range ps {
				yield(p.side, p.i)
			}
		}, tangent)
	}
}

// node gives the conditions and the forces of a slave node from its sides.
func (dc *dualContact) node(i int, dn *dualNode, sides func(yield func(*dualSide, int)), tangent bool) {
	pair := dn.pair
	nodes := append(dn.nodes[:0], dn.node)
	index := map[int]int{dn.node: 0}
	sides(func(s *dualSide, _ int) {
		for _, n := range s.nodes {
			if _, ok := index[n]; !ok {
				index[n] = len(nodes)
				nodes = append(nodes, n)
			}
		}
	})
	size := 2*len(nodes) + 2
	// the numbers of a side, about the unknowns of the node
	take := func(s *dualSide, x dnum) dnum {
		if x.g == nil || !tangent {
			return dconst(x.v)
		}
		g := make([]float64, size)
		for k, n := range s.nodes {
			g[2*index[n]], g[2*index[n]+1] = x.g[2*k], x.g[2*k+1]
		}
		return dnum{x.v, g}
	}
	variable := func(v float64, k int) dnum {
		if !tangent {
			return dconst(v)
		}
		g := make([]float64, size)
		g[k] = 1
		return dnum{v, g}
	}
	var d dnum
	var n dvec
	mk := map[int]dnum{}
	sides(func(s *dualSide, e int) {
		d = d.add(take(s, s.d[e]))
		n = dvec{take(s, s.n[e][0]), take(s, s.n[e][1])}
		for k, v := range s.m[e] {
			mk[k] = mk[k].add(take(s, v))
		}
	})
	var masters []int
	for k := range mk {
		masters = append(masters, k)
	}
	slices.Sort(masters)
	position := func(k int) (dvec, dvec) { // now, and its move since the state reached
		x, was := dc.x(k)
		v := dvec{variable(x[0], 2*index[k]), variable(x[1], 2*index[k]+1)}
		return v, v.sub(dvec{dconst(was[0]), dconst(was[1])})
	}
	xs, dx := position(dn.node)
	gap, slip := xs.times(-1), dx
	for _, k := range masters {
		c := mk[k].div(d)
		y, dy := position(k)
		gap, slip = gap.add(y.scale(c)), slip.sub(dy.scale(c))
	}
	tau := dvec{n[1].times(-1), n[0]}
	g, s := gap.dot(n), slip.dot(tau)
	lam := dvec{variable(dn.lam[0], size-2), variable(dn.lam[1], size-1)}
	p, t := lam.dot(n).times(-1), lam.dot(tau)
	aug := p.sub(g.times(pair.eps))
	// in contact: pressed; a node that only touches (no pressure yet) too, so that a body held by it alone is held
	dn.on = aug.v > 0 || dn.lam == [2]float64{} && g.v <= closedGap*pair.size
	dn.slip, dn.side = false, 0
	var ph, th dnum
	if dn.on {
		ph = aug
		if pair.mu > 0 {
			trial := t.sub(s.times(pair.eps))
			if top := pair.mu * ph.v; math.Abs(trial.v) > top*(1-1e-8) && top > pair.eps*closedGap*pair.size {
				dn.slip, dn.side = true, math.Copysign(1, trial.v)
				th = ph.times(pair.mu * dn.side)
			} else {
				th = trial
			}
		}
	}
	lh := tau.scale(th).sub(n.scale(ph))
	dn.d, dn.p, dn.gap, dn.lh, dn.n = d.v, ph.v, g.v, [2]float64{lh[0].v, lh[1].v}, [2]float64{n[0].v, n[1].v}
	f := lh.sub(lam).scale(d)
	dc.f[2*i], dc.f[2*i+1] = f[0].v, f[1].v
	dn.nodes = nodes
	dn.w = append(dn.w[:0], make([]float64, len(nodes))...)
	dn.w[0] = d.v
	for _, k := range masters {
		dn.w[index[k]] -= mk[k].v
	}
	if !tangent {
		return
	}
	k := make([]float64, size*size)
	put := func(row int, x dnum) {
		for j, v := range x.g {
			k[row*size+j] -= v
		}
	}
	force := lh.scale(d)
	put(0, force[0])
	put(1, force[1])
	for _, nd := range masters {
		force := lh.scale(mk[nd]).times(-1)
		put(2*index[nd], force[0])
		put(2*index[nd]+1, force[1])
	}
	put(size-2, f[0])
	put(size-1, f[1])
	dc.k[i], dc.kn[i] = k, slices.Clone(nodes)
}

// forces adds the internal forces of the contact: less those on the nodes.
func (dc *dualContact) forces(fint []float64) {
	for _, dn := range dc.nodes {
		for k, n := range dn.nodes {
			fint[6*n] -= dn.w[k] * dn.lh[0]
			fint[6*n+1] -= dn.w[k] * dn.lh[1]
		}
	}
}

// equations are those of the displacements of some nodes and of the multiplier of the slave node i (−1: held).
func (dc *dualContact) equations(i int, nodes, eq []int) []int {
	var out []int
	for _, n := range nodes {
		out = append(out, eq[6*n], eq[6*n+1])
	}
	return append(out, dc.at+2*i, dc.at+2*i+1)
}

// each gives the tangent on the equations.
func (dc *dualContact) each(eq []int, out func(i, j int, x float64)) {
	for i := range dc.nodes {
		eqs := dc.equations(i, dc.kn[i], eq)
		for a, ea := range eqs {
			for b, eb := range eqs {
				if ea >= 0 && eb >= 0 {
					if x := dc.k[i][a*len(eqs)+b]; x != 0 {
						out(ea, eb, x)
					}
				}
			}
		}
	}
}

// rounding is that of its forces: c times the rounding of the positions.
func (dc *dualContact) rounding(u []float64) float64 {
	const eps = 16 * 0x1p-52
	out := 0.0
	for _, dn := range dc.nodes {
		x := 0.0
		for _, n := range dn.nodes {
			x = math.Max(x, dc.m.Nodes[n].norm()+math.Abs(u[6*n])+math.Abs(u[6*n+1]))
		}
		out = math.Max(out, eps*dn.pair.eps*dn.d*x)
	}
	return out
}

// states is the case each node is in (in contact, slipping and towards where): Newton's steps between two of the same
// cases are smooth.
func (dc *dualContact) states() []int8 {
	out := make([]int8, len(dc.nodes))
	for i, dn := range dc.nodes {
		switch {
		case dn.slip:
			out[i] = 2 + int8(dn.side)
		case dn.on:
			out[i] = 4
		}
	}
	return out
}

// report gives the pairs their nodes for the results.
func (dc *dualContact) report() {
	for pair := range dc.of {
		pair.nodes, pair.ignored = pair.nodes[:0], 0
	}
	for _, dn := range dc.nodes {
		if dn.out {
			dn.pair.ignored++
			continue
		}
		cn := contactNode{node: dn.node, normal: vec3{dn.n[0], dn.n[1]}, d: dn.d, gap: dn.gap, active: dn.on}
		if dn.on {
			cn.shear = math.Abs(-dn.lh[0]*dn.n[1] + dn.lh[1]*dn.n[0])
			// a node that slipped to the state reached slips still where it has not moved since (the results)
			mu := dn.pair.mu
			cn.pressure = math.Max(0, dn.p)
			cn.slip = dn.slip || mu > 0 && cn.pressure > 0 && cn.shear >= mu*cn.pressure*(1-1e-6)
			cn.force = vec3{dn.d * dn.lh[0], dn.d * dn.lh[1]}
		}
		dn.pair.nodes = append(dn.pair.nodes, cn)
	}
}

// dual tells whether a pair is taken by dual multipliers with large sliding (contact_dual.go).
func (pair *contactPair) dual() bool { return pair.method == "dual" && pair.eps > 0 }

// dualScale is the c of the conditions of the contact, over E/h (E and h of contactPenalty). It changes how Newton gets
// to the solution, not the solution: from 0.1 to 1 it takes the same iterations; from 10 the nodes open and close in turns.
const dualScale = 0.3

// checkDual checks what a pair by dual multipliers takes, as it is read.
func (m *Model) checkDual(c *object, pair *contactPair) {
	switch {
	case pair.self:
		c.fail("method", "dual is for two surfaces: self contact is by the penalty")
	case c.has("penalty"):
		c.fail("penalty", "the method dual has no penalty")
	case m.Dim != 2:
		c.fail("method", "dual is for 2D models")
	default:
		for _, fs := range [][]facet{pair.slave, pair.master} {
			for _, f := range fs {
				if len(f.nodes) != 2 {
					c.fail("method", "dual takes elements with straight sides of 2 nodes (TR03, QU04)")
					return
				}
			}
		}
	}
}

// settleDual checks the surfaces of the pairs by dual multipliers: a slave node is on one slave only and on no master,
// and the supports of both are in global axes.
func (m *Model) settleDual(e *errorList) bool {
	slaveOf, masterOf := map[int]int{}, map[int]bool{}
	for i, pair := range m.contacts {
		for _, f := range pair.master {
			for _, n := range f.nodes {
				masterOf[n] = true
				if _, ok := m.axes[n]; ok && pair.method == "dual" {
					e.add(pair.path+".master", "node %d has supports in local axes: the method dual takes them in global axes only", n)
					return false
				}
			}
		}
		for _, f := range pair.slave {
			for _, n := range f.nodes {
				if j, ok := slaveOf[n]; ok && j != i && (pair.method == "dual" || m.contacts[j].method == "dual") {
					e.add(pair.path+".slave", "node %d is on the slave surfaces of contacts %d and %d", n, j, i)
					return false
				}
				slaveOf[n] = i
			}
		}
	}
	for _, pair := range m.contacts {
		if pair.method != "dual" {
			continue
		}
		for _, f := range pair.slave {
			for _, n := range f.nodes {
				if masterOf[n] {
					e.add(pair.path+".slave", "node %d is on a master surface too: the slave nodes are on no master surface", n)
					return false
				}
				if _, ok := m.axes[n]; ok {
					e.add(pair.path+".slave", "node %d has supports in local axes: the method dual takes them in global axes only", n)
					return false
				}
			}
		}
	}
	return true
}

// profile gives the profile of the tangent with the multipliers after the displacements, whose profile is first.
func (dc *dualContact) profile(first []int, eq []int) []int {
	for i := range dc.nodes {
		first = append(first, dc.at+2*i, dc.at+2*i+1)
	}
	for i := range dc.nodes {
		eqs := dc.equations(i, dc.nodes[i].nodes, eq)
		lo := math.MaxInt
		for _, e := range eqs {
			if e >= 0 {
				lo = min(lo, e)
			}
		}
		for _, e := range eqs {
			if e >= 0 {
				first[e] = min(first[e], lo)
			}
		}
	}
	return first
}

// fullProfile is a first profile of the tangent with the multipliers, which the contact found then changes.
func (s *system) fullProfile(dc *dualContact) []int {
	first := append([]int(nil), s.k.first...)
	for range dc.nodes {
		first = append(first, len(first), len(first)+1)
	}
	return first
}
