package fem

import (
	"fmt"
	"math"
)

// SHELL3D: a flat triangle that adds
//   - the optimal membrane triangle with drilling rotations of C. A. Felippa,
//     "A study of optimal membrane triangles with drilling freedoms", CMAME 192
//     (2003) 2125–2168 (OPT, the template of eq. 32 with the parameters of 42);
//   - the DKT plate of Batoz, Bathe and Ho (1980).
//
// Its 18 local degrees of freedom are u, v, w, θx, θy, θz of each node.

// shellGeometry is the plane of a shell: local axes (z is the normal) and the
// coordinates of its nodes in them.
type shellGeometry struct {
	axes [3]vec3
	x, y [3]float64
	area float64
}

func (g *shellGeometry) toLocal(v vec3) vec3 {
	return vec3{g.axes[0].dot(v), g.axes[1].dot(v), g.axes[2].dot(v)}
}

func (g *shellGeometry) toGlobal(v vec3) vec3 {
	return g.axes[0].scale(v[0]).add(g.axes[1].scale(v[1])).add(g.axes[2].scale(v[2]))
}

// shellLevel: an element whose normal is within about 1° of the vertical is horizontal, with x along global X.
const shellLevel = 0.02

func newShellGeometry(m *Model, el *element) (*shellGeometry, string) {
	p := [3]vec3{m.Nodes[el.nodes[0]], m.Nodes[el.nodes[1]], m.Nodes[el.nodes[2]]}
	a, b := p[1].sub(p[0]), p[2].sub(p[0])
	z := a.cross(b)
	size := math.Max(a.norm(), b.norm())
	if !(z.norm() > 1e-10*size*size) {
		return nil, "its nodes are aligned"
	}
	z = z.scale(1 / z.norm())
	ref := vec3{1, 0, 0}
	if el.orient != nil {
		copy(ref[:], el.orient)
	} else if h := math.Hypot(z[0], z[1]); h > shellLevel {
		// not horizontal: x is horizontal, global Z × z (round a tank wall, the way of its normal; y goes up)
		ref = vec3{-z[1] / h, z[0] / h, 0}
	}
	x := ref.sub(z.scale(ref.dot(z)))
	if ref.norm() == 0 || x.norm() < 1e-6*ref.norm() {
		return nil, "its orientation is normal to the shell"
	}
	x = x.scale(1 / x.norm())
	g := &shellGeometry{axes: [3]vec3{x, z.cross(x), z}}
	for i, q := range p {
		v := g.toLocal(q.sub(p[0]))
		g.x[i], g.y[i] = v[0], v[1]
	}
	g.area = ((g.x[1]-g.x[0])*(g.y[2]-g.y[0]) - (g.x[2]-g.x[0])*(g.y[1]-g.y[0])) / 2
	return g, ""
}

// planeStress is E of the membrane; times t³/12, that of the plate.
func planeStress(e, nu float64) [3][3]float64 {
	c := e / (1 - nu*nu)
	return [3][3]float64{{c, c * nu, 0}, {c * nu, c, 0}, {0, 0, c * (1 - nu) / 2}}
}

// membrane has the matrices of Fig. 10 of the paper, on u, v, θ of each node.
type membrane struct {
	l    [9][3]float64 // force lumping (22), thickness included
	tTh  [3][9]float64 // hierarchical rotations (16)
	te   [3][3]float64 // natural to Cartesian strains
	q    [3][3][3]float64
	area float64
}

