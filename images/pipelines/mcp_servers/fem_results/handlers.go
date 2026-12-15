package main

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"

	"github.com/mark3labs/mcp-go/mcp"
	femresults "github.com/osi4iot/fem_go_lib/results"
)

// selection is which values a question asks for
type selection struct {
	combination femresults.FemCombination
	at          *femresults.FemAt
	mix         *femresults.FemMix // of params: nothing else counts
	given       map[string]float64 // of the parameters
	over        string             // "", "time", "combinations" or "parameters"
	named       bool               // the question said which combination
}

func (f *FemResults) selection(arguments map[string]any) (*selection, error) {
	s := &selection{}
	given := 0
	for _, name := range []string{"combination", "coefficients", "params"} {
		if v := arguments[name]; v != nil && v != "" {
			given++
		}
	}
	if given > 1 {
		return nil, errors.New("give only one of 'combination', 'coefficients' and 'params'")
	}
	s.over, _ = arguments["over"].(string)
	if s.over != "" && s.over != "time" && s.over != "combinations" && s.over != "parameters" {
		return nil, errors.New("invalid 'over' argument: \"time\", \"combinations\" or \"parameters\"")
	}
	switch parameters := arguments["parameters"].(type) {
	case nil:
	case map[string]any:
		s.given = map[string]float64{}
		for name, v := range parameters {
			value, ok := v.(float64)
			if !ok {
				return nil, fmt.Errorf("invalid 'parameters' argument: the value of %q must be a number", name)
			}
			s.given[name] = value
		}
		if err := f.manifest.CheckGiven(s.given); err != nil {
			return nil, err
		}
	default:
		return nil, errors.New("invalid 'parameters' argument: an object with the value of each parameter")
	}
	instants := 0
	for _, name := range []string{"at", "step", "case"} {
		if v := arguments[name]; v != nil && v != "" {
			instants++
		}
	}
	if instants > 1 {
		return nil, errors.New("give only one of 'at', 'step' and 'case'")
	}
	if instants == 1 && s.over != "" {
		return nil, errors.New("'over' looks in all the instants: give it without 'at', 'step' or 'case'")
	}

	if raw := arguments["params"]; raw != nil {
		params, err := numbers(raw)
		if err != nil {
			return nil, err
		}
		if len(params) > 0 {
			if instants > 0 || s.over != "" || len(s.given) > 0 {
				return nil, errors.New("'params' are the factors of the values themselves: give them alone")
			}
			s.mix = f.mixOfParams(params)
			return s, nil
		}
	}
	var err error
	switch coefficients := arguments["coefficients"].(type) {
	case nil:
		name, _ := arguments["combination"].(string)
		s.named = name != ""
		if name == "" {
			name = f.manifest.DefaultCombination
		}
		if s.combination, err = f.manifest.Combination(name); err != nil {
			return nil, fmt.Errorf("%w (describe-results lists what there is)", err)
		}
	case map[string]any:
		s.combination = femresults.FemCombination{Factors: map[string]float64{}}
		for name, v := range coefficients {
			factor, ok := v.(float64)
			if !ok {
				return nil, fmt.Errorf("invalid 'coefficients' argument: the factor of %q must be a number", name)
			}
			s.combination.Factors[name] = factor
		}
	default:
		return nil, errors.New("invalid 'coefficients' argument: an object with the factor of each name")
	}
	timed, err := f.manifest.Timed(s.combination.Factors)
	if err != nil {
		return nil, err
	}
	moved, err := f.manifest.Moved(s.combination.Factors)
	if err != nil {
		return nil, err
	}
	for _, name := range sortedNames(s.given) { // (over all the combinations, some may not depend on it)
		if !slices.Contains(moved, name) && s.over != "combinations" {
			return nil, fmt.Errorf("these values do not depend on %q, but on: %s", name, strings.Join(moved, ", "))
		}
	}
	if s.over == "time" && len(timed) == 0 && len(moved) > 0 {
		return nil, errors.New("this combination does not change along the time, but with parameters: use over \"parameters\"")
	}
	if s.over == "parameters" && len(moved) == 0 {
		return nil, errors.New("this combination does not depend on parameters")
	}
	if instants == 0 {
		return s, nil
	}
	if len(timed) == 0 {
		return nil, errors.New("this combination does not change along the time: 'at', 'step' and 'case' are for histories and sequences")
	}
	s.at, err = f.instant(arguments, timed)
	return s, err
}

