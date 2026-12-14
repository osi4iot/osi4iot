package fem

// Several analyses of one linear structure in the same file of results (options.superposition): each load case is a
// state, and so is each vibration mode of its dynamic analyses; the response along the time is a history, the
// coefficients of the modes in each instant; and the combinations multiply cases and histories by factors. The viewer
// adds them up, so a combination that nobody thought of when the model was solved needs no other analysis.
//
//	options.superposition: true, or {
//	  dynamics: [{name, label, analysis, functions, loads, masses, output, correction}],
//	  combinations: [{name, label, factors}], envelope, show}
//
//   - Each load case is solved alone, with the stiffness factorised once. The prescribed displacements are not of any
//     case: they are the state "imposed", with factor 1 in every combination that does not say another.
//   - Each entry of dynamics is the same structure with other loads and masses, by a modal analysis (only its modes),
//     a transient by modal superposition (its modes and its history, which has its name) or a response spectrum (its
//     modes and their largest coefficients: viewer_envelope.go).
//   - Static correction: the modes left out answer to what excites them as the stiffness alone. A state for each
//     excitation (the base, each function of the loads) has that part of the fields, and its coefficient in the
//     history is the excitation.
//
// Only what is linear can be added up. The kinds of analysis that are not are refused, and the sum of all the states is
// compared with the analysis of all the loads together.

import (
	"context"
	"fmt"
	"maps"
	"math"
	"regexp"
	"slices"
	"strings"
)

// ViewerState is what one of the modes of the file is ("<field>__<id>").
type ViewerState struct {
	ID        int     `json:"id"`
	Name      string  `json:"name"`
	Label     string  `json:"label,omitempty"`
	Kind      string  `json:"kind"`                // load, vibration, correction or pod
	Frequency float64 `json:"frequency,omitempty"` // Hz
	Scale     float64 `json:"scale,omitempty"`     // of a vibration mode: what its field was divided by
}

// ViewerHistory is the coefficients of some states along the time.
type ViewerHistory struct {
	Name         string      `json:"name"`
	Label        string      `json:"label,omitempty"`
	Axis         string      `json:"axis"`
	Units        string      `json:"units"`
	States       []int       `json:"states"`
	Values       []float64   `json:"values"`
	Coefficients [][]float64 `json:"coefficients"`
	Duration     float64     `json:"duration,omitempty"`
	Loop         bool        `json:"loop"`
	peak         int         // the instant that moves most
}

// ViewerCombination is a factor for each state or history.
type ViewerCombination struct {
	Name    string             `json:"name"`
	Label   string             `json:"label,omitempty"`
	Factors map[string]float64 `json:"factors"`
	// the instant shown at first, from 0
	Frame *int `json:"frame,omitempty"`
}

// ViewerDerived is a result that the viewer calculates from its components once they are added up.
type ViewerDerived struct {
	Rule string            `json:"rule"` // vonMises or magnitude
	Of   map[string]string `json:"of"`
}

// superposition is options.superposition as read.
type superpositionOptions struct {
	dynamics []superposedDynamics
	combos   []ViewerCombination
	envelope *envelopeOptions
	show     string
}

type superposedDynamics struct {
	name, label string
	path        string
	given       map[string]any // the keys that replace those of the model
	masses      []any          // added to those of the model
	correction  bool
}

// superposed is what the states of a file are.
type superposed struct {
	states       []ViewerState
	histories    []ViewerHistory
	spectra      []ViewerSpectrum
	envelope     *envelope // nil: none
	combinations []ViewerCombination
	shown        ViewerCombination
	names        map[string]bool   // those used
	byGiven      map[string]string // the name in the file of each load case, as the model calls it
	cases        []string          // the load cases, as the model calls them
	results      map[string]*Result
}

const (
	imposedState     = "imposed"
	maxSuperposed    = 1000 // states
	superposedFrames = 200  // of the animation, and the instants that give the ranges
)

var (
	viewerName    = regexp.MustCompile(`^[A-Za-z0-9_-]{1,60}$`)
	notViewerName = regexp.MustCompile(`[^A-Za-z0-9_-]+`)
)

