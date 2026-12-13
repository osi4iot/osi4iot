package fem

import (
	"fmt"
	"math"
)

// Plasticity of shells (fem/FORMAT.md §4.4c): "plasticity" in properties makes SHELL3D elastoplastic in the static
// analysis, of one material or of layers, isotropic or orthotropic, thin or thick. The shell is integrated through
// its thickness ("layered", E. Hinton and D. R. J. Owen, *Finite Element Software for Plates and Shells*, ch. 7): at
// each of the three points of its plate (the middles of its sides, where the DKT is integrated) points of
// Gauss–Lobatto across each layer (seven in a shell of one, five in each of several), the faces of the layers among
// them, each with its state. The strain at a point is ε + z·κ in the plane (ε of the membrane, κ of the plate) and,
// in a thick shell, f(z)·γ̄ across it (γ̄ the transverse shear of the DKMT there, f = 5/4·(1 − 4z²/t²) the parabola
// whose ∫f² is 5/6·t); N = ∫σ dz, M = ∫σ·z dz, Q = ∫τ·f dz and the tangent ∫Gᵀ·C·G dz. The membrane (Felippa's OPT)
// is written at the same points as its constant strain plus 1.5·√β0 times its higher order one (the sum of the
// latter over the three points is zero), which is its elastic stiffness exactly; so elastic the shell is that of
// shell.go and shell_layers.go. A point of an isotropic material is von Mises' (j2.go, the return in three dimensions
// with σzz = 0, the transverse shears in it), with isotropic and kinematic hardening; one of an orthotropic material
// is Hill's (1948) in its axes, σ1² − σ1·σ2 + (X/Y)²·σ2² + (X/S)²·(τ12² + τ13² + τ23²) = (X + H·ε̄ₚ)², associated, by
// the closest point projection with its consistent tangent (J. C. Simo and T. J. R. Hughes, *Computational
// Inelasticity*, §3.6). Geometry linear, or nonlinear through the co-rotational element.

// lobatto7 and lobatto5 are the points and weights of Gauss–Lobatto on [−1, 1], the ends among them.
var lobatto7 = [][2]float64{{-1, 1.0 / 21}, {-0.8302238962785670, 0.2768260473615659}, {-0.4688487934707142, 0.4317453812098626},
	{0, 0.4876190476190476}, {0.4688487934707142, 0.4317453812098626}, {0.8302238962785670, 0.2768260473615659}, {1, 1.0 / 21}}
var lobatto5 = [][2]float64{{-1, 0.1}, {-0.6546536707079772, 49.0 / 90}, {0, 32.0 / 45}, {0.6546536707079772, 49.0 / 90}, {1, 0.1}}

// shellPointLaw is the law of a point across the thickness: the stresses (σx, σy, τxy, τxz, τyz, local axes) and
// tangent of the strains e (engineering shears) less the thermal ones free, from the state of the last step reached.
type shellPointLaw interface {
	point(e [5]float64, free [3]float64, st j2State) (s [5]float64, c [5][5]float64, next j2State, yielded bool)
}

// shellJ2Iso is von Mises' law at a point of a shell (σzz = 0).
type shellJ2Iso struct{ l *j2Law }

// voigt5Of6 are the places of the shell's five components in the three-dimensional Voigt order (xx, yy, zz, xy, yz,
// xz).
var voigt5Of6 = [5]int{0, 1, 3, 5, 4}

