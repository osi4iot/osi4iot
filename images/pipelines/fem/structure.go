package fem

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
)

// Structure tells what was analysed, so that who wrote the model (an LLM) can compare
// it with what was asked for: a result says nothing of a wrong geometry.
type Structure struct {
	Elements       map[string]int `json:"elements"` // type → how many
	Size           []float64      `json:"size"`     // along x, y (and z)
	Bars           []BarGroup     `json:"bars,omitempty"`
	OtherBars      int            `json:"otherBars,omitempty"` // in groups not listed
	SupportedNodes int            `json:"supportedNodes"`
	// How each supported node is held, as the solver takes it
	Supports      []Support `json:"supports,omitempty"`
	OtherSupports int       `json:"otherSupports,omitempty"` // those not listed
	// Elastic supports: the nodes with springs, and the elements on a foundation
	SpringNodes        int        `json:"springNodes,omitempty"`
	FoundationElements int        `json:"foundationElements,omitempty"`
	LoadedBars         []BarGroup `json:"loadedBars,omitempty"` // with distributed or point loads
	LoadedNodes        int        `json:"loadedNodes,omitempty"`
	// The concentrated loads: where they are and whether that is a node or inside a bar
	PointLoads      []PointLoad `json:"pointLoads,omitempty"`
	OtherPointLoads int         `json:"otherPointLoads,omitempty"` // those not listed
	// The distributed loads: the stretches [[from], [to]] that have them. Those that follow
	// one another in a line are one.
	LineLoads      [][2][]float64 `json:"lineLoads,omitempty"`
	OtherLineLoads int            `json:"otherLineLoads,omitempty"` // those not listed
	// The materials given by their name, with the values used
	UsualMaterials map[string]UsualMaterial `json:"usualMaterials,omitempty"`
	// Bars joined only to fixed nodes: they give nothing to the rest, nor take from it
	BetweenSupports []int `json:"betweenSupports,omitempty"`

	members int // the bars, with those that follow one another in a line as one
}

// BarGroup is the bars of the same length and direction.
type BarGroup struct {
	Count  int     `json:"count"`
	Along  string  `json:"along"` // x, y, z or inclined
	Length float64 `json:"length"`
	// Of the loaded horizontal bars: their vertical coordinate (y in 2D, z in 3D)
	Height *float64 `json:"height,omitempty"`
}

// PointLoad is a concentrated load.
type PointLoad struct {
	At []float64          `json:"at"`
	On string             `json:"on"` // node or bar
	F  map[string]float64 `json:"load"`

	at    vec3
	force [6]float64
}

const maxPointLoads = 20

// Support is a supported node of a structural model: where it is and what is held.
type Support struct {
	At []float64 `json:"at"`
	// fixed (all its degrees of freedom), pinned (its displacements, not its
	// rotations), or the degrees of freedom held: ["uy"] is a roller
	Kind  string   `json:"kind"`
	Fixed []string `json:"fixed,omitempty"` // when it is not fixed nor pinned
	// what it is held to, when not to zero
	Moved map[string]float64 `json:"moved,omitempty"`
}

const maxSupports = 20

const maxBarGroups = 12

