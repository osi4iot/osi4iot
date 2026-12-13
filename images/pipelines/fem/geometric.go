package fem

import (
	"context"
	"fmt"
	"math"
	"slices"
	"time"
)

// Geometric nonlinearity of the static analysis (analysis.geometry "nonlinear"): large displacements and rotations,
// small strains, solved by the Newton solver (newton.go) in load steps. The elements, as M. A. Crisfield, "Non-linear
// Finite Element Analysis of Solids and Structures", vol. 1 (1991):
//   - TRUSS2D and TRUSS3D: total Lagrangian (§3.3): the Green strain ε = (l² − L²)/(2·L²), the second Piola–Kirchhoff
//     force N = EA·(ε − α·ΔT), internal forces N/L·(x₂ − x₁) and tangent EA/L³·(x₂₁·x₂₁ᵀ) + N/L·I on each pair of nodes.
//   - FRAME2D: the co-rotational Euler–Bernoulli beam (§7.3): the linear beam in axes that follow the chord of each
//     sub-element; local u = (l² − L²)/(l + L), θᵢ = rᵢ − (β − β₀), the consistent tangent Bᵀ·D·B + N/l·z·zᵀ + (M₁ +
//     M₂)/l²·(r·zᵀ + z·rᵀ), which is symmetric.
//   - FRAME3D and SHELL3D: the element-independent co-rotational formulation of Felippa and Haugen (corotational.go),
//     with the rotations of the nodes as matrices.
//   - the 2D and 3D continuum: total Lagrangian, with Saint Venant–Kirchhoff's material (continuum.go).
//
// The loads are dead: they keep the size and direction they have on the geometry given (the distributed loads of the
// frames enter as their nodal equivalents there), unless they are followers (follower.go). They, the prescribed
// displacements and the changes of temperature all grow together with the load factor. Springs stay linear.

// geoTruss is a truss element of the nonlinear analysis.
type geoTruss struct {
	el    *element
	k     int // the element
	n     [2]int
	L, ea float64
	n0    float64    // EA·α·ΔT
	load  [6]float64 // its loads on the nodes (translations), at full load
	N     float64    // the axial force (true, l/L times the second Piola–Kirchhoff one) of the last evaluation
}

// geoBeam is a sub-element of a FRAME2D bar.
type geoBeam struct {
	el        *element
	sub       *subElement
	n         [2]int
	L, beta0  float64
	ea, ei    float64
	k4, k2    float64     // the bending stiffness of the ends, ei·(4+Φ)/(1+Φ) and ei·(2−Φ)/(1+Φ) (Timoshenko; 4ei, 2ei)
	n0, mz0   float64     // thermal actions, at full load
	load      [12]float64 // the nodal equivalents of its loads in the local axes given, at full load
	N, M1, M2 float64     // of the last evaluation
	l, beta   float64
	th        [2]float64 // the local rotations of the last evaluation
}

type geoProblem struct {
	s        *system
	x0       []vec3 // the position of every node, hidden ones included
	trusses  []*geoTruss
	beams    []*geoBeam
	corots   []*geoCorot
	solids   []*geoSolid
	solidOf  map[*element]*geoSolid
	beamOf   map[*subElement]*geoBeam
	trussOf  map[int]*geoTruss
	corotOf  map[*element]*geoCorot // SHELL3D
	corotSub map[*subElement]*geoCorot
	F        []float64 // the loads on every degree of freedom, at full load
	fixed    []float64 // the prescribed values, at full load
	u        []float64 // the displacements now (in 3D, the rotation vectors of rot)
	rot      []mat3    // in 3D, the rotation of every node
	fixedRot map[int]vec3
	fint     []float64   // the internal forces of the last evaluation (springs included)
	joints   []*geoJoint // the joints of frames held by a penalty (3D; hinges.go)
	r        []float64   // the out-of-balance forces on the equations
	scale    float64
	floor    float64 // a scale of the forces at full load from the prescribed values, for a structure without loads
	noise    float64 // the rounding of the internal forces, over the tolerance: a residual below it is converged
	lam      float64
	size     float64 // the length of a step that is "large", for stepLength
	follow   []*follower
	followOf map[*subElement][]*follower // the follower loads along each sub-element of a frame
	fscale   []float64                   // the factor of each load case now (transient); nil: 1
	fol      []float64                   // what the follower loads add now to the dead loads F (f − f on the shape given), at full load
	// the fixed loads (fixed: true), not multiplied by the load factor: on every degree of freedom, and along the
	// sub-elements of the frames; mu is their factor now (1, or the load factor of the first stage, which applies them)
	Ff     []float64
	subF   map[*subElement]*fixedSub
	stage1 bool
	mu     float64
}

// fixedSub is what the fixed loads put on a sub-element of a frame: its nodal equivalents and the loads at its ends,
// in the local axes given.
type fixedSub struct {
	f      [12]float64
	q0, q1 [6]float64
}