func readSuperposition(o *object) *superpositionOptions {
	if !o.has("superposition") {
		return nil
	}
	out := &superpositionOptions{}
	if b, ok := o.get("superposition").(bool); ok {
		if !b {
			return nil
		}
		return out
	}
	c := newObject(o.at("superposition"), o.get("superposition"), o.e)
	if c.m == nil {
		return nil
	}
	names := map[string]bool{imposedState: true}
	name := func(d *object) string {
		s := d.str("name")
		if !viewerName.MatchString(s) {
			d.fail("name", "is required: 1 to 60 letters, digits, _ and -")
		} else if names[s] {
			d.fail("name", "the name %q is used twice, or is of the platform", s)
		}
		names[s] = true
		return s
	}
	c.objects("dynamics", func(d *object) {
		x := superposedDynamics{name: name(d), label: d.str("label"), path: d.path, given: map[string]any{}, correction: true}
		for _, k := range []string{"analysis", "functions", "loads", "output"} {
			if d.has(k) {
				x.given[k] = d.get(k)
			}
		}
		x.masses = d.array("masses")
		if d.has("correction") {
			b, ok := d.get("correction").(bool)
			if !ok {
				d.fail("correction", "must be true or false")
			}
			x.correction = b
		}
		if _, ok := x.given["analysis"].(map[string]any); !ok {
			d.fail("analysis", `is required: {"type": "modal", …} {"type": "transient", "method": "modal", …} or {"type": "spectrum", …}`)
		}
		out.dynamics = append(out.dynamics, x)
	})
	c.objects("combinations", func(d *object) {
		b := ViewerCombination{Name: name(d), Label: d.str("label"), Factors: map[string]float64{}}
		f := newObject(d.at("factors"), d.get("factors"), d.e)
		for _, k := range stringKeys(f.m) {
			b.Factors[k], _ = f.num(k)
		}
		if len(f.m) == 0 {
			d.fail("factors", `is required: the factor of each load case, history and spectrum, {"G": 1, "Q": 0.3, "quake": 1}`)
		}
		out.combos = append(out.combos, b)
	})
	out.envelope = readEnvelope(c, names)
	out.show = c.str("show")
	c.done()
	return out
}

// unique gives a name for the file from any text, not used yet.
func (c *superposed) unique(text string) string {
	base := strings.Trim(notViewerName.ReplaceAllString(text, "_"), "_")
	if base == "" {
		base = "state"
	}
	base = base[:min(len(base), 55)]
	name := base
	for i := 2; c.names[name]; i++ {
		name = fmt.Sprintf("%s_%d", base, i)
	}
	c.names[name] = true
	return name
}

// superposable refuses what is not linear.
func (m *Model) superposable() error {
	fail := func(path, format string, a ...any) error {
		return &ValidationError{[]FieldError{{path, fmt.Sprintf(format, a...)}}}
	}
	const only = "options.superposition adds up analyses: it only takes "
	switch {
	case !m.structural() || m.thermal != nil || m.mem != nil:
		return fail("problem", only+"structures")
	case m.Analysis != "static":
		return fail("analysis.type", only+"a static model; the dynamic analyses go in options.superposition.dynamics")
	case m.geo.on:
		return fail("analysis.geometry", only+"linear models")
	case m.plastic:
		return fail("analysis", only+"elastic models, without plasticity")
	case m.uni != nil:
		return fail("supports", only+"what works both ways, without one-way bars, supports, springs or contact")
	case m.contactNL:
		return fail("contacts", only+"models without nonlinear contact")
	}
	return nil
}

// dynamicModel is the same structure with the analysis, loads and masses of an entry of dynamics.
func (m *Model) dynamicModel(d superposedDynamics) (*Model, error) {
	src, ok := m.source.(map[string]any)
	if !ok || isSopy(src) {
		return nil, &ValidationError{[]FieldError{{d.path, "the model must be given as an object of go.fem"}}}
	}
	given := maps.Clone(src)
	for _, k := range []string{"loads", "loadCases", "combinations", "functions", "output", "initial"} {
		delete(given, k)
	}
	maps.Copy(given, d.given)
	// the divisions and the theory of the bars are those of the static analysis: the results have the same places
	analysis := maps.Clone(d.given["analysis"].(map[string]any))
	delete(analysis, "frameDivisions")
	delete(analysis, "shearDeformation")
	if old, ok := src["analysis"].(map[string]any); ok {
		for _, k := range []string{"frameDivisions", "shearDeformation"} {
			if v, ok := old[k]; ok {
				analysis[k] = v
			}
		}
	}
	given["analysis"] = analysis
	if supports, ok := src["supports"].([]any); ok { // (a response spectrum refuses those with a value)
		given["supports"] = withoutValues(supports)
	}
	if len(d.masses) > 0 {
		own, _ := src["masses"].([]any)
		given["masses"] = append(slices.Clone(own), d.masses...)
	}
	dm, err := Parse(given)
	if bad, ok := err.(*ValidationError); ok {
		out := &ValidationError{}
		for _, f := range bad.Errors {
			out.Errors = append(out.Errors, FieldError{d.path + "." + f.Path, f.Message})
		}
		return nil, out
	}
	if err != nil {
		return nil, err
	}
	if dm.Analysis != "modal" && dm.Analysis != "spectrum" && !(dm.Analysis == "transient" && dm.dyn.method == "modal") {
		return nil, &ValidationError{[]FieldError{{d.path + ".analysis", `must be "modal", "spectrum", or "transient" with "method": "modal": the response is added up by its modes`}}}
	}
	if dm.geo.on || dm.plastic || dm.uni != nil || dm.contactNL {
		return nil, &ValidationError{[]FieldError{{d.path + ".analysis", "must be linear"}}}
	}
	dm.Stations = m.Stations
	dm.dyn.residual = d.correction
	// the prescribed displacements are a state of their own
	dm.holdSupports()
	return dm, nil
}

