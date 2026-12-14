package fem

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"math"
	"math/cmplx"
	"slices"
	"sort"

	"gonum.org/v1/gonum/mat"
)

// Series is the history (transient) or the frequency response (harmonic) of a
// field at some nodes or elements: [step][node or element].
type Series struct {
	Nodes     []int       `json:"nodes,omitempty"`
	Elements  []int       `json:"elements,omitempty"`
	Field     string      `json:"field"`
	At        *float64    `json:"at,omitempty"`
	Values    [][]float64 `json:"values,omitempty"`
	Max       []float64   `json:"max,omitempty"`
	TMax      []float64   `json:"tMax,omitempty"`
	Min       []float64   `json:"min,omitempty"`
	TMin      []float64   `json:"tMin,omitempty"`
	Amplitude [][]float64 `json:"amplitude,omitempty"`
	Phase     [][]float64 `json:"phase,omitempty"`
	spec      historySpec
}

// SeriesPeak is the largest value of a series, for the summary.
type SeriesPeak struct {
	Field     string   `json:"field"`
	Node      *int     `json:"node,omitempty"`
	Element   *int     `json:"element,omitempty"`
	Value     float64  `json:"value"`
	Time      *float64 `json:"time,omitempty"`
	Frequency *float64 `json:"frequency,omitempty"`
}

// Snapshot holds the full fields of an instant.
type Snapshot struct {
	Time        float64                       `json:"time"`
	Nodes       map[string][]float64          `json:"nodes"`
	Reactions   map[string]map[string]float64 `json:"reactions"`
	Elements    *ElementResults               `json:"elements,omitempty"`
	Gauss       map[string][][]float64        `json:"gauss,omitempty"`
	Shells      *ShellResults                 `json:"shells,omitempty"`
	Equilibrium *float64                      `json:"equilibriumError,omitempty"`
}

// caseSystem has the loads of one case, on the pieces of the same elements.
type caseSystem struct {
	function *timeFunction
	phase    float64
	sys      *system
	nodal    []float64 // nodal and edge loads
	f        []float64 // all the loads, on the equations
}

// response is what the harmonic and transient analyses share.
type response struct {
	s        *system
	k, m     *skyline[float64]
	cases    []*caseSystem
	baseLoad []float64 // M·ι, on the equations
	iota     []float64 // ι, on the degrees of freedom
	series   []*Series
	result   *Result
	heat     *heating // thermomechanical: the thermal loads of the instant
}

func (s *system) newResponse(ctx context.Context) (*response, error) {
	m := s.m
	r := &response{s: s, result: s.emptyResult()}
	r.k, r.m = s.matrices()
	for i := range m.cases {
		m.loadCase(i)
		c := &caseSystem{sys: newSystem(m), phase: m.cases[i].phase}
		if name := m.cases[i].function; name != "" {
			c.function = m.dyn.functions[name]
		}
		c.nodal = append([]float64(nil), c.sys.nodal...)
		for _, p := range c.sys.pieces[c.sys.nElem:] {
			for j, d := range p.dofs {
				c.nodal[d] += p.f[j]
			}
		}
		c.f = make([]float64, len(s.dofOf))
		for e, d := range s.dofOf {
			c.f[e] = c.nodal[d]
		}
		for _, p := range c.sys.pieces[:c.sys.nElem] {
			for a, da := range p.dofs {
				e := s.eq[da]
				if e < 0 {
					continue
				}
				c.f[e] += p.f[a]
				for b, db := range p.dofs {
					if i == 0 && s.eq[db] == -1 {
						c.f[e] -= p.k[a*p.n+b] * s.u[db]
					}
				}
			}
		}
		localVector(s.skew, c.f)
		r.cases = append(r.cases, c)
	}
	m.loadCase(0)
	// The stations of a bar show the jumps of the loads of every case.
	for k, f := range s.frames {
		for _, c := range r.cases {
			maps.Copy(f.point, c.sys.frames[k].point)
		}
	}
	s.pieces = s.pieces[:s.nElem]
	if b := m.dyn.base; b != nil {
		r.iota = s.influence(b.dir)
		r.baseLoad, _ = s.massTimes(r.iota)
	}
	if err := r.setSeries(ctx); err != nil {
		return nil, err
	}
	return r, nil
}

