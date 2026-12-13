package fem

// The response spectra and the envelope of options.superposition (viewer_superposition.go).
//
//   - An entry of dynamics with an analysis "spectrum" gives its modes, as states, and a spectrum: the largest
//     coefficient of each of them in each direction of the earthquake. The largest response, E = √(Σᵢ Σⱼ ρᵢⱼ·pᵢ·pⱼ·φᵢ·φⱼ)
//     in each point, has no sign: a combination with it goes from its linear part − E to its linear part + E.
//   - The envelope is the least and the greatest value of each field in each point over some combinations, with all
//     the instants of their histories and the two ends of their spectra. They are two more entries of the file, the
//     steps "min" and "max" of a sequence, and not states: they do not add up with anything.
//
// Both are extremes of each component, which do not happen at once: nothing is derived from them (von Mises…).

import (
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"
)

// ViewerSpectrum is a quadratic rule over states.
type ViewerSpectrum struct {
	Name          string                    `json:"name"`
	Label         string                    `json:"label,omitempty"`
	States        []int                     `json:"states"`
	Rule          string                    `json:"rule"` // CQC or SRSS
	Damping       float64                   `json:"damping,omitempty"`
	DirectionRule string                    `json:"directionRule"` // SRSS or 30%
	Directions    []ViewerSpectrumDirection `json:"directions"`
}

type ViewerSpectrumDirection struct {
	Name   string    `json:"name"`
	Factor float64   `json:"factor"`
	Peaks  []float64 `json:"peaks"` // the largest coefficient of each state
}

// ViewerSequence is some entries of the file that are whole fields, one for each step.
type ViewerSequence struct {
	Name    string   `json:"name"`
	Label   string   `json:"label,omitempty"`
	Axis    string   `json:"axis"`
	Entries []int    `json:"entries"` // the first and the last k of "<field>__<k>"
	Labels  []string `json:"labels"`
	Loop    bool     `json:"loop"`
}

// envelopeOptions is options.superposition.envelope as read.
type envelopeOptions struct {
	name, label  string
	combinations []string // nil: all of them
}

const (
	defaultEnvelope = "envelope"
	// the products that an envelope along the time may take: some seconds
	maxEnvelopeSums = 5e9
)

func readEnvelope(c *object, names map[string]bool) *envelopeOptions {
	if !c.has("envelope") {
		return nil
	}
	e := &envelopeOptions{name: defaultEnvelope, label: "Envelope of the combinations"}
	if b, ok := c.get("envelope").(bool); ok {
		if !b {
			return nil
		}
	} else {
		o := newObject(c.at("envelope"), c.get("envelope"), c.e)
		if o.m == nil {
			return nil
		}
		if o.has("name") {
			e.name = o.str("name")
		}
		if o.has("label") {
			e.label = o.str("label")
		}
		for i, v := range o.array("combinations") {
			s, ok := v.(string)
			if !ok {
				o.fail("combinations", "[%d] must be the name of a combination", i)
			}
			e.combinations = append(e.combinations, s)
		}
		o.done()
	}
	if !viewerName.MatchString(e.name) || names[e.name] {
		c.fail("envelope", "its name %q must have 1 to 60 letters, digits, _ and -, and not be used by another", e.name)
	}
	names[e.name] = true
	return e
}

// viewerSpectral is the spectrum of a combination, with the coefficients of the states as written in the file.
type viewerSpectral struct {
	states  []int         // from 0
	weights [][][]float64 // of each direction; with SRSS all of them are added up in one
	factor  float64
}

// spectral gives that of a combination; nil: it has none.
func (c *superposed) spectral(b ViewerCombination) *viewerSpectral {
	for _, s := range c.spectra {
		f := b.Factors[s.Name]
		if f == 0 {
			continue
		}
		q := &viewerSpectral{factor: math.Abs(f)}
		n := len(s.States)
		for _, id := range s.States {
			q.states = append(q.states, id-1)
		}
		for k, d := range s.Directions {
			if k == 0 || s.DirectionRule == "30%" {
				w := make([][]float64, n)
				for i := range w {
					w[i] = make([]float64, n)
				}
				q.weights = append(q.weights, w)
			}
			w := q.weights[len(q.weights)-1]
			for i := range n {
				for j := range n {
					rho := 0.0
					if i == j {
						rho = 1
					} else if s.Rule == "CQC" {
						rho = cqc(c.states[s.States[i]-1].Frequency, c.states[s.States[j]-1].Frequency, s.Damping)
					}
					w[i][j] += d.Factor * d.Factor * rho * d.Peaks[i] * d.Peaks[j]
				}
			}
		}
		return q
	}
	return nil
}

