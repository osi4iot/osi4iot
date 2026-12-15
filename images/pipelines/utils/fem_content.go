package utils

// The content of a set of FEM results, and how its values are calculated (docs/formato_resultados_fem.md).
//
// The same file is in pipelines (utils/fem_content.go) and in the fem_results MCP server, which is a module of its own:
// change both (a test of the server compares them). It depends on nothing else.
//
// A state is a whole field with a coefficient: a load case, a vibration mode, a position of a load. A history is the
// coefficients of some states along an axis. A sequence is whole fields, one for each step. A spectrum is the largest
// response of some modes, which has no sign. A combination is factors of all of them, by their names.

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
	Parameter   string  `json:"parameter,omitempty"` // it does not go along the time, but with this variable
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
	// with the axis "parameters": the variables that change together, and the one that the animation goes along
	Families []FemFamily `json:"families,omitempty"`
	Play     string      `json:"play,omitempty"`
	// in the JSON of the results: the first and last k of "<result>__<k>", the axis, the names of the cases, and the
	// values of the variables
	Entries []int                `json:"entries,omitempty"`
	Values  []float64            `json:"values,omitempty"`
	Labels  []string             `json:"labels,omitempty"`
	Points  []map[string]float64 `json:"points,omitempty"`
}

// FemSpectrum is a quadratic rule over states: the largest response when only that of each state is known, and not
// when it happens. In each direction it is E = √(Σᵢ Σⱼ ρᵢⱼ·pᵢ·pⱼ·φᵢ·φⱼ), with p the peaks and φ the fields of the states.
// It has no sign: a combination with it goes from its linear part − E to its linear part + E.
type FemSpectrum struct {
	Name          string                 `json:"name"`
	Label         string                 `json:"label,omitempty"`
	States        []int                  `json:"states"`
	Rule          string                 `json:"rule"` // of ρ: CQC (of the frequencies and the damping), SRSS (the identity) or matrix
	Damping       float64                `json:"damping,omitempty"`
	Matrix        [][]float64            `json:"matrix,omitempty"`
	DirectionRule string                 `json:"directionRule,omitempty"` // SRSS (by default) or 30%
	Directions    []FemSpectrumDirection `json:"directions"`
}

// FemSpectrumDirection is one direction of a spectrum: the largest coefficient of each of its states, and a factor.
type FemSpectrumDirection struct {
	Name   string    `json:"name"`
	Factor float64   `json:"factor"`
	Peaks  []float64 `json:"peaks"`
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
	Parameters         []FemParameter   `json:"parameters,omitempty"`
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
	femAxes = map[string]bool{"time": true, "loadFactor": true, "parameter": true, "frequency": false, "case": false, "envelope": false,
		"parameters": true}
	// the components of each rule
	femRules = map[string][]string{
		"vonMises":     {"xx", "yy", "zz", "xy", "yz", "xz"},
		"principalMax": {"xx", "yy", "zz", "xy", "yz", "xz"},
		"principalMid": {"xx", "yy", "zz", "xy", "yz", "xz"},
		"principalMin": {"xx", "yy", "zz", "xy", "yz", "xz"},
		// in its plane: the larger and the smaller principal value of xx, yy, xy (the forces and the moments of a shell)
		"planeMax":  {"xx", "yy", "xy"},
		"planeMin":  {"xx", "yy", "xy"},
		"magnitude": {"x", "y", "z"},
	}
)

