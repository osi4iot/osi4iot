package fem

// J2 plasticity of the continuum (von Mises): "plasticity" in properties makes the 2D elements (plane stress and
// strain) and the 3D continuum (solid3.go) elastoplastic in the static analysis, with linear isotropic and kinematic hardening (Prager).
// The return is radial (Wilkins; J. C. Simo and T. J. R. Hughes, Computational Inelasticity, §3.3), the tangent the
// consistent one (Simo and Taylor, CMAME 48, 1985). Plane stress takes the three-dimensional return with εzz the
// unknown that makes σzz = 0 (Newton at the point), and the tangent condensed. With geometry nonlinear the law acts
// on the logarithmic strain, for strains of any size (j2_finite.go).

import (
	"fmt"
	"math"
)

// j2Spec is what properties give of the plasticity of an element.
type j2Spec struct {
	fy        float64 // the yield strength (NaN: the material's)
	hardening float64 // H, the slope of the stress against the plastic strain in tension
	kinematic float64 // the part of H that is kinematic, from 0 to 1
}

// j2Law is the law of an element: its elasticity and its hardening.
type j2Law struct {
	K, G, fy, H, Hk float64
	finite          bool // geometry nonlinear: of the logarithmic strain (j2_finite.go)
}

// j2State is the state of a point: the plastic strain (engineering shears), the equivalent plastic strain and the
// back stress (deviatoric).
type j2State struct {
	ep    [6]float64
	alpha float64
	beta  [6]float64
	ezz   float64 // plane stress: the total strain across the thickness
}

func (m *Model) readPlasticity(c *object) (*j2Spec, bool) {
	if !c.has("plasticity") {
		return nil, false
	}
	c.used["plasticity"] = true
	sp := &j2Spec{fy: math.NaN()}
	if b, ok := c.get("plasticity").(bool); ok {
		if !b {
			return nil, false
		}
		return sp, true
	}
	o := newObject(c.at("plasticity"), c.get("plasticity"), c.e)
	if o.m == nil {
		return nil, false
	}
	if o.has("fy") {
		sp.fy = positive(o, "fy")
	}
	sp.hardening = o.numOr("hardening", 0)
	sp.kinematic = o.numOr("kinematic", 0)
	if sp.hardening < 0 {
		o.fail("hardening", "must not be negative")
	}
	if sp.kinematic < 0 || sp.kinematic > 1 {
		o.fail("kinematic", "is the part of the hardening that is kinematic, from 0 to 1")
	}
	o.done()
	return sp, true
}

// settleJ2 checks the plasticity of the elements and makes their laws.
func (m *Model) settleJ2(e *errorList) {
	if m.coupled && !m.structural() { // the thermal side of a thermomechanical model
		return
	}
	for k, el := range m.elems {
		sp := el.j2spec
		if sp == nil {
			continue
		}
		path := fmt.Sprintf("elements[%d]", k)
		if el.typ.kind != kindSolid && el.typ.kind != kindShell || m.Problem != "structural" {
			e.add(path, "%s has plasticity: it is for the 2D and 3D continuum and shells of a structural problem (frames: plasticHinges)", el.typ.name)
			return
		}
		if el.typ.kind == kindShell { // the laws of its plies, in settleShells (shell_plastic.go)
			el.j2 = &j2Law{}
			m.plastic = true
			continue
		}
		fy := sp.fy
		if math.IsNaN(fy) {
			fy = el.mat.fy
		}
		if math.IsNaN(fy) {
			e.add(path, "its plasticity needs fy (in plasticity or in the material)")
			return
		}
		E, nu := el.mat.E, el.mat.Nu
		el.j2 = &j2Law{K: E / (3 * (1 - 2*nu)), G: E / (2 * (1 + nu)), fy: fy, H: (1 - sp.kinematic) * sp.hardening, Hk: sp.kinematic * sp.hardening, finite: m.geo.on}
		m.plastic = true
	}
}

// update gives the stress and the tangent (zero without tangent, at finite strains) for the strain eps less the free
// thermal one heat: the small strain, or Green's and the second Piola–Kirchhoff stress where the law is of finite strains.
func (l *j2Law) update(eps [6]float64, heat float64, st j2State, tangent bool) (sig [6]float64, c [6][6]float64, next j2State, yielded bool) {
	if l.finite {
		return l.finiteUpdate(eps, heat, st, tangent)
	}
	for i := range 3 {
		eps[i] -= heat
	}
	return l.radial(eps, st)
}