// newGeoProblem gathers the elements of the nonlinear analysis from the linear system, whose loads it takes.
func (s *system) newGeoProblem() *geoProblem {
	m := s.m
	p := &geoProblem{s: s, x0: make([]vec3, s.nodes), beamOf: map[*subElement]*geoBeam{}, trussOf: map[int]*geoTruss{},
		corotOf: map[*element]*geoCorot{}, corotSub: map[*subElement]*geoCorot{}, fixedRot: map[int]vec3{}, solidOf: map[*element]*geoSolid{},
		F: append([]float64(nil), s.nodal...), fixed: make([]float64, len(s.u)), u: make([]float64, len(s.u)),
		fint: make([]float64, len(s.u)), r: make([]float64, s.k.n)}
	copy(p.x0, m.Nodes)
	for d, e := range s.eq {
		if e == -1 {
			p.fixed[d] = s.u[d]
		}
	}
	// the loads: those of the pieces (elements, sides, the point loads inside the frames) without the thermal actions,
	// which are the elements' own and are taken away below
	for _, piece := range s.pieces {
		for i, d := range piece.dofs {
			p.F[d] += piece.f[i]
		}
	}
	unload := func(dofs []int, axes [3]vec3, local []float64) {
		for b := 0; b < len(local); b += 3 {
			v := fromAxes(axes, vec3{local[b], local[b+1], local[b+2]})
			for c := range 3 {
				p.F[dofs[b+c]] -= v[c]
			}
		}
	}
	for k, el := range m.elems {
		switch el.typ.kind {
		case kindTruss:
			t := &geoTruss{el: el, k: k, n: [2]int{el.nodes[0], el.nodes[1]}, ea: el.mat.E * el.sec.A, n0: m.thermalForce(el)}
			if el.slack { // a one-way truss that does not work (unilateral.go)
				t.ea, t.n0 = 0, 0
			}
			x := el.bar.axes[0]
			for i := range 6 {
				p.F[6*t.n[i/3]+i%3] -= float64(2*(i/3)-1) * x[i%3] * t.n0
			}
			p.trusses = append(p.trusses, t)
			p.trussOf[k] = t
		case kindFrame:
			f := s.frames[k]
			g := el.bar
			n, my, mz := thermalActions(el, el.loads.dT)
			// the thermal actions of a sub-element as local loads (as build puts them)
			var fth [12]float64
			fth[0], fth[6], fth[5], fth[11], fth[4], fth[10] = -n, n, -mz, mz, -my, my
			for _, sub := range f.subs {
				nodes := []int{sub.piece.dofs[0] / 6, sub.piece.dofs[6] / 6}
				p.x0[nodes[1]] = g.a.add(g.axes[0].scale(sub.x0 + sub.L))
				unload(sub.piece.dofs, g.axes, fth[:])
				if el.typ.dim == 2 {
					b := &geoBeam{el: el, sub: sub, n: [2]int{nodes[0], nodes[1]}, beta0: math.Atan2(g.axes[0][1], g.axes[0][0]),
						ea: el.mat.E * el.sec.A / sub.L, ei: el.mat.E * el.sec.Iz / sub.L, n0: n, mz0: mz}
					ph := sub.phi(el)[0]
					b.k4, b.k2 = b.ei*(4+ph)/(1+ph), b.ei*(2-ph)/(1+ph)
					for i := range 12 {
						b.load[i] = sub.f[i] - fth[i]
					}
					p.beams = append(p.beams, b)
					p.beamOf[sub] = b
					continue
				}
				kl := make([]float64, 144)
				for i := range 12 {
					for j := range 12 {
						kl[i*12+j] = sub.k[i][j]
					}
				}
				c := &geoCorot{el: el, sub: sub, n: nodes, E0: g.axes, k: kl, fth: append([]float64(nil), fth[:]...)}
				for i := range 12 {
					c.load = append(c.load, sub.f[i]-fth[i])
				}
				p.corots = append(p.corots, c)
				p.corotSub[sub] = c
			}
		case kindSolid:
			e := m.newSolid(el)
			// without displacements its internal forces are those of its thermal strain, which its piece has as loads
			// (elastic, as the piece's)
			law := e.law
			e.law = nil
			for i, f := range p.solid(e, 1, nil) {
				p.F[e.dofs[i]] += f
			}
			e.law = law
			if law != nil {
				s.j2 = append(s.j2, e)
			}
			p.solids = append(p.solids, e)
			p.solidOf[el] = e
		case kindShell:
			kk, _, fth := m.shellMatrices(el)
			kl := make([]float64, 0, 324)
			for i := range 18 {
				kl = append(kl, kk[i][:]...)
			}
			c := &geoCorot{el: el, n: s.nodesOf(el)[:3], E0: el.shell.axes, k: kl, fth: append([]float64(nil), fth[:]...)}
			if el.j2 != nil && m.plasticRun() { // its forces in its axes by the law (shell_plastic.go)
				c.j2 = m.newShellJ2(el)
				s.j2s = append(s.j2s, c.j2)
			}
			unload(s.byElem[k].dofs, c.E0, c.fth)
			p.corots = append(p.corots, c)
			p.corotOf[el] = c
		}
	}
	for _, j := range s.joints { // the hidden node of a released end is at its node
		p.x0[j.hidden] = p.x0[j.node].add(j.arm)
	}
	p.imperfect(s.imperfectX)
	// the lengths and the local positions, as the positions give them (the chords are measured from those)
	for _, t := range p.trusses {
		t.L = p.x0[t.n[1]].sub(p.x0[t.n[0]]).norm()
	}
	for _, b := range p.beams {
		b.L = p.x0[b.n[1]].sub(p.x0[b.n[0]]).norm()
	}
	for _, c := range p.corots {
		p.place(c)
	}
	p.newGeoJoints()
	if len(p.corots) > 0 {
		p.rot = make([]mat3, s.nodes)
		for i := range p.rot {
			p.rot[i] = identity3
		}
		for n := range s.nodes {
			if s.eq[6*n+3] == -1 && s.eq[6*n+4] == -1 && s.eq[6*n+5] == -1 {
				if v := (vec3{p.fixed[6*n+3], p.fixed[6*n+4], p.fixed[6*n+5]}); v != (vec3{}) {
					p.fixedRot[n] = v
				}
			}
		}
	}
	if len(m.follows) > 0 {
		p.fol = make([]float64, len(p.F))
		p.followers()
	}
	// a large step: a fifth of the size of the structure
	lo, hi := p.x0[0], p.x0[0]
	for _, x := range p.x0 {
		for c := range 3 {
			lo[c], hi[c] = math.Min(lo[c], x[c]), math.Max(hi[c], x[c])
		}
	}
	p.size = 0.2 * hi.sub(lo).norm()
	// the scale of the forces of a structure moved only by its supports, whose forces may all be nothing (a rigid
	// motion): what the linear stiffness of the elements makes of the prescribed values on the free equations, as if
	// the structure did not follow them (K_fp·u_p: an element whose nodes are all held, a rigid plate moved by its
	// supports, makes nothing), and at least a millionth of the stiffest equation moved by the largest prescribed value
	coupled := make([]float64, len(s.u))
	for _, pc := range s.pieces {
		for i, di := range pc.dofs {
			if s.eq[di] < 0 {
				continue
			}
			for j, dj := range pc.dofs {
				if s.eq[dj] == -1 && p.fixed[dj] != 0 {
					coupled[di] += pc.k[i*pc.n+j] * p.fixed[dj]
				}
			}
		}
	}
	held := 0.0
	for _, f := range coupled {
		held = math.Max(held, math.Abs(f))
	}
	var kt, kr, dt, dr float64
	for d, e := range s.eq {
		switch {
		case e >= 0 && d%6 < 3:
			kt = math.Max(kt, math.Abs(s.k.diag(e)))
		case e >= 0:
			kr = math.Max(kr, math.Abs(s.k.diag(e)))
		case e == -1 && d%6 < 3:
			dt = math.Max(dt, math.Abs(p.fixed[d]))
		case e == -1:
			dr = math.Max(dr, math.Abs(p.fixed[d]))
		}
	}
	p.floor = math.Max(held, 1e-6*math.Max(kt*(dt+5*p.size*dr), kr*dr))
	// the rounding of the internal forces of the co-rotational elements: that of their positions in their frame
	// (eps·h) times their stiffness (the trusses and the FRAME2D measure their stretch without it)
	noise := 0.0
	for _, c := range p.corots {
		h, kmax := 0.0, 0.0
		for _, x := range c.x0 {
			h = math.Max(h, 2*x.norm())
		}
		for _, v := range c.k {
			kmax = math.Max(kmax, math.Abs(v))
		}
		noise = math.Max(noise, kmax*h)
	}
	p.noise = 16 * 0x1p-52 * noise / m.geo.tol
	return p
}

// prescribedRotations tells of a prescribed rotation the 3D analysis does not take: one that is not zero on a node
// whose three rotations are not all prescribed (rotations do not add: it would not say about which axes it turns).
func (p *geoProblem) prescribedRotations() string {
	if p.rot == nil {
		return ""
	}
	s := p.s
	for n := range s.nodes {
		for c := 3; c < 6; c++ {
			if d := 6*n + c; s.eq[d] == -1 && p.fixed[d] != 0 {
				if _, ok := p.fixedRot[n]; !ok {
					return fmt.Sprintf("geometry nonlinear: node %d has a prescribed rotation, which needs its three rotations prescribed", n)
				}
			}
		}
	}
	return ""
}

func (p *geoProblem) disp(n int) vec3 { return vec3{p.u[6*n], p.u[6*n+1], p.u[6*n+2]} }

// chord gives the initial and the current vector from node a to node b and l² − L², computed without the
// cancellation of subtracting the squares (with small displacements of short, stiff elements it would be all
// rounding).
func (p *geoProblem) chord(a, b int) (X21, x21 vec3, dl2 float64) {
	X21 = p.x0[b].sub(p.x0[a])
	u21 := p.disp(b).sub(p.disp(a))
	return X21, X21.add(u21), 2*X21.dot(u21) + u21.dot(u21)
}

