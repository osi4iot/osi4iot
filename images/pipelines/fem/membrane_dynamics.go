package fem

import (
	"context"
	"fmt"
	"math"
	"reflect"
	"time"
)

// The dynamics of the membrane analysis (analysis dt and steps): the fabric, the cables and the air of the chambers
// moving under loads that vary in time, integrated by the energy-conserving scheme of energy.go. Each part has its
// strain energy:
//
//   - a membrane, A₀·W(E) of its Green strain, W = ½·E·D·E when taut; wrinkled, the relaxed energy of tension field
//     theory, ½·σ²·(a·C·a) of the tension σ along the wrinkles (whose derivative is the stress of stressHint), plus
//     the residual stiffness; slack, the residual stiffness only;
//   - a cable, L₀·½·EA·(λ − 1)² of its stretch λ = l/L₀ (times the residual stiffness when slack), as a function of its
//     Green strain (λ² − 1)/2;
//   - a chamber, of its volume V: −p·V open (a fan keeps p), patm·V − (p + patm)·V₀·ln V closed (Boyle).
//
// The Green strains are quadratic in the positions, so f̃ = Bₘᵀ·S̃ with S̃ Gonzalez's discrete derivative of W, and the
// work of the internal forces in a step is exactly the change of W: wrinkling and slackening, which make W a function
// with jumps of its curvature, do not spoil the balance of energy. The mass is lumped (μ·A₀/3 at each node of a
// membrane, μ·L₀/2 of a cable). The chambers are inflated first, statically (and with initial: static the structure
// is brought to equilibrium under the loads at t = 0); then the loads with a function vary with it, the rest are
// constant. The pressures of loads keep their direction on the shape at the start of the dynamics (as in the static
// analysis); those of the chambers follow the fabric.

// memDynamics holds the keys of the membrane dynamics.
type memDynamics struct {
	dt         float64
	steps      int
	damping    dampingSpec
	fromStatic bool
	every      int
	history    []historySpec
	timed      []*memTimed
}

// memTimed is the sum of the loads with one time function.
type memTimed struct {
	fn    *timeFunction
	name  string
	nodal []vec3
	p     []float64
	pf    []float64 // the pressures that follow the membranes
}

// timed gives the loads of a function, made on first use.
func (mm *membraneModel) timed(name string, f *timeFunction, nn, ne int) *memTimed {
	for _, x := range mm.dyn.timed {
		if x.name == name {
			return x
		}
	}
	x := &memTimed{fn: f, name: name, nodal: make([]vec3, nn), p: make([]float64, ne), pf: make([]float64, ne)}
	mm.dyn.timed = append(mm.dyn.timed, x)
	return x
}

// readDynamics reads the keys of the dynamics in analysis, when it has dt or steps.
func (mm *membraneModel) readDynamics(a *object) {
	if !a.has("dt") && !a.has("steps") {
		return
	}
	d := &memDynamics{every: 1}
	d.dt = positive(a, "dt")
	if math.IsNaN(d.dt) {
		a.fail("dt", "is required by the membrane dynamics")
	}
	if d.steps = a.integer("steps", 0, 1, maxSteps); d.steps == 0 {
		a.fail("steps", "is required by the membrane dynamics (from 1 to %d)", maxSteps)
	}
	dd := &dynamics{method: "direct"}
	readDamping(a, dd)
	switch dd.damping.kind {
	case "ratios":
		a.fail("damping", "the membrane dynamics takes rayleigh, or a ratio with f1 and f2")
	case "ratio":
		if dd.damping.f1 == 0 {
			a.fail("damping", "a ratio needs f1 and f2 in the membrane dynamics (it has no modes): the Rayleigh damping that gives the ratio at both")
		}
	}
	d.damping = dd.damping
	if a.has("initial") {
		d.fromStatic = a.oneOf("initial", "rest", "rest", "static") == "static"
	}
	mm.dyn = d
}