// radial gives the stress (Voigt: xx, yy, zz, xy, yz, xz) and the consistent tangent for the total strain eps
// (engineering shears) from the state st of the last step reached, and the state after it.
func (l *j2Law) radial(eps [6]float64, st j2State) (sig [6]float64, c [6][6]float64, next j2State, yielded bool) {
	next = st
	var ee [6]float64
	for i := range 6 {
		ee[i] = eps[i] - st.ep[i]
	}
	tr := ee[0] + ee[1] + ee[2]
	// the deviatoric trial stress as a tensor in Voigt (shears σij), and ξ = s − β
	var s, xi [6]float64
	for i := range 3 {
		s[i] = 2 * l.G * (ee[i] - tr/3)
		s[i+3] = l.G * ee[i+3]
	}
	norm := 0.0
	for i := range 6 {
		xi[i] = s[i] - st.beta[i]
		w := 1.0
		if i >= 3 {
			w = 2
		}
		norm += w * xi[i] * xi[i]
	}
	norm = math.Sqrt(norm)
	f := norm - math.Sqrt(2.0/3)*(l.fy+l.H*st.alpha)
	for i := range 3 {
		for j := range 3 {
			c[i][j] = l.K - 2*l.G/3
		}
		c[i][i] = l.K + 4*l.G/3
		c[i+3][i+3] = l.G
	}
	if f <= 1e-12*l.fy {
		for i := range 3 {
			sig[i] = l.K*tr + s[i]
			sig[i+3] = s[i+3]
		}
		return sig, c, next, false
	}
	dg := f / (2*l.G + 2.0/3*(l.H+l.Hk))
	var n [6]float64
	for i := range 6 {
		n[i] = xi[i] / norm
	}
	for i := range 6 {
		s[i] -= 2 * l.G * dg * n[i]
		w := 1.0
		if i >= 3 {
			w = 2 // engineering shear of the plastic strain
		}
		next.ep[i] += w * dg * n[i]
		next.beta[i] += 2.0 / 3 * l.Hk * dg * n[i]
	}
	next.alpha += math.Sqrt(2.0/3) * dg
	for i := range 3 {
		sig[i] = l.K*tr + s[i]
		sig[i+3] = s[i+3]
	}
	theta := 1 - 2*l.G*dg/norm
	// a trace of hardening in the tangent alone (10⁻⁶ of 3G): a perfectly plastic material at its limit is not singular
	thetaBar := 1/(1+(l.H+l.Hk+3e-6*l.G)/(3*l.G)) - (1 - theta)
	for i := range 6 {
		for j := range 6 {
			dev := 0.0
			switch {
			case i < 3 && j < 3:
				dev = -1.0 / 3
				if i == j {
					dev += 1
				}
				dev *= 2 * l.G
			case i == j:
				dev = l.G
			}
			c[i][j] = 0
			if i < 3 && j < 3 {
				c[i][j] = l.K
			}
			c[i][j] += theta*dev - 2*l.G*thetaBar*n[i]*n[j]
		}
	}
	return sig, c, next, true
}

// updateZZ is update with only ∂σzz/∂εzz of the tangent (the plane stress of a shell iterates on εzz with it, and the
// explicit method needs no more).
func (l *j2Law) updateZZ(eps [6]float64, st j2State) (sig [6]float64, c22 float64, next j2State, yielded bool) {
	next = st
	var ee [6]float64
	for i := range 6 {
		ee[i] = eps[i] - st.ep[i]
	}
	tr := ee[0] + ee[1] + ee[2]
	var s, xi [6]float64
	for i := range 3 {
		s[i] = 2 * l.G * (ee[i] - tr/3)
		s[i+3] = l.G * ee[i+3]
	}
	norm := 0.0
	for i := range 6 {
		xi[i] = s[i] - st.beta[i]
		w := 1.0
		if i >= 3 {
			w = 2
		}
		norm += w * xi[i] * xi[i]
	}
	norm = math.Sqrt(norm)
	f := norm - math.Sqrt(2.0/3)*(l.fy+l.H*st.alpha)
	if f <= 1e-12*l.fy {
		for i := range 3 {
			sig[i] = l.K*tr + s[i]
			sig[i+3] = s[i+3]
		}
		return sig, l.K + 4*l.G/3, next, false
	}
	dg := f / (2*l.G + 2.0/3*(l.H+l.Hk))
	var n [6]float64
	for i := range 6 {
		n[i] = xi[i] / norm
	}
	for i := range 6 {
		s[i] -= 2 * l.G * dg * n[i]
		w := 1.0
		if i >= 3 {
			w = 2
		}
		next.ep[i] += w * dg * n[i]
		next.beta[i] += 2.0 / 3 * l.Hk * dg * n[i]
	}
	next.alpha += math.Sqrt(2.0/3) * dg
	for i := range 3 {
		sig[i] = l.K*tr + s[i]
		sig[i+3] = s[i+3]
	}
	theta := 1 - 2*l.G*dg/norm
	thetaBar := 1/(1+(l.H+l.Hk+3e-6*l.G)/(3*l.G)) - (1 - theta)
	return sig, l.K + theta*4*l.G/3 - 2*l.G*thetaBar*n[2]*n[2], next, true
}

