package fem

import (
	"math"
	"runtime"
	"sync"
	"sync/atomic"
)

// The element-independent co-rotational formulation (EICR) of C. A. Felippa and B. Haugen, "A unified formulation of
// small-strain corotational finite elements: I. Theory", CMAME 194 (2005) 2285–2335, for FRAME3D and SHELL3D in the
// nonlinear static analysis (geometric.go). Each element keeps its linear stiffness K̄, in a frame E that follows it
// (the CR frame): its centroid and the frame carry the rigid motion, and what is left, small, is deformation:
//
//	ūₐ = Eᵀ·(xₐ − c) − Eₒᵀ·(Xₐ − C),   θ̄ₐ = log(Eᵀ·Rₐ·Eₒ),   p̄ = K̄·ū − λ·f̄ₜ (f̄ₜ the thermal actions).
//
// The nodal rotations Rₐ are matrices, updated by composition with the spins of the solver (advance). The internal
// forces are p = Tᵀ·Pᵀ·Hᵀ·p̄ (§5): H turns the variations of θ̄ into spins, P projects out the rigid motions (P = I −
// Pₜ − Ψ·G, G the spin of the frame against the variations of the nodes) and T rotates to the global axes. The tangent
// is Tᵀ·(Pᵀ·Hᵀ·K̄·H·P + K_GR + K_GP + K_GM)·T (§6: the rotation of the frame, that of the projector, and the moment
// correction of H), made symmetric, as the paper advises for solvers with symmetric matrices.
//
// The frames: the bar's axis along its chord, and its y axis from the mean of the y axes as its two nodes turned them
// (Battini and Pacoste, CMAME 191 (2002)); the triangle's in its plane, turned as the polar decomposition of its
// in-plane deformation turns it (the best fit of its nodes), so that no node is preferred.

// mat3 is a 3 × 3 matrix by rows.
type mat3 [3][3]float64

var identity3 = mat3{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}

func (a mat3) mul(b mat3) (c mat3) {
	for i := range 3 {
		for j := range 3 {
			c[i][j] = a[i][0]*b[0][j] + a[i][1]*b[1][j] + a[i][2]*b[2][j]
		}
	}
	return c
}

func (a mat3) vec(v vec3) vec3 {
	return vec3{a[0][0]*v[0] + a[0][1]*v[1] + a[0][2]*v[2], a[1][0]*v[0] + a[1][1]*v[1] + a[1][2]*v[2],
		a[2][0]*v[0] + a[2][1]*v[1] + a[2][2]*v[2]}
}

func (a mat3) t() (b mat3) {
	for i := range 3 {
		for j := range 3 {
			b[i][j] = a[j][i]
		}
	}
	return b
}

func (a mat3) add(b mat3, s float64) (c mat3) {
	for i := range 3 {
		for j := range 3 {
			c[i][j] = a[i][j] + s*b[i][j]
		}
	}
	return c
}

// spinOf is the matrix of v × ·.
func spinOf(v vec3) mat3 { return mat3{{0, -v[2], v[1]}, {v[2], 0, -v[0]}, {-v[1], v[0], 0}} }

// outer is a·bᵀ.
func outer(a, b vec3) (c mat3) {
	for i := range 3 {
		for j := range 3 {
			c[i][j] = a[i] * b[j]
		}
	}
	return c
}

// expRot is the rotation of the rotation vector v (Rodrigues).
func expRot(v vec3) mat3 {
	th := v.norm()
	s := spinOf(v)
	s2 := s.mul(s)
	if th < 1e-6 {
		return identity3.add(s, 1).add(s2, 0.5)
	}
	return identity3.add(s, math.Sin(th)/th).add(s2, (1-math.Cos(th))/(th*th))
}

