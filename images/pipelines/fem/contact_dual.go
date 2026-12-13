package fem

import (
	"cmp"
	"math"
	"runtime"
	"slices"
	"sync"
	"sync/atomic"
)

// Contact by dual Lagrange multipliers with friction and large sliding (contacts[].method "dual"; fem/FORMAT.md
// §5.1e): M. Gitterle, "A dual mortar formulation for finite deformation frictional contact problems" (TU München,
// 2012), ch. 4; A. Popp, M. W. Gee and W. A. Wall, IJNME 79 (2009); M. Gitterle et al., IJNME 84 (2010); in 3D A. Popp,
// M. Gitterle, M. W. Gee and W. A. Wall, IJNME 83 (2010), with the sides and faces of 2nd order as A. Popp, B. I.
// Wohlmuth, M. W. Gee and W. A. Wall, SIAM J. Sci. Comput. 34 (2012). Without a penalty: the nodes in contact neither
// go through the master nor, sticking, slip at all.
//
// Each slave node j has a multiplier λⱼ (the traction of the master on it, a component per axis), interpolated by the
// dual functions Φ of its sides or faces. In the shape now, over the part of the slave that meets the master, cut into
// the segments where one side of the slave meets one of the master (so that the integrals change smoothly as they slide),
//
//	Dⱼ = ∫Φⱼ,  Sⱼₗ = ∫Φⱼ·Nₗ (slave l),  Mⱼₖ = ∫Φⱼ·Nₖ (master k),
//	gⱼ = nⱼ·(Σₖ Mⱼₖ·yₖ − Σₗ Sⱼₗ·xₗ)/Dⱼ − offsets,  sⱼ = (I − nⱼ·nⱼᵀ)·(Σₗ Sⱼₗ·Δxₗ − Σₖ Mⱼₖ·Δyₖ)/Dⱼ,
//
// the gap and the slip since the last state reached. With λ = −p·n + t the conditions of contact and of Coulomb are
// the equations λ = λ̂ of the projection of the augmented traction (P. Alart and A. Curnier, CMAME 92 (1991); it is the
// primal–dual active set of S. Hüeber and B. Wohlmuth),
//
//	p̂ = max(0, p − c·g),  t̂ = t − c·s cut to the length μ·p̂,  λ̂ = −p̂·n + t̂,
//
// whose solution does not depend on c: g = 0 in contact, p = 0 out of it, s = 0 sticking, |t| = μ·p slipping. λ̂ is the
// traction of the forces of the contact, S·λ̂ on the slave's nodes and −M·λ̂ on the master's. The equations of the
// multipliers, D·(λ̂ − λ) = 0, go after those of the displacements and Newton solves them together (semi-smooth: each
// node by the case it is in), with the exact tangent: the normals, the segments, the projections and the dual functions
// are differentiated as they are computed (dnum, forward automatic differentiation; in 3D contact_dual_3d.go).
//
// The functions B that the dual ones are of (∫Φᵢ·Bⱼ = δᵢⱼ·∫Bⱼ) are N on straight sides and flat faces, and on those of
// 2nd order the quadratic Bernstein polynomials, the modified functions of Popp et al. with α = 1/4: these are never
// negative, so that a side met only in part has no negative weight. On a small piece of a side the dual functions
// extrapolate from it, without bound in the quadratic ones and at the corners of faces: there they go over to B itself
// (dualBlend).

// In the nonlinear transient: contact_dual_dyn.go. Self contact: contact_dual_self.go.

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

// dualNode is a slave node: its neighbours along the surface and its multiplier.
type dualNode struct {
	pair       *contactPair
	node       int
	prev, next int      // in 2D (−1: none)
	fan        [][2]int // in 3D: the two sides from it of each of its faces, whose cross product looks at the master
	full       float64  // ∫B over all its sides or faces, in the shape given
	lam        vec3
	was        vec3 // its tangential traction in the last state reached
	// the last evaluation
	d, p, gap     float64
	on, slip, out bool    // in contact, slipping, out of reach of the master
	side          float64 // where it slips towards, in 2D
	lh, n         vec3
	// how much it has slipped since the last state reached, the depth worn since and up to it (wear.go)
	slid, wearing, worn float64
	nodes               []int     // the nodes it couples, itself the first
	w                   []float64 // the weights of the force on each: S, −M
}

