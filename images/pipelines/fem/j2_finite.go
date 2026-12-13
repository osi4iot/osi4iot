package fem

import "math"

// The plasticity of the continuum at finite strains: the law of geometry nonlinear is that of small strains (j2.go) between
// the logarithmic strain ε = ½·ln C and its conjugate stress T (C. Miehe, N. Apel and M. Lambrecht, CMAME 191, 2002):
// the elastic and the plastic parts of ε add, the plastic flow keeps the volume exactly (tr ε = ln J), and for an isotropic
// material T is Kirchhoff's stress turned back. So fy and the hardening are true stress against logarithmic plastic strain, as
// a tensile test gives them. With Green's strain E and C = I + 2·E, in its principal directions:
//
//	S = T : ∂ε/∂E,   ∂S/∂E = (∂ε/∂E)ᵀ : ∂T/∂ε : ∂ε/∂E + T : ∂²ε/∂E∂E,
//
// the derivatives of the isotropic tensor function ½·ln(1 + 2·E) by its divided differences.

// spectral gives the principal values of a symmetric tensor (by Jacobi's rotations) and its directions, the columns of n.
func spectral(a [3][3]float64) (v [3]float64, n [3][3]float64) {
	n = [3][3]float64{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}
	for range 30 {
		off := math.Abs(a[0][1]) + math.Abs(a[0][2]) + math.Abs(a[1][2])
		if off <= 1e-17*(math.Abs(a[0][0])+math.Abs(a[1][1])+math.Abs(a[2][2])) || math.IsNaN(off) {
			break
		}
		for p := range 2 {
			for q := p + 1; q < 3; q++ {
				if a[p][q] == 0 {
					continue
				}
				th := (a[q][q] - a[p][p]) / (2 * a[p][q])
				t := math.Copysign(1, th) / (math.Abs(th) + math.Sqrt(th*th+1))
				if math.IsInf(th, 0) {
					t = 0
				}
				c := 1 / math.Sqrt(t*t+1)
				s := t * c
				r := 3 - p - q
				apq, arp, arq := a[p][q], a[r][p], a[r][q]
				a[p][p] -= t * apq
				a[q][q] += t * apq
				a[p][q], a[q][p] = 0, 0
				a[r][p] = c*arp - s*arq
				a[p][r] = a[r][p]
				a[r][q] = s*arp + c*arq
				a[q][r] = a[r][q]
				for i := range 3 {
					np, nq := n[i][p], n[i][q]
					n[i][p], n[i][q] = c*np-s*nq, s*np+c*nq
				}
			}
		}
	}
	return [3]float64{a[0][0], a[1][1], a[2][2]}, n
}

// logDiff is the first divided difference of ½·ln(1 + 2·μ).
func logDiff(a, b float64) float64 {
	r := 2 * (a - b) / (1 + 2*b)
	if math.Abs(r) < 1e-12 {
		return 1 / (1 + a + b)
	}
	return math.Log1p(r) / r / (1 + 2*b)
}

// logDiff2 is the second one.
func logDiff2(a, b, c float64) float64 {
	if a > b {
		a, b = b, a
	}
	if b > c {
		b, c = c, b
	}
	if a > b {
		a, b = b, a
	}
	m := (a + b + c) / 3
	l := 1 + 2*m
	if c-a < 1e-3*l { // f″/2 + f⁗/24·Σ dᵢdⱼ about the mean
		x, y, z := a-m, b-m, c-m
		return -1/(l*l) - 2/(l*l*l*l)*(x*x+y*y+z*z+x*y+y*z+x*z)
	}
	return (logDiff(a, b) - logDiff(b, c)) / (a - c)
}

