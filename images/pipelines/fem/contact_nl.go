package fem

import (
	"math"
	"slices"
	"sort"
)

// Contact by the penalty (fem/FORMAT.md §5.1e), where the exact dual mortar of contact.go does not reach: friction,
// self contact, geometry nonlinear (large sliding) and the nonlinear dynamics. The mortar integrals of contact.go are
// taken again at each evaluation in the configuration now (the facets found again, so a slave may slide over any part
// of the master), and each slave node j in reach gets the pressure
//
//	pⱼ = ε·⟨−gⱼ⟩,  gⱼ = nⱼ·(Σₖ cₖ·xₖ − x̃ⱼ) − offsets,
//
// ε = penalty·E/h (E of the surfaces' materials, the lesser; h the lesser mean size of their facets), and Coulomb's
// friction by the return mapping of the tangential traction (P. Wriggers, Computational Contact Mechanics, §5.2; J. C.
// Simo and T. A. Laursen, Comput. Struct. 42, 1992): from the traction kept at the last state reached (turned into the
// tangent plane now), the trial t* = t₀ − ε·P·Δr, Δr the slip of the node over the master since then (the motion of
// x̃ⱼ less that of the master's point, Σₖ cₖ·Δxₖ), and t = t* if |t*| ≤ μ·p (stick), else μ·p·t*/|t*| (slip). The
// force of the node on the master's nodes is the weight Dⱼ times p·n − t, carried to them by cₖ. The tangent freezes
// the normal and the weights (the integrals change little in one iteration); the slip makes it not symmetric. Self
// contact takes each facet as slave of the rest of the surface (not of the facets that share a node with it, those
// facing it only, no deeper than a third of its size), both ways, each with half the weight.

// contactRun is the contact of a nonlinear analysis: the state reached and the last evaluation.
type contactRun struct {
	m     *Model
	dim   int
	uc    []float64 // the displacements of the state reached (6 per node)
	items []contactItem
	slip  bool         // a node slips: the tangent is not symmetric
	dual  *dualContact // the pairs by dual multipliers (nil: none)
}

// contactItem is a slave node in contact in the last evaluation. Its gap is g = Σ cᵢ·xᵢ − off (the mean over its part
// of the slave of the gap of each point along the normal of its facet, weighed by N), and its relative point r =
// Σ wᵢ·xᵢ (the slave's points less the master's they meet, weighed the same) slips in the plane of its normal n.
type contactItem struct {
	pair  *contactPair
	node  int
	nodes []int     // the slave's and the master's nodes it couples
	w     []float64 // the relative point
	c     []vec3    // the gap
	n     vec3      // the normal of the node (the mean of its facets')
	d     float64   // the weight of the node (its area A), half in self contact
	p     float64   // the pressure
	t     vec3      // the tangential traction on the slave
	ttr   float64   // |t*| when it slips, and its direction
	th    vec3
	slip  bool
	slid  float64 // how much it has slipped since the last state reached (friction: past what sticks)
	worn  float64 // the depth worn since
	give  float64 // 1/(1 + ε·k·slid): the pressure with the wear it makes
	dir   vec3    // the direction of the slip
	rub   bool    // it has friction (also a node that only touches: it sticks at the start of a step)
}

func newContactRun(m *Model, nDofs int) *contactRun {
	if !m.contactNL {
		return nil
	}
	for _, pair := range m.contacts {
		pair.worn = map[int]float64{}
	}
	return &contactRun{m: m, dim: m.surfaceDim(), uc: make([]float64, nDofs)}
}