// dualContact is the contact by dual multipliers of a nonlinear analysis.
type dualContact struct {
	m     *Model
	dim   int
	at    int // the equation of the first multiplier
	nodes []*dualNode
	of    map[*contactPair]map[dualKey]*dualNode
	patch map[*contactPair][]int // the smooth patch of each side or face of the slave
	f     []float64              // the residual of the multipliers, D·(λ̂ − λ)
	// the tangent of each node: ∂fint/∂(x, λ) and −∂F/∂(x, λ), on the displacements of its nodes then (kn: a line search
	// may have moved the contact since) and its multiplier
	k  [][]float64
	kn [][]int
	// 0: the exact conditions. Else they give way as a penalty of c/soft: p = −g·c/soft, and the same for the stick (a
	// start for the exact ones, nlSolver.harden)
	soft float64
	// widest is the largest area of a node (share, in geometric.go)
	widest float64
	self   map[*contactPair]*selfOrder // the pairs of self contact: which faces are the slaves (contact_dual_self.go)
	x      func(n int) (now, was vec3) // where a node is now, and was in the last state reached
}

// dualFacing is the cosine of the angle from which two faces do not look at each other: the side of a block that stands on
// another one sees the top of this edge on, and has no contact with it.
const dualFacing = 0.3

// dualKey is a slave node of a smooth patch of the surface. A node on a sharp edge has a multiplier for each of the
// patches it is on, with the normal of that one: the bottom of a block touches the ground along its own normal up to its
// corners, not along the mean of it and that of its sides.
type dualKey struct{ patch, node int }

func (dc *dualContact) nodeOf(pair *contactPair, slave, node int) *dualNode {
	return dc.of[pair][dualKey{dc.patch[pair][slave], node}]
}

// newDualContact gathers the slave nodes of the pairs by dual multipliers (nil: there are none).
func newDualContact(m *Model, at int) *dualContact {
	dc := &dualContact{m: m, dim: m.surfaceDim(), at: at, of: map[*contactPair]map[dualKey]*dualNode{}, patch: map[*contactPair][]int{}}
	for _, pair := range m.contacts {
		if !pair.dual() {
			continue
		}
		if pair.self {
			if dc.self == nil {
				dc.self = map[*contactPair]*selfOrder{}
			}
			dc.self[pair] = m.newSelfOrder(pair)
		}
		of := map[dualKey]*dualNode{}
		patch, _, _ := m.smoothPatches(pair.slave)
		for i := range pair.slave {
			get := func(n int) *dualNode {
				k := dualKey{patch[i], n}
				if of[k] == nil {
					of[k] = &dualNode{pair: pair, node: n, prev: -1, next: -1}
					dc.nodes = append(dc.nodes, of[k])
				}
				return of[k]
			}
			f := &pair.slave[i]
			size := m.facetSize(f) // ∫B is the same for all the nodes of a side or a face (of a distorted quadrilateral, about)
			if f.ft == nil {
				size = m.sideArea(f)
			} else {
				size *= size
			}
			for _, n := range f.nodes {
				get(n).full += size / float64(len(f.nodes))
			}
			for _, p := range f.parts() {
				v := p.of(f)
				if f.ft == nil {
					get(v[0]).next, get(v[1]).prev = v[1], v[0]
					continue
				}
				for a, n := range v {
					b, c := v[(a+1)%len(v)], v[(a+len(v)-1)%len(v)]
					if f.sign < 0 {
						b, c = c, b
					}
					get(n).fan = append(get(n).fan, [2]int{b, c})
				}
			}
		}
		dc.of[pair], dc.patch[pair] = of, patch
	}
	if len(dc.nodes) == 0 {
		return nil
	}
	dc.f, dc.k, dc.kn = make([]float64, dc.dim*len(dc.nodes)), make([][]float64, len(dc.nodes)), make([][]int, len(dc.nodes))
	return dc
}

// facetPart is one of the straight sides or flat faces that a facet is cut into to find what it meets: its vertices,
// as nodes of the facet. The shape functions are always those of the whole facet.
type facetPart []int

func (p facetPart) of(f *facet) []int {
	out := make([]int, len(p))
	for i, a := range p {
		out[i] = f.nodes[a]
	}
	return out
}

var (
	partsLine2 = []facetPart{{0, 1}}
	partsLine3 = []facetPart{{0, 2}, {2, 1}}
	partsTri3  = []facetPart{{0, 1, 2}}
	partsTri6  = []facetPart{{0, 3, 5}, {3, 1, 4}, {5, 4, 2}, {3, 4, 5}}
	partsQuad4 = []facetPart{{0, 1, 2, 3}}
)

func (f *facet) parts() []facetPart {
	switch {
	case f.ft == nil && len(f.nodes) == 2:
		return partsLine2
	case f.ft == nil:
		return partsLine3
	case len(f.nodes) == 6:
		return partsTri6
	case len(f.nodes) == 4:
		return partsQuad4
	}
	return partsTri3
}