// logRot is the rotation vector of a rotation, through its quaternion (Shepperd's choice of the largest component).
func logRot(r mat3) vec3 {
	tr := r[0][0] + r[1][1] + r[2][2]
	var w float64
	var v vec3
	switch {
	case tr >= r[0][0] && tr >= r[1][1] && tr >= r[2][2]:
		w = math.Sqrt(1+tr) / 2
		v = vec3{r[2][1] - r[1][2], r[0][2] - r[2][0], r[1][0] - r[0][1]}.scale(1 / (4 * w))
	default:
		i := 0
		if r[1][1] > r[i][i] {
			i = 1
		}
		if r[2][2] > r[i][i] {
			i = 2
		}
		j, k := (i+1)%3, (i+2)%3
		v[i] = math.Sqrt(1+r[i][i]-r[j][j]-r[k][k]) / 2
		w = (r[k][j] - r[j][k]) / (4 * v[i])
		v[j] = (r[j][i] + r[i][j]) / (4 * v[i])
		v[k] = (r[k][i] + r[i][k]) / (4 * v[i])
	}
	if w < 0 {
		w, v = -w, v.scale(-1)
	}
	s := v.norm()
	if s < 1e-12 {
		return v.scale(2 / w)
	}
	return v.scale(2 * math.Atan2(s, w) / s)
}

// etaMu are η(θ) = (1 − (θ/2)·cot(θ/2))/θ² and μ = η′(θ)/θ, with their series near 0.
func etaMu(th float64) (eta, mu float64) {
	t2 := th * th
	if th < 0.05 {
		return 1.0/12 + t2/720 + t2*t2/30240, 1.0/360 + t2/7560 + t2*t2/201600
	}
	s2 := math.Sin(th / 2)
	eta = (1 - th/2/math.Tan(th/2)) / t2
	mu = (t2 + 4*math.Cos(th) + th*math.Sin(th) - 4) / (4 * t2 * t2 * s2 * s2)
	return eta, mu
}

// hRot is H(θ) = I − ½·Θ + η·Θ²: the variation of a rotation vector from the spin that varies its rotation,
// δθ = H·δω for δR·Rᵀ = Spin(δω).
func hRot(th vec3) mat3 {
	eta, _ := etaMu(th.norm())
	s := spinOf(th)
	return identity3.add(s, -0.5).add(s.mul(s), eta)
}

// lRot is ∂(H(θ)ᵀ·m)/∂θ at constant m: the moment correction (eq. 6.12 of the paper).
func lRot(th, m vec3) mat3 {
	eta, mu := etaMu(th.norm())
	s := spinOf(th)
	a := identity3.add(identity3, th.dot(m)-1).add(outer(th, m), 1).add(outer(m, th), -2)
	out := mat3{}.add(a, eta).add(outer(s.mul(s).vec(m), th), mu)
	return out.add(spinOf(m), -0.5)
}

// geoCorot is a FRAME3D sub-element (2 nodes) or a SHELL3D (3) of the co-rotational analysis.
type geoCorot struct {
	el   *element
	sub  *subElement // FRAME3D
	n    []int
	E0   [3]vec3   // the axes of the element (those of its linear stiffness)
	xc   []vec3    // the nodes from their centroid, in global axes
	x0   []vec3    // and in E0
	k    []float64 // K̄, 6N × 6N by rows, on u, v, w, θx, θy, θz of each node
	fth  []float64 // its thermal actions f̄ₜ, at full load
	load []float64 // FRAME3D: its loads (local, at full load, without f̄ₜ)
	// the last evaluation
	E  [3]vec3
	ud []float64 // ū, θ̄
	nl []float64 // Pᵀ·Hᵀ·p̄: its forces on the nodes, in E
	// the dynamics asks for B = ∂(ū, θ̄)/∂(u, ω), 6N × 6N by rows, in global axes, and for the geometric part of the
	// tangent alone (without K̄) with the stresses given instead of K̄·ū − f̄ₜ
	wantB    bool
	B        []float64
	stress   []float64
	geomOnly bool
	// an elastoplastic shell (shell_plastic.go): its forces and tangent in its axes are the law's, not K̄'s
	j2 *shellJ2
	kt []float64
}

func (c *geoCorot) size() int { return 6 * len(c.n) }