func newMembrane(x, y [3]float64) *membrane {
	x12, x23, x31 := x[0]-x[1], x[1]-x[2], x[2]-x[0]
	y12, y23, y31 := y[0]-y[1], y[1]-y[2], y[2]-y[0]
	x21, x32, x13, y21, y32, y13 := -x12, -x23, -x31, -y12, -y23, -y31
	m := &membrane{area: (y21*x13 - x21*y13) / 2}
	const ab = 1.5 / 6
	m.l = [9][3]float64{
		{y23, 0, x32}, {0, x32, y23},
		{y23 * (y13 - y21) * ab, x32 * (x31 - x12) * ab, (x31*y13 - x12*y21) * 2 * ab},
		{y31, 0, x13}, {0, x13, y31},
		{y31 * (y21 - y32) * ab, x13 * (x12 - x23) * ab, (x12*y21 - x23*y32) * 2 * ab},
		{y12, 0, x21}, {0, x21, y12},
		{y12 * (y32 - y13) * ab, x21 * (x23 - x31) * ab, (x23*y32 - x31*y13) * 2 * ab},
	}
	a4 := 4 * m.area
	for i := range m.tTh {
		m.tTh[i] = [9]float64{x32 / a4, y32 / a4, 0, x13 / a4, y13 / a4, 0, x21 / a4, y21 / a4, 0}
		m.tTh[i][3*i+2] = 1
	}
	l21, l32, l13 := x21*x21+y21*y21, x32*x32+y32*y32, x13*x13+y13*y13
	d := m.area * a4
	m.te = [3][3]float64{
		{y23 * y13 * l21 / d, y31 * y21 * l32 / d, y12 * y32 * l13 / d},
		{x23 * x13 * l21 / d, x31 * x21 * l32 / d, x12 * x32 * l13 / d},
		{(y23*x31 + x32*y13) * l21 / d, (y31*x12 + x13*y21) * l32 / d, (y12*x23 + x21*y32) * l13 / d},
	}
	// β1…β9 of the optimal element (42).
	b := [10]float64{0, 1, 2, 1, 0, 1, -1, -1, -1, -2}
	order := [3][3][3]int{
		{{1, 2, 3}, {4, 5, 6}, {7, 8, 9}},
		{{9, 7, 8}, {3, 1, 2}, {6, 4, 5}},
		{{5, 6, 4}, {8, 9, 7}, {2, 3, 1}},
	}
	side := [3]float64{l21, l32, l13}
	for c := range order {
		for i := range order[c] {
			for j, k := range order[c][i] {
				m.q[c][i][j] = b[k] / side[i] * 2 * m.area / 3
			}
		}
	}
	return m
}

// higher is the matrix of the deviatoric Cartesian strains at a point.
func (m *membrane) higher(z [3]float64) (b [3][9]float64) {
	var t [3][3]float64
	for i := range t {
		for j := range t {
			for k := range 3 {
				for c := range z {
					t[i][j] += m.te[i][k] * z[c] * m.q[c][k][j]
				}
			}
		}
	}
	for i := range b {
		for j := range b[i] {
			for k := range t {
				b[i][j] += t[i][k] * m.tTh[k][j]
			}
		}
	}
	return b
}

// stiffness returns the basic and the higher order parts.
// stiffness is that of the membrane stiffness a (N = a·ε: E·t/(1 − ν²)… of an isotropic shell); β0 of Felippa's
// optimum with the Poisson's ratio a12/√(a11·a22).
func (m *membrane) stiffness(a [3][3]float64) (kb, kh [9][9]float64) {
	addBtDB(&kb, m.l, a, 1/(4*m.area))
	nu := a[0][1] / math.Sqrt(a[0][0]*a[1][1])
	beta0 := math.Max((1-4*nu*nu)/2, 0.01)
	for _, z := range [][3]float64{{0.5, 0.5, 0}, {0, 0.5, 0.5}, {0.5, 0, 0.5}} {
		b := m.higher(z)
		addBtDB(&kh, transpose(b), a, 0.75*beta0*m.area)
	}
	return kb, kh
}

func transpose(b [3][9]float64) (t [9][3]float64) {
	for i := range b {
		for j, v := range b[i] {
			t[j][i] = v
		}
	}
	return t
}

// addBtDB accumulates w·Bᵀ·D·B.
func addBtDB(k *[9][9]float64, bt [9][3]float64, d [3][3]float64, w float64) {
	for i := range bt {
		var s [3]float64
		for a := range s {
			for c := range s {
				s[a] += bt[i][c] * d[c][a]
			}
		}
		for j := range bt {
			k[i][j] += w * (s[0]*bt[j][0] + s[1]*bt[j][1] + s[2]*bt[j][2])
		}
	}
}

// strains is the recovery of eq. 49: the mean strains and the deviatoric ones,
// with the factor that the paper fits to the stresses (β0 = 3/2).
func (m *membrane) strains(u [9]float64, z [3]float64) (e [3]float64) {
	h := m.higher(z)
	for i := range e {
		for j, v := range u {
			e[i] += (m.l[j][i]/(2*m.area) + 1.5*h[i][j]) * v
		}
	}
	return e
}

// dkt is the DKT triangle: the rotations β of the normal are quadratic, and
// Kirchhoff's condition holds at the nodes and along the sides.
type dkt struct {
	beta   [6][2][9]float64 // βx and βy at the corners and mid-sides, from w, θx, θy
	x, y   [3]float64
	area   float64
	corner *elemType
	// DKMT (shell_layers.go): the shear along each side (i to i+1), γ = shear·d, and the length of the side
	shear [3][9]float64
	side  [3]float64
	thick bool
}

