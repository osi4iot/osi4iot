package fem

// A reduced model (ROM) for the viewer: the same mesh analysed for several values of its parameters, and the few fields
// (proper orthogonal decomposition, POD) whose sum gives all those results. The analyses may be nonlinear: what is
// linear is the sum, so any other value of the parameters only needs the coefficients of those fields, which a
// message carries by name. They come from ReducedCoefficients (an interpolation between the cases) or from a network
// trained with the table of the cases.
//
//	options.reduction: {tolerance, modes, show}
//
// All the results are reduced together, each divided by its size, so they share the coefficients. The fields are found
// by the method of snapshots: the eigenvectors of the products of the cases with each other.

import (
	"context"
	"encoding/base64"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"

	"gonum.org/v1/gonum/mat"
)

const (
	maxReducedCases = 100
	maxReducedModes = 30
)

// ReducedCase is one of the analyses that the fields come from.
type ReducedCase struct {
	Name         string             `json:"name"`
	Label        string             `json:"label,omitempty"`
	Parameters   map[string]float64 `json:"parameters"`
	Coefficients []float64          `json:"coefficients"` // of ReducedModel.States
	// what the fields kept leave out of it, against the largest case
	Error float64 `json:"error"`
	// the error of the coefficients interpolated from the other cases; nil: without it they are not enough
	LeftOut *float64 `json:"leftOut,omitempty"`
}

// ReducedModel is what turns the parameters into coefficients. It is small: a script can keep it.
type ReducedModel struct {
	Parameters []string      `json:"parameters"`
	States     []string      `json:"states"`
	Cases      []ReducedCase `json:"cases"`
	// the largest of the cases
	Error float64 `json:"error"`
	// the root mean square of the cases left out
	LeaveOneOut *float64 `json:"leaveOneOut,omitempty"`
	// of each result, its largest error in any case and place, against the largest value of those with its units
	Fields map[string]float64 `json:"fields"`
}

// ReducedExport is a reduced model with its files for the viewer.
type ReducedExport struct {
	GLB     string         `json:"glb"` // base64
	Results *ViewerResults `json:"results"`
	Layout  ViewerLayout   `json:"layout"`
	ROM     *ReducedModel  `json:"rom"`
}

type reductionOptions struct {
	tolerance float64
	modes     int
	show      string
}

type reducedInput struct {
	m     *Model
	label string
	param map[string]float64
}