// truss evaluates a truss element: its internal forces on the translations of its two nodes and, if k is not nil,
// its tangent (6 × 6, by rows).
func (p *geoProblem) truss(t *geoTruss, lam float64, k *[36]float64) (f [6]float64) {
	_, x21, dl2 := p.chord(t.n[0], t.n[1])
	eps := dl2 / (2 * t.L * t.L)
	n := t.ea*eps - lam*t.n0
	t.N = n * x21.norm() / t.L
	for c := range 3 {
		f[c], f[3+c] = -n/t.L*x21[c], n/t.L*x21[c]
	}
	if k == nil {
		return f
	}
	a := t.ea / (t.L * t.L * t.L)
	for i := range 3 {
		for j := range 3 {
			v := a * x21[i] * x21[j]
			if i == j {
				v += n / t.L
			}
			k[i*6+j], k[(i+3)*6+j+3] = v, v
			k[i*6+j+3], k[(i+3)*6+j] = -v, -v
		}
	}
	return f
}

// beam evaluates a co-rotational sub-element on (ux₁, uy₁, rz₁, ux₂, uy₂, rz₂): its internal forces and, if k is not
// nil, its tangent.
func (p *geoProblem) beam(b *geoBeam, lam float64, k *[36]float64) (f [6]float64) {
	d, B, rv, zv := p.beamStrain(b)
	ul, th1, th2, l := d[0], d[1], d[2], b.l
	b.N = b.ea*ul - lam*b.n0
	b.M1 = b.k4*th1 + b.k2*th2 + lam*b.mz0
	b.M2 = b.k2*th1 + b.k4*th2 - lam*b.mz0
	q := [3]float64{b.N, b.M1, b.M2}
	for i := range 6 {
		f[i] = B[0][i]*q[0] + B[1][i]*q[1] + B[2][i]*q[2]
	}
	if k == nil {
		return f
	}
	D := [3][3]float64{{b.ea, 0, 0}, {0, b.k4, b.k2}, {0, b.k2, b.k4}}
	msum := (b.M1 + b.M2) / (l * l)
	for i := range 6 {
		for j := range 6 {
			v := b.N / l * zv[i] * zv[j]
			v += msum * (rv[i]*zv[j] + zv[i]*rv[j])
			for a := range 3 {
				for d := range 3 {
					v += B[a][i] * D[a][d] * B[d][j]
				}
			}
			k[i*6+j] = v
		}
	}
	return f
}

// beamStrain gives the local deformations of a FRAME2D sub-element, (u, θ₁, θ₂), their variation B on its degrees of
// freedom, and the vectors r and z of its chord; it keeps its length, angle and local rotations.
func (p *geoProblem) beamStrain(b *geoBeam) (d [3]float64, B [3][6]float64, rv, zv [6]float64) {
	_, x21, dl2 := p.chord(b.n[0], b.n[1])
	l := math.Hypot(x21[0], x21[1])
	c, s := x21[0]/l, x21[1]/l
	r1, r2 := p.u[6*b.n[0]+5], p.u[6*b.n[1]+5]
	// the rotation of the chord, on the turn nearest to that of the nodes (a bar may turn more than once)
	alpha := math.Atan2(s, c) - b.beta0
	mean := (r1 + r2) / 2
	alpha += 2 * math.Pi * math.Round((mean-alpha)/(2*math.Pi))
	th1, th2 := r1-alpha, r2-alpha
	ul := dl2 / (l + b.L)
	b.l, b.beta, b.th = l, b.beta0+alpha, [2]float64{th1, th2}
	rv = [6]float64{-c, -s, 0, c, s, 0}
	zv = [6]float64{s, -c, 0, -s, c, 0}
	B[0] = rv
	for i := range 6 {
		B[1][i] = -zv[i] / l
		B[2][i] = -zv[i] / l
	}
	B[1][2], B[2][5] = 1, 1
	return [3]float64{ul, th1, th2}, B, rv, zv
}

// beamDofs are the degrees of freedom of a FRAME2D sub-element.
func beamDofs(b *geoBeam) [6]int {
	a, c := 6*b.n[0], 6*b.n[1]
	return [6]int{a, a + 1, a + 5, c, c + 1, c + 5}
}

func trussDofs(t *geoTruss) [6]int {
	a, c := 6*t.n[0], 6*t.n[1]
	return [6]int{a, a + 1, a + 2, c, c + 1, c + 2}
}

// each evaluates every element, giving its forces (and tangent, with k) on its degrees of freedom.
func (p *geoProblem) each(lam float64, tangent bool, out func(dofs [6]int, f [6]float64, k *[36]float64)) {
	var k *[36]float64
	if tangent {
		k = &[36]float64{}
	}
	for _, t := range p.trusses {
		out(trussDofs(t), p.truss(t, lam, k), k)
	}
	for _, b := range p.beams {
		out(beamDofs(b), p.beam(b, lam, k), k)
	}
}

func (p *geoProblem) evaluate(lambda float64) {
	s := p.s
	// the first stage applies the fixed loads alone, with lambda their factor; then they stay and lambda multiplies the rest
	p.mu = 0
	if p.Ff != nil {
		p.mu = 1
		if p.stage1 {
			lambda, p.mu = 0, lambda
		}
	}
	p.lam = lambda
	for d, e := range s.eq {
		if e == -1 {
			p.u[d] = lambda * p.fixed[d]
		}
	}
	for n, v := range p.fixedRot {
		p.rot[n] = expRot(v.scale(lambda))
	}
	p.rotations()
	clear(p.fint)
	p.each(lambda, false, func(dofs [6]int, f [6]float64, _ *[36]float64) {
		for i, d := range dofs {
			p.fint[d] += f[i]
		}
	})
	for k, f := range p.corotForces(lambda) {
		for i, d := range corotDofs(p.corots[k]) {
			p.fint[d] += f[i]
		}
	}
	for k, f := range p.solidForces(lambda) {
		for i, d := range p.solids[k].dofs {
			p.fint[d] += f[i]
		}
	}
	for _, sp := range s.linearSprings() {
		for i, di := range sp.dofs {
			for j, dj := range sp.dofs {
				p.fint[di] += sp.k[i*sp.n+j] * p.u[dj]
			}
		}
	}
	s.plasticEvaluate(p.u, p.fint)
	for _, g := range p.joints {
		_, _, _, fH, _ := p.jointState(g)
		for i, d := range g.dofs() {
			if i < 3 {
				p.fint[d] -= fH[i]
			} else {
				p.fint[d] += fH[i-3]
			}
		}
	}
	if s.con != nil {
		s.con.evaluate(p.u)
		s.con.forces(p.fint)
		if dc := s.con.dual; dc != nil {
			dc.evaluate(p.u, s.con.uc, false)
			dc.forces(p.fint)
			copy(p.r[dc.at:], dc.f)
		}
	}
	p.followLoads()
	// the scale of the forces: the loads and the internal forces, also those on the supports (the reactions: a
	// structure moved only by its supports has no loads)
	p.scale = 0
	for d, e := range s.eq {
		if e >= 0 {
			p.r[e] = p.external(d) - p.fint[d]
		}
		if e != -2 {
			p.scale = math.Max(p.scale, math.Max(math.Abs(p.external(d)), math.Abs(p.fint[d])))
		}
	}
	localVector(s.skew, p.r)
	p.scale = math.Max(p.scale, math.Max(lambda*p.floor, p.noise))
	if s.con != nil {
		p.scale = math.Max(p.scale, s.con.rounding(p.u)/s.m.geo.tol)
		if dc := s.con.dual; dc != nil {
			p.scale = math.Max(p.scale, dc.rounding(p.u)/s.m.geo.tol)
		}
	}
}

// external is the load on a degree of freedom now: the load factor times the loads, and the fixed ones.
func (p *geoProblem) external(d int) float64 {
	f := p.lam * p.load(d)
	if p.Ff != nil {
		f += p.mu * p.Ff[d]
	}
	return f
}

// load is the load on a degree of freedom now, at full load: the dead one and what the followers add to it.
func (p *geoProblem) load(d int) float64 {
	if p.fol == nil {
		return p.F[d]
	}
	return p.F[d] + p.fol[d]
}