// finiteUpdate is update for Green's strain (engineering shears; heat: the free thermal strain, logarithmic) and the second
// Piola–Kirchhoff stress. c is left out (zero) without tangent.
func (l *j2Law) finiteUpdate(E [6]float64, heat float64, st j2State, tangent bool) (S [6]float64, c [6][6]float64, next j2State, yielded bool) {
	var g [3][3]float64
	for v, ab := range voigt3 {
		x := E[v]
		if v >= 3 {
			x /= 2
		}
		g[ab[0]][ab[1]], g[ab[1]][ab[0]] = x, x
	}
	mu, n := spectral(g)
	var eps [6]float64
	var e [3]float64
	for i, m := range mu {
		e[i] = math.Log1p(2*m) / 2 // NaN where the point is turned inside out
	}
	for v, ab := range voigt3 {
		for i := range 3 {
			eps[v] += e[i] * n[ab[0]][i] * n[ab[1]][i]
		}
		if v >= 3 {
			eps[v] *= 2
		} else {
			eps[v] -= heat
		}
	}
	var T [6]float64
	var d [6][6]float64
	T, d, next, yielded = l.radial(eps, st)
	// T in the principal directions, and the factors of S = Γ∘T there
	var t, tp, gam [3][3]float64
	for v, ab := range voigt3 {
		t[ab[0]][ab[1]], t[ab[1]][ab[0]] = T[v], T[v]
	}
	for a := range 3 {
		for b := range 3 {
			gam[a][b] = logDiff(mu[a], mu[b])
			for i := range 3 {
				for j := range 3 {
					tp[a][b] += n[i][a] * t[i][j] * n[j][b]
				}
			}
		}
	}
	for v, ab := range voigt3 {
		for a := range 3 {
			for b := range 3 {
				S[v] += n[ab[0]][a] * gam[a][b] * tp[a][b] * n[ab[1]][b]
			}
		}
	}
	if !tangent {
		return S, c, next, yielded
	}
	// H, the unit variations of E (engineering) in the principal directions, and P = ∂ε/∂E
	var h [6][3][3]float64
	var p [6][6]float64
	for w, cd := range voigt3 {
		for a := range 3 {
			for b := range 3 {
				h[w][a][b] = (n[cd[0]][a]*n[cd[1]][b] + n[cd[1]][a]*n[cd[0]][b]) / 2
			}
		}
		for v, ab := range voigt3 {
			for a := range 3 {
				for b := range 3 {
					p[v][w] += n[ab[0]][a] * gam[a][b] * h[w][a][b] * n[ab[1]][b]
				}
			}
			if v >= 3 {
				p[v][w] *= 2
			}
		}
	}
	var dp [6][6]float64
	for i := range 6 {
		for j := range 6 {
			for k := range 6 {
				dp[i][j] += d[i][k] * p[k][j]
			}
		}
	}
	// T : ∂²ε, with the second divided differences: Σ h_i(a,k)·gj(a,k), gj(a,k) = 2·Σ_b T_ab·f[a, b, k]·h_j(k,b)
	var f2 [3][3][3]float64
	for k := range 3 {
		for a := range 3 {
			for b := a; b < 3; b++ {
				f2[a][b][k] = 2 * tp[a][b] * logDiff2(mu[a], mu[b], mu[k])
				f2[b][a][k] = f2[a][b][k]
			}
		}
	}
	for j := range 6 {
		var gj [3][3]float64
		for a := range 3 {
			for k := range 3 {
				gj[a][k] = f2[a][0][k]*h[j][k][0] + f2[a][1][k]*h[j][k][1] + f2[a][2][k]*h[j][k][2]
			}
		}
		for i := range 6 {
			x := 0.0
			for k := range 6 {
				x += p[k][i] * dp[k][j]
			}
			for a := range 3 {
				x += h[i][a][0]*gj[a][0] + h[i][a][1]*gj[a][1] + h[i][a][2]*gj[a][2]
			}
			c[i][j] = x
		}
	}
	return S, c, next, yielded
}

// logVolume is ½·ln det C of Green's strain: ln J.
func logVolume(E [6]float64) float64 {
	a, b, c := 1+2*E[0], 1+2*E[1], 1+2*E[2]
	return math.Log(a*(b*c-E[4]*E[4])-E[3]*(E[3]*c-E[4]*E[5])+E[5]*(E[3]*E[4]-b*E[5])) / 2
}

// meanDilatation makes the points of a HEXA8 (a WEDGE6, a PYRA5) share the change of volume in the explicit method: each has its own
// shape and the mean of their ln J, weighed by their volume (J. C. Nagtegaal, D. M. Parks and J. R. Rice, CMAME 4, 1974, in the logarithmic
// strain), so the plastic flow, which keeps the volume, does not lock. The incompatible modes do the same and
// bend too, but a strong compression turns them unstable. The pressure K·θ̄ is the same at all its points, so the
// force of each is that of its stress with that pressure: S + K·(θ̄ − θ)·C⁻¹.
func (e *geoSolid) meanDilatation(u []float64) (out [8]float64) {
	vol, mean := 0.0, 0.0
	for q := range e.pts {
		_, E := e.strain(u, q)
		out[q] = logVolume(E)
		mean += e.pts[q].w * out[q]
		vol += e.pts[q].w
	}
	mean /= vol
	for q := range e.pts {
		out[q] = e.law.K * (mean - out[q])
	}
	return out
}

// pressInverse adds p·C⁻¹ to the stress S, C that of Green's strain E.
func pressInverse(S *[6]float64, p float64, E [6]float64) {
	a, b, c, d, f, g := 1+2*E[0], 1+2*E[1], 1+2*E[2], E[3], E[4], E[5] // xx yy zz xy yz xz
	det := a*(b*c-f*f) - d*(d*c-f*g) + g*(d*f-b*g)
	p /= det
	S[0] += p * (b*c - f*f)
	S[1] += p * (a*c - g*g)
	S[2] += p * (a*b - d*d)
	S[3] += p * (f*g - d*c)
	S[4] += p * (d*g - a*f)
	S[5] += p * (d*f - b*g)
}