// newPlate is the DKT, or with a thick law the DKMT (shell_layers.go).
func newPlate(x, y [3]float64, area float64, law *shellLaw) *dkt {
	p := &dkt{x: x, y: y, area: area, corner: elemTypes["TR06"]}
	var phi [3]float64
	if law != nil && law.thick {
		p.thick = true
		for s := range 3 {
			i, j := s, (s+1)%3
			L := math.Hypot(x[j]-x[i], y[j]-y[i])
			dd, h := law.sideStiffness((x[j]-x[i])/L, (y[j]-y[i])/L)
			phi[s], p.side[s] = 12*dd/(h*L*L), L
		}
	}
	for i := range 3 { // u = z·βx with βx = θy, and βy = −θx
		p.beta[i][0][3*i+2] = 1
		p.beta[i][1][3*i+1] = -1
	}
	for s := range 3 {
		i, j := s, (s+1)%3
		L := math.Hypot(x[j]-x[i], y[j]-y[i])
		c, n := (x[j]-x[i])/L, (y[j]-y[i])/L
		for d := range 9 {
			mean := [2]float64{(p.beta[i][0][d] + p.beta[j][0][d]) / 2, (p.beta[i][1][d] + p.beta[j][1][d]) / 2}
			along := c*mean[0] + n*mean[1]
			normal := -n*mean[0] + c*mean[1] // linear along the side
			// the increment of the rotation along the side at its middle (of its quadratic part)
			dbeta := -1.5 * along
			switch d {
			case 3 * i:
				dbeta += 1.5 / L
			case 3 * j:
				dbeta -= 1.5 / L
			}
			if p.thick { // DKMT: divided by 1 + φ, and the shear of the side
				dbeta /= 1 + phi[s]
				p.shear[s][d] = -2.0 / 3 * phi[s] * dbeta
			}
			bs := along + dbeta
			p.beta[3+s][0][d] = c*bs - n*normal
			p.beta[3+s][1][d] = n*bs + c*normal
		}
	}
	return p
}

// at gives the matrix of the curvatures βx,x, βy,y and βx,y + βy,x.
func (p *dkt) at(z [3]float64) (b [3][9]float64) {
	_, dxi, deta := p.corner.shape(z[1], z[2])
	a2 := 2 * p.area
	x21, x31, y21, y31 := p.x[1]-p.x[0], p.x[2]-p.x[0], p.y[1]-p.y[0], p.y[2]-p.y[0]
	for k := range p.beta {
		dx := (y31*dxi[k] - y21*deta[k]) / a2
		dy := (x21*deta[k] - x31*dxi[k]) / a2
		for d := range 9 {
			bx, by := p.beta[k][0][d], p.beta[k][1][d]
			b[0][d] += dx * bx
			b[1][d] += dy * by
			b[2][d] += dy*bx + dx*by
		}
	}
	return b
}

var shellMid = [3][3]float64{{0.5, 0.5, 0}, {0, 0.5, 0.5}, {0.5, 0, 0.5}}

// shellPoints are where the results are given: corners and centroid.
var shellPoints = [4][3]float64{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {1.0 / 3, 1.0 / 3, 1.0 / 3}}

// The places of the membrane and of the plate in the 18 degrees of freedom.
var membraneDOF = [9]int{0, 1, 5, 6, 7, 11, 12, 13, 17}
var plateDOF = [9]int{2, 3, 4, 8, 9, 10, 14, 15, 16}

func (m *Model) shellPiece(el *element) *piece {
	if !m.structural() {
		return m.shellField(el)
	}
	g := el.shell
	k, f, _ := m.shellMatrices(el)
	p := newPiece(18)
	for i := range 18 {
		p.dofs[i] = 6*el.nodes[i/6] + i%6
		for a := range 3 {
			la := i - i%3 + a
			r := g.axes[a][i%3]
			p.f[i] += r * f[la]
			for j := range 18 {
				for b := range 3 {
					p.k[i*18+j] += r * k[la][j-j%3+b] * g.axes[b][j%3]
				}
			}
		}
	}
	return p
}