// rayleigh is the damping of the dynamics.
func (d *memDynamics) rayleigh() Rayleigh {
	s := d.damping
	switch s.kind {
	case "rayleigh":
		return *s.rayleigh
	case "frequencies":
		return *rayleighFrom(s.f1, s.x1, s.f2, s.x2)
	case "ratio":
		return *rayleighFrom(s.f1, s.ratio, s.f2, s.ratio)
	}
	return Rayleigh{}
}

var memNodeFields = []string{"ux", "uy", "uz", "u", "vx", "vy", "vz", "ax", "ay", "az"}

// readOutput reads output: every, and the histories of nodes and elements.
func (mm *membraneModel) readOutput(o *object, s *selector) {
	if !o.has("output") {
		return
	}
	out := newObject("output", o.get("output"), o.e)
	defer out.done()
	d := mm.dyn
	d.every = out.integer("every", 1, 1, maxSteps)
	out.objects("history", func(c *object) {
		var h historySpec
		valid := memNodeFields
		if c.has("nodes") {
			h.nodes = s.nodes(c, "nodes")
		} else {
			h.elems = s.elements(c, "elements")
			valid = []string{"N", "Nx", "Ny", "Nxy", "N1", "N2", "state"}
		}
		names := c.array("fields")
		if len(names) == 0 {
			c.fail("fields", "is required: some of %v", valid)
		}
		for _, v := range names {
			name, _ := v.(string)
			ok := false
			for _, x := range valid {
				ok = ok || x == name
			}
			if !ok {
				c.fail("fields", "%v is not one of %v", v, valid)
				continue
			}
			for _, k := range h.elems {
				if cable := mm.el[k].cable; cable != (name == "N") {
					c.fail("fields", "element %d is %s, which has no %s (N: cables; Nx, Ny, Nxy, N1, N2, state: membranes)", k,
						map[bool]string{true: "a cable", false: "a membrane"}[cable], name)
					break
				}
			}
			x := h
			x.field = name
			d.history = append(d.history, x)
		}
	})
}

// --- the parts ---

type membraneItem struct {
	s *memState
	k int
}

func (it membraneItem) elem() *memElem { return &it.s.mm.el[it.k] }

func (it membraneItem) dofs() []int {
	x := it.elem()
	out := make([]int, 0, 9)
	for _, n := range x.n {
		out = append(out, 3*n, 3*n+1, 3*n+2)
	}
	return out
}

func (it membraneItem) strain() (d, b []float64) {
	x := it.elem()
	var F [2]vec3
	for a, nd := range x.n {
		F[0] = F[0].add(it.s.x[nd].scale(x.g[a][0]))
		F[1] = F[1].add(it.s.x[nd].scale(x.g[a][1]))
	}
	d = []float64{(F[0].dot(F[0]) - 1) / 2, (F[1].dot(F[1]) - 1) / 2, F[0].dot(F[1])}
	b = make([]float64, 27)
	for a := range 3 {
		ga := x.g[a]
		rows := [3]vec3{F[0].scale(ga[0]), F[1].scale(ga[1]), F[1].scale(ga[0]).add(F[0].scale(ga[1]))}
		for r, v := range rows {
			for i := range 3 {
				b[r*9+3*a+i] = v[i]
			}
		}
	}
	return d, b
}

func (it membraneItem) law(d []float64) ([]float64, float64) {
	x := it.elem()
	S, w := x.stressEnergy([3]float64{d[0], d[1], d[2]}, it.s.th[it.k])
	return []float64{x.A0 * S[0], x.A0 * S[1], x.A0 * S[2]}, x.A0 * w
}

func (it membraneItem) stiffness(d []float64) []float64 {
	x := it.elem()
	t := x.dStress([3]float64{d[0], d[1], d[2]}, it.s.th[it.k])
	out := make([]float64, 9)
	for i := range 3 {
		for j := range 3 {
			out[3*i+j] = x.A0 * t[i][j]
		}
	}
	return out
}

func (it membraneItem) geometric(s []float64, add func(i, j int, v float64)) {
	x := it.elem()
	for a := range 3 {
		for b := range 3 {
			ga, gb := x.g[a], x.g[b]
			v := s[0]*ga[0]*gb[0] + s[1]*ga[1]*gb[1] + s[2]*(ga[0]*gb[1]+ga[1]*gb[0])
			for i := range 3 {
				add(3*a+i, 3*b+i, v)
			}
		}
	}
}