// evaluate finds the contact in the state u (6 per node).
func (c *contactRun) evaluate(u []float64) {
	m, dim := c.m, c.dim
	moving := m.geo.on // geometry linear: the integrals of the geometry given, the gap linear in u
	if moving {
		cur := make([]vec3, len(m.Nodes))
		for k, x := range m.Nodes {
			cur[k] = x.add(vec3{u[6*k], u[6*k+1], u[6*k+2]})
		}
		m.cur = cur
		defer func() { m.cur = nil }()
	}
	c.items, c.slip = c.items[:0], false
	for _, pair := range m.contacts {
		if pair.dual() {
			continue
		}
		if moving || pair.pen == nil {
			m.penaltyIntegrals(pair)
		}
		half := 1.0
		if pair.self {
			half = 0.5
		}
		pair.nodes = pair.nodes[:0]
		for _, pn := range pair.pen {
			g := -pn.off
			for k, nd := range pn.nodes {
				g += pn.c[k].dot(m.Nodes[nd].add(vec3{u[6*nd], u[6*nd+1], u[6*nd+2]}))
			}
			g += pair.worn[pn.node]
			pair.nodes = append(pair.nodes, contactNode{node: pn.node, normal: pn.normal, d: pn.a, gap: g, worn: pair.worn[pn.node]})
			cn := &pair.nodes[len(pair.nodes)-1]
			if g > closedGap*pair.size {
				continue
			}
			it := contactItem{pair: pair, node: pn.node, nodes: pn.nodes, w: pn.w, c: pn.c, n: pn.normal, d: half * pn.a, p: math.Max(0, -pair.eps*g), give: 1}
			if pair.wear > 0 && pair.mu == 0 {
				c.wear(&it, u, vec3{})
			}
			if pair.mu > 0 {
				it.rub = true
				var dr vec3
				for k, nd := range it.nodes {
					for a := range dim {
						dr[a] += it.w[k] * (u[6*nd+a] - c.uc[6*nd+a])
					}
				}
				t0 := pair.held[pn.node]
				if size := t0.norm(); size > 0 { // turned into the tangent plane now
					t0 = t0.sub(it.n.scale(it.n.dot(t0)))
					if s := t0.norm(); s > 0 {
						t0 = t0.scale(size / s)
					}
				}
				dr = dr.sub(it.n.scale(it.n.dot(dr)))
				ttr := t0.sub(dr.scale(pair.eps))
				if pair.wear > 0 {
					c.wear(&it, u, ttr)
				}
				if s := ttr.norm(); s > pair.mu*it.p {
					it.th = ttr.scale(1 / s)
					it.t, it.ttr, it.slip = it.th.scale(pair.mu*it.p), s, true
					it.slid = math.Min((s-pair.mu*it.p)/pair.eps, dr.norm())
					c.slip = true
				} else {
					it.t = ttr
				}
			}
			// the force of the master on the slave point, and its state
			cn.active, cn.pressure, cn.force = true, it.p, it.phi().scale(1/half)
			// a node that slipped to the state reached slips still where it has not moved since (the results)
			cn.shear, cn.slip = it.t.norm(), it.slip || it.rub && pair.slid[pn.node] && it.t.norm() >= pair.mu*it.p*(1-1e-9)
			cn.worn += it.worn
			c.items = append(c.items, it)
		}
	}
}

// penaltyNode is a slave node of the contact by the penalty, from the integrals over the part of its facets that
// meets the master: its normal, its area A = ∫N (N its standard shape function; on a triangle of 6 nodes the modified
// one of Popp et al., as the exact contact), its gap Σ cᵢ·xᵢ − off (the mean,
// weighed by N, of the gap of each point along the normal of its facet: ∫N·g dγ/A, Gitterle 2012 (3.66), with the
// standard functions as Puso and Laursen) and its relative point Σ wᵢ·xᵢ (the slave's points less the master's).
type penaltyNode struct {
	node   int
	normal vec3
	a, off float64
	nodes  []int
	w      []float64
	c      []vec3
}

