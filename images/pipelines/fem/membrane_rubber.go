package fem

import (
	"context"
	"math"
)

// Rubber: a membrane that stretches to several times its length (material "model": "neo-Hookean"). It is the
// incompressible neo-Hookean solid in plane stress, of energy per area W = μt/2·(tr C + 1/det C − 3), C = FᵀF, which
// gives S = μt·(I − C⁻¹/det C). At large stretches the last term goes and S = μt·I: the tension per width now is the
// same at every point and in every direction, as in a soap film, so that the air inside makes a sphere of any closed
// envelope, whatever its shape when it was cut.
//
// It wrinkles as the fabric does (tension field theory, Pipkin's relaxed energy): with c₁ ≥ c₂ the principal values of
// C, it carries tension both ways only if c₂ > 1/√c₁, the width that a strip stretched by c₁ takes by itself;
// narrower than that the rest is wrinkles, and it carries the tension of the strip, W = μt/2·(c₁ + 2/√c₁ − 3). With
// c₁ ≤ 1 it is slack. Both keep residualStiffness of the stiffness of the unstrained rubber (4μt) against what they
// lack in width, as an energy too, so that the forces do not jump between states.

// rubberPrincipal are the derivatives 2·∂W/∂c₁ and 2·∂W/∂c₂ of the relaxed energy (the principal stresses S₁ and S₂)
// and the state.
func rubberPrincipal(mu, c1, c2 float64) (s1, s2 float64, state int8) {
	k := 4 * mu * residualStiffness
	if c1 <= 1 {
		if c1 > 1-1e-10 && c2 > 1-1e-10 {
			return mu * (c1 - 1 + c1 + c2 - 2), mu * (c2 - 1 + c1 + c2 - 2), 0 // unstrained, to the rounding: taut
		}
		return k/2*(c1-1) + k/4*(c2-1), k/2*(c2-1) + k/4*(c1-1), 2
	}
	natural := 1 / math.Sqrt(c1)
	if c2 >= natural*(1-1e-12) {
		j2 := c1 * c2
		return mu * (1 - 1/(c1*j2)), mu * (1 - 1/(c2*j2)), 0
	}
	lack := c2 - natural
	return mu*(1-natural/c1) + k/4*lack*natural/c1, k / 2 * lack, 1
}

// stressRubber is stressHint of a rubber.
func (x *memElem) stressRubber(E [3]float64) (S [3]float64, state int8, e1, th float64) {
	h, r := (E[0]+E[1])/2, math.Hypot((E[0]-E[1])/2, E[2]/2)
	e1 = h + r
	th = math.Atan2(E[2], E[0]-E[1]) / 2
	s1, s2, state := rubberPrincipal(x.nh, 1+2*(h+r), 1+2*(h-r))
	c, s := math.Cos(th), math.Sin(th)
	return [3]float64{s1*c*c + s2*s*s, s1*s*s + s2*c*c, (s1 - s2) * c * s}, state, e1, th
}

// rubberTangent is dS/dE of a taut rubber, μt/det C·2·(C⁻¹⊗C⁻¹ + C⁻¹⊙C⁻¹); ok false if it is wrinkled or slack.
func (x *memElem) rubberTangent(E [3]float64) (d [3][3]float64, ok bool) {
	_, state, _, _ := x.stressRubber(E)
	if state != 0 {
		return d, false
	}
	a, b, g := 1+2*E[0], 1+2*E[1], E[2]
	det := a*b - g*g
	ci := [2][2]float64{{b / det, -g / det}, {-g / det, a / det}}
	at := [3][2]int{{0, 0}, {1, 1}, {0, 1}}
	for p, ij := range at {
		for q, kl := range at {
			i, j, k, l := ij[0], ij[1], kl[0], kl[1]
			d[p][q] = 2 * x.nh / det * (ci[i][j]*ci[k][l] + (ci[i][k]*ci[j][l]+ci[i][l]*ci[j][k])/2)
		}
	}
	return d, true
}

// strainOf is the Green strain of a membrane in the shape now.
func (s *memState) strainOf(x *memElem) [3]float64 {
	var F [2]vec3
	for a, nd := range x.n {
		F[0] = F[0].add(s.x[nd].scale(x.g[a][0]))
		F[1] = F[1].add(s.x[nd].scale(x.g[a][1]))
	}
	return [3]float64{(F[0].dot(F[0]) - 1) / 2, (F[1].dot(F[1]) - 1) / 2, F[0].dot(F[1])}
}