// withoutValues gives some supports with their prescribed displacements as 0: they are a state of their own.
func withoutValues(supports []any) []any {
	out := slices.Clone(supports)
	for i, v := range out {
		support, _ := v.(map[string]any)
		fix, ok := support["fix"].(map[string]any)
		if !ok {
			continue
		}
		support, fix = maps.Clone(support), maps.Clone(fix)
		for dof, value := range fix {
			if _, is := toNumber(value); is {
				fix[dof] = 0.0
			}
		}
		support["fix"] = fix
		out[i] = support
	}
	return out
}

// holdSupports makes 0 the prescribed displacements; restore gives them back, and moved tells whether there were any.
func (m *Model) holdSupports() (restore func(), moved bool) {
	type value struct {
		node, dof int
		v         float64
	}
	var was []value
	for n, dofs := range m.fixed {
		for d, v := range dofs {
			if v != 0 {
				was = append(was, value{n, d, v})
			}
		}
	}
	for _, x := range was {
		m.fixed[x.node][x.dof] = 0
	}
	return func() {
		for _, x := range was {
			m.fixed[x.node][x.dof] = x.v
		}
	}, len(was) > 0
}

// sameCuts divides the bars of all the models at the places where any of them is.
func sameCuts(models []*Model) {
	for k, el := range models[0].elems {
		var at []float64
		for _, m := range models {
			at = append(at, m.elems[k].cuts...)
		}
		if len(at) == 0 {
			continue
		}
		slices.Sort(at)
		cuts := at[:1]
		for _, x := range at[1:] {
			if x-cuts[len(cuts)-1] > 1e-9 {
				cuts = append(cuts, x)
			}
		}
		cuts[len(cuts)-1] = 1
		for _, m := range models {
			m.elems[k].cuts = cuts
		}
		el.cuts = cuts
	}
}