func (w shellJ2Iso) point(e [5]float64, free [3]float64, st j2State) (sig [5]float64, c [5][5]float64, next j2State, yielded bool) {
	l := w.l
	var eps [6]float64
	for i, v := range voigt5Of6 {
		eps[v] = e[i]
	}
	a := free[0] // isotropic: α·ΔT in every direction
	eps[0] -= a
	eps[1] -= a
	var s3 [6]float64
	var c3 [6][6]float64
	ezz := st.ezz
	for it := range 50 {
		eps[2] = ezz - a
		s3, c3, next, yielded = l.radial(eps, st)
		if math.Abs(s3[2]) <= 1e-13*(math.Abs(s3[0])+math.Abs(s3[1])+math.Abs(s3[3])+math.Abs(s3[4])+math.Abs(s3[5])+l.fy) || it == 49 {
			break
		}
		ezz -= s3[2] / c3[2][2]
	}
	next.ezz = ezz
	for i, vi := range voigt5Of6 {
		sig[i] = s3[vi]
		for j, vj := range voigt5Of6 {
			c[i][j] = c3[vi][vj] - c3[vi][2]*c3[2][vj]/c3[2][2] // condensed: σzz stays 0
		}
	}
	return sig, c, next, yielded
}

// planeStressZZ is the strain through the thickness of a point that yields, with no stress there: the iteration of
// stress on the few numbers that change with it (the shears and the state do not), so that stress only has to confirm it.
func (l *j2Law) planeStressZZ(eps *[6]float64, a float64, st *j2State) float64 {
	ezz := st.ezz
	e0, e1 := eps[0]-st.ep[0], eps[1]-st.ep[1]
	shear, size := 0.0, l.fy
	for i := 3; i < 6; i++ {
		x := l.G*(eps[i]-st.ep[i]) - st.beta[i]
		shear += 2 * x * x
	}
	limit := sqrt23 * (l.fy + l.H*st.alpha)
	hard := 1 / (2*l.G + 2.0/3*(l.H+l.Hk))
	turn := 1 / (1 + (l.H+l.Hk+3e-6*l.G)/(3*l.G))
	for range 50 {
		e2 := ezz - a - st.ep[2]
		tr := e0 + e1 + e2
		x0, x1 := 2*l.G*(e0-tr/3)-st.beta[0], 2*l.G*(e1-tr/3)-st.beta[1]
		sz := 2 * l.G * (e2 - tr/3)
		x2 := sz - st.beta[2]
		norm := math.Sqrt(x0*x0 + x1*x1 + x2*x2 + shear)
		f := norm - limit
		if f <= 1e-12*l.fy {
			ezz -= (l.K*tr + sz) / (l.K + 4*l.G/3)
			return ezz // elastic on the way: stress goes on from here
		}
		dg, nz := f*hard, x2/norm
		stress := l.K*tr + sz - 2*l.G*dg*nz
		if math.Abs(stress) <= 1e-14*size {
			break
		}
		theta := 1 - 2*l.G*dg/norm
		step := stress / (l.K + theta*4*l.G/3 - 2*l.G*(turn-(1-theta))*nz*nz)
		ezz -= step
		if math.Abs(step) <= 1e-15*math.Abs(ezz) {
			break
		}
	}
	return ezz
}

var sqrt23 = math.Sqrt(2.0 / 3)