// Structure describes the model.
func (m *Model) Structure() *Structure {
	out := &Structure{Elements: map[string]int{}}
	lo, hi := m.bounds()
	for k := 0; k < m.Dim; k++ {
		out.Size = append(out.Size, round6(hi[k]-lo[k]))
	}
	supported := map[int]bool{}
	for _, x := range []*Model{m, m.thermal} {
		if x == nil {
			continue
		}
		for n, dofs := range x.fixed {
			if len(dofs) > 0 {
				supported[n] = true
			}
		}
	}
	out.SupportedNodes = len(supported)
	if m.structural() {
		out.Supports, out.OtherSupports = m.supports()
		sprung := map[int]bool{}
		for _, sp := range m.springs {
			sprung[sp.node] = true
		}
		out.SpringNodes, out.FoundationElements = len(sprung), len(m.foundations)
	}

	type key struct {
		along          string
		length, height float64
		level          bool
	}
	bars, loaded := map[key]int{}, map[key]int{}
	has, loadedNode := m.nodeDOFs(), map[int]bool{}
	held := func(n int) bool {
		for d, is := range has[n] {
			if _, fixed := m.fixed[n][d]; is && !fixed {
				return false
			}
		}
		return true
	}
	at := map[int][]int{} // the bars of each node
	for k, el := range m.elems {
		out.Elements[el.typ.name]++
		if el.typ.kind == kindSolid || el.typ.kind == kindShell {
			continue
		}
		g := key{along: "inclined"}
		d := m.Nodes[el.nodes[1]].sub(m.Nodes[el.nodes[0]])
		g.length = round6(d.norm())
		for i, name := range []string{"x", "y", "z"} {
			if math.Abs(d[i]) > (1-1e-9)*d.norm() {
				g.along = name
			}
		}
		bars[g]++
		up := m.Dim - 1
		if math.Abs(d[up]) < 1e-9*d.norm() {
			g.level, g.height = true, round6(m.Nodes[el.nodes[0]][up])
		}
		if m.loadedBar(k) {
			loaded[g]++
		}
		ends := el.nodes[:2]
		if m.structural() && held(ends[0]) && held(ends[1]) {
			out.BetweenSupports = append(out.BetweenSupports, k)
		}
		for _, n := range ends {
			at[n] = append(at[n], k)
		}
	}
	// A structure that is only such bars (a fixed beam) is as it is.
	if len(out.BetweenSupports) == len(m.elems) {
		out.BetweenSupports = nil
	}
	for _, c := range m.cases {
		for n, f := range c.nodal {
			if f != [6]float64{} {
				loadedNode[n] = true
			}
		}
	}
	out.LoadedNodes = len(loadedNode)
	for i, p := range m.points {
		if i >= maxPointLoads {
			out.OtherPointLoads = len(m.points) - maxPointLoads
			break
		}
		p.F = map[string]float64{}
		for k, v := range p.force {
			if v != 0 {
				p.F[forceKeys[k]] = v
			}
		}
		for k := 0; k < m.Dim; k++ {
			p.At = append(p.At, round6(p.at[k]))
		}
		out.PointLoads = append(out.PointLoads, p)
	}

	for _, list := range at {
		out.members += len(list)
	}
	out.members /= 2
	out.UsualMaterials = m.usual
	lines := m.loadedLines()
	for _, l := range lines[:min(len(lines), maxLineLoads)] {
		var ends [2][]float64
		for i, p := range l {
			for k := 0; k < m.Dim; k++ {
				ends[i] = append(ends[i], round6(p[k]))
			}
		}
		out.LineLoads = append(out.LineLoads, ends)
	}
	out.OtherLineLoads = len(lines) - len(out.LineLoads)
	for n, list := range at {
		// a support between two bars in line makes them two spans (a continuous beam), as somebody counts them
		if len(list) == 2 && len(m.fixed[n]) == 0 {
			a, b := m.away(list[0], n), m.away(list[1], n)
			if a.dot(b) < -(1-1e-9)*a.norm()*b.norm() {
				out.members--
			}
		}
	}
	listed := func(groups map[key]int) (list []BarGroup, others int) {
		for g, n := range groups {
			b := BarGroup{Count: n, Along: g.along, Length: g.length}
			if g.level {
				h := g.height
				b.Height = &h
			}
			list = append(list, b)
		}
		sort.Slice(list, func(i, j int) bool {
			a, b := list[i], list[j]
			if a.Count != b.Count {
				return a.Count > b.Count
			}
			if a.Along != b.Along {
				return a.Along < b.Along
			}
			if a.Length != b.Length {
				return a.Length < b.Length
			}
			return a.Height != nil && b.Height != nil && *a.Height < *b.Height
		})
		for _, g := range list[min(len(list), maxBarGroups):] {
			others += g.Count
		}
		return list[:min(len(list), maxBarGroups)], others
	}
	out.Bars, out.OtherBars = listed(bars)
	out.LoadedBars, _ = listed(loaded)
	return out
}

// supports describes the supported nodes, by their place.
func (m *Model) supports() (list []Support, others int) {
	has := m.nodeDOFs()
	nodes := make([]int, 0, len(m.fixed))
	for n, dofs := range m.fixed {
		if len(dofs) > 0 {
			nodes = append(nodes, n)
		}
	}
	sort.Ints(nodes)
	for _, n := range nodes {
		if len(list) == maxSupports {
			others++
			continue
		}
		s := Support{}
		for k := 0; k < m.Dim; k++ {
			s.At = append(s.At, round6(m.Nodes[n][k]))
		}
		all, moves, turns := true, true, false
		var held []string
		for d := range 6 {
			if !has[n][d] {
				continue
			}
			v, fixed := m.fixed[n][d]
			if fixed {
				held = append(held, dofNames[d])
				if v != 0 {
					if s.Moved == nil {
						s.Moved = map[string]float64{}
					}
					s.Moved[dofNames[d]] = v
				}
			} else {
				all = false
			}
			if d < 3 && !fixed {
				moves = false
			}
			if d >= 3 && fixed {
				turns = true
			}
		}
		switch {
		case all:
			s.Kind = "fixed"
		case moves && !turns:
			s.Kind = "pinned"
		default:
			s.Kind, s.Fixed = "partial", held
		}
		list = append(list, s)
	}
	return list, others
}

