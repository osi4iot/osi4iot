package fem

import (
	"fmt"
	"math"
)

// Orthotropic and layered shells, and their transverse shear (fem/FORMAT.md §4.4b).
//
// The law of a shell is that of the classical lamination theory (R. M. Jones, *Mechanics of Composite Materials*,
// ch. 4): each ply of thickness from z0 to z1 has the reduced stiffness Q of its material in its axes (1 along the
// fibres), turned by its angle θ from the local x of the element to Q̄ = Tᵀ·Q·T, and
//
//	A = Σ Q̄·(z1 − z0),  B = Σ Q̄·(z1² − z0²)/2,  D = Σ Q̄·(z1³ − z0³)/3
//
// give N = A·ε + B·κ, M = B·ε + D·κ. The transverse shear stiffness is H = 5/6·Σ G·(z1 − z0), G the 2 × 2 tensor of
// G13 and G23 turned by θ (the 5/6 of a homogeneous plate taken for the laminate too). An isotropic shell of one
// material is one ply: A = E·t/(1 − ν²)…, D = E·t³/(12(1 − ν²))…, as before.
//
// With shear deformation (analysis.shearDeformation) the plate is the DKMT of I. Katili, "A new discrete
// Kirchhoff–Mindlin element based on Mindlin–Reissner plate theory and assumed shear strain fields — part I", IJNME 36
// (1993) 1859–1883: the DKT with the increment of the rotation along each side divided by 1 + φ, φ = 12·D/(H·L²) (D
// and H those of the side's direction, L its length), the shear along each side γ = −2/3·φ·Δβ, and the shear
// strain energy of the field of the three shears (constant tangential components along the sides: the lowest
// Nédélec field). φ → 0 gives the DKT: thin shells are unchanged.

// ply is a layer of a shell: its material, its place across the thickness (z from the middle surface, +z the
// normal), its angle and its stiffness in the local axes.
type ply struct {
	mat    *Material
	z0, z1 float64
	angle  float64       // degrees, from the local x of the element to the direction 1 of the material
	q      [3][3]float64 // Q̄, in the local axes (engineering shear strain)
	tsig   [3][3]float64 // the stresses in the local axes to those in the axes of the material (σ1, σ2, τ12)
	alpha  [3]float64    // the thermal strains of 1 degree in the local axes
}

// shellLaw is the law of a shell through its thickness.
type shellLaw struct {
	a, b, d [3][3]float64
	h       [2][2]float64 // transverse shear stiffness (5/6 included)
	plies   []ply
	t       float64
	rhoI    float64 // the rotary inertia per area: Σρ·(z1³ − z0³)/3
	plain   bool    // one isotropic material: the stresses are those of N and M
	thick   bool    // the transverse shear deformation is taken (DKMT)
	abdInv  [6][6]float64
}

// layerSpec is a layer of a section as given.
type layerSpec struct {
	mat      string
	t, angle float64
	matOf    *Material
}

// readLayers reads the layers of a section: [{material, t, angle}], from the bottom (−z) to the top.
func readLayers(c *object, s *Section) {
	s.angle = c.numOr("angle", 0)
	if !c.has("layers") {
		return
	}
	if c.has("t") {
		c.fail("t", "is the sum of the layers: give one or the other")
	}
	total := 0.0
	c.objects("layers", func(l *object) {
		spec := layerSpec{mat: l.str("material"), t: positive(l, "t"), angle: l.numOr("angle", 0)}
		if spec.mat == "" {
			l.fail("material", "is required")
		}
		if math.IsNaN(spec.t) {
			l.fail("t", "is required")
		}
		total += spec.t
		s.layers = append(s.layers, spec)
	})
	if len(s.layers) == 0 {
		c.fail("layers", "must have at least one layer")
		return
	}
	if c.has("angle") {
		c.fail("angle", "goes in each layer")
	}
	s.T = total
}

// resolveLayers finds the materials of the layered sections; a layered section without a material of its own gets
// one of the mean density (for its weight and mass) and the stiffness of its first layer (for what needs an E).
func resolveLayers(o *object, mats map[string]*Material, secs map[string]*Section) {
	for name, s := range secs {
		if len(s.layers) == 0 {
			continue
		}
		mass := 0.0
		for i, l := range s.layers {
			mat := mats[l.mat]
			if mat == nil {
				o.e.add(fmt.Sprintf("%s.sections.%s.layers[%d].material", o.path, name, i), "there is no material %q", l.mat)
				s.layers = nil
				break
			}
			s.layers[i].matOf = mat
			if !math.IsNaN(mat.Rho) {
				mass += mat.Rho * l.t
			}
		}
		if s.layers == nil {
			continue
		}
		mean := *mats[s.layers[0].mat]
		mean.Rho = mass / s.T
		s.mean = &mean
	}
}