// toAxes and fromAxes turn a vector into and from the axes E.
func toAxes(e [3]vec3, v vec3) vec3 { return vec3{e[0].dot(v), e[1].dot(v), e[2].dot(v)} }
func fromAxes(e [3]vec3, v vec3) vec3 {
	return e[0].scale(v[0]).add(e[1].scale(v[1])).add(e[2].scale(v[2]))
}

// axesMatrix has the axes as columns: it takes local components to global ones.
func axesMatrix(e [3]vec3) (m mat3) {
	for i := range 3 {
		for j := range 3 {
			m[i][j] = e[j][i]
		}
	}
	return m
}

// place sets the initial state of an element from the positions of its nodes.
func (p *geoProblem) place(c *geoCorot) {
	var cen vec3
	for _, n := range c.n {
		cen = cen.add(p.x0[n])
	}
	cen = cen.scale(1 / float64(len(c.n)))
	for _, n := range c.n {
		c.xc = append(c.xc, p.x0[n].sub(cen))
		c.x0 = append(c.x0, toAxes(c.E0, c.xc[len(c.xc)-1]))
	}
	c.E, c.ud, c.nl = c.E0, make([]float64, c.size()), make([]float64, c.size())
}

// frame gives the CR frame of the element now and the spin of the frame against the variations of the nodes (3 × 6N,
// all in the frame): x are the nodes now from their centroid in global axes, xl in the frame (filled here).
func (p *geoProblem) frame(c *geoCorot, x []vec3, xl []vec3) (e [3]vec3, g [3][]float64) {
	cen := vec3{}
	nn := len(c.n)
	for i := range g {
		g[i] = make([]float64, 6*nn)
	}
	if nn == 2 {
		x21 := x[1].sub(x[0])
		l := x21.norm()
		e1 := x21.scale(1 / l)
		var qi [2]vec3
		for a := range 2 {
			qi[a] = p.rot[c.n[a]].vec(c.E0[1])
		}
		q := qi[0].add(qi[1]).scale(0.5)
		e3 := e1.cross(q)
		e3 = e3.scale(1 / e3.norm())
		e = [3]vec3{e1, e3.cross(e1), e3}
		for a := range 2 {
			xl[a] = toAxes(e, x[a].sub(cen))
		}
		ql := toAxes(e, q)
		// ωy = −(δw₂ − δw₁)/l, ωz = (δv₂ − δv₁)/l; ωx from the turn of q about the axis
		g[1][2], g[1][8] = 1/l, -1/l
		g[2][1], g[2][7] = -1/l, 1/l
		for i := range 6 * nn {
			g[0][i] = ql[0] * g[1][i]
		}
		for a := range 2 {
			qa := toAxes(e, qi[a])
			g[0][6*a+3] += qa[1] / 2
			g[0][6*a+4] -= qa[0] / 2
		}
		for i := range g[0] {
			g[0][i] /= ql[1]
		}
		return e, g
	}
	// the triangle: the normal, a basis of its plane and the in-plane turn of its polar decomposition
	nv := x[1].sub(x[0]).cross(x[2].sub(x[0]))
	nv = nv.scale(1 / nv.norm())
	a1 := x[1].sub(x[0])
	a1 = a1.scale(1 / a1.norm())
	a2 := nv.cross(a1)
	dX, dY := triangleGradients(c.x0)
	var f [2][2]float64
	for a := range 3 {
		y := x[a].sub(cen)
		ya := [2]float64{a1.dot(y), a2.dot(y)}
		for i := range 2 {
			f[i][0] += ya[i] * dX[a]
			f[i][1] += ya[i] * dY[a]
		}
	}
	psi := math.Atan2(f[1][0]-f[0][1], f[0][0]+f[1][1])
	cs, sn := math.Cos(psi), math.Sin(psi)
	e = [3]vec3{a1.scale(cs).add(a2.scale(sn)), a2.scale(cs).sub(a1.scale(sn)), nv}
	for a := range 3 {
		xl[a] = toAxes(e, x[a].sub(cen))
		xl[a][2] = 0
	}
	// the tilt of the plane, from the normal displacements: ωx = ∂w/∂y, ωy = −∂w/∂x (gradients now); the turn in
	// it, from the polar decomposition: δψ = (δF₂₁ − δF₁₂)/tr U (gradients of the initial shape)
	dx, dy := triangleGradients(xl)
	tr := 0.0
	for a := range 3 {
		tr += xl[a][0]*dX[a] + xl[a][1]*dY[a]
	}
	for a := range 3 {
		g[0][6*a+2] = dy[a]
		g[1][6*a+2] = -dx[a]
		g[2][6*a+1] = dX[a] / tr
		g[2][6*a] = -dY[a] / tr
	}
	return e, g
}