// setSeries prepares the histories. Without any, that of the degree of freedom
// that moves most under the loads applied statically.
func (r *response) setSeries(ctx context.Context) error {
	m := r.s.m
	specs := m.dyn.history
	if len(specs) == 0 && (m.thermal == nil || len(m.thermal.dyn.history) == 0) { // (the temperatures asked for are in the thermal part)
		x := make([]float64, r.k.n)
		for _, c := range r.cases {
			for e, v := range c.f {
				x[e] += v
			}
		}
		for e, v := range r.baseLoad {
			x[e] += v
		}
		fact := combine(1, r.k, 1e-6*scaleOf(r.k, r.m), r.m)
		if _, err := fact.factorise(ctx); err == nil {
			fact.solve(x)
		}
		best, at := -1.0, -1
		for e, d := range r.s.dofOf {
			v := math.Abs(x[e]) + math.Abs(r.s.m.dyn.u0[d]) + math.Abs(r.s.m.dyn.v0[d])
			if d/6 < len(r.s.m.Nodes) && d%6 < 3 && v > best {
				best, at = v, d
			}
		}
		if at < 0 {
			return &SolveError{"no node of the model can move"}
		}
		specs = []historySpec{{nodes: []int{at / 6}, field: dofNames[at%6]}}
		r.result.Warnings = append(r.result.Warnings, fmt.Sprintf("output.history was not given: showing %s of node %d", dofNames[at%6], at/6))
	}
	for _, h := range specs {
		x := &Series{Nodes: h.nodes, Elements: h.elems, Field: h.field, spec: h}
		if h.elems != nil {
			at := h.at
			x.At = &at
		}
		r.series = append(r.series, x)
	}
	r.result.History = r.series
	return nil
}

func scaleOf(k, m *skyline[float64]) float64 {
	a, b := 0.0, 0.0
	for j := 0; j < k.n; j++ {
		if d := m.diag(j); d > 0 {
			a, b = a+k.diag(j), b+d
		}
	}
	if b == 0 {
		return 0
	}
	return a / b
}

// mix sets the loads of the system as a combination of the cases: those of all
// the elements, or only of some (and then not the nodal ones).
func (r *response) mix(factor []float64, only []int) {
	s, m := r.s, r.s.m
	if only == nil {
		for d := range s.nodal {
			s.nodal[d] = 0
			for c, f := range factor {
				s.nodal[d] += f * r.cases[c].nodal[d]
			}
		}
		for i, p := range s.pieces {
			r.mixPiece(p, i, factor)
		}
		only = sequence(0, len(m.elems)-1, 1)
	}
	for i := range m.dT {
		m.dT[i] = 0
		for c, f := range factor {
			m.dT[i] += f * m.cases[c].dT[i]
		}
	}
	for _, k := range only {
		el := m.elems[k]
		var dT [3]float64
		for c, f := range factor {
			for j, v := range m.cases[c].elems[k].dT {
				dT[j] += f * v
			}
		}
		el.loads.dT = dT
		if fr := s.frames[k]; fr != nil {
			for i, sub := range fr.subs {
				sub.f, sub.q0, sub.q1, sub.dT = [12]float64{}, [6]float64{}, [6]float64{}, dT
				for c, f := range factor {
					o := r.cases[c].sys.frames[k].subs[i]
					for j := range sub.f {
						sub.f[j] += f * o.f[j]
					}
					for j := range sub.q0 {
						sub.q0[j] += f * o.q0[j]
						sub.q1[j] += f * o.q1[j]
					}
				}
			}
			continue
		}
		p := s.byElem[k]
		for j := range p.f {
			p.f[j] = 0
			for c, f := range factor {
				p.f[j] += f * r.cases[c].sys.byElem[k].f[j]
			}
		}
	}
}

// mixAll adds the thermal loads to those of mix.
func (r *response) mixAll(factor []float64, only []int) {
	r.mix(factor, only)
	if r.heat != nil {
		r.heat.addTo(only)
	}
}

func (r *response) mixPiece(p *piece, i int, factor []float64) {
	for j := range p.f {
		p.f[j] = 0
		for c, f := range factor {
			p.f[j] += f * r.cases[c].sys.pieces[i].f[j]
		}
	}
}

// values are the series at an instant: u, v and a are on the equations, and
// ground is the acceleration of the base.
func (r *response) values(u, v, a, factor []float64, ground float64) []float64 {
	s, m := r.s, r.s.m
	var out []float64
	ready := false
	for _, x := range r.series {
		for _, n := range x.spec.nodes {
			d, order := nodeField(x.Field)
			src := [][]float64{u, v, a}[order]
			val := 0.0
			if e := s.eq[6*n+d]; e >= 0 {
				val = src[e]
			} else if order == 0 {
				val = s.u[6*n+d]
			}
			if order == 2 && m.dyn.absolute && r.iota != nil {
				val += r.iota[6*n+d] * ground
			}
			out = append(out, val)
		}
		for _, k := range x.spec.elems {
			if !ready {
				for e, d := range s.dofOf {
					s.u[d] = u[e]
				}
				ready = true
				r.mixAll(factor, r.elementsOfSeries())
			}
			out = append(out, s.elementValue(k, x.Field, x.spec.at))
		}
	}
	return out
}

func (r *response) elementsOfSeries() []int {
	set := map[int]bool{}
	for _, x := range r.series {
		for _, k := range x.spec.elems {
			set[k] = true
		}
	}
	return sortedKeys(set)
}