// penaltyIntegrals finds the slave nodes of a pair that meet the master, in the configuration now (m.cur). Each point
// of a slave facet looks for the master along the normal of its facet; the standard shape functions (not the dual
// ones of the exact contact) make A and the force of a node go to nothing with the part of it that meets the master,
// so that a slave that slides off it, or a corner that slides over it, does so smoothly, and the facets of a corner
// that do not face the master (the sides of a block on another) take no part in its gap.
func (m *Model) penaltyIntegrals(pair *contactPair) {
	cs := m.contactSearch(pair)
	type sums struct {
		a, full, off float64
		w            map[int]float64
		c            map[int]vec3
	}
	acc := map[int]*sums{}
	for _, k := range cs.order {
		acc[k] = &sums{w: map[int]float64{}, c: map[int]vec3{}}
	}
	for _, f := range pair.slave {
		cs.own = f.nodes
		modified := f.ft != nil && f.ft.name == "TR06"
		for _, q := range facetRule(&f, mortarCells) {
			n, x, normal := m.facetAt(&f, q[0], q[1])
			nt := n // the functions that weigh: of a triangle of 6 nodes Popp's modified ones (∫N of its corners is 0)
			if modified {
				nt = modifiedTR6(n)
			}
			w := normal.norm() * q[2]
			for i, k := range f.nodes {
				if s := acc[k]; s != nil {
					s.full += nt[i] * w
				}
			}
			dir := normal.scale(1 / normal.norm())
			mi, ma, mb, alpha, ok := cs.hit(x, dir)
			if !ok {
				continue
			}
			mf := &pair.master[mi]
			nm, _, _ := m.facetAt(mf, ma, mb)
			off := 0.0
			if f.shell {
				off += f.t / 2
			}
			if mf.shell {
				off += mf.t / 2
			}
			_ = alpha
			for i, k := range f.nodes {
				s := acc[k]
				if s == nil {
					continue
				}
				wi := nt[i] * w
				s.a += wi
				s.off += wi * off
				for l, kl := range f.nodes {
					s.w[kl] += wi * n[l]
					s.c[kl] = s.c[kl].sub(dir.scale(wi * n[l]))
				}
				for j, km := range mf.nodes {
					s.w[km] -= wi * nm[j]
					s.c[km] = s.c[km].add(dir.scale(wi * nm[j]))
				}
			}
		}
	}
	pair.pen, pair.ignored = pair.pen[:0], 0
	sort.Ints(cs.order)
	for _, k := range cs.order {
		s := acc[k]
		n, ok := cs.normals[k]
		if !ok || s.full <= 0 || s.a <= 1e-3*s.full {
			pair.ignored++
			continue
		}
		pn := penaltyNode{node: k, normal: n, a: s.a, off: s.off / s.a}
		keys := make([]int, 0, len(s.w))
		for kn := range s.w {
			keys = append(keys, kn)
		}
		sort.Ints(keys)
		for _, kn := range keys {
			pn.nodes, pn.w, pn.c = append(pn.nodes, kn), append(pn.w, s.w[kn]/s.a), append(pn.c, s.c[kn].scale(1/s.a))
		}
		pair.pen = append(pair.pen, pn)
	}
}

// rounding is the rounding of the forces of the contact: the penalty times the rounding of the positions (the gap and
// the slip are differences of them).
func (c *contactRun) rounding(u []float64) float64 {
	const eps = 16 * 0x1p-52
	out := 0.0
	for i := range c.items {
		it := &c.items[i]
		x := 0.0
		for _, nd := range it.nodes {
			x = math.Max(x, c.m.Nodes[nd].norm()+math.Abs(u[6*nd])+math.Abs(u[6*nd+1])+math.Abs(u[6*nd+2]))
		}
		out = math.Max(out, eps*it.pair.eps*it.d*x)
	}
	return out
}

// phi is the force of the master on the slave node, as the results give it: A·(t − p·n).
func (it *contactItem) phi() vec3 { return it.t.sub(it.n.scale(it.p)).scale(it.d) }

// forces adds the internal forces of the contact (the reactions of the nodes on the contact) to fint (6 per node):
// −A·(p·cᵢ + wᵢ·t) on node i (the gradient of ½·ε·A·⟨−g⟩², and the friction on the relative point).
func (c *contactRun) forces(fint []float64) {
	for i := range c.items {
		it := &c.items[i]
		for k, nd := range it.nodes {
			f := it.c[k].scale(it.p).add(it.t.scale(it.w[k])).scale(it.d)
			for a := range c.dim {
				fint[6*nd+a] -= f[a]
			}
		}
	}
}

// block is the tangent of an item between its nodes i and j, ∂fintᵢ/∂xⱼ (3 × 3, by rows): ε·A·cᵢ·cⱼᵀ of the normal,
// ε·A·wᵢ·wⱼ·P sticking, A·(μ·ε·wᵢ·t̂·cⱼᵀ + μ·p·ε/|t*|·wᵢ·wⱼ·(P − t̂·t̂ᵀ)) slipping.
func (it *contactItem) block(i, j int) [9]float64 {
	var k [9]float64
	mu, eps := it.pair.mu, it.pair.eps
	ci, cj, wi, wj, n := it.c[i], it.c[j], it.w[i], it.w[j], it.n
	if it.pair.wear > 0 { // the pressure falls with the gap and with the slip, by what wears
		cj = cj.scale(it.give).add(it.dir.scale(it.p * it.pair.wear * it.give * wj))
	}
	for a := range 3 {
		for b := range 3 {
			v := eps * ci[a] * cj[b]
			if it.rub {
				pab := -n[a] * n[b]
				if a == b {
					pab++
				}
				if !it.slip {
					v += eps * wi * wj * pab
				} else {
					th := it.th
					v += mu*eps*wi*th[a]*cj[b] + mu*it.p*eps/it.ttr*wi*wj*(pab-th[a]*th[b])
				}
			}
			k[a*3+b] = it.d * v
		}
	}
	return k
}