func (it membraneItem) linear() bool  { return false }
func (it membraneItem) size() float64 { return 0 }

type cableItem struct {
	s  *memState
	k  int
	x0 vec3 // the cable as given, from its first node to the second
}

func (it cableItem) elem() *memElem { return &it.s.mm.el[it.k] }

func (it cableItem) dofs() []int {
	n := it.elem().n
	return []int{3 * n[0], 3*n[0] + 1, 3*n[0] + 2, 3 * n[1], 3*n[1] + 1, 3*n[1] + 2}
}

// strain is the Green strain (l² − L₀²)/(2·L₀²), from the change of the chord (l² − L₀² = 2·X·Δu + Δu·Δu, without the
// cancellation of l² − L₀²).
func (it cableItem) strain() (d, b []float64) {
	x := it.elem()
	ch := it.s.x[x.n[1]].sub(it.s.x[x.n[0]])
	du := ch.sub(it.x0)
	l2 := x.L0 * x.L0
	d = []float64{(2*it.x0.dot(du) + du.dot(du)) / (2 * l2)}
	b = make([]float64, 6)
	for i := range 3 {
		b[i], b[3+i] = -ch[i]/l2, ch[i]/l2
	}
	return d, b
}

// law: W = L₀·½·EA·(λ − 1)², S = dW/dε = L₀·EA·(λ − 1)/λ (λ − 1 = 2ε/(λ + 1), without cancellation).
func (it cableItem) law(d []float64) ([]float64, float64) {
	x := it.elem()
	lam := math.Sqrt(math.Max(1+2*d[0], 1e-12))
	e := 2 * d[0] / (lam + 1)
	k := x.EA
	if e < 0 {
		k *= residualStiffness
	}
	return []float64{x.L0 * k * e / lam}, x.L0 * k * e * e / 2
}

func (it cableItem) stiffness(d []float64) []float64 {
	x := it.elem()
	lam := math.Sqrt(math.Max(1+2*d[0], 1e-12))
	k := x.EA
	if lam < 1 {
		k *= residualStiffness
	}
	return []float64{x.L0 * k / (lam * lam * lam)}
}

func (it cableItem) geometric(s []float64, add func(i, j int, v float64)) {
	x := it.elem()
	g := s[0] / (x.L0 * x.L0)
	for c := range 3 {
		add(c, c, g)
		add(3+c, 3+c, g)
		add(c, 3+c, -g)
		add(3+c, c, -g)
	}
}

func (it cableItem) linear() bool  { return false }
func (it cableItem) size() float64 { return it.elem().L0 }

// chamberItem is the air of a chamber; its measure is its volume (with the sign that makes it positive).
type chamberItem struct {
	s     *memState
	i     int
	nodes []int       // the nodes of its walls
	local map[int]int // node → its index in nodes
}

func newChamberItem(s *memState, i int) *chamberItem {
	it := &chamberItem{s: s, i: i, local: map[int]int{}}
	for _, k := range s.mm.chambers[i].elems {
		for _, n := range s.mm.el[k].n {
			if _, ok := it.local[n]; !ok {
				it.local[n] = len(it.nodes)
				it.nodes = append(it.nodes, n)
			}
		}
	}
	return it
}

func (it *chamberItem) dofs() []int {
	out := make([]int, 0, 3*len(it.nodes))
	for _, n := range it.nodes {
		out = append(out, 3*n, 3*n+1, 3*n+2)
	}
	return out
}

// nzPerm: ∂²n_z/∂x_a∂y_b of twice the area projected on the floor, n_z = Σ x_a·(y_b − y_c) over (a, b, c) cyclic.
var nzPerm = [3][3]float64{{0, 1, -1}, {-1, 0, 1}, {1, -1, 0}}

