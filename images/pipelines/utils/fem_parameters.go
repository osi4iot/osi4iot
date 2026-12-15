package utils

// The variables that some FEM results depend on (docs/formato_resultados_fem.md, section 14). As fem_content.go, the
// same file is in pipelines (utils) and in the fem_results MCP server: change both.
//
// In a nonlinear problem nothing adds up: each step of a sequence with the axis "parameters" is the whole result of a
// point, a value of every variable. A family is the variables that change together, the actions that may be concomitant;
// the others keep a fixed value. Between the points of a family the results are interpolated. In a linear problem a
// history with a parameter gives the coefficients of the states along it: the positions of a moving load.

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
)

const (
	// FemMaxVariables is the most variables of a family: interpolating in it takes 2ⁿ steps
	FemMaxVariables = 6
	// FemParameterColumn is what the columns of the variables begin with in steps.parquet
	FemParameterColumn = "param__"

	femGridPoints = 100_000
)

type FemParameter struct {
	Name    string  `json:"name"`
	Label   string  `json:"label,omitempty"`
	Units   string  `json:"units,omitempty"`
	Default float64 `json:"default,omitempty"` // its value when nobody says it
	// the difference with a fixed value that does not count: the noise of a sensor
	Tolerance float64 `json:"tolerance,omitempty"`
}

// FemFamily is the variables that change together: every crossing of the values of Grid, or some Points.
type FemFamily struct {
	Name        string               `json:"name"`
	Label       string               `json:"label,omitempty"`
	Grid        map[string][]float64 `json:"grid,omitempty"`
	Points      []map[string]float64 `json:"points,omitempty"`
	Fixed       map[string]float64   `json:"fixed,omitempty"` // of the other variables (their default, when it is missing)
	Interpolate *bool                `json:"interpolate,omitempty"`
	Order       []string             `json:"order,omitempty"` // in which the actions were applied
}

// FemPlace is where the values of a mix come from, when they depend on some variables.
type FemPlace struct {
	Values  map[string]float64 // of the variables, as they are shown
	Family  string
	Kind    string // "calculated", "interpolated" or "nearest"; "" when only histories move with them
	Notices []string
}

func (c *FemContent) parameter(name string) int {
	return slices.IndexFunc(c.Parameters, func(p FemParameter) bool { return p.Name == name })
}

// variables are those of a family, in the order of the parameters.
func (c *FemContent) variables(f *FemFamily) []int {
	var out []int
	for i, p := range c.Parameters {
		_, in := f.Grid[p.Name]
		for _, point := range f.Points {
			_, has := point[p.Name]
			in = in || has
		}
		if in {
			out = append(out, i)
		}
	}
	return out
}

func (c *FemContent) fixed(f *FemFamily, i int) float64 {
	if v, ok := f.Fixed[c.Parameters[i].Name]; ok {
		return v
	}
	return c.Parameters[i].Default
}

// point puts the values of some variables in the order of the parameters; the others, those of the family or by default.
func (c *FemContent) point(f *FemFamily, values map[string]float64) []float64 {
	out := make([]float64, len(c.Parameters))
	for i, p := range c.Parameters {
		out[i] = p.Default
		if f != nil {
			out[i] = c.fixed(f, i)
		}
		if v, ok := values[p.Name]; ok {
			out[i] = v
		}
	}
	return out
}

// the same value, but for the rounding
func femSame(a, b float64) bool { return math.Abs(a-b) <= 1e-9*math.Max(math.Abs(a), math.Abs(b)) }

func femSamePoint(a, b []float64) bool {
	for i := range a {
		if !femSame(a[i], b[i]) {
			return false
		}
	}
	return true
}

