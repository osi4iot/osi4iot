package fem

import "math"

// Wear of the contact, by Archard's law (fem/FORMAT.md §5.1f): the depth lost grows by k·p·Δs, with p the pressure, Δs the slip
// and k the specific wear rate over the hardness (m²/N: a volume per unit of force and of sliding distance, 1 m³/(N·m)). It goes
// into the gap of the pair, as if the surfaces moved apart: no mesh is worn away, so the depth is to be small against the
// elements. It is the sum of both surfaces, and is found with the pressure of the step itself (implicit), which is stable with
// any step: the pressure spreads as it wears.

// readWear reads the wear of a pair.
func (m *Model) readWear(c *object, pair *contactPair) {
	if !c.has("wear") {
		return
	}
	pair.wear = positive(c, "wear")
	switch {
	case c.has("self"):
		c.fail("wear", "is for a contact of two surfaces, not for self contact")
	case m.Analysis != "static" && !m.coupled:
		c.fail("wear", "is for the static analysis and the thermomechanical one")
	}
}

// wear finds what a node of the contact by the penalty slips from the last state reached, and the pressure with what
// that wears: p = ε·⟨−(g + k·p·Δs)⟩. With friction, only what slips past the elastic traction ttr.
func (c *contactRun) wear(it *contactItem, u []float64, ttr vec3) {
	var dr vec3
	for k, nd := range it.nodes {
		for a := range c.dim {
			dr[a] += it.w[k] * (u[6*nd+a] - c.uc[6*nd+a])
		}
	}
	dr = dr.sub(it.n.scale(it.n.dot(dr)))
	long := dr.norm()
	if long == 0 || it.p == 0 {
		return
	}
	it.dir = dr.scale(1 / long)
	if mu := it.pair.mu; mu > 0 {
		if long = math.Min(long, (ttr.norm()-mu*it.p)/it.pair.eps); long <= 0 {
			it.dir = vec3{}
			return
		}
	}
	it.slid = long
	it.give = 1 / (1 + it.pair.eps*it.pair.wear*long)
	it.p *= it.give
	it.worn = it.pair.wear * it.p * long
	c.slip = true // its tangent is not symmetric
}
