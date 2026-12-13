package utils

// The content of a set of FEM results, and how its values are calculated (docs/formato_resultados_fem.md).
//
// The same file is in pipelines (utils/fem_content.go) and in the fem_results MCP server, which is a module of its own:
// change both (a test of the server compares them). It depends on nothing else.
//
// A state is a whole field with a coefficient: a load case, a vibration mode, a position of a load. A history is the
// coefficients of some states along an axis. A sequence is whole fields, one for each step. A combination is factors of
// all of them, by their names.

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
)

// FemMaxStates is the most states that a set may have. Steps and instants of the histories have no limit.
const FemMaxStates = 1000

type FemState struct {
	ID        int     `json:"id"` // from 1: its columns are "<result>__<id>"
	Name      string  `json:"name"`
	Label     string  `json:"label,omitempty"`
	Kind      string  `json:"kind,omitempty"`
	Frequency float64 `json:"frequency,omitempty"` // Hz, of a vibration mode
	Factor    float64 `json:"factor,omitempty"`    // critical load factor, of a buckling mode
	Scale     float64 `json:"scale,omitempty"`     // what the field was divided by
	At        any     `json:"at,omitempty"`        // where the load is, of a position
	Fixed     bool    `json:"fixed,omitempty"`     // a state of reference: its factor is 1
}

type FemHistory struct {
	Name        string  `json:"name"`
	Label       string  `json:"label,omitempty"`
	Axis        string  `json:"axis"`
	Units       string  `json:"units,omitempty"`
	States      []int   `json:"states"` // the states that it moves
	FirstRow    int     `json:"firstRow"`
	Frames      int     `json:"frames"`
	Interpolate *bool   `json:"interpolate,omitempty"`
	Duration    float64 `json:"duration,omitempty"` // seconds of a playback
	Loop        bool    `json:"loop"`
	// in the JSON of the results: the axis, and the coefficients of States in each instant
	Values       []float64   `json:"values,omitempty"`
	Coefficients [][]float64 `json:"coefficients,omitempty"`
}

type FemSequence struct {
	Name         string  `json:"name"`
	Label        string  `json:"label,omitempty"`
	Axis         string  `json:"axis"`
	Units        string  `json:"units,omitempty"`
	First        int     `json:"first"` // steps, from 0, both included
	Last         int     `json:"last"`
	Interpolate  *bool   `json:"interpolate,omitempty"`
	Superposable bool    `json:"superposable"`
	Duration     float64 `json:"duration,omitempty"`
	Loop         bool    `json:"loop"`
	// in the JSON of the results: the first and last k of "<result>__<k>", the axis and the names of the cases
	Entries []int     `json:"entries,omitempty"`
	Values  []float64 `json:"values,omitempty"`
	Labels  []string  `json:"labels,omitempty"`
}

// FemSpectrum is a quadratic rule over states. Its values are not calculated yet: who finds one says so.
type FemSpectrum struct {
	Name          string      `json:"name"`
	Label         string      `json:"label,omitempty"`
	States        []int       `json:"states"`
	Rule          string      `json:"rule"`
	Damping       float64     `json:"damping,omitempty"`
	Matrix        [][]float64 `json:"matrix,omitempty"`
	DirectionRule string      `json:"directionRule,omitempty"`
	Directions    []struct {
		Name   string    `json:"name"`
		Factor float64   `json:"factor"`
		Peaks  []float64 `json:"peaks"`
	} `json:"directions"`
}

type FemCombination struct {
	Name    string             `json:"name"`
	Label   string             `json:"label,omitempty"`
	Factors map[string]float64 `json:"factors"`
	// the instant shown at first, from 0 (nil: the last)
	Frame *int `json:"frame,omitempty"`
}

// FemDerived is a result calculated from its components once they are combined: xx, yy, zz, xy, yz, xz of a tensor, or
// x, y, z of a vector. Those that are missing are 0.
type FemDerived struct {
	Rule string            `json:"rule"`
	Of   map[string]string `json:"of"`
}

