package fem

import "math"

// Follower loads (follower: true on a load) turn with the structure in the analyses with geometry nonlinear, static
// and transient:
//   - the pressures (p, hydrostatic) on shells, on the boundary of the 2D and 3D continuum and on the sides of
//     shells act on the area and along the normal the surface has now; a hydrostatic pressure takes the depth of
//     each point now (a roof that sags takes more water: ponding);
//   - the forces at a node with rotations (frames, shells) turn with the node;
//   - the distributed and point loads of FRAME2D and FRAME3D, in their local axes, turn with the chord of the bar
//     (its co-rotational frame); a point load inside the bar, with the section where it acts.
//
// They are taken as what they add to the dead load they are on the shape given (whose nodal equivalents the linear
// system assembled): f(x) − f(X), so that without displacements the problem is the same, and a model without them is
// solved as before. Their stiffness ∂f/∂u is not symmetric; the Newton solver factorises the tangent with it as L·U.
// The loads per unit length or area of the frames are per unit length of the bar given (they turn, they do not grow
// with it).

type followKind int8

const (
	followFace     followKind = iota // a pressure on a shell
	followSide                       // a pressure on a boundary: a side of the 2D continuum or of a shell, a face of the 3D continuum
	followNode                       // forces at a node
	followBar                        // the loads along a frame, local
	followBarPoint                   // a point load inside a frame, local
)

// followHydro is the pressure of a liquid now: sign·gamma·(level − x[up]) below the level.
type followHydro struct {
	level, gamma, sign float64
	up                 int
}

func (h *followHydro) at(x vec3) (p, dp float64) {
	if d := h.level - x[h.up]; d > 0 {
		return h.sign * h.gamma * d, -h.sign * h.gamma
	}
	return 0, 0
}

// followLoad is a follower load as it was read.
type followLoad struct {
	kind   followKind
	cas    int // its load case (time function)
	elem   int
	side   edge
	node   int
	p      float64
	hydro  *followHydro
	a, b   float64    // followBar: the span, as fractions of the bar
	q0, q1 [6]float64 // followBar: local, at a and b
	at     float64    // followBarPoint
	f      [6]float64 // followNode (global), followBarPoint (local)
}

func (m *Model) addFollow(f followLoad) {
	f.cas = m.current
	m.follows = append(m.follows, f)
}

// readFollower reads the key follower of a load.
func (m *Model) readFollower(c *object) bool {
	if !c.has("follower") {
		c.used["follower"] = true
		return false
	}
	b, ok := c.get("follower").(bool)
	switch {
	case !ok:
		c.fail("follower", "must be true or false")
		return false
	case b && m.Analysis == "buckling":
		if !m.warnedFollow {
			m.warnedFollow = true
			m.warnings = append(m.warnings, "the linear buckling analysis takes the follower loads as dead (their stiffness is left out)")
		}
		return false
	case b && m.geo.on && m.cases[m.current].fixed:
		c.fail("follower", "a fixed load does not follow: only the loads that grow with the load factor may")
		return false
	case b && !m.geo.on:
		c.fail("follower", "loads turn with the structure only with geometry nonlinear (analysis.geometry \"nonlinear\"): in a linear "+
			"analysis every load keeps its direction")
		return false
	}
	return b
}

// followNode records the forces f at node n as following its rotation.
func (m *Model) followNode(c *object, has [][6]bool, n int, f [6]float64) {
	turns := has[n][5]
	if m.Dim == 3 {
		turns = has[n][3] && has[n][4] && has[n][5]
		if f[3] != 0 || f[4] != 0 || f[5] != 0 {
			c.fail("follower", "in 3D a moment does not follow the node: give mx, my, mz in a load without follower")
			return
		}
	}
	if !turns {
		c.fail("follower", "node %d has no rotations (only frames and shells give them): its forces cannot turn with it", n)
		return
	}
	m.addFollow(followLoad{kind: followNode, node: n, f: f})
}