// bernstein gives N from B on a facet: Nₗ = Σ t[l][b]·Bᵦ (nil: they are the same).
func (f *facet) bernstein() [][]float64 {
	switch {
	case f.ft == nil && len(f.nodes) == 3:
		return [][]float64{{1, 0, -0.5}, {0, 1, -0.5}, {0, 0, 2}}
	case f.ft != nil && len(f.nodes) == 6:
		t := make([][]float64, 6)
		for l := range t {
			t[l] = make([]float64, 6)
			t[l][l] = 1
			if l > 2 {
				t[l][l] = 2
				t[tr6Ends[l-3][0]][l], t[tr6Ends[l-3][1]][l] = -0.5, -0.5
			}
		}
		return t
	}
	return nil
}

// dualPart is what a side or a face of the slave gives to its nodes: D, the weights of its nodes and of the master's
// (S, −M), the offset times D, and the nodes its derivatives are about (dim unknowns each).
type dualPart struct {
	slaves []int
	nodes  []int
	d, off []dnum
	w      []map[int]dnum
}

// dualSums are the integrals over the part of a side or a face that meets the master: d = ∫Bᵢ, me = ∫Bᵢ·Bⱼ, r =
// ∫Bᵢ·Nₖ by master node, off = ∫Bᵢ·offset, and the fraction of it that does.
type dualSums struct {
	d, off []dnum
	me     [][]dnum
	r      map[int][]dnum
	part   dnum
}

func newDualSums(n int) *dualSums {
	s := &dualSums{d: make([]dnum, n), off: make([]dnum, n), me: make([][]dnum, n), r: map[int][]dnum{}}
	for i := range s.me {
		s.me[i] = make([]dnum, n)
	}
	return s
}

// dualBlend is the fraction of a side or a face that meets the master below which its multipliers are interpolated by
// B itself; from it to the whole, they go over to the dual functions. Both give the same solution where the pressure is
// uniform; the dual ones, which extrapolate on a small piece, would couple the nodes by weights without bound.
const dualBlend = 0.25

// combine makes the weights from the integrals: Φ = θ·A·B + (1 − θ)·B, A = diag(D)·Me⁻¹ (θ = 1 when blend is false).
// Its derivatives: X = Me⁻¹·R, dX = Me⁻¹·(dR − dMe·X).
func (pt *dualPart) combine(f *facet, s *dualSums, blend, tangent bool, dim int) bool {
	ns, size := len(pt.slaves), dim*len(pt.nodes)
	theta := dconst(1)
	if blend {
		switch x := (s.part.v - dualBlend) / (1 - dualBlend); {
		case x <= 0:
			theta.v = 0
		case x < 1:
			theta = dlin(x*x*(3-2*x), 6*x*(1-x)/(1-dualBlend), s.part.g, 0, nil)
		}
	}
	var inv [][]float64
	if theta.v > 0 {
		me := make([][]float64, ns)
		for i := range me {
			me[i] = make([]float64, ns)
			for j := range me {
				me[i][j] = s.me[i][j].v
			}
		}
		if inv = invertSmall(me); inv == nil {
			if !blend {
				return false
			}
			theta = dconst(0)
		}
	}
	rest := dconst(1).sub(theta)
	pt.d, pt.off, pt.w = s.d, s.off, make([]map[int]dnum, ns)
	t := f.bernstein()
	for i := range ns {
		pt.w[i] = map[int]dnum{}
		// its own nodes: ∫Φᵢ·Bᵦ, and from them ∫Φᵢ·Nₗ
		phi := make([]dnum, ns)
		for b := range ns {
			if rest.v != 0 || rest.g != nil {
				phi[b] = rest.mul(s.me[i][b])
			}
			if b == i {
				phi[b] = phi[b].add(theta.mul(s.d[i]))
			}
		}
		for l, n := range pt.slaves {
			if t == nil {
				pt.w[i][n] = phi[l]
				continue
			}
			var sum dnum
			for b, c := range t[l] {
				if c != 0 {
					sum = sum.add(phi[b].times(c))
				}
			}
			pt.w[i][n] = sum
		}
	}
	for k, r := range s.r {
		var x, dx []float64
		if theta.v > 0 {
			x, dx = make([]float64, ns), make([]float64, ns*size)
			for i := range ns {
				for j := range ns {
					x[i] += inv[i][j] * r[j].v
				}
			}
			if tangent {
				rhs := make([]float64, ns*size)
				for i := range ns {
					row := rhs[i*size : (i+1)*size]
					copy(row, r[i].g)
					for j := range ns {
						for q, g := range s.me[i][j].g {
							row[q] -= g * x[j]
						}
					}
				}
				for i := range ns {
					for j := range ns {
						for q, v := range rhs[j*size : (j+1)*size] {
							dx[i*size+q] += inv[i][j] * v
						}
					}
				}
			}
		}
		for i := range ns {
			m := rest.mul(r[i])
			if theta.v > 0 {
				xi := dnum{v: x[i]}
				if tangent {
					xi.g = dx[i*size : (i+1)*size]
				}
				m = m.add(theta.mul(s.d[i]).mul(xi))
			}
			pt.w[i][k] = m.times(-1)
		}
	}
	return true
}

