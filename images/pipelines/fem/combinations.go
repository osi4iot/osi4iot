package fem

// Load cases and combinations (static and buckling analyses).
//
// Each load may name its case ("case": "G"). The combinations multiply the cases by factors: given one by one
// ({name, factors}) or made by the rules of EN 1990 from the kind of each case (loadCases): the ultimate limit
// state (6.10) and the characteristic, frequent and quasi-permanent serviceability ones. Each combination is a
// whole analysis of its loads (a linear one reuses the factorised stiffness of the first); the result is that of one
// combination (analysis.combination, by default the first, or in buckling the one with the lowest factor), with
// the summary of every combination and, in the static analysis, the envelope of the fields: their least and
// greatest values over the combinations and the combination that gives each.

import (
	"context"
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// caseKind is what EN 1990 needs of a load case.
type caseKind struct {
	permanent        bool
	gamma, gammaInf  float64 // permanent: unfavourable and favourable; variable: unfavourable (favourable 0)
	psi0, psi1, psi2 float64
	group            string // variable cases of one group do not act together (the directions of the wind)
	declared         bool
	label            string // what the viewer calls it (options.superposition)
}

// combination multiplies each load case by a factor.
type combination struct {
	name    string
	factors map[string]float64
	rule    string
}

// maxCombinations bounds the combinations of a model.
const maxCombinations = 500

// readCase reads the case of a load: its name, or "" when it has none.
func (m *Model) readCase(c *object) string {
	if !c.has("case") {
		m.unnamedLoad = append(m.unnamedLoad, c.path)
		return ""
	}
	name := c.str("case")
	switch {
	case name == "":
		c.fail("case", "must be the name of a load case")
	case !m.structural() || (m.Analysis != "static" && m.Analysis != "buckling"):
		c.fail("case", "load cases apply to the static and buckling analyses of structures")
	}
	m.caseNames[name] = true
	return name
}

// readCombinations reads loadCases and combinations, once the loads are read.
func (m *Model) readCombinations(o *object) {
	named := len(m.caseNames) > 0
	if named && len(m.unnamedLoad) > 0 {
		o.e.add(m.unnamedLoad[0], "has no case, and other loads have one: give every load its case (the weight is a case too)")
	}
	m.kinds = map[string]*caseKind{}
	if o.has("loadCases") {
		lc := newObject("loadCases", o.get("loadCases"), o.e)
		for _, name := range stringKeys(lc.m) {
			c := newObject(lc.at(name), lc.m[name], lc.e)
			lc.used[name] = true
			k := &caseKind{declared: true, label: c.str("label")}
			k.permanent = c.oneOf("type", "variable", "permanent", "variable") == "permanent"
			if k.permanent {
				k.gamma, k.gammaInf = c.numOr("gamma", 1.35), c.numOr("gammaInf", 1)
				for _, x := range []string{"psi0", "psi1", "psi2", "group"} {
					if c.has(x) {
						c.used[x] = true
						c.fail(x, "is for variable cases")
					}
				}
			} else {
				k.gamma = c.numOr("gamma", 1.5)
				k.psi0, k.psi1, k.psi2 = c.numOr("psi0", 0.7), c.numOr("psi1", 0.5), c.numOr("psi2", 0.3)
				k.group = c.str("group")
				if c.has("gammaInf") {
					c.used["gammaInf"] = true
					c.fail("gammaInf", "a variable case that helps is left out (0)")
				}
			}
			for _, v := range []float64{k.gamma, k.gammaInf, k.psi0, k.psi1, k.psi2} {
				if v < 0 {
					c.fail("type", "factors must not be negative")
					break
				}
			}
			c.done()
			m.kinds[name] = k
			if !m.caseNames[name] {
				m.warnings = append(m.warnings, fmt.Sprintf("the load case %q has no loads", name))
			}
		}
	}
	if !o.has("combinations") {
		if o.has("loadCases") && !named {
			o.fail("loadCases", "no load has a case: give each load its case (\"case\": \"G\")")
		}
		if len(m.caseNames) > 1 || (named && m.showCombo != "") {
			for _, name := range stringKeys(m.caseNames) { // each case alone
				m.combos = append(m.combos, combination{name: name, factors: map[string]float64{name: 1}})
			}
		}
		m.checkShown(o)
		return
	}
	if !named {
		o.fail("combinations", "no load has a case: give each load its case (\"case\": \"G\")")
		return
	}
	seen := map[string]bool{}
	add := func(c combination, path string) {
		if seen[c.name] {
			o.e.add(path, "a second combination named %q", c.name)
			return
		}
		seen[c.name] = true
		m.combos = append(m.combos, c)
	}
	o.objects("combinations", func(c *object) {
		if c.has("rule") {
			rule := c.oneOf("rule", "ULS", "ULS", "SLS", "SLSfrequent", "SLSquasiPermanent")
			prefix := c.str("name")
			if prefix == "" {
				prefix = rule
			}
			for _, name := range stringKeys(m.caseNames) {
				if m.kinds[name] == nil {
					c.fail("rule", "the case %q has no type: give it in loadCases (permanent or variable)", name)
					return
				}
			}
			list := m.ruleCombinations(rule)
			if len(list) > maxCombinations {
				c.fail("rule", "gives %d combinations, more than %d: put the cases that do not act together in a group, or give the combinations one by one", len(list), maxCombinations)
				return
			}
			for i, f := range list {
				add(combination{name: fmt.Sprintf("%s %d", prefix, i+1), factors: f, rule: rule}, c.path)
			}
			return
		}
		name := c.str("name")
		if name == "" {
			c.fail("name", "is required (or a rule: ULS, SLS, SLSfrequent, SLSquasiPermanent)")
			return
		}
		f, ok := c.get("factors").(map[string]any)
		if !ok {
			c.fail("factors", "is required: the factor of each load case, {\"G\": 1.35, \"Q\": 1.5}")
			return
		}
		p := newObject(c.at("factors"), f, c.e)
		factors := map[string]float64{}
		for _, k := range stringKeys(f) {
			v, _ := p.num(k)
			if !m.caseNames[k] && m.kinds[k] == nil {
				p.fail(k, "there is no load case %q (the cases are %s)", k, strings.Join(stringKeys(m.caseNames), ", "))
				continue
			}
			factors[k] = v
		}
		p.done()
		add(combination{name: name, factors: factors}, c.path)
	})
	if len(m.combos) > maxCombinations {
		o.fail("combinations", "there are %d combinations, more than %d", len(m.combos), maxCombinations)
	}
	m.checkShown(o)
}

func (m *Model) checkShown(o *object) {
	if m.showCombo == "" {
		return
	}
	for _, c := range m.combos {
		if c.name == m.showCombo {
			return
		}
	}
	names := make([]string, 0, len(m.combos))
	for _, c := range m.combos {
		names = append(names, c.name)
	}
	o.e.add("analysis.combination", "there is no combination %q (they are %s)", m.showCombo, strings.Join(names, ", "))
}

// ruleCombinations makes the combinations of EN 1990: ULS by 6.10 (the permanent cases all unfavourable or all
// favourable; each variable case leading, with γ, and the others of the other groups accompanying with γ·ψ0, or
// absent), SLS characteristic (1, ψ0), frequent (ψ1 the leading, ψ2 the others) and quasi-permanent (ψ2 all).
func (m *Model) ruleCombinations(rule string) []map[string]float64 {
	var perms []string
	groups := map[string][]string{}
	var order []string
	for _, name := range stringKeys(m.caseNames) {
		k := m.kinds[name]
		if k.permanent {
			perms = append(perms, name)
			continue
		}
		g := k.group
		if g == "" {
			g = "\x00" + name
		}
		if _, ok := groups[g]; !ok {
			order = append(order, g)
		}
		groups[g] = append(groups[g], name)
	}
	var out []map[string]float64
	seen := map[string]bool{}
	emit := func(f map[string]float64) {
		key := factorKey(f)
		if !seen[key] {
			seen[key] = true
			out = append(out, f)
		}
	}
	// accompany calls f with each choice of one case or none from every group but skip
	var accompany func(i int, skip string, chosen []string, f func([]string))
	accompany = func(i int, skip string, chosen []string, f func([]string)) {
		if i == len(order) {
			f(chosen)
			return
		}
		g := order[i]
		accompany(i+1, skip, chosen, f)
		if g == skip {
			return
		}
		for _, c := range groups[g] {
			accompany(i+1, skip, append(slices.Clip(chosen), c), f)
		}
	}
	permanent := func(unfavourable bool) map[string]float64 {
		f := map[string]float64{}
		for _, p := range perms {
			k := m.kinds[p]
			switch {
			case rule != "ULS":
				f[p] = 1
			case unfavourable:
				f[p] = k.gamma
			default:
				f[p] = k.gammaInf
			}
		}
		return f
	}
	sides := []bool{true}
	if rule == "ULS" {
		sides = []bool{true, false}
	}
	for _, unfav := range sides {
		if rule == "SLSquasiPermanent" {
			accompany(0, "", nil, func(chosen []string) {
				f := permanent(unfav)
				for _, c := range chosen {
					f[c] = m.kinds[c].psi2
				}
				emit(f)
			})
			continue
		}
		emit(permanent(unfav))
		for _, g := range order {
			for _, lead := range groups[g] {
				accompany(0, g, nil, func(chosen []string) {
					f := permanent(unfav)
					k := m.kinds[lead]
					switch rule {
					case "ULS":
						f[lead] = k.gamma
					case "SLS":
						f[lead] = 1
					case "SLSfrequent":
						f[lead] = k.psi1
					}
					for _, c := range chosen {
						kc := m.kinds[c]
						switch rule {
						case "ULS":
							f[c] = kc.gamma * kc.psi0
						case "SLS":
							f[c] = kc.psi0
						case "SLSfrequent":
							f[c] = kc.psi2
						}
					}
					emit(f)
				})
			}
		}
	}
	return out
}

func factorKey(f map[string]float64) string {
	var b strings.Builder
	for _, k := range stringKeys(f) {
		if f[k] != 0 {
			fmt.Fprintf(&b, "%s=%g;", k, f[k])
		}
	}
	return b.String()
}

// expression writes a combination: 1.35·G + 1.5·Q.
func (c combination) expression() string {
	var parts []string
	for _, k := range stringKeys(c.factors) {
		if f := c.factors[k]; f != 0 {
			parts = append(parts, strconv.FormatFloat(round6(f), 'g', -1, 64)+"·"+k)
		}
	}
	if len(parts) == 0 {
		return "0"
	}
	return strings.Join(parts, " + ")
}

// combine puts in the model the loads of a combination: each case multiplied by its factor, those of the same
// kind (fixed or not) in one. The cases without factor are there with 0, so that the frames have the same
// stations in every combination. restore gives the cases back.
func (m *Model) combine(c combination) (restore func()) {
	if m.baseCases == nil {
		m.saveCase()
		m.baseCases, m.baseFollows = m.cases, m.follows
	}
	n := len(m.Nodes)
	index := map[bool]int{}
	var merged []loadCase
	for _, fixed := range []bool{false, true} {
		for _, bc := range m.baseCases {
			if bc.fixed == fixed {
				index[fixed] = len(merged)
				merged = append(merged, loadCase{fixed: fixed, nodal: make([][6]float64, n), nodalQ: make([]float64, n),
					dT: make([]float64, n), elems: make([]elementLoads, len(m.elems))})
				break
			}
		}
	}
	for _, bc := range m.baseCases {
		f := c.factors[bc.name]
		t := &merged[index[bc.fixed]]
		for i := range bc.nodal {
			for d := range 6 {
				t.nodal[i][d] += f * bc.nodal[i][d]
			}
		}
		for i := range bc.nodalQ {
			t.nodalQ[i] += f * bc.nodalQ[i]
		}
		for i := range bc.dT {
			t.dT[i] += f * bc.dT[i]
		}
		if f != 0 {
			for _, e := range bc.edges {
				e.q, e.p = e.q.scale(f), f*e.p
				if e.pn != nil {
					pn := make([]float64, len(e.pn))
					for i, v := range e.pn {
						pn[i] = f * v
					}
					e.pn = pn
				}
				t.edges = append(t.edges, e)
			}
		}
		t.nodeConv = append(t.nodeConv, bc.nodeConv...)
		for k := range bc.elems {
			src, dst := bc.elems[k], &t.elems[k]
			for _, d := range src.dist {
				for i := range 6 {
					d.q0[i], d.q1[i] = f*d.q0[i], f*d.q1[i]
				}
				dst.dist = append(dst.dist, d)
			}
			for _, p := range src.point {
				for i := range 6 {
					p.f[i] *= f
				}
				dst.point = append(dst.point, p)
			}
			for i := range 3 {
				dst.dT[i] += f * src.dT[i]
				dst.corners[i] += f * src.corners[i]
			}
			dst.body = dst.body.add(src.body.scale(f))
			dst.surface = dst.surface.add(src.surface.scale(f))
			dst.qv += f * src.qv
		}
	}
	var follows []followLoad
	for _, fl := range m.baseFollows {
		bc := m.baseCases[fl.cas]
		f := c.factors[bc.name]
		if f == 0 {
			continue
		}
		fl.cas = index[bc.fixed]
		fl.p *= f
		for i := range 6 {
			fl.q0[i], fl.q1[i], fl.f[i] = f*fl.q0[i], f*fl.q1[i], f*fl.f[i]
		}
		if fl.hydro != nil {
			h := *fl.hydro
			h.gamma *= f
			fl.hydro = &h
		}
		follows = append(follows, fl)
	}
	m.cases, m.follows = merged, follows
	m.current = 0
	m.loadCase(0)
	return func() {
		m.cases, m.follows = m.baseCases, m.baseFollows
		m.current = 0
		m.loadCase(0)
	}
}

// CombinationResult is the summary of the analysis of one combination.
type CombinationResult struct {
	Name       string             `json:"name"`
	Expression string             `json:"expression"`
	Factors    map[string]float64 `json:"factors"`
	Rule       string             `json:"rule,omitempty"`
	Max        map[string]Peak    `json:"max,omitempty"`
	Reactions  map[string]float64 `json:"reactions,omitempty"`
	// buckling: the lowest factor; geometry nonlinear: whether all the loads were reached
	CriticalFactor *float64 `json:"criticalFactor,omitempty"`
	Converged      *bool    `json:"converged,omitempty"`
	Warnings       []string `json:"warnings,omitempty"`
}

// Envelope is the least and greatest value of each field over the combinations, and the combination (its index in
// combinations) that gives it.
type Envelope struct {
	Nodes     map[string]*EnvelopeList             `json:"nodes,omitempty"`
	Reactions map[string]map[string]*EnvelopeValue `json:"reactions,omitempty"`
	Elements  map[string]*EnvelopeTable            `json:"elements,omitempty"`
	Shells    map[string]*EnvelopeTable            `json:"shells,omitempty"`
	Gauss     map[string]*EnvelopeTable            `json:"gauss,omitempty"`
	// the largest absolute value of each field of the summary, and the combination
	Governing map[string]GoverningPeak `json:"governing,omitempty"`
}

type EnvelopeValue struct {
	Min   float64 `json:"min"`
	Max   float64 `json:"max"`
	MinBy int     `json:"minBy"`
	MaxBy int     `json:"maxBy"`
}

type EnvelopeList struct {
	Min   []float64 `json:"min"`
	Max   []float64 `json:"max"`
	MinBy []int     `json:"minBy"`
	MaxBy []int     `json:"maxBy"`
}

type EnvelopeTable struct {
	Min   [][]float64 `json:"min"`
	Max   [][]float64 `json:"max"`
	MinBy [][]int     `json:"minBy"`
	MaxBy [][]int     `json:"maxBy"`
}

type GoverningPeak struct {
	Peak
	Combination int `json:"combination"`
}

func (v *EnvelopeValue) add(i int, x float64) {
	if x < v.Min {
		v.Min, v.MinBy = x, i
	}
	if x > v.Max {
		v.Max, v.MaxBy = x, i
	}
}

func (l *EnvelopeList) add(i int, xs []float64) {
	if l.Min == nil {
		l.Min, l.Max = append([]float64(nil), xs...), append([]float64(nil), xs...)
		l.MinBy, l.MaxBy = make([]int, len(xs)), make([]int, len(xs))
		for j := range xs {
			l.MinBy[j], l.MaxBy[j] = i, i
		}
		return
	}
	for j, x := range xs[:min(len(xs), len(l.Min))] {
		if x < l.Min[j] {
			l.Min[j], l.MinBy[j] = x, i
		}
		if x > l.Max[j] {
			l.Max[j], l.MaxBy[j] = x, i
		}
	}
}

func (t *EnvelopeTable) add(i int, xs [][]float64) {
	if t.Min == nil {
		t.Min, t.Max, t.MinBy, t.MaxBy = make([][]float64, len(xs)), make([][]float64, len(xs)), make([][]int, len(xs)), make([][]int, len(xs))
	}
	for k, row := range xs[:min(len(xs), len(t.Min))] {
		if row == nil {
			continue
		}
		var l EnvelopeList
		if t.Min[k] != nil {
			l = EnvelopeList{t.Min[k], t.Max[k], t.MinBy[k], t.MaxBy[k]}
		}
		l.add(i, row)
		t.Min[k], t.Max[k], t.MinBy[k], t.MaxBy[k] = l.Min, l.Max, l.MinBy, l.MaxBy
	}
}

func (e *Envelope) add(i int, r *Result) {
	for name, v := range r.Nodes {
		if e.Nodes[name] == nil {
			e.Nodes[name] = &EnvelopeList{}
		}
		e.Nodes[name].add(i, v)
	}
	for comp, byNode := range r.Reactions {
		if e.Reactions[comp] == nil {
			e.Reactions[comp] = map[string]*EnvelopeValue{}
		}
		for node, x := range byNode {
			v := e.Reactions[comp][node]
			if v == nil {
				v = &EnvelopeValue{Min: x, Max: x, MinBy: i, MaxBy: i}
				e.Reactions[comp][node] = v
			}
			v.add(i, x)
		}
	}
	table := func(m map[string]*EnvelopeTable, name string, xs [][]float64) {
		if xs == nil {
			return
		}
		if m[name] == nil {
			m[name] = &EnvelopeTable{}
		}
		m[name].add(i, xs)
	}
	if el := r.Elements; el != nil {
		for name, xs := range map[string][][]float64{"N": el.N, "Vy": el.Vy, "Vz": el.Vz, "T": el.T, "My": el.My, "Mz": el.Mz,
			"ux": el.Ux, "uy": el.Uy, "uz": el.Uz} {
			table(e.Elements, name, xs)
		}
	}
	if sh := r.Shells; sh != nil {
		for name, xs := range map[string][][]float64{"Nx": sh.Nx, "Ny": sh.Ny, "Nxy": sh.Nxy, "Mx": sh.Mx, "My": sh.My, "Mxy": sh.Mxy} {
			table(e.Shells, name, xs)
		}
		if sh.Top != nil {
			table(e.Shells, "vonMisesTop", sh.Top.VonMises)
			table(e.Shells, "vonMisesBottom", sh.Bottom.VonMises)
		}
	}
	for name, xs := range r.Gauss {
		table(e.Gauss, name, xs)
	}
	if r.Summary != nil {
		for name, p := range r.Summary.Max {
			if g, ok := e.Governing[name]; !ok || math.Abs(p.Value) > math.Abs(g.Value) {
				e.Governing[name] = GoverningPeak{p, i}
			}
		}
	}
}

// runCombinations analyses each combination of the model.
func runCombinations(ctx context.Context, m *Model, opt Options) (*system, *Result, error) {
	var summaries []CombinationResult
	env := &Envelope{Nodes: map[string]*EnvelopeList{}, Reactions: map[string]map[string]*EnvelopeValue{},
		Elements: map[string]*EnvelopeTable{}, Shells: map[string]*EnvelopeTable{}, Gauss: map[string]*EnvelopeTable{},
		Governing: map[string]GoverningPeak{}}
	shown := -1
	for i, c := range m.combos {
		if c.name == m.showCombo {
			shown = i
		}
	}
	var keep *system
	var kept *Result
	defer func() { m.reuse = nil }()
	var owner *system // the system whose factorised stiffness the others reuse
	lowest := math.Inf(1)
	for i, c := range m.combos {
		restore := m.combine(c)
		s, r, err := runOne(ctx, m, opt)
		restore()
		if err != nil {
			if keep != nil {
				keep.release()
			}
			if owner != nil && owner != keep {
				owner.release()
			}
			return nil, nil, fmt.Errorf("combination %q (%s): %w", c.name, c.expression(), err)
		}
		cr := CombinationResult{Name: c.name, Expression: c.expression(), Factors: c.factors, Rule: c.rule, Warnings: r.Warnings}
		if r.Summary != nil {
			cr.Max, cr.Reactions, cr.CriticalFactor = r.Summary.Max, r.Summary.Reactions, r.Summary.CriticalFactor
		}
		if r.Convergence != nil {
			conv := r.Convergence.Converged
			cr.Converged = &conv
		}
		summaries = append(summaries, cr)
		if m.Analysis == "static" {
			env.add(i, r)
		}
		pick := i == shown
		if shown < 0 {
			if m.Analysis == "buckling" && cr.CriticalFactor != nil && *cr.CriticalFactor < lowest {
				lowest, pick = *cr.CriticalFactor, true
			} else if m.Analysis != "buckling" && i == 0 {
				pick = true
			}
		}
		if m.reuse != nil && m.reuse.owner == s {
			owner = s
		}
		if pick {
			if keep != nil && keep != owner {
				keep.release()
			}
			keep, kept = s, r
			kept.shown = i
		} else if s != owner {
			s.release()
		}
	}
	if owner != nil && owner != keep {
		owner.release()
	}
	if kept == nil { // buckling without a positive factor in any combination
		return nil, nil, &SolveError{"no combination has a positive buckling factor"}
	}
	m.combine(m.combos[kept.shown]) // the loads of the combination shown, for the viewer
	r := kept
	r.Combinations = summaries
	name := m.combos[kept.shown].name
	r.Combination = &name
	if m.Analysis == "static" {
		r.Envelope = env
	}
	if m.Analysis == "buckling" {
		low := math.Inf(1)
		for _, c := range summaries {
			if c.CriticalFactor != nil && *c.CriticalFactor < low {
				low = *c.CriticalFactor
			}
		}
		r.Summary.CriticalFactor = &low
	}
	var warn []string
	for _, c := range summaries {
		for _, w := range c.Warnings {
			if !slices.Contains(r.Warnings, w) && !slices.Contains(warn, w) {
				warn = append(warn, w)
			}
		}
	}
	sort.Strings(warn)
	r.Warnings = append(r.Warnings, warn...)
	return keep, r, nil
}

// staticFactor is the factorised stiffness of the first combination of a linear static analysis, which the others
// reuse.
type staticFactor struct {
	owner *system
	k     *skyline[float64]
	a     *skyline[float64] // the stiffness before it was factorised, for the refinement
}

func stringKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