// buildSuperposed is buildViewer with options.superposition.
func buildSuperposed(ctx context.Context, m *Model, opt Options, p *viewerOptions, done func(*viewerExporter, *Result) error) error {
	if err := m.superposable(); err != nil {
		return err
	}
	if p.hasTime {
		return &ValidationError{[]FieldError{{"options.time", "is not used with options.superposition: the viewer chooses the instant"}}}
	}
	if p.frequency > 0 {
		return &ValidationError{[]FieldError{{"options.frequency", "is not used with options.superposition"}}}
	}
	if p.animation != nil && p.animation.mode > 0 {
		return &ValidationError{[]FieldError{{"options.animation.mode", "is not used with options.superposition"}}}
	}
	models := []*Model{m}
	for _, d := range p.superpose.dynamics {
		dm, err := m.dynamicModel(d)
		if err != nil {
			return err
		}
		models = append(models, dm)
	}
	sameCuts(models)

	c := &superposed{names: map[string]bool{imposedState: true}, byGiven: map[string]string{}, results: map[string]*Result{}}
	for _, d := range p.superpose.dynamics {
		c.names[d.name] = true
	}
	for _, b := range p.superpose.combos {
		c.names[b.Name] = true
	}
	if e := p.superpose.envelope; e != nil {
		c.names[e.name] = true
	}
	x := &viewerExporter{m: m, p: p, content: c}

	// The cases. Those of the dynamic analyses are there with factor 0: the bars have the same stations in all.
	const dynamicCase = "\x00dynamic"
	if m.baseCases != nil { // analysed before: it has the loads of a combination
		m.cases, m.follows, m.current = m.baseCases, m.baseFollows, 0
		m.loadCase(0)
		m.baseCases, m.baseFollows = nil, nil
	}
	saved := m.cases
	m.saveCase()
	m.cases = slices.Clone(m.cases)
	for _, dm := range models[1:] {
		for _, l := range dm.cases {
			l.name, l.function, l.fixed = dynamicCase, "", false
			m.cases = append(m.cases, l)
		}
	}
	m.superposed = true
	defer func() {
		m.cases, m.superposed, m.reuse, m.baseCases, m.baseFollows = saved, false, nil, nil, nil
		m.loadCase(0)
	}()
	seen := map[string]bool{dynamicCase: true, "": len(m.caseNames) > 0 || m.loadCount == 0}
	for _, l := range m.cases {
		if !seen[l.name] {
			seen[l.name] = true
			c.cases = append(c.cases, l.name)
		}
	}

	var systems []*system
	defer func() {
		for _, s := range systems {
			s.release()
		}
	}()
	solve := func(factors map[string]float64) (*system, *Result, error) {
		restore := m.combine(combination{factors: factors})
		defer restore()
		s, r, err := runOne(ctx, m, opt)
		if err != nil {
			return nil, nil, err
		}
		systems = append(systems, s)
		return s, r, nil
	}
	state := func(s *system, r *Result, info ViewerState) {
		x.s = s
		x.addState(r)
		info.ID = len(x.states)
		c.states = append(c.states, info)
	}
	supports, moved := m.holdSupports()
	defer supports()
	all := map[string]float64{}
	for _, given := range c.cases {
		all[given] = 1
		s, r, err := solve(map[string]float64{given: 1})
		if err != nil {
			return fmt.Errorf("load case %q: %w", given, err)
		}
		text := given
		if text == "" {
			text = "loads"
		}
		name := c.unique(text)
		c.byGiven[given] = name
		label := ""
		if k := m.kinds[given]; k != nil {
			label = k.label
		}
		if label == "" && name != given {
			label = text
		}
		state(s, r, ViewerState{Name: name, Label: label, Kind: "load"})
	}
	supports()
	if moved {
		s, r, err := solve(nil)
		if err != nil {
			return err
		}
		state(s, r, ViewerState{Name: imposedState, Label: "Prescribed displacements", Kind: "load"})
	}
	whole, r, err := solve(all)
	if err != nil {
		return err
	}
	if err := x.addsUp(whole); err != nil {
		return err
	}

	// The modes and the histories.
	for i, d := range p.superpose.dynamics {
		dm := models[i+1]
		ds, dr, err := run(ctx, dm, opt)
		if err != nil {
			return fmt.Errorf("%s: %w", d.name, err)
		}
		systems = append(systems, ds)
		for k, f := range ds.frames { // the jumps of the point loads of the others
			maps.Copy(f.point, whole.frames[k].point)
		}
		x.m = dm
		x.addDynamics(ds, dr, d, i)
		x.m = m
		c.results[d.name] = dr
	}
	x.s = whole
	if len(x.states) == 0 {
		return &ValidationError{[]FieldError{{"options.superposition", "there is nothing to add up: the model has no loads and there are no dynamics"}}}
	}
	if len(x.states) > maxSuperposed {
		return &SolveError{fmt.Sprintf("there are %d states, more than %d", len(x.states), maxSuperposed)}
	}
	if err := c.combine(m, p.superpose); err != nil {
		return err
	}
	if err := x.checkSize(); err != nil {
		return err
	}
	x.superposedCoefficients()
	x.build()
	return done(x, r)
}

// addsUp compares the sum of the states found so far with the analysis of all of them together.
func (x *viewerExporter) addsUp(s *system) error {
	var top, off float64
	for d := range s.u {
		if d%6 >= 3 {
			continue
		}
		sum := 0.0
		for i := range x.states {
			sum += x.states[i].u[d]
		}
		top, off = math.Max(top, math.Abs(s.u[d])), math.Max(off, math.Abs(s.u[d]-sum))
		for i := range x.states {
			top = math.Max(top, math.Abs(x.states[i].u[d]))
		}
	}
	if off > 1e-6*top {
		return &SolveError{fmt.Sprintf("the load cases do not add up (their sum differs by %.2g of the largest displacement from the analysis of all the loads): something in the model is not linear", off/top)}
	}
	return nil
}