// followLoads sets what the follower loads add to the dead ones in the state now.
func (p *geoProblem) followLoads() {
	if p.fol == nil {
		return
	}
	clear(p.fol)
	for _, fl := range p.follow {
		sc := p.followScale(fl.cas)
		if sc == 0 {
			continue
		}
		for i, v := range p.followForce(fl, nil) {
			p.fol[fl.dofs[i]] += sc * (v - fl.ref[i])
		}
	}
}

func (p *geoProblem) skewed() bool {
	return len(p.follow) > 0 || p.s.con != nil && (p.s.con.slip || p.s.con.dual != nil)
}

func (p *geoProblem) following() bool { return len(p.follow) > 0 }

// addFollowers adds what the follower loads add to the dead ones now, on the equations (ecFollower).
func (p *geoProblem) addFollowers(scale func(cas int) float64, f []float64, add func(i, j int, x float64)) {
	eq := p.s.eq
	for _, fl := range p.follow {
		sc := scale(fl.cas)
		if sc == 0 {
			continue
		}
		nd := len(fl.dofs)
		var k []float64
		if add != nil {
			k = make([]float64, nd*nd)
		}
		v := p.followForce(fl, k)
		for i, di := range fl.dofs {
			ei := eq[di]
			if ei < 0 {
				continue
			}
			if f != nil {
				f[ei] += sc * (v[i] - fl.ref[i])
			}
			if add == nil {
				continue
			}
			for j, dj := range fl.dofs {
				if ej := eq[dj]; ej >= 0 && k[i*nd+j] != 0 {
					add(ei, ej, sc*k[i*nd+j])
				}
			}
		}
	}
}

// skew adds −λ·∂f/∂u of the follower loads, all of it (tangent has none of it).
func (p *geoProblem) skew(add func(i, j int, x float64)) {
	p.s.contactSkew(add)
	if dc := p.dual(); dc != nil { // its half that is symmetric is in tangent
		dc.each(p.s.eq, func(i, j int, x float64) {
			add(i, j, x/2)
			add(j, i, -x/2)
		})
	}
	scale := func(cas int) float64 { return -p.lam * p.followScale(cas) }
	if len(p.s.skew) == 0 {
		p.addFollowers(scale, nil, add)
		return
	}
	// in the global axes, then turned to the local ones of the supports
	k := newLUSkyline(p.s.k.first)
	p.addFollowers(scale, nil, k.add)
	localLU(p.s.skew, k, false)
	k.each(add)
}

// possible tells whether no element of the continuum is turned inside out: det F > 0 at all its points (nlPossible).
func (p *geoProblem) possible() bool {
	for _, e := range p.solids {
		for q := range e.F {
			F := &e.F[q]
			if det := F[0][0]*(F[1][1]*F[2][2]-F[1][2]*F[2][1]) - F[0][1]*(F[1][0]*F[2][2]-F[1][2]*F[2][0]) +
				F[0][2]*(F[1][0]*F[2][1]-F[1][1]*F[2][0]); det <= 0 {
				return false
			}
		}
	}
	return true
}

func (p *geoProblem) residual() float64 {
	out := 0.0
	for _, v := range p.r {
		out = math.Max(out, math.Abs(v))
	}
	if p.scale == 0 {
		return out
	}
	return out / p.scale
}

func (p *geoProblem) outOfBalance() float64      { return math.Sqrt(dotf(p.r, p.r)) }
func (p *geoProblem) outOfBalanceOn(r []float64) { copy(r, p.r) }

func (p *geoProblem) tangent(k *skyline[float64]) {
	s := p.s
	add := func(dofs []int, kk func(i, j int) float64) {
		for i, di := range dofs {
			ei := s.eq[di]
			if ei < 0 {
				continue
			}
			for j, dj := range dofs {
				if ej := s.eq[dj]; ej >= ei {
					k.add(ei, ej, kk(i, j))
				}
			}
		}
	}
	p.each(p.lam, true, func(dofs [6]int, _ [6]float64, kt *[36]float64) {
		add(dofs[:], func(i, j int) float64 { return kt[i*6+j] })
	})
	for _, c := range p.corots {
		m := c.size()
		kt := make([]float64, m*m)
		p.corot(c, p.lam, kt)
		add(corotDofs(c), func(i, j int) float64 { return kt[i*m+j] })
	}
	for _, e := range p.solids {
		m := len(e.dofs)
		kt := make([]float64, m*m)
		p.solid(e, p.lam, kt)
		add(e.dofs, func(i, j int) float64 { return kt[i*m+j] })
	}
	for _, sp := range s.linearSprings() {
		add(sp.dofs, func(i, j int) float64 { return sp.k[i*sp.n+j] })
	}
	s.plasticTangent(add)
	for _, g := range p.joints {
		_, _, gm, _, _ := p.jointState(g)
		kt := p.jointTangent(g, gm, true)
		add(g.dofs(), func(i, j int) float64 { return (kt[i*6+j] + kt[j*6+i]) / 2 })
	}
	if s.con != nil {
		s.con.symmetric(add)
		if dc := s.con.dual; dc != nil {
			dc.evaluate(p.u, s.con.uc, true)
			dc.each(s.eq, func(i, j int, x float64) { // (the diagonal once)
				if i == j {
					k.add(i, i, x)
				} else {
					k.add(min(i, j), max(i, j), x/2)
				}
			})
		}
	}
	localMatrix(s.skew, k, true)
}

// correct adds to the step, in 3D, the part of the tangent that is not symmetric at the equilibrium: with the moments
// conjugate to the spins, the elements' tangents are symmetric at a node where their moments balance, and at one
// where an external moment M acts their sum has the skew part −½·Spin(M) (B. Nour-Omid and C. C. Rankin, CMAME 93
// (1991)). The symmetric tangent alone makes Newton diverge under a large moment (past a quarter of a turn of a
// cantilever rolled up by one). It enters by Woodbury's formula, with the factors of the symmetric part:
// (S + E·B·Eᵀ)⁻¹·r = y − Z·c, y = S⁻¹·r, Z = S⁻¹·E, (I + B·Eᵀ·Z)·c = B·Eᵀ·y.
func (p *geoProblem) correct(k linSolver, du []float64) {
	if p.rot == nil {
		return
	}
	s := p.s
	var eqs []int
	var at []int // the node and component of each
	for n := range s.nodes {
		if p.moment(n) == (vec3{}) {
			continue
		}
		for c := range 3 {
			if e := s.eq[6*n+3+c]; e >= 0 {
				eqs, at = append(eqs, e), append(at, 6*n+3+c)
			}
		}
	}
	const most = 60 // the solutions it costs: with more moments, the symmetric tangent
	q := len(eqs)
	if q == 0 || q > most {
		return
	}
	b := make([][]float64, q)
	for i := range b {
		b[i] = make([]float64, q)
		for j := range b {
			if at[i]/6 != at[j]/6 {
				continue
			}
			n := at[i] / 6
			b[i][j] = -0.5 * p.momentSpin(n)[at[i]%6-3][at[j]%6-3]
		}
	}
	z := make([][]float64, q)
	for j, e := range eqs {
		z[j] = make([]float64, s.k.n)
		z[j][e] = 1
		k.solve(z[j])
	}
	a := make([][]float64, q)
	rhs := make([]float64, q)
	for i := range q {
		a[i] = make([]float64, q)
		a[i][i] = 1
		for j := range q {
			for l := range q {
				a[i][j] += b[i][l] * z[j][eqs[l]]
			}
			rhs[i] += b[i][j] * du[eqs[j]]
		}
	}
	c := solveSmall(a, rhs)
	for j := range q {
		for i := range du {
			du[i] -= z[j][i] * c[j]
		}
	}
}