// triangleGradients are the derivatives of the linear shape functions of a triangle in its plane.
func triangleGradients(x []vec3) (dx, dy [3]float64) {
	a2 := (x[1][0]-x[0][0])*(x[2][1]-x[0][1]) - (x[2][0]-x[0][0])*(x[1][1]-x[0][1])
	for i := range 3 {
		j, k := (i+1)%3, (i+2)%3
		dx[i] = (x[j][1] - x[k][1]) / a2
		dy[i] = (x[k][0] - x[j][0]) / a2
	}
	return dx, dy
}

// corotForces evaluates the internal forces of every co-rotational element (global axes), among several goroutines
// when they are many: each element is its own (its frame, its state), so the forces are those of corot one by one,
// added in the same order by the caller.
func (p *geoProblem) corotForces(lam float64) [][]float64 {
	out := make([][]float64, len(p.corots))
	parallelFor(len(p.corots), 64, func(k int) { out[k] = p.corot(p.corots[k], lam, nil) })
	return out
}

// parallelFor calls do(0) … do(n−1), each on its own data, among several goroutines when there are many: each takes the
// next block when it ends one, as the cores may not be alike. A panic goes to the caller, where the analysis recovers it
// (panics.go).
func parallelFor(n, block int, do func(i int)) {
	workers := min(runtime.GOMAXPROCS(0), n/(2*block), 16)
	if workers < 2 {
		for i := range n {
			do(i)
		}
		return
	}
	var next atomic.Int64
	var wg sync.WaitGroup
	var failed any
	var once sync.Once
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() {
				if x := recover(); x != nil {
					once.Do(func() { failed = x })
				}
			}()
			for {
				hi := int(next.Add(int64(block)))
				lo := hi - block
				if lo >= n {
					return
				}
				for i := lo; i < min(hi, n); i++ {
					do(i)
				}
			}
		}()
	}
	wg.Wait()
	if failed != nil {
		panic(failed)
	}
}