// strain: V = Σ (z̄ − ground)·n_z/2 over the walls (mm.volume), and its exact gradient.
func (it *chamberItem) strain() (d, b []float64) {
	mm := it.s.mm
	ch := &mm.chambers[it.i]
	b = make([]float64, 3*len(it.nodes))
	v := 0.0
	for _, k := range ch.elems {
		n := mm.el[k].n
		p := [3]vec3{it.s.x[n[0]], it.s.x[n[1]], it.s.x[n[2]]}
		var dx, dy [3]float64 // ∂n_z/∂x_a, ∂n_z/∂y_a
		nz := 0.0
		for a := range 3 {
			for c := range 3 {
				dx[a] += nzPerm[a][c] * p[c][1]
				dy[a] += nzPerm[c][a] * p[c][0]
			}
			nz += p[a][0] * dx[a]
		}
		h := (p[0][2]+p[1][2]+p[2][2])/3 - ch.ground
		v += h * nz / 2
		for a := range 3 {
			j := 3 * it.local[n[a]]
			b[j] += ch.sign * h * dx[a] / 2
			b[j+1] += ch.sign * h * dy[a] / 2
			b[j+2] += ch.sign * nz / 6
		}
	}
	return []float64{ch.sign * v}, b
}

func (it *chamberItem) law(d []float64) ([]float64, float64) {
	mm := it.s.mm
	v := d[0]
	if !it.s.closed[it.i] {
		p := mm.chambers[it.i].p
		return []float64{-p}, -p * v
	}
	if !(v > 0) {
		return []float64{math.NaN()}, math.NaN()
	}
	pv := it.s.pv[it.i]
	return []float64{mm.patm - pv/v}, mm.patm*v - pv*math.Log(v)
}

func (it *chamberItem) stiffness(d []float64) []float64 {
	if !it.s.closed[it.i] || !(d[0] > 0) {
		return []float64{0}
	}
	return []float64{it.s.pv[it.i] / (d[0] * d[0])}
}

// geometric: S·∂²V, wall by wall (it couples only the nodes of each wall).
func (it *chamberItem) geometric(s []float64, add func(i, j int, v float64)) {
	mm := it.s.mm
	ch := &mm.chambers[it.i]
	c := s[0] * ch.sign
	for _, k := range ch.elems {
		n := mm.el[k].n
		p := [3]vec3{it.s.x[n[0]], it.s.x[n[1]], it.s.x[n[2]]}
		h := (p[0][2]+p[1][2]+p[2][2])/3 - ch.ground
		var dx, dy [3]float64
		for a := range 3 {
			for e := range 3 {
				dx[a] += nzPerm[a][e] * p[e][1]
				dy[a] += nzPerm[e][a] * p[e][0]
			}
		}
		for a := range 3 {
			ja := 3 * it.local[n[a]]
			for bb := range 3 {
				jb := 3 * it.local[n[bb]]
				// ∂²/∂x_a∂y_b = h/2·perm[a][b]; ∂²/∂z_a∂x_b = (∂n_z/∂x_b)/6; ∂²/∂z_a∂y_b = (∂n_z/∂y_b)/6
				xy := c * h / 2 * nzPerm[a][bb]
				add(ja, jb+1, xy)
				add(jb+1, ja, xy)
				add(ja+2, jb, c*dx[bb]/6)
				add(jb, ja+2, c*dx[bb]/6)
				add(ja+2, jb+1, c*dy[bb]/6)
				add(jb+1, ja+2, c*dy[bb]/6)
			}
		}
	}
}

func (it *chamberItem) linear() bool  { return !it.s.closed[it.i] }
func (it *chamberItem) size() float64 { return 0 }
func (it *chamberItem) wide() bool    { return true }

// memBody is the membrane structure for the energy-conserving integration.
type memBody struct {
	memProblem
	parts []ecItem
	floor float64
}

// following tells whether there are pressures that follow the membranes (ecFollower); their load cases are 0 (those
// without a function) and i + 1 (those of the function dyn.timed[i]).
func (b *memBody) following() bool {
	if b.s.mm.pf != nil {
		return true
	}
	for _, x := range b.s.mm.dyn.timed {
		for _, p := range x.pf {
			if p != 0 {
				return true
			}
		}
	}
	return false
}