func femInterpolates(axis string, given *bool) bool {
	if given != nil && axis != "case" && axis != "envelope" && axis != "parameters" {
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
		if _, ok := femAxes[h.Axis]; !ok || h.Axis == "case" || h.Axis == "envelope" || h.Axis == "parameters" {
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
		} else if s.Axis == "envelope" && s.Last != s.First+1 {
			fail("sequence %q: an envelope has two steps, the smallest values and the largest", s.Name)
		}
	}
	c.checkParameters(name, fail)
	for _, s := range c.Spectra {
		name("spectrum", s.Name)
		known("spectrum "+s.Name, s.States)
		if err := c.checkSpectrum(&s); err != nil {
			fail("spectrum %q: %v", s.Name, err)
		}
	}
	for _, b := range c.Combinations {
		name("combination", b.Name)
		if _, err := c.actions(b.Factors); err != nil {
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
		return alone, fmt.Errorf("there is no combination %q", name)
	}
	return alone, nil
}

// checkSpectrum looks for what is wrong in a spectrum, whose states exist.
func (c *FemContent) checkSpectrum(s *FemSpectrum) error {
	n := len(s.States)
	switch s.Rule {
	case "SRSS":
	case "CQC":
		if !(s.Damping > 0 && s.Damping < 1) {
			return errors.New("CQC needs the damping, as a ratio (0.05)")
		}
		for _, id := range s.States {
			for _, state := range c.States {
				if state.ID == id && !(state.Frequency > 0) {
					return fmt.Errorf("CQC needs the frequency of the state %q", state.Name)
				}
			}
		}
	case "matrix":
		square := len(s.Matrix) == n
		for _, row := range s.Matrix {
			square = square && len(row) == n
		}
		if !square {
			return fmt.Errorf("matrix must have %d rows of %d numbers, as its states", n, n)
		}
		for i, row := range s.Matrix {
			for j, v := range row {
				if math.IsNaN(v) || math.IsInf(v, 0) || math.Abs(v-s.Matrix[j][i]) > 1e-6*(math.Abs(s.Matrix[i][i])+math.Abs(s.Matrix[j][j])) || i == j && v < 0 {
					return errors.New("matrix must be symmetric, with nothing negative in its diagonal")
				}
			}
		}
	default:
		return fmt.Errorf("there is no rule %q: CQC, SRSS or matrix", s.Rule)
	}
	if s.DirectionRule != "" && s.DirectionRule != "SRSS" && s.DirectionRule != "30%" {
		return fmt.Errorf("there is no directionRule %q: SRSS or 30%%", s.DirectionRule)
	}
	if len(s.Directions) == 0 {
		return errors.New("it has no directions")
	}
	for _, d := range s.Directions {
		if len(d.Peaks) != n {
			return fmt.Errorf("the direction %q has %d peaks, and %d states", d.Name, len(d.Peaks), n)
		}
		for _, v := range append([]float64{d.Factor}, d.Peaks...) {
			if math.IsNaN(v) || math.IsInf(v, 0) {
				return fmt.Errorf("the direction %q has a number that is %v", d.Name, v)
			}
		}
	}
	return nil
}

// femCQC is the correlation of two modes of the same damping, by their frequencies (Der Kiureghian, 1981).
func femCQC(fi, fj, damping float64) float64 {
	r := fj / fi
	k := 4 * damping * damping * r
	return 2 * k * (1 + r) * math.Sqrt(r) / ((1-r*r)*(1-r*r) + k*(1+r)*(1+r))
}

// FemQuadratic is the spectrum of a mix: E = Factor·√(φᵀ·W·φ) with the fields φ of States, one W for each direction
// that is not added up in the first one.
type FemQuadratic struct {
	States  []int
	Weights [][][]float64
	Factor  float64 // not negative
	Side    float64 // 1: the largest values, the linear part + E; -1: the smallest, − E
}

// quadratic prepares a spectrum with a factor, whose sign is the side.
func (c *FemContent) quadratic(s *FemSpectrum, factor float64) *FemQuadratic {
	n := len(s.States)
	frequency := make([]float64, n)
	for i, id := range s.States {
		for _, state := range c.States {
			if state.ID == id {
				frequency[i] = state.Frequency
			}
		}
	}
	q := &FemQuadratic{States: s.States, Factor: math.Abs(factor), Side: 1}
	if factor < 0 {
		q.Side = -1
	}
	for k, d := range s.Directions {
		if k == 0 || s.DirectionRule == "30%" {
			w := make([][]float64, n)
			for i := range w {
				w[i] = make([]float64, n)
			}
			q.Weights = append(q.Weights, w)
		}
		w := q.Weights[len(q.Weights)-1]
		for i := range n {
			for j := range n {
				rho := 0.0
				switch {
				case s.Rule == "matrix":
					rho = s.Matrix[i][j]
				case i == j:
					rho = 1
				case s.Rule == "CQC":
					rho = femCQC(frequency[i], frequency[j], s.Damping)
				}
				w[i][j] += d.Factor * d.Factor * rho * d.Peaks[i] * d.Peaks[j]
			}
		}
	}
	return q
}

// add adds the spectrum to the linear part of the values of a result.
func (q *FemQuadratic) add(out []float64, name string, values FemValues) error {
	n := len(q.States)
	fields := make([][]float32, n)
	for i, id := range q.States {
		v, err := values.State(name, id)
		if err != nil {
			return err
		}
		fields[i] = v
	}
	directions := make([][]float64, len(q.Weights))
	for k, w := range q.Weights {
		sum := make([]float64, len(out))
		for i, a := range fields {
			for j, b := range fields[:i+1] {
				f := w[i][j]
				if a == nil || b == nil || math.Abs(f) <= 1e-12*math.Sqrt(math.Abs(w[i][i]*w[j][j])) {
					continue
				}
				if i != j {
					f *= 2
				}
				for row := range sum {
					if row < len(a) && row < len(b) {
						sum[row] += f * float64(a[row]) * float64(b[row])
					} else {
						sum[row] = math.NaN()
					}
				}
			}
		}
		directions[k] = sum
	}
	one := make([]float64, len(directions))
	for row := range out {
		total := 0.0
		for k, sum := range directions {
			one[k] = math.Sqrt(math.Max(0, sum[row]))
			total += one[k]
		}
		// each direction whole, and the others at 30 %: the largest
		e := 0.0
		for _, v := range one {
			e = math.Max(e, v+0.3*(total-v))
		}
		out[row] += q.Side * q.Factor * e
	}
	return nil
}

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
	timed  []FemTimed      // along the time, or another axis
	// what moves with the variables: each one has its own, and no clock
	parametric []FemTimed
	spectrum   *FemSpectrum
	peak       float64 // its factor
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
			t := FemTimed{Name: c.Histories[i].Name, Factor: f, History: &c.Histories[i]}
			if t.History.Parameter != "" {
				a.parametric = append(a.parametric, t)
			} else {
				a.timed = append(a.timed, t)
			}
		}
	}
	for i := range c.Sequences {
		if f, ok := take(c.Sequences[i].Name); ok {
			t := FemTimed{Name: c.Sequences[i].Name, Factor: f, Sequence: &c.Sequences[i]}
			if t.Sequence.Axis == "parameters" {
				a.parametric = append(a.parametric, t)
			} else {
				a.timed = append(a.timed, t)
			}
		}
	}
	for i := range c.Spectra {
		if f, ok := take(c.Spectra[i].Name); ok {
			if a.spectrum != nil {
				return nil, fmt.Errorf("%q and %q do not go together: a combination has one spectrum", a.spectrum.Name, c.Spectra[i].Name)
			}
			a.spectrum, a.peak = &c.Spectra[i], f
		}
	}
	if len(left) > 0 {
		var unknown []string
		for name := range left {
			unknown = append(unknown, fmt.Sprintf("%q", name))
		}
		sort.Strings(unknown)
		return nil, fmt.Errorf("there is no state, history, sequence or spectrum %s", strings.Join(unknown, ", "))
	}
	for _, t := range append(a.timed[:len(a.timed):len(a.timed)], a.parametric...) {
		if t.Sequence != nil && !t.Sequence.Superposable && (t.Factor != 1 || len(a.timed)+len(a.parametric)+len(a.states) > 1 || a.spectrum != nil) {
			return nil, fmt.Errorf("the sequence %q is of a nonlinear analysis: it goes alone and with factor 1", t.Name)
		}
	}
	for _, t := range a.timed {
		// two of them share the clock; the load factors may go back, and are no clock
		if len(a.timed) > 1 && (t.Axis() != a.timed[0].Axis() || t.Axis() != "time") {
			return nil, fmt.Errorf("%q and %q do not go together: both must be along the time", a.timed[0].Name, t.Name)
		}
	}
	return a, nil
}