// followPoint records a point load (local) inside bar k at the fraction at, turning with the section there.
func (m *Model) followPoint(c *object, k int, at float64, q [6]float64) {
	el := m.elems[k]
	switch {
	case el.typ.kind != kindFrame:
		c.fail("follower", "element %d is %s: only the loads of frames turn with them", k, el.typ.name)
	case m.Dim == 3 && (q[3] != 0 || q[4] != 0 || q[5] != 0):
		c.fail("follower", "in 3D a moment does not follow the bar: give mx, my, mz in a load without follower")
	default:
		m.addFollow(followLoad{kind: followBarPoint, elem: k, at: at, f: q})
	}
}

// follower is a follower load of the nonlinear analysis, on its degrees of freedom.
type follower struct {
	*followLoad
	dofs  []int
	nodes []int // followFace, followSide: the nodes of the surface; followNode: the node
	tri   []int // a side of a shell: the nodes of its triangle
	sgn   float64
	thick float64
	beam  *geoBeam
	corot *geoCorot
	local [12]float64 // followBar: the nodal equivalents on the sub-element, local
	q0    [6]float64  // followBar: the load on the sub-element, at its ends
	q1    [6]float64
	f0    vec3      // followNode: the forces given, global
	ref   []float64 // the forces on the shape given
}

// barEquivalents are the nodal forces (local, at the ends of a sub-element of length L) of loads that go linearly from
// q0 to q1 along it, as the linear frame takes them.
func barEquivalents(L float64, q0, q1 [6]float64, dim int, phi [2]float64) (f [12]float64) {
	axial := func(c int) {
		f[c] += L * (2*q0[c] + q1[c]) / 6
		f[c+6] += L * (q0[c] + 2*q1[c]) / 6
	}
	axial(0)
	axial(3)
	// the transverse loads by the shape functions of the Timoshenko beam (Φ = 0: Euler–Bernoulli's), its fixed-end
	// forces
	cross := func(v, r int, sg, ph float64) {
		a, b := q0[v], q1[v]
		d := 1 + ph
		f[v] += L * (a*(0.35+ph/3) + b*(0.15+ph/6)) / d
		f[v+6] += L * (a*(0.15+ph/6) + b*(0.35+ph/3)) / d
		f[r] += sg * L * L * (a*(1.0/20+ph/24) + b*(1.0/30+ph/24)) / d
		f[r+6] -= sg * L * L * (a*(1.0/30+ph/24) + b*(1.0/20+ph/24)) / d
		// distributed moments, on the rotation of the section (sg·w' without shear)
		a, b = sg*q0[r], sg*q1[r]
		f[v] -= (a + b) / (2 * d)
		f[v+6] += (a + b) / (2 * d)
		f[r] += sg * L * (a*(1.0/12+ph/3) + b*(-1.0/12+ph/6)) / d
		f[r+6] += sg * L * (a*(-1.0/12+ph/6) + b*(1.0/12+ph/3)) / d
	}
	cross(1, 5, 1, phi[0])
	if dim == 3 {
		cross(2, 4, -1, phi[1])
	}
	return f
}