// followAt is the pressure that follows each membrane with the factors of the cases given.
func (b *memBody) followAt(scale func(cas int) float64) []float64 {
	mm := b.s.mm
	out := make([]float64, len(mm.el))
	if mm.pf != nil {
		sc := scale(0)
		for k, p := range mm.pf {
			out[k] = sc * p
		}
	}
	for i, x := range mm.dyn.timed {
		if sc := scale(i + 1); sc != 0 {
			for k, p := range x.pf {
				out[k] += sc * p
			}
		}
	}
	return out
}

// addFollowers adds the forces of the follower pressures on the shape now, p·c/6 at each node, and their derivative.
func (b *memBody) addFollowers(scale func(cas int) float64, f []float64, add func(i, j int, x float64)) {
	s, eq := b.s, b.sys.eq
	for k, pk := range b.followAt(scale) {
		x := &s.mm.el[k]
		if pk == 0 || x.cable {
			continue
		}
		if f != nil {
			p0, p1, p2 := s.x[x.n[0]], s.x[x.n[1]], s.x[x.n[2]]
			an := p1.sub(p0).cross(p2.sub(p0)).scale(pk / 6)
			for _, nd := range x.n {
				for c := range 3 {
					if e := eq[nd][c]; e >= 0 {
						f[e] += an[c]
					}
				}
			}
		}
		if add == nil {
			continue
		}
		s.pressureBlocks(x, pk, false, func(a, c int, m mat3) {
			for i := range 3 {
				ei := eq[x.n[a]][i]
				if ei < 0 {
					continue
				}
				for j := range 3 {
					if ej := eq[x.n[c]][j]; ej >= 0 && m[i][j] != 0 {
						add(ei, ej, m[i][j])
					}
				}
			}
		})
	}
}

func (b *memBody) items() []ecItem        { return b.parts }
func (b *memBody) equation(dof int) int   { return b.sys.eq[dof/3][dof%3] }
func (b *memBody) component(dof int) int  { return dof % 3 }
func (b *memBody) roundingFloor() float64 { return b.floor }

func (b *memBody) increment(from any, dq []float64) {
	x0 := from.([]vec3)
	for nd := range b.s.x {
		for d := range 3 {
			if e := b.sys.eq[nd][d]; e >= 0 {
				dq[e] = b.s.x[nd][d] - x0[nd][d]
			}
		}
	}
	localDisp(b.sys.skew, dq)
}

// newMemBody makes the parts, and the rounding of the internal forces over the tolerance: the Green strains come
// from the positions, which round to eps·|x| (|x| the size of the coordinates, not of the element).
func newMemBody(m *Model, s *memState, sys *memSystem) *memBody {
	mm := s.mm
	b := &memBody{memProblem: memProblem{s: s, sys: sys, all: true, to: 1}}
	big := 0.0
	for _, p := range m.Nodes {
		big = math.Max(big, p.norm())
	}
	const eps = 16 * 0x1p-52
	for k := range mm.el {
		x := &mm.el[k]
		if x.cable {
			b.parts = append(b.parts, cableItem{s: s, k: k, x0: m.Nodes[x.n[1]].sub(m.Nodes[x.n[0]])})
			b.floor = math.Max(b.floor, eps*x.EA*big/x.L0)
			continue
		}
		b.parts = append(b.parts, membraneItem{s: s, k: k})
		g := 0.0
		for _, ga := range x.g {
			g = math.Max(g, math.Hypot(ga[0], ga[1]))
		}
		b.floor = math.Max(b.floor, eps*math.Max(x.D[0][0], x.D[1][1])*big*g*g*x.A0)
	}
	for i := range mm.chambers {
		b.parts = append(b.parts, newChamberItem(s, i))
	}
	b.floor /= mm.tol
	return b
}