// stress is point without the tangent: at a point that stays elastic the stress of plane stress straight away (εzz
// the one that makes σzz zero, as the iteration of point finds it), at one that yields that of point.
func (w shellJ2Iso) stress(e [5]float64, free [3]float64, st j2State) (sig [5]float64, next j2State, yielded bool) {
	l := w.l
	a := free[0]
	// the elastic strains of the plane, less the plastic ones; εzz from σzz = 0
	var ee [6]float64
	ee[0], ee[1] = e[0]-a-st.ep[0], e[1]-a-st.ep[1]
	ee[3], ee[4], ee[5] = e[2]-st.ep[3], e[4]-st.ep[4], e[3]-st.ep[5]
	lame := l.K - 2*l.G/3
	ee[2] = -lame / (lame + 2*l.G) * (ee[0] + ee[1])
	tr := ee[0] + ee[1] + ee[2]
	norm := 0.0
	var dev [6]float64
	for i := range 3 {
		dev[i] = 2*l.G*(ee[i]-tr/3) - st.beta[i]
		dev[i+3] = l.G*ee[i+3] - st.beta[i+3]
		norm += dev[i]*dev[i] + 2*dev[i+3]*dev[i+3]
	}
	if math.Sqrt(norm)-math.Sqrt(2.0/3)*(l.fy+l.H*st.alpha) > 1e-12*l.fy { // it yields: the iteration of point
		var eps [6]float64
		for i, v := range voigt5Of6 {
			eps[v] = e[i]
		}
		eps[0] -= a
		eps[1] -= a
		var s3 [6]float64
		var c22 float64
		ezz := l.planeStressZZ(&eps, a, &st)
		for it := range 50 {
			eps[2] = ezz - a
			s3, c22, next, yielded = l.updateZZ(eps, st)
			if math.Abs(s3[2]) <= 1e-13*(math.Abs(s3[0])+math.Abs(s3[1])+math.Abs(s3[3])+math.Abs(s3[4])+math.Abs(s3[5])+l.fy) || it == 49 {
				break
			}
			ezz -= s3[2] / c22
		}
		next.ezz = ezz
		for i, v := range voigt5Of6 {
			sig[i] = s3[v]
		}
		return sig, next, yielded
	}
	next = st
	next.ezz = ee[2] + st.ep[2] + a
	s3 := [6]float64{l.K*tr + 2*l.G*(ee[0]-tr/3), l.K*tr + 2*l.G*(ee[1]-tr/3), 0, l.G * ee[3], l.G * ee[4], l.G * ee[5]}
	for i, v := range voigt5Of6 {
		sig[i] = s3[v]
	}
	return sig, next, false
}

// shellHill is Hill's law at a point of an orthotropic ply: its elasticity c and the matrix p of its yield function,
// both in the local axes (σᵀ·p·σ = (X + H·ε̄ₚ)² at yield), X and H. The state keeps the plastic strain in ep[0:5].
type shellHill struct {
	c, p  [5][5]float64
	x, h  float64
	trace float64 // a trace of hardening in the tangent alone, so that a perfectly plastic limit is not singular
}

func (w *shellHill) point(e [5]float64, free [3]float64, st j2State) (sig [5]float64, c [5][5]float64, next j2State, yielded bool) {
	next = st
	var ee [5]float64
	for i := range 5 {
		ee[i] = e[i] - st.ep[i]
		if i < 3 {
			ee[i] -= free[i]
		}
	}
	mul := func(a [5][5]float64, v [5]float64) (r [5]float64) {
		for i := range 5 {
			for j := range 5 {
				r[i] += a[i][j] * v[j]
			}
		}
		return r
	}
	dot := func(a, b [5]float64) (r float64) {
		for i := range 5 {
			r += a[i] * b[i]
		}
		return r
	}
	sig = mul(w.c, ee)
	phi := math.Sqrt(math.Max(dot(sig, mul(w.p, sig)), 0))
	if phi-(w.x+w.h*st.alpha) <= 1e-12*w.x {
		return sig, w.c, next, false
	}
	cinv := invert5(w.c)
	dg := 0.0
	var xi [5][5]float64
	var n [5]float64
	for range 50 {
		pn := mul(w.p, sig)
		phi = math.Sqrt(dot(sig, pn))
		for i := range 5 {
			n[i] = pn[i] / phi
		}
		// r = C⁻¹·σ − εₑ + Δγ·n, f = φ − (X + H·(α + Δγ))
		r := mul(cinv, sig)
		for i := range 5 {
			r[i] += -ee[i] + dg*n[i]
		}
		f := phi - (w.x + w.h*(st.alpha+dg))
		var a [5][5]float64
		for i := range 5 {
			for j := range 5 {
				a[i][j] = cinv[i][j] + dg*(w.p[i][j]-n[i]*n[j])/phi
			}
		}
		xi = invert5(a)
		xn, xr := mul(xi, n), mul(xi, r)
		rn := 0.0
		for _, v := range r {
			rn = math.Max(rn, math.Abs(v))
		}
		if math.Abs(f) <= 1e-12*w.x && rn <= 1e-14 {
			break
		}
		d2 := (f - dot(n, xr)) / (dot(n, xn) + w.h)
		for i := range 5 {
			sig[i] -= xr[i] + d2*xn[i]
		}
		dg += d2
	}
	for i := range 5 {
		next.ep[i] += dg * n[i]
	}
	next.alpha += dg
	xn := mul(xi, n)
	den := dot(n, xn) + w.h + w.trace
	for i := range 5 {
		for j := range 5 {
			c[i][j] = xi[i][j] - xn[i]*xn[j]/den
		}
	}
	return sig, c, next, true
}