// followers builds the follower loads of the problem from those of the model, with their forces on the shape given.
func (p *geoProblem) followers() {
	s := p.s
	m := s.m
	add := func(fl *follower) {
		fl.ref = p.followForce(fl, nil)
		p.follow = append(p.follow, fl)
	}
	translations := func(nodes []int, per int) []int {
		var out []int
		for _, n := range nodes {
			for c := range per {
				out = append(out, 6*n+c)
			}
		}
		return out
	}
	for i := range m.follows {
		f := &m.follows[i]
		fl := &follower{followLoad: f}
		switch f.kind {
		case followFace:
			el := m.elems[f.elem]
			fl.nodes = el.nodes[:3]
			c := p.x0[fl.nodes[1]].sub(p.x0[fl.nodes[0]]).cross(p.x0[fl.nodes[2]].sub(p.x0[fl.nodes[0]]))
			fl.sgn = math.Copysign(1, c.dot(el.shell.axes[2]))
			fl.dofs = translations(fl.nodes, 3)
			add(fl)
		case followSide:
			el := m.elems[f.elem]
			switch {
			case el.typ.kind == kindShell:
				fl.nodes, fl.tri = f.side.nodes[:2], el.nodes[:3]
				c := p.x0[fl.tri[1]].sub(p.x0[fl.tri[0]]).cross(p.x0[fl.tri[2]].sub(p.x0[fl.tri[0]]))
				fl.sgn = math.Copysign(1, c.dot(el.shell.axes[2]))
				fl.thick = el.sec.T
				fl.dofs = translations(fl.tri, 3)
			case f.side.face: // the 3D continuum: the outward normal of its nodes' order
				fl.nodes, fl.sgn = f.side.nodes, -1
				fl.dofs = translations(fl.nodes, 3)
			default:
				fl.nodes, fl.thick = f.side.nodes, el.sec.T
				fl.dofs = translations(fl.nodes, 2)
			}
			add(fl)
		case followNode:
			fl.nodes = []int{f.node}
			fl.f0 = vec3{f.f[0], f.f[1], f.f[2]}
			n := 6 * f.node
			if m.Dim == 2 {
				fl.dofs = []int{n, n + 1, n + 5}
			} else {
				fl.dofs = []int{n, n + 1, n + 2, n + 3, n + 4, n + 5}
			}
			add(fl)
		case followBarPoint:
			el := m.elems[f.elem]
			fr := s.frames[f.elem]
			node := -1
			switch {
			case f.at <= 1e-9:
				node = el.nodes[0]
			case f.at >= 1-1e-9:
				node = el.nodes[1]
			default:
				for _, sub := range fr.subs {
					if math.Abs((sub.x0+sub.L)/el.bar.L-f.at) <= 1e-9 {
						node = sub.piece.dofs[6] / 6
					}
				}
			}
			if node < 0 {
				continue // (the cuts of the bar put a node at every point load)
			}
			g := el.bar.toGlobal(vec3{f.f[0], f.f[1], f.f[2]})
			if m.Dim == 2 {
				g[2] = 0
			}
			fn := &followLoad{kind: followNode, cas: f.cas, node: node, f: [6]float64{g[0], g[1], g[2]}}
			fl = &follower{followLoad: fn, nodes: []int{node}, f0: g}
			n := 6 * node
			if m.Dim == 2 {
				fl.dofs = []int{n, n + 1, n + 5}
			} else {
				fl.dofs = []int{n, n + 1, n + 2, n + 3, n + 4, n + 5}
			}
			add(fl)
		case followBar:
			el := m.elems[f.elem]
			for _, sub := range s.frames[f.elem].subs {
				a, b := sub.x0/el.bar.L, (sub.x0+sub.L)/el.bar.L
				if mid := (a + b) / 2; mid < f.a || mid > f.b {
					continue
				}
				fs := &follower{followLoad: f}
				for c := range 6 {
					slope := (f.q1[c] - f.q0[c]) / (f.b - f.a)
					fs.q0[c] = f.q0[c] + slope*(a-f.a)
					fs.q1[c] = f.q0[c] + slope*(b-f.a)
				}
				fs.local = barEquivalents(sub.L, fs.q0, fs.q1, el.typ.dim, sub.phi(el))
				if p.followOf == nil {
					p.followOf = map[*subElement][]*follower{}
				}
				p.followOf[sub] = append(p.followOf[sub], fs)
				if bm, ok := p.beamOf[sub]; ok {
					fs.beam = bm
					d := beamDofs(bm)
					fs.dofs = d[:]
				} else {
					fs.corot = p.corotSub[sub]
					fs.dofs = corotDofs(fs.corot)
				}
				add(fs)
			}
		}
	}
}

// pos is the position of a node now.
func (p *geoProblem) pos(n int) vec3 { return p.x0[n].add(p.disp(n)) }

// followScale is the factor of the loads of a case now (the time function, in the transient analysis).
func (p *geoProblem) followScale(cas int) float64 {
	if p.fscale == nil || cas >= len(p.fscale) {
		return 1
	}
	return p.fscale[cas]
}