// ExportReduced analyses the cases, [{parameters, model, label}], and writes their reduced model for the viewer.
func ExportReduced(ctx context.Context, cases any, opt Options, options any) (_ *ReducedExport, err error) {
	opt.Budget = opt.Budget.scoped()
	defer caught(&err, opt.Budget)
	p, red, err := readReduction(options)
	if err != nil {
		return nil, err
	}
	in, names, err := readReducedCases(cases)
	if err != nil {
		return nil, err
	}
	rom := &ReducedModel{Parameters: names}
	for i, c := range in {
		label := c.label
		if label == "" {
			var parts []string
			for _, k := range names {
				parts = append(parts, fmt.Sprintf("%s = %.4g", k, c.param[k]))
			}
			label = strings.Join(parts, ", ")
		}
		rom.Cases = append(rom.Cases, ReducedCase{Name: fmt.Sprintf("case_%d", i+1), Label: label, Parameters: c.param})
	}
	if red.show != "" && !slices.ContainsFunc(rom.Cases, func(c ReducedCase) bool { return c.Name == red.show }) {
		return nil, &ValidationError{[]FieldError{{"options.reduction.show", fmt.Sprintf("there is no case %q: they are case_1 to case_%d", red.show, len(in))}}}
	}
	// the interpolation, before the analyses: it tells whether the cases are enough
	net, err := newReducedNet(rom)
	if err != nil {
		return nil, err
	}
	m := in[0].m
	if err := m.drawAs(p); err != nil {
		return nil, err
	}
	var models []*Model
	for _, c := range in {
		models = append(models, c.m)
	}
	sameCuts(models)

	x := &viewerExporter{m: m, p: p, reduced: true, content: &superposed{}}
	var systems []*system
	defer func() {
		for _, s := range systems {
			s.release()
		}
	}()
	for i, c := range in {
		at := fmt.Sprintf("cases[%d] (%s)", i, rom.Cases[i].Label)
		s, r, err := run(ctx, c.m, opt)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", at, err)
		}
		systems = append(systems, s)
		if r.Convergence != nil && !r.Convergence.Converged {
			return nil, &SolveError{fmt.Sprintf("%s did not converge: it reached %.3g of its loads", at, r.Convergence.Load)}
		}
		x.s = s
		x.addState(r)
		for k, f := range s.frames {
			if f != nil && len(r.Elements.X[k]) != len(x.states[0].r.Elements.X[k]) {
				return nil, &ValidationError{[]FieldError{{fmt.Sprintf("cases[%d].model.loads", i), "the point loads inside the bars must be at the same places in all the cases"}}}
			}
		}
	}
	if err := x.checkSize(); err != nil {
		return nil, err
	}
	n := len(x.states)
	x.scales = ones(n)
	for i := range n {
		q := make([]float64, n)
		q[i] = 1
		x.combos = append(x.combos, q)
	}
	x.coefs = x.combos[n-1]
	x.build()
	if err := x.reduce(ctx, rom, red, net); err != nil {
		return nil, err
	}
	res, err := x.write()
	if err != nil {
		return nil, err
	}
	glb, err := x.glb()
	if err != nil {
		return nil, err
	}
	return &ReducedExport{GLB: base64.StdEncoding.EncodeToString(glb), Results: res, ROM: rom,
		Layout: ViewerLayout{Meshes: len(x.meshes), Fields: len(res.Metadata.ResultFields), ModeScales: res.Metadata.ModeScales}}, nil
}

func ones(n int) []float64 {
	out := make([]float64, n)
	for i := range out {
		out[i] = 1
	}
	return out
}

// readReduction reads the options: those of the viewer, and reduction.
func readReduction(options any) (*viewerOptions, *reductionOptions, error) {
	e := &errorList{}
	out := &reductionOptions{tolerance: 1e-3, modes: maxReducedModes}
	if given, ok := options.(map[string]any); ok {
		given = maps.Clone(given)
		if v, ok := given["reduction"]; ok {
			delete(given, "reduction")
			options = given
			if o := newObject("options.reduction", v, e); o.m != nil {
				out.tolerance = o.numOr("tolerance", out.tolerance)
				if !(out.tolerance >= 1e-6 && out.tolerance < 1) {
					o.fail("tolerance", "must be from 1e-6 to 1: the error allowed, against the largest case")
				}
				n := o.numOr("modes", maxReducedModes)
				if n != math.Trunc(n) || n < 1 || n > maxReducedModes {
					o.fail("modes", "must be a whole number from 1 to %d: the most fields kept", maxReducedModes)
				}
				out.modes = int(n)
				out.show = o.str("show")
				o.done()
			}
		}
		for _, k := range []string{"superposition", "animation", "time", "frequency", "geometry", "mirror"} {
			if _, ok := given[k]; ok {
				e.add("options."+k, "is not used in a reduced model")
			}
		}
	}
	if err := e.err(); err != nil {
		return nil, nil, err
	}
	p, err := readViewerOptions(options)
	return p, out, err
}