// addDynamics makes a state of each mode, and of each static correction, and the history of the response.
func (x *viewerExporter) addDynamics(s *system, r *Result, d superposedDynamics, index int) {
	c := x.content
	x.s = s
	put := func(u []float64) {
		for i := range s.u {
			s.u[i] = 0
		}
		for e, dof := range s.dofOf {
			s.u[dof] = u[e]
		}
	}
	var ids []int
	// the corrections first: the modes take the loads away
	type correction struct {
		state viewerState
		at    func(t float64) float64
		label string
	}
	var corrections []correction
	for _, k := range s.residuals {
		put(globalCopy(s.skew, k.u))
		k.loads()
		x.addState(s.result())
		n := len(x.states) - 1
		corrections = append(corrections, correction{x.states[n], k.at, k.label})
		x.states = x.states[:n]
	}
	s.clearLoads()
	for i, p := range s.pairs {
		if p.rigid && x.m.Analysis == "spectrum" { // it has no peak
			continue
		}
		f := p.omega() / (2 * math.Pi)
		put(globalCopy(s.skew, p.phi))
		// the modes of an analysis before, with the same masses (an earthquake in another direction)
		if id := x.sameMode(f, s.u); id > 0 && index > 0 {
			ids = append(ids, id)
			continue
		}
		x.addState(s.result())
		name := fmt.Sprintf("mode_%d", i+1)
		if c.names[name] {
			name = fmt.Sprintf("%s_mode_%d", d.name, i+1)
		}
		info := ViewerState{ID: len(x.states), Name: c.unique(name), Label: fmt.Sprintf("Mode %d (%.3g Hz)", i+1, f), Kind: "vibration", Frequency: round6(f)}
		c.states = append(c.states, info)
		ids = append(ids, info.ID)
	}
	for _, k := range corrections {
		x.states = append(x.states, k.state)
		info := ViewerState{ID: len(x.states), Name: c.unique(d.name + "_residual"), Label: "Static correction, " + k.label, Kind: "correction"}
		c.states = append(c.states, info)
		ids = append(ids, info.ID)
	}
	if x.m.Analysis == "spectrum" {
		x.addSpectrum(s, d, ids)
	}
	if x.m.Analysis != "transient" {
		return
	}
	h := ViewerHistory{Name: d.name, Label: d.label, Axis: "time", Units: "s", States: ids, Values: r.Time, Loop: true}
	if a := x.p.animation; a != nil {
		h.Duration, h.Loop = a.duration, a.loop
	}
	for i, t := range r.Time {
		q := slices.Clone(r.ModalCoords[i])
		for _, k := range corrections {
			q = append(q, k.at(t))
		}
		h.Coefficients = append(h.Coefficients, q)
	}
	c.histories = append(c.histories, h)
}

// sameMode finds a vibration state with this frequency and displacements.
func (x *viewerExporter) sameMode(f float64, u []float64) int {
next:
	for _, s := range x.content.states {
		if s.Kind != "vibration" || math.Abs(s.Frequency-f) > 1e-5*f {
			continue
		}
		top := 0.0
		for _, v := range u {
			top = math.Max(top, math.Abs(v))
		}
		for d, v := range x.states[s.ID-1].u {
			if math.Abs(v-u[d]) > 1e-7*top {
				continue next
			}
		}
		return s.ID
	}
	return 0
}