// instant reads the arguments at, step and case
func (f *FemResults) instant(arguments map[string]any, timed []femresults.FemTimed) (*femresults.FemAt, error) {
	if v, ok := arguments["at"].(float64); ok {
		low, high := math.Inf(1), math.Inf(-1)
		for _, t := range timed {
			if t.Axis() == "case" || t.Axis() == "envelope" {
				return nil, fmt.Errorf("the steps of %q are cases: give 'case' or 'step'", t.Name)
			}
			axis, err := f.AxisValues(t)
			if err != nil {
				return nil, err
			}
			a, b, _ := femresults.FemRange(axis)
			low, high = math.Min(low, a), math.Max(high, b)
		}
		if tolerance := 1e-6 * (high - low); v < low-tolerance || v > high+tolerance {
			return nil, fmt.Errorf("'at' is out of the results, which go from %s to %s", axisText(timed[0], low), axisText(timed[0], high))
		}
		return &femresults.FemAt{Value: v, ByValue: true}, nil
	}
	if v, ok := arguments["step"].(float64); ok {
		if n := timed[0].Frames(); len(timed) == 1 && (v < 1 || v > float64(n) || v != math.Trunc(v)) {
			return nil, fmt.Errorf("invalid 'step' argument: they go from 1 to %d", n)
		}
		return &femresults.FemAt{Frame: v - 1}, nil
	}
	name, ok := arguments["case"].(string)
	if !ok {
		return nil, errors.New("invalid 'at', 'step' or 'case' argument")
	}
	if timed[0].Sequence != nil {
		labels, err := f.labels(timed[0].Sequence)
		if err != nil {
			return nil, err
		}
		for i, label := range labels {
			if label == name {
				return &femresults.FemAt{Frame: float64(i)}, nil
			}
		}
	}
	return nil, fmt.Errorf("there is no case %q (describe-results lists them)", name)
}

// mixOfParams takes the factors by their place: those of the states or, when there are none, of the steps
func (f *FemResults) mixOfParams(params []float64) *femresults.FemMix {
	mix := &femresults.FemMix{States: map[int]float64{}, Steps: map[int]float64{}}
	if states := f.manifest.States; len(states) > 0 {
		for i, v := range params {
			if i < len(states) && v != 0 {
				mix.States[states[i].ID] = v
			}
		}
		return mix
	}
	steps := 0
	for _, s := range f.manifest.Sequences {
		steps = max(steps, s.Last+1)
	}
	for i, v := range params {
		if i < steps && v != 0 {
			mix.Steps[i] = v
		}
	}
	return mix
}

// answer finds the value that a question looks for, and says where
func (f *FemResults) answer(s *selection, results []ResultField, of values, g goal) (extreme, error) {
	if s.mix != nil {
		return f.pick(s.mix, results, of, g)
	}
	label := ""
	if s.named {
		label = fmt.Sprintf("combination %q", s.combination.Name)
	}
	switch s.over {
	case "time":
		best, err := f.search(s.combination, s.given, results, of, g)
		best.when = join(label, best.when)
		return best, err
	case "parameters":
		best, err := f.searchParameters(s.combination, s.given, results, of, g)
		best.when = join(label, best.when)
		return best, err
	case "combinations":
		var best extreme
		var skipped []string
		for _, b := range f.manifest.Combinations {
			e, err := f.search(b, s.given, results, of, g)
			if err != nil {
				skipped = append(skipped, fmt.Sprintf("%q (%v)", b.Name, err))
				continue
			}
			if e.found && (!best.found || g(e.value) > g(best.value)) {
				best = e
				best.when = join(fmt.Sprintf("combination %q", b.Name), e.when)
			}
		}
		if !best.found {
			return best, fmt.Errorf("there is no combination with values: %s", strings.Join(skipped, "; "))
		}
		if len(skipped) > 0 {
			best.when += "; left out: " + strings.Join(skipped, "; ")
		}
		return best, nil
	}
	mix, err := f.manifest.Mix(s.combination, s.at, s.given, f)
	if err != nil {
		return extreme{}, err
	}
	best, err := f.pick(mix, results, of, g)
	if err != nil {
		return best, err
	}
	when, err := f.whenOf(s, mix)
	best.when = join(label, when)
	return best, err
}