// elementValue is a field of an element: at a fraction of a bar, or the mean of
// the Gauss points of a 2D element.
func (s *system) elementValue(k int, field string, at float64) float64 {
	el := s.m.elems[k]
	switch el.typ.kind {
	case kindFrame:
		i := 0
		for i+1 < len(el.cuts)-1 && at > el.cuts[i+1] {
			i++
		}
		sub := s.frames[k].subs[i]
		if s.geo != nil {
			s.geo.recover(sub)
		} else {
			sub.recover(el, s.u)
		}
		for c, name := range barFieldNames {
			if name == field {
				return sub.fields.f[c].at(at*el.bar.L - sub.x0)
			}
		}
	case kindShell:
		st := s.shellState(el, shellPoints[3])
		for c, name := range shellNames {
			if name == field {
				return st[c]
			}
		}
		side := 1.0
		if field == "vonMisesBottom" {
			side = -1
		}
		x, y, xy := s.shellFace(el, 3, st, side)
		return vonMises(x, y, 0, xy)
	case kindSolid:
		sum, points := 0.0, el.typ.stiffnessPoints()
		for q, g := range points {
			var v []float64
			if s.geo != nil {
				v = s.geo.solidValues(el, q)
			} else if e := s.j2Of(el); e != nil {
				v = e.values(q, s.m.planeType == "planeStrain", 1)
			} else {
				v = s.pointValues(el, g)
			}
			for c, name := range s.m.solidNames() {
				if name == field {
					sum += v[c]
				}
			}
		}
		return sum / float64(len(points))
	}
	_, n := s.axial(el, s.byElem[k])
	return n[0] + (n[len(n)-1]-n[0])*at
}

// rayleigh gives the damping matrix of the direct methods.
func (r *response) rayleigh(ctx context.Context) (*Rayleigh, error) {
	d := &r.s.m.dyn
	p := &Rayleigh{}
	switch d.damping.kind {
	case "rayleigh":
		p = d.damping.rayleigh
	case "frequencies":
		p = rayleighFrom(d.damping.f1, d.damping.x1, d.damping.f2, d.damping.x2)
	case "ratio":
		f1, f2 := d.damping.f1, d.damping.f2
		if f1 == 0 {
			pairs, err := r.s.eigen(ctx, r.k, r.m, max(2, d.modes))
			if err != nil {
				return nil, err
			}
			for i := range pairs {
				if w := pairs[i].omega() / (2 * math.Pi); w > 0 {
					if f1 == 0 {
						f1 = w
					}
					f2 = w
				}
			}
		}
		switch {
		case f1 == 0:
			return nil, &SolveError{"a damping ratio needs an elastic mode: give rayleigh alpha and beta"}
		case f2 <= f1*(1+1e-9):
			p = &Rayleigh{Alpha: 4 * math.Pi * f1 * d.damping.ratio}
		default:
			p = rayleighFrom(f1, d.damping.ratio, f2, d.damping.ratio)
		}
	}
	if p.Alpha < 0 || p.Beta < 0 {
		return nil, &SolveError{fmt.Sprintf("those damping ratios give a negative Rayleigh coefficient (alpha %.3g, beta %.3g), which feeds energy to some modes", p.Alpha, p.Beta)}
	}
	if d.damping.kind != "" {
		r.result.Rayleigh = p
	}
	return p, nil
}

// modalDamping is 2·ξ·ω of each mode.
func (r *response) modalDamping(pairs []eigenpair) ([]float64, error) {
	d := &r.s.m.dyn.damping
	p := d.rayleigh
	if d.kind == "frequencies" {
		p = rayleighFrom(d.f1, d.x1, d.f2, d.x2)
		if p.Alpha < 0 || p.Beta < 0 {
			return nil, &SolveError{"those damping ratios give a negative Rayleigh coefficient"}
		}
	}
	if d.kind == "rayleigh" || d.kind == "frequencies" {
		r.result.Rayleigh = p
	}
	out := make([]float64, len(pairs))
	elastic := 0
	for i := range pairs {
		w := pairs[i].omega()
		switch d.kind {
		case "ratio":
			out[i] = 2 * d.ratio * w
		case "ratios":
			if w > 0 {
				if elastic >= len(d.ratios) {
					return nil, &SolveError{fmt.Sprintf("damping.ratios has %d values, fewer than the elastic modes", len(d.ratios))}
				}
				out[i] = 2 * d.ratios[elastic] * w
				elastic++
			}
		case "rayleigh", "frequencies":
			out[i] = p.Alpha + p.Beta*w*w
		}
	}
	return out, nil
}