type FemContent struct {
	States             []FemState       `json:"states"`
	Histories          []FemHistory     `json:"histories"`
	Sequences          []FemSequence    `json:"sequences"`
	Spectra            []FemSpectrum    `json:"spectra,omitempty"`
	Combinations       []FemCombination `json:"combinations"`
	DefaultCombination string           `json:"defaultCombination,omitempty"`
}

var (
	femName       = regexp.MustCompile(`^[A-Za-z0-9_-]{1,60}$`)
	femStateKinds = map[string]bool{"": true, "load": true, "position": true, "vibration": true, "correction": true, "buckling": true, "pod": true, "other": true}
	// the axes, and whether what is between two of their values is interpolated
	femAxes = map[string]bool{"time": true, "loadFactor": true, "parameter": true, "frequency": false, "case": false, "envelope": false}
	// the components of each rule
	femRules = map[string][]string{
		"vonMises":     {"xx", "yy", "zz", "xy", "yz", "xz"},
		"principalMax": {"xx", "yy", "zz", "xy", "yz", "xz"},
		"principalMin": {"xx", "yy", "zz", "xy", "yz", "xz"},
		"magnitude":    {"x", "y", "z"},
	}
)

func femInterpolates(axis string, given *bool) bool {
	if given != nil && axis != "case" && axis != "envelope" {
		return *given
	}
	return femAxes[axis]
}

// Check looks for what is wrong in a content: nil when it can be used.
func (c *FemContent) Check() error {
	var errs []string
	fail := func(format string, a ...any) { errs = append(errs, fmt.Sprintf(format, a...)) }
	names := map[string]bool{}
	name := func(what, s string) {
		if !femName.MatchString(s) {
			fail("%s %q: a name has 1 to 60 letters, digits, _ or -", what, s)
		} else if names[s] {
			fail("the name %q is given twice", s)
		}
		names[s] = true
	}
	ids := map[int]bool{}
	for _, s := range c.States {
		name("state", s.Name)
		if s.ID < 1 || ids[s.ID] {
			fail("state %q: its id %d is not valid, or is repeated", s.Name, s.ID)
		}
		if !femStateKinds[s.Kind] {
			fail("state %q: there is no kind %q", s.Name, s.Kind)
		}
		ids[s.ID] = true
	}
	if len(c.States) > FemMaxStates {
		fail("there are %d states, more than %d", len(c.States), FemMaxStates)
	}
	known := func(what string, states []int) {
		if len(states) == 0 {
			fail("%s has no states", what)
		}
		seen := map[int]bool{}
		for _, id := range states {
			if !ids[id] || seen[id] {
				fail("%s: the state %d does not exist, or is repeated", what, id)
			}
			seen[id] = true
		}
	}
	for _, h := range c.Histories {
		name("history", h.Name)
		known("history "+h.Name, h.States)
		if _, ok := femAxes[h.Axis]; !ok || h.Axis == "case" || h.Axis == "envelope" {
			fail("history %q: its axis cannot be %q", h.Name, h.Axis)
		}
		if h.Frames < 1 {
			fail("history %q has no instants", h.Name)
		}
	}
	for _, s := range c.Sequences {
		name("sequence", s.Name)
		if _, ok := femAxes[s.Axis]; !ok {
			fail("sequence %q: there is no axis %q", s.Name, s.Axis)
		}
		if s.First < 0 || s.Last < s.First {
			fail("sequence %q: its steps go from %d to %d", s.Name, s.First, s.Last)
		}
	}
	for _, s := range c.Spectra {
		name("spectrum", s.Name)
		known("spectrum "+s.Name, s.States)
	}
	for _, b := range c.Combinations {
		name("combination", b.Name)
		if _, err := c.actions(b.Factors); err != nil && !errors.Is(err, ErrFemSpectrum) {
			fail("combination %q: %v", b.Name, err)
		}
	}
	if c.DefaultCombination != "" {
		if _, err := c.Combination(c.DefaultCombination); err != nil {
			fail("defaultCombination: %v", err)
		}
	}
	if len(errs) == 0 {
		return nil
	}
	if n := len(errs); n > 5 {
		errs = append(errs[:5], fmt.Sprintf("and %d more", n-5))
	}
	return errors.New(strings.Join(errs, "; "))
}