// followForce gives the forces of a follower load on its degrees of freedom in the state now and, if k is not nil,
// their derivative ∂f/∂u (by rows; the rotations in 3D are spins).
func (p *geoProblem) followForce(fl *follower, k []float64) []float64 {
	nd := len(fl.dofs)
	f := make([]float64, nd)
	if k != nil {
		clear(k)
	}
	switch fl.kind {
	case followFace:
		var x [3]vec3
		var P [3]float64
		var dP [3]vec3
		for a, n := range fl.nodes {
			x[a] = p.pos(n)
			P[a] = fl.p
			if fl.hydro != nil {
				v, d := fl.hydro.at(x[a])
				P[a] += v
				dP[a][fl.hydro.up] = d
			}
		}
		facePressure(x, P, dP, fl.sgn, f, k)
	case followSide:
		switch {
		case fl.tri != nil:
			p.shellSide(fl, f, k)
		case fl.side.face:
			nn := len(fl.nodes)
			x, P, dP := make([]vec3, nn), make([]float64, nn), make([]vec3, nn)
			for a, n := range fl.nodes {
				x[a] = p.pos(n)
				P[a] = fl.p
				if fl.hydro != nil {
					v, d := fl.hydro.at(x[a])
					P[a] += v
					dP[a][fl.hydro.up] = d
				}
			}
			if nn == 3 {
				facePressure([3]vec3(x), [3]float64(P), [3]vec3(dP), fl.sgn, f, k)
			} else {
				facePressureN(x, P, dP, fl.sgn, f, k)
			}
		default:
			p.side2D(fl, f, k)
		}
	case followNode:
		n := fl.nodes[0]
		if p.rot == nil { // 2D: turned by the rotation of the node about z
			th := p.u[6*n+5]
			cs, sn := math.Cos(th), math.Sin(th)
			fx, fy := cs*fl.f0[0]-sn*fl.f0[1], sn*fl.f0[0]+cs*fl.f0[1]
			f[0], f[1] = fx, fy
			if k != nil {
				k[0*3+2], k[1*3+2] = -fy, fx
			}
			break
		}
		g := p.rot[n].vec(fl.f0)
		copy(f[:3], g[:])
		if k != nil { // δf = δω × f
			sp := spinOf(g)
			for i := range 3 {
				for j := range 3 {
					k[i*6+3+j] = -sp[i][j]
				}
			}
		}
	case followBar:
		if fl.beam != nil {
			p.followBeam(fl, f, k)
		} else {
			p.followCorot(fl, f, k)
		}
	}
	return f
}

// facePressure adds the nodal forces of a pressure linear over a triangle (P at its corners) along sgn·c, c = (x₁ −
// x₀) × (x₂ − x₀) (twice the area vector): fₙ = sgn/2·c·(ΣP + Pₙ)/12; and with k (9 × 9) their derivative, dP the
// derivative of each P with the position of its node. ∂c/∂xₘ = Spin(xₘ₊₂ − xₘ₊₁).
func facePressure(x [3]vec3, P [3]float64, dP [3]vec3, sgn float64, f, k []float64) {
	c := x[1].sub(x[0]).cross(x[2].sub(x[0]))
	sum := P[0] + P[1] + P[2]
	for n := range 3 {
		w := sgn / 24 * (sum + P[n])
		for i := range 3 {
			f[3*n+i] += w * c[i]
		}
	}
	if k == nil {
		return
	}
	for m := range 3 {
		dc := spinOf(x[(m+2)%3].sub(x[(m+1)%3]))
		for n := range 3 {
			w := sgn / 24 * (sum + P[n])
			dw := sgn / 24 // ∂(ΣP + Pₙ)/∂Pₘ = 1 + δₙₘ
			if n == m {
				dw *= 2
			}
			for i := range 3 {
				for j := range 3 {
					k[(3*n+i)*9+3*m+j] += w*dc[i][j] + c[i]*dw*dP[m][j]
				}
			}
		}
	}
}