var dualGauss = [4][2]float64{{-0.8611363115940526, 0.34785484513745385}, {-0.33998104358485626, 0.6521451548625461},
	{0.33998104358485626, 0.6521451548625461}, {0.8611363115940526, 0.34785484513745385}}

// normalAt is the normal of a slave node in 2D: that of the chord between its neighbours.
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

// lineB and lineN are the functions B and N of a side at its natural point.
func lineB(n int, xi dnum) []dnum {
	a, b := dconst(0.5).sub(xi.times(0.5)), dconst(0.5).add(xi.times(0.5))
	if n == 2 {
		return []dnum{a, b}
	}
	return []dnum{a.mul(a), b.mul(b), a.mul(b).times(2)}
}

func lineN(n int, xi dnum) []dnum {
	b := lineB(n, xi)
	if n == 2 {
		return b
	}
	return []dnum{b[0].sub(b[2].times(0.5)), b[1].sub(b[2].times(0.5)), b[2].times(2)}
}

// lineAt is the natural point of a side from that of one of its parts.
func lineAt(p facetPart, xi dnum) dnum {
	switch {
	case p[1] == 2:
		return xi.times(0.5).sub(dconst(0.5))
	case p[0] == 2:
		return xi.times(0.5).add(dconst(0.5))
	}
	return xi
}