func readReducedCases(v any) ([]reducedInput, []string, error) {
	e := &errorList{}
	list, ok := v.([]any)
	if !ok || len(list) < 2 || len(list) > maxReducedCases {
		return nil, nil, &ValidationError{[]FieldError{{"cases", fmt.Sprintf("must be a list of 2 to %d cases: [{parameters: {P: 1000}, model}]", maxReducedCases)}}}
	}
	var in []reducedInput
	var names []string
	for i, c := range list {
		o := newObject(fmt.Sprintf("cases[%d]", i), c, e)
		if o.m == nil {
			return nil, nil, e.err()
		}
		one := reducedInput{label: o.str("label"), param: map[string]float64{}}
		ps := newObject(o.at("parameters"), o.get("parameters"), e)
		for _, k := range stringKeys(ps.m) {
			one.param[k], _ = ps.num(k)
		}
		own := stringKeys(ps.m)
		if i == 0 {
			names = own
		}
		if len(own) == 0 {
			o.fail("parameters", "is required: the value of each parameter in this case, {P: 1000, t: 0.01}")
		} else if !slices.Equal(own, names) {
			o.fail("parameters", "must have the same names in all the cases (%s)", strings.Join(names, ", "))
		}
		m, err := Parse(o.get("model"))
		o.done()
		if bad, ok := err.(*ValidationError); ok {
			for _, f := range bad.Errors {
				e.add(o.at("model")+"."+f.Path, "%s", f.Message)
			}
		} else if err != nil {
			return nil, nil, err
		}
		if err := e.err(); err != nil { // the first case with mistakes: the others often have the same
			return nil, nil, err
		}
		if why := m.notReducible(); why != "" {
			o.fail("model", "%s", why)
		} else if i > 0 && !m.sameMesh(in[0].m) {
			o.fail("model", "must have the nodes and elements of the first case: the parameters are its loads, materials, sections or supports, not its shape")
		}
		one.m = m
		in = append(in, one)
		if err := e.err(); err != nil {
			return nil, nil, err
		}
	}
	return in, names, nil
}

// notReducible tells why a model cannot be a case.
func (m *Model) notReducible() string {
	switch {
	case m.mem != nil:
		return "a membrane analysis is not reduced"
	case m.varies() || m.Analysis == "modal" || m.Analysis == "harmonic" || m.Analysis == "buckling" || m.Analysis == "spectrum":
		return fmt.Sprintf("an analysis %q is not reduced: each case is one equilibrium (static, or steady)", m.Analysis)
	case len(m.combos) > 0:
		return "goes without combinations: each case is one"
	}
	return ""
}

func (m *Model) sameMesh(o *Model) bool {
	if m.Dim != o.Dim || m.Stations != o.Stations || len(m.Nodes) != len(o.Nodes) || len(m.elems) != len(o.elems) || m.axisymmetric() != o.axisymmetric() {
		return false
	}
	lo, hi := o.bounds()
	tol := 1e-9 * hi.sub(lo).norm()
	for i, a := range m.Nodes {
		if a.sub(o.Nodes[i]).norm() > tol {
			return false
		}
	}
	for k, el := range m.elems {
		if el.typ != o.elems[k].typ || el.hidden() != o.elems[k].hidden() || !slices.Equal(el.nodes, o.elems[k].nodes) {
			return false
		}
	}
	return true
}