// stressEnergy is stressHint's stress with the strain energy per area whose derivative it is.
func (x *memElem) stressEnergy(E [3]float64, hint float64) (S [3]float64, w float64) {
	S, st, _, th := x.stressHint(E, hint)
	de := mul3(x.D, E)
	switch st {
	case 0:
		return S, dot3(E, de) / 2
	case 1:
		// the relaxed energy ½·σ²·(a·C·a), σ the tension along th (S = (1 − r)·σ·a + r·D·E)
		c, sn := math.Cos(th), math.Sin(th)
		a := [3]float64{c * c, sn * sn, c * sn}
		sig := (S[0] + S[1] - residualStiffness*(de[0]+de[1])) / (1 - residualStiffness)
		return S, (1-residualStiffness)*sig*sig*dot3(a, mul3(x.C, a))/2 + residualStiffness*dot3(E, de)/2
	}
	return S, residualStiffness * dot3(E, de) / 2
}

// lumpedMass is the mass of each equation: μ·A₀/3 at each node of a membrane, μ·L₀/2 at each end of a cable.
func (s *memState) lumpedMass(sys *memSystem) []float64 {
	mm := s.mm
	out := make([]float64, sys.n)
	for _, x := range mm.el {
		k, w := 3, x.mu*x.A0/3
		if x.cable {
			k, w = 2, x.mu*x.L0/2
		}
		for _, n := range x.n[:k] {
			for d := range 3 {
				if e := sys.eq[n][d]; e >= 0 {
					out[e] += w
				}
			}
		}
	}
	return out
}

// pressureLoads is the nodal equivalent of the pressures p of the elements on the shape now (p · area vector / 3).
func (s *memState) pressureLoads(p []float64) []vec3 {
	out := make([]vec3, len(s.x))
	for k, pk := range p {
		if x := &s.mm.el[k]; pk != 0 && !x.cable {
			p0, p1, p2 := s.x[x.n[0]], s.x[x.n[1]], s.x[x.n[2]]
			an := p1.sub(p0).cross(p2.sub(p0)).scale(pk / 6)
			for _, nd := range x.n {
				out[nd] = out[nd].add(an)
			}
		}
	}
	return out
}