// voigt2Of3 are the places of the plane components (xx, yy, xy) in the three-dimensional Voigt order.
var voigt2Of3 = [3]int{0, 1, 3}

// plane gives the stress and tangent of a point of the 2D continuum (xx, yy, xy) for its in-plane strain and α·ΔT:
// in plane strain εzz = 0; in plane stress εzz makes σzz = 0. sz is σzz.
func (l *j2Law) plane(e2 [3]float64, a float64, planeStrain bool, st j2State) (sig [3]float64, c [3][3]float64, sz float64, next j2State, yielded bool) {
	var eps [6]float64
	for i, v := range voigt2Of3 {
		eps[v] = e2[i]
	}
	var s3 [6]float64
	var c3 [6][6]float64
	if planeStrain {
		s3, c3, next, yielded = l.update(eps, a, st, true)
	} else {
		ezz := st.ezz
		for it := range 50 {
			eps[2] = ezz
			s3, c3, next, yielded = l.update(eps, a, st, true)
			if math.Abs(s3[2]) <= 1e-13*(math.Abs(s3[0])+math.Abs(s3[1])+math.Abs(s3[3])+l.fy) || it == 49 {
				break
			}
			to := ezz - s3[2]/c3[2][2]
			if l.finite { // (1 + 2·εzz is the square of the stretch)
				to = math.Max(to, (0.25*(1+2*ezz)-1)/2)
			}
			ezz = to
		}
		next.ezz = ezz
		for i := range 6 { // condensed: σzz stays 0
			for j := range 6 {
				if i != 2 && j != 2 {
					c3[i][j] -= c3[i][2] * c3[2][j] / c3[2][2]
				}
			}
		}
	}
	for i, vi := range voigt2Of3 {
		sig[i] = s3[vi]
		for j, vj := range voigt2Of3 {
			c[i][j] = c3[vi][vj]
		}
	}
	return sig, c, s3[2], next, yielded
}

// j2Of is the elastoplastic element of el, or nil.
func (s *system) j2Of(el *element) *geoSolid {
	if len(s.j2) == 0 {
		return nil
	}
	if len(s.j2By) != len(s.j2) {
		s.j2By = map[*element]*geoSolid{}
		for _, e := range s.j2 {
			s.j2By[e.el] = e
		}
	}
	return s.j2By[el]
}

// linearJ2 makes the elastoplastic elements of the plastic analysis with geometry linear: their pieces keep their
// loads, less those of their thermal strain, and lose their stiffness (their forces are the law's).
func (s *system) linearJ2() {
	m := s.m
	planeStrain := m.planeType == "planeStrain"
	zero := make([]float64, len(s.u))
	for k, el := range m.elems {
		if el.j2 != nil && el.typ.kind == kindShell { // its piece keeps its loads less its thermal ones, its forces the law's
			_, _, fth := m.shellMatrices(el)
			piece := s.byElem[k]
			ax := el.shell.axes
			for i := range 18 {
				for a := range 3 {
					piece.f[i] -= ax[a][i%3] * fth[i-i%3+a]
				}
			}
			clear(piece.k)
			s.j2s = append(s.j2s, m.newShellJ2(el))
			continue
		}
		if el.j2 == nil || el.typ.kind != kindSolid {
			continue
		}
		e := m.newSolid(el)
		e.linear = true
		law := e.law
		e.law = nil
		fth := e.eval(zero, 1, nil, planeStrain)
		e.law = law
		piece := s.byElem[k]
		at := map[int]int{}
		for i, d := range piece.dofs {
			at[d] = i
		}
		for i, d := range e.dofs {
			piece.f[at[d]] += fth[i]
		}
		clear(piece.k)
		s.j2 = append(s.j2, e)
	}
}