// integrate computes a side of the slave of a pair, in 2D; masters are the sides of the master that may be near.
func (dc *dualContact) integrate(pair *contactPair, slave int, masters []int, tangent bool) *dualPart {
	f := &pair.slave[slave]
	out := &dualPart{slaves: f.nodes}
	index := map[int]int{}
	use := func(n int) {
		if _, ok := index[n]; !ok && n >= 0 {
			index[n] = len(out.nodes)
			out.nodes = append(out.nodes, n)
		}
	}
	for _, n := range f.nodes {
		use(n)
	}
	use(dc.nodeOf(pair, slave, f.nodes[0]).prev)
	use(dc.nodeOf(pair, slave, f.nodes[1]).next)
	for _, i := range masters {
		for _, n := range pair.master[i].nodes {
			use(n)
		}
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
	nn := len(f.nodes)
	sums := newDualSums(nn)
	parts := f.parts()
	for _, part := range parts {
		dc.integratePart(pair, slave, part, masters, tangent, at, sums)
	}
	sums.part = sums.part.times(1 / float64(len(parts)))
	if least := map[bool]float64{true: 1e-3, false: 1e-8}[nn == 2]; sums.part.v < least {
		return nil
	}
	if !out.combine(f, sums, nn > 2, tangent, 2) {
		return nil
	}
	return out
}

// integratePart adds the integrals of a straight part of a side of the slave.
func (dc *dualContact) integratePart(pair *contactPair, slave int, part facetPart, masters []int, tangent bool, at func(n int) dvec, sums *dualSums) {
	f := &pair.slave[slave]
	a, b := dc.nodeOf(pair, slave, f.nodes[part[0]]), dc.nodeOf(pair, slave, f.nodes[part[1]])
	xa, xb := at(a.node), at(b.node)
	na, nb := a.normalAt(at), b.normalAt(at)
	long := xb.sub(xa)
	jac := long.dot(long).sqrt().times(f.t / 2)
	point := func(xi dnum) (dvec, dvec) {
		n1, n2 := dconst(0.5).sub(xi.times(0.5)), dconst(0.5).add(xi.times(0.5))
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
		master *facet
		part   facetPart
		lo, hi dnum
		off    float64
	}
	var segs []segment
	for _, i := range masters {
		mf := &pair.master[i]
		for _, mp := range mf.parts() {
			y1, y2 := at(mf.nodes[mp[0]]), at(mf.nodes[mp[1]])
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
			if t.outward().dot(n).v >= -dualFacing*math.Sqrt(t.dot(t).v) {
				continue // it does not face the slave
			}
			s := x.sub(y1).cross(n).v / t.cross(n).v
			gap := y1.add(t.times(s)).sub(x).dot(n).v
			if dc.far(pair, slave, i, gap) {
				continue
			}
			segs = append(segs, segment{y1, y2, mf, mp, lo, hi, math.Abs(gap)})
		}
	}
	// where two sides of the master are before the same point (a corner, a thin body), the nearest
	slices.SortStableFunc(segs, func(a, b segment) int { return cmp.Compare(a.off, b.off) })
next:
	for i, s := range segs {
		mid := (s.lo.v + s.hi.v) / 2
		for _, o := range segs[:i] {
			if mid > o.lo.v && mid < o.hi.v {
				continue next
			}
		}
		half := s.hi.sub(s.lo).times(0.5)
		center := s.hi.add(s.lo).times(0.5)
		sums.part = sums.part.add(half)
		t := s.y2.sub(s.y1)
		for _, q := range dualGauss {
			xi := center.add(half.times(q[0]))
			w := half.mul(jac).times(q[1])
			x, n := point(xi)
			if dc.m.axisymmetric() {
				w = w.mul(x[0].times(2 * math.Pi))
			}
			e := x.sub(s.y1).cross(n).div(t.cross(n))
			bs := lineB(len(f.nodes), lineAt(part, xi))
			nm := lineN(len(s.master.nodes), lineAt(s.part, e.times(2).sub(dconst(1))))
			for i, bi := range bs {
				wi := w.mul(bi)
				sums.d[i] = sums.d[i].add(wi)
				for j, bj := range bs {
					sums.me[i][j] = sums.me[i][j].add(wi.mul(bj))
				}
				for j, k := range s.master.nodes {
					if sums.r[k] == nil {
						sums.r[k] = make([]dnum, len(bs))
					}
					sums.r[k][i] = sums.r[k][i].add(wi.mul(nm[j]))
				}
			}
		}
	}
}

// far tells that the face j of the master, at a distance gap from the face i of the slave, is out of its reach; in self
// contact also that it is the far side of the wall of i, behind it already in the last state reached, not one that i has
// gone through since.
func (dc *dualContact) far(pair *contactPair, i, j int, gap float64) bool {
	so := dc.self[pair]
	if so == nil || gap >= -so.depth[i] {
		return math.Abs(gap) > pair.search
	}
	if gap < -selfReach*pair.search {
		return true
	}
	mid := func(f *facet) (x vec3, v []vec3) {
		corners := 3
		if f.ft == nil {
			corners = 2
		} else if len(f.nodes) == 4 {
			corners = 4
		}
		for _, n := range f.nodes[:corners] {
			_, was := dc.x(n)
			v = append(v, was)
			x = x.add(was.scale(1 / float64(corners)))
		}
		return x, v
	}
	x, v := mid(&pair.slave[i])
	y, _ := mid(&pair.master[j])
	t := v[1].sub(v[0])
	n := vec3{t[1], -t[0]}
	if len(v) > 2 {
		n = t.cross(v[2].sub(v[0]))
	}
	return y.sub(x).dot(n)/n.norm() < -so.depth[i]/2
}

// evaluate finds the contact for the displacements and multipliers now, with its tangent if asked.
func (dc *dualContact) evaluate(u, uc []float64, tangent bool) {
	m := dc.m
	dc.x = func(n int) (now, was vec3) {
		for c := range dc.dim {
			now[c], was[c] = m.Nodes[n][c]+u[6*n+c], m.Nodes[n][c]+uc[6*n+c]
		}
		return now, was
	}
	type one struct {
		pair  *contactPair
		slave int
		near  []int
	}
	var all []one
	for _, pair := range m.contacts {
		if !pair.dual() {
			continue
		}
		// the sides of the master near each side of the slave: those whose boxes, grown by the search, meet
		box := func(f *facet, by float64) (lo, hi vec3) {
			lo, _ = dc.x(f.nodes[0])
			hi = lo
			for _, n := range f.nodes {
				p, _ := dc.x(n)
				for c := range 3 {
					lo[c], hi[c] = math.Min(lo[c], p[c]), math.Max(hi[c], p[c])
				}
			}
			for c := range 3 {
				lo[c], hi[c] = lo[c]-by, hi[c]+by
			}
			return lo, hi
		}
		los, his := make([]vec3, len(pair.master)), make([]vec3, len(pair.master))
		for j := range pair.master {
			los[j], his[j] = box(&pair.master[j], 0)
		}
		for i := range pair.slave {
			f := &pair.slave[i]
			by := 1.5 * pair.search
			if pair.self {
				by = selfReach * pair.search
			}
			if f.shell {
				by += f.t
			}
			lo, hi := box(f, by)
			var near []int
			for j := range pair.master {
				if so := dc.self[pair]; so != nil && (!so.slave(i, j) || slices.ContainsFunc(f.nodes, func(n int) bool { return slices.Contains(pair.master[j].nodes, n) })) {
					continue
				}
				if l, h := &los[j], &his[j]; l[0] <= hi[0] && h[0] >= lo[0] && l[1] <= hi[1] && h[1] >= lo[1] && l[2] <= hi[2] && h[2] >= lo[2] {
					near = append(near, j)
				}
			}
			if len(near) > 0 {
				all = append(all, one{pair, i, near})
			}
		}
	}
	found := make([]*dualPart, len(all))
	dc.parallel(len(all), func(i int) {
		x := all[i]
		if dc.dim == 2 {
			found[i] = dc.integrate(x.pair, x.slave, x.near, tangent)
		} else {
			found[i] = dc.integrate3(x.pair, x.slave, x.near, tangent)
		}
	})
	parts := map[*dualNode][]dualShare{}
	for i, part := range found {
		if part == nil {
			continue
		}
		for e, n := range part.slaves {
			dn := dc.nodeOf(all[i].pair, all[i].slave, n)
			parts[dn] = append(parts[dn], dualShare{part, e})
		}
	}
	dc.parallel(len(dc.nodes), func(i int) {
		dn, dim := dc.nodes[i], dc.dim
		ps := parts[dn]
		sum := 0.0
		for _, p := range ps {
			sum += p.part.d[p.i].v
		}
		if sum < 1e-3*dn.full { // no master before it: λ = 0
			dn.out, dn.on, dn.slip, dn.d, dn.p, dn.gap, dn.lh = true, false, false, 0, 0, 0, vec3{}
			dn.slid, dn.wearing = 0, 0
			dn.nodes, dn.w = append(dn.nodes[:0], dn.node), append(dn.w[:0], 0)
			for c := range dim {
				dc.f[dim*i+c] = -dn.full * dn.lam[c]
			}
			if tangent {
				k := make([]float64, 4*dim*dim)
				for c := dim; c < 2*dim; c++ {
					k[c*2*dim+c] = dn.full
				}
				dc.k[i], dc.kn[i] = k, []int{dn.node}
			}
			return
		}
		dn.out = false
		dc.node(i, dn, ps, tangent)
	})
}

// parallel calls do for each of n pieces of work, several at once in 3D.
func (dc *dualContact) parallel(n int, do func(i int)) {
	workers := min(runtime.GOMAXPROCS(0), n/8, 8)
	if dc.dim == 2 || workers < 2 {
		for i := range n {
			do(i)
		}
		return
	}
	var next atomic.Int64
	var wg sync.WaitGroup
	var fault atomic.Value
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { // a panic here would end the program: it goes to the one who called
				if r := recover(); r != nil {
					fault.CompareAndSwap(nil, &r)
				}
			}()
			for i := int(next.Add(1)) - 1; i < n; i = int(next.Add(1)) - 1 {
				do(i)
			}
		}()
	}
	wg.Wait()
	if r := fault.Load(); r != nil {
		panic(*r.(*any))
	}
}