// combine writes the combinations: those of the options, and those of the model.
func (c *superposed) combine(m *Model, p *superpositionOptions) error {
	known := map[string]bool{}
	for _, s := range c.states {
		known[s.Name] = true
	}
	for _, h := range c.histories {
		known[h.Name] = true
	}
	spectra := map[string]bool{}
	for _, s := range c.spectra {
		known[s.Name], spectra[s.Name] = true, true
	}
	add := func(b ViewerCombination, path string) error {
		factors := map[string]float64{}
		for _, k := range stringKeys(b.Factors) {
			name := k
			if s, ok := c.byGiven[k]; ok {
				name = s
			} else if !known[k] {
				if m.kinds[k] != nil { // a case declared without loads
					continue
				}
				return &ValidationError{[]FieldError{{path + ".factors." + k, "there is no load case, history, spectrum or state with that name (they are " + strings.Join(stringKeys(known), ", ") + ")"}}}
			}
			if v := b.Factors[k]; v != 0 {
				factors[name] = v
			}
		}
		n := 0
		for name := range factors {
			if spectra[name] {
				n++
			}
		}
		if n > 1 {
			return &ValidationError{[]FieldError{{path + ".factors", "a combination has one spectrum: give the directions of the earthquake in the same one (analysis.directions)"}}}
		}
		if _, given := b.Factors[imposedState]; !given && known[imposedState] {
			factors[imposedState] = 1
		}
		if len(factors) == 0 {
			return nil // nothing acts in it
		}
		b.Factors = factors
		c.combinations = append(c.combinations, b)
		return nil
	}
	for i, b := range p.combos {
		if err := add(b, fmt.Sprintf("options.superposition.combinations[%d]", i)); err != nil {
			return err
		}
	}
	shown := p.show
	given := map[string]string{} // the name in the file of the combinations of the model
	for _, b := range m.combos {
		if len(b.factors) == 1 && b.factors[b.name] == 1 && b.rule == "" { // a case alone: its state
			if b.name == m.showCombo && shown == "" {
				shown = c.byGiven[b.name]
			}
			continue
		}
		name := c.unique(b.name)
		given[b.name] = name
		if shown == b.name || shown == "" && b.name == m.showCombo {
			shown = name
		}
		if err := add(ViewerCombination{Name: name, Label: b.name + ": " + b.expression(), Factors: b.factors}, "combinations"); err != nil {
			return err
		}
	}
	if err := c.setEnvelope(p.envelope, given); err != nil {
		return err
	}
	if c.envelope != nil {
		known[c.envelope.Name] = true
	}
	if s, ok := c.byGiven[shown]; ok {
		shown = s
	}
	switch {
	case shown != "":
	case len(c.combinations) > 0:
		shown = c.combinations[0].Name
	case len(c.histories) > 0 && len(c.cases) == 0:
		shown = c.histories[0].Name
	default:
		shown = c.states[0].Name
	}
	for _, b := range c.combinations {
		if b.Name == shown {
			c.shown = b
			return nil
		}
	}
	if !known[shown] {
		return &ValidationError{[]FieldError{{"options.superposition.show", fmt.Sprintf("there is no combination, load case, history or spectrum %q", shown)}}}
	}
	c.shown = ViewerCombination{Name: shown, Factors: map[string]float64{shown: 1}}
	return nil
}

// timed are the histories that act in a combination.
func (c *superposed) timed(b ViewerCombination) []*ViewerHistory {
	var out []*ViewerHistory
	for i := range c.histories {
		if b.Factors[c.histories[i].Name] != 0 {
			out = append(out, &c.histories[i])
		}
	}
	return out
}

// at gives the coefficients of the states, as written, at an instant.
func (c *superposed) at(b ViewerCombination, t float64) []float64 {
	q := make([]float64, len(c.states))
	for i, s := range c.states {
		q[i] = b.Factors[s.Name]
	}
	for _, h := range c.timed(b) {
		f, n := b.Factors[h.Name], len(h.Values)
		i, found := slices.BinarySearch(h.Values, t)
		lo, hi, w := i, i, 0.0
		switch {
		case i >= n:
			lo, hi = n-1, n-1
		case !found && i > 0:
			lo = i - 1
			w = (t - h.Values[lo]) / (h.Values[hi] - h.Values[lo])
		}
		for k, id := range h.States {
			q[id-1] += f * lerp(h.Coefficients[lo][k], h.Coefficients[hi][k], w)
		}
	}
	return q
}