// at is the largest response of a value, given that of each state as written in the file.
func (q *viewerSpectral) at(value func(state int) float64) float64 {
	if q == nil {
		return 0
	}
	y := make([]float64, len(q.states))
	for i, s := range q.states {
		y[i] = value(s)
	}
	var one []float64
	total := 0.0
	for _, w := range q.weights {
		sum := 0.0
		for i := range y {
			for j := range y {
				sum += w[i][j] * y[i] * y[j]
			}
		}
		e := math.Sqrt(math.Max(0, sum))
		one = append(one, e)
		total += e
	}
	top := 0.0
	for _, e := range one { // each direction whole, and the others at 30 %
		top = math.Max(top, e+0.3*(total-e))
	}
	return q.factor * top
}

// addSpectrum writes the spectrum of a response spectrum analysis, whose modes are the states ids.
func (x *viewerExporter) addSpectrum(s *system, d superposedDynamics, ids []int) {
	sp := x.m.dyn.spectrum
	out := ViewerSpectrum{Name: d.name, Label: d.label, States: ids, Rule: sp.modal, DirectionRule: sp.directions}
	if sp.modal == "CQC" {
		out.Damping = sp.xi
	}
	for c, name := range []string{"x", "y", "z"}[:x.m.Dim] {
		if sp.dirs[c] == 0 {
			continue
		}
		one := ViewerSpectrumDirection{Name: name, Factor: sp.dirs[c]}
		for _, peak := range s.peaks {
			one.Peaks = append(one.Peaks, peak[c]/sp.dirs[c])
		}
		out.Directions = append(out.Directions, one)
	}
	x.content.spectra = append(x.content.spectra, out)
}

// envelope is what the envelope of a file is made of.
type envelope struct {
	ViewerSequence
	combos []ViewerCombination
}

// setEnvelope chooses the combinations of the envelope, once they are written.
func (c *superposed) setEnvelope(o *envelopeOptions, given map[string]string) error {
	fail := func(format string, a ...any) error {
		return &ValidationError{[]FieldError{{"options.superposition.envelope", fmt.Sprintf(format, a...)}}}
	}
	if o == nil {
		return nil
	}
	e := &envelope{ViewerSequence: ViewerSequence{Name: o.name, Label: o.label, Axis: "envelope", Labels: []string{"min", "max"}}}
	e.Entries = []int{len(c.states) + 1, len(c.states) + 2}
	e.combos = c.combinations
	if o.combinations != nil {
		e.combos = nil
		for _, name := range o.combinations {
			if to, ok := given[name]; ok {
				name = to
			}
			i := slices.IndexFunc(c.combinations, func(b ViewerCombination) bool { return b.Name == name })
			if i < 0 {
				return fail("there is no combination %q", name)
			}
			e.combos = append(e.combos, c.combinations[i])
		}
	}
	if len(e.combos) == 0 {
		return fail("there are no combinations to take the extremes of")
	}
	c.envelope = e
	return nil
}

// moving are the coefficients of the states in the instants of the histories of a combination, and a name for them:
// with a single history they are those of a factor of 1, which is given apart, so that the combinations share them.
func (c *superposed) moving(b ViewerCombination) (key string, factor float64, frames func() [][]float64) {
	list := c.timed(b)
	if len(list) == 0 {
		return "", 0, nil
	}
	only := ViewerCombination{Factors: map[string]float64{}}
	factor = 1
	if len(list) == 1 {
		factor = b.Factors[list[0].Name]
		only.Factors[list[0].Name] = 1
	} else {
		for _, h := range list {
			only.Factors[h.Name] = b.Factors[h.Name]
		}
	}
	for _, name := range stringKeys(only.Factors) {
		key += fmt.Sprintf("%s %g ", name, only.Factors[name])
	}
	return key, factor, func() [][]float64 {
		var times []float64
		for _, h := range list {
			times = append(times, h.Values...)
		}
		slices.Sort(times)
		var out [][]float64
		for _, t := range slices.Compact(times) {
			out = append(out, c.at(only, t))
		}
		return out
	}
}