// isOrtho tells whether a material is orthotropic (it has E2).
func (mat *Material) isOrtho() bool { return mat.E2 > 0 }

// reduced is Q of a material in its own axes, and its shear moduli G13, G23.
func (mat *Material) reduced() (q [3][3]float64, g13, g23 float64) {
	if !mat.isOrtho() {
		return planeStress(mat.E, mat.Nu), mat.G, mat.G
	}
	e1, e2, n12, g12 := mat.E, mat.E2, mat.Nu, mat.G
	n21 := n12 * e2 / e1
	d := 1 - n12*n21
	q = [3][3]float64{{e1 / d, n12 * e2 / d, 0}, {n12 * e2 / d, e2 / d, 0}, {0, 0, g12}}
	g13, g23 = mat.G13, mat.G23
	if !(g13 > 0) {
		g13 = g12
	}
	if !(g23 > 0) {
		g23 = g12
	}
	return q, g13, g23
}

func newPly(mat *Material, z0, z1, angle float64) ply {
	p := ply{mat: mat, z0: z0, z1: z1, angle: angle}
	q, _, _ := mat.reduced()
	c, s := math.Cos(angle*math.Pi/180), math.Sin(angle*math.Pi/180)
	// the strains in the local axes to those of the material (engineering shear)
	te := [3][3]float64{{c * c, s * s, c * s}, {s * s, c * c, -c * s}, {-2 * c * s, 2 * c * s, c*c - s*s}}
	p.tsig = [3][3]float64{{c * c, s * s, 2 * c * s}, {s * s, c * c, -2 * c * s}, {-c * s, c * s, c*c - s*s}}
	for i := range 3 {
		for j := range 3 {
			for k := range 3 {
				for l := range 3 {
					p.q[i][j] += te[k][i] * q[k][l] * te[l][j]
				}
			}
		}
	}
	a1, a2 := mat.Alpha, mat.Alpha
	if mat.Alpha2 > 0 {
		a2 = mat.Alpha2
	}
	if math.IsNaN(a1) {
		a1, a2 = 0, 0
	}
	p.alpha = [3]float64{c*c*a1 + s*s*a2, s*s*a1 + c*c*a2, 2 * c * s * (a1 - a2)}
	return p
}

// newShellLaw is the law of a shell of the material and section given.
func newShellLaw(mat *Material, sec *Section) *shellLaw {
	law := &shellLaw{t: sec.T}
	if len(sec.layers) == 0 {
		law.plies = []ply{newPly(mat, -sec.T/2, sec.T/2, sec.angle)}
		law.plain = !mat.isOrtho()
	} else {
		// a section of layers is not plain even if they are all alike: its stresses go by the plies
		law.plain = false
		z := -sec.T / 2
		for _, l := range sec.layers {
			law.plies = append(law.plies, newPly(l.matOf, z, z+l.t, l.angle))
			z += l.t
		}
	}
	for _, p := range law.plies {
		h := [3]float64{p.z1 - p.z0, (p.z1*p.z1 - p.z0*p.z0) / 2, (p.z1*p.z1*p.z1 - p.z0*p.z0*p.z0) / 3}
		for i := range 3 {
			for j := range 3 {
				law.a[i][j] += p.q[i][j] * h[0]
				law.b[i][j] += p.q[i][j] * h[1]
				law.d[i][j] += p.q[i][j] * h[2]
			}
		}
		_, g13, g23 := p.mat.reduced()
		c, s := math.Cos(p.angle*math.Pi/180), math.Sin(p.angle*math.Pi/180)
		// G in the local axes: R·diag(G13, G23)·Rᵀ
		g := [2][2]float64{{c*c*g13 + s*s*g23, c * s * (g13 - g23)}, {c * s * (g13 - g23), s*s*g13 + c*c*g23}}
		for i := range 2 {
			for j := range 2 {
				law.h[i][j] += g[i][j] * shearWeight(p.z0, p.z1, sec.T)
			}
		}
		if rho := p.mat.Rho; !math.IsNaN(rho) {
			law.rhoI += rho * h[2]
		}
	}
	abd := make([][]float64, 6)
	for i := range 6 {
		abd[i] = make([]float64, 6)
		for j := range 6 {
			switch {
			case i < 3 && j < 3:
				abd[i][j] = law.a[i][j]
			case i >= 3 && j >= 3:
				abd[i][j] = law.d[i-3][j-3]
			case i < 3:
				abd[i][j] = law.b[i][j-3]
			default:
				abd[i][j] = law.b[i-3][j]
			}
		}
	}
	inv := invertSmall(abd)
	for i := range 6 {
		copy(law.abdInv[i][:], inv[i])
	}
	return law
}

