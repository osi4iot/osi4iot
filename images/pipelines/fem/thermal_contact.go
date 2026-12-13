package fem

import (
	"math"
	"strings"
)

// The heat through the contacts (fem/FORMAT.md §5.1f): q = h·(Tₛ − Tₘ) per unit area from the slave to the master,
// with the mortar weights of the contact by penalty (contact_nl.go): for each slave node, its area A and the weights
// w of its relative point (its part of the slave less the part of the master it meets, Σw = 0), the conductance
// h·A·w·wᵀ. A uniform jump of temperature gives a uniform flux, whatever the two meshes. In a thermal problem the
// surfaces are where they are given; in the thermomechanical one with contact the weights follow the surfaces and h the
// pressure.

// conductance is what a contact gives of its heat.
type conductance struct {
	h   tempTable // by the pressure (constant: a single value)
	gas float64   // the conductivity of what fills the gap while it is open (0: nothing goes through)
}

// at is the conductance under a pressure p, or through a gap g.
func (c *conductance) at(p, g float64, closed bool) float64 {
	h := c.h.at(math.Max(p, 0))
	switch {
	case closed:
		return h
	case c.gas == 0 || h == 0:
		return 0
	}
	return 1 / (1/h + math.Max(g, 0)/c.gas)
}

// readConductance reads conductance and gapConductivity of a contact; nil if it has none.
func readConductance(c *object) *conductance {
	if !c.has("conductance") {
		if c.has("gapConductivity") {
			c.fail("gapConductivity", "goes with conductance, that of the surfaces in contact")
		}
		return nil
	}
	out := &conductance{}
	if out.h = readTable(c, "conductance", "pressure", -1e-300); out.h == nil {
		out.h = tempTable{{0, positive(c, "conductance")}}
	}
	if c.has("gapConductivity") {
		out.gas = positive(c, "gapConductivity")
	}
	return out
}

// readHeatContacts reads the contacts of a thermal problem: their surfaces and their conductance.
func (m *Model) readHeatContacts(o *object, s *selector) {
	if !o.has("contacts") {
		o.used["contacts"] = true
		return
	}
	o.objects("contacts", func(c *object) {
		pair := &contactPair{path: strings.TrimSuffix(c.at(""), "."), eps: 1, heat: readConductance(c)}
		if m.coupled { // what the structure reads
			for _, k := range []string{"friction", "penalty", "method", "wear"} {
				c.used[k] = true
			}
		}
		if pair.heat == nil {
			if !m.coupled {
				c.fail("conductance", "is required in a thermal problem: the heat that goes through the contact per unit area and degree (W/m²·K)")
			}
			for _, k := range []string{"self", "slave", "master", "search"} {
				c.used[k] = true
			}
			return
		}
		if c.has("self") {
			c.fail("conductance", "is for a contact of two surfaces, not for self contact")
			return
		}
		pair.slave, pair.master = m.readSurface(c, s, "slave"), m.readSurface(c, s, "master")
		pair.search = c.numOr("search", 0)
		if pair.search < 0 {
			c.fail("search", "must be positive")
		}
		if len(pair.slave) == 0 || len(pair.master) == 0 {
			return
		}
		size := math.Inf(1)
		for _, fs := range [][]facet{pair.slave, pair.master} {
			mean := 0.0
			for i := range fs {
				mean += m.facetSize(&fs[i]) / float64(len(fs))
			}
			size = math.Min(size, mean)
		}
		pair.size = size
		m.heatContacts = append(m.heatContacts, pair)
	})
}

// settleHeatContacts finds the surfaces that meet, in the shape given.
func (m *Model) settleHeatContacts(e *errorList) {
	for _, pair := range m.heatContacts {
		m.penaltyIntegrals(pair)
		if len(pair.pen) == 0 {
			e.add(pair.path, "no node of the slave surface has the master within reach (search %g): give a larger search, or check the surfaces", pair.search)
		}
	}
}

// heatLinks are the conductances of the contacts between the nodes, for the nodes found last. state tells the pressure
// and the gap of a slave node of a pair (nil: all of them touch, without pressure).
func (m *Model) heatLinks(state func(pair, node int) (p, gap float64, closed bool)) []*piece {
	var out []*piece
	for i, pair := range m.heatContacts {
		for _, pn := range pair.pen {
			p, g, closed := 0.0, 0.0, true
			if state != nil {
				p, g, closed = state(i, pn.node)
			}
			h := pair.heat.at(p, g, closed)
			if h == 0 {
				continue
			}
			x := newPiece(len(pn.nodes))
			copy(x.dofs, pn.nodes)
			for a, wa := range pn.w {
				for b, wb := range pn.w {
					x.k[a*x.n+b] = h * pn.a * wa * wb
				}
			}
			out = append(out, x)
		}
	}
	return out
}
