package fem

import (
	"fmt"
	"math"
	"slices"
)

// Properties that depend on the temperature (fem/FORMAT.md §4.2b): E, nu, alpha, fy, k and c of a material may be a
// table [[T, value], …], linear between its points and constant past its ends. Each element takes its properties at its
// mean temperature. alpha is the secant coefficient from the temperature without strains, as the standards give it: the
// free strain is α(T)·(T − Tref).

// tempTable is a property by temperatures.
type tempTable [][2]float64

func (t tempTable) at(T float64) float64 {
	if T <= t[0][0] {
		return t[0][1]
	}
	for i := 1; i < len(t); i++ {
		if T <= t[i][0] {
			a, b := t[i-1], t[i]
			return a[1] + (b[1]-a[1])*(T-a[0])/(b[0]-a[0])
		}
	}
	return t[len(t)-1][1]
}

// slope is its derivative.
func (t tempTable) slope(T float64) float64 {
	for i := 1; i < len(t); i++ {
		if a, b := t[i-1], t[i]; T > a[0] && T <= b[0] {
			return (b[1] - a[1]) / (b[0] - a[0])
		}
	}
	return 0
}

// readTable reads a property that is a table; nil if it is not one.
func readTable(c *object, key, of string, least float64) tempTable {
	list, ok := c.get(key).([]any)
	if !ok {
		return nil
	}
	c.used[key] = true
	var t tempTable
	for _, x := range list {
		p, ok := toVector(x)
		if !ok || len(p) != 2 {
			c.fail(key, "a table is [[%s, value], …]", of)
			return nil
		}
		if n := len(t); n > 0 && p[0] <= t[n-1][0] {
			c.fail(key, "the %s of a table must grow", of)
			return nil
		}
		if p[1] <= least {
			c.fail(key, "the values of the table must be greater than %g", least)
			return nil
		}
		t = append(t, [2]float64{p[0], p[1]})
	}
	if len(t) == 0 {
		c.fail(key, "the table is empty")
		return nil
	}
	return t
}

// warmKeys are the properties that may be tables, and whether they are of the structure.
var warmKeys = map[string]bool{"E": true, "nu": true, "alpha": true, "fy": true, "k": false, "c": false}

// readWarm takes the tables out of a material, with their first values in their place.
func readWarm(c *object) map[string]tempTable {
	var out map[string]tempTable
	for _, key := range []string{"E", "nu", "alpha", "fy", "k", "c"} {
		if c.m == nil || !c.has(key) {
			continue
		}
		least := 0.0
		if key == "nu" || key == "alpha" {
			least = -1
		}
		if t := readTable(c, key, "temperature", least); t != nil {
			if out == nil {
				out = map[string]tempTable{}
			}
			out[key] = t
		}
	}
	return out
}

// untabled is a material object without its tables: the first value of each.
func untabled(c *object, tables map[string]tempTable) *object {
	if tables == nil {
		return c
	}
	m := map[string]any{}
	for k, v := range c.m {
		if t, ok := tables[k]; ok {
			v = t[0][1]
		}
		m[k] = v
	}
	out := *c
	out.m = m
	return &out
}

// warm tells whether some property of those of the structure (or of the heat) is a table.
func (a *Material) warm(structural bool) bool {
	if a == nil {
		return false
	}
	for k := range a.tables {
		if warmKeys[k] == structural {
			return true
		}
	}
	return false
}

// heated is the material at a temperature.
func (a *Material) heated(T float64) *Material {
	if a.tables == nil {
		return a
	}
	b := *a
	for k, t := range a.tables {
		v := t.at(T)
		switch k {
		case "E":
			b.E = v
		case "nu":
			b.Nu = v
		case "alpha":
			b.Alpha = v
		case "fy":
			b.fy = v
		case "k":
			b.K = v
		case "c":
			b.C = v
		}
	}
	if !a.ownG && !a.isOrtho() {
		b.G = b.E / (2 * (1 + b.Nu))
	}
	return &b
}

// cold gives the elements their materials as given, before an analysis.
func (m *Model) cold() {
	for _, el := range m.elems {
		if el.base != nil {
			el.mat = el.base
		}
	}
}

// warmed tells whether some element has a table among the properties of the structure (or of the heat).
func (m *Model) warmed(structural bool) bool {
	return slices.ContainsFunc(m.elems, func(el *element) bool {
		if el.base != nil {
			return el.base.warm(structural)
		}
		return el.mat.warm(structural)
	})
}

// meanOf is the mean of the values of the nodes of an element.
func (el *element) meanOf(T []float64) float64 {
	sum := 0.0
	for _, n := range el.nodes {
		sum += T[n]
	}
	return sum / float64(len(el.nodes))
}

// settleWarm gives each element of a structural model its properties at the temperature its loads take it to, Tref + ΔT
// (the thermomechanical analysis does it at each step).
func (m *Model) settleWarm(e *errorList) {
	for _, el := range m.elems {
		if el.mat != nil && el.mat.tables != nil {
			el.base = el.mat
		}
	}
	if m.coupled || !m.structural() || !m.warmed(true) {
		return
	}
	cases := len(m.cases)
	for _, c := range m.cases {
		if c.fixed {
			cases = 2
		}
	}
	if cases > 1 {
		hot := false
		for _, c := range m.cases {
			hot = hot || slices.ContainsFunc(c.dT, func(v float64) bool { return v != 0 })
			for _, x := range c.elems {
				hot = hot || x.dT[0] != 0
			}
		}
		if hot {
			e.add("materials", "with properties that depend on the temperature the loads do not add up: give the changes of temperature without loadCases, functions or fixed loads")
			return
		}
	}
	for k, el := range m.elems {
		if el.base == nil {
			continue
		}
		T := m.tRef + el.loads.dT[0]
		if el.typ.kind == kindSolid {
			T = m.tRef + el.meanOf(m.dT)
		}
		el.mat = el.base.heated(T)
		if el.mat.Nu >= 0.5 || el.mat.Nu <= -1 {
			e.add(fmt.Sprintf("elements[%d]", k), "nu at %g must be between -1 and 0.5", T)
			return
		}
	}
}

// ratio is a property of the element at T over the one its pieces were made with, and its derivative.
func (el *element) ratio(key string, T float64) (v, slope float64) {
	if el.base == nil {
		return 1, 0
	}
	t, ok := el.base.tables[key]
	if !ok {
		return 1, 0
	}
	return t.at(T) / t[0][1], t.slope(T) / t[0][1]
}

// tempered says what stops a material of layers: its tables are not followed.
func (m *Model) checkTables(e *errorList) {
	for k, el := range m.elems {
		if el.sec == nil {
			continue
		}
		for _, l := range el.sec.layers {
			if l.matOf != nil && l.matOf.tables != nil {
				e.add(fmt.Sprintf("elements[%d]", k), "a property of one of its layers is a table by temperatures: only materials given to the whole element take them")
				return
			}
		}
		if el.mat != nil && el.mat.tables != nil && el.mat.isOrtho() && math.Abs(el.mat.E2) > 0 {
			e.add(fmt.Sprintf("elements[%d]", k), "an orthotropic material takes no tables by temperatures")
			return
		}
	}
}