// trueForces turns the second Piola–Kirchhoff forces of a rubber into the true ones, per width now, in the axes of
// the material turned with it: U·S·U/J, U = √C. Where it wrinkles the width is that of the rubber, wrinkles included.
func (x *memElem) trueForces(S, E [3]float64) [3]float64 {
	h, r := (E[0]+E[1])/2, math.Hypot((E[0]-E[1])/2, E[2]/2)
	th := math.Atan2(E[2], E[0]-E[1]) / 2
	c1, c2 := math.Max(1+2*(h+r), 1e-12), math.Max(1+2*(h-r), 1e-12)
	c, s := math.Cos(th), math.Sin(th)
	// S has the principal directions of C
	s1 := S[0]*c*c + S[1]*s*s + 2*S[2]*c*s
	s2 := S[0]*s*s + S[1]*c*c - 2*S[2]*c*s
	w := math.Sqrt(c2)
	if c1 > 1 {
		w = math.Max(w, math.Pow(c1, -0.25)) // the width of the strip
	}
	j := math.Sqrt(c1) * w
	s1, s2 = s1*c1/j, s2*c2/j
	return [3]float64{s1*c*c + s2*s*s, s1*s*s + s2*c*c, (s1 - s2) * c * s}
}

// holding gives the pressure of a chamber inflated to the volume want when it has v, and how fast it falls with v: a
// penalty around the pressure held, pHeld + κ·(want − v), that does not push beyond P more than it. With L² the area
// of its walls as cut and D their stiffness, κ = D/L⁴ is more than the pressure of a rubber balloon falls with its
// volume past its largest one, and P = 2·D/L a few times that largest pressure: much more crumples the envelope in the
// first step, from which Newton does not come back.
func (s *memState) holding(i int, want, v float64) (p, slope float64) {
	if s.hold == nil {
		s.hold = make([][2]float64, len(s.mm.chambers))
	}
	if s.hold[i][0] == 0 {
		stiff, area := 0.0, 0.0
		for _, k := range s.mm.chambers[i].elems {
			stiff = math.Max(stiff, s.mm.el[k].D[0][0])
			area += s.mm.el[k].A0
		}
		s.hold[i] = [2]float64{stiff / (area * area), 2 * stiff / math.Sqrt(area)}
	}
	kappa, most := s.hold[i][0], s.hold[i][1]
	x := kappa * (want - v) / most
	h := math.Sqrt(1 + x*x)
	return s.pHeld[i] + most*x/h, kappa / (h * h * h)
}

// holdVolume brings the chambers inflated to a volume, in equilibrium with their penalty, to the volume asked: the
// pressure held is moved to the one found, and the equilibrium found again (each time nearer).
func (s *memState) holdVolume(ctx context.Context, ns *nlSolver, p *memProblem, conv *Convergence) error {
	if !s.toVolume() {
		return nil
	}
	for range 50 {
		p.evaluate(1)
		off := 0.0
		for i, ch := range s.mm.chambers {
			if ch.byV {
				off = math.Max(off, math.Abs(s.wanted(i, true, p.to)-math.Abs(s.mm.volume(s.x, &s.mm.chambers[i])))/ch.V)
				s.pHeld[i] = s.p[i]
			}
		}
		if off < 1e-6 {
			return nil
		}
		if err := ns.newton(ctx, p, 1, conv); err != nil {
			return err
		}
	}
	return nil
}

// wanted is the volume asked of a chamber: the one it is inflated to, or a part of it while it is being inflated: the
// steps are equal in size (the cube root), so that they also show the envelope while it takes its shape.
func (s *memState) wanted(i int, inflating bool, lambda float64) float64 {
	if !inflating {
		return s.mm.chambers[i].V
	}
	from, to := math.Cbrt(s.vCut[i]), math.Cbrt(s.mm.chambers[i].V)
	return math.Pow(from+lambda*(to-from), 3)
}

// toVolume tells whether some chamber is inflated to a volume.
func (s *memState) toVolume() bool {
	for _, ch := range s.mm.chambers {
		if ch.byV {
			return true
		}
	}
	return false
}