// momentSpin is Spin(M) of the moment at a node, in the axes of its equations: those of its supports in local axes,
// without the components they hold.
func (p *geoProblem) momentSpin(n int) mat3 {
	sp := spinOf(p.moment(n))
	i, ok := p.s.skewOf[n]
	if !ok {
		return sp
	}
	sk := p.s.skew[i]
	r := sk.r
	out := r.mul(mat3(sp)).mul(r.t())
	for c := range 3 {
		if e := sk.blocks[1][c]; e >= 0 && p.s.skew.held(e) {
			for k := range 3 {
				out[c][k], out[k][c] = 0, 0
			}
		}
	}
	return out
}

// moment is the dead external moment at a node now (the loads' and the fixed loads').
func (p *geoProblem) moment(n int) vec3 {
	var m vec3
	for c := range 3 {
		m[c] = p.lam * p.F[6*n+3+c]
		if p.Ff != nil {
			m[c] += p.mu * p.Ff[6*n+3+c]
		}
	}
	return m
}

// geoState is the state of the solution: the displacements and, in 3D, the rotations of the nodes.
type geoState struct {
	u   []float64
	rot []mat3
	lam []vec3 // the multipliers of the contact (contact_dual.go)
}

func (p *geoProblem) save() any {
	st := geoState{u: append([]float64(nil), p.u...), rot: append([]mat3(nil), p.rot...)}
	if dc := p.dual(); dc != nil {
		for _, dn := range dc.nodes {
			st.lam = append(st.lam, dn.lam)
		}
	}
	return st
}

func (p *geoProblem) restore(state any) {
	st := state.(geoState)
	copy(p.u, st.u)
	copy(p.rot, st.rot)
	if dc := p.dual(); dc != nil {
		for i, dn := range dc.nodes {
			dn.lam = st.lam[i]
		}
	}
}

// dual is the contact by dual multipliers, whose unknowns go after the displacements (nil: there is none).
func (p *geoProblem) dual() *dualContact {
	if p.s.con == nil {
		return nil
	}
	return p.s.con.dual
}

// order is the place of each equation in the factorisation (nlOrdered; nil: as they are).
func (p *geoProblem) order() []int {
	if dc := p.dual(); dc != nil {
		return dc.order(p.s.eq)
	}
	return nil
}

// share is that of nlShared: the area of the node of a multiplier against the largest.
func (p *geoProblem) share(j int) float64 {
	dc := p.dual()
	if dc == nil || j < dc.at {
		return 1
	}
	if dc.widest == 0 {
		for _, dn := range dc.nodes {
			dc.widest = math.Max(dc.widest, dn.full)
		}
	}
	return dc.nodes[(j-dc.at)/dc.dim].full / dc.widest
}

// soften makes the contact by dual multipliers soft for a while (nlSoftened).
func (p *geoProblem) soften(r float64) bool {
	dc := p.dual()
	if dc == nil {
		return false
	}
	dc.soft = 0
	if r > 0 {
		dc.soft = 1 / r
	}
	return true
}

func (p *geoProblem) contactStep() float64 {
	h := math.Inf(1)
	for pair := range p.dual().of {
		h = math.Min(h, pair.size)
	}
	return h / p.size
}

// states tells the case of each node in contact by dual multipliers (nlCases).
func (p *geoProblem) states() []int8 {
	if dc := p.dual(); dc != nil {
		return dc.states()
	}
	return nil
}

// advance adds a step to a state: to the translations (and the rotations in 2D, which add), and in 3D composes the
// rotation of each node with the spin of the step, Rₐ ← exp(α·δωₐ)·Rₐ.
func (p *geoProblem) advance(from any, du []float64, alpha float64) {
	st := from.(geoState)
	du = globalCopy(p.s.skew, du)
	for d, e := range p.s.eq {
		if e >= 0 {
			p.u[d] = st.u[d] + alpha*du[e]
		}
	}
	if dc := p.dual(); dc != nil {
		for i, dn := range dc.nodes {
			for c := range dc.dim {
				dn.lam[c] = st.lam[i][c] + alpha*du[dc.at+dc.dim*i+c]
			}
		}
	}
	if p.rot == nil {
		return
	}
	for n := range p.rot {
		var w vec3
		for c := range 3 {
			if e := p.s.eq[6*n+3+c]; e >= 0 {
				w[c] = alpha * du[e]
			}
		}
		p.rot[n] = expRot(w).mul(st.rot[n])
	}
	p.rotations()
}

// rotations sets the rotations of the displacements, in 3D, as the rotation vectors of the nodes' rotations.
func (p *geoProblem) rotations() {
	for n, r := range p.rot {
		v := logRot(r)
		copy(p.u[6*n+3:6*n+6], v[:])
	}
}

// stepLength: the largest translation against a fifth of the size of the structure, and the largest rotation against
// a radian (the solver's maxStep is 1).
func (p *geoProblem) stepLength(du []float64) float64 {
	big := 0.0
	for d, e := range p.s.eq {
		if e < 0 {
			continue
		}
		if d%6 < 3 {
			big = math.Max(big, math.Abs(du[e])/p.size)
		} else {
			big = math.Max(big, math.Abs(du[e]))
		}
	}
	return big
}