// superposedCoefficients is setCoefficients and animate of a superposition.
func (x *viewerExporter) superposedCoefficients() {
	c := x.content
	n := len(x.states)
	x.scales = make([]float64, n)
	largest := make([]float64, n)
	for i, st := range x.states {
		x.scales[i] = 1
		for d, v := range st.u {
			if d%6 < 3 {
				largest[i] = math.Max(largest[i], math.Abs(v))
			}
		}
		if c.states[i].Kind == "vibration" {
			if x.p.normalize == "max" && largest[i] > 0 {
				x.scales[i] = largest[i]
			}
			c.states[i].Scale = round6(x.scales[i])
		}
	}
	for j := range c.histories {
		h := &c.histories[j]
		best := -1.0
		for i, q := range h.Coefficients {
			moved := 0.0
			for k, id := range h.States {
				moved += math.Abs(q[k]) * largest[id-1]
				q[k] = round6(q[k] * x.scales[id-1])
			}
			if moved > best {
				best, h.peak = moved, i
			}
		}
	}
	for _, s := range c.spectra {
		for _, d := range s.Directions {
			for k, id := range s.States {
				d.Peaks[k] = round6(d.Peaks[k] * x.scales[id-1])
			}
		}
	}
	peak := func(b *ViewerCombination) float64 {
		list := c.timed(*b)
		if len(list) == 0 {
			return 0
		}
		if len(list) > 1 { // they share the clock: the end, as the viewer
			last := 0.0
			for _, h := range list {
				last = math.Max(last, h.Values[len(h.Values)-1])
			}
			return last
		}
		frame := list[0].peak
		b.Frame = &frame
		return list[0].Values[frame]
	}
	for i := range c.combinations {
		peak(&c.combinations[i])
	}
	x.coefs = c.at(c.shown, peak(&c.shown))
	x.spectral = c.spectral(c.shown)
	x.combos = [][]float64{x.coefs}
	if e := c.envelope; e != nil && c.shown.Name == e.Name { // the size of the diagrams
		for _, b := range e.combos {
			x.combos = append(x.combos, c.at(b, peak(&b)))
		}
	}
	list := c.timed(c.shown)
	if len(list) == 0 {
		return
	}
	// along the instants of the longest history
	clock := list[0].Values
	for _, h := range list[1:] {
		if h.Values[len(h.Values)-1] > clock[len(clock)-1] {
			clock = h.Values
		}
	}
	if len(clock) < 2 {
		return
	}
	sample := func(n int) (times []float64, frames [][]float64) {
		n = min(n, len(clock))
		for i := range n {
			t := clock[int(math.Round(float64(i)*float64(len(clock)-1)/float64(n-1)))]
			q := c.at(c.shown, t)
			for k := range q {
				q[k] = round6(q[k])
			}
			times, frames = append(times, t), append(frames, q)
		}
		return times, frames
	}
	_, frames := sample(superposedFrames)
	x.combos = append(x.combos, frames...)
	if x.p.still {
		return
	}
	a := &viewerAnimationOptions{loop: true}
	if x.p.animation != nil {
		a = x.p.animation
	}
	count := a.frames
	if count == 0 {
		count = superposedFrames
	}
	anim := &ViewerAnimation{Kind: "transient", Duration: a.duration, Loop: a.loop}
	if anim.Duration == 0 {
		anim.Duration = 8
	}
	anim.Times, anim.Frames = sample(count)
	x.animation = anim
}

// caseArrows draws the loads of each case in a mesh of its own, which the viewer only shows when the case acts.
func (x *viewerExporter) caseArrows(size float64, centre vec3) {
	for _, given := range x.content.cases {
		restore := x.m.combine(combination{factors: map[string]float64{given: 1}})
		name := x.content.byGiven[given]
		s := symbolMesh{x: x, v: x.mesh("_loads_" + name)}
		s.v.symbols, s.v.of = "loads", []string{name}
		x.loadArrows(s, size)
		s.filled(centre)
		restore()
	}
}

// derivedFields are the results that the viewer calculates: the principal forces and moments of the shells and, with
// options.superposition, what does not add up, the size of the displacement and the von Mises stresses (those of the
// shells from the stresses of their faces, which are only written for that).
func (x *viewerExporter) derivedFields(used []ViewerField) []ViewerField {
	has := map[string]bool{}
	for _, f := range used {
		has[f.ResultName] = true
	}
	var out []ViewerField
	units := map[string]string{"magnitude": "m", "vonMises": "Pa", "planeMax": "Pa", "planeMin": "Pa", "principalMax": "Pa", "principalMid": "Pa", "principalMin": "Pa"}
	add := func(name, rule string, of map[string]string) {
		if x.p.only == nil || x.p.only[name] {
			f := ViewerField{ResultName: name, Units: units[rule], Derived: &ViewerDerived{rule, of}}
			if v := shellPrincipal[name]; v != nil {
				f.Units, f.Description = v.units, v.description
				f.Vector = &ViewerVector{map[string]string{"planeMax": "principalMax", "planeMin": "principalMin"}[rule], of}
			}
			out = append(out, f)
		}
	}
	for _, name := range shellPrincipalNames {
		v := shellPrincipal[name]
		if has[v.of["xx"]] && has[v.of["yy"]] && has[v.of["xy"]] {
			add(name, v.rule, v.of)
		}
	}
	of := map[string]string{}
	for k, name := range solidStress {
		if has[name] {
			of[k] = name
		}
	}
	solid := of["xx"] != "" && of["yy"] != "" && of["xy"] != ""
	if solid {
		// in 2D those of its plane; in a body of revolution also the hoop one counts
		if x.m.Dim == 3 || x.m.axisymmetric() && of["zz"] != "" {
			for i, rule := range []string{"principalMax", "principalMid", "principalMin"} {
				add(solidPrincipalNames[i], rule, of)
			}
		} else {
			plane := map[string]string{"xx": of["xx"], "yy": of["yy"], "xy": of["xy"]}
			add("Stress_S1", "planeMax", plane)
			add("Stress_S2", "planeMin", plane)
		}
	}
	if x.content == nil {
		return out
	}
	for _, face := range []string{"Top", "Bottom"} {
		if of := shellFaceComponents(face); has[of["xx"]] {
			add("Shell_"+face+"_Von_Mises", "vonMises", of)
		}
	}
	if has[dispFields[0]] {
		add("Disp_Magnitude", "magnitude", map[string]string{"x": dispFields[0], "y": dispFields[1], "z": dispFields[2]})
	}
	if solid {
		add("Von_Mises", "vonMises", of)
	}
	return out
}