// shellMatrices are the stiffness and the loads of a shell in its local axes, and the part of those loads that are its
// thermal actions.
func (m *Model) shellMatrices(el *element) (k [18][18]float64, f, fth [18]float64) {
	g := el.shell
	t := el.sec.T
	law := el.law
	mem := newMembrane(g.x, g.y)
	kb, kh := mem.stiffness(law.a)
	n0, m0 := law.thermal(el.loads.dT)
	for i, a := range membraneDOF {
		for j, b := range membraneDOF {
			k[a][b] = kb[i][j] + kh[i][j]
		}
		for c := range 3 {
			f[a] += n0[c] * mem.l[i][c] / 2
			fth[a] += n0[c] * mem.l[i][c] / 2
		}
	}
	pl := newPlate(g.x, g.y, g.area, law)
	var kp [9][9]float64
	coupled := law.b != [3][3]float64{}
	for _, z := range shellMid {
		b := pl.at(z)
		addBtDB(&kp, transpose(b), law.d, g.area/3)
		for i, a := range plateDOF {
			for c := range 3 {
				f[a] += m0[c] * b[c][i] * g.area / 3
				fth[a] += m0[c] * b[c][i] * g.area / 3
			}
		}
		if coupled { // B between the strains of the membrane at the point (shell_plastic.go) and the curvatures
			h, ch := mem.higher(z), membraneHigher(law.a)
			for i, a := range membraneDOF {
				for j, pb := range plateDOF {
					v := 0.0
					for c := range 3 {
						for d := range 3 {
							v += (mem.l[i][c]/(2*g.area) + ch*h[c][i]) * law.b[c][d] * b[d][j]
						}
					}
					k[a][pb] += v * g.area / 3
					k[pb][a] += v * g.area / 3
				}
			}
		}
		if pl.thick {
			sh := pl.shearAt(z)
			for i := range 9 {
				for j := range 9 {
					v := 0.0
					for c := range 2 {
						for d := range 2 {
							v += sh[c][i] * law.h[c][d] * sh[d][j]
						}
					}
					kp[i][j] += v * g.area / 3
				}
			}
		}
	}
	for i, a := range plateDOF {
		for j, b := range plateDOF {
			k[a][b] = kp[i][j]
		}
	}
	// Surface and body loads, as nodal forces.
	w := g.toLocal(el.loads.body.scale(t)).add(el.loads.surface).scale(g.area / 3)
	pc := el.loads.corners
	for n := range 3 {
		for c := range w {
			f[6*n+c] += w[c]
		}
		// a pressure linear over the element: A/12·(2p_n + p_others) to each corner
		f[6*n+2] += g.area / 12 * (pc[n] + pc[0] + pc[1] + pc[2])
	}
	return k, f, fth
}

// shellField is the conduction in the surface.
func (m *Model) shellField(el *element) *piece {
	g, t := el.shell, el.sec.T
	p := newPiece(3)
	copy(p.dofs, el.nodes)
	dx, dy := g.gradients()
	for i := range dx {
		p.f[i] = el.loads.qv * t * g.area / 3
		for j := range dx {
			p.k[3*i+j] = el.mat.K * t * g.area * (dx[i]*dx[j] + dy[i]*dy[j])
		}
		for _, c := range el.conv {
			if c.load == m.current {
				p.f[i] += c.h * c.tInf * g.area / 3
			}
			for j := range dx {
				v := c.h * g.area / 12
				if i == j {
					v *= 2
				}
				p.k[3*i+j] += v
			}
		}
	}
	return p
}

// gradients are the derivatives of the linear shape functions.
func (g *shellGeometry) gradients() (dx, dy [3]float64) {
	for i := range dx {
		j, k := (i+1)%3, (i+2)%3
		dx[i] = (g.y[j] - g.y[k]) / (2 * g.area)
		dy[i] = (g.x[k] - g.x[j]) / (2 * g.area)
	}
	return dx, dy
}

// shellMass interpolates the translations linearly; the rotational inertia is
// that of the thickness, also for the drilling rotation, so that it is positive.
func (m *Model) shellMass(el *element) *piece {
	p := newPiece(18)
	rho := el.mat.Rho
	if math.IsNaN(rho) {
		rho = 0
	}
	t := el.sec.T
	total := rho * t * el.shell.area
	for i := range 18 {
		p.dofs[i] = 6*el.nodes[i/6] + i%6
		w := total
		if i%6 > 2 {
			w *= t * t / 12
			if el.law != nil && !el.law.plain { // the rotary inertia of the plies
				w = el.law.rhoI * el.shell.area
			}
		}
		for n := range 3 {
			j := 6*n + i%6
			switch {
			case m.dyn.lumped && i == j:
				p.k[i*18+j] = w / 3
			case !m.dyn.lumped && i == j:
				p.k[i*18+j] = w / 6
			case !m.dyn.lumped:
				p.k[i*18+j] = w / 12
			}
		}
	}
	return p
}