// invert5 inverts a 5 × 5 matrix.
func invert5(a [5][5]float64) (r [5][5]float64) {
	m := make([][]float64, 5)
	for i := range 5 {
		m[i] = a[i][:]
	}
	inv := invertSmall(m)
	for i := range 5 {
		copy(r[i][:], inv[i])
	}
	return r
}

// newHill is Hill's law of an orthotropic ply turned by its angle: X = fy (along 1), Y = fy2, S = fs12 (also across the
// thickness), by default Y = X and S = X/√3.
func newHill(p *ply, fy, h float64) *shellHill {
	mat := p.mat
	y, sh := mat.Fy2, mat.Fs12
	if !(y > 0) {
		y = fy
	}
	if !(sh > 0) {
		sh = fy / math.Sqrt(3)
	}
	w := &shellHill{x: fy, h: h}
	q, g13, g23 := mat.reduced()
	c, s := math.Cos(p.angle*math.Pi/180), math.Sin(p.angle*math.Pi/180)
	// the strains of the local axes to those of the material (engineering), the transverse shears turned as a vector
	var t [5][5]float64
	t[0] = [5]float64{c * c, s * s, c * s, 0, 0}
	t[1] = [5]float64{s * s, c * c, -c * s, 0, 0}
	t[2] = [5]float64{-2 * c * s, 2 * c * s, c*c - s*s, 0, 0}
	t[3] = [5]float64{0, 0, 0, c, s}  // γ13 from γxz, γyz
	t[4] = [5]float64{0, 0, 0, -s, c} // γ23
	var cm, pm [5][5]float64
	for i := range 3 {
		for j := range 3 {
			cm[i][j] = q[i][j]
		}
	}
	cm[3][3], cm[4][4] = g13, g23
	pm[0] = [5]float64{1, -0.5, 0, 0, 0}
	pm[1] = [5]float64{-0.5, (fy / y) * (fy / y), 0, 0, 0}
	r := (fy / sh) * (fy / sh)
	pm[2][2], pm[3][3], pm[4][4] = r, r, r
	// σ_material = T⁻ᵀ·σ_local: C_local = Tᵀ·C·T; with the stresses, σᵀ·p_local·σ = σₘᵀ·p·σₘ, σₘ = Tσ·σ, Tσ = T⁻ᵀ
	ts := invert5(t)
	for i := range 5 {
		for j := range 5 {
			for k := range 5 {
				for l := range 5 {
					w.c[i][j] += t[k][i] * cm[k][l] * t[l][j]
					w.p[i][j] += ts[i][k] * pm[k][l] * ts[j][l]
				}
			}
		}
	}
	w.trace = 1e-6 * q[0][0]
	return w
}

// shellPoint is a point across the thickness of a shell.
type shellPoint struct {
	z, w  float64 // its place and weight
	f     float64 // the shape of the transverse shear there, 5/4·(1 − 4z²/t²)
	ply   int
	law   shellPointLaw
	alpha [3]float64 // the thermal strain of 1 degree, local axes
}