// away is the direction in which a bar leaves a node.
func (m *Model) away(k, n int) vec3 {
	a, b := m.elems[k].nodes[0], m.elems[k].nodes[1]
	if a != n {
		a, b = b, a
	}
	return m.Nodes[b].sub(m.Nodes[a])
}

// loadedBar tells whether a bar has distributed or point loads in some case.
func (m *Model) loadedBar(k int) bool {
	for _, c := range m.cases {
		if k >= len(c.elems) {
			continue
		}
		for _, q := range c.elems[k].dist {
			if q.q0 != [6]float64{} || q.q1 != [6]float64{} {
				return true
			}
		}
		for _, p := range c.elems[k].point {
			if p.f != [6]float64{} {
				return true
			}
		}
	}
	return false
}

// warnStructure warns of what is nearly always a mistake.
func (m *Model) warnStructure() {
	if list := m.Structure().BetweenSupports; len(list) > 0 {
		m.warnings = append(m.warnings, "bars joined only to fixed nodes, which take no part in the rest of the structure: "+some(list))
	}
}

func some(list []int) string {
	text := strings.Trim(fmt.Sprint(list[:min(len(list), 12)]), "[]")
	if len(list) > 12 {
		text += "…"
	}
	return text
}

func round6(v float64) float64 {
	if v == 0 {
		return 0
	}
	p := math.Pow(10, 5-math.Floor(math.Log10(math.Abs(v))))
	if r := math.Round(v*p) / p; !math.IsNaN(r) && !math.IsInf(r, 0) {
		return r
	}
	return v
}

// Expected is what the user described, to check that a model is of it. What is nil is
// not checked.
type Expected struct {
	Size []float64 // overall size along the axes
	Bars *int      // columns, beams, braces…
	Load []float64 // total of the loads along the axes (static analyses)
	// Where the concentrated loads are, from the lower left corner of the structure
	Points [][]float64
	// Where the distributed loads of the bars are, as stretches: [[[x, y], [x, y]], …]
	Lines [][2][]float64
}

// ReadExpected reads {size, bars, load, points, lines}.
func ReadExpected(v any) (_ Expected, err error) {
	defer caught(&err, nil)
	e := &errorList{}
	var x Expected
	o := newObject("expected", v, e)
	if o.m == nil {
		return x, e.err()
	}
	for key, to := range map[string]*[]float64{"size": &x.Size, "load": &x.Load} {
		if !o.has(key) {
			o.used[key] = true
			continue
		}
		list, ok := toVector(o.get(key))
		if !ok || len(list) == 0 || len(list) > 3 {
			o.fail(key, "must be an array of numbers: [x, y, z]")
		}
		*to = list
	}
	if o.has("points") {
		x.Points = [][]float64{}
		list := o.array("points")
		if one, ok := toVector(list); ok && len(one) > 0 {
			list = []any{list} // a single point
		}
		for _, v := range list {
			p, ok := toVector(v)
			if !ok || len(p) < 1 || len(p) > 3 {
				o.fail("points", "must be a list of points: [[x, y], …]")
				break
			}
			x.Points = append(x.Points, p)
		}
	} else {
		o.used["points"] = true
	}
	if o.has("lines") {
		x.Lines = [][2][]float64{}
		list := o.array("lines")
		if one, ok := readStretch(list); ok {
			x.Lines, list = append(x.Lines, one), nil // a single stretch
		}
		for _, v := range list {
			l, ok := readStretch(v)
			if !ok {
				o.fail("lines", "must be a list of stretches: [[[x, y], [x, y]], …]")
				break
			}
			x.Lines = append(x.Lines, l)
		}
	} else {
		o.used["lines"] = true
	}
	if o.has("bars") {
		n := o.integer("bars", 0, 0, maxGenerated)
		x.Bars = &n
	} else {
		o.used["bars"] = true
	}
	o.done()
	return x, e.err()
}