// shellEdge is a load on a free side: half on each of its nodes.
func (m *Model) shellEdge(x edgeLoad) *piece {
	el := m.elems[x.elem]
	a, b := x.nodes[0], x.nodes[1]
	d := m.Nodes[b].sub(m.Nodes[a])
	L := d.norm()
	if !m.structural() {
		p := newPiece(2)
		for i, n := range []int{a, b} {
			p.dofs[i] = n
			p.f[i] = x.flux * el.sec.T * L / 2
			if x.conv != nil {
				h := x.conv.h * el.sec.T * L
				p.f[i] += h * x.conv.tInf / 2
				p.k[2*i+i], p.k[2*i+1-i] = h/3, h/6
			}
		}
		return p
	}
	z := el.shell.axes[2]
	out := d.cross(z) // outward normal times the length
	f := x.q.scale(L / 2).sub(out.scale(x.p * el.sec.T / 2))
	// The drilling moments of the membrane (Felippa's OPT): its forces of a uniform stress are its row of L, the
	// sides' tractions lumped with αb = 3/2, which give the normal traction pₙ of a side from a to b (counter-clockwise)
	// the moments −αb·ℓ²·pₙ/12 at a and +αb·ℓ²·pₙ/12 at b about the normal. A free edge loaded with them is in the
	// state of a uniform stress; without them it is not (the drilling freedoms take what the sides do not cancel).
	// The order of a and b does not matter: the other way round, pₙ by this out changes sign too.
	pn := (x.q.dot(out) - x.p*el.sec.T*L) / L // the normal traction (per length), outward
	mz := 1.5 / 12 * L * L * pn
	p := newPiece(12)
	for i := range 6 {
		n := a
		if i > 2 {
			n = b
		}
		p.dofs[i], p.f[i] = 6*n+i%3, f[i%3]
		sg := -1.0
		if i > 2 {
			sg = 1
		}
		p.dofs[6+i], p.f[6+i] = 6*n+3+i%3, sg*mz*z[i%3]
	}
	return p
}

// shellState are the forces and moments per unit length at a point, in the
// local axes: Nx, Ny, Nxy, Mx, My, Mxy. A positive moment has tension on top (+z).
func (s *system) shellState(el *element, z [3]float64) (r [6]float64) {
	if e := s.shellJ2Of(el); e != nil { // elastoplastic: the law's (shell_plastic.go)
		return e.resultantsAt(z)
	}
	um, up := s.shellLocal(el)
	g, law := el.shell, el.law
	e := newMembrane(g.x, g.y).strains(um, z)
	b := newPlate(g.x, g.y, g.area, law).at(z)
	n0, m0 := law.thermal(el.loads.dT)
	var k [3]float64
	for i := range k {
		for j, v := range up {
			k[i] += b[i][j] * v
		}
	}
	for i := range 3 {
		for j := range 3 {
			r[i] += law.a[i][j]*e[j] + law.b[i][j]*k[j]
			r[3+i] += law.b[i][j]*e[j] + law.d[i][j]*k[j]
		}
		r[i] -= n0[i]
		r[3+i] -= m0[i]
	}
	return r
}

func (s *system) shellLocal(el *element) (um, up [9]float64) {
	if s.geo != nil { // the deformation of the element, in the axes it turned to
		c := s.geo.corotOf[el]
		for i := range um {
			um[i], up[i] = c.ud[membraneDOF[i]], c.ud[plateDOF[i]]
		}
		return um, up
	}
	var u [18]float64
	for n, node := range s.nodesOf(el) {
		for c := 0; c < 6; c += 3 {
			v := el.shell.toLocal(vec3{s.u[6*node+c], s.u[6*node+c+1], s.u[6*node+c+2]})
			copy(u[6*n+c:], v[:])
		}
	}
	for i := range um {
		um[i], up[i] = u[membraneDOF[i]], u[plateDOF[i]]
	}
	return um, up
}

// face gives the stresses of a side: +1 top, 0 middle, −1 bottom.
func face(r [6]float64, t, side float64) (x, y, xy float64) {
	m := 6 * side / (t * t)
	return r[0]/t + m*r[3], r[1]/t + m*r[4], r[2]/t + m*r[5]
}