// facePressureN is facePressure on a face of 6 or 4 nodes, by points: fₐ = sgn·Σ Nₐ·P·n·w, n = x,ξ × x,η and P
// interpolated from the nodes; ∂n/∂x_b = Nb,η·Spin(x,ξ) − Nb,ξ·Spin(x,η).
func facePressureN(x []vec3, P []float64, dP []vec3, sgn float64, f, k []float64) {
	nn := len(x)
	ft := faceType(nn)
	nd := 3 * nn
	for _, g := range ft.massPoints() {
		n, dx, dy, tx, ty, normal := facePoint(x, ft, g)
		pr := 0.0
		for i := range n {
			pr += n[i] * P[i]
		}
		for a := range nn {
			for i := range 3 {
				f[3*a+i] += sgn * g.w * n[a] * pr * normal[i]
			}
		}
		if k == nil {
			continue
		}
		sx, sy := spinOf(tx), spinOf(ty)
		for b := range nn {
			var dn mat3
			for i := range 3 {
				for j := range 3 {
					dn[i][j] = dy[b]*sx[i][j] - dx[b]*sy[i][j]
				}
			}
			for a := range nn {
				c := sgn * g.w * n[a]
				for i := range 3 {
					for j := range 3 {
						k[(3*a+i)*nd+3*b+j] += c * (pr*dn[i][j] + normal[i]*n[b]*dP[b][j])
					}
				}
			}
		}
	}
}

// side2D is a pressure on a side of the 2D continuum (2 or 3 nodes): f = ∫N·pr·T·(−ty, tx), as edgePiece takes it.
func (p *geoProblem) side2D(fl *follower, f, k []float64) {
	nn := len(fl.nodes)
	x := make([]vec3, nn)
	P := make([]float64, nn)
	dP := make([]float64, nn)
	for i, n := range fl.nodes {
		x[i] = p.pos(n)
		if fl.hydro != nil {
			P[i], dP[i] = fl.hydro.at(x[i])
		}
	}
	m := 2 * nn
	for g, s := range line3x {
		N, dN := lineShape(nn, s)
		pr := fl.p
		var tx, ty float64
		for i := range nn {
			pr += N[i] * P[i]
			tx += dN[i] * x[i][0]
			ty += dN[i] * x[i][1]
		}
		w := fl.thick * line3w[g]
		dw := 0.0 // ∂w/∂r, of a body of revolution
		if m2 := p.s.m; m2.axisymmetric() {
			r := 0.0
			for i := range nn {
				r += N[i] * x[i][0]
			}
			dw = w * m2.turn(1)
			w *= m2.turn(r)
		}
		for i := range nn {
			f[2*i] -= N[i] * pr * w * ty
			f[2*i+1] += N[i] * pr * w * tx
			if k == nil {
				continue
			}
			for j := range nn {
				k[(2*i)*m+2*j+1] -= N[i] * pr * w * dN[j]
				k[(2*i+1)*m+2*j] += N[i] * pr * w * dN[j]
				k[(2*i)*m+2*j] -= N[i] * pr * dw * N[j] * ty
				k[(2*i+1)*m+2*j] += N[i] * pr * dw * N[j] * tx
				if dP[j] != 0 { // the hydrostatic pressure, with the height of the nodes (y)
					dpr := N[j] * dP[j]
					k[(2*i)*m+2*j+1] -= N[i] * dpr * w * ty
					k[(2*i+1)*m+2*j+1] += N[i] * dpr * w * tx
				}
			}
		}
	}
}