// shellJ2 is an elastoplastic shell.
type shellJ2 struct {
	el     *element
	thick  bool
	bm, bb [3][3][9]float64 // the strains of the membrane and the curvatures of the plate at its three points
	bs     [3][2][9]float64 // and the transverse shears (DKMT)
	pts    []shellPoint
	faceAt [3]int   // the points of the bottom, the middle (the nearest) and the top
	plyEnd [][2]int // the points of the bottom and top of each ply
	state  [3][]j2State
	trial  [3][]j2State
	// the last evaluation: whether each point yields, the resultants and the stresses of each point
	yielded [3][]bool
	ever    [3][]bool
	flowing [3][]bool
	res     [3][6]float64
	sig     [3][][5]float64
	dofs    []int // linear: the 18 degrees of freedom of its nodes
}

// shellPlyLaws checks the plasticity of a shell and gives the law of each of its plies.
func shellPlyLaws(el *element, law *shellLaw) ([]shellPointLaw, string) {
	sp := el.j2spec
	var out []shellPointLaw
	for i := range law.plies {
		p := &law.plies[i]
		fy := sp.fy
		if math.IsNaN(fy) {
			fy = p.mat.fy
		}
		if math.IsNaN(fy) || !(fy > 0) {
			if len(law.plies) > 1 {
				return nil, fmt.Sprintf("its plasticity needs fy (in plasticity or in the material of layer %d)", i)
			}
			return nil, "its plasticity needs fy (in plasticity or in the material)"
		}
		if p.mat.isOrtho() {
			if sp.kinematic > 0 {
				return nil, "the plasticity of an orthotropic material (Hill's) has isotropic hardening only: no kinematic"
			}
			out = append(out, newHill(p, fy, sp.hardening))
			continue
		}
		E, nu := p.mat.E, p.mat.Nu
		out = append(out, shellJ2Iso{&j2Law{K: E / (3 * (1 - 2*nu)), G: E / (2 * (1 + nu)), fy: fy, H: (1 - sp.kinematic) * sp.hardening, Hk: sp.kinematic * sp.hardening}})
	}
	return out, ""
}

// newShellJ2 builds the elastoplastic shell of el.
func (m *Model) newShellJ2(el *element) *shellJ2 {
	g, law := el.shell, el.law
	e := &shellJ2{el: el}
	mem := newMembrane(g.x, g.y)
	pl := newPlate(g.x, g.y, g.area, law)
	e.thick = pl.thick
	c := membraneHigher(law.a)
	for p, z := range shellMid {
		h := mem.higher(z)
		b := pl.at(z)
		for i := range 3 {
			for j := range 9 {
				e.bm[p][i][j] = mem.l[j][i]/(2*g.area) + c*h[i][j]
				e.bb[p][i][j] = b[i][j]
			}
		}
		if pl.thick {
			e.bs[p] = pl.shearAt(z)
		}
	}
	laws, _ := shellPlyLaws(el, law) // checked by settleShells
	rule := lobatto7
	if len(law.plies) > 1 {
		rule = lobatto5
	}
	t := law.t
	for k, p := range law.plies {
		start := len(e.pts)
		for _, q := range rule {
			z := (p.z0+p.z1)/2 + q[0]*(p.z1-p.z0)/2
			e.pts = append(e.pts, shellPoint{z: z, w: q[1] * (p.z1 - p.z0) / 2, f: 1.25 * (1 - 4*z*z/(t*t)), ply: k, law: laws[k], alpha: p.alpha})
		}
		e.plyEnd = append(e.plyEnd, [2]int{start, len(e.pts) - 1})
	}
	e.faceAt = [3]int{0, 0, len(e.pts) - 1}
	for i, pt := range e.pts { // the middle: the point nearest it (the one above at an interface)
		if math.Abs(pt.z) < math.Abs(e.pts[e.faceAt[1]].z)-1e-12*t || math.Abs(pt.z) <= math.Abs(e.pts[e.faceAt[1]].z)+1e-12*t && pt.z >= 0 {
			e.faceAt[1] = i
		}
	}
	n := len(e.pts)
	for p := range 3 {
		e.state[p], e.trial[p] = make([]j2State, n), make([]j2State, n)
		e.yielded[p], e.ever[p], e.flowing[p] = make([]bool, n), make([]bool, n), make([]bool, n)
		e.sig[p] = make([][5]float64, n)
	}
	for _, nd := range el.nodes {
		for c := range 6 {
			e.dofs = append(e.dofs, 6*nd+c)
		}
	}
	return e
}