// dualShare is the part of a node in a side or a face: its function i.
type dualShare struct {
	part *dualPart
	i    int
}

// node gives the conditions and the forces of a slave node from its sides or faces.
func (dc *dualContact) node(i int, dn *dualNode, parts []dualShare, tangent bool) {
	pair, dim := dn.pair, dc.dim
	nodes := []int{dn.node}
	index := map[int]int{dn.node: 0}
	use := func(n int) {
		if _, ok := index[n]; !ok && n >= 0 {
			index[n] = len(nodes)
			nodes = append(nodes, n)
		}
	}
	use(dn.prev)
	use(dn.next)
	for _, f := range dn.fan {
		use(f[0])
		use(f[1])
	}
	for _, p := range parts {
		for _, n := range p.part.nodes {
			use(n)
		}
	}
	size := dim*len(nodes) + dim
	variable := func(v float64, k int) dnum {
		if !tangent {
			return dconst(v)
		}
		g := make([]float64, size)
		g[k] = 1
		return dnum{v, g}
	}
	zero := func() dnum {
		if !tangent {
			return dnum{}
		}
		return dnum{g: make([]float64, size)}
	}
	// the numbers of its sides, added about the unknowns of the node
	d, off, w := zero(), zero(), make([]dnum, len(nodes))
	for _, p := range parts {
		sum := func(to *dnum, x dnum) {
			to.v += x.v
			if !tangent || x.g == nil {
				return
			}
			if to.g == nil {
				to.g = make([]float64, size)
			}
			for k, n := range p.part.nodes {
				at := dim * index[n]
				for c := range dim {
					to.g[at+c] += x.g[dim*k+c]
				}
			}
		}
		sum(&d, p.part.d[p.i])
		sum(&off, p.part.off[p.i])
		for n, x := range p.part.w[p.i] {
			sum(&w[index[n]], x)
		}
	}
	// the gap and the slip times D: −Σ w·x, Σ w·Δx (Σ w = 0: from the node, for the rounding)
	var gap, slip [3]dnum
	self, _ := dc.x(dn.node)
	for c := range dim {
		gap[c], slip[c] = zero(), zero()
	}
	for k, n := range nodes {
		if w[k].v == 0 && w[k].g == nil {
			continue
		}
		x, was := dc.x(n)
		for c := range dim {
			from, move := x[c]-self[c], x[c]-was[c]
			gap[c].v -= w[k].v * from
			slip[c].v += w[k].v * move
			if tangent {
				for q, g := range w[k].g {
					gap[c].g[q] -= g * from
					slip[c].g[q] += g * move
				}
				gap[c].g[dim*k+c] -= w[k].v
				slip[c].g[dim*k+c] += w[k].v
			}
		}
	}
	position := func(n int) (v dvec3) {
		x, _ := dc.x(n)
		for c := range dim {
			v[c] = variable(x[c], dim*index[n]+c)
		}
		return v
	}
	var n dvec3
	if dim == 2 {
		n2 := dn.normalAt(func(k int) dvec { p := position(k); return dvec{p[0], p[1]} })
		n = dvec3{n2[0], n2[1]}
	} else {
		n = dn.normal3(position, tangent, size, index)
	}
	over := dconst(1).div(d)
	g := dvec3(gap).dot(n, dim).mul(over).sub(off.mul(over))
	var lam dvec3
	for c := range dim {
		lam[c] = variable(dn.lam[c], size-dim+c)
	}
	p := lam.dot(n, dim).times(-1)
	dn.slid, dn.wearing = 0, 0
	g.v += dn.worn
	if pair.wear > 0 && p.v > 0 { // its gap grows with what wears now: k·p·|slip|
		s := dvec3(slip).scale(over, dim)
		s = s.sub(n.scale(s.dot(n, dim), dim), dim)
		if long := s.dot(s, dim); long.v > 0 {
			more := p.mul(long.sqrt()).times(pair.wear)
			dn.wearing = more.v
			g = g.add(more)
		}
	}
	aug := p.times(1 - dc.soft).sub(g.times(pair.eps))
	// in contact: pressed; a node that only touches (no pressure yet) too, so that a body held by it alone is held
	dn.on = aug.v > 0 || dn.lam == vec3{} && g.v <= closedGap*pair.size
	dn.slip, dn.side = false, 0
	var ph dnum
	var th dvec3
	if dn.on {
		ph = aug
		if pair.mu > 0 {
			s := dvec3(slip).scale(over, dim)
			held := lam.add(n.scale(p, dim), dim)
			if dc.soft > 0 {
				held = held.times(1-dc.soft, dim)
				for c := range dim {
					held[c].v += dc.soft * dn.was[c]
				}
			}
			trial := held.sub(s.sub(n.scale(s.dot(n, dim), dim), dim).times(pair.eps, dim), dim)
			long := math.Sqrt(trial.dot(trial, dim).v)
			if top := pair.mu * ph.v; long > top*(1-1e-8) && top > pair.eps*closedGap*pair.size {
				dn.slip = true
				dn.slid = s.sub(n.scale(s.dot(n, dim), dim), dim).norm(dim)
				if dim == 2 {
					dn.side = math.Copysign(1, trial[1].v*n[0].v-trial[0].v*n[1].v)
				}
				th = trial.scale(ph.times(pair.mu).div(trial.dot(trial, dim).sqrt()), dim)
			} else {
				th = trial
			}
		}
	}
	lh := th.sub(n.scale(ph, dim), dim)
	dn.d, dn.p, dn.gap = d.v, ph.v, g.v
	dn.nodes = nodes
	dn.w = make([]float64, len(nodes))
	for k := range nodes {
		dn.w[k] = w[k].v
	}
	f := lh.sub(lam, dim).scale(d, dim)
	for c := range dim {
		dn.lh[c], dn.n[c] = lh[c].v, n[c].v
		dc.f[dim*i+c] = f[c].v
	}
	if !tangent {
		return
	}
	k := make([]float64, size*size)
	for a := range nodes {
		if w[a].v == 0 && w[a].g == nil {
			continue
		}
		for c := range dim {
			row := k[(dim*a+c)*size : (dim*a+c+1)*size]
			for q, v := range lh[c].g {
				row[q] -= w[a].v * v
			}
			for q, v := range w[a].g {
				row[q] -= lh[c].v * v
			}
		}
	}
	for c := range dim {
		row := k[(size-dim+c)*size : (size-dim+c+1)*size]
		for q, v := range f[c].g {
			row[q] = -v
		}
	}
	dc.k[i], dc.kn[i] = k, nodes
}

