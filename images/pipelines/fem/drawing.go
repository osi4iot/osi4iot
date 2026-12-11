package fem

import (
	"context"
	"fmt"
	"math"
)

// Drawing is a structure as lines: each bar through its stations, and the sides of
// the 2D elements and shells, with their displacements.
type Drawing struct {
	Lines   []DrawingLine
	MaxDisp float64
	Size    float64
	// Frequency of the mode drawn, and how many there are.
	Frequency float64
	Modes     int
}

// DrawingLine is a polyline and the displacements of its points.
type DrawingLine struct {
	Points, Disp [][3]float64
}

// Draw analyses a model and gives its deformed shape: that of a static analysis (or
// of the last instant of a direct transient), or a vibration mode (from 1).
func Draw(ctx context.Context, m *Model, opt Options, mode int) (_ *Drawing, err error) {
	opt.Budget = opt.Budget.scoped()
	defer caught(&err, opt.Budget)
	if m.Problem != "structural" {
		return nil, &SolveError{"only structures have a deformed shape"}
	}
	if m.Analysis == "harmonic" && m.dyn.method == "direct" {
		return nil, &SolveError{"a direct harmonic analysis has no shape to draw"}
	}
	if m.varies() && m.dyn.method != "modal" {
		saved, fields := m.dyn.times, m.dyn.fields
		m.dyn.times, m.dyn.fields = []float64{m.dyn.dt * float64(m.dyn.steps)}, "times"
		defer func() { m.dyn.times, m.dyn.fields = saved, fields }()
	}
	s, r, err := run(ctx, m, opt)
	if err != nil {
		return nil, err
	}
	defer s.release()
	x := &viewerExporter{m: m, s: s, p: &viewerOptions{}}
	x.setStates(r)
	m.loadCase(0)
	d := &Drawing{Modes: len(s.pairs)}
	at := 0
	if d.Modes > 0 {
		if mode < 1 || mode > d.Modes {
			return nil, &SolveError{fmt.Sprintf("there is no mode %d (from 1 to %d)", mode, d.Modes)}
		}
		at = mode - 1
		d.Frequency = s.pairs[at].omega() / (2 * math.Pi)
	}
	st := &x.states[at]
	add := func(points, disp []vec3) {
		l := DrawingLine{}
		for i := range points {
			l.Points, l.Disp = append(l.Points, points[i]), append(l.Disp, disp[i])
			d.MaxDisp = math.Max(d.MaxDisp, disp[i].norm())
		}
		d.Lines = append(d.Lines, l)
	}
	seen := map[[2]int]bool{}
	// the 3D continuum: the sides of its faces outside (through their middle nodes)
	for _, f := range m.freeFaces() {
		c := faceCorners(f)
		for i := range c {
			n := []int{f.nodes[i], f.nodes[(i+1)%c]}
			key := [2]int{min(n[0], n[1]), max(n[0], n[1])}
			if seen[key] {
				continue
			}
			seen[key] = true
			if len(f.nodes) > c {
				n = []int{n[0], f.nodes[c+i], n[1]}
			}
			var points, disp []vec3
			for _, k := range n {
				points, disp = append(points, m.Nodes[k]), append(disp, x.nodeDisp(st, k))
			}
			add(points, disp)
		}
	}
	for k, el := range m.elems {
		var points, disp []vec3
		if el.bar != nil {
			for i, a := range x.stationsOf(k) {
				points = append(points, el.bar.a.add(el.bar.axes[0].scale(a)))
				disp = append(disp, x.motion(st, k, i, 0, 0, 0))
			}
			add(points, disp)
			continue
		}
		for i := 0; i < el.typ.corners; i++ {
			n := []int{el.nodes[i], el.nodes[(i+1)%el.typ.corners]}
			key := [2]int{min(n[0], n[1]), max(n[0], n[1])}
			if seen[key] {
				continue
			}
			seen[key] = true
			if el.typ.nodes > el.typ.corners {
				n = []int{n[0], el.nodes[el.typ.corners+i], n[1]}
			}
			points, disp = nil, nil
			for _, j := range n {
				points, disp = append(points, m.Nodes[j]), append(disp, x.nodeDisp(st, j))
			}
			add(points, disp)
		}
	}
	lo, hi := m.bounds()
	d.Size = hi.sub(lo).norm()
	return d, nil
}

// SelectNodes and SelectElements resolve a selection of the model.
func (m *Model) SelectNodes(v any) ([]int, error)    { return m.selection(v, true) }
func (m *Model) SelectElements(v any) ([]int, error) { return m.selection(v, false) }

func (m *Model) selection(v any, nodes bool) ([]int, error) {
	e := &errorList{}
	path := "elements"
	if nodes {
		path = "nodes"
	}
	r := m.sel.resolve(path, v, e, nodes)
	if err := e.err(); err != nil {
		return nil, err
	}
	if len(r) == 0 {
		return nil, &ValidationError{[]FieldError{{path, "selects nothing"}}}
	}
	return r, nil
}

// ElementNodes are the nodes of an element, and Elements how many there are.
func (m *Model) ElementNodes(k int) []int { return m.elems[k].nodes }
func (m *Model) Elements() int            { return len(m.elems) }

// SharedBudget is the memory of the calculations of this process.
var SharedBudget = NewBudget()