// evalLocal gives the internal forces of the shell on its 18 local degrees of freedom (u, v, w, θx, θy, θz of each
// node, in its axes) for the displacements ul there at the load factor lam, from the state of the last step reached,
// and, if k is not nil, its tangent (by rows).
func (e *shellJ2) evalLocal(ul []float64, lam float64, k []float64) []float64 {
	if k == nil {
		return e.forcesLocal(ul, lam)
	}
	el := e.el
	t, area := el.sec.T, el.shell.area
	dT := el.loads.dT
	f := make([]float64, 18)
	for p := range 3 {
		// the generalised strains (ε, κ, γ̄) of the point, from B (8 × 18, local)
		var b [8][18]float64
		for i := range 3 {
			for j := range 9 {
				b[i][membraneDOF[j]] = e.bm[p][i][j]
				b[3+i][plateDOF[j]] = e.bb[p][i][j]
				if i < 2 && e.thick {
					b[6+i][plateDOF[j]] = e.bs[p][i][j]
				}
			}
		}
		var g [8]float64
		for i := range 8 {
			for j := range 18 {
				g[i] += b[i][j] * ul[j]
			}
		}
		var sg [8]float64    // N, M, Q
		var dg [8][8]float64 // ∫Gᵀ·C·G
		for q, pt := range e.pts {
			z, fz := pt.z, pt.f
			strain := [5]float64{g[0] + z*g[3], g[1] + z*g[4], g[2] + z*g[5], fz * g[6], fz * g[7]}
			th := lam * (dT[0] + dT[2]*z/t)
			free := [3]float64{pt.alpha[0] * th, pt.alpha[1] * th, pt.alpha[2] * th}
			s, c, next, y := pt.law.point(strain, free, e.state[p][q])
			e.trial[p][q], e.yielded[p][q], e.sig[p][q] = next, y, s
			// G: the point's strains of the generalised ones
			var gm [5][8]float64
			for i := range 3 {
				gm[i][i], gm[i][3+i] = 1, z
			}
			gm[3][6], gm[4][7] = fz, fz
			for i := range 8 {
				for a := range 5 {
					sg[i] += pt.w * gm[a][i] * s[a]
				}
			}
			if k == nil {
				continue
			}
			for i := range 8 {
				for a := range 5 {
					if gm[a][i] == 0 {
						continue
					}
					for bb := range 5 {
						for j := range 8 {
							if gm[bb][j] != 0 {
								dg[i][j] += pt.w * gm[a][i] * c[a][bb] * gm[bb][j]
							}
						}
					}
				}
			}
		}
		e.res[p] = [6]float64{sg[0], sg[1], sg[2], sg[3], sg[4], sg[5]}
		for j := range 18 {
			for i := range 8 {
				f[j] += area / 3 * b[i][j] * sg[i]
			}
		}
		if k == nil {
			continue
		}
		var db [8][18]float64
		for i := range 8 {
			for a := range 8 {
				if dg[i][a] != 0 {
					for j := range 18 {
						db[i][j] += dg[i][a] * b[a][j]
					}
				}
			}
		}
		for i := range 18 {
			for j := range 18 {
				v := 0.0
				for a := range 8 {
					v += b[a][i] * db[a][j]
				}
				k[i*18+j] += area / 3 * v
			}
		}
	}
	return f
}