// whenOf says the instant of a selection: the one asked for, or that shown by default
func (f *FemResults) whenOf(s *selection, mix *femresults.FemMix) (string, error) {
	timed, err := f.manifest.Timed(s.combination.Factors)
	if err != nil {
		return "", err
	}
	where := ""
	if mix.Place != nil { // the values of the parameters
		moved, err := f.manifest.Moved(s.combination.Factors)
		if err != nil {
			return "", err
		}
		where = mix.Place.Text(&f.manifest.FemContent, moved)
	}
	if len(timed) == 0 {
		return where, nil
	}
	at := s.at
	if at == nil {
		if len(timed) > 1 {
			return join("at the end", where), nil
		}
		at = &femresults.FemAt{Frame: float64(timed[0].Frames() - 1)}
		if s.combination.Frame != nil {
			at.Frame = float64(*s.combination.Frame)
		}
	}
	when, err := f.when(timed, at)
	return join(when, where), err
}

func join(parts ...string) string {
	var out []string
	for _, p := range parts {
		if p != "" {
			out = append(out, p)
		}
	}
	return strings.Join(out, ", ")
}

// text ends an answer with where the value was found
func (e extreme) text(format string, a ...any) *mcp.CallToolResult {
	out := fmt.Sprintf(format, a...)
	if e.when != "" {
		out += " (" + e.when + ")"
	}
	return mcp.NewToolResultText(out)
}

func handleResultsList(_ context.Context, _ mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	f := GetFemResultsInstance()
	var names []string
	for _, r := range append(append([]ResultField{}, f.nodes...), f.elements...) {
		names = append(names, r.ResultName)
	}
	return mcp.NewToolResultText(strings.Join(names, "\n")), nil
}

func handleDescribe(_ context.Context, _ mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return mcp.NewToolResultText(GetFemResultsInstance().describe()), nil
}

// the states, cases… that are listed one by one
const describedMost = 60