// forces adds the internal forces of the contact: less those on the nodes.
func (dc *dualContact) forces(fint []float64) {
	for _, dn := range dc.nodes {
		for k, n := range dn.nodes {
			for c := range dc.dim {
				fint[6*n+c] -= dn.w[k] * dn.lh[c]
			}
		}
	}
}

// equations are those of the displacements of some nodes and of the multiplier of the slave node i (−1: held).
func (dc *dualContact) equations(i int, nodes, eq []int) []int {
	var out []int
	for _, n := range nodes {
		out = append(out, eq[6*n:6*n+dc.dim]...)
	}
	for c := range dc.dim {
		out = append(out, dc.at+dc.dim*i+c)
	}
	return out
}

// order gives the place of each equation in the factorisation: those of a multiplier right after those of the
// displacements of its node (of all the nodes it couples, if that one is held), and not at the end, where their columns
// would be as long as the whole matrix.
func (dc *dualContact) order(eq []int) []int {
	after := make([][]int, dc.at+1) // the multipliers that go before each displacement's equation (the last: at the end)
	for i, dn := range dc.nodes {
		last, held := 0, false
		for c := range dc.dim {
			e := eq[6*dn.node+c]
			last, held = max(last, e+1), held || e < 0
		}
		if held {
			for _, n := range dn.nodes {
				for c := range dc.dim {
					last = max(last, eq[6*n+c]+1)
				}
			}
		}
		for c := range dc.dim {
			after[last] = append(after[last], dc.at+dc.dim*i+c)
		}
	}
	place := make([]int, dc.at+dc.dim*len(dc.nodes))
	next := 0
	for e := range after {
		for _, l := range after[e] {
			place[l] = next
			next++
		}
		if e < dc.at {
			place[e] = next
			next++
		}
	}
	return place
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
			x = math.Max(x, dc.m.Nodes[n].norm()+math.Abs(u[6*n])+math.Abs(u[6*n+1])+math.Abs(u[6*n+2]))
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
	// a node on a sharp edge has one for each patch: together, as the one that presses more, or the nearest to it
	type place struct {
		pair *contactPair
		node int
	}
	found := map[place]int{}
	for _, dn := range dc.nodes {
		if dn.out {
			continue
		}
		cn := contactNode{node: dn.node, normal: dn.n, d: dn.d, gap: dn.gap, active: dn.on, worn: dn.worn + dn.wearing}
		if dn.on {
			cn.shear = dn.lh.sub(dn.n.scale(dn.lh.dot(dn.n))).norm()
			// a node that slipped to the state reached slips still where it has not moved since (the results)
			mu := dn.pair.mu
			cn.pressure = math.Max(0, dn.p)
			cn.slip = dn.slip || mu > 0 && cn.pressure > 0 && cn.shear >= mu*cn.pressure*(1-1e-5)
			cn.force = dn.lh.scale(dn.d)
		}
		i, again := found[place{dn.pair, dn.node}]
		if !again {
			found[place{dn.pair, dn.node}] = len(dn.pair.nodes)
			dn.pair.nodes = append(dn.pair.nodes, cn)
			continue
		}
		old := &dn.pair.nodes[i]
		force := old.force.add(cn.force)
		if cn.active && (!old.active || cn.pressure > old.pressure) || !cn.active && !old.active && cn.gap < old.gap {
			*old = cn
		}
		old.force = force
	}
	for _, dn := range dc.nodes {
		k := place{dn.pair, dn.node}
		if _, ok := found[k]; !ok {
			dn.pair.ignored++
			found[k] = -1
		}
	}
}