// thermalAt is the change of temperature at z: dT[0] at the middle, dT[2] across the thickness (top minus bottom).
func (law *shellLaw) thermalAt(dT [3]float64, z float64) float64 { return dT[0] + dT[2]*z/law.t }

// thermal are the resultants N0, M0 of the free thermal strains of the plies (what the shell would have to be given
// to keep them from straining).
func (law *shellLaw) thermal(dT [3]float64) (n0, m0 [3]float64) {
	if dT == [3]float64{} {
		return n0, m0
	}
	for _, p := range law.plies {
		// ∫ ΔT dz and ∫ ΔT·z dz over the ply
		h1 := dT[0]*(p.z1-p.z0) + dT[2]/law.t*(p.z1*p.z1-p.z0*p.z0)/2
		h2 := dT[0]*(p.z1*p.z1-p.z0*p.z0)/2 + dT[2]/law.t*(p.z1*p.z1*p.z1-p.z0*p.z0*p.z0)/3
		for i := range 3 {
			qa := 0.0
			for j := range 3 {
				qa += p.q[i][j] * p.alpha[j]
			}
			n0[i] += qa * h1
			m0[i] += qa * h2
		}
	}
	return n0, m0
}

// strains are the middle surface strains and curvatures of the resultants r (Nx, Ny, Nxy, Mx, My, Mxy).
func (law *shellLaw) strains(r [6]float64, dT [3]float64) (e, k [3]float64) {
	n0, m0 := law.thermal(dT)
	full := [6]float64{r[0] + n0[0], r[1] + n0[1], r[2] + n0[2], r[3] + m0[0], r[4] + m0[1], r[5] + m0[2]}
	for i := range 3 {
		for j := range 6 {
			e[i] += law.abdInv[i][j] * full[j]
			k[i] += law.abdInv[3+i][j] * full[j]
		}
	}
	return e, k
}

// stressAt are the stresses in the local axes at z, of the ply p.
func (law *shellLaw) stressAt(p *ply, e, k [3]float64, dT [3]float64, z float64) (s [3]float64) {
	th := law.thermalAt(dT, z)
	for i := range 3 {
		for j := range 3 {
			s[i] += p.q[i][j] * (e[j] + z*k[j] - p.alpha[j]*th)
		}
	}
	return s
}

// plyAt is the ply at z; at an interface, the one above.
func (law *shellLaw) plyAt(z float64) *ply {
	for i := range law.plies {
		if z < law.plies[i].z1 || i == len(law.plies)-1 {
			return &law.plies[i]
		}
	}
	return nil
}

// faceStress are the stresses of a face of an element (+1 top, 0 middle, −1 bottom) from its resultants.
func (el *element) faceStress(r [6]float64, side float64) (x, y, xy float64) {
	law := el.law
	if law == nil || law.plain {
		return face(r, el.sec.T, side)
	}
	e, k := law.strains(r, el.loads.dT)
	z := side * law.t / 2
	s := law.stressAt(law.plyAt(z), e, k, el.loads.dT, z)
	return s[0], s[1], s[2]
}

// PlyStress are the stresses of a ply at the centroid of an element, in the axes of its material, at its bottom
// and top, and its Tsai–Wu index (with the strengths of its material).
type PlyStress struct {
	Layer  int        `json:"layer"`
	Bottom [3]float64 `json:"bottom"` // σ1, σ2, τ12
	Top    [3]float64 `json:"top"`
	Index  *float64   `json:"tsaiWu,omitempty"`
}