// geometric is the static analysis with large displacements.
func (s *system) geometric(ctx context.Context, opt Options) (*Result, error) {
	m := s.m
	begin := time.Now()
	s.staticRHS() // the profile of the tangent, and the pieces' loads
	p := s.newGeoProblem()
	if msg := p.prescribedRotations(); msg != "" {
		return nil, &SolveError{msg}
	}
	ns := &nlSolver{n: s.k.n, k: s.k, tol: m.geo.tol, maxIter: m.geo.maxIter, maxStep: 1, what: "nonlinear", maxLoad: 1 / float64(m.geo.increments),
		scaled: true, energy: true, watchdog: true}
	if dl, ok := ctx.Deadline(); ok {
		ns.soft = begin.Add(dl.Sub(begin) * 85 / 100)
	}
	ns.flows = len(s.j2)+len(s.j2s) > 0
	conv := &Convergence{}
	// the fixed loads first, alone, in load steps; then they stay and the load factor multiplies the rest
	if err := s.fixedLoads(ctx, opt, p); err != nil {
		return nil, err
	}
	s.con = newContactRun(m, len(s.u))
	p.addDual(ns)
	if m.plasticRun() || s.con != nil { // the state of the plastic hinges and of the contact is kept at each step reached
		ns.after = func(lam float64) *branchStart {
			if s.con != nil {
				p.evaluate(lam)
				s.con.commit(p.u)
			}
			if m.plasticRun() {
				s.commitPlastic(lam, p.monitored())
			}
			return nil
		}
	}
	fixedReached := 1.0
	if p.Ff != nil {
		p.stage1 = true
		err := ns.ramp(ctx, p, conv)
		p.stage1 = false
		if err != nil && err != errNoConvergence {
			return nil, err
		}
		if err != nil {
			fixedReached = conv.Load
		}
		conv.Load = 0
		if m.plasticRun() {
			p.evaluate(0)
			s.restartPlastic(p.monitored())
		}
	}
	// not in the stage of the fixed loads, where the prescribed values are still zero
	ns.predictor = slices.ContainsFunc(p.fixed, func(v float64) bool { return v != 0 })
	// the path: the load factor and a displacement at each step reached
	var path []PathPoint
	var st *stability
	plastic := m.plasticRun()
	if fixedReached == 1 && !plastic && s.con == nil {
		st = newStability(ctx, ns, p, m.geo.branch)
		ns.after = st.after
	} else {
		st = &stability{}
	}
	unstableAtStart := st.prevNeg
	// the results at a load factor: the displacements reached; the internal forces as forces of the elements on the
	// nodes (extra), and the elements' pieces with the loads reached only, so the reactions are internal − external
	// forces
	settle := func(lam float64) {
		copy(s.u, p.u)
		if dc := p.dual(); dc != nil {
			dc.report()
		}
		s.extra = append([]float64(nil), p.fint...)
		for _, sp := range s.linearSprings() { // the springs take their part through their pieces
			for i, di := range sp.dofs {
				for j, dj := range sp.dofs {
					s.extra[di] -= sp.k[i*sp.n+j] * p.u[dj]
				}
			}
		}
		for i, piece := range s.pieces {
			q := *piece
			q.k = make([]float64, len(piece.k))
			q.f = make([]float64, len(piece.f))
			s.pieces[i] = &q
		}
		for d := range p.F {
			s.nodal[d] = p.external(d)
		}
		s.geo = p
		s.extraScale = lam * p.floor // a structure only moved by its supports may have no forces at all
	}
	// a step reached, kept for an animation in the viewer (path_animation.go)
	keep := func(lambda float64) {
		if s.path == nil {
			return
		}
		state, plastic, contact := p.save(), s.savePlastic(), s.saveContact()
		s.keepStep(lambda, p.monitored(), func() {
			p.restore(state)
			if plastic != nil {
				plastic()
			}
			if contact != nil {
				contact()
			}
			p.evaluate(lambda)
			settle(lambda)
		})
	}
	if fixedReached == 1 {
		if s.startPath(); s.path != nil {
			p.evaluate(0)
			keep(0)
		}
	}
	onStep := func(lambda float64) {
		path = append(path, PathPoint{Load: lambda, Value: p.monitored(), Unstable: st.last, Contact: s.pairForces()})
		keep(lambda)
	}
	w := &pathWatch{m: m, monitored: p.monitored, ref: s.loadAlong()}
	if plastic || m.geo.push != nil {
		ns.past, ns.stop = m.geo.push != nil || m.geo.collapse, w.stop
		w.lastV = p.monitored()
	}
	var err error
	peak := 0.0
	switch {
	case fixedReached < 1:
		err = errNoConvergence
	case m.geo.arc:
		peak, err = ns.arcLength(ctx, p, conv, m.geo.maxSteps, 1/float64(m.geo.increments), onStep)
	default:
		ns.onStep = onStep
		err = ns.ramp(ctx, p, conv)
	}
	if err != nil && err != errNoConvergence {
		return nil, err
	}
	if st.err != nil {
		return nil, interrupted(st.err)
	}
	lam := conv.Load
	if fixedReached < 1 {
		p.stage1 = true
		p.evaluate(fixedReached)
	} else {
		p.evaluate(1)
		conv.Residual = p.residual()
		if err != nil || ns.stop != nil {
			p.evaluate(lam)
		}
		if ns.stop != nil {
			conv.Residual = p.residual()
		}
	}
	conv.Converged = err == nil && !w.mechanism && (m.geo.push == nil || w.reached)
	settle(lam)
	if s.path != nil {
		state, plastic, contact, lamNow := p.save(), s.savePlastic(), s.saveContact(), p.lam
		s.endPath(func() {
			p.restore(state)
			if plastic != nil {
				plastic()
			}
			if contact != nil {
				contact()
			}
			p.evaluate(lamNow)
			settle(lam)
		})
	}
	r := s.result()
	r.Solver, r.Convergence, r.Path, r.Critical, r.Imperfection = "Newton-Raphson", conv, path, st.points, s.imperfection
	if len(st.points) > 0 {
		r.Summary.CriticalFactor = &st.points[0].Load
	}
	for i, c := range st.points {
		switch {
		case c.Kind == "bifurcation" && m.geo.branch && i == 0:
			r.Warnings = append(r.Warnings, fmt.Sprintf("the path met a bifurcation at %.4g times the loads and went on along the other "+
				"path (branch secondary)", c.Load))
		case c.Kind == "bifurcation" && m.geo.branch:
			r.Warnings = append(r.Warnings, fmt.Sprintf("the path went through a further bifurcation at %.4g times the loads and stayed "+
				"on its branch, unstable past it (%d unstable directions): only the first bifurcation is followed (branch secondary); "+
				"past this one a real structure would take another shape", c.Load, c.Unstable))
		case c.Kind == "bifurcation":
			r.Warnings = append(r.Warnings, fmt.Sprintf("the path went through a bifurcation at %.4g times the loads and stayed on its "+
				"own branch, unstable past it (%d unstable directions): a real structure would buckle there; give it an imperfection "+
				"(analysis.imperfection) or follow the other path (branch \"secondary\", control arcLength)", c.Load, c.Unstable))
		}
	}
	if m.geo.arc {
		r.Solver = "arc-length"
	}
	if unstableAtStart > 0 {
		r.Warnings = append(r.Warnings, fmt.Sprintf("the fixed loads alone leave the structure unstable in %d directions: they passed a "+
			"bifurcation, and the perfect structure stayed on its own path (give it an imperfection)", unstableAtStart))
	}
	if ns.stop != nil {
		r.Solver = "arc-length"
		s.plasticSummary(r, w, lam, fixedReached, err)
		return r, nil
	}
	switch {
	case conv.Converged:
	case fixedReached < 1:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the fixed loads alone could not be reached: the analysis stopped at %.0f%% of them "+
			"(after %d iterations): they buckle or snap the structure, or it is a mechanism; the other loads were not applied, and the "+
			"results are those of that fraction", 100*fixedReached, conv.Iterations))
	case m.geo.arc && conv.TimedOut:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis was stopped by the time limit after %d iterations, at %.0f%% of the loads "+
			"(the most on the path: %.0f%%): the results are those of that point", conv.Iterations, 100*lam, 100*peak))
	case m.geo.arc:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the path did not reach all the loads (after %d steps): it stopped at %.0f%% of them, "+
			"and the most it carried was %.0f%% (a limit load, if the path fell from it); the results are those of the last point",
			len(path), 100*lam, 100*peak))
	case conv.TimedOut:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis was stopped by the time limit after %d iterations, at %.0f%% of the loads: "+
			"the results are those of that fraction", conv.Iterations, 100*lam))
	default:
		r.Warnings = append(r.Warnings, fmt.Sprintf("the analysis did not reach equilibrium beyond %.0f%% of the loads (after %d iterations): "+
			"a limit load (buckling, snap-through) or a mechanism; the results are those of that fraction", 100*lam, conv.Iterations))
	}
	return r, nil
}

// fixedLoads gathers the loads with fixed: true (a load case of their own) into p: on the degrees of freedom, and
// along the sub-elements of the frames.
func (s *system) fixedLoads(ctx context.Context, opt Options, p *geoProblem) error {
	m := s.m
	for i, lc := range m.cases {
		if !lc.fixed {
			continue
		}
		m.loadCase(i)
		cs := newSystem(m)
		err := cs.number(ctx, opt)
		if err == nil {
			cs.staticRHS()
			if p.Ff == nil {
				p.Ff, p.subF = make([]float64, len(p.F)), map[*subElement]*fixedSub{}
			}
			for d, v := range cs.nodal {
				p.Ff[d] += v
			}
			for _, piece := range cs.pieces {
				for j, d := range piece.dofs {
					p.Ff[d] += piece.f[j]
				}
			}
			for k, f := range cs.frames {
				for i := range f.point { // the stations of the main system double at the fixed point loads too
					if _, ok := s.frames[k].point[i]; !ok {
						s.frames[k].point[i] = [6]float64{}
					}
				}
				for j, sub := range f.subs {
					own := s.frames[k].subs[j]
					fs := p.subF[own]
					if fs == nil {
						fs = &fixedSub{}
						p.subF[own] = fs
					}
					for c := range 12 {
						fs.f[c] += sub.f[c]
					}
					for c := range 6 {
						fs.q0[c] += sub.q0[c]
						fs.q1[c] += sub.q1[c]
					}
				}
			}
		}
		cs.release()
		m.loadCase(0)
		if err != nil {
			return err
		}
	}
	return nil
}