func (s *system) harmonic(ctx context.Context) (*Result, error) {
	r, err := s.newResponse(ctx)
	if err != nil {
		return nil, err
	}
	d := &s.m.dyn
	n := r.k.n
	f := make([]complex128, n)
	re, im := make([]float64, len(r.cases)), make([]float64, len(r.cases))
	for c, x := range r.cases {
		p := cmplx.Rect(1, x.phase*math.Pi/180)
		re[c], im[c] = real(p), imag(p)
		for e, v := range x.f {
			f[e] += p * complex(v, 0)
		}
	}
	var ground complex128
	if d.base != nil {
		ground = cmplx.Rect(d.base.scale, d.base.phase*math.Pi/180)
		for e, v := range r.baseLoad {
			f[e] -= ground * complex(v, 0)
		}
	}
	solve := func(w float64) ([]complex128, error) { return nil, nil }
	if d.method == "modal" {
		pairs, damp, err := r.modes(ctx)
		if err != nil {
			return nil, err
		}
		load := make([]complex128, len(pairs))
		for i, p := range pairs {
			for e, v := range p.phi {
				load[i] += complex(v, 0) * f[e]
			}
		}
		s.forced = func(w float64) ([]complex128, error) {
			q := make([]complex128, len(pairs))
			for i, p := range pairs {
				wi := p.omega()
				den := complex(wi*wi-w*w, w*damp[i])
				if cmplx.Abs(den) <= 1e-13*(wi*wi+w*w) {
					if cmplx.Abs(load[i]) == 0 {
						continue
					}
					return nil, resonance(w)
				}
				q[i] = load[i] / den
			}
			return q, nil
		}
		solve = func(w float64) ([]complex128, error) {
			q, err := s.forced(w)
			if err != nil {
				return nil, err
			}
			x := make([]complex128, n)
			for i, p := range pairs {
				for e, v := range p.phi {
					x[e] += q[i] * complex(v, 0)
				}
			}
			return x, nil
		}
	} else {
		ray, err := r.rayleigh(ctx)
		if err != nil {
			return nil, err
		}
		solve = func(w float64) ([]complex128, error) {
			a := newSkyline[complex128](r.k.first)
			ck, cm := complex(1, w*ray.Beta), complex(-w*w, w*ray.Alpha)
			for i := range a.v {
				a.v[i] = ck*complex(r.k.v[i], 0) + cm*complex(r.m.v[i], 0)
			}
			keep := a.clone()
			var pivot *pivotError
			if _, err := a.factorise(ctx); errors.As(err, &pivot) {
				return nil, resonance(w)
			} else if err != nil {
				return nil, interrupted(err)
			}
			x := append([]complex128(nil), f...)
			a.solve(x)
			res := keep.mul(x)
			for e := range res {
				res[e] = f[e] - res[e]
			}
			a.solve(res)
			var size, change float64
			for e := range x {
				size, change = math.Max(size, cmplx.Abs(x[e])), math.Max(change, cmplx.Abs(res[e]))
				x[e] += res[e]
			}
			if change > 1e-3*size {
				return nil, resonance(w)
			}
			return x, nil
		}
	}
	for _, x := range r.series {
		x.Amplitude, x.Phase = [][]float64{}, [][]float64{}
	}
	parts := func(x []complex128, by complex128) (a, b []float64) {
		a, b = make([]float64, n), make([]float64, n)
		for e, v := range x {
			v *= by
			a[e], b[e] = real(v), imag(v)
		}
		return a, b
	}
	for _, hz := range d.frequencies {
		if ctx.Err() != nil {
			return nil, interrupted(ctx.Err())
		}
		w := 2 * math.Pi * hz
		x, err := solve(w)
		if err != nil {
			return nil, err
		}
		globalVector(s.skew, x)
		ur, ui := parts(x, 1)
		vr, vi := parts(x, complex(0, w))
		ar, ai := parts(x, complex(-w*w, 0))
		a := r.values(ur, vr, ar, re, real(ground))
		b := r.values(ui, vi, ai, im, imag(ground))
		i := 0
		for _, sr := range r.series {
			var amp, ph []float64
			for range len(sr.spec.nodes) + len(sr.spec.elems) {
				z := complex(a[i], b[i])
				amp, ph = append(amp, cmplx.Abs(z)), append(ph, cmplx.Phase(z)*180/math.Pi)
				i++
			}
			sr.Amplitude, sr.Phase = append(sr.Amplitude, amp), append(sr.Phase, ph)
		}
	}
	s.m.loadCase(0)
	r.result.Frequencies = d.frequencies
	for _, sr := range r.series {
		for j := range sr.Amplitude[0] {
			p := sr.peakAt(j)
			for i, hz := range d.frequencies {
				if v := sr.Amplitude[i][j]; p.Frequency == nil || v > p.Value {
					f := hz
					p.Value, p.Frequency = v, &f
				}
			}
			r.result.Summary.Peaks = append(r.result.Summary.Peaks, p)
		}
	}
	return r.result, nil
}

func (x *Series) peakAt(j int) SeriesPeak {
	p := SeriesPeak{Field: x.Field}
	if x.spec.nodes != nil {
		p.Node = &x.spec.nodes[j]
	} else {
		p.Element = &x.spec.elems[j]
	}
	return p
}

func resonance(w float64) error {
	return &SolveError{fmt.Sprintf("the response is not bounded at %.6g Hz, a natural frequency: add damping or change the frequency", w/(2*math.Pi))}
}

// modes computes the modes of a superposition and their damping.
func (r *response) modes(ctx context.Context) ([]eigenpair, []float64, error) {
	pairs, err := r.s.eigen(ctx, r.k, r.m, r.s.m.dyn.modes)
	if err != nil {
		return nil, nil, err
	}
	r.s.addModes(r.result, pairs)
	damp, err := r.modalDamping(pairs)
	return pairs, damp, err
}