// solveMembraneDynamics is the membrane analysis with dt and steps.
func solveMembraneDynamics(ctx context.Context, m *Model) (*Result, error) {
	begin := time.Now()
	mm, d := m.mem, m.mem.dyn
	n := len(m.Nodes)
	s, size := newMemState(m)
	sys, ns := s.numbering(m)
	ns.maxStep = size
	if dl, ok := ctx.Deadline(); ok {
		ns.soft = begin.Add(dl.Sub(begin) * 85 / 100)
	}
	v0 := make([]float64, len(mm.chambers))
	for i := range mm.chambers {
		v0[i] = math.Abs(mm.volume(s.x, &mm.chambers[i]))
	}
	conv := &Convergence{}
	// the chambers inflated, statically
	if len(mm.chambers) > 0 {
		if err := ns.ramp(ctx, &memProblem{s: s, sys: sys, to: 1}, conv); err != nil {
			if err == errNoConvergence {
				return nil, &SolveError{fmt.Sprintf("the chambers could not be inflated beyond %.0f%% of their pressure: the structure may be a "+
					"mechanism without the air (check the supports and that the walls close each chamber)", 100*conv.Load)}
			}
			return nil, err
		}
		for i := range mm.chambers {
			v0[i] = math.Abs(mm.volume(s.x, &mm.chambers[i]))
			if mm.chambers[i].closed {
				s.closed[i] = true
				s.pv[i] = (mm.chambers[i].p + mm.patm) * v0[i]
			}
		}
	}
	// the loads: the pressures of loads on the shape at the start, keeping their direction
	constDead := s.pressureLoads(mm.p)
	timed := make([][]vec3, len(d.timed))
	for i, x := range d.timed {
		timed[i] = s.pressureLoads(x.p)
		for nd := range timed[i] {
			timed[i][nd] = timed[i][nd].add(x.nodal[nd])
		}
	}
	// dead(t): the loads besides the constant nodal ones (mm.nodal) and the weight, which forces() adds
	dead := func(t float64) []vec3 {
		out := append([]vec3(nil), constDead...)
		for i, x := range d.timed {
			if f := x.fn.at(t); f != 0 {
				for nd, v := range timed[i] {
					out[nd] = out[nd].add(v.scale(f))
				}
			}
		}
		return out
	}
	// the factors of the load cases of the follower pressures at t (memBody.following)
	factor := func(t float64, cas int) float64 {
		if cas == 0 {
			return 1
		}
		return d.timed[cas-1].fn.at(t)
	}
	followAt := func(t float64) []float64 {
		if mm.pf == nil && len(d.timed) == 0 {
			return nil
		}
		return (&memBody{memProblem: memProblem{s: s, sys: sys, all: true, to: 1}}).followAt(func(cas int) float64 { return factor(t, cas) })
	}
	if d.fromStatic {
		// without chambers, the own weight first, alone (weightFirst)
		if s.weightFirst = len(mm.chambers) == 0 && mm.gravity != (vec3{}); s.weightFirst {
			if err := ns.ramp(ctx, &memProblem{s: s, sys: sys, to: 1}, conv); err != nil {
				if err == errNoConvergence {
					return nil, &SolveError{fmt.Sprintf("initial: static: the structure could not carry its own weight beyond %.0f%% of it: "+
						"it may be a mechanism (check the supports)", 100*conv.Load)}
				}
				return nil, err
			}
		}
		s.dead, s.pf = dead(0), followAt(0)
		conv.Load = 0
		if err := ns.ramp(ctx, &memProblem{s: s, sys: sys, all: true, to: 1}, conv); err != nil {
			if err == errNoConvergence {
				return nil, &SolveError{fmt.Sprintf("initial: static found no equilibrium beyond %.0f%% of the loads at t = 0", 100*conv.Load)}
			}
			return nil, err
		}
	}
	weight := make([]vec3, n)
	for _, x := range mm.el {
		k, w := 3, mm.gravity.scale(x.mu*x.A0/3)
		if x.cable {
			k, w = 2, mm.gravity.scale(x.mu*x.L0/2)
		}
		for _, nd := range x.n[:k] {
			weight[nd] = weight[nd].add(w)
		}
	}
	load := func(t float64) []float64 {
		f := make([]float64, sys.n)
		dl := dead(t)
		for nd := range dl {
			v := dl[nd].add(mm.nodal[nd]).add(weight[nd])
			for c := range 3 {
				if e := sys.eq[nd][c]; e >= 0 {
					f[e] = v[c]
				}
			}
		}
		return f
	}
	body := newMemBody(m, s, sys)
	ray := d.rayleigh()
	ec := newECDynamics(body, sys.n, ns.first, nil, s.lumpedMass(sys), ray.Alpha, ray.Beta)
	ec.axes = sys.skew
	ec.factor = factor
	ns.tol = mm.tol

	res := &Result{Time: []float64{}}
	series := make([]*Series, len(d.history))
	for i, h := range d.history {
		series[i] = &Series{Nodes: h.nodes, Elements: h.elems, Field: h.field, spec: h}
	}
	beginSeries(series)
	energy := &EnergyHistory{}
	work, lost := 0.0, 0.0
	nodeVec := func(x []float64) []vec3 {
		out := make([]vec3, n)
		for nd := range out {
			for c := range 3 {
				if e := sys.eq[nd][c]; e >= 0 {
					out[nd][c] = x[e]
				}
			}
		}
		return out
	}
	// the frames of the viewer's animation: at most 40, evenly over the steps kept
	kept := d.steps/d.every + 1
	frameEvery := max(1, (kept+39)/40)
	var frames []*Result
	var frameTimes []float64
	v := make([]float64, sys.n)
	var acc []float64
	record := func(i int, t float64) {
		s.dead, s.pf = dead(t), followAt(t)
		s.forces(true) // the stresses, and the direction of the wrinkles where the next step looks for them
		keep := i%d.every == 0 || i == d.steps
		vel, ac := nodeVec(v), nodeVec(acc)
		var row []float64
		for _, x := range series {
			for _, nd := range x.spec.nodes {
				var val float64
				switch f := x.spec.field; f {
				case "u":
					val = s.x[nd].sub(m.Nodes[nd]).norm()
				default:
					dof, order := nodeField(f)
					switch order {
					case 0:
						val = s.x[nd][dof] - m.Nodes[nd][dof]
					case 1:
						val = vel[nd][dof]
					default:
						val = ac[nd][dof]
					}
				}
				row = append(row, val)
			}
			for _, k := range x.spec.elems {
				row = append(row, s.memValue(k, x.spec.field))
			}
		}
		track(series, row, i == 0, t, keep)
		if keep {
			res.Time = append(res.Time, t)
			energy.add(ec.kinetic(v), ec.strainEnergy(), work, lost)
			if j := len(res.Time) - 1; j%frameEvery == 0 || i == d.steps {
				frames = append(frames, s.frame(m))
				frameTimes = append(frameTimes, t)
			}
		}
	}
	acc = ec.initial(ctx, load(0), v)
	record(0, 0)
	reached := d.steps
	for i := 1; i <= d.steps; i++ {
		v1, a1, w, l, err := ec.step(ctx, ns, conv, float64(i-1)*d.dt, d.dt, v, load, 0)
		if err == errNoConvergence {
			reached = i - 1
			break
		}
		if err != nil {
			return nil, err
		}
		v, acc = v1, a1
		work, lost = work+w, lost+l
		record(i, float64(i)*d.dt)
	}
	if reached < d.steps && (len(frameTimes) == 0 || frameTimes[len(frameTimes)-1] != float64(reached)*d.dt) {
		frames = append(frames, s.frame(m))
		frameTimes = append(frameTimes, float64(reached)*d.dt)
	}
	conv.Converged = reached == d.steps
	conv.Load = float64(reached) / float64(d.steps)
	s.dead, s.pf = dead(float64(reached)*d.dt), followAt(float64(reached)*d.dt)
	s.forces(true)
	r := s.results(m, v0, *conv)
	r.Solver, r.Time, r.History, r.Energy = "energy-conserving", res.Time, series, energy
	r.frames, r.frameTimes = frames, frameTimes
	endSeries(series, r.Summary)
	energy.finish()
	if !conv.Converged {
		why := "Newton did not converge even with a 64th of dt"
		if conv.TimedOut {
			why = "the time limit stopped it"
		}
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis stopped at t = %.4g, step %d of %d: %s; the results are those up to then",
			float64(reached)*d.dt, reached, d.steps, why))
	}
	if !finite(reflect.ValueOf(r)) {
		return nil, &SolveError{"the results overflow: check the magnitudes of the model"}
	}
	r.TimeMs = float64(time.Since(begin).Microseconds()) / 1000
	return r, nil
}