// Timed are the histories and sequences of a combination that go along an axis, without those that move with the
// variables (Parametric): none of both, and its values do not change.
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
	// a response spectrum, on one of its sides (nil: none)
	Spectrum *FemQuadratic
	// the values are the extremes of each component, of an envelope, which do not happen at once
	Extremes bool
	// where they come from, when something moves with the variables
	Place *FemPlace
}

// Sides are the two ends of a mix with a spectrum, the largest values and the smallest; without one, itself.
func (m *FemMix) Sides() []*FemMix {
	if m.Spectrum == nil {
		return []*FemMix{m}
	}
	var out []*FemMix
	for _, side := range []float64{1, -1} {
		q, mix := *m.Spectrum, *m
		q.Side = side
		mix.Spectrum = &q
		out = append(out, &mix)
	}
	return out
}

// StepMix is a step of a sequence by itself.
func (c *FemContent) StepMix(step int) *FemMix {
	mix := &FemMix{Steps: map[int]float64{step: 1}}
	for _, s := range c.Sequences {
		mix.Extremes = mix.Extremes || s.Axis == "envelope" && s.First <= step && step <= s.Last
	}
	return mix
}

// FemAxisData gives what the index of the set does not have: the values of the axis, and the coefficients of a history
// in one of its instants, by the id of the state.
type FemAxisData interface {
	AxisValues(t FemTimed) ([]float64, error)
	HistoryFrame(h *FemHistory, frame int) (map[int]float64, error)
	// Points gives the values of the variables in each step of a sequence, in the order of the parameters
	Points(s *FemSequence) ([][]float64, error)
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
// combination says another. given are the values of the variables: those left out have the one by default.
func (c *FemContent) Mix(b FemCombination, at *FemAt, given map[string]float64, data FemAxisData) (*FemMix, error) {
	a, err := c.actions(b.Factors)
	if err != nil {
		return nil, err
	}
	if err := c.checkGiven(given); err != nil {
		return nil, err
	}
	mix := &FemMix{States: map[int]float64{}, Steps: map[int]float64{}}
	for id, f := range a.states {
		mix.States[id] = f
	}
	if a.spectrum != nil {
		mix.Spectrum = c.quadratic(a.spectrum, a.peak)
	}
	if len(a.timed) > 1 && at != nil && !at.ByValue {
		return nil, fmt.Errorf("the combination %q has several histories: give the time", b.Name)
	}
	if len(a.parametric) > 0 {
		mix.Place = &FemPlace{Values: map[string]float64{}}
	}
	for _, t := range append(a.timed[:len(a.timed):len(a.timed)], a.parametric...) {
		last := t.Frames() - 1
		lo, hi, w := last, last, 0.0
		if t.Sequence != nil && t.Axis() == "parameters" {
			if err := c.mixPoint(mix, t, b, given, data); err != nil {
				return nil, err
			}
			continue
		}
		switch {
		case t.History != nil && t.History.Parameter != "":
			values, err := data.AxisValues(t)
			if err != nil {
				return nil, err
			}
			name := t.History.Parameter
			v := c.within(name, c.point(nil, given)[c.parameter(name)], values, mix.Place)
			mix.Place.Values[name] = v
			lo, hi, w = femAround(values, v)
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
				mix.Extremes = mix.Extremes || t.Axis() == "envelope"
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

// mixPoint adds the steps of a sequence for some values of the variables. Without them: the step that the combination
// says or that of the values by default, and if it has none, the first one.
func (c *FemContent) mixPoint(mix *FemMix, t FemTimed, b FemCombination, given map[string]float64, data FemAxisData) error {
	points, err := data.Points(t.Sequence)
	if err != nil {
		return err
	}
	if len(points) == 0 {
		return errFemNoPoints
	}
	var steps map[int]float64
	var place *FemPlace
	if len(given) == 0 {
		at := -1
		if b.Frame != nil {
			at = min(max(*b.Frame, 0), len(points)-1)
		} else if steps, place, err = c.locate(t.Sequence, points, nil); err != nil {
			at = 0
		}
		if at >= 0 {
			steps, place = map[int]float64{t.Sequence.First + at: 1}, &FemPlace{Kind: "calculated", Values: map[string]float64{}}
			for i, v := range points[at] {
				place.Values[c.Parameters[i].Name] = v
			}
		}
	} else if steps, place, err = c.locate(t.Sequence, points, given); err != nil {
		return err
	}
	for step, w := range steps {
		mix.Steps[step] += w * t.Factor
	}
	mix.Place.Family, mix.Place.Kind = place.Family, place.Kind
	mix.Place.Notices = append(mix.Place.Notices, place.Notices...)
	for name, v := range place.Values {
		mix.Place.Values[name] = v
	}
	return nil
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
	if m.Spectrum != nil || m.Extremes {
		return nil, fmt.Errorf("%s is not given with a spectrum or an envelope: it would need its components at the same instant, and their extremes happen at different ones", r.Name)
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
	refused := len(m.States) > 1 || len(m.States) == 1 && len(m.Steps) > 0 || m.Spectrum != nil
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
	if m.Spectrum != nil {
		if err := m.Spectrum.add(out, name, values); err != nil {
			return nil, err
		}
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
	if rule == "planeMax" || rule == "planeMin" {
		r := math.Hypot((v[0]-v[1])/2, v[2])
		if rule == "planeMin" {
			r = -r
		}
		return (v[0]+v[1])/2 + r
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
	switch rule {
	case "principalMid":
		angle -= 2 * math.Pi / 3
	case "principalMin":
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
