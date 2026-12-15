package main

import (
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"sort"
	"strings"

	femresults "github.com/osi4iot/fem_go_lib/results"
)

// table gives the values of the results of a place of a mesh, from the Parquet files (femresults.FemValues).
type table struct {
	f     *FemResults
	place string
	mesh  int
}

func (t table) rows() int {
	mesh := t.f.manifest.Meshes[t.mesh]
	if t.place == onNodes {
		return mesh.NumNodes
	}
	return 3 * mesh.NumElems
}

func (t table) order() string {
	if t.place == onNodes {
		return "node"
	}
	return "elem, point"
}

// fileOf is the file of a state or a step ("": there is none)
func (t table) fileOf(ranges []fileRange, n int) string {
	for _, r := range ranges {
		file := r.Nodal
		if t.place == onElements {
			file = r.Elem
		}
		if r.First <= n && n <= r.Last && file != nil {
			return joinResultsPath(t.f.setPath, file.Name)
		}
	}
	return ""
}

func (f *FemResults) hasState(result string, id int) bool {
	for _, field := range f.manifest.ResultFields {
		if field.ResultName == result && field.States != nil {
			for _, has := range field.States {
				if has == id {
					return true
				}
			}
			return false
		}
	}
	return true
}

func (t table) State(result string, id int) ([]float32, error) {
	if !t.f.hasState(result, id) {
		return nil, nil
	}
	key := fmt.Sprintf("%d %s %s__%d", t.mesh, t.place, result, id)
	if v, ok := t.f.cache[key]; ok {
		return v, nil
	}
	file := t.fileOf(t.f.manifest.Files.States, id)
	if file == "" {
		return nil, fmt.Errorf("there are no values of '%s'", result)
	}
	return t.f.read(key, t.rows(), fmt.Sprintf("SELECT %s FROM read_parquet(%s) WHERE mesh = %d ORDER BY %s",
		quoteIdentifier(fmt.Sprintf("%s__%d", result, id)), quoteString(file), t.mesh, t.order()))
}

func (t table) Step(result string, step int) ([]float32, error) {
	key := fmt.Sprintf("%d %s %s step %d", t.mesh, t.place, result, step)
	if v, ok := t.f.cache[key]; ok {
		return v, nil
	}
	file := t.fileOf(t.f.manifest.Files.Steps, step)
	if file == "" {
		return nil, fmt.Errorf("there are no values of '%s'", result)
	}
	return t.f.read(key, t.rows(), fmt.Sprintf("SELECT %s FROM read_parquet(%s) WHERE mesh = %d AND step = %d ORDER BY %s",
		quoteIdentifier(result), quoteString(file), t.mesh, step, t.order()))
}