// plies are the stresses of the plies of a layered or orthotropic shell.
func (el *element) plies(r [6]float64) []PlyStress {
	law := el.law
	if law == nil || law.plain {
		return nil
	}
	e, k := law.strains(r, el.loads.dT)
	out := make([]PlyStress, len(law.plies))
	for i := range law.plies {
		p := &law.plies[i]
		ps := PlyStress{Layer: i}
		worst := math.Inf(-1)
		for side, z := range []float64{p.z0, p.z1} {
			s := law.stressAt(p, e, k, el.loads.dT, z)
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

// tsaiWu is the index of S. W. Tsai and E. M. Wu (1971) of the stresses in the axes of the material (1 at failure),
// with F12 = −½·√(F11·F22); false without its strengths.
func (mat *Material) tsaiWu(s [3]float64) (float64, bool) {
	if !(mat.Xt > 0 && mat.Xc > 0 && mat.Yt > 0 && mat.Yc > 0 && mat.S12 > 0) {
		return 0, false
	}
	f1, f2 := 1/mat.Xt-1/mat.Xc, 1/mat.Yt-1/mat.Yc
	f11, f22, f66 := 1/(mat.Xt*mat.Xc), 1/(mat.Yt*mat.Yc), 1/(mat.S12*mat.S12)
	f12 := -0.5 * math.Sqrt(f11*f22)
	return f1*s[0] + f2*s[1] + f11*s[0]*s[0] + f22*s[1]*s[1] + f66*s[2]*s[2] + 2*f12*s[0]*s[1], true
}

// shearWeight is ∫f² dz from z0 to z1 for f = 5/4·(1 − 4z²/t²), the parabola of the transverse shear (5/6·t over the
// whole thickness).
func shearWeight(z0, z1, t float64) float64 {
	F := func(z float64) float64 {
		s := z / t
		return t * (s - 8.0/3*s*s*s + 16.0/5*s*s*s*s*s)
	}
	return 25.0 / 16 * (F(z1) - F(z0))
}

// sideStiffness are the bending stiffness D and the shear stiffness H of the direction (c, n) in the plane.
func (law *shellLaw) sideStiffness(c, n float64) (d, h float64) {
	e := [3]float64{c * c, n * n, 2 * c * n}
	for i := range 3 {
		for j := range 3 {
			d += e[i] * law.d[i][j] * e[j]
		}
	}
	s := [2]float64{c, n}
	for i := range 2 {
		for j := range 2 {
			h += s[i] * law.h[i][j] * s[j]
		}
	}
	return d, h
}

// settleShells gives each shell the law of its section, and tells it whether to take its shear deformation.
func (m *Model) settleShells(e *errorList) {
	for k, el := range m.elems {
		if el.typ.kind != kindShell || !m.structural() {
			continue
		}
		law := newShellLaw(el.mat, el.sec)
		law.thick = m.shear
		if law.thick {
			for _, p := range law.plies {
				if !(p.mat.G > 0) {
					e.add(fmt.Sprintf("elements[%d]", k), "its shear deformation needs the shear modulus of its material")
					break
				}
			}
		}
		if el.j2spec != nil {
			if _, msg := shellPlyLaws(el, law); msg != "" {
				e.add(fmt.Sprintf("elements[%d]", k), "%s", msg)
			}
		}
		el.law = law
	}
}

// membraneHigher is the factor of the higher order strains of the membrane at the three points of the plate that
// gives its stiffness (1.5·√β0, with Felippa's β0 of the Poisson's ratio a12/√(a11·a22)): the strains with which
// the membrane couples with the plate (B) and with which it yields.
func membraneHigher(a [3][3]float64) float64 {
	nu := a[0][1] / math.Sqrt(a[0][0]*a[1][1])
	return 1.5 * math.Sqrt(math.Max((1-4*nu*nu)/2, 0.01))
}

// checkOrtho refuses orthotropic materials and layers where they do not apply.
func (m *Model) checkOrtho(e *errorList, path string, el *element) {
	if el.typ.kind == kindShell && m.structural() {
		for i, l := range el.sec.layers {
			if mat := l.matOf; mat != nil && mat.isOrtho() && mat.Nu*mat.Nu >= mat.E/mat.E2 {
				e.add(path, "the material of layer %d: nu² must be smaller than E/E2", i)
			}
		}
		if el.mat.isOrtho() && el.mat.Nu*el.mat.Nu >= el.mat.E/el.mat.E2 {
			e.add(path, "material %s: nu² must be smaller than E/E2", el.matName)
		}
		return
	}
	if el.mat.isOrtho() {
		e.add(path, "an orthotropic material (E2) applies to structural shells (SHELL3D)")
	}
	if len(el.sec.layers) > 0 {
		e.add(path, "layers apply to structural shells (SHELL3D)")
	}
}

// shearAt is the transverse shear strain (γxz, γyz) of the DKMT at the point z (area coordinates), of the shears of
// its sides: Σ γs·Ls·(λi·∇λj − λj·∇λi), the field whose tangential component along each side is its γs.
func (p *dkt) shearAt(z [3]float64) (g [2][9]float64) {
	a2 := 2 * p.area
	var grad [3][2]float64
	for i := range 3 {
		j, k := (i+1)%3, (i+2)%3
		grad[i] = [2]float64{(p.y[j] - p.y[k]) / a2, (p.x[k] - p.x[j]) / a2}
	}
	for s := range 3 {
		i, j := s, (s+1)%3
		w := [2]float64{z[i]*grad[j][0] - z[j]*grad[i][0], z[i]*grad[j][1] - z[j]*grad[i][1]}
		for c := range 2 {
			for d := range 9 {
				g[c][d] += p.shear[s][d] * p.side[s] * w[c]
			}
		}
	}
	return g
}