// Combination finds a combination by its name. That of a state, a history or a sequence is it alone, with factor 1.
func (c *FemContent) Combination(name string) (FemCombination, error) {
	for _, b := range c.Combinations {
		if b.Name == name {
			return b, nil
		}
	}
	alone := FemCombination{Name: name, Factors: map[string]float64{name: 1}}
	if _, err := c.actions(alone.Factors); err != nil {
		if errors.Is(err, ErrFemSpectrum) {
			return alone, err
		}
		return alone, fmt.Errorf("there is no combination %q", name)
	}
	return alone, nil
}

// ErrFemSpectrum is the error of a combination with a spectrum.
var ErrFemSpectrum = errors.New("response spectra are not calculated yet")

// FemTimed is a history or a sequence that acts in a combination.
type FemTimed struct {
	Name     string
	Factor   float64
	History  *FemHistory
	Sequence *FemSequence
}

func (t FemTimed) Axis() string {
	if t.History != nil {
		return t.History.Axis
	}
	return t.Sequence.Axis
}

func (t FemTimed) Units() string {
	if t.History != nil {
		return t.History.Units
	}
	return t.Sequence.Units
}

func (t FemTimed) Frames() int {
	if t.History != nil {
		return t.History.Frames
	}
	return t.Sequence.Last - t.Sequence.First + 1
}

func (t FemTimed) interpolates() bool {
	if t.History != nil {
		return femInterpolates(t.History.Axis, t.History.Interpolate)
	}
	return femInterpolates(t.Sequence.Axis, t.Sequence.Interpolate)
}

type femActions struct {
	states map[int]float64 // by id
	timed  []FemTimed
}

// actions sorts out the factors of a combination, and refuses what cannot be added up.
func (c *FemContent) actions(factors map[string]float64) (*femActions, error) {
	a := &femActions{states: map[int]float64{}}
	left := map[string]float64{}
	for name, f := range factors {
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return nil, fmt.Errorf("the factor of %q is %v", name, f)
		}
		left[name] = f
	}
	take := func(name string) (float64, bool) {
		f, ok := left[name]
		delete(left, name)
		return f, ok && f != 0
	}
	for _, s := range c.States {
		if f, ok := take(s.Name); ok {
			if s.Fixed && f != 1 {
				return nil, fmt.Errorf("the state %q is one of reference: its factor can only be 1", s.Name)
			}
			a.states[s.ID] = f
		}
	}
	for i := range c.Histories {
		if f, ok := take(c.Histories[i].Name); ok {
			a.timed = append(a.timed, FemTimed{Name: c.Histories[i].Name, Factor: f, History: &c.Histories[i]})
		}
	}
	for i := range c.Sequences {
		if f, ok := take(c.Sequences[i].Name); ok {
			a.timed = append(a.timed, FemTimed{Name: c.Sequences[i].Name, Factor: f, Sequence: &c.Sequences[i]})
		}
	}
	for _, s := range c.Spectra {
		if _, ok := take(s.Name); ok {
			return nil, fmt.Errorf("%q: %w", s.Name, ErrFemSpectrum)
		}
	}
	if len(left) > 0 {
		var unknown []string
		for name := range left {
			unknown = append(unknown, fmt.Sprintf("%q", name))
		}
		sort.Strings(unknown)
		return nil, fmt.Errorf("there is no state, history or sequence %s", strings.Join(unknown, ", "))
	}
	for _, t := range a.timed {
		if t.Sequence != nil && !t.Sequence.Superposable && (t.Factor != 1 || len(a.timed)+len(a.states) > 1) {
			return nil, fmt.Errorf("the sequence %q is of a nonlinear analysis: it goes alone and with factor 1", t.Name)
		}
		// two of them share the clock; the load factors may go back, and are no clock
		if len(a.timed) > 1 && (t.Axis() != a.timed[0].Axis() || t.Axis() != "time") {
			return nil, fmt.Errorf("%q and %q do not go together: both must be along the time", a.timed[0].Name, t.Name)
		}
	}
	return a, nil
}