// ShellStress are the stresses of a face, per element at [corner 0, 1, 2, centroid].
type ShellStress struct {
	Sxx      [][]float64 `json:"sxx"`
	Syy      [][]float64 `json:"syy"`
	Sxy      [][]float64 `json:"sxy"`
	VonMises [][]float64 `json:"vonMises"`
	// Smoothed is the von Mises stress of the averaged stresses, at the corners.
	Smoothed [][]float64 `json:"vonMisesSmoothed"`
	// and those stresses, in the axes of each element: x, y, xy
	smooth [3][][]float64
}

// ShellResults are in the local axes of each element, per unit length.
type ShellResults struct {
	Nx     [][]float64  `json:"Nx,omitempty"`
	Ny     [][]float64  `json:"Ny,omitempty"`
	Nxy    [][]float64  `json:"Nxy,omitempty"`
	Mx     [][]float64  `json:"Mx,omitempty"`
	My     [][]float64  `json:"My,omitempty"`
	Mxy    [][]float64  `json:"Mxy,omitempty"`
	Qx     []*float64   `json:"Qx,omitempty"`
	Qy     []*float64   `json:"Qy,omitempty"`
	Top    *ShellStress `json:"top,omitempty"`
	Mid    *ShellStress `json:"mid,omitempty"`
	Bottom *ShellStress `json:"bottom,omitempty"`
	// Plies are the stresses of the plies of the orthotropic and layered shells at their centroids (shell_layers.go),
	// nil for the others.
	Plies [][]PlyStress `json:"plies,omitempty"`
	// The forces and shears at the corners of each element, averaged with those of the
	// elements of the node that are in its plane: what the viewer draws.
	smooth  [6][][]float64
	smoothQ [2][][]float64
	// an instant of the explicit method: the viewer writes its forces only when options.fields names them
	instant bool
	// Thermal problem: heat flux in the local axes.
	Fx []*float64 `json:"qx,omitempty"`
	Fy []*float64 `json:"qy,omitempty"`
	// and at the corners, averaged in the same way
	smoothF [2][][]float64
}

var shellNames = [6]string{"Nx", "Ny", "Nxy", "Mx", "My", "Mxy"}

// continues tells whether the stresses of two shells that share a node can be averaged:
// they are in the same plane (or nearly: the facets of a curved surface), and of the
// same thickness and material.
func continues(a, b *element) bool {
	if a.law != nil && !a.law.plain || b.law != nil && !b.law.plain { // orthotropic or layered: the same section
		if a.sec != b.sec || a.mat != b.mat {
			return false
		}
	}
	return a.mat == b.mat && a.sec.T == b.sec.T && a.shell.axes[2].dot(b.shell.axes[2]) >= math.Cos(math.Pi/9)
}