func (c *FemContent) checkParameters(name func(what, s string), fail func(format string, a ...any)) {
	finite := func(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }
	for _, p := range c.Parameters {
		name("parameter", p.Name)
		if !finite(p.Default) || !finite(p.Tolerance) || p.Tolerance < 0 {
			fail("parameter %q: its default or its tolerance is not valid", p.Name)
		}
	}
	for _, h := range c.Histories {
		if h.Parameter != "" && (h.Axis != "parameter" || c.parameter(h.Parameter) < 0) {
			fail("history %q: there is no parameter %q, or its axis is not \"parameter\"", h.Name, h.Parameter)
		}
	}
	for _, s := range c.Sequences {
		if s.Axis != "parameters" {
			if len(s.Families) > 0 {
				fail("sequence %q: the families are for the axis \"parameters\"", s.Name)
			}
			continue
		}
		if len(c.Parameters) == 0 || len(s.Families) == 0 {
			fail("sequence %q: the axis \"parameters\" needs parameters and families", s.Name)
			continue
		}
		if s.Play != "" && c.parameter(s.Play) < 0 {
			fail("sequence %q: play: there is no parameter %q", s.Name, s.Play)
		}
		seen := map[string]bool{}
		for i := range s.Families {
			f := &s.Families[i]
			what := fmt.Sprintf("sequence %q, family %q", s.Name, f.Name)
			if !femName.MatchString(f.Name) || seen[f.Name] {
				fail("%s: its name is not valid, or is repeated", what)
			}
			seen[f.Name] = true
			if (len(f.Grid) == 0) == (len(f.Points) == 0) {
				fail("%s: it has a grid or a list of points", what)
				continue
			}
			known := func(of string) bool {
				if c.parameter(of) < 0 {
					fail("%s: there is no parameter %q", what, of)
					return false
				}
				return true
			}
			points := 1.0
			for of, values := range f.Grid {
				if !known(of) {
					continue
				}
				points *= float64(len(values))
				for k, v := range values {
					if !finite(v) || k > 0 && !(v > values[k-1]) {
						fail("%s: the values of %s must go from the least to the greatest", what, of)
						break
					}
				}
				if len(values) == 0 {
					fail("%s: %s has no values", what, of)
				}
			}
			if points > femGridPoints {
				fail("%s: its grid has more than %d points", what, femGridPoints)
			}
			variables := c.variables(f)
			for _, point := range f.Points {
				for of, v := range point {
					if known(of) && !finite(v) {
						fail("%s: a value of %s is not a number", what, of)
					}
				}
				if len(point) != len(variables) {
					fail("%s: every point must give the same variables", what)
					break
				}
			}
			if len(variables) > FemMaxVariables {
				fail("%s: it has %d variables, more than %d", what, len(variables), FemMaxVariables)
			}
			in := func(of string) bool {
				return slices.ContainsFunc(variables, func(i int) bool { return c.Parameters[i].Name == of })
			}
			for of, v := range f.Fixed {
				if known(of) && (in(of) || !finite(v)) {
					fail("%s: %s cannot be fixed: it changes in the family, or its value is not a number", what, of)
				}
			}
			for _, of := range f.Order {
				if !in(of) {
					fail("%s: order: %q is not one of its variables", what, of)
				}
			}
		}
	}
}

// grid are the values of the variables of a family along each of them; nil when its points have no order (some points,
// of several variables).
func (c *FemContent) grid(f *FemFamily, variables []int) [][]float64 {
	if len(f.Grid) > 0 {
		var out [][]float64
		for _, i := range variables {
			out = append(out, f.Grid[c.Parameters[i].Name])
		}
		return out
	}
	if len(variables) != 1 {
		return nil
	}
	var values []float64
	for _, point := range f.Points {
		values = append(values, point[c.Parameters[variables[0]].Name])
	}
	sort.Float64s(values)
	return [][]float64{slices.Compact(values)}
}

// familyPoints are the points of a family, in the order of the parameters.
func (c *FemContent) familyPoints(f *FemFamily) [][]float64 {
	var out [][]float64
	if len(f.Points) > 0 {
		for _, point := range f.Points {
			out = append(out, c.point(f, point))
		}
		return out
	}
	out = [][]float64{c.point(f, nil)}
	for _, i := range c.variables(f) {
		var next [][]float64
		for _, p := range out {
			for _, v := range f.Grid[c.Parameters[i].Name] {
				q := slices.Clone(p)
				q[i] = v
				next = append(next, q)
			}
		}
		out = next
	}
	return out
}

