package fem

import "math"

// J2 plasticity of shells (fem/FORMAT.md §4.4c): "plasticity" in properties makes SHELL3D of an isotropic material
// elastoplastic in the static analysis, as the continuum (j2.go): von Mises in plane stress, linear isotropic and
// kinematic hardening, the radial return in three dimensions with σzz = 0 and the consistent tangent condensed. The
// shell is integrated through its thickness ("layered", E. Hinton and D. R. J. Owen, *Finite Element Software for
// Plates and Shells*, ch. 7): at each of the three points of its plate (the middles of its sides, where the DKT is
// integrated) seven points of Gauss–Lobatto across the thickness, the top and bottom faces among them, each with its
// state. The strain at a point is ε + z·κ, ε that of the membrane and κ that of the plate there; N = ∫σ dz,
// M = ∫σ·z dz and the tangent ∫C·[1, z; z, z²] dz. The membrane (Felippa's OPT) is written at the same points as its
// constant strain plus 1.5·√β0 times its higher order one (the sum of the latter over the three points is zero), which
// is its elastic stiffness exactly. The transverse shear of a thick shell (DKMT) stays elastic. Geometry linear, or
// nonlinear through the co-rotational element (the law on the deformation in the axes that follow it).

// lobatto7 are the points and weights of Gauss–Lobatto on [−1, 1]: exact to the 9th degree, the faces among them.
var lobatto7 = [7][2]float64{{-1, 1.0 / 21}, {-0.8302238962785670, 0.2768260473615659}, {-0.4688487934707142, 0.4317453812098626},
	{0, 0.4876190476190476}, {0.4688487934707142, 0.4317453812098626}, {0.8302238962785670, 0.2768260473615659}, {1, 1.0 / 21}}

// shellJ2 is an elastoplastic shell.
type shellJ2 struct {
	el     *element
	law    *j2Law
	bm, bb [3][3][9]float64 // the strains of the membrane and the curvatures of the plate at its three points
	ks     [9][9]float64    // the elastic stiffness of the transverse shear (DKMT), on the plate
	state  [3][7]j2State
	trial  [3][7]j2State
	// the last evaluation: whether each point yields, the resultants and the stresses of the faces (bottom, middle,
	// top) at the three points
	yielded [3][7]bool
	ever    [3][7]bool
	flowing [3][7]bool
	res     [3][6]float64
	faces   [3][3][3]float64
	dofs    []int // linear: the 18 degrees of freedom of its nodes
}

// newShellJ2 builds the elastoplastic shell of el.
func (m *Model) newShellJ2(el *element) *shellJ2 {
	g := el.shell
	e := &shellJ2{el: el, law: el.j2}
	mem := newMembrane(g.x, g.y)
	pl := newPlate(g.x, g.y, g.area, el.law)
	nu := el.mat.Nu
	c := 1.5 * math.Sqrt(math.Max((1-4*nu*nu)/2, 0.01))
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
			sh := pl.shearAt(z)
			for i := range 9 {
				for j := range 9 {
					v := 0.0
					for a := range 2 {
						for d := range 2 {
							v += sh[a][i] * el.law.h[a][d] * sh[d][j]
						}
					}
					e.ks[i][j] += v * g.area / 3
				}
			}
		}
	}
	for _, n := range el.nodes {
		for c := range 6 {
			e.dofs = append(e.dofs, 6*n+c)
		}
	}
	return e
}