// envelopeSolver calculates the envelope of the fields of a file.
type envelopeSolver struct {
	x      *viewerExporter
	frames map[string][][]float64 // of each set of histories (moving)
}

func (x *viewerExporter) newEnvelope(fields []ViewerField) (*envelopeSolver, error) {
	if x.content == nil || x.content.envelope == nil || x.live {
		return nil, nil
	}
	e := &envelopeSolver{x: x, frames: map[string][][]float64{}}
	sums := 0.0
	for _, b := range x.content.envelope.combos {
		key, _, frames := x.content.moving(b)
		if key == "" || e.frames[key] != nil {
			continue
		}
		e.frames[key] = frames()
		moved := map[int]bool{}
		for _, h := range x.content.timed(b) {
			for _, id := range h.States {
				moved[id] = true
			}
		}
		sums += float64(len(e.frames[key]) * len(moved))
	}
	values := 0
	for _, v := range x.meshes {
		for _, f := range fields {
			if list := v.onPoints[f.ResultName]; list != nil {
				values += len(list[0])
			} else if list := v.onVertex[f.ResultName]; list != nil {
				values += len(list[0])
			}
		}
	}
	if sums *= float64(values); sums > maxEnvelopeSums {
		return nil, &SolveError{fmt.Sprintf("the envelope takes too long (%d values in each instant): keep fewer instants of the histories (output.every), or write fewer fields (options.fields)", values)}
	}
	return e, nil
}

// of gives the least and the greatest value of each point of a field, whose values in each state are list.
func (e *envelopeSolver) of(list [][]float64) (lo, hi []float64) {
	x, c := e.x, e.x.content
	n := len(list[0])
	sum := func(q, into []float64) {
		clear(into)
		for s, f := range q {
			if f == 0 {
				continue
			}
			f /= x.scales[s]
			for j, v := range list[s] {
				into[j] += f * v
			}
		}
	}
	// the extremes along the time of each set of histories
	swept := map[string][2][]float64{}
	value := make([]float64, n)
	for key, frames := range e.frames {
		var low, high []float64
		for _, q := range frames {
			sum(q, value)
			if low == nil {
				low, high = slices.Clone(value), slices.Clone(value)
				continue
			}
			for j, v := range value {
				low[j], high[j] = min(low[j], v), max(high[j], v)
			}
		}
		swept[key] = [2][]float64{low, high}
	}
	for _, b := range c.envelope.combos {
		still := ViewerCombination{Factors: maps.Clone(b.Factors)}
		for _, h := range c.timed(b) {
			delete(still.Factors, h.Name)
		}
		sum(c.at(still, 0), value)
		key, f, _ := c.moving(b)
		q := c.spectral(b)
		first := lo == nil
		if first {
			lo, hi = make([]float64, n), make([]float64, n)
		}
		for j, v := range value {
			low, high := v, v
			if key != "" {
				a, b := f*swept[key][0][j], f*swept[key][1][j]
				low, high = v+min(a, b), v+max(a, b)
			}
			if q != nil {
				peak := q.at(func(s int) float64 { return list[s][j] / x.scales[s] })
				low, high = low-peak, high+peak
			}
			if first || low < lo[j] {
				lo[j] = low
			}
			if first || high > hi[j] {
				hi[j] = high
			}
		}
	}
	return lo, hi
}

// onlyInFiles refuses to send in a message what only the Parquet files of the results can show.
func (c *superposed) onlyInFiles() error {
	what := ""
	if c.spectral(c.shown) != nil {
		what = "a combination with a response spectrum"
	} else if c.envelope != nil && c.shown.Name == c.envelope.Name {
		what = "the envelope"
	}
	if what == "" {
		return nil
	}
	return &ValidationError{[]FieldError{{"options.superposition.show", strings.TrimSpace(what + " is calculated from the results saved in the slide (fem.SaveToSlide), and not in a message: send its factors in femResultsModalValues")}}}
}