// shellSide is a pressure on a side (a, b) of a shell, in its plane: fₐ = f_b = −p·T/2·(d × ê), d = x_b − xₐ and ê
// the normal of the triangle now, on the translations of its three nodes.
func (p *geoProblem) shellSide(fl *follower, f, k []float64) {
	var x [3]vec3
	for i, n := range fl.tri {
		x[i] = p.pos(n)
	}
	at := func(n int) int {
		for i, t := range fl.tri {
			if t == n {
				return i
			}
		}
		return 0
	}
	ia, ib := at(fl.nodes[0]), at(fl.nodes[1])
	c := x[1].sub(x[0]).cross(x[2].sub(x[0]))
	lc := c.norm()
	e := c.scale(fl.sgn / lc)
	d := x[ib].sub(x[ia])
	s := -fl.p * fl.thick / 2
	v := d.cross(e).scale(s)
	for _, a := range []int{ia, ib} {
		for i := range 3 {
			f[3*a+i] += v[i]
		}
	}
	if k == nil {
		return
	}
	// δ(d × ê) = −Spin(ê)·δd + Spin(d)·sgn·(I − ê·êᵀ)/|c|·δc
	se, sd := spinOf(e), spinOf(d)
	var proj mat3
	for i := range 3 {
		for j := range 3 {
			proj[i][j] = -e[i] * e[j]
		}
		proj[i][i]++
	}
	de := sd.mul(proj) // times sgn/|c|·δc
	for m := range 3 {
		dc := spinOf(x[(m+2)%3].sub(x[(m+1)%3]))
		blk := de.mul(dc)
		for i := range 3 {
			for j := range 3 {
				g := fl.sgn / lc * blk[i][j]
				if m == ib {
					g -= se[i][j]
				}
				if m == ia {
					g += se[i][j]
				}
				for _, a := range []int{ia, ib} {
					k[(3*a+i)*9+3*m+j] += s * g
				}
			}
		}
	}
}

// followBeam is the local load of a FRAME2D sub-element turned with its chord: the forces of each end R(β)·(l₀, l₁),
// the moments as they are; ∂β/∂u = z/l.
func (p *geoProblem) followBeam(fl *follower, f, k []float64) {
	b := fl.beam
	x21 := p.pos(b.n[1]).sub(p.pos(b.n[0]))
	l := math.Hypot(x21[0], x21[1])
	c, s := x21[0]/l, x21[1]/l
	z := [6]float64{s, -c, 0, -s, c, 0}
	for e, at := range []int{0, 6} {
		lx, ly := fl.local[at], fl.local[at+1]
		fx, fy := c*lx-s*ly, s*lx+c*ly
		f[3*e], f[3*e+1], f[3*e+2] = fx, fy, fl.local[at+5]
		if k != nil {
			for j := range 6 {
				k[(3*e)*6+j] = -fy * z[j] / l
				k[(3*e+1)*6+j] = fx * z[j] / l
			}
		}
	}
}

// corotFrame is the CR frame of a co-rotational element now and the spin of the frame against the variations of its
// nodes (in the frame), as corot computes them.
func (p *geoProblem) corotFrame(c *geoCorot) (e [3]vec3, g [3][]float64) {
	nn := len(c.n)
	x := make([]vec3, nn)
	var mean vec3
	for _, n := range c.n {
		mean = mean.add(p.disp(n))
	}
	mean = mean.scale(1 / float64(nn))
	for a, n := range c.n {
		x[a] = c.xc[a].add(p.disp(n).sub(mean))
	}
	return p.frame(c, x, make([]vec3, nn))
}

// followCorot is the local load of a FRAME3D sub-element turned with its CR frame E: each force and moment E·l;
// δ(E·l) = δω × E·l, δω the spin of the frame.
func (p *geoProblem) followCorot(fl *follower, f, k []float64) {
	e, g := p.corotFrame(fl.corot)
	for b := range 4 {
		v := fromAxes(e, vec3{fl.local[3*b], fl.local[3*b+1], fl.local[3*b+2]})
		copy(f[3*b:3*b+3], v[:])
	}
	if k == nil {
		return
	}
	for col := range 12 {
		bj, cc := col/3, col%3
		var wl vec3 // the spin of the frame (local) for a unit variation of this global degree of freedom
		for i := range 3 {
			for l := range 3 {
				wl[i] += g[i][3*bj+l] * e[l][cc]
			}
		}
		w := fromAxes(e, wl)
		for b := range 4 {
			d := w.cross(vec3{f[3*b], f[3*b+1], f[3*b+2]})
			for i := range 3 {
				k[(3*b+i)*12+col] = d[i]
			}
		}
	}
}