// evalLocal gives the internal forces of the shell on its 18 local degrees of freedom (u, v, w, θx, θy, θz of each
// node, in its axes) for the displacements ul there at the load factor lam, from the state of the last step reached,
// and, if k is not nil, its tangent (by rows).
func (e *shellJ2) evalLocal(ul []float64, lam float64, k []float64) []float64 {
	el := e.el
	t, area := el.sec.T, el.shell.area
	alpha := el.mat.Alpha
	if math.IsNaN(alpha) {
		alpha = 0
	}
	dT := el.loads.dT
	var um, up [9]float64
	for i := range 9 {
		um[i], up[i] = ul[membraneDOF[i]], ul[plateDOF[i]]
	}
	f := make([]float64, 18)
	for p := range 3 {
		var eps, kap [3]float64
		for i := range 3 {
			for j := range 9 {
				eps[i] += e.bm[p][i][j] * um[j]
				kap[i] += e.bb[p][i][j] * up[j]
			}
		}
		var n, mo [3]float64
		var a, b, d [3][3]float64 // ∫C, ∫C·z, ∫C·z²
		for q, pt := range lobatto7 {
			z := pt[0] * t / 2
			w := pt[1] * t / 2
			strain := [3]float64{eps[0] + z*kap[0], eps[1] + z*kap[1], eps[2] + z*kap[2]}
			free := lam * alpha * (dT[0] + dT[2]*z/t)
			s, c, _, next, y := e.law.plane(strain, free, false, e.state[p][q])
			e.trial[p][q], e.yielded[p][q] = next, y
			switch q {
			case 0:
				e.faces[p][0] = s
			case 3:
				e.faces[p][1] = s
			case 6:
				e.faces[p][2] = s
			}
			for i := range 3 {
				n[i] += w * s[i]
				mo[i] += w * z * s[i]
				for j := range 3 {
					a[i][j] += w * c[i][j]
					b[i][j] += w * z * c[i][j]
					d[i][j] += w * z * z * c[i][j]
				}
			}
		}
		e.res[p] = [6]float64{n[0], n[1], n[2], mo[0], mo[1], mo[2]}
		for j := range 9 {
			for i := range 3 {
				f[membraneDOF[j]] += area / 3 * e.bm[p][i][j] * n[i]
				f[plateDOF[j]] += area / 3 * e.bb[p][i][j] * mo[i]
			}
		}
		if k == nil {
			continue
		}
		// the blocks of the tangent: Bmᵀ·A·Bm, Bmᵀ·B·Bb, Bbᵀ·B·Bm, Bbᵀ·D·Bb
		blocks := []struct {
			r, c   *[3][9]float64
			mid    *[3][3]float64
			ri, ci [9]int
		}{{&e.bm[p], &e.bm[p], &a, membraneDOF, membraneDOF}, {&e.bm[p], &e.bb[p], &b, membraneDOF, plateDOF},
			{&e.bb[p], &e.bm[p], &b, plateDOF, membraneDOF}, {&e.bb[p], &e.bb[p], &d, plateDOF, plateDOF}}
		for _, bl := range blocks {
			for i := range 9 {
				var row [3]float64
				for x := range 3 {
					for y := range 3 {
						row[y] += bl.r[x][i] * bl.mid[x][y]
					}
				}
				for j := range 9 {
					v := row[0]*bl.c[0][j] + row[1]*bl.c[1][j] + row[2]*bl.c[2][j]
					k[bl.ri[i]*18+bl.ci[j]] += area / 3 * v
				}
			}
		}
	}
	for i := range 9 {
		for j := range 9 {
			f[plateDOF[i]] += e.ks[i][j] * up[j]
			if k != nil {
				k[plateDOF[i]*18+plateDOF[j]] += e.ks[i][j]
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
	e.state = e.trial
	e.flowing = e.yielded
	for p := range 3 {
		for q := range 7 {
			e.ever[p][q] = e.ever[p][q] || e.yielded[p][q]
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

// faceAt are the stresses of a face (−1 bottom, 0 middle, +1 top) of the last evaluation at the point z.
func (e *shellJ2) faceAt(z [3]float64, side float64) (x, y, xy float64) {
	f := int(side) + 1
	v := atPoint([3][]float64{e.faces[0][f][:], e.faces[1][f][:], e.faces[2][f][:]}, z)
	return v[0], v[1], v[2]
}

// plasticStrain is the largest equivalent plastic strain through the thickness at each of its points.
func (e *shellJ2) plasticStrain() (out [3]float64) {
	for p := range 3 {
		for q := range 7 {
			out[p] = math.Max(out[p], e.state[p][q].alpha)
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
		return e.faceAt(shellPoints[i], side)
	}
	return el.faceStress(r, side)
}
