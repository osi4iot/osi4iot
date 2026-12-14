package fem

import (
	"fmt"
	"math"
)

// Bodies of revolution (fem/FORMAT.md §4.1): planeType "axisymmetric" takes the 2D continuum as the section of a body that
// turns about the axis y: x is the radius, y the axis. Their displacements are in the plane of the section, and the
// circles stretch by u/r: a fourth strain, the hoop one (εzz, with its stress σzz). Every integral is over the whole turn,
// 2π·r per unit of the section, so the nodal forces and the reactions are those of the whole circle, and the loads on the sides are
// per unit area.

func (m *Model) axisymmetric() bool { return m.planeType == "axisymmetric" }

// turn is the length of the circle of radius r in a body of revolution; 1 otherwise (the thickness multiplies it).
func (m *Model) turn(r float64) float64 {
	if m.axisymmetric() {
		return 2 * math.Pi * r
	}
	return 1
}

// turnAt is turn at the point of an element where its shape functions are n.
func (m *Model) turnAt(nodes []int, n []float64) float64 {
	if !m.axisymmetric() {
		return 1
	}
	r := 0.0
	for i, k := range nodes {
		r += n[i] * m.Nodes[k][0]
	}
	return 2 * math.Pi * r
}

// settleAxis checks a body of revolution and holds the radial displacement of the nodes on its axis.
func (m *Model) settleAxis(e *errorList) {
	if !m.axisymmetric() {
		return
	}
	if m.Dim != 2 {
		e.add("planeType", "axisymmetric is for the 2D continuum")
		return
	}
	for k, el := range m.elems {
		if el.typ.kind != kindSolid {
			e.add(fmt.Sprintf("elements[%d]", k), "%s cannot be in an axisymmetric model (the 2D continuum: TR03, TR06, QU04, QU08, QU09)", el.typ.name)
			return
		}
	}
	size := 0.0
	for _, x := range m.Nodes {
		size = math.Max(size, x[0])
	}
	m.axisReach = 1e-9 * size
	for n, x := range m.Nodes {
		if x[0] < -m.axisReach {
			e.add(fmt.Sprintf("nodes[%d]", n), "x is the radius of an axisymmetric model: it must not be negative")
			return
		}
		if x[0] > m.axisReach || !m.structural() {
			continue
		}
		if m.fixed == nil {
			m.fixed = map[int]map[int]float64{}
		}
		if m.fixed[n] == nil {
			m.fixed[n] = map[int]float64{}
		}
		if _, ok := m.fixed[n][0]; !ok && !m.supportAxes[n] {
			m.fixed[n][0] = 0
			if m.axisHeld == nil {
				m.axisHeld = map[int]bool{}
			}
			m.axisHeld[n] = true
		}
	}
}

// onAxis tells that a side lies on the axis of a body of revolution: no surface of the body.
func (m *Model) onAxis(nodes []int) bool {
	if !m.axisymmetric() {
		return false
	}
	for _, n := range nodes {
		if m.Nodes[n][0] > m.axisReach {
			return false
		}
	}
	return true
}

// stressNamesAxis are the results of a body of revolution at its points: zz is the hoop direction.
var stressNamesAxis = []string{"sxx", "syy", "sxy", "szz", "vonMises", "exx", "eyy", "gxy", "ezz"}

// axisOf3 are the places of the components of a body of revolution (xx, yy, xy, zz) in the three-dimensional order.
var axisOf3 = [4]int{0, 1, 3, 2}

// axis is update for a point of a body of revolution: its four components.
func (l *j2Law) axis(E [6]float64, heat float64, st j2State, tangent bool) (S [6]float64, c [6][6]float64, next j2State, yielded bool) {
	var e3 [6]float64
	for i, v := range axisOf3 {
		e3[v] = E[i]
	}
	s3, c3, next, yielded := l.update(e3, heat, st, tangent)
	for i, v := range axisOf3 {
		S[i] = s3[v]
		for j, w := range axisOf3 {
			c[i][j] = c3[v][w]
		}
	}
	return S, c, next, yielded
}

// readSpin reads {"spin": ω}: the centrifugal force ρ·ω²·r of a body that turns about its axis at ω (rad/s).
func (m *Model) readSpin(c *object, s *selector) {
	w, _ := c.num("spin")
	if !m.axisymmetric() {
		c.fail("spin", `is the speed (rad/s) of a body of revolution: it needs planeType "axisymmetric"`)
		return
	}
	if math.Abs(w) > math.Abs(m.spin) {
		m.spin = w
	}
	sel := sequence(0, len(m.elems)-1, 1)
	if c.has("elements") {
		sel = s.elements(c, "elements")
	}
	for _, k := range sel {
		el := m.elems[k]
		if math.IsNaN(el.mat.Rho) {
			c.fail("spin", "the material of element %d needs rho", k)
			return
		}
		el.loads.spin += el.mat.Rho * w * w
	}
}