// forcesLocal is evalLocal without the tangent (the explicit method evaluates the forces alone, many times): the same
// forces, by the sparse rows of B, and at the points that stay elastic the stress without the tangent of the law.
func (e *shellJ2) forcesLocal(ul []float64, lam float64) []float64 {
	el := e.el
	t, area := el.sec.T, el.shell.area
	dT := el.loads.dT
	f := make([]float64, 18)
	for p := range 3 {
		var g [8]float64
		for i := range 3 {
			bm, bb := &e.bm[p][i], &e.bb[p][i]
			for j := range 9 {
				g[i] += bm[j] * ul[membraneDOF[j]]
				g[3+i] += bb[j] * ul[plateDOF[j]]
			}
		}
		if e.thick {
			for i := range 2 {
				for j := range 9 {
					g[6+i] += e.bs[p][i][j] * ul[plateDOF[j]]
				}
			}
		}
		var sg [8]float64
		for q, pt := range e.pts {
			z, fz := pt.z, pt.f
			strain := [5]float64{g[0] + z*g[3], g[1] + z*g[4], g[2] + z*g[5], fz * g[6], fz * g[7]}
			th := lam * (dT[0] + dT[2]*z/t)
			free := [3]float64{pt.alpha[0] * th, pt.alpha[1] * th, pt.alpha[2] * th}
			var s [5]float64
			var next j2State
			var y bool
			if iso, ok := pt.law.(shellJ2Iso); ok {
				s, next, y = iso.stress(strain, free, e.state[p][q])
			} else {
				s, _, next, y = pt.law.point(strain, free, e.state[p][q])
			}
			e.trial[p][q], e.yielded[p][q], e.sig[p][q] = next, y, s
			w := pt.w
			sg[0] += w * s[0]
			sg[1] += w * s[1]
			sg[2] += w * s[2]
			sg[3] += w * z * s[0]
			sg[4] += w * z * s[1]
			sg[5] += w * z * s[2]
			sg[6] += w * fz * s[3]
			sg[7] += w * fz * s[4]
		}
		e.res[p] = [6]float64{sg[0], sg[1], sg[2], sg[3], sg[4], sg[5]}
		a3 := area / 3
		for i := range 3 {
			bm, bb := &e.bm[p][i], &e.bb[p][i]
			for j := range 9 {
				f[membraneDOF[j]] += a3 * bm[j] * sg[i]
				f[plateDOF[j]] += a3 * bb[j] * sg[3+i]
			}
		}
		if e.thick {
			for i := range 2 {
				for j := range 9 {
					f[plateDOF[j]] += a3 * e.bs[p][i][j] * sg[6+i]
				}
			}
		}
	}
	return f
}

// eval is evalLocal on the global displacements u, its forces and tangent in global axes (geometry linear).
func (e *shellJ2) eval(u []float64, lam float64, k []float64) []float64 {
	ax := e.el.shell.axes
	ul := make([]float64, 18)
	for i := range 18 {
		node, c := i/6, i%6
		base := 6*e.el.nodes[node] + c - c%3
		ul[i] = ax[c%3].dot(vec3{u[base], u[base+1], u[base+2]})
	}
	var kl []float64
	if k != nil {
		kl = make([]float64, 18*18)
	}
	fl := e.evalLocal(ul, lam, kl)
	f := make([]float64, 18)
	for i := range 18 {
		for a := range 3 {
			la := i - i%3 + a
			r := ax[a][i%3]
			f[i] += r * fl[la]
			if k != nil {
				for j := range 18 {
					for b := range 3 {
						k[i*18+j] += r * kl[la*18+j-j%3+b] * ax[b][j%3]
					}
				}
			}
		}
	}
	return f
}