// principalValues are the eigenvalues of a symmetric tensor, the largest first.
func principalValues(xx, yy, zz, xy, yz, xz float64) [3]float64 {
	mean := (xx + yy + zz) / 3
	a, b, c := xx-mean, yy-mean, zz-mean
	p := math.Sqrt((a*a + b*b + c*c + 2*(xy*xy+yz*yz+xz*xz)) / 6)
	if p == 0 || math.IsNaN(p) {
		return [3]float64{mean + p, mean + p, mean + p}
	}
	det := a*(b*c-yz*yz) - xy*(xy*c-yz*xz) + xz*(xy*yz-b*xz)
	angle := math.Acos(math.Min(1, math.Max(-1, det/(2*p*p*p)))) / 3
	return [3]float64{mean + 2*p*math.Cos(angle), mean + 2*p*math.Cos(angle-2*math.Pi/3), mean + 2*p*math.Cos(angle+2*math.Pi/3)}
}

// value calculates a derived result from its components.
func (d *ViewerDerived) value(c map[string]float64) float64 {
	switch d.Rule {
	case "magnitude":
		return math.Sqrt(c["x"]*c["x"] + c["y"]*c["y"] + c["z"]*c["z"])
	case "planeMax":
		return (c["xx"]+c["yy"])/2 + math.Hypot((c["xx"]-c["yy"])/2, c["xy"])
	case "planeMin":
		return (c["xx"]+c["yy"])/2 - math.Hypot((c["xx"]-c["yy"])/2, c["xy"])
	case "principalMax", "principalMid", "principalMin":
		s := principalValues(c["xx"], c["yy"], c["zz"], c["xy"], c["yz"], c["xz"])
		return s[map[string]int{"principalMax": 0, "principalMid": 1, "principalMin": 2}[d.Rule]]
	}
	a, b, e := c["xx"]-c["yy"], c["yy"]-c["zz"], c["zz"]-c["xx"]
	return math.Sqrt(0.5*(a*a+b*b+e*e) + 3*(c["xy"]*c["xy"]+c["yz"]*c["yz"]+c["xz"]*c["xz"]))
}

// derivedCombos are the coefficients that give the range of the derived results: those shown or, when they have no such
// results (a spectrum, the envelope), those of the combinations that have them.
func (x *viewerExporter) derivedCombos() [][]float64 {
	c := x.content
	if c == nil {
		return x.combos
	}
	if x.spectral == nil && (c.envelope == nil || c.shown.Name != c.envelope.Name) {
		return x.combos
	}
	var out [][]float64
	for _, b := range c.combinations {
		if c.spectral(b) == nil {
			t := 0.0
			if list := c.timed(b); len(list) > 0 && b.Frame != nil {
				t = list[0].Values[*b.Frame]
			}
			out = append(out, c.at(b, t))
		}
	}
	if len(out) == 0 { // each state alone
		for i := range c.states {
			if c.states[i].Kind == "load" {
				q := make([]float64, len(c.states))
				q[i] = 1
				out = append(out, q)
			}
		}
	}
	return out
}

// derivedRange is the least and the greatest value of a derived result in what the file shows.
func (x *viewerExporter) derivedRange(f ViewerField) (lo, hi float64) {
	first := true
	for _, v := range x.meshes {
		lists := map[string][][]float64{}
		for k, name := range f.Derived.Of {
			if list := v.onPoints[name]; list != nil {
				lists[k] = list
			} else if list := v.onVertex[name]; list != nil {
				lists[k] = list
			}
		}
		if v.symbols != "" || len(lists) < len(f.Derived.Of) {
			continue
		}
		count := 0
		for _, list := range lists {
			count = len(list[0])
		}
		for _, q := range x.derivedCombos() {
			for j := range count {
				c := map[string]float64{}
				for k, list := range lists {
					for s := range list {
						if q[s] != 0 {
							c[k] += q[s] / x.scales[s] * list[s][j]
						}
					}
				}
				y := f.Derived.value(c)
				if first || y < lo {
					lo = y
				}
				if first || y > hi {
					hi = y
				}
				first = false
			}
		}
	}
	return lo, hi
}