// j2Evaluate adds the internal forces of the elastoplastic elements of geometry linear to fint.
func (s *system) j2Evaluate(u []float64, lam float64, fint []float64) {
	planeStrain := s.m.planeType == "planeStrain"
	for _, e := range s.j2 {
		for i, f := range e.eval(u, lam, nil, planeStrain) {
			fint[e.dofs[i]] += f
		}
	}
	for _, e := range s.j2s {
		for i, f := range e.eval(u, lam, nil) {
			fint[e.dofs[i]] += f
		}
	}
}

// j2Tangent adds their tangents.
func (s *system) j2Tangent(u []float64, lam float64, add func(dofs []int, kk func(i, j int) float64)) {
	planeStrain := s.m.planeType == "planeStrain"
	for _, e := range s.j2 {
		n := len(e.dofs)
		k := make([]float64, n*n)
		e.eval(u, lam, k, planeStrain)
		add(e.dofs, func(i, j int) float64 { return k[i*n+j] })
	}
	for _, e := range s.j2s {
		k := make([]float64, 18*18)
		e.eval(u, lam, k)
		add(e.dofs, func(i, j int) float64 { return k[i*18+j] })
	}
}

// j2Results adds the equivalent plastic strain of the continuum to the result (gauss and nodes.plasticStrain) and
// counts its points.
func (s *system) j2Results(r *Result, ps *PlasticSummary) {
	if len(s.j2) == 0 && len(s.j2s) == 0 {
		return
	}
	m := s.m
	gauss := make([][]float64, len(m.elems))
	nodal := make([]float64, len(m.Nodes))
	count := make([]float64, len(m.Nodes))
	extra := map[*elemType][][]float64{}
	for k, el := range m.elems {
		if sh := s.shellJ2Of(el); sh != nil { // the largest through the thickness at its three points (shell_plastic.go)
			ps3 := sh.plasticStrain()
			gauss[k] = ps3[:]
			for p := range 3 {
				for q := range sh.ever[p] {
					ps.Points++
					if sh.ever[p][q] {
						ps.YieldedPoints++
					}
					if sh.flowing[p][q] {
						ps.YieldingPoints++
					}
				}
				ps.MaxPlasticStrain = math.Max(ps.MaxPlasticStrain, ps3[p])
			}
			for i, node := range el.nodes {
				count[node]++
				nodal[node] += atPoint([3][]float64{ps3[0:1], ps3[1:2], ps3[2:3]}, shellPoints[i])[0]
			}
			continue
		}
		if el.typ.kind != kindSolid {
			continue
		}
		e := s.j2Of(el)
		n := len(el.typ.stiffnessPoints())
		gauss[k] = make([]float64, n)
		if e != nil {
			for q := range e.pts {
				gauss[k][q] = e.state[q].alpha
				ps.Points++
				if e.ever[q] {
					ps.YieldedPoints++
				}
				if e.flowing[q] {
					ps.YieldingPoints++
				}
				ps.MaxPlasticStrain = math.Max(ps.MaxPlasticStrain, e.state[q].alpha)
			}
		}
		if extra[el.typ] == nil {
			extra[el.typ] = el.typ.extrapolation()
		}
		for i, node := range el.nodes {
			count[node]++
			for g, w := range extra[el.typ][i] {
				if g < n {
					nodal[node] += w * gauss[k][g]
				}
			}
		}
	}
	for i, c := range count {
		if c > 0 {
			nodal[i] = math.Max(0, nodal[i]/c)
		}
	}
	if r.Gauss == nil {
		r.Gauss = map[string][][]float64{}
	}
	r.Gauss["plasticStrain"], r.Nodes["plasticStrain"] = gauss, nodal
	for i, v := range nodal {
		if count[i] > 0 {
			node := i
			r.peak("plasticStrain", v, Peak{Node: &node})
		}
	}
}