// CheckPoints compares the points of the steps of a sequence with its families: they must be different and of some
// family. missing are the points of the families without a step, as text.
func (c *FemContent) CheckPoints(s *FemSequence, points [][]float64) (missing []string, err error) {
	if len(points) != s.Last-s.First+1 {
		return nil, fmt.Errorf("the sequence %s has %d steps and %d points", s.Name, s.Last-s.First+1, len(points))
	}
	key := func(p []float64) string { // (but for the rounding)
		parts := make([]string, len(p))
		for i, v := range p {
			parts[i] = fmt.Sprintf("%.9g", v+0)
		}
		return strings.Join(parts, " ")
	}
	steps := map[string]int{}
	for k, p := range points {
		for i, v := range p {
			if math.IsNaN(v) || math.IsInf(v, 0) {
				return nil, fmt.Errorf("the sequence %s, step %d, has no value of %s", s.Name, k+1, c.Parameters[i].Name)
			}
		}
		if before, again := steps[key(p)]; again {
			return nil, fmt.Errorf("the sequence %s: the steps %d and %d are the same point (%s)", s.Name, before+1, k+1, c.PointText(p))
		}
		steps[key(p)] = k
	}
	used := make([]bool, len(points))
	lost := map[string]bool{}
	for i := range s.Families {
		for _, p := range c.familyPoints(&s.Families[i]) {
			if k, ok := steps[key(p)]; ok {
				used[k] = true
			} else if !lost[key(p)] {
				lost[key(p)] = true
				missing = append(missing, c.PointText(p))
			}
		}
	}
	if k := slices.Index(used, false); k >= 0 {
		return nil, fmt.Errorf("the sequence %s: the step %d (%s) is of no family", s.Name, k+1, c.PointText(points[k]))
	}
	return missing, nil
}

// ParameterText is the value of a variable, with its units.
func (c *FemContent) ParameterText(name string, v float64) string {
	units := ""
	if i := c.parameter(name); i >= 0 {
		units = c.Parameters[i].Units
	}
	return strings.TrimSpace(fmt.Sprintf("%s = %.6g %s", name, v, units))
}

// PointText are the values of all the variables.
func (c *FemContent) PointText(p []float64) string {
	var parts []string
	for i, v := range p {
		parts = append(parts, c.ParameterText(c.Parameters[i].Name, v))
	}
	return strings.Join(parts, ", ")
}

// Moved are the variables that the values of a combination depend on, in their order.
func (c *FemContent) Moved(factors map[string]float64) ([]string, error) {
	a, err := c.actions(factors)
	if err != nil {
		return nil, err
	}
	in := map[int]bool{}
	for _, t := range a.parametric {
		if t.History != nil {
			in[c.parameter(t.History.Parameter)] = true
			continue
		}
		for i := range t.Sequence.Families {
			for _, v := range c.variables(&t.Sequence.Families[i]) {
				in[v] = true
			}
		}
	}
	var out []string
	for i, p := range c.Parameters {
		if in[i] {
			out = append(out, p.Name)
		}
	}
	return out, nil
}

// Parametric are the histories and sequences of a combination that move with the variables.
func (c *FemContent) Parametric(factors map[string]float64) ([]FemTimed, error) {
	a, err := c.actions(factors)
	if err != nil {
		return nil, err
	}
	return a.parametric, nil
}

// checkGiven looks for what is wrong in the values of some variables.
func (c *FemContent) checkGiven(given map[string]float64) error {
	for name, v := range given {
		if c.parameter(name) < 0 {
			var names []string
			for _, p := range c.Parameters {
				names = append(names, p.Name)
			}
			if len(names) == 0 {
				return fmt.Errorf("these results have no parameters (%q)", name)
			}
			return fmt.Errorf("there is no parameter %q: they are %s", name, strings.Join(names, ", "))
		}
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return fmt.Errorf("the value of %q is %v", name, v)
		}
	}
	return nil
}

// within puts a value inside of what was calculated, and says it.
func (c *FemContent) within(name string, v float64, values []float64, place *FemPlace) float64 {
	low, high := values[0], values[len(values)-1]
	to := math.Min(math.Max(v, low), high)
	if !femSame(to, v) && math.Abs(to-v) > 1e-9*(high-low) {
		place.Notices = append(place.Notices, fmt.Sprintf("%s is out of what was calculated, from %.6g to %.6g: the values are those of %.6g", c.ParameterText(name, v), low, high, to))
	}
	return to
}