// dual tells whether a pair is taken by dual multipliers with large sliding (contact_dual.go).
func (pair *contactPair) dual() bool { return pair.method == "dual" && pair.eps > 0 }

// dualScale is the c of the conditions of the contact, over E/h (E and h of contactPenalty). It changes how Newton gets
// to the solution, not the solution: from 0.1 to 1 it takes the same iterations; from 10 the nodes open and close in turns.
const dualScale = 0.3

// checkDual checks what a pair by dual multipliers takes, as it is read.
func (m *Model) checkDual(c *object, pair *contactPair) {
	if c.has("penalty") {
		c.fail("penalty", "the method dual has no penalty")
	}
}

// settleDual checks the surfaces of the pairs by dual multipliers: a slave node is on one slave only and on no master
// (but in self contact, where a node may touch its own surface and, at another time, another one), and the supports of both are in global axes.
func (m *Model) settleDual(e *errorList) bool {
	slaveOf, masterOf := map[int]int{}, map[int]bool{}
	for i, pair := range m.contacts {
		for _, f := range pair.master {
			for _, n := range f.nodes {
				masterOf[n] = masterOf[n] || !pair.self
				if _, ok := m.axes[n]; ok && pair.method == "dual" {
					e.add(pair.path+".master", "node %d has supports in local axes: the method dual takes them in global axes only", n)
					return false
				}
			}
		}
		for _, f := range pair.slave {
			for _, n := range f.nodes {
				if j, ok := slaveOf[n]; ok && j != i && !pair.self && !m.contacts[j].self && (pair.method == "dual" || m.contacts[j].method == "dual") {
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
				if masterOf[n] && !pair.self {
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
		for c := range dc.dim {
			first = append(first, dc.at+dc.dim*i+c)
		}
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
		for range dc.dim {
			first = append(first, len(first))
		}
	}
	return first
}