// corot evaluates a co-rotational element: its internal forces on the 6 degrees of freedom of each node, in global
// axes (moments conjugate to the spins), and, if k is not nil, its tangent there (6N × 6N by rows).
func (p *geoProblem) corot(c *geoCorot, lam float64, k []float64) []float64 {
	nn, m := len(c.n), c.size()
	// the nodes from their centroid, from the displacements: not from the positions, whose rounding would be that of
	// the coordinates of the model, not of the element
	var xs, xls [3]vec3
	var hss [3]mat3
	x, xl, hs := xs[:nn], xls[:nn], hss[:nn]
	var mean vec3
	for _, n := range c.n {
		mean = mean.add(p.disp(n))
	}
	mean = mean.scale(1 / float64(nn))
	for a, n := range c.n {
		x[a] = c.xc[a].add(p.disp(n).sub(mean))
	}
	e, g := p.frame(c, x, xl)
	c.E = e
	em, e0 := axesMatrix(e), axesMatrix(c.E0)
	// the deformation
	for a, n := range c.n {
		th := logRot(em.t().mul(p.rot[n]).mul(e0))
		for i := range 3 {
			c.ud[6*a+i] = xl[a][i] - c.x0[a][i]
			c.ud[6*a+3+i] = th[i]
		}
		hs[a] = hRot(th)
	}
	if nn == 2 { // the stretch of a bar as in geoProblem.chord, without the cancellation of l − L
		X21, u21 := c.xc[1].sub(c.xc[0]), p.disp(c.n[1]).sub(p.disp(c.n[0]))
		L := X21.norm()
		dl := (2*X21.dot(u21) + u21.dot(u21)) / (x[1].sub(x[0]).norm() + L)
		c.ud[0], c.ud[6] = -dl/2, dl/2
	}
	var pb []float64
	kbar := c.k
	if c.j2 != nil && k == nil { // the forces alone: the law without its tangent
		pb = c.j2.evalLocal(c.ud, lam, nil)
	} else if c.j2 != nil {
		if len(c.kt) != m*m {
			c.kt = make([]float64, m*m)
		}
		clear(c.kt)
		pb = c.j2.evalLocal(c.ud, lam, c.kt)
		kbar = c.kt
	} else {
		pb = make([]float64, m)
		for i := range m {
			pb[i] = -lam * c.fth[i]
			for j := range m {
				pb[i] += c.k[i*m+j] * c.ud[j]
			}
		}
	}
	if c.stress != nil {
		copy(pb, c.stress)
	}
	// h = Hᵀ·p̄
	h := append([]float64(nil), pb...)
	for a := range nn {
		v := hs[a].t().vec(vec3{pb[6*a+3], pb[6*a+4], pb[6*a+5]})
		copy(h[6*a+3:6*a+6], v[:])
	}
	if k == nil && !c.wantB { // the forces alone: n̄ = Pᵀ·h without writing P (below)
		var sum, turn vec3 // Σ of the forces, and Ψᵀ·h: their moment and the moments about the centroid
		for a := range nn {
			fa, ma := vec3{h[6*a], h[6*a+1], h[6*a+2]}, vec3{h[6*a+3], h[6*a+4], h[6*a+5]}
			sum = sum.add(fa)
			turn = turn.add(xl[a].cross(fa)).add(ma)
		}
		f := make([]float64, m)
		for b := range 2 * nn {
			var v vec3
			for i := range 3 {
				j := 3*b + i
				v[i] = h[j] - g[0][j]*turn[0] - g[1][j]*turn[1] - g[2][j]*turn[2]
				if b%2 == 0 {
					v[i] -= sum[i] / float64(nn)
				}
				c.nl[j] = v[i]
			}
			v = fromAxes(e, v)
			copy(f[3*b:3*b+3], v[:])
		}
		return f
	}
	// P = I − Pₜ − Ψ·G, Ψₐ = [−Spin(x̄ₐ); I]
	pm := make([]float64, m*m)
	for a := range nn {
		sp := spinOf(xl[a])
		for i := range 3 {
			for j := range m {
				v := 0.0
				for l := range 3 {
					v += sp[i][l] * g[l][j]
				}
				pm[(6*a+i)*m+j] = v
				pm[(6*a+3+i)*m+j] = -g[i][j]
			}
			pm[(6*a+3+i)*m+6*a+3+i]++
			for b := range nn {
				pm[(6*a+i)*m+6*b+i] -= 1 / float64(nn)
			}
			pm[(6*a+i)*m+6*a+i]++
		}
	}
	for i := range m {
		c.nl[i] = 0
		for j := range m {
			c.nl[i] += pm[j*m+i] * h[j]
		}
	}
	f := make([]float64, m)
	for b := range 2 * nn {
		v := fromAxes(e, vec3{c.nl[3*b], c.nl[3*b+1], c.nl[3*b+2]})
		copy(f[3*b:3*b+3], v[:])
	}
	// H·P
	hp := append([]float64(nil), pm...)
	for a := range nn {
		for j := range m {
			v := hs[a].vec(vec3{pm[(6*a+3)*m+j], pm[(6*a+4)*m+j], pm[(6*a+5)*m+j]})
			for i := range 3 {
				hp[(6*a+3+i)*m+j] = v[i]
			}
		}
	}
	if c.wantB { // B = H·P·T: the variation of ū, θ̄ on the global translations and spins
		if len(c.B) != m*m {
			c.B = make([]float64, m*m)
		}
		for i := range m {
			for bj := range 2 * nn {
				for cc := range 3 { // the local component l of a vector is e[l]·v
					c.B[i*m+3*bj+cc] = hp[i*m+3*bj]*e[0][cc] + hp[i*m+3*bj+1]*e[1][cc] + hp[i*m+3*bj+2]*e[2][cc]
				}
			}
		}
	}
	if k == nil {
		return f
	}
	kl := make([]float64, m*m)
	if !c.geomOnly {
		tmp := make([]float64, m*m) // K̄·H·P
		for i := range m {
			for j := range m {
				v := 0.0
				for l := range m {
					v += kbar[i*m+l] * hp[l*m+j]
				}
				tmp[i*m+j] = v
			}
		}
		for i := range m {
			for j := range m {
				v := 0.0
				for l := range m {
					v += hp[l*m+i] * tmp[l*m+j]
				}
				kl[i*m+j] = v
			}
		}
	}
	// K_GR = −Fₙₘ·G: the forces turn with the frame
	for b := range 2 * nn {
		sp := spinOf(vec3{c.nl[3*b], c.nl[3*b+1], c.nl[3*b+2]})
		for i := range 3 {
			for j := range m {
				kl[(3*b+i)*m+j] -= sp[i][0]*g[0][j] + sp[i][1]*g[1][j] + sp[i][2]*g[2][j]
			}
		}
	}
	// K_GP = Gᵀ·Fₕ·P, Fₕ the spins of the forces on the translations
	fp := [3][]float64{make([]float64, m), make([]float64, m), make([]float64, m)}
	for a := range nn {
		sp := spinOf(vec3{h[6*a], h[6*a+1], h[6*a+2]})
		for i := range 3 {
			for j := range m {
				fp[i][j] += sp[i][0]*pm[(6*a)*m+j] + sp[i][1]*pm[(6*a+1)*m+j] + sp[i][2]*pm[(6*a+2)*m+j]
			}
		}
	}
	for i := range m {
		for j := range m {
			kl[i*m+j] += g[0][i]*fp[0][j] + g[1][i]*fp[1][j] + g[2][i]*fp[2][j]
		}
	}
	// K_GM = Pᵀ·diag(0, Lₐ·Hₐ)·P
	for a := range nn {
		la := lRot(vec3{c.ud[6*a+3], c.ud[6*a+4], c.ud[6*a+5]}, vec3{pb[6*a+3], pb[6*a+4], pb[6*a+5]}).mul(hs[a])
		for j := range m {
			col := vec3{pm[(6*a+3)*m+j], pm[(6*a+4)*m+j], pm[(6*a+5)*m+j]}
			v := la.vec(col)
			for r := range m {
				kl[r*m+j] += pm[(6*a+3)*m+r]*v[0] + pm[(6*a+4)*m+r]*v[1] + pm[(6*a+5)*m+r]*v[2]
			}
		}
	}
	// symmetric, and in global axes: blocks Eₘ·K·Eₘᵀ
	for bi := range 2 * nn {
		for bj := range 2 * nn {
			var blk mat3
			for i := range 3 {
				for j := range 3 {
					blk[i][j] = (kl[(3*bi+i)*m+3*bj+j] + kl[(3*bj+j)*m+3*bi+i]) / 2
				}
			}
			blk = em.mul(blk).mul(em.t())
			for i := range 3 {
				for j := range 3 {
					k[(3*bi+i)*m+3*bj+j] = blk[i][j]
				}
			}
		}
	}
	return f
}

// corotDofs are the degrees of freedom of an element: the six of each node.
func corotDofs(c *geoCorot) []int {
	out := make([]int, 0, c.size())
	for _, n := range c.n {
		for d := range 6 {
			out = append(out, 6*n+d)
		}
	}
	return out
}