// each gives each item's tangent on its degrees of freedom (6·node + component), full, by rows.
func (c *contactRun) each(out func(dofs []int, k []float64)) {
	dim := c.dim
	for i := range c.items {
		it := &c.items[i]
		nn := len(it.nodes) * dim
		dofs := make([]int, nn)
		k := make([]float64, nn*nn)
		for p, np := range it.nodes {
			for a := range dim {
				dofs[p*dim+a] = 6*np + a
			}
			for q := range it.nodes {
				kb := it.block(p, q)
				for a := range dim {
					for b := range dim {
						k[(p*dim+a)*nn+q*dim+b] = kb[a*3+b]
					}
				}
			}
		}
		out(dofs, k)
	}
}

// symmetric adds the symmetric part of the tangent, by add of the problems (the upper triangle of the equations).
func (c *contactRun) symmetric(add func(dofs []int, kk func(i, j int) float64)) {
	c.each(func(dofs []int, k []float64) {
		n := len(dofs)
		add(dofs, func(i, j int) float64 { return (k[i*n+j] + k[j*n+i]) / 2 })
	})
}

// skew adds the part of the tangent that is not symmetric, on the degrees of freedom (6·node + component).
func (c *contactRun) skew(add func(di, dj int, x float64)) {
	c.each(func(dofs []int, k []float64) {
		n := len(dofs)
		for i := range n {
			for j := range n {
				if x := (k[i*n+j] - k[j*n+i]) / 2; x != 0 {
					add(dofs[i], dofs[j], x)
				}
			}
		}
	})
}

// commit keeps the state u (that of the last evaluation) as the one reached: its tractions, and where the nodes are.
func (c *contactRun) commit(u []float64) {
	copy(c.uc, u)
	if c.dual != nil {
		for _, dn := range c.dual.nodes {
			dn.was = vec3{}
			if dn.on {
				dn.was = dn.lh.sub(dn.n.scale(dn.lh.dot(dn.n)))
			}
			dn.worn, dn.wearing, dn.slid = dn.worn+dn.wearing, 0, 0
		}
	}
	before := map[*contactPair]map[int]bool{}
	for _, pair := range c.m.contacts {
		if pair.mu > 0 {
			before[pair] = pair.slid
			pair.held, pair.slid = map[int]vec3{}, map[int]bool{}
		}
	}
	for i := range c.items {
		it := &c.items[i]
		if it.worn > 0 {
			it.pair.worn[it.node] += it.worn
		}
		it.worn, it.slid = 0, 0
		if it.pair.mu > 0 {
			it.pair.held[it.node] = it.t
			// a node that slipped and has not moved since (a state kept again) slips still, as in the results
			it.pair.slid[it.node] = it.slip || it.rub && before[it.pair][it.node] && it.t.norm() >= it.pair.mu*it.p*(1-1e-9)
		}
	}
}

// contactNonlinear tells whether the contact takes the penalty: friction, self contact, geometry nonlinear, plasticity
// or the transient analysis.
func (m *Model) contactNonlinear() bool {
	for _, pair := range m.contacts {
		if pair.mu > 0 || pair.wear > 0 || pair.self || pair.method == "penalty" {
			return true
		}
	}
	return len(m.contacts) > 0 && (m.geo.on || m.plastic || m.Analysis == "transient")
}

// contactPenalty sets the penalty of a pair: penalty·E/h.
func (m *Model) contactPenalty(pair *contactPair) {
	e := math.Inf(1)
	size := math.Inf(1)
	for _, fs := range [][]facet{pair.slave, pair.master} {
		mean := 0.0
		for i := range fs {
			f := &fs[i]
			mean += m.facetSize(f) / float64(len(fs))
			el := m.elems[f.elem]
			if el.mat != nil && el.mat.E > 0 {
				e = math.Min(e, el.mat.E)
			} else if el.sec != nil {
				for _, l := range el.sec.layers {
					if l.matOf != nil && l.matOf.E > 0 {
						e = math.Min(e, l.matOf.E)
					}
				}
			}
		}
		size = math.Min(size, mean)
	}
	if math.IsInf(e, 1) {
		e = 1
	}
	pair.eps, pair.size = pair.penalty*e/size, size
	if pair.method == "dual" { // the c of its conditions, which its solution does not depend on
		pair.eps = dualScale * e / size
	}
}

// closedGap is the gap, over the size of the facets, below which a node takes the stiffness of the contact without
// its pressure (on the master as given): a body held by the contact alone has it from the start.
const closedGap = 1e-9