// axial is the axial force of a truss element at its ends.
func (p *geoProblem) axial(k int) (x, n []float64) {
	t := p.trussOf[k]
	return []float64{0, t.L}, []float64{t.N, t.N}
}

// recover sets the fields along a FRAME2D sub-element: the forces in the axes of its chord now, with its loads turned
// with it, and the displacements in the axes given.
func (p *geoProblem) recover(sub *subElement) {
	if c, ok := p.corotSub[sub]; ok {
		p.recover3D(c)
		return
	}
	b := p.beamOf[sub]
	alpha := b.beta - b.beta0
	ca, sa := math.Cos(alpha), math.Sin(alpha)
	// a vector of the dead loads in the local axes given, in those of the chord now; the follower loads turn with it
	fl, fq0, fq1 := p.followLocal(sub)
	bl, sq0, sq1 := p.subLoads(sub, b.load[:], fl[:], fq0[:], fq1[:])
	turn := func(x, y float64, f []float64) (float64, float64) {
		x, y = x-f[0], y-f[1]
		return ca*x + sa*y + f[0], -sa*x + ca*y + f[1]
	}
	var end [12]float64
	v := (b.M1 + b.M2) / b.l
	end[0], end[1], end[5] = -b.N, v, b.M1
	end[6], end[7], end[11] = b.N, -v, b.M2
	for _, at := range []int{0, 6} {
		x, y := turn(bl[at], bl[at+1], fl[at:at+2])
		end[at] -= x
		end[at+1] -= y
		end[at+5] -= bl[at+5]
	}
	var q0, q1 [6]float64
	q0[0], q0[1] = turn(sq0[0], sq0[1], fq0[:2])
	q1[0], q1[1] = turn(sq1[0], sq1[1], fq1[:2])
	q0[5], q1[5] = sq0[5], sq1[5]
	load := func(c int) poly {
		return poly{q0[c], (q1[c] - q0[c]) / sub.L}
	}
	n := load(0).integral(end[0]).scale(-1)
	vy := load(1).integral(end[1])
	mz := vy.integral(-end[5]).add(load(5).integral(0).scale(-1))
	// the displacement of a point at ξ = x/L: u₁ + ξ·u₂₁ + v(ξ)·n, v the cubic of the local rotations, n the normal
	// of the chord now; in the axes given
	g := b.el.bar
	u1 := vec3{p.u[6*b.n[0]], p.u[6*b.n[0]+1]}
	u21 := vec3{p.u[6*b.n[1]], p.u[6*b.n[1]+1]}.sub(u1)
	normal := vec3{-math.Sin(b.beta), math.Cos(b.beta)}
	th1, th2 := b.th[0], b.th[1]
	vc := [4]float64{0, b.l * th1, b.l * (-2*th1 - th2), b.l * (th1 + th2)} // v in powers of ξ
	disp := func(axis vec3) poly {
		out := make(poly, 4)
		out[0] = u1.dot(axis)
		out[1] = u21.dot(axis)
		for i := range 4 {
			out[i] += vc[i] * normal.dot(axis)
		}
		for i := range out {
			out[i] /= math.Pow(sub.L, float64(i))
		}
		return out
	}
	sub.fields = &barFields{f: [10]poly{n, vy, nil, nil, nil, mz, disp(g.axes[0]), disp(g.axes[1]), nil, nil}}
}

// subLoads gives the loads of a sub-element now, in the local axes given: its nodal equivalents and the loads at its
// ends, the load factor times its own (load, sub.q0, sub.q1) and the fixed ones; the follower part of the loads (fl,
// fq0, fq1, at full load) is scaled to the load factor in place.
func (p *geoProblem) subLoads(sub *subElement, load, fl, fq0, fq1 []float64) (f [12]float64, q0, q1 [6]float64) {
	lam := p.lam
	for i := range f {
		f[i] = lam * load[i]
		fl[i] *= lam
	}
	for i := range q0 {
		q0[i], q1[i] = lam*sub.q0[i], lam*sub.q1[i]
		fq0[i] *= lam
		fq1[i] *= lam
	}
	if fs := p.subF[sub]; fs != nil {
		for i := range f {
			f[i] += p.mu * fs.f[i]
		}
		for i := range q0 {
			q0[i] += p.mu * fs.q0[i]
			q1[i] += p.mu * fs.q1[i]
		}
	}
	return f, q0, q1
}

// followLocal is the part of the loads of a sub-element that follows it: its nodal equivalents and the loads at its
// ends, local, at full load.
func (p *geoProblem) followLocal(sub *subElement) (f [12]float64, q0, q1 [6]float64) {
	for _, fl := range p.followOf[sub] {
		sc := p.followScale(fl.cas)
		for i := range f {
			f[i] += sc * fl.local[i]
		}
		for i := range q0 {
			q0[i] += sc * fl.q0[i]
			q1[i] += sc * fl.q1[i]
		}
	}
	return f, q0, q1
}

// recover3D sets the fields along a FRAME3D sub-element: the forces in its CR frame now, with its loads turned into
// it, and the displacements in the axes given: the chord, and the cubics of the local rotations about y and z on it.
func (p *geoProblem) recover3D(c *geoCorot) {
	sub := c.sub
	fl, fq0, fq1 := p.followLocal(sub)
	bl, sq0, sq1 := p.subLoads(sub, c.load, fl[:], fq0[:], fq1[:])
	// the dead loads turned into the frame now; the follower loads are in it
	turn := func(v, f []float64) vec3 {
		d := toAxes(c.E, fromAxes(c.E0, vec3{v[0] - f[0], v[1] - f[1], v[2] - f[2]}))
		return d.add(vec3{f[0], f[1], f[2]})
	}
	var end [12]float64
	for b := 0; b < 12; b += 3 {
		l := turn(bl[b:b+3], fl[b:b+3])
		for i := range 3 {
			end[b+i] = c.nl[b+i] - l[i]
		}
	}
	var q0, q1 [6]float64
	for b := 0; b < 6; b += 3 {
		a, z := turn(sq0[b:b+3], fq0[b:b+3]), turn(sq1[b:b+3], fq1[b:b+3])
		copy(q0[b:b+3], a[:])
		copy(q1[b:b+3], z[:])
	}
	load := func(c int) poly { return poly{q0[c], (q1[c] - q0[c]) / sub.L} }
	n := load(0).integral(end[0]).scale(-1)
	vy := load(1).integral(end[1])
	vz := load(2).integral(end[2])
	tq := load(3).integral(end[3]).scale(-1)
	mz := vy.integral(-end[5]).add(load(5).integral(0).scale(-1))
	my := vz.integral(end[4]).add(load(4).integral(0)).scale(-1)
	// the displacement of a point at ξ = x/L: u₁ + ξ·u₂₁ + v(ξ)·e₂ + w(ξ)·e₃, with v′ = θ̄z and w′ = −θ̄y
	g := c.el.bar
	a, b := c.n[0], c.n[1]
	u1 := p.disp(a)
	u21 := p.disp(b).sub(u1)
	l := p.x0[b].add(p.disp(b)).sub(p.x0[a].add(u1)).norm()
	cubic := func(t1, t2 float64) [4]float64 { return [4]float64{0, l * t1, -l * (2*t1 + t2), l * (t1 + t2)} }
	vc, wc := cubic(c.ud[5], c.ud[11]), cubic(-c.ud[4], -c.ud[10])
	r1, r2 := vec3{p.u[6*a+3], p.u[6*a+4], p.u[6*a+5]}, vec3{p.u[6*b+3], p.u[6*b+4], p.u[6*b+5]}
	scaled := func(out poly) poly {
		for i := range out {
			out[i] /= math.Pow(sub.L, float64(i))
		}
		return out
	}
	disp := func(axis vec3) poly {
		out := make(poly, 4)
		out[0], out[1] = u1.dot(axis), u21.dot(axis)
		for i := range 4 {
			out[i] += vc[i]*c.E[1].dot(axis) + wc[i]*c.E[2].dot(axis)
		}
		return scaled(out)
	}
	rx := scaled(poly{r1.dot(g.axes[0]), r2.sub(r1).dot(g.axes[0])})
	sub.fields = &barFields{f: [10]poly{n, vy, vz, tq, my, mz, disp(g.axes[0]), disp(g.axes[1]), disp(g.axes[2]), rx}}
}