func (s *system) shellResults(r *Result) {
	m := s.m
	n := len(m.elems)
	var out *ShellResults
	state := make([][4][6]float64, 0)
	index := make([]int, n)
	at := map[int][][2]int{} // node → (element, corner)
	worst := struct {
		index, layer, n int
		v               float64
	}{index: -1}
	for k, el := range m.elems {
		if el.typ.kind != kindShell {
			continue
		}
		if out == nil {
			out = &ShellResults{}
		}
		elem := k
		if !m.structural() {
			if out.Fx == nil {
				out.Fx, out.Fy = make([]*float64, n), make([]*float64, n)
			}
			dx, dy := el.shell.gradients()
			var fx, fy float64
			for i, node := range el.nodes {
				fx -= el.mat.K * dx[i] * s.u[node]
				fy -= el.mat.K * dy[i] * s.u[node]
			}
			out.Fx[k], out.Fy[k] = &fx, &fy
			r.peak("q", math.Hypot(fx, fy), Peak{Element: &elem})
			for i, node := range el.nodes {
				at[node] = append(at[node], [2]int{k, i})
			}
			continue
		}
		if out.Nx == nil {
			for _, p := range []*[][]float64{&out.Nx, &out.Ny, &out.Nxy, &out.Mx, &out.My, &out.Mxy} {
				*p = make([][]float64, n)
			}
			out.Qx, out.Qy = make([]*float64, n), make([]*float64, n)
			for _, p := range []**ShellStress{&out.Top, &out.Mid, &out.Bottom} {
				*p = &ShellStress{make([][]float64, n), make([][]float64, n), make([][]float64, n), make([][]float64, n), make([][]float64, n),
					[3][][]float64{make([][]float64, n), make([][]float64, n), make([][]float64, n)}}
			}
		}
		var st [4][6]float64
		for i, z := range shellPoints {
			st[i] = s.shellState(el, z)
		}
		for c, p := range [][][]float64{out.Nx, out.Ny, out.Nxy, out.Mx, out.My, out.Mxy} {
			p[k] = []float64{st[0][c], st[1][c], st[2][c], st[3][c]}
			for _, v := range p[k] {
				r.peak("shell "+shellNames[c], v, Peak{Element: &elem})
			}
		}
		ps := el.plies(st[3])
		if e := s.shellJ2Of(el); e != nil { // elastoplastic: the stresses of its points (shell_plastic.go)
			ps = e.plies()
		}
		if ps != nil {
			if out.Plies == nil {
				out.Plies = make([][]PlyStress, n)
			}
			out.Plies[k] = ps
			for _, p := range ps {
				if p.Index != nil {
					r.peak("ply Tsai-Wu", *p.Index, Peak{Element: &elem})
					if *p.Index >= 1 && (worst.index < 0 || *p.Index > worst.v) {
						worst.index, worst.layer, worst.v = k, p.Layer, *p.Index
					}
					if *p.Index >= 1 {
						worst.n++
					}
				}
			}
		}
		index[k] = len(state)
		state = append(state, st)
		for i, node := range el.nodes {
			at[node] = append(at[node], [2]int{k, i})
		}
	}
	if out == nil {
		return
	}
	if worst.n > 0 {
		r.Warnings = append(r.Warnings, fmt.Sprintf("%d plies fail by Tsai–Wu (index ≥ 1); the largest, %.3g, in layer %d of element %d", worst.n, worst.v, worst.layer, worst.index))
	}
	r.Shells = out
	if !m.structural() {
		out.smoothF = s.smoothVector(at, out.Fx, out.Fy)
		return
	}
	// average is a symmetric tensor at a node, the mean of those of the shells
	// that continue el: not across folds, nor changes of thickness or material.
	average := func(el *element, node int, part func(*element, int, [6]float64) (x, y, xy float64)) (sum [3][3]float64) {
		count := 0.0
		for _, o := range at[node] {
			other := m.elems[o[0]]
			if !continues(el, other) {
				continue
			}
			x, y, xy := part(other, o[1], state[index[o[0]]][o[1]])
			a, b := other.shell.axes[0], other.shell.axes[1]
			for i := range sum {
				for j := range sum {
					sum[i][j] += x*a[i]*a[j] + y*b[i]*b[j] + xy*(a[i]*b[j]+a[j]*b[i])
				}
			}
			count++
		}
		for i := range sum {
			for j := range sum {
				sum[i][j] /= count
			}
		}
		return sum
	}
	// The shears come from the equilibrium of the plate, with the averaged
	// moments: the gradient inside a single DKT has an error that does not fall
	// with the mesh.
	for k, el := range m.elems {
		if el.typ.kind != kindShell {
			continue
		}
		dx, dy := el.shell.gradients()
		var qx, qy float64
		for i, node := range el.nodes {
			t := average(el, node, func(_ *element, _ int, r [6]float64) (x, y, xy float64) { return r[3], r[4], r[5] })
			in := func(a, b vec3) (v float64) {
				for p := range t {
					for q := range t {
						v += a[p] * t[p][q] * b[q]
					}
				}
				return v
			}
			a, b := el.shell.axes[0], el.shell.axes[1]
			qx += dx[i]*in(a, a) + dy[i]*in(a, b)
			qy += dx[i]*in(a, b) + dy[i]*in(b, b)
		}
		out.Qx[k], out.Qy[k] = &qx, &qy
	}
	for c := range out.smooth {
		out.smooth[c] = make([][]float64, n)
	}
	out.smoothQ = s.smoothVector(at, out.Qx, out.Qy)
	for k, el := range m.elems {
		if el.typ.kind != kindShell {
			continue
		}
		a, b := el.shell.axes[0], el.shell.axes[1]
		for _, node := range el.nodes {
			for c := 0; c < 6; c += 3 { // forces, moments
				t := average(el, node, func(_ *element, _ int, r [6]float64) (x, y, xy float64) { return r[c], r[c+1], r[c+2] })
				in := func(a, b vec3) (v float64) {
					for p := range t {
						for q := range t {
							v += a[p] * t[p][q] * b[q]
						}
					}
					return v
				}
				for i, v := range []float64{in(a, a), in(b, b), in(a, b)} {
					out.smooth[c+i][k] = append(out.smooth[c+i][k], v)
				}
			}
		}
	}
	for f, side := range []float64{1, 0, -1} {
		to := []*ShellStress{out.Top, out.Mid, out.Bottom}[f]
		for k, el := range m.elems {
			if el.typ.kind != kindShell {
				continue
			}
			elem := k
			for i, st := range state[index[k]] {
				x, y, xy := s.shellFace(el, i, st, side)
				vm := vonMises(x, y, 0, xy)
				to.Sxx[k], to.Syy[k] = append(to.Sxx[k], x), append(to.Syy[k], y)
				to.Sxy[k], to.VonMises[k] = append(to.Sxy[k], xy), append(to.VonMises[k], vm)
				r.peak("shell vonMises", vm, Peak{Element: &elem})
			}
			for _, node := range el.nodes {
				t := average(el, node, func(o *element, i int, r [6]float64) (x, y, xy float64) { return s.shellFace(o, i, r, side) })
				v := 0.0
				for i := range t {
					j := (i + 1) % 3
					v += sq(t[i][i]-t[j][j])/2 + 3*sq(t[i][j])
				}
				to.Smoothed[k] = append(to.Smoothed[k], math.Sqrt(v))
				a, b := el.shell.axes[0], el.shell.axes[1]
				for c, d := range [3][2]vec3{{a, a}, {b, b}, {a, b}} {
					sum := 0.0
					for p := range t {
						for q := range t {
							sum += d[0][p] * t[p][q] * d[1][q]
						}
					}
					to.smooth[c][k] = append(to.smooth[c][k], sum)
				}
			}
		}
	}
}