// locate finds the steps that give the values of a sequence for some values of the variables, and their weights.
// given nil: those by default.
func (c *FemContent) locate(s *FemSequence, points [][]float64, given map[string]float64) (map[int]float64, *FemPlace, error) {
	wanted := c.point(nil, given)
	for i := range s.Families {
		f := &s.Families[i]
		variables := c.variables(f)
		is := true
		for j, p := range c.Parameters {
			if !slices.Contains(variables, j) {
				is = is && (femSame(wanted[j], c.fixed(f, j)) || math.Abs(wanted[j]-c.fixed(f, j)) <= p.Tolerance)
			}
		}
		if is {
			return c.locateIn(s, f, variables, points, wanted)
		}
	}
	var families, values []string
	for i := range s.Families {
		var names []string
		for _, j := range c.variables(&s.Families[i]) {
			names = append(names, c.Parameters[j].Name)
		}
		families = append(families, fmt.Sprintf("%s (%s)", s.Families[i].Name, strings.Join(names, ", ")))
	}
	for i, p := range c.Parameters {
		if !femSame(wanted[i], p.Default) {
			values = append(values, c.ParameterText(p.Name, wanted[i]))
		}
	}
	if len(values) == 0 {
		values = []string{c.PointText(wanted)}
	}
	return nil, nil, fmt.Errorf("%s: not calculated together. What changes together is %s", strings.Join(values, ", "), strings.Join(families, "; "))
}

func (c *FemContent) locateIn(s *FemSequence, f *FemFamily, variables []int, points [][]float64, wanted []float64) (map[int]float64, *FemPlace, error) {
	place := &FemPlace{Family: f.Name, Kind: "calculated"}
	target := c.point(f, nil)
	for _, i := range variables {
		target[i] = wanted[i]
	}
	values := func(p []float64) map[string]float64 {
		out := map[string]float64{}
		for i, v := range p {
			out[c.Parameters[i].Name] = v
		}
		return out
	}
	if grid := c.grid(f, variables); grid != nil {
		// the corners of the cell around it, with their weights
		corners, weights := [][]float64{slices.Clone(target)}, []float64{1}
		for k, i := range variables {
			target[i] = c.within(c.Parameters[i].Name, target[i], grid[k], place)
			lo, hi, w := femAround(grid[k], target[i])
			if w < 1e-9 {
				hi, w = lo, 0
			} else if w > 1-1e-9 {
				lo, w = hi, 0
			}
			var next [][]float64
			var nextWeights []float64
			for j, corner := range corners {
				for _, end := range []struct {
					at     int
					weight float64
				}{{lo, 1 - w}, {hi, w}} {
					if end.weight > 0 {
						q := slices.Clone(corner)
						q[i] = grid[k][end.at]
						next, nextWeights = append(next, q), append(nextWeights, weights[j]*end.weight)
					}
				}
			}
			corners, weights = next, nextWeights
		}
		place.Values = values(target)
		steps := map[int]float64{}
		for j, corner := range corners {
			if k := slices.IndexFunc(points, func(p []float64) bool { return femSamePoint(p, corner) }); k >= 0 {
				steps[s.First+k] = weights[j]
			}
		}
		interpolates := f.Interpolate == nil || *f.Interpolate
		if len(steps) == len(corners) && (len(corners) == 1 || interpolates) {
			if len(corners) > 1 {
				place.Kind = "interpolated"
			}
			return steps, place, nil
		}
	}
	// the nearest point of the family, with the distances in the range of each variable
	span := make([]float64, len(target))
	for _, i := range variables {
		low, high := math.Inf(1), math.Inf(-1)
		for _, p := range points {
			low, high = math.Min(low, p[i]), math.Max(high, p[i])
		}
		span[i] = high - low
	}
	best, nearest := math.Inf(1), -1
	for k, p := range points {
		d, in := 0.0, true
		for i := range p {
			if slices.Contains(variables, i) {
				if span[i] > 0 {
					d += (p[i] - target[i]) * (p[i] - target[i]) / (span[i] * span[i])
				}
			} else {
				in = in && femSame(p[i], target[i])
			}
		}
		if in && d < best {
			best, nearest = d, k
		}
	}
	if nearest < 0 {
		return nil, nil, fmt.Errorf("no point of the family %q was calculated", f.Name)
	}
	place.Values = values(points[nearest])
	if !femSamePoint(points[nearest], target) {
		place.Kind = "nearest"
		place.Notices = append(place.Notices, "the values are those of the nearest point calculated: "+c.PointText(points[nearest]))
	}
	return map[int]float64{s.First + nearest: 1}, place, nil
}

// Text says where the values come from: the variables that count and how.
func (p *FemPlace) Text(c *FemContent, moved []string) string {
	var parts []string
	for _, name := range moved {
		if v, ok := p.Values[name]; ok {
			parts = append(parts, c.ParameterText(name, v))
		}
	}
	if p.Kind != "" && p.Kind != "calculated" {
		parts = append(parts, p.Kind)
	}
	return strings.Join(append(parts, p.Notices...), "; ")
}

var errFemNoPoints = errors.New("the results do not give the values of the parameters of their steps")