// defaultContactPenalty is the penalty of a pair, times E/h, when it gives none: the penetration under a pressure p
// is p·h/(100·E), a hundredth of the strain of the material times the size of its facets.
const defaultContactPenalty = 100

// contactGroups are, for the contact by the penalty, the nodes of the surfaces of each pair (both together), which it
// may couple in any way as they slide: the profile of the equations couples them all.
func (s *system) contactGroups() [][]int {
	m := s.m
	if !m.contactNL || s.per != 6 {
		return nil
	}
	var out [][]int
	for _, pair := range m.contacts {
		seen := map[int]bool{}
		var group []int
		for _, fs := range [][]facet{pair.slave, pair.master} {
			for _, f := range fs {
				for _, k := range f.nodes {
					if !seen[k] {
						seen[k] = true
						group = append(group, k)
					}
				}
			}
		}
		out = append(out, group)
	}
	return out
}

// contactSkew adds the part of the contact's tangent that is not symmetric on the equations (in the local axes of the
// supports), by add.
func (s *system) contactSkew(add func(i, j int, x float64)) {
	if s.con == nil || !s.con.slip {
		return
	}
	put := func(to func(i, j int, x float64)) {
		s.con.skew(func(di, dj int, x float64) {
			if ei, ej := s.eq[di], s.eq[dj]; ei >= 0 && ej >= 0 {
				to(ei, ej, x)
			}
		})
	}
	if len(s.skew) == 0 {
		put(add)
		return
	}
	k := newLUSkyline(s.k.first)
	put(k.add)
	localLU(s.skew, k, false)
	k.each(add)
}

func (p *geoProblem) contacting() bool { return p.s.con != nil }

// contactProfile is the profile of the tangent with the contact of the last evaluation: the base one (without the
// contact) with the nodes of each slave node in contact coupled, not all those of its surfaces (whose block, in a
// self contact or a surface met all along, makes the factorisation nearly dense). nil when it is current.
func (p *geoProblem) contactProfile(current []int) []int {
	s := p.s
	if s.con == nil || s.base == nil || len(s.base) != min(len(current), s.k.n) {
		return nil
	}
	first := append([]int(nil), s.base...)
	if dc := s.con.dual; dc != nil {
		first = dc.profile(first, s.eq)
	}
	for i := range s.con.items {
		it := &s.con.items[i]
		lo := math.MaxInt
		for _, n := range it.nodes {
			for a := range s.con.dim {
				if e := s.eq[6*n+a]; e >= 0 && e < lo {
					lo = e
				}
			}
		}
		for _, n := range it.nodes {
			for a := range s.con.dim {
				if e := s.eq[6*n+a]; e >= 0 && lo < first[e] {
					first[e] = lo
				}
			}
		}
	}
	if slices.Equal(first, current) {
		return nil
	}
	return first
}

// addContact adds the forces of the contact on the structure in the state now (ecContact).
func (p *geoProblem) addContact(f []float64, add func(i, j int, x float64)) {
	s := p.s
	s.con.evaluate(p.u)
	if f != nil {
		fint := make([]float64, len(p.u))
		s.con.forces(fint)
		for d, e := range s.eq {
			if e >= 0 {
				f[e] -= fint[d]
			}
		}
	}
	if add == nil {
		return
	}
	s.con.each(func(dofs []int, k []float64) {
		n := len(dofs)
		for i, di := range dofs {
			ei := s.eq[di]
			if ei < 0 {
				continue
			}
			for j, dj := range dofs {
				if ej := s.eq[dj]; ej >= 0 && k[i*n+j] != 0 {
					add(ei, ej, -k[i*n+j])
				}
			}
		}
	})
}

func (p *geoProblem) commitContact() {
	p.s.con.evaluate(p.u)
	p.s.con.commit(p.u)
}

// penaltyMode tells whether a pair is taken by the penalty (it has its penalty, set when the model needs it).
func (pair *contactPair) penaltyMode() bool { return pair.eps > 0 }

// pairForces are the forces of the master on the slave of each pair, in the last evaluation (nil: no contact).
func (s *system) pairForces() [][3]float64 {
	if s.con == nil {
		return nil
	}
	if s.con.dual != nil {
		s.con.dual.report()
	}
	out := make([][3]float64, len(s.m.contacts))
	for i, pair := range s.m.contacts {
		for _, c := range pair.nodes {
			for d := range 3 {
				out[i][d] += c.force[d]
			}
		}
	}
	return out
}