// same compares amounts along the axes. Neither their order nor their signs count (the
// vertical is y or z, and downwards is negative), nor those that are nothing.
func same(a, b []float64) bool {
	order := func(list []float64) []float64 {
		biggest := 0.0
		for _, v := range list {
			biggest = math.Max(biggest, math.Abs(v))
		}
		var out []float64
		for _, v := range list {
			if math.Abs(v) > 1e-9*biggest {
				out = append(out, math.Abs(v))
			}
		}
		sort.Float64s(out)
		return out
	}
	x, y := order(a), order(b)
	if len(x) != len(y) {
		return false
	}
	for i := range x {
		if math.Abs(x[i]-y[i]) > 0.01*y[i] {
			return false
		}
	}
	return true
}

// checkPoints compares where the concentrated loads are with where they should be.
func (m *Model) checkPoints(want [][]float64, add func(path, format string, args ...any)) {
	lo, hi := m.bounds()
	tol := 0.01 * hi.sub(lo).norm()
	var places []PointLoad // the different ones
	near := func(a, b vec3) bool { return a.sub(b).norm() <= tol }
	for _, p := range m.points {
		p.at = p.at.sub(lo)
		found := false
		for _, q := range places {
			found = found || near(p.at, q.at)
		}
		if !found {
			places = append(places, p)
		}
		if len(places) > maxPointLoads {
			break // what is wrong is already clear
		}
	}
	// as JSON, to be copied
	text := func(list []any) string {
		data, _ := json.Marshal(list)
		return string(data)
	}
	show := func(p vec3) string {
		for k := range p {
			p[k] = round6(p[k])
		}
		return text(coords(p, m.Dim))
	}
	used := make([]bool, len(want))
	for _, p := range places[:min(len(places), maxPointLoads)] {
		found := false
		for i, w := range want {
			var q vec3
			copy(q[:], w)
			if near(p.at, q) {
				found, used[i] = true, true
			}
		}
		if !found {
			add("points", "there is a concentrated load at %v (in a %s), where the description has none", show(p.at), p.On)
		}
	}
	for i, w := range want {
		if !used[i] {
			at := vec3{}
			copy(at[:], w)
			add("points", "there is no concentrated load at %s from the lower left corner, where the description has one. Give it by its position: {\"point\": %s, …}", show(at), show(at.add(lo)))
		}
	}
}

// PointLoads counts the concentrated loads.
func (m *Model) PointLoads() int { return len(m.points) }

// lines counts the elements that are bars.
func (m *Model) lines() int {
	n := 0
	for _, el := range m.elems {
		if el.typ.kind != kindSolid && el.typ.kind != kindShell {
			n++
		}
	}
	return n
}

// Bars counts the bars as somebody would: those that follow one another in a line, with
// nothing else joined or supported between them, are one.
func (m *Model) Bars() int { return m.Structure().members }

// Check tells in what a model is not the structure expected; r is its result, or nil
// to check it before it is solved.
func (m *Model) Check(x Expected, r *Result) []FieldError {
	s := m.Structure()
	out := []FieldError{}
	add := func(path, format string, args ...any) {
		out = append(out, FieldError{Path: path, Message: fmt.Sprintf(format, args...)})
	}
	var what []string
	for _, b := range s.Bars {
		what = append(what, fmt.Sprintf("%d along %s of %g", b.Count, b.Along, b.Length))
	}
	if x.Size != nil && !same(s.Size, x.Size) {
		add("size", "the model is not the structure described: its size is %v, not %v", s.Size, x.Size)
	}
	count := m.lines()
	if x.Bars != nil && *x.Bars != count && *x.Bars != s.members {
		add("bars", "the model is not the structure described: it has %d bars, not %d (%s)", count, *x.Bars, strings.Join(what, "; "))
	}
	if x.Points != nil {
		m.checkPoints(x.Points, add)
	}
	if x.Lines != nil {
		m.checkLines(x.Lines, add)
	}
	if len(s.BetweenSupports) > 0 {
		add("elements", "the bars %s join fixed nodes only, so they are not part of the structure: remove them, and move their loads to the bars that should have them", some(s.BetweenSupports))
	}
	if x.Load != nil && r != nil && m.Analysis == "static" && r.Summary != nil && m.structural() {
		var total []float64
		for _, k := range []string{"fx", "fy", "fz"} {
			total = append(total, r.Summary.Applied[k])
		}
		if !same(total, x.Load) {
			add("load", "the total of the loads is %.6g, not %.6g: check their values, their units and the bars that have them", total, x.Load)
		}
	}
	return out
}