// smoothVector averages at the corners of the shells a vector that is constant in each,
// with those of the elements of the node that continue it; at gives the shells of a node.
func (s *system) smoothVector(at map[int][][2]int, x, y []*float64) (out [2][][]float64) {
	elems := s.m.elems
	out[0], out[1] = make([][]float64, len(elems)), make([][]float64, len(elems))
	for k, el := range elems {
		if el.typ.kind != kindShell {
			continue
		}
		for _, node := range el.nodes {
			var q vec3
			count := 0.0
			for _, o := range at[node] {
				other := elems[o[0]]
				if !continues(el, other) {
					continue
				}
				q = q.add(other.shell.axes[0].scale(*x[o[0]])).add(other.shell.axes[1].scale(*y[o[0]]))
				count++
			}
			for i := range out {
				out[i][k] = append(out[i][k], q.dot(el.shell.axes[i])/count)
			}
		}
	}
	return out
}

// checkShells warns about what is valid but is probably a mistake.
func (m *Model) checkShells() {
	type key [2]int
	seen := map[key]int{}
	onShell := map[int]bool{}
	reversed, skipped := "", ""
	for k, el := range m.elems {
		if el.typ.kind != kindShell {
			continue
		}
		for i := range el.nodes {
			a, b := el.nodes[i], el.nodes[(i+1)%3]
			onShell[a] = true
			// Two neighbours with the same normal run their side in opposite
			// directions. At a fold the side has no direction to keep.
			if o, ok := seen[key{a, b}]; ok && reversed == "" &&
				m.elems[o].shell.axes[2].dot(el.shell.axes[2]) < -0.5 {
				reversed = fmt.Sprintf("the normals of the shells %d and %d are opposite (nodes in different order): pressures, top and bottom are exchanged", o, k)
			}
			seen[key{a, b}] = k
		}
	}
	nodes := sortedKeys(onShell)
	budget := 20_000_000
	for k, el := range m.elems {
		if el.typ.kind != kindFrame || !onShell[el.nodes[0]] || !onShell[el.nodes[1]] {
			continue
		}
		if budget -= len(nodes); budget < 0 || skipped != "" {
			break
		}
		a := m.Nodes[el.nodes[0]]
		d := m.Nodes[el.nodes[1]].sub(a)
		L := d.norm()
		for _, n := range nodes {
			v := m.Nodes[n].sub(a)
			if x := v.dot(d) / (L * L); x > 1e-6 && x < 1-1e-6 && v.sub(d.scale(x)).norm() < 1e-6*L {
				skipped = fmt.Sprintf("the bar %d passes over node %d of a shell but is only joined to it at its ends: use a bar per side", k, n)
				break
			}
		}
	}
	for _, w := range []string{reversed, skipped} {
		if w != "" {
			m.warnings = append(m.warnings, w)
		}
	}
}