func (f *FemResults) describe() string {
	var b strings.Builder
	line := func(format string, a ...any) { fmt.Fprintf(&b, format+"\n", a...) }
	named := func(name, label string) string {
		if label == "" || label == name {
			return name
		}
		return name + " (" + label + ")"
	}
	m := f.manifest
	if len(f.meshes) == 1 {
		line("Mesh: %d nodes, %d elements.", m.Meshes[f.meshes[0]].NumNodes, m.Meshes[f.meshes[0]].NumElems)
	} else {
		line("The model has %d meshes. Each one numbers its own nodes and elements from 1 (a bar is drawn with several points and triangles), and has its own results:", len(f.meshes))
		for _, i := range f.meshes {
			var names []string
			for _, r := range slices.Concat(f.nodes, f.elements) {
				if slices.Contains(f.meshesWith(onNodes, r), i) || slices.Contains(f.meshesWith(onElements, r), i) {
					names = append(names, r.ResultName)
				}
			}
			line("- %q: %d nodes, %d elements; %s", m.Meshes[i].Name, m.Meshes[i].NumNodes, m.Meshes[i].NumElems, strings.Join(names, ", "))
		}
	}
	for _, of := range []struct {
		place  string
		fields []ResultField
	}{{"nodes", f.nodes}, {"elements", f.elements}} {
		var names []string
		for _, r := range of.fields {
			name := r.ResultName
			if r.Units != "" {
				name += " [" + r.Units + "]"
			}
			if r.femResult().Nonlinear && len(m.States) > 1 {
				name += " (its values do not add up: only for one state alone)"
			}
			names = append(names, name)
		}
		if len(names) > 0 {
			line("Results on the %s: %s.", of.place, strings.Join(names, ", "))
		}
	}
	if n := len(m.States); n > 0 {
		line("States, added up with the factors of a combination (%d):", n)
		for i, s := range m.States {
			if i == describedMost {
				line("- and %d more", n-i)
				break
			}
			extra := []string{}
			if s.Kind != "" && s.Kind != "other" {
				extra = append(extra, s.Kind)
			}
			if s.Frequency != 0 {
				extra = append(extra, fmt.Sprintf("%.5g Hz", s.Frequency))
			}
			if s.Factor != 0 {
				extra = append(extra, fmt.Sprintf("critical load factor %.5g", s.Factor))
			}
			if s.At != nil {
				extra = append(extra, fmt.Sprintf("at %v", s.At))
			}
			line("- %s", join(append([]string{named(s.Name, s.Label)}, extra...)...))
		}
	}
	var timed []femresults.FemTimed
	for i := range m.Histories {
		timed = append(timed, femresults.FemTimed{Name: m.Histories[i].Name, History: &m.Histories[i]})
	}
	for i := range m.Sequences {
		timed = append(timed, femresults.FemTimed{Name: m.Sequences[i].Name, Sequence: &m.Sequences[i]})
	}
	if len(m.Parameters) > 0 {
		line("Parameters that the results depend on (argument parameters):")
		for _, p := range m.Parameters {
			line("- %s, by default %s", named(p.Name, p.Label), m.ParameterText(p.Name, p.Default))
		}
	}
	for _, t := range timed {
		if t.Axis() == "parameters" {
			line("Nonlinear analyses %s: %d, each one the whole result for some values of the parameters; it goes alone, with factor 1.", named(t.Name, t.Sequence.Label), t.Frames())
			for i := range t.Sequence.Families {
				family := &t.Sequence.Families[i]
				var parts []string
				grid := m.Grid(family, m.Variables(family))
				for k, j := range m.Variables(family) {
					p := m.Parameters[j]
					if grid == nil {
						parts = append(parts, p.Name)
						continue
					}
					parts = append(parts, strings.TrimSpace(fmt.Sprintf("%s from %.6g to %.6g %s (%d values)", p.Name, grid[k][0], grid[k][len(grid[k])-1], p.Units, len(grid[k]))))
				}
				line("- %s: change together %s", named(family.Name, family.Label), strings.Join(parts, ", "))
			}
			continue
		}
		what, label := "Sequence of steps", ""
		if t.History != nil {
			what, label = "History of the states", t.History.Label
		} else {
			label = t.Sequence.Label
		}
		text := fmt.Sprintf("%s %s: %d steps", what, named(t.Name, label), t.Frames())
		if t.Axis() == "case" || t.Axis() == "envelope" {
			if labels, err := f.labels(t.Sequence); err == nil {
				if n := len(labels); n > describedMost {
					labels = append(labels[:describedMost:describedMost], fmt.Sprintf("and %d more", n-describedMost))
				}
				text += ", the cases: " + strings.Join(labels, ", ")
			}
		} else if axis, err := f.AxisValues(t); err == nil {
			if low, high, ok := femresults.FemRange(axis); ok {
				text += fmt.Sprintf(", from %s to %s", axisText(t, low), axisText(t, high))
				if t.History != nil && t.History.Parameter != "" {
					text += "; it moves with the parameter " + t.History.Parameter
				}
			}
		}
		if t.Sequence != nil && !t.Sequence.Superposable {
			text += "; it goes alone, with factor 1"
		}
		line("%s.", text)
	}
	for _, s := range m.Spectra {
		var directions []string
		for _, d := range s.Directions {
			directions = append(directions, fmt.Sprintf("%.4g·%s", d.Factor, d.Name))
		}
		line("Response spectrum %s: the largest response of %d modes, by %s, along %s. It has no sign: a combination with it has two values in each place, a largest (+) and a smallest (−).",
			named(s.Name, s.Label), len(s.States), s.Rule, strings.Join(directions, ", "))
	}
	if n := len(m.Combinations); n > 0 {
		line("Combinations (%d):", n)
		for i, c := range m.Combinations {
			if i == describedMost {
				line("- and %d more", n-i)
				break
			}
			var factors []string
			for _, name := range sortedNames(c.Factors) {
				factors = append(factors, fmt.Sprintf("%.6g·%s", c.Factors[name], name))
			}
			text := named(c.Name, c.Label) + " = " + strings.Join(factors, " + ")
			if c.Name == m.DefaultCombination {
				text += " (the one shown by default)"
			}
			if _, err := m.Timed(c.Factors); err != nil {
				text += fmt.Sprintf(" (not available: %v)", err)
			}
			line("- %s", text)
		}
	}
	for _, w := range m.Warnings {
		line("Note: %s.", w)
	}
	return strings.TrimSpace(b.String())
}

