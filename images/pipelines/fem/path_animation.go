package fem

import "maps"

// The animation of a static path (geometry nonlinear, plastic hinges, plasticity of the continuum, pushover) in the
// viewer: the analysis keeps the steps it reaches, each as the state that gives its results again, and the export
// (viewer_animation.go) writes the whole fields of some of them, evenly spread along the path, as the frames.

// maxPathSteps is how many steps a path keeps at most: past them it keeps one of every two, then one of every four…
const maxPathSteps = 2 * maxStateFrames

// pathStep is a step of the path reached: its load factor, the displacement monitored, and what puts the system as
// it was then, ready for its results (s.result()).
type pathStep struct {
	lam, value float64
	apply      func()
}

type pathFrames struct {
	steps   []pathStep
	stride  int       // one step kept of every stride
	per     int       // about how many values each step keeps (for the solutions kept, kept.go)
	seen    int       // the steps reached since the first kept
	pending *pathStep // the last step reached, when it was not kept: the path ends with it
	// end puts the system back as the analysis left it, its results
	end func()
}

// startPath begins to keep the steps of a static path, if the export asked for them (or a solution kept for it).
func (s *system) startPath() {
	if !s.m.animatePath {
		return
	}
	per := len(s.u)
	if s.con != nil {
		per += len(s.u)
	}
	for _, e := range s.j2 {
		per += 14 * len(e.state)
	}
	for _, e := range s.j2s {
		for p := range 3 {
			per += 14 * len(e.state[p])
		}
	}
	s.path = &pathFrames{stride: 1, per: per}
}

// keepStep keeps a step reached, which apply gives back.
func (s *system) keepStep(lam, value float64, apply func()) {
	f := s.path
	if f == nil {
		return
	}
	step := pathStep{lam, value, apply}
	if f.seen%f.stride != 0 {
		f.seen++
		f.pending = &step
		return
	}
	f.seen++
	f.pending = nil
	f.steps = append(f.steps, step)
	if len(f.steps) > maxPathSteps {
		kept := f.steps[:0]
		for i := 0; i < len(f.steps); i += 2 {
			kept = append(kept, f.steps[i])
		}
		f.steps = kept
		f.stride *= 2
		f.seen = 1 // the step after the last kept is the first of the next stride
	}
}

// endPath ends the path with its last step reached, and keeps what puts the system back as it is now.
func (s *system) endPath(end func()) {
	f := s.path
	if f == nil {
		return
	}
	if f.pending != nil {
		f.steps = append(f.steps, *f.pending)
		f.pending = nil
	}
	f.end = end
	if len(f.steps) < 2 {
		s.path = nil
	}
}

// savePlastic gives what puts the state of the plastic hinges and of the plasticity of the continuum and of the
// shells back as it is now, a step reached (nil: the model has none).
func (s *system) savePlastic() func() {
	if !s.m.plastic {
		return nil
	}
	type solid struct {
		state         []j2State
		flowing, ever []bool
	}
	type shell struct {
		state         [3][]j2State
		flowing, ever [3][]bool
	}
	solids := make([]solid, len(s.j2))
	for i, e := range s.j2 {
		if e.law != nil {
			solids[i] = solid{append([]j2State(nil), e.state...), append([]bool(nil), e.flowing...), append([]bool(nil), e.ever...)}
		}
	}
	shells := make([]shell, len(s.j2s))
	for i, e := range s.j2s {
		for p := range 3 {
			shells[i].state[p] = append([]j2State(nil), e.state[p]...)
			shells[i].flowing[p] = append([]bool(nil), e.flowing[p]...)
			shells[i].ever[p] = append([]bool(nil), e.ever[p]...)
		}
	}
	var hinges []plasticHinge
	for _, j := range s.joints {
		if j.plastic != nil {
			hinges = append(hinges, *j.plastic)
		}
	}
	last, order := s.plasticLast, s.plasticOrder
	return func() {
		for i, e := range s.j2 {
			if e.law != nil {
				copy(e.state, solids[i].state)
				copy(e.flowing, solids[i].flowing)
				copy(e.ever, solids[i].ever)
			}
		}
		for i, e := range s.j2s {
			for p := range 3 {
				copy(e.state[p], shells[i].state[p])
				copy(e.flowing[p], shells[i].flowing[p])
				copy(e.ever[p], shells[i].ever[p])
			}
		}
		k := 0
		for _, j := range s.joints {
			if j.plastic != nil {
				*j.plastic = hinges[k]
				k++
			}
		}
		s.plasticLast, s.plasticOrder = last, order
	}
}

// saveContact gives what puts the state reached of the contact (where its nodes were, and the tractions of its friction)
// back as it is now (nil: the model has no contact in a nonlinear analysis).
func (s *system) saveContact() func() {
	c := s.con
	if c == nil {
		return nil
	}
	uc := append([]float64(nil), c.uc...)
	type friction struct {
		held map[int]vec3
		slid map[int]bool
		worn map[int]float64
	}
	pairs := make([]friction, len(s.m.contacts))
	for i, pair := range s.m.contacts {
		pairs[i] = friction{maps.Clone(pair.held), maps.Clone(pair.slid), maps.Clone(pair.worn)}
	}
	type multiplier struct {
		was  vec3
		worn float64
	}
	var duals []multiplier
	if c.dual != nil {
		for _, dn := range c.dual.nodes {
			duals = append(duals, multiplier{dn.was, dn.worn})
		}
	}
	return func() {
		copy(c.uc, uc)
		for i, x := range duals {
			c.dual.nodes[i].was, c.dual.nodes[i].worn = x.was, x.worn
		}
		for i, pair := range s.m.contacts {
			pair.held, pair.slid, pair.worn = maps.Clone(pairs[i].held), maps.Clone(pairs[i].slid), maps.Clone(pairs[i].worn)
		}
	}
}

// saveLoads gives what puts the loads of the system (on the nodes, in the pieces and along the frames) back as they
// are now, before they are scaled to a load factor (scaleLoads).
func (s *system) saveLoads() func() {
	nodal := append([]float64(nil), s.nodal...)
	pieces := make([][]float64, len(s.pieces))
	for k, p := range s.pieces {
		pieces[k] = append([]float64(nil), p.f...)
	}
	type subLoads struct {
		f      [12]float64
		q0, q1 [6]float64
	}
	subs := map[*subElement]subLoads{}
	for _, f := range s.frames {
		for _, sub := range f.subs {
			subs[sub] = subLoads{sub.f, sub.q0, sub.q1}
		}
	}
	return func() {
		copy(s.nodal, nodal)
		for k, p := range s.pieces {
			copy(p.f, pieces[k])
		}
		for sub, l := range subs {
			sub.f, sub.q0, sub.q1 = l.f, l.q0, l.q1
		}
	}
}