// read reads a column and keeps it. A null is NaN.
func (f *FemResults) read(key string, n int, query string) ([]float32, error) {
	rows, err := f.db.Query(query)
	if err != nil {
		return nil, fmt.Errorf("error reading the values: %w", err)
	}
	defer rows.Close()
	out := make([]float32, 0, n)
	for rows.Next() {
		var v sql.NullFloat64
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		if !v.Valid {
			v.Float64 = math.NaN()
		}
		out = append(out, float32(v.Float64))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if f.cacheBytes += 4 * len(out); f.cacheBytes > cacheLimit {
		f.cache, f.cacheBytes = map[string][]float32{}, 4*len(out)
	}
	f.cache[key] = out
	return out, nil
}

// rowsOf gives the values of some consecutive rows: those of a node or an element. It reads all the steps of a result
// at once, to follow them along a sequence.
type rowsOf struct {
	table
	first, n int
	where    string
	steps    map[string]map[int][]float32
}

func (r rowsOf) rows() int { return r.n }

func (r rowsOf) State(result string, id int) ([]float32, error) {
	v, err := r.table.State(result, id)
	if err != nil || v == nil {
		return nil, err
	}
	return v[min(r.first, len(v)):min(r.first+r.n, len(v))], nil
}

func (r rowsOf) Step(result string, step int) ([]float32, error) {
	if r.steps[result] == nil {
		var files []string
		for _, s := range r.f.manifest.Files.Steps {
			if file := r.fileOf([]fileRange{s}, s.First); file != "" {
				files = append(files, quoteString(file))
			}
		}
		if len(files) == 0 {
			return nil, fmt.Errorf("there are no values of '%s'", result)
		}
		rows, err := r.f.db.Query(fmt.Sprintf("SELECT step, %s FROM read_parquet([%s]) WHERE mesh = %d AND %s ORDER BY step, %s",
			quoteIdentifier(result), strings.Join(files, ", "), r.mesh, r.where, r.order()))
		if err != nil {
			return nil, fmt.Errorf("error reading the values: %w", err)
		}
		defer rows.Close()
		of := map[int][]float32{}
		for rows.Next() {
			var s int
			var v sql.NullFloat64
			if err := rows.Scan(&s, &v); err != nil {
				return nil, err
			}
			if !v.Valid {
				v.Float64 = math.NaN()
			}
			of[s] = append(of[s], float32(v.Float64))
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		r.steps[result] = of
	}
	return r.steps[result][step], nil
}

// values is some rows of the results
type values interface {
	femresults.FemValues
	rows() int
}

// AxisValues gives the values of the axis of a history or a sequence (femresults.FemAxisData).
func (f *FemResults) AxisValues(t femresults.FemTimed) ([]float64, error) {
	if t.History != nil {
		if _, err := f.history(t.History); err != nil {
			return nil, err
		}
		return f.axes[t.Name], nil
	}
	if v, ok := f.axes[t.Name]; ok {
		return v, nil
	}
	rows, err := f.stepIndex("value", t.Sequence)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []float64
	for rows.Next() {
		var v sql.NullFloat64
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out = append(out, v.Float64)
	}
	f.axes[t.Name] = out
	return out, rows.Err()
}

// Points gives the values of the variables in each step of a sequence (femresults.FemAxisData).
func (f *FemResults) Points(s *femresults.FemSequence) ([][]float64, error) {
	if v, ok := f.points[s.Name]; ok {
		return v, nil
	}
	var columns []string
	for _, p := range f.manifest.Parameters {
		columns = append(columns, quoteIdentifier(femresults.FemParameterColumn+p.Name))
	}
	if len(columns) == 0 {
		return nil, femresults.ErrNoPoints
	}
	rows, err := f.stepIndex(strings.Join(columns, ", "), s)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out [][]float64
	for rows.Next() {
		point := make([]float64, len(columns))
		into := make([]any, len(columns))
		for i := range point {
			into[i] = &point[i]
		}
		if err := rows.Scan(into...); err != nil {
			return nil, err
		}
		out = append(out, point)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	f.points[s.Name] = out
	return out, nil
}

func (f *FemResults) stepIndex(columns string, s *femresults.FemSequence) (*sql.Rows, error) {
	if f.manifest.Files.StepIndex == nil {
		return nil, errors.New("the results have no index of their steps")
	}
	return f.db.Query(fmt.Sprintf("SELECT %s FROM read_parquet(%s) WHERE step BETWEEN %d AND %d ORDER BY step",
		columns, quoteString(joinResultsPath(f.setPath, f.manifest.Files.StepIndex.Name)), s.First, s.Last))
}

func (f *FemResults) labels(s *femresults.FemSequence) ([]string, error) {
	rows, err := f.stepIndex("label", s)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var v sql.NullString
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out = append(out, v.String)
	}
	return out, rows.Err()
}

func (f *FemResults) HistoryFrame(h *femresults.FemHistory, frame int) (map[int]float64, error) {
	frames, err := f.history(h)
	if err != nil {
		return nil, err
	}
	if frame < 0 || frame >= len(frames) {
		return nil, fmt.Errorf("the history %q has no instant %d", h.Name, frame+1)
	}
	return frames[frame], nil
}

// history reads a history whole: they are only some numbers for each instant
func (f *FemResults) history(h *femresults.FemHistory) ([]map[int]float64, error) {
	if frames, ok := f.histories[h.Name]; ok {
		return frames, nil
	}
	index := -1
	for i := range f.manifest.Histories {
		if f.manifest.Histories[i].Name == h.Name {
			index = i
		}
	}
	var files, columns []string
	for _, file := range f.manifest.Files.Histories {
		files = append(files, quoteString(joinResultsPath(f.setPath, file.Name)))
	}
	for _, id := range h.States {
		columns = append(columns, fmt.Sprintf("c__%d", id))
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("the history %q has no file", h.Name)
	}
	rows, err := f.db.Query(fmt.Sprintf("SELECT value, %s FROM read_parquet([%s]) WHERE history = %d ORDER BY frame",
		strings.Join(columns, ", "), strings.Join(files, ", "), index))
	if err != nil {
		return nil, fmt.Errorf("error reading the history %q: %w", h.Name, err)
	}
	defer rows.Close()
	var axis []float64
	var frames []map[int]float64
	read := make([]float64, 1+len(columns))
	into := make([]any, len(read))
	for i := range read {
		into[i] = &read[i]
	}
	for rows.Next() {
		if err := rows.Scan(into...); err != nil {
			return nil, err
		}
		axis = append(axis, read[0])
		coefs := make(map[int]float64, len(columns))
		for i, id := range h.States {
			coefs[id] = read[1+i]
		}
		frames = append(frames, coefs)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	f.axes[h.Name], f.histories[h.Name] = axis, frames
	return frames, nil
}

// extreme is the value that a question looks for, with its row and where it was found
type extreme struct {
	value float64
	row   int
	when  string
	found bool
}

// goal is what is looked for among the values: the largest score of a value
type goal func(v float64) float64

var (
	largest  goal = func(v float64) float64 { return v }
	smallest goal = func(v float64) float64 { return -v }
	critical goal = math.Abs
)

// pick looks for the best value of some results for a mix. With several, the first place where one of them has it. With
// a spectrum, in its two ends.
func (f *FemResults) pick(mix *femresults.FemMix, results []ResultField, of values, g goal) (extreme, error) {
	best := extreme{}
	for _, side := range mix.Sides() {
		for _, r := range results {
			all, err := side.Evaluate(r.femResult(), of.rows(), of)
			if err != nil {
				return best, err
			}
			for row, v := range all {
				if math.IsNaN(v) {
					continue
				}
				if !best.found || g(v) > g(best.value) || g(v) == g(best.value) && row < best.row {
					best = extreme{value: v, row: row, found: true}
				}
			}
		}
	}
	return best, nil
}

// the sums that a search along the time may take: when all the instants would take more, some of them are looked at
// and then those around the best
const searchSums = 3e9

// the points that a search in the variables looks at, when they are of histories
const searchPoints = 2000

// pointsOf are the values of the variables where a combination was calculated, all the steps of its sequence or the
// crossings of the values of its histories, that have those given; and whether they are all of them.
func (f *FemResults) pointsOf(b femresults.FemCombination, given map[string]float64) (out []map[string]float64, all bool, err error) {
	parametric, err := f.manifest.Parametric(b.Factors)
	if err != nil {
		return nil, false, err
	}
	if err := f.manifest.CheckGiven(given); err != nil {
		return nil, false, err
	}
	values := map[string][]float64{}
	for _, t := range parametric {
		if t.History != nil {
			axis, err := f.AxisValues(t)
			if err != nil {
				return nil, false, err
			}
			values[t.History.Parameter] = append(values[t.History.Parameter], axis...)
			continue
		}
		points, err := f.Points(t.Sequence)
		if err != nil {
			return nil, false, err
		}
		for _, point := range points {
			at, is := map[string]float64{}, true
			for i, p := range f.manifest.Parameters {
				at[p.Name] = point[i]
				if v, ok := given[p.Name]; ok {
					is = is && (femresults.SameValue(v, point[i]) || math.Abs(v-point[i]) <= p.Tolerance)
				}
			}
			if is {
				out = append(out, at)
			}
		}
	}
	if len(values) == 0 {
		return out, true, nil
	}
	out, all = []map[string]float64{maps.Clone(given)}, true
	if given == nil {
		out[0] = map[string]float64{}
	}
	for _, p := range f.manifest.Parameters {
		of := values[p.Name]
		if _, ok := given[p.Name]; ok || of == nil {
			continue
		}
		sort.Float64s(of)
		of = slices.Compact(of)
		if len(out)*len(of) > searchPoints {
			all = false
			continue
		}
		var next []map[string]float64
		for _, at := range out {
			for _, v := range of {
				with := maps.Clone(at)
				with[p.Name] = v
				next = append(next, with)
			}
		}
		out = next
	}
	return out, all, nil
}

// searchParameters looks for the best value in the points where a combination was calculated.
func (f *FemResults) searchParameters(b femresults.FemCombination, given map[string]float64, results []ResultField, of values, g goal) (extreme, error) {
	moved, err := f.manifest.Moved(b.Factors)
	if err != nil {
		return extreme{}, err
	}
	if len(moved) == 0 {
		return extreme{}, errors.New("this combination does not depend on parameters")
	}
	points, all, err := f.pointsOf(b, given)
	if err != nil {
		return extreme{}, err
	}
	if len(points) == 0 {
		return extreme{}, errors.New("nothing was calculated with those values of the parameters: give others, or leave them out")
	}
	// the extremes of each step are in the index: those that cannot have the best value are not read
	order, bounds := make([]int, len(points)), []float64(nil)
	for i := range order {
		order[i] = i
	}
	parametric, err := f.manifest.Parametric(b.Factors)
	if err != nil {
		return extreme{}, err
	}
	if _, isTable := of.(table); isTable && len(parametric) == 1 && len(b.Factors) == 1 && parametric[0].Sequence != nil {
		s := parametric[0].Sequence
		steps, err := f.stepBounds(s, parametric[0].Factor, results, g)
		if err != nil {
			return extreme{}, err
		}
		whole, err := f.Points(s)
		if err != nil {
			return extreme{}, err
		}
		for _, at := range points {
			k := slices.IndexFunc(whole, func(p []float64) bool { return femresults.SamePoint(p, f.manifest.Point(nil, at)) })
			bounds = append(bounds, steps[k])
		}
		sort.SliceStable(order, func(i, j int) bool { return bounds[order[i]] > bounds[order[j]] })
	}
	var best extreme
	for _, i := range order {
		if best.found && bounds != nil && bounds[i] <= g(best.value) {
			break
		}
		at := points[i]
		mix, err := f.manifest.Mix(b, nil, at, f)
		if err != nil {
			return extreme{}, err
		}
		e, err := f.pick(mix, results, of, g)
		if err != nil {
			return extreme{}, err
		}
		if e.found && (!best.found || g(e.value) > g(best.value)) {
			best = e
			best.when = mix.Place.Text(&f.manifest.FemContent, moved)
		}
	}
	if !all {
		best.when += "; not all the parameters were looked through: there are too many crossings"
	}
	return best, nil
}

// search looks for the best value in all the instants of a combination, or where it was calculated if it only moves
// with the parameters and none is given.
func (f *FemResults) search(b femresults.FemCombination, given map[string]float64, results []ResultField, of values, g goal) (extreme, error) {
	timed, err := f.manifest.Timed(b.Factors)
	if err != nil {
		return extreme{}, err
	}
	if len(timed) == 0 {
		if moved, _ := f.manifest.Moved(b.Factors); len(moved) > 0 {
			return f.searchParameters(b, given, results, of, g)
		}
		mix, err := f.manifest.Mix(b, nil, given, f)
		if err != nil {
			return extreme{}, err
		}
		best, err := f.pick(mix, results, of, g)
		return best, err
	}
	var ats []femresults.FemAt
	if len(timed) == 1 {
		for frame := range timed[0].Frames() {
			ats = append(ats, femresults.FemAt{Frame: float64(frame)})
		}
	} else {
		var all []float64
		for _, t := range timed {
			axis, err := f.AxisValues(t)
			if err != nil {
				return extreme{}, err
			}
			all = append(all, axis...)
		}
		sort.Float64s(all)
		for i, v := range all {
			if i == 0 || v != all[i-1] {
				ats = append(ats, femresults.FemAt{Value: v, ByValue: true})
			}
		}
	}

	best, at, note := extreme{}, -1, ""
	looked := map[int]bool{}
	look := func(i int) error {
		if looked[i] {
			return nil
		}
		looked[i] = true
		mix, err := f.manifest.Mix(b, &ats[i], given, f)
		if err != nil {
			return err
		}
		e, err := f.pick(mix, results, of, g)
		if err == nil && e.found && (!best.found || g(e.value) > g(best.value)) {
			best, at = e, i
		}
		return err
	}

	whole, isTable := of.(table)
	if s := timed[0].Sequence; s != nil && len(b.Factors) == 1 && isTable {
		// the extremes of each step, of all the meshes, are in the index: the steps that cannot have the best value are
		// not read
		bounds, err := f.stepBounds(s, timed[0].Factor, results, g)
		if err != nil {
			return extreme{}, err
		}
		order := make([]int, len(bounds))
		for i := range order {
			order[i] = i
		}
		sort.SliceStable(order, func(i, j int) bool { return bounds[order[i]] > bounds[order[j]] })
		for _, i := range order {
			if best.found && bounds[i] <= g(best.value) {
				break
			}
			if err := look(i); err != nil {
				return extreme{}, err
			}
		}
	} else {
		mix, err := f.manifest.Mix(b, &ats[len(ats)/2], given, f)
		if err != nil {
			return extreme{}, err
		}
		terms := len(mix.States) + len(mix.Steps)
		if q := mix.Spectrum; q != nil {
			terms = 2 * (terms + len(q.Weights)*len(q.States)*len(q.States)/2)
		}
		sums := float64(of.rows()*len(results)) * float64(max(1, terms)) * float64(len(ats))
		stride := 1
		if isTable && whole.rows() > 0 {
			stride = max(1, int(math.Ceil(sums/searchSums)))
		}
		for i := 0; i < len(ats); i += stride {
			if err := look(i); err != nil {
				return extreme{}, err
			}
		}
		for i, last := max(0, at-stride), min(len(ats)-1, at+stride); at >= 0 && i <= last; i++ {
			if err := look(i); err != nil {
				return extreme{}, err
			}
		}
		if len(looked) < len(ats) {
			note = fmt.Sprintf("; %d of its %d instants were looked at", len(looked), len(ats))
		}
	}
	if at < 0 {
		return best, nil
	}
	when, err := f.when(timed, &ats[at])
	best.when = when + note
	return best, err
}

// stepBounds are the best scores that some results may have in each step of a sequence
func (f *FemResults) stepBounds(s *femresults.FemSequence, factor float64, results []ResultField, g goal) ([]float64, error) {
	var columns []string
	for _, r := range results {
		columns = append(columns, quoteIdentifier(r.ResultName+"__min"), quoteIdentifier(r.ResultName+"__max"))
	}
	rows, err := f.stepIndex(strings.Join(columns, ", "), s)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []float64
	read := make([]sql.NullFloat64, len(columns))
	into := make([]any, len(read))
	for i := range read {
		into[i] = &read[i]
	}
	for rows.Next() {
		if err := rows.Scan(into...); err != nil {
			return nil, err
		}
		bound := math.Inf(-1)
		for i, v := range read {
			if v.Valid {
				if r := results[i/2]; factor < 0 && (r.Derived != nil || r.femResult().Nonlinear) {
					bound = math.Inf(1) // not the extreme times the factor: the step is read
				} else {
					// (with the rounding of the values, that are read as numbers of 32 bits)
					score := g(v.Float64 * factor)
					bound = math.Max(bound, score+1e-6*math.Abs(score))
				}
			}
		}
		out = append(out, bound)
	}
	return out, rows.Err()
}

// when says an instant of what moves in a combination
func (f *FemResults) when(timed []femresults.FemTimed, at *femresults.FemAt) (string, error) {
	if len(timed) == 0 {
		return "", nil
	}
	t := timed[0]
	if len(timed) > 1 {
		return axisText(t, at.Value), nil
	}
	if at.ByValue {
		return axisText(t, at.Value), nil
	}
	frame := min(max(int(at.Frame), 0), t.Frames()-1)
	step := fmt.Sprintf("step %d of %d", frame+1, t.Frames())
	if t.Axis() == "case" || t.Axis() == "envelope" {
		labels, err := f.labels(t.Sequence)
		if err != nil || frame >= len(labels) {
			return step, err
		}
		return fmt.Sprintf("case %q", labels[frame]), nil
	}
	axis, err := f.AxisValues(t)
	if err != nil || frame >= len(axis) {
		return step, err
	}
	return axisText(t, axis[frame]) + ", " + step, nil
}

func axisText(t femresults.FemTimed, v float64) string {
	name := map[string]string{"time": "t", "loadFactor": "load factor", "parameter": "parameter", "frequency": "frequency"}[t.Axis()]
	return strings.TrimSpace(fmt.Sprintf("%s = %.6g %s", name, v, t.Units()))
}