// reduce changes the states of the meshes, which are the cases, into the fields of the reduced model.
func (x *viewerExporter) reduce(ctx context.Context, rom *ReducedModel, red *reductionOptions, net *reducedNet) error {
	n := len(x.states)
	units := map[string]string{}
	for _, f := range fieldOrder {
		units[f.ResultName] = f.Units
		if f.Units == "" { // numbers of different things
			units[f.ResultName] = f.ResultName
		}
	}
	each := func(v *viewerMesh, do func(name string, list [][]float64) error) error {
		for _, values := range []map[string][][]float64{v.onPoints, v.onVertex} {
			for _, name := range slices.Sorted(maps.Keys(values)) {
				if err := ctx.Err(); err != nil {
					return err
				}
				if err := do(name, values[name]); err != nil {
					return err
				}
			}
		}
		return nil
	}
	// what is reduced: the strips repeat the forces of their bars, and the symbols follow the nodes
	results := func(do func(name string, list [][]float64) error) error {
		for _, v := range x.meshes {
			if v.symbols != "" || v.force != "" {
				continue
			}
			if err := each(v, do); err != nil {
				return err
			}
		}
		return nil
	}

	// the products of the cases, apart for each kind of result
	products := map[string][]float64{}
	err := results(func(name string, list [][]float64) error {
		for s := range n {
			if len(list) != n || len(list[s]) != len(list[0]) {
				return &SolveError{"the cases do not all have " + name + ": give them the same kind of analysis"}
			}
		}
		g := products[units[name]]
		if g == nil {
			g = make([]float64, n*n)
			products[units[name]] = g
		}
		for a := range n {
			for b := a; b < n; b++ {
				g[a*n+b] += dot(list[a], list[b])
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	all := mat.NewSymDense(n, nil)
	for _, u := range slices.Sorted(maps.Keys(products)) {
		g, top := products[u], 0.0
		for a := range n {
			top = math.Max(top, g[a*n+a])
		}
		for a := range n {
			for b := a; b < n && top > 0; b++ {
				all.SetSym(a, b, all.At(a, b)+g[a*n+b]/top)
			}
		}
	}
	largest, shown, trace := 0.0, 0, 0.0
	for a := range n {
		trace += all.At(a, a)
		if all.At(a, a) > largest {
			largest, shown = all.At(a, a), a
		}
	}
	if largest == 0 {
		return &SolveError{"all the results are 0 in all the cases"}
	}
	var eig mat.EigenSym
	if !eig.Factorize(all, true) {
		return &SolveError{"the fields of the reduced model could not be found"}
	}
	var vectors mat.Dense
	eig.VectorsTo(&vectors)
	// from the greatest
	energy := func(k int) float64 { return math.Max(0, eig.Values(nil)[n-1-k]) }
	at := func(s, k int) float64 { return vectors.At(s, n-1-k) }
	energies := make([]float64, n)
	for k := range n {
		energies[k] = energy(k)
	}
	left := func(s, modes int) float64 {
		sum := 0.0
		for k := modes; k < n; k++ {
			sum += at(s, k) * at(s, k) * energies[k]
		}
		return math.Sqrt(sum / largest)
	}
	worst := func(modes int) float64 {
		out := 0.0
		for s := range n {
			out = math.Max(out, left(s, modes))
		}
		return out
	}
	modes := 1
	for modes < min(n, red.modes) && worst(modes) > red.tolerance {
		modes++
	}

	// Field k is Σ mix[s][k]·case s. Its coefficients in the cases go up to 1.
	mix := make([][]float64, n)
	for s := range mix {
		mix[s] = make([]float64, modes)
		rom.Cases[s].Coefficients = make([]float64, modes)
		rom.Cases[s].Error = round6(left(s, modes))
	}
	size := make([]float64, modes) // the norm of each field, squared
	for k := range modes {
		top := 0.0
		for s := range n {
			if math.Abs(at(s, k)) > math.Abs(top)*(1+1e-9) {
				top = at(s, k)
			}
		}
		size[k] = energies[k] * top * top / largest
		for s := range n {
			mix[s][k] = at(s, k) * top
			if q := at(s, k) / top; math.Abs(q) > 1e-9 { // not the rounding of a 0
				rom.Cases[s].Coefficients[k] = round6(q)
			}
		}
	}
	rom.Error = round6(worst(modes))
	if red.show != "" {
		shown = slices.IndexFunc(rom.Cases, func(c ReducedCase) bool { return c.Name == red.show })
	}

	// the fields in the place of the cases, and what they leave out
	errors, tops := map[string]float64{}, map[string]float64{}
	for _, v := range x.meshes {
		counted := v.symbols == "" && v.force == ""
		for _, values := range []map[string][][]float64{v.onPoints, v.onVertex} {
			for name, list := range values {
				if err := ctx.Err(); err != nil {
					return err
				}
				if len(list) != n {
					return &SolveError{"the cases do not all have " + name}
				}
				out := make([][]float64, modes)
				for k := range out {
					out[k] = make([]float64, len(list[0]))
					for s := range n {
						for i, y := range list[s] {
							out[k][i] += mix[s][k] * y
						}
					}
				}
				for s := 0; s < n && counted; s++ {
					for i, y := range list[s] {
						tops[units[name]] = math.Max(tops[units[name]], math.Abs(y))
						for k, q := range rom.Cases[s].Coefficients {
							y -= q * out[k][i]
						}
						errors[name] = math.Max(errors[name], math.Abs(y))
					}
				}
				values[name] = out
			}
		}
	}
	rom.Fields = map[string]float64{}
	for name, e := range errors {
		if top := tops[units[name]]; top > 0 && x.drawn(name) {
			rom.Fields[name] = round6(e / top)
		}
	}
	net.leaveOut(rom, size)

	c := x.content
	for k := range modes {
		name := fmt.Sprintf("pod_%d", k+1)
		rom.States = append(rom.States, name)
		c.states = append(c.states, ViewerState{ID: k + 1, Name: name, Label: fmt.Sprintf("POD %d (%.3g %%)", k+1, 100*energies[k]/trace), Kind: "pod"})
	}
	x.combos = nil
	for _, one := range rom.Cases {
		b := ViewerCombination{Name: one.Name, Label: one.Label, Factors: map[string]float64{}}
		for k, q := range one.Coefficients {
			if q != 0 {
				b.Factors[rom.States[k]] = q
			}
		}
		x.combos = append(x.combos, one.Coefficients)
		if len(b.Factors) > 0 { // a case without loads is nothing to show
			c.combinations = append(c.combinations, b)
		}
		if one.Name == rom.Cases[shown].Name {
			c.shown = b
		}
	}
	if len(c.shown.Factors) == 0 {
		return &ValidationError{[]FieldError{{"options.reduction.show", "all the results of that case are 0"}}}
	}
	x.coefs = rom.Cases[shown].Coefficients
	x.states, x.scales = x.states[:modes], ones(modes)
	return nil
}

// reducedNet interpolates the coefficients between the cases: cubic radial functions (|r|³) and a linear part, which
// go through every case. With one parameter it is the natural cubic spline.
type reducedNet struct {
	names   []string
	lo, hi  []float64
	points  [][]float64 // of the cases, each parameter from 0 to 1
	inverse *mat.Dense
}

func newReducedNet(rom *ReducedModel) (*reducedNet, error) {
	fail := func(format string, a ...any) (*reducedNet, error) {
		return nil, &ValidationError{[]FieldError{{"cases", fmt.Sprintf(format, a...)}}}
	}
	n, d := len(rom.Cases), len(rom.Parameters)
	if d == 0 || n < d+1 {
		return fail("%d parameters need at least %d cases", d, d+1)
	}
	net := &reducedNet{names: rom.Parameters}
	for _, name := range rom.Parameters {
		lo, hi := math.Inf(1), math.Inf(-1)
		for _, c := range rom.Cases {
			v, ok := c.Parameters[name]
			if !ok || math.IsNaN(v) || math.IsInf(v, 0) {
				return fail("a case does not give the parameter %q", name)
			}
			lo, hi = math.Min(lo, v), math.Max(hi, v)
		}
		if !(hi > lo) {
			return fail("the parameter %q is the same in all the cases", name)
		}
		net.lo, net.hi = append(net.lo, lo), append(net.hi, hi)
	}
	for i, c := range rom.Cases {
		p := net.scaled(c.Parameters)
		for j, q := range net.points {
			if distance(p, q) < 1e-9 {
				return fail("the cases %d and %d have the same parameters", j+1, i+1)
			}
		}
		net.points = append(net.points, p)
	}
	a := mat.NewDense(n+d+1, n+d+1, nil)
	for i, p := range net.points {
		for j, v := range net.row(p) {
			a.Set(i, j, v)
			if j >= n {
				a.Set(j, i, v)
			}
		}
	}
	net.inverse = &mat.Dense{}
	if err := net.inverse.Inverse(a); err != nil {
		return fail("the parameters change together, or two cases are too close: give cases that change each parameter apart")
	}
	return net, nil
}

func distance(a, b []float64) float64 {
	sum := 0.0
	for i := range a {
		sum += (a[i] - b[i]) * (a[i] - b[i])
	}
	return math.Sqrt(sum)
}

func (r *reducedNet) scaled(p map[string]float64) []float64 {
	out := make([]float64, len(r.names))
	for i, name := range r.names {
		out[i] = (p[name] - r.lo[i]) / (r.hi[i] - r.lo[i])
	}
	return out
}

// row is the functions at a point: those of the cases, 1 and the parameters.
func (r *reducedNet) row(p []float64) []float64 {
	var out []float64
	for _, q := range r.points {
		out = append(out, math.Pow(distance(p, q), 3))
	}
	return append(append(out, 1), p...)
}

// weights gives how much of each case there is at a point: the interpolation of any value is Σ w·value.
func (r *reducedNet) weights(p []float64) []float64 {
	row := r.row(p)
	out := make([]float64, len(r.points))
	for s := range out {
		for j, v := range row {
			out[s] += v * r.inverse.At(j, s)
		}
	}
	return out
}

// leaveOut finds the error at each case of the interpolation of the others, without solving it again (Rippa, 1999: the
// weight of the case over the diagonal of the inverse). size is the squared norm of each field.
func (r *reducedNet) leaveOut(rom *ReducedModel, size []float64) {
	n := len(rom.Cases)
	top := 0.0
	for i := range n {
		top = math.Max(top, math.Abs(r.inverse.At(i, i)))
	}
	total, count := 0.0, 0
	for i := range n {
		d := r.inverse.At(i, i)
		if math.Abs(d) < 1e-9*top { // the others do not tell the linear part
			continue
		}
		sum := 0.0
		for k := range size {
			w := 0.0
			for s := range n {
				w += r.inverse.At(i, s) * rom.Cases[s].Coefficients[k]
			}
			sum += w / d * w / d * size[k]
		}
		e := round6(math.Sqrt(sum))
		rom.Cases[i].LeftOut = &e
		total, count = total+sum, count+1
	}
	if count > 0 {
		e := round6(math.Sqrt(total / float64(count)))
		rom.LeaveOneOut = &e
	}
}

// ReducedCoefficients gives the coefficients of a reduced model for some parameters: the femResultsModalValues of a
// message. The parameters must be within those of the cases: out of them nothing backs the result.
func ReducedCoefficients(rom *ReducedModel, parameters map[string]float64) (_ map[string]float64, err error) {
	defer caught(&err, nil)
	if rom == nil || len(rom.States) == 0 || len(rom.Cases) == 0 || len(rom.Cases) > maxReducedCases {
		return nil, &ValidationError{[]FieldError{{"rom", "must be the rom that fem.ReducedModel returns"}}}
	}
	for _, c := range rom.Cases {
		if len(c.Coefficients) != len(rom.States) {
			return nil, &ValidationError{[]FieldError{{"rom.cases", "must have a coefficient for each state"}}}
		}
	}
	net, err := newReducedNet(rom)
	if err != nil {
		return nil, err
	}
	e := &errorList{}
	for _, k := range slices.Sorted(maps.Keys(parameters)) {
		if !slices.Contains(rom.Parameters, k) {
			e.add("parameters."+k, "is not a parameter of the reduced model (%s)", strings.Join(rom.Parameters, ", "))
		}
	}
	for i, k := range rom.Parameters {
		v, ok := parameters[k]
		slack := 1e-9 * (net.hi[i] - net.lo[i])
		if !ok {
			e.add("parameters."+k, "is required")
		} else if !(v >= net.lo[i]-slack && v <= net.hi[i]+slack) {
			e.add("parameters."+k, "%g is outside the cases, which go from %g to %g", v, net.lo[i], net.hi[i])
		}
	}
	if err := e.err(); err != nil {
		return nil, err
	}
	out := map[string]float64{}
	w := net.weights(net.scaled(parameters))
	for k, name := range rom.States {
		sum := 0.0
		for s, c := range rom.Cases {
			sum += w[s] * c.Coefficients[k]
		}
		out[name] = round6(sum)
	}
	return out, nil
}