// stepper advances the structure in time.
type stepper interface {
	state() (u, v, a []float64)
	step(t float64)
	coordinates() []float64
}

func (r *response) factors(t float64) []float64 {
	f := make([]float64, len(r.cases))
	for c, x := range r.cases {
		f[c] = x.function.at(t)
	}
	return f
}

func (r *response) ground(t float64) float64 {
	b := r.s.m.dyn.base
	if b == nil {
		return 0
	}
	return b.scale * r.s.m.dyn.functions[b.function].at(t)
}

// load is the force vector at an instant.
func (r *response) load(t float64, withBase bool) []float64 {
	f := make([]float64, r.k.n)
	for _, x := range r.cases {
		if k := x.function.at(t); k != 0 {
			for e, v := range x.f {
				f[e] += k * v
			}
		}
	}
	if r.heat != nil {
		if len(r.s.skew) == 0 {
			r.heat.addLoad(f)
		} else {
			h := make([]float64, len(f))
			r.heat.addLoad(h)
			localVector(r.s.skew, h)
			for e := range f {
				f[e] += h[e]
			}
		}
	}
	if g := r.ground(t); withBase && g != 0 {
		for e, v := range r.baseLoad {
			f[e] -= g * v
		}
	}
	return f
}

func (s *system) transient(ctx context.Context) (*Result, error) {
	r, err := s.newResponse(ctx)
	if err != nil {
		return nil, err
	}
	d := &s.m.dyn
	u0, v0 := make([]float64, r.k.n), make([]float64, r.k.n)
	for e, dof := range s.dofOf {
		u0[e], v0[e] = d.u0[dof], d.v0[dof]
	}
	localDisp(s.skew, u0)
	localDisp(s.skew, v0)
	if d.fromStatic {
		fact := r.k.clone()
		if _, err := fact.factorise(ctx); err != nil {
			if pivot, ok := errors.AsType[*pivotError](err); ok {
				return nil, &SolveError{"initial: static needs a static solution, but " + s.free(s.dofOf[pivot.eq])}
			}
			return nil, interrupted(err)
		}
		u0 = r.load(0, false)
		fact.solve(u0)
	}
	r.warnSpacing()
	var st stepper
	var ray *Rayleigh
	if d.method == "modal" {
		st, err = r.newModal(ctx, u0, v0)
	} else {
		if ray, err = r.rayleigh(ctx); err == nil {
			st, err = r.newNewmark(ctx, ray, u0, v0)
		}
	}
	if err != nil {
		return nil, err
	}
	return r.integrate(ctx, st, ray, nil)
}

// beginSeries prepares the histories of a transient.
func beginSeries(list []*Series) {
	for _, x := range list {
		k := len(x.spec.nodes) + len(x.spec.elems)
		x.Values = [][]float64{}
		x.Max, x.TMax, x.Min, x.TMin = make([]float64, k), make([]float64, k), make([]float64, k), make([]float64, k)
	}
}

// track adds the values of a step to the histories.
func track(list []*Series, vals []float64, first bool, t float64, kept bool) {
	at := 0
	for _, x := range list {
		k := len(x.Max)
		row := vals[at : at+k]
		at += k
		for j, y := range row {
			if first || y > x.Max[j] {
				x.Max[j], x.TMax[j] = y, t
			}
			if first || y < x.Min[j] {
				x.Min[j], x.TMin[j] = y, t
			}
		}
		if kept {
			x.Values = append(x.Values, row)
		}
	}
}

// endSeries takes the peaks of the histories to the summary.
func endSeries(list []*Series, sum *Summary) {
	for _, x := range list {
		for j := range x.Max {
			p := x.peakAt(j)
			p.Value, p.Time = x.Max[j], &x.TMax[j]
			if math.Abs(x.Min[j]) > math.Abs(p.Value) {
				p.Value, p.Time = x.Min[j], &x.TMin[j]
			}
			sum.Peaks = append(sum.Peaks, p)
		}
	}
}

// integrate runs the steps. before is called at the start of each one.
func (r *response) integrate(ctx context.Context, st stepper, ray *Rayleigh, before func(t float64, kept bool)) (*Result, error) {
	s, d := r.s, &r.s.m.dyn
	beginSeries(r.series)
	next := 0
	for i := 0; i <= d.steps; i++ {
		if ctx.Err() != nil {
			return nil, interrupted(ctx.Err())
		}
		t := float64(i) * d.dt
		kept := i%d.every == 0 || i == d.steps
		if i > 0 {
			if before != nil {
				before(t, kept)
			}
			st.step(t)
		}
		u, v, a := st.state()
		u, v, a = globalCopy(s.skew, u), globalCopy(s.skew, v), globalCopy(s.skew, a)
		track(r.series, r.values(u, v, a, r.factors(t), r.ground(t)), i == 0, t, kept)
		if kept {
			r.result.Time = append(r.result.Time, t)
			if q := st.coordinates(); q != nil {
				r.result.ModalCoords = append(r.result.ModalCoords, append([]float64(nil), q...))
			}
		}
		// Each instant asked for is taken at its nearest step.
		for next < len(d.times) && int(math.Round(d.times[next]/d.dt)) <= i {
			r.snapshot(t, u, v, a, ray)
			next++
		}
	}
	s.m.loadCase(0)
	endSeries(r.series, r.result.Summary)
	return r.result, nil
}

