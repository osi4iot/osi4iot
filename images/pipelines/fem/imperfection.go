package fem

import (
	"context"
	"fmt"
	"math"
)

// Imperfections (analysis.imperfection, static with geometry nonlinear): the shapes of the linear buckling of the
// model under its loads (buckling.go), each with its largest translation scaled to its amplitude, added to the
// positions of the nodes, the hidden ones of the frames included (a bar of one element bows with its divisions). A
// perfect structure stays on its path past a bifurcation; one with the shape it buckles in, a little, bends from the
// first load and goes round it, as a real one: the path then shows how much it carries (its limit load, under the
// linear one) and how it gets there. The results are from the imperfect geometry: its displacements are those of the
// loads.

type imperfection struct {
	mode int // from 1
	amp  float64
}

// ImperfectionUsed is a shape of linear buckling added to the geometry, with its factor of the loads.
type ImperfectionUsed struct {
	Mode      int     `json:"mode"`
	Amplitude float64 `json:"amplitude"`
	Factor    float64 `json:"factor"`
}

// readImperfection reads analysis.imperfection: {mode, amplitude} or a list of them.
func (m *Model) readImperfection(a *object) {
	if !a.has("imperfection") {
		return
	}
	v := a.get("imperfection")
	list, ok := v.([]any)
	if !ok {
		list = []any{v}
	}
	if len(list) == 0 {
		a.fail("imperfection", "needs a shape: {mode, amplitude}")
		return
	}
	for i, x := range list {
		path := a.at("imperfection")
		if _, many := v.([]any); many {
			path = fmt.Sprintf("%s[%d]", path, i)
		}
		o := newObject(path, x, a.e)
		if o.m == nil {
			continue
		}
		mode := o.integer("mode", 1, 1, 100)
		amp := o.numOr("amplitude", math.NaN())
		if math.IsNaN(amp) || amp == 0 {
			o.fail("amplitude", "needs the largest translation of the shape, not 0 (a length: L/1000 of a column, say)")
		}
		o.done()
		m.geo.imperfect = append(m.geo.imperfect, imperfection{mode, amp})
	}
}

// applyImperfection solves the linear buckling of the model and moves its nodes by the shapes asked for. It gives
// what puts them back, the positions of the hidden nodes of the frames, and the shapes used.
func (m *Model) applyImperfection(ctx context.Context, opt Options) (restore func(), hidden map[int]vec3, used []ImperfectionUsed, err error) {
	analysis, geo, modes := m.Analysis, m.geo, m.dyn.modes
	most := 0
	for _, im := range geo.imperfect {
		most = max(most, im.mode)
	}
	m.Analysis, m.geo.on, m.dyn.modes = "buckling", false, most
	bs := newSystem(m)
	defer func() {
		m.Analysis, m.geo, m.dyn.modes = analysis, geo, modes
		bs.release()
	}()
	fail := func(e error) error {
		if se, ok := e.(*SolveError); ok {
			return &SolveError{"analysis.imperfection needs the linear buckling of the model under its loads: " + se.Message}
		}
		return e
	}
	if err = bs.number(ctx, opt); err != nil {
		return nil, nil, nil, fail(err)
	}
	if _, err = bs.buckling(ctx, opt); err != nil {
		return nil, nil, nil, fail(err)
	}
	field := make([]float64, len(bs.u))
	for _, im := range geo.imperfect {
		if im.mode > len(bs.pairs) {
			return nil, nil, nil, &SolveError{fmt.Sprintf("analysis.imperfection: the linear buckling of the model has %d shapes, not mode %d",
				len(bs.pairs), im.mode)}
		}
		pr := bs.pairs[im.mode-1]
		phi := globalCopy(bs.skew, pr.phi)
		for e, d := range bs.dofOf {
			if d%6 < 3 {
				field[d] += im.amp * phi[e]
			}
		}
		used = append(used, ImperfectionUsed{Mode: im.mode, Amplitude: im.amp, Factor: pr.lambda})
	}
	pos := bs.positions()
	hidden = map[int]vec3{}
	for n := len(m.Nodes); n < bs.nodes; n++ {
		hidden[n] = pos[n].add(vec3{field[6*n], field[6*n+1], field[6*n+2]})
	}
	saved := append([]vec3(nil), m.Nodes...)
	for n := range m.Nodes {
		m.Nodes[n] = m.Nodes[n].add(vec3{field[6*n], field[6*n+1], field[6*n+2]})
	}
	// the bars keep their local axes: a default orientation would turn those of a vertical bar that leans a little
	// by a quarter of a turn (the vertical, not the global X, becomes its reference)
	orients := make([][]float64, len(m.elems))
	for k, el := range m.elems {
		orients[k] = el.orient
		if el.bar != nil && m.Dim == 3 {
			y := el.bar.axes[1]
			el.orient = y[:]
		}
	}
	e := &errorList{}
	m.geometry(e)
	restore = func() {
		copy(m.Nodes, saved)
		for k, el := range m.elems {
			el.orient = orients[k]
		}
		m.geometry(&errorList{})
	}
	if len(e.list) > 0 {
		restore()
		return nil, nil, nil, &SolveError{"analysis.imperfection makes an element of no size or turned inside out: " + e.list[0].Path + " " +
			e.list[0].Message + " (a smaller amplitude)"}
	}
	return restore, hidden, used, nil
}

// positions gives the position of every node of the system, the hidden ones of the frames included.
func (s *system) positions() []vec3 {
	x := make([]vec3, s.nodes)
	copy(x, s.m.Nodes)
	for k, f := range s.frames {
		g := s.m.elems[k].bar
		for _, sub := range f.subs {
			x[sub.piece.dofs[6]/6] = g.a.add(g.axes[0].scale(sub.x0 + sub.L))
		}
	}
	for _, j := range s.joints { // the hidden node of a released end is at its node
		x[j.hidden] = x[j.node].add(j.arm)
	}
	return x
}

// imperfect moves the hidden nodes of the frames to the positions of the imperfection, and turns the axes of the
// sub-elements to their chords (the local stiffness stays that of the straight bar: the bow is small).
func (p *geoProblem) imperfect(hidden map[int]vec3) {
	if len(hidden) == 0 {
		return
	}
	for n, x := range hidden {
		p.x0[n] = x
	}
	chord := func(a, b int, e0 vec3) mat3 {
		d := p.x0[b].sub(p.x0[a])
		d = d.scale(1 / d.norm())
		v := e0.cross(d)
		if s := v.norm(); s > 0 {
			return expRot(v.scale(math.Atan2(s, e0.dot(d)) / s))
		}
		return identity3
	}
	for _, b := range p.beams {
		d := p.x0[b.n[1]].sub(p.x0[b.n[0]])
		b.beta0 = math.Atan2(d[1], d[0])
	}
	for _, c := range p.corots {
		if c.sub == nil {
			continue
		}
		r := chord(c.n[0], c.n[1], c.E0[0])
		for i := range 3 {
			c.E0[i] = r.vec(c.E0[i])
		}
	}
}