// memValue is a field of an element in the state of the last forces().
func (s *memState) memValue(k int, field string) float64 {
	if field == "N" {
		return s.T[k]
	}
	S := s.S[k]
	h, rr := (S[0]+S[1])/2, math.Hypot((S[0]-S[1])/2, S[2])
	switch field {
	case "Nx":
		return S[0]
	case "Ny":
		return S[1]
	case "Nxy":
		return S[2]
	case "N1":
		return h + rr
	case "N2":
		return h - rr
	}
	return float64(s.state[k])
}

// frame is what the viewer draws of the state now (of the last forces()): the displacements, N1, N2 and the state of
// the membranes, the tension of the cables.
func (s *memState) frame(m *Model) *Result {
	n, ne := len(m.Nodes), len(s.mm.el)
	r := &Result{Nodes: map[string][]float64{}}
	for c, name := range []string{"ux", "uy", "uz"} {
		u := make([]float64, n)
		for nd := range u {
			u[nd] = s.x[nd][c] - m.Nodes[nd][c]
		}
		r.Nodes[name] = u
	}
	mr := &MembraneResults{N1: make([]*float64, ne), N2: make([]*float64, ne), State: make([]*float64, ne)}
	er := &ElementResults{N: make([][]float64, ne)}
	for k, x := range s.mm.el {
		if x.cable {
			er.N[k] = []float64{s.T[k], s.T[k]}
			continue
		}
		n1, n2, st := s.memValue(k, "N1"), s.memValue(k, "N2"), float64(s.state[k])
		mr.N1[k], mr.N2[k], mr.State[k] = &n1, &n2, &st
	}
	r.Membranes, r.Elements = mr, er
	return r
}