func handleNumElements(_ context.Context, _ mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return GetFemResultsInstance().count(func(m Mesh) int { return m.NumElems }), nil
}

func handleNumNodes(_ context.Context, _ mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return GetFemResultsInstance().count(func(m Mesh) int { return m.NumNodes }), nil
}

// count answers with a number of the mesh or, when there are several, of each one
func (f *FemResults) count(of func(Mesh) int) *mcp.CallToolResult {
	if len(f.meshes) == 1 {
		return mcp.NewToolResultText(fmt.Sprintf("%d", of(f.manifest.Meshes[f.meshes[0]])))
	}
	var parts []string
	for _, i := range f.meshes {
		parts = append(parts, fmt.Sprintf("mesh %q: %d", f.manifest.Meshes[i].Name, of(f.manifest.Meshes[i])))
	}
	return mcp.NewToolResultText(strings.Join(parts, "\n"))
}

func handleMaxValue(_ context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return GetFemResultsInstance().extremeValue(request.GetArguments(), "Max", largest)
}

func handleMinValue(_ context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return GetFemResultsInstance().extremeValue(request.GetArguments(), "Min", smallest)
}

func handleCriticalValue(_ context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return GetFemResultsInstance().extremeValue(request.GetArguments(), "Critical", critical)
}

func (f *FemResults) extremeValue(arguments map[string]any, what string, g goal) (*mcp.CallToolResult, error) {
	var names []string
	if what == "Critical" {
		var err error
		if names, err = getResultNames(arguments); err != nil {
			return nil, fmt.Errorf("error fetching result names: %v", err)
		}
		if len(names) == 0 {
			return nil, errors.New("invalid or missing 'result_names' argument")
		}
	} else {
		name, ok := arguments["result_name"].(string)
		if !ok {
			return nil, errors.New("invalid or missing 'result_name' argument")
		}
		names = []string{name}
	}
	var results []ResultField
	place := ""
	for _, name := range names {
		r, at, err := f.find(name)
		if err != nil {
			return nil, err
		}
		if place != "" && at != place {
			return nil, errors.New("invalid result names: some are on the nodes and others on the elements")
		}
		place = at
		results = append(results, r)
	}
	s, err := f.selection(arguments)
	if err != nil {
		return nil, err
	}
	meshes := f.meshesWith(place, results...)
	if len(meshes) == 0 {
		return nil, errors.New("no mesh has all of those results: ask for each one")
	}
	e, mesh := extreme{}, meshes[0]
	for _, i := range meshes {
		of, err := f.answer(s, results, table{f, place, i}, g)
		if err != nil {
			return nil, err
		}
		if of.found && (!e.found || g(of.value) > g(e.value)) {
			e, mesh = of, i
		}
	}
	if !e.found {
		return nil, fmt.Errorf("there are no values of '%s'", strings.Join(names, "', '"))
	}
	if what == "Critical" {
		e.value = math.Abs(e.value)
	}
	value := results[0].FormatValue(e.value)
	if place == onNodes {
		return e.text("%s value %s in Node %d%s", what, value, e.row+1, f.ofMesh(mesh)), nil
	}
	return e.text("%s value %s at element %d, gauss point %d%s", what, value, e.row/3+1, e.row%3+1, f.ofMesh(mesh)), nil
}

func handleNodalValue(_ context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return GetFemResultsInstance().valueAt(request.GetArguments(), onNodes)
}

func handleElemValue(_ context.Context, request mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	return GetFemResultsInstance().valueAt(request.GetArguments(), onElements)
}