// Timed are the histories and sequences of a combination: none, and its values do not change.
func (c *FemContent) Timed(factors map[string]float64) ([]FemTimed, error) {
	a, err := c.actions(factors)
	if err != nil {
		return nil, err
	}
	return a.timed, nil
}

// FemAt is an instant of a combination: a place among the frames of what moves in it (from 0; between two, a fraction),
// or a value of its axis. With several histories or sequences, only a value.
type FemAt struct {
	Frame   float64
	Value   float64
	ByValue bool
}

// FemMix is what is added up to give the values of a combination in an instant.
type FemMix struct {
	States map[int]float64 // the coefficient of each state, by its id
	Steps  map[int]float64 // of each step
}

// FemAxisData gives what the index of the set does not have: the values of the axis, and the coefficients of a history
// in one of its instants, by the id of the state.
type FemAxisData interface {
	AxisValues(t FemTimed) ([]float64, error)
	HistoryFrame(h *FemHistory, frame int) (map[int]float64, error)
}

// femAround finds the two values around t, and how far it is from the first to the second. The values that go back (the
// load factor of a snap-through) give the first place where t is passed.
func femAround(values []float64, t float64) (lo, hi int, w float64) {
	last := len(values) - 1
	if last < 1 || !(t > values[0]) {
		return 0, 0, 0
	}
	// the first value that reaches t
	for hi = 1; hi <= last && values[hi] < t; hi++ {
	}
	if hi > last {
		return last, last, 0
	}
	if span := values[hi] - values[hi-1]; span > 0 {
		w = (t - values[hi-1]) / span
	}
	return hi - 1, hi, w
}

// Mix gives the coefficients of a combination in an instant. at nil: the first shown, which is the last unless the
// combination says another.
func (c *FemContent) Mix(b FemCombination, at *FemAt, data FemAxisData) (*FemMix, error) {
	a, err := c.actions(b.Factors)
	if err != nil {
		return nil, err
	}
	mix := &FemMix{States: map[int]float64{}, Steps: map[int]float64{}}
	for id, f := range a.states {
		mix.States[id] = f
	}
	if len(a.timed) > 1 && at != nil && !at.ByValue {
		return nil, fmt.Errorf("the combination %q has several histories: give the time", b.Name)
	}
	for _, t := range a.timed {
		last := t.Frames() - 1
		lo, hi, w := last, last, 0.0
		switch {
		case at == nil && b.Frame != nil && len(a.timed) == 1:
			lo = min(max(*b.Frame, 0), last)
			hi = lo
		case at == nil:
		case at.ByValue:
			if t.Axis() == "case" || t.Axis() == "envelope" {
				return nil, fmt.Errorf("%q has no axis: give one of its cases", t.Name)
			}
			values, err := data.AxisValues(t)
			if err != nil {
				return nil, err
			}
			lo, hi, w = femAround(values, at.Value)
		default:
			f := math.Min(math.Max(at.Frame, 0), float64(last))
			lo = int(f)
			hi, w = min(lo+1, last), f-float64(lo)
		}
		if !t.interpolates() && w > 0 {
			if w >= 0.5 {
				lo = hi
			}
			w = 0
		}
		for _, end := range []struct {
			frame  int
			weight float64
		}{{lo, 1 - w}, {hi, w}} {
			if end.weight == 0 {
				continue
			}
			if t.Sequence != nil {
				mix.Steps[t.Sequence.First+end.frame] += end.weight * t.Factor
				continue
			}
			coefs, err := data.HistoryFrame(t.History, end.frame)
			if err != nil {
				return nil, err
			}
			for id, q := range coefs {
				mix.States[id] += end.weight * t.Factor * q
			}
		}
	}
	for _, m := range []map[int]float64{mix.States, mix.Steps} {
		for k, f := range m {
			if f == 0 {
				delete(m, k)
			}
		}
	}
	return mix, nil
}

// FemValues gives the values of a result in a state or a step, in the order of the rows; nil when it has none there,
// which is 0 for a state.
type FemValues interface {
	State(result string, id int) ([]float32, error)
	Step(result string, step int) ([]float32, error)
}

