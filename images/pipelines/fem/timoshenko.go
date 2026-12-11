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