// valueAt answers with the value of a result in a node or an element
func (f *FemResults) valueAt(arguments map[string]any, place string) (*mcp.CallToolResult, error) {
	name, ok := arguments["result_name"].(string)
	if !ok {
		return nil, errors.New("invalid or missing 'result_name' parameter")
	}
	r, at, err := f.find(name)
	if err != nil || at != place {
		return nil, fmt.Errorf("result '%s' not found in %s", name, place)
	}
	meshes := f.meshesWith(place, r)
	if asked, _ := arguments["mesh"].(string); asked != "" {
		meshes = slices.DeleteFunc(meshes, func(i int) bool { return f.manifest.Meshes[i].Name != asked })
		if len(meshes) == 0 {
			return nil, fmt.Errorf("there is no mesh '%s' with the result '%s'", asked, name)
		}
	}
	mesh := meshes[0]
	argument, most, per, column := "node_id", f.manifest.Meshes[mesh].NumNodes, 1, "node"
	if place == onElements {
		argument, most, per, column = "element_id", f.manifest.Meshes[mesh].NumElems, 3, "elem"
	}
	number, ok := arguments[argument].(float64)
	if !ok || number < 1 || number > float64(most) || number != math.Trunc(number) {
		return nil, fmt.Errorf("invalid or missing '%s' parameter: they go from 1 to %d", argument, most)
	}
	id := int(number)
	s, err := f.selection(arguments)
	if err != nil {
		return nil, err
	}
	rows := rowsOf{table: table{f, place, mesh}, first: (id - 1) * per, n: per, where: fmt.Sprintf("%s = %d", column, id), steps: map[string]map[int][]float32{}}
	title := "Node value"
	if place == onElements {
		title = "Element values"
	}
	title += f.ofMesh(mesh)
	if s.over != "" {
		high, err := f.answer(s, []ResultField{r}, rows, largest)
		if err != nil {
			return nil, err
		}
		low, err := f.answer(s, []ResultField{r}, rows, smallest)
		if err != nil {
			return nil, err
		}
		if !high.found || !low.found {
			return nil, fmt.Errorf("there are no values of '%s'", name)
		}
		return mcp.NewToolResultText(fmt.Sprintf("%s for '%s': max= %s (%s), min= %s (%s)", title, name,
			r.FormatValue(high.value), high.when, r.FormatValue(low.value), low.when)), nil
	}
	mix := s.mix
	e := extreme{}
	if mix == nil {
		if mix, err = f.manifest.Mix(s.combination, s.at, s.given, f); err != nil {
			return nil, err
		}
		if e.when, err = f.whenOf(s, mix); err != nil {
			return nil, err
		}
		if s.named {
			e.when = join(fmt.Sprintf("combination %q", s.combination.Name), e.when)
		}
	}
	var of values = rows
	if len(mix.Steps) > 0 { // only the steps that count
		of = wholeRows{rows}
	}
	if mix.Spectrum != nil { // two values: the linear part + and − the spectrum
		high, err := f.pick(mix, []ResultField{r}, of, largest)
		if err != nil {
			return nil, err
		}
		low, err := f.pick(mix, []ResultField{r}, of, smallest)
		if err != nil {
			return nil, err
		}
		if !high.found {
			return nil, fmt.Errorf("there are no values of '%s'", name)
		}
		return e.text("%s for '%s', with a response spectrum: max= %s, min= %s", title, name, r.FormatValue(high.value), r.FormatValue(low.value)), nil
	}
	v, err := mix.Evaluate(r.femResult(), per, of)
	if err != nil {
		return nil, err
	}
	low, high, found := femresults.FemRange(v)
	if !found {
		return nil, fmt.Errorf("there are no values of '%s'", name)
	}
	if place == onNodes {
		return e.text("%s for '%s': %s", title, name, r.FormatValue(v[0])), nil
	}
	sum := 0.0
	for _, x := range v {
		sum += x
	}
	return e.text("%s for '%s': avg= %v, min= %v, max= %v", title, name, r.FormatValue(sum/float64(per)), r.FormatValue(low), r.FormatValue(high)), nil
}

// wholeRows takes the rows of a node or an element from the whole step, which is read and kept
type wholeRows struct{ rowsOf }

func (w wholeRows) Step(result string, step int) ([]float32, error) {
	v, err := w.table.Step(result, step)
	if err != nil {
		return nil, err
	}
	return v[min(w.first, len(v)):min(w.first+w.n, len(v))], nil
}

func numbers(raw any) ([]float64, error) {
	list, ok := raw.([]any)
	if !ok {
		return nil, errors.New("invalid 'params' argument: a list of numbers")
	}
	var out []float64
	for _, v := range list {
		number, ok := v.(float64)
		if !ok {
			return nil, errors.New("invalid param type: expected number")
		}
		out = append(out, number)
	}
	return out, nil
}

func sortedNames(m map[string]float64) []string {
	names := make([]string, 0, len(m))
	for name := range m {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}
