package fem

import "fmt"

// Shear deformation of frames (fem/FORMAT.md §4.1b, Timoshenko): the section turns by θ and the axis by v' = θ − V/(G·Av)
// (Av the shear area). The stiffness of each sub-element is that of the Timoshenko beam (J. S. Przemieniecki,
// *Theory of Matrix Structural Analysis*, §5.6): Φ = 12·EI/(G·Av·L²), 12EI/(L³(1+Φ)), 6EI/(L²(1+Φ)),
// (4+Φ)EI/(L(1+Φ)), (2−Φ)EI/(L(1+Φ)); the nodal equivalents of the loads along it, those of its exact shape functions
// (A. Kosmatka, 1995), which are its fixed-end forces; the fields along it add the shear strain to the slope. It is
// exact for the loads along the bar in every linear analysis; with geometry nonlinear the co-rotational elements take
// it in their local stiffness. The mass and the geometric stiffness stay those of the Euler–Bernoulli beam.

// settleShear gives each frame that takes shear deformation its G·Av.
func (m *Model) settleShear(e *errorList) {
	for k, el := range m.elems {
		if el.typ.kind != kindFrame {
			continue
		}
		sec := el.sec
		given := !isNaN(sec.Avy) || !isNaN(sec.Avz)
		if !m.shear && !given {
			continue
		}
		av := [2]float64{sec.Avy, sec.Avz}
		from := [2]float64{sec.shapeAvy, sec.shapeAvz}
		names := [2]string{"Avy", "Avz"}
		for c := range el.typ.dim - 1 {
			if isNaN(av[c]) {
				av[c] = from[c]
			}
			if !(av[c] > 0) {
				e.add(fmt.Sprintf("elements[%d]", k), "its shear deformation needs the shear area %s of its section (or its shape: 5/6 of a rectangle, 0.9 of a circle, half of a tube)", names[c])
				continue
			}
			el.gav[c] = el.mat.G * av[c]
		}
	}
}

func isNaN(v float64) bool { return v != v }

// shearPhi is Φ = 12·EI/(G·Av·L²) of a sub-element, 0 without shear deformation.
func shearPhi(ei, gav, L float64) float64 {
	if gav == 0 {
		return 0
	}
	return 12 * ei / (gav * L * L)
}

// phi is Φ of the sub-element for bending in the local planes xy and xz.
func (s *subElement) phi(el *element) [2]float64 {
	return [2]float64{shearPhi(el.mat.E*el.sec.Iz, el.gav[0], s.L), shearPhi(el.mat.E*el.sec.Iy, el.gav[1], s.L)}
}

// timoShapes are the exact shape functions of the Timoshenko beam (A. Kosmatka, "An improved two-node finite
// element for stability and natural frequency of axial-loaded Timoshenko beams", Comput. Struct. 57 (1995) 141–149)
// at ξ = x/L for (v₁, θ₁, v₂, θ₂): the deflection w, its slope w′ and the rotation of the section θ. Φ = 0: Hermite's.
func timoShapes(xi, L, phi float64) (w, dw, th [4]float64) {
	d := 1 + phi
	x2, x3 := xi*xi, xi*xi*xi
	w = [4]float64{(2*x3 - 3*x2 - phi*xi + d) / d, L * (x3 - (2+phi/2)*x2 + (1+phi/2)*xi) / d,
		-(2*x3 - 3*x2 - phi*xi) / d, L * (x3 - (1-phi/2)*x2 - phi/2*xi) / d}
	dw = [4]float64{(6*x2 - 6*xi - phi) / (L * d), (3*x2 - (4+phi)*xi + 1 + phi/2) / d,
		-(6*x2 - 6*xi - phi) / (L * d), (3*x2 - (2-phi)*xi - phi/2) / d}
	th = [4]float64{6 * (x2 - xi) / (L * d), (3*x2 - (4+phi)*xi + d) / d, -6 * (x2 - xi) / (L * d), (3*x2 - (2-phi)*xi) / d}
	return w, dw, th
}

// gauss4 are the points and weights of Gauss on (0, 1): exact to the 7th degree.
var gauss4 = [4][2]float64{{0.0694318442029737, 0.1739274225687269}, {0.3300094782075719, 0.3260725774312731},
	{0.6699905217924281, 0.3260725774312731}, {0.9305681557970263, 0.1739274225687269}}

// timoMatrices are, for one plane of bending of a beam of length L, ∫w′ᵀw′ dx (times N, the geometric stiffness),
// ∫wᵀw dx (times ρA, the mass of the translation) and ∫θᵀθ dx (times ρI, the rotary inertia), with the exact shape
// functions: the consistent matrices of the Timoshenko beam (Φ = 0: those of Euler–Bernoulli, N/(30L)·[36, 3L, …]).
func timoMatrices(L, phi float64) (g, mw, mt [4][4]float64) {
	for _, q := range gauss4 {
		w, dw, th := timoShapes(q[0], L, phi)
		for i := range 4 {
			for j := range 4 {
				g[i][j] += q[1] * L * dw[i] * dw[j]
				mw[i][j] += q[1] * L * w[i] * w[j]
				mt[i][j] += q[1] * L * th[i] * th[j]
			}
		}
	}
	return g, mw, mt
}

// timoMass is what the mass of a Timoshenko sub-element needs for each plane of bending (xy, xz): whether it takes
// the shear deformation, its Φ and its rotary inertia ρ·I per length.
type timoMass struct {
	on     [2]bool
	phi    [2]float64
	rotary [2]float64
}

func (s *subElement) timoMass(el *element, rho float64) (t timoMass) {
	phi := s.phi(el)
	inertia := [2]float64{el.sec.Iz, el.sec.Iy}
	for c := range el.typ.dim - 1 {
		if el.gav[c] > 0 {
			t.on[c], t.phi[c] = true, phi[c]
			if rho > 0 && inertia[c] > 0 {
				t.rotary[c] = rho * inertia[c]
			}
		}
	}
	return t
}