// FemResult is how a result is combined.
type FemResult struct {
	Name      string
	Derived   *FemDerived
	Nonlinear bool // given in the states, though its values do not add up (a von Mises)
}

// Evaluate gives the n values of a result for a mix. A row without a value is NaN.
func (m *FemMix) Evaluate(r FemResult, n int, values FemValues) ([]float64, error) {
	if r.Derived == nil {
		return m.linear(r.Name, r.Nonlinear, n, values)
	}
	names := femRules[r.Derived.Rule]
	if names == nil {
		return nil, fmt.Errorf("%s: there is no rule %q", r.Name, r.Derived.Rule)
	}
	components := make([][]float64, len(names))
	for i, name := range names {
		of := r.Derived.Of[name]
		if of == "" {
			continue
		}
		v, err := m.linear(of, false, n, values)
		if err != nil {
			return nil, err
		}
		components[i] = v
	}
	out := make([]float64, n)
	var v [6]float64
	for row := range out {
		for i, c := range components {
			if c != nil {
				v[i] = c[row]
			}
		}
		out[row] = femRule(r.Derived.Rule, v)
	}
	return out, nil
}

func (m *FemMix) linear(name string, nonlinear bool, n int, values FemValues) ([]float64, error) {
	// between two steps of an animation the viewer mixes every result, which is close enough
	refused := len(m.States) > 1 || len(m.States) == 1 && len(m.Steps) > 0
	for _, f := range m.Steps {
		refused = refused || len(m.Steps) > 1 && f < 0
	}
	if nonlinear && refused {
		return nil, fmt.Errorf("the values of %s do not add up: it can only be shown for one state or step alone", name)
	}
	out := make([]float64, n)
	add := func(v []float32, f float64) {
		if nonlinear {
			f = math.Abs(f)
		}
		for i := range out {
			if i < len(v) {
				out[i] += f * float64(v[i])
			} else {
				out[i] = math.NaN()
			}
		}
	}
	// (in order, so that the sum is always the same)
	for _, id := range femKeys(m.States) {
		v, err := values.State(name, id)
		if err != nil {
			return nil, err
		}
		if v != nil {
			add(v, m.States[id])
		}
	}
	for _, step := range femKeys(m.Steps) {
		v, err := values.Step(name, step)
		if err != nil {
			return nil, err
		}
		add(v, m.Steps[step])
	}
	return out, nil
}

func femKeys(m map[int]float64) []int {
	keys := make([]int, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	return keys
}

// femRule calculates a derived value from its components, in the order of femRules.
func femRule(rule string, v [6]float64) float64 {
	if rule == "magnitude" {
		return math.Sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2])
	}
	xx, yy, zz, xy, yz, xz := v[0], v[1], v[2], v[3], v[4], v[5]
	shear := xy*xy + yz*yz + xz*xz
	if rule == "vonMises" {
		return math.Sqrt(0.5*((xx-yy)*(xx-yy)+(yy-zz)*(yy-zz)+(zz-xx)*(zz-xx)) + 3*shear)
	}
	// the eigenvalues of the symmetric tensor
	mean := (xx + yy + zz) / 3
	a, b, c := xx-mean, yy-mean, zz-mean
	p := math.Sqrt((a*a + b*b + c*c + 2*shear) / 6)
	if p == 0 || math.IsNaN(p) {
		return mean + p
	}
	det := a*(b*c-yz*yz) - xy*(xy*c-yz*xz) + xz*(xy*yz-b*xz)
	angle := math.Acos(math.Min(1, math.Max(-1, det/(2*p*p*p)))) / 3
	if rule == "principalMin" {
		angle += 2 * math.Pi / 3
	}
	return mean + 2*p*math.Cos(angle)
}

// FemRange is the smallest and the largest of some values; ok false when there are none.
func FemRange(values []float64) (low, high float64, ok bool) {
	for _, v := range values {
		if math.IsNaN(v) {
			continue
		}
		if !ok {
			low, high, ok = v, v, true
		}
		low, high = math.Min(low, v), math.Max(high, v)
	}
	return low, high, ok
}