// warnSpacing compares the step with the functions used.
func sortedNames(set map[string]float64) []string {
	var keys []string
	for k := range set {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func (r *response) warnSpacing() {
	d := &r.s.m.dyn
	used := map[*timeFunction]string{}
	for i, c := range r.cases {
		if c.function != nil {
			used[c.function] = r.s.m.cases[i].function
		}
	}
	if d.base != nil {
		used[d.functions[d.base.function]] = d.base.function
	}
	names := map[string]float64{}
	for f, name := range used {
		names[name] = f.spacing()
	}
	for _, c := range sortedNames(names) {
		if sp := names[c]; sp > 0 && d.dt > sp*(1+1e-9) {
			r.result.Warnings = append(r.result.Warnings, fmt.Sprintf("dt is too large for the function %q: use %.3g or less", c, sp))
		}
	}
}

func (r *response) snapshot(t float64, u, v, a []float64, ray *Rayleigh) {
	s := r.s
	for e, d := range s.dofOf {
		s.u[d] = u[e]
	}
	r.mixAll(r.factors(t), nil)
	full := func(x []float64) []float64 {
		out := make([]float64, len(s.u))
		for e, d := range s.dofOf {
			out[d] = x[e]
		}
		return out
	}
	vel, acc := full(v), full(a)
	inertia := append([]float64(nil), acc...)
	g := r.ground(t)
	for d := range r.iota {
		inertia[d] += g * r.iota[d]
	}
	s.extra = make([]float64, len(s.u))
	for _, p := range s.mass {
		for i, di := range p.dofs {
			for j, dj := range p.dofs {
				f := inertia[dj]
				if ray != nil {
					f += ray.Alpha * vel[dj]
				}
				if s.eq[di] != -2 {
					s.extra[di] += p.k[i*p.n+j] * f
				}
			}
		}
	}
	if ray != nil && ray.Beta > 0 {
		for _, p := range s.stiffness() {
			for i, di := range p.dofs {
				for j, dj := range p.dofs {
					s.extra[di] += ray.Beta * p.k[i*p.n+j] * vel[dj]
				}
			}
		}
	}
	s.shot = append([]float64(nil), s.u...)
	factors := r.factors(t)
	var heat *heating
	if r.heat != nil {
		heat = r.heat.copy()
	}
	s.shotLoads = func() {
		r.heat = heat
		r.mixAll(factors, nil)
	}
	s.temps = nil
	if heat != nil {
		s.temps = heat.temp
	}
	s.shots = append(s.shots, viewerShot{u: s.shot, loads: s.shotLoads, temps: s.temps})
	x := s.result()
	s.extra = nil
	shot := Snapshot{Time: t, Nodes: x.Nodes, Reactions: x.Reactions, Elements: x.Elements, Gauss: x.Gauss, Shells: x.Shells}
	if heat != nil {
		x.Nodes["T"] = heat.temp
	}
	if ray != nil { // a truncated modal basis is not in equilibrium at each instant
		e := x.Summary.Equilibrium
		shot.Equilibrium = &e
	}
	for k, name := range []string{"vx", "vy", "vz"} {
		if _, ok := x.Nodes[dofNames[k]]; !ok {
			continue
		}
		vs, as := make([]float64, len(s.m.Nodes)), make([]float64, len(s.m.Nodes))
		for n := range vs {
			vs[n], as[n] = vel[6*n+k], acc[6*n+k]
			if s.m.dyn.absolute {
				as[n] = inertia[6*n+k]
			}
		}
		x.Nodes[name], x.Nodes["a"+name[1:]] = vs, as
	}
	r.result.Snapshots = append(r.result.Snapshots, shot)
}

// newmark integrates the whole system, solving for the accelerations, so that
// β = 0 needs nothing special.
type newmark struct {
	r       *response
	ray     *Rayleigh
	fact    *skyline[float64]
	u, v, a []float64
}

// stable checks the step of a conditionally stable Newmark.
func (d *dynamics) stable(wMax float64) error {
	if 2*d.beta >= d.gamma || wMax == 0 {
		return nil
	}
	limit := 1 / (wMax * math.Sqrt(d.gamma/2-d.beta))
	if d.dt > limit {
		return &SolveError{fmt.Sprintf("with gamma %g and beta %g the integration is only stable for dt ≤ %.4g (dt is %.4g)", d.gamma, d.beta, limit, d.dt)}
	}
	return nil
}

func (r *response) newNewmark(ctx context.Context, ray *Rayleigh, u0, v0 []float64) (stepper, error) {
	d := &r.s.m.dyn
	if 2*d.beta < d.gamma {
		w, err := r.s.highestFrequency()
		if err != nil {
			return nil, err
		}
		if err := d.stable(w); err != nil {
			return nil, err
		}
	}
	if d.gamma > 0.5 {
		r.result.Warnings = append(r.result.Warnings, "gamma > 1/2 adds numerical damping and lowers the accuracy to first order")
	}
	st := &newmark{r: r, ray: ray, u: u0, v: v0}
	st.a = st.forces(r.load(0, true), u0, v0)
	m := r.m.clone()
	r.s.skew.holdDiag(m) // a component held: its acceleration is 0
	var pivot *pivotError
	if _, err := m.factorise(ctx); errors.As(err, &pivot) {
		// Degrees of freedom without mass: their acceleration is not determined.
		for e := range st.a {
			st.a[e] = 0
		}
		r.result.Warnings = append(r.result.Warnings, "some degrees of freedom have no mass: the initial acceleration is taken as 0")
	} else if err != nil {
		return nil, interrupted(err)
	} else {
		m.solve(st.a)
	}
	st.fact = combine(1+d.gamma*d.dt*ray.Alpha, r.m, d.dt*(d.gamma*ray.Beta+d.beta*d.dt), r.k)
	if _, err := st.fact.factorise(ctx); errors.As(err, &pivot) {
		return nil, &SolveError{r.s.free(r.s.dofOf[pivot.eq]) + "; that motion has no mass"}
	} else if err != nil {
		return nil, interrupted(err)
	}
	return st, nil
}

// forces is F − C·v − K·u.
func (n *newmark) forces(f, u, v []float64) []float64 {
	x := make([]float64, len(u))
	for e := range x {
		x[e] = u[e] + n.ray.Beta*v[e]
	}
	ku := n.r.k.mul(x)
	for e := range f {
		f[e] -= ku[e]
	}
	if n.ray.Alpha != 0 {
		mv := n.r.m.mul(v)
		for e := range f {
			f[e] -= n.ray.Alpha * mv[e]
		}
	}
	return f
}

func (n *newmark) state() (u, v, a []float64) { return n.u, n.v, n.a }
func (n *newmark) coordinates() []float64     { return nil }

func (n *newmark) step(t float64) {
	d := &n.r.s.m.dyn
	for e, a := range n.a {
		n.u[e] += d.dt*n.v[e] + d.dt*d.dt*(0.5-d.beta)*a
		n.v[e] += d.dt * (1 - d.gamma) * a
	}
	n.a = n.forces(n.r.load(t, true), n.u, n.v)
	n.fact.solve(n.a)
	for e, a := range n.a {
		n.u[e] += d.beta * d.dt * d.dt * a
		n.v[e] += d.gamma * d.dt * a
	}
}

// highestFrequency bounds ω_max of the mesh with that of its elements.
func (s *system) highestFrequency() (float64, error) {
	cannot := &SolveError{"the stability limit cannot be computed (an element without mass): use 2·beta ≥ gamma, which is stable for any dt"}
	top := 0.0
	// The springs have no mass: each one is shared among the elements that have all
	// its degrees of freedom, which keeps the bound (K = Σ Kₑ in any way).
	extra, err := s.springsOfElements(len(s.elementMass))
	if err != nil {
		return 0, err
	}
	for i, p := range s.pieces {
		mp := s.elementMass[i] // the nodal masses only lower ω
		var at []int
		for j, d := range p.dofs {
			if s.eq[d] != -2 {
				at = append(at, j)
			}
		}
		n := len(at)
		k, m := mat.NewSymDense(n, nil), mat.NewSymDense(n, nil)
		for a := range at {
			for b := a; b < n; b++ {
				v := p.k[at[a]*p.n+at[b]]
				if extra[i] != nil {
					v += extra[i][at[a]*p.n+at[b]]
				}
				k.SetSym(a, b, v)
				m.SetSym(a, b, mp.k[at[a]*p.n+at[b]])
			}
		}
		var ch mat.Cholesky
		if !ch.Factorize(m) {
			return 0, cannot
		}
		var l, li, t, red mat.Dense
		var tri mat.TriDense
		ch.LTo(&tri)
		l.CloneFrom(&tri)
		if err := li.Inverse(&l); err != nil {
			return 0, cannot
		}
		t.Mul(&li, k)
		red.Mul(&t, li.T())
		sym := mat.NewSymDense(n, nil)
		for a := range n {
			for b := a; b < n; b++ {
				sym.SetSym(a, b, (red.At(a, b)+red.At(b, a))/2)
			}
		}
		var eig mat.EigenSym
		if !eig.Factorize(sym, false) {
			return 0, cannot
		}
		top = math.Max(top, mat.Max(mat.NewVecDense(n, eig.Values(nil))))
	}
	return math.Sqrt(top), nil
}

// superposition integrates each mode on its own.
type superposition struct {
	r       *response
	pairs   []eigenpair
	step2   []oscillator
	load    [][]float64 // modal load of each case
	base    []float64
	q       []float64
	u, v, a []float64
}

// oscillator is q̈ + c·q̇ + w2·q = p(t).
type oscillator interface {
	set(q, v, p float64)
	next(p float64)
	get() (q, v, a float64)
}

func (r *response) newModal(ctx context.Context, u0, v0 []float64) (stepper, error) {
	d := &r.s.m.dyn
	pairs, damp, err := r.modes(ctx)
	if err != nil {
		return nil, err
	}
	if d.residual {
		if err := r.staticCorrection(ctx, pairs); err != nil {
			return nil, err
		}
	}
	st := &superposition{r: r, pairs: pairs, q: make([]float64, len(pairs)), load: make([][]float64, len(r.cases)), base: make([]float64, len(pairs))}
	mu, mv := r.m.mul(u0), r.m.mul(v0)
	last := 0.0
	for _, p := range pairs {
		last = math.Max(last, p.omega())
	}
	if d.modalNM {
		if err := d.stable(last); err != nil {
			return nil, err
		}
	}
	if last > 0 && d.dt > 2*math.Pi/last/10*(1+1e-9) {
		r.result.Warnings = append(r.result.Warnings, fmt.Sprintf("dt is larger than a tenth of the period of the last mode (%.3g)", 2*math.Pi/last))
	}
	for c, x := range r.cases {
		st.load[c] = make([]float64, 0, len(pairs))
		for _, p := range pairs {
			st.load[c] = append(st.load[c], dot(p.phi, x.f))
		}
	}
	for i, p := range pairs {
		if r.baseLoad != nil {
			st.base[i] = dot(p.phi, r.baseLoad)
		}
		w := p.omega()
		var o oscillator
		if d.modalNM {
			o = &newmark1{c: damp[i], k: w * w, dt: d.dt, gamma: d.gamma, beta: d.beta}
		} else {
			o = newExact(damp[i], w*w, d.dt)
		}
		o.set(dot(p.phi, mu), dot(p.phi, mv), st.modalLoad(i, 0))
		st.step2 = append(st.step2, o)
	}
	st.gather()
	return st, nil
}

// modalResidual is what the modes left out of a superposition add to the response to one excitation, as if they had no
// inertia nor damping: the static displacements under it, without those of the modes kept.
type modalResidual struct {
	label string
	u     []float64               // on the equations, for a unit of the excitation
	loads func()                  // puts in the system the loads of a unit of it
	at    func(t float64) float64 // the excitation
}

// staticCorrection calculates the residual of the base and of each function of the loads.
func (r *response) staticCorrection(ctx context.Context, pairs []eigenpair) error {
	type excitation struct {
		f []float64
		modalResidual
	}
	var list []excitation
	if r.baseLoad != nil {
		f := make([]float64, len(r.baseLoad))
		for e, v := range r.baseLoad {
			f[e] = -v
		}
		list = append(list, excitation{f, modalResidual{label: "base " + r.s.m.dyn.base.function, loads: func() { r.mixAll(make([]float64, len(r.cases)), nil) }, at: r.ground}})
	}
	for c, x := range r.cases {
		if !slices.ContainsFunc(x.f, func(v float64) bool { return v != 0 }) {
			continue
		}
		label := "constant loads"
		if name := r.s.m.cases[c].function; name != "" {
			label = "loads " + name
		}
		one := make([]float64, len(r.cases))
		one[c] = 1
		list = append(list, excitation{x.f, modalResidual{label: label, loads: func() { r.mixAll(one, nil) }, at: x.function.at}})
	}
	if len(list) == 0 {
		return nil
	}
	fact := r.k.clone()
	if _, err := fact.factorise(ctx); err != nil {
		if pivot, ok := errors.AsType[*pivotError](err); ok {
			return &SolveError{"the static correction needs a static solution (correction: false leaves it out), but " + r.s.free(r.s.dofOf[pivot.eq])}
		}
		return interrupted(err)
	}
	for _, x := range list {
		u := append([]float64(nil), x.f...)
		fact.solve(u)
		for _, p := range pairs {
			q := dot(p.phi, x.f) / (p.omega() * p.omega())
			for e, v := range p.phi {
				u[e] -= q * v
			}
		}
		x.u = u
		r.s.residuals = append(r.s.residuals, x.modalResidual)
	}
	return nil
}

func (s *superposition) modalLoad(i int, t float64) float64 {
	p := -s.base[i] * s.r.ground(t)
	for c, x := range s.r.cases {
		p += x.function.at(t) * s.load[c][i]
	}
	return p
}

func (s *superposition) step(t float64) {
	for i, o := range s.step2 {
		o.next(s.modalLoad(i, t))
	}
	s.gather()
}

func (s *superposition) gather() {
	n := s.r.k.n
	s.u, s.v, s.a = make([]float64, n), make([]float64, n), make([]float64, n)
	for i, o := range s.step2 {
		q, v, a := o.get()
		s.q[i] = q
		for e, f := range s.pairs[i].phi {
			s.u[e] += f * q
			s.v[e] += f * v
			s.a[e] += f * a
		}
	}
}

func (s *superposition) state() (u, v, a []float64) { return s.u, s.v, s.a }
func (s *superposition) coordinates() []float64     { return s.q }