// geoOptions are the keys of a static analysis with geometry "nonlinear".
type geoOptions struct {
	on         bool
	tol        float64
	maxIter    int
	increments int
	arc        bool // control "arcLength"
	maxSteps   int
	monitor    int            // the degree of freedom of the path (6·node + component), or −1: the largest translation
	branch     bool           // branch "secondary": leave the path at the first bifurcation (stability.go)
	imperfect  []imperfection // the shapes of linear buckling added to the geometry (imperfection.go)
	push       *pushover      // analysis.pushover (plastic.go)
	given      []string       // the keys of the steps given without geometry nonlinear: for the plastic hinges
	incGiven   bool           // increments was given
	loadGiven  bool           // control "load" was given
	collapse   bool           // analysis.collapse: past all the loads, to the mechanism (plastic.go)
}

// PathPoint is a point of the path of equilibrium of a nonlinear analysis: the fraction of the loads and the
// displacement monitored (analysis.monitor), or the largest translation of a node.
type PathPoint struct {
	Load     float64 `json:"load"`
	Value    float64 `json:"value"`
	Unstable int     `json:"unstable,omitempty"` // the negative eigenvalues of the tangent: 0, stable
	// the force of the master on the slave of each pair of surfaces in contact
	Contact [][3]float64 `json:"contact,omitempty"`
}

// monitored is the value of the path in the current state.
func (p *geoProblem) monitored() float64 {
	if d := p.s.m.geo.monitor; d >= 0 {
		return p.u[d]
	}
	big := 0.0
	for n := range len(p.s.m.Nodes) {
		big = math.Max(big, p.disp(n).norm())
	}
	return big
}

// readGeometry reads analysis.geometry and its keys.
func (m *Model) readGeometry(a *object) {
	if m.coupled {
		for _, k := range []string{"tolerance", "maxIterations"} {
			a.used[k] = true
		}
		m.geo = geoOptions{monitor: -1, increments: 1, maxIter: a.integer("maxIterations", 50, 1, 10000), tol: a.numOr("tolerance", 1e-8)}
	}
	if !a.has("geometry") || a.oneOf("geometry", "linear", "linear", "nonlinear") != "nonlinear" {
		if m.Analysis == "static" && m.Problem == "structural" {
			m.readSteps(a)
			return
		}
		if a.has("geometry") {
			return
		}
		for _, k := range []string{"increments", "tolerance", "maxIterations", "control", "maxSteps", "monitor", "branch", "imperfection", "pushover", "collapse"} {
			if a.has(k) && m.Analysis != "membrane" && !(m.coupled && (k == "tolerance" || k == "maxIterations")) {
				a.used[k] = true
				a.fail(k, "applies to geometry nonlinear only")
			}
		}
		return
	}
	if m.coupled && !m.structural() {
		return // what the structure reads
	}
	if m.Analysis != "static" && m.Analysis != "transient" && !m.coupled || m.Problem != "structural" {
		a.fail("geometry", "nonlinear applies to the static, transient and thermomechanical analyses of a structural problem")
		return
	}
	if m.Analysis != "static" {
		for _, k := range []string{"increments", "control", "maxSteps", "monitor", "branch", "imperfection", "pushover", "collapse"} {
			if a.has(k) && k != "increments" {
				a.used[k] = true
				a.fail(k, "applies to the static analysis")
			}
		}
	}
	m.geo = geoOptions{on: true, incGiven: a.has("increments"), increments: a.integer("increments", 1, 1, 10000), maxIter: a.integer("maxIterations", 50, 1, 10000),
		tol: a.numOr("tolerance", 1e-8), arc: a.oneOf("control", "load", "load", "arcLength") == "arcLength", monitor: -1}
	m.geo.loadGiven = a.has("control") && !m.geo.arc
	if m.geo.tol <= 0 || m.geo.tol >= 1 {
		a.fail("tolerance", "must be between 0 and 1")
	}
	if a.has("maxSteps") && !m.geo.arc && !a.has("pushover") {
		a.used["maxSteps"] = true
		a.fail("maxSteps", "applies to control arcLength only")
	}
	m.geo.maxSteps = a.integer("maxSteps", 200, 1, 100000)
	if m.Analysis == "static" {
		m.geo.branch = a.oneOf("branch", "primary", "primary", "secondary") == "secondary"
		if m.geo.branch && !m.geo.arc {
			a.fail("branch", "secondary needs control arcLength (the path after a bifurcation may fall)")
		}
		m.readImperfection(a)
		m.readPushover(a)
	}
	m.readMonitor(a)
}

// readMonitor reads analysis.monitor.
func (m *Model) readMonitor(a *object) {
	if a.has("monitor") {
		o := newObject(a.at("monitor"), a.get("monitor"), a.e)
		if o.m != nil {
			node := o.integer("node", -1, 0, 1<<30)
			dof := o.oneOf("dof", "", dofNames...)
			for c, name := range dofNames {
				if name == dof && node >= 0 {
					m.geo.monitor = 6*node + c
				}
			}
			if !o.has("node") || !o.has("dof") {
				o.fail("node", "the monitor needs node and dof")
			}
			o.done()
		}
	}
}

// checkGeometry tells of what the nonlinear analysis does not take.
func (m *Model) checkGeometry(e *errorList) {
	if !m.geo.on && m.Analysis != "buckling" {
		return
	}
	if m.geo.on {
		for _, lc := range m.cases {
			if !lc.fixed {
				continue
			}
			hot := false
			for _, t := range lc.dT {
				hot = hot || t != 0
			}
			for _, el := range lc.elems {
				hot = hot || el.dT != [3]float64{}
			}
			if hot {
				e.add("loads", "a change of temperature is not a fixed load in geometry nonlinear: it grows with the load factor")
			}
		}
	}
	what := "geometry nonlinear"
	if m.Analysis == "buckling" {
		what = "the buckling analysis"
	}
	if d := m.geo.monitor; d >= 0 && d/6 >= len(m.Nodes) {
		e.add("analysis.monitor.node", "there is no node %d", d/6)
	}
	if m.Analysis == "transient" {
		m.checkGeoTransient(e)
	}
	for k, el := range m.elems {
		path := fmt.Sprintf("elements[%d]", k)
		switch {
		case el.typ.kind == kindBar:
			e.add(path, "%s does not take %s elements", what, el.typ.name)
			return
		case el.bar != nil && el.bar.arm != [2]vec3{}:
			e.add(path, "%s takes no offsets", what)
			return
		}
		if _, ok := m.foundations[k]; ok {
			e.add(path, "%s takes no elastic foundation", what)
			return
		}
	}
}