// commit keeps the state of the last evaluation, a step reached.
func (e *shellJ2) commit() {
	for p := range 3 {
		copy(e.state[p], e.trial[p])
		copy(e.flowing[p], e.yielded[p])
		for q, y := range e.yielded[p] {
			e.ever[p][q] = e.ever[p][q] || y
		}
	}
}

// atPoint is a value of the three points extrapolated linearly to a point of area coordinates z (its corners and
// centroid): the linear field through the middles of the sides 0-1, 1-2, 2-0 (shellMid).
func atPoint(v [3][]float64, z [3]float64) []float64 {
	out := make([]float64, len(v[0]))
	for i := range out {
		c0 := v[0][i] + v[2][i] - v[1][i]
		c1 := v[0][i] + v[1][i] - v[2][i]
		c2 := v[1][i] + v[2][i] - v[0][i]
		out[i] = c0*z[0] + c1*z[1] + c2*z[2]
	}
	return out
}

// resultantsAt are N and M of the last evaluation at the point z.
func (e *shellJ2) resultantsAt(z [3]float64) (r [6]float64) {
	copy(r[:], atPoint([3][]float64{e.res[0][:], e.res[1][:], e.res[2][:]}, z))
	return r
}

// faceStress are the stresses of a face (−1 bottom, 0 middle, +1 top) of the last evaluation at the point z.
func (e *shellJ2) faceStress(z [3]float64, side float64) (x, y, xy float64) {
	q := e.faceAt[int(side)+1]
	v := atPoint([3][]float64{e.sig[0][q][:3], e.sig[1][q][:3], e.sig[2][q][:3]}, z)
	return v[0], v[1], v[2]
}

// plies are the stresses of the plies at the centroid (the mean of the three points) in the axes of their materials,
// at their bottom and top, with the Tsai–Wu index; nil for a shell of one isotropic material.
func (e *shellJ2) plies() []PlyStress {
	law := e.el.law
	if law.plain {
		return nil
	}
	out := make([]PlyStress, len(law.plies))
	for i := range law.plies {
		p := &law.plies[i]
		ps := PlyStress{Layer: i}
		worst := math.Inf(-1)
		for side, q := range e.plyEnd[i] {
			var s [3]float64
			for pt := range 3 {
				for a := range 3 {
					s[a] += e.sig[pt][q][a] / 3
				}
			}
			var m [3]float64
			for a := range 3 {
				for b := range 3 {
					m[a] += p.tsig[a][b] * s[b]
				}
			}
			if side == 0 {
				ps.Bottom = m
			} else {
				ps.Top = m
			}
			if v, ok := p.mat.tsaiWu(m); ok {
				worst = math.Max(worst, v)
			}
		}
		if !math.IsInf(worst, -1) {
			ps.Index = &worst
		}
		out[i] = ps
	}
	return out
}

// plasticStrain is the largest equivalent plastic strain through the thickness at each of its points.
func (e *shellJ2) plasticStrain() (out [3]float64) {
	for p := range 3 {
		for _, st := range e.state[p] {
			out[p] = math.Max(out[p], st.alpha)
		}
	}
	return out
}

// shellJ2Of is the elastoplastic shell of el, or nil.
func (s *system) shellJ2Of(el *element) *shellJ2 {
	if len(s.j2s) == 0 {
		return nil
	}
	if len(s.j2sBy) != len(s.j2s) {
		s.j2sBy = map[*element]*shellJ2{}
		for _, e := range s.j2s {
			s.j2sBy[e.el] = e
		}
	}
	return s.j2sBy[el]
}

// shellFace are the stresses of a face (+1 top, 0 middle, −1 bottom) of a shell at its point i of shellPoints (the
// corners and the centroid), whose resultants are r.
func (s *system) shellFace(el *element, i int, r [6]float64, side float64) (x, y, xy float64) {
	if e := s.shellJ2Of(el); e != nil {
		return e.faceStress(shellPoints[i], side)
	}
	return el.faceStress(r, side)
}
