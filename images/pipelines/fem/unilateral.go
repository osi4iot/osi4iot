package fem

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// One-way parts of a structure (fem/FORMAT.md §5.1c): trusses that work only in tension (cables, braces) or only in
// compression (struts, contact), supports that only push (the ground under a footing: the node lifts off freely) and
// springs that only push. The static analysis finds which of them work by an active set: it solves with all of them,
// takes out those that work the wrong way (a tension-only truss in compression, a support that pulls, a spring that
// pulls) and puts back those that would be passed through (a slack truss stretched, a node that goes through its
// support), and solves again until nothing changes; with geometry linear or nonlinear, and before a buckling analysis
// (which takes the parts that work). Each solution is that of a linear (or nonlinear) structure: exact, with no
// penalty. Where the set comes back to one it has had, it changes one part at a time, the one that is most wrong.

// uniSupport is a degree of freedom of a node held one way: its reaction is sign times a positive force.
type uniSupport struct {
	node, dof int
	sign      float64
	open      bool // lifted off
}

// unilateral is the state of the one-way parts of a model.
type unilateral struct {
	supports  []uniSupport
	bilateral map[[2]int]bool // degrees of freedom also held both ways by a support
	members   []int           // trusses with only
	springs   []nodeSpring    // all the springs of the nodes as given; the one-way ones have sign
}

// maxUnilateralIterations bounds the solutions of the active set.
const maxUnilateralIterations = 100

// readOnly reads "only" of a property: tension (+1) or compression (−1).
func readOnly(c *object) (float64, bool) {
	if !c.has("only") {
		c.used["only"] = true
		return 0, false
	}
	if c.oneOf("only", "tension", "tension", "compression") == "compression" {
		return -1, true
	}
	return 1, true
}

// readOneWay reads "unilateral" of a support or a spring: "+" (it pushes along +) or "-".
func readOneWay(c *object) float64 {
	if !c.has("unilateral") {
		c.used["unilateral"] = true
		return 0
	}
	switch c.str("unilateral") {
	case "+":
		return 1
	case "-":
		return -1
	}
	c.fail("unilateral", `must be "+" (it pushes along the positive direction of its degrees of freedom: the node is free to move that way) or "-"`)
	return 0
}

// settleUnilateral checks the one-way parts and gathers them.
func (m *Model) settleUnilateral(e *errorList) {
	u := &unilateral{supports: m.uniSupports, bilateral: m.bilateral}
	for k, el := range m.elems {
		if el.only == 0 {
			continue
		}
		path := fmt.Sprintf("elements[%d]", k)
		if el.typ.kind != kindTruss || !m.structural() {
			e.add(path, "%s has only: it is for trusses (TRUSS2D, TRUSS3D) of a structural problem", el.typ.name)
			continue
		}
		u.members = append(u.members, k)
	}
	oneWaySprings := false
	for _, sp := range m.springs {
		oneWaySprings = oneWaySprings || sp.sign != 0
	}
	others := len(m.contacts) > 0 && !m.contactNL // contact and the ground supports of surfaces that are not linear (contact.go, surface.go)
	for _, sup := range m.surfaceSupports {
		others = others || !sup.linear
	}
	u.springs = append([]nodeSpring(nil), m.springs...)
	if len(u.members) == 0 && len(u.supports) == 0 && !oneWaySprings {
		if others && !m.plastic && !m.geo.on && (m.Analysis == "static" || m.Analysis == "buckling") {
			m.uni = u
		}
		return
	}
	u.springs = append([]nodeSpring(nil), m.springs...)
	switch {
	case m.plastic:
		e.add("properties", "one-way trusses, supports and springs are not taken with plastic hinges or plasticity")
		return
	case m.Analysis != "static" && m.Analysis != "buckling":
		m.warnings = append(m.warnings, fmt.Sprintf("the %s analysis takes the one-way trusses, supports and springs as working both ways", m.Analysis))
		return
	}
	m.uni = u
}

// apply puts the state into the model: the open supports out of the fixed ones, the springs that do not push out of
// them, the slack trusses without stiffness.
func (u *unilateral) apply(m *Model) {
	for _, s := range u.supports {
		if u.bilateral[[2]int{s.node, s.dof}] {
			continue
		}
		if !s.open {
			m.setFixed(s.node, s.dof, 0)
			continue
		}
		delete(m.fixed[s.node], s.dof)
		if len(m.fixed[s.node]) == 0 {
			delete(m.fixed, s.node)
		}
	}
	m.springs = m.springs[:0]
	for _, sp := range u.springs {
		if !sp.off {
			m.springs = append(m.springs, sp)
		}
	}
}

// reset makes every part work.
func (u *unilateral) reset(m *Model) {
	for i := range u.supports {
		u.supports[i].open = false
	}
	for i := range u.springs {
		u.springs[i].off = false
	}
	for _, k := range u.members {
		m.elems[k].slack = false
	}
	m.resetSurfaces()
	m.resetContacts()
}

// key names the state.
func (u *unilateral) key(m *Model) string {
	var b strings.Builder
	for _, s := range u.supports {
		b.WriteByte("01"[btoi(s.open)])
	}
	for _, sp := range u.springs {
		b.WriteByte("01"[btoi(sp.off)])
	}
	for _, k := range u.members {
		b.WriteByte("01"[btoi(m.elems[k].slack)])
	}
	for _, sup := range m.surfaceSupports {
		for _, sp := range sup.points {
			b.WriteString(strconv.Itoa(sp.state))
			b.WriteByte(',')
		}
	}
	for _, pair := range m.contacts {
		for _, c := range pair.nodes {
			b.WriteByte("01"[btoi(c.active)])
		}
	}
	return b.String()
}

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}

// uniChange is a part that works the wrong way: how wrong, against the largest value of its kind.
type uniChange struct {
	how   float64
	apply func()
}

// update changes the parts that work the wrong way in a solution; one, the most wrong, if single. It gives how many
// it changed.
func (u *unilateral) update(m *Model, r *Result, single bool) int {
	at := func(name string, n int) float64 {
		if v := r.Nodes[name]; n < len(v) {
			return v[n]
		}
		return 0
	}
	disp := func(n, d int) float64 { return at(dofNames[d], n) }
	// the scales of the displacements, reactions, axial forces and strains
	var uMax, rMax, nMax, eMax float64
	for _, name := range []string{"ux", "uy", "uz"} {
		for _, v := range r.Nodes[name] {
			uMax = math.Max(uMax, math.Abs(v))
		}
	}
	for _, name := range []string{"fx", "fy", "fz"} {
		for _, v := range r.Reactions[name] {
			rMax = math.Max(rMax, math.Abs(v))
		}
	}
	strain := func(k int) float64 {
		el := m.elems[k]
		a, b := el.nodes[0], el.nodes[1]
		d := vec3{disp(b, 0) - disp(a, 0), disp(b, 1) - disp(a, 1), disp(b, 2) - disp(a, 2)}
		L := el.bar.L
		e := d.dot(el.bar.axes[0]) / L
		if m.geo.on {
			e = el.bar.axes[0].scale(L).add(d).norm()/L - 1
		}
		return e - el.mat.Alpha*el.loads.dT[0]
	}
	axial := func(k int) float64 {
		if r.Elements == nil || k >= len(r.Elements.N) || len(r.Elements.N[k]) == 0 {
			return 0
		}
		sum := 0.0
		for _, v := range r.Elements.N[k] {
			sum += v
		}
		return sum / float64(len(r.Elements.N[k]))
	}
	for _, k := range u.members {
		nMax = math.Max(nMax, math.Abs(axial(k)))
		eMax = math.Max(eMax, math.Abs(strain(k)))
	}
	tiny := 1e-9
	var changes []uniChange
	for i := range u.supports {
		s := &u.supports[i]
		if u.bilateral[[2]int{s.node, s.dof}] {
			continue
		}
		if s.open {
			if v := s.sign * disp(s.node, s.dof); v < -tiny*uMax-1e-300 {
				changes = append(changes, uniChange{-v / uMax, func() { s.open = false }})
			}
			continue
		}
		react := r.Reactions["f"+string("xyz"[s.dof])][strconv.Itoa(s.node)]
		if v := s.sign * react; v < -tiny*rMax-1e-300 {
			changes = append(changes, uniChange{-v / rMax, func() { s.open = true }})
		}
	}
	for i := range u.springs {
		sp := &u.springs[i]
		if sp.sign == 0 {
			continue
		}
		v := sp.sign * disp(sp.node, sp.dof) // it pushes when it is pressed: v < 0
		switch {
		case sp.off && v < -tiny*uMax-1e-300:
			changes = append(changes, uniChange{-v / uMax, func() { sp.off = false }})
		case !sp.off && v > tiny*uMax+1e-300:
			changes = append(changes, uniChange{v / uMax, func() { sp.off = true }})
		}
	}
	for _, k := range u.members {
		el := m.elems[k]
		if el.slack {
			if v := el.only * strain(k); v > tiny*eMax+1e-300 {
				changes = append(changes, uniChange{v / eMax, func() { el.slack = false }})
			}
			continue
		}
		if v := el.only * axial(k); v < -tiny*nMax-1e-300 {
			changes = append(changes, uniChange{-v / nMax, func() { el.slack = true }})
		}
	}
	if len(m.surfaceSupports) > 0 || len(m.contacts) > 0 {
		disp := make([]float64, 6*len(m.Nodes))
		for d, name := range dofNames[:3] {
			for i, v := range r.Nodes[name] {
				disp[6*i+d] = v
			}
		}
		scale := math.Max(uMax, 1e-300)
		changes = append(changes, m.updateSurfaces(disp, scale)...)
		changes = append(changes, m.updateContacts(scale)...)
	}
	if single && len(changes) > 1 {
		sort.Slice(changes, func(i, j int) bool { return changes[i].how > changes[j].how })
		changes = changes[:1]
	}
	for _, c := range changes {
		c.apply()
	}
	return len(changes)
}

// UnilateralResult tells which one-way parts work.
type UnilateralResult struct {
	Iterations int `json:"iterations"` // the solutions of the active set
	// the trusses with only that do not work (slack cables, struts that would be pulled); the supports that do not
	// push (the node lifted off them) with the gap; the springs that do not push
	Slack       []int           `json:"slack"`
	Working     int             `json:"working"` // the trusses with only that work
	Lifted      []UnilateralDOF `json:"lifted"`
	Bearing     int             `json:"bearing"` // the one-way supports that push
	OpenSprings []UnilateralDOF `json:"openSprings,omitempty"`
}

// UnilateralDOF is a degree of freedom of a node and how far it moved from its support (along the support's
// direction: positive, away from it).
type UnilateralDOF struct {
	Node int     `json:"node"`
	DOF  string  `json:"dof"`
	Gap  float64 `json:"gap"`
}

func (u *unilateral) summary(m *Model, r *Result, iterations int) *UnilateralResult {
	out := &UnilateralResult{Iterations: iterations, Slack: []int{}, Lifted: []UnilateralDOF{}}
	disp := func(n, d int) float64 {
		if v := r.Nodes[dofNames[d]]; n < len(v) {
			return v[n]
		}
		return 0
	}
	for _, k := range u.members {
		if m.elems[k].slack {
			out.Slack = append(out.Slack, k)
		} else {
			out.Working++
		}
	}
	for _, s := range u.supports {
		switch {
		case u.bilateral[[2]int{s.node, s.dof}]:
		case s.open:
			out.Lifted = append(out.Lifted, UnilateralDOF{s.node, dofNames[s.dof], s.sign * disp(s.node, s.dof)})
		default:
			out.Bearing++
		}
	}
	for _, sp := range u.springs {
		if sp.sign != 0 && sp.off {
			out.OpenSprings = append(out.OpenSprings, UnilateralDOF{sp.node, dofNames[sp.dof], sp.sign * disp(sp.node, sp.dof)})
		}
	}
	return out
}

// describe tells the parts out of work, for an error.
func (u *unilateral) describe(m *Model) string {
	var parts []string
	var slack, lifted []int
	for _, k := range u.members {
		if m.elems[k].slack {
			slack = append(slack, k)
		}
	}
	for _, s := range u.supports {
		if s.open && !u.bilateral[[2]int{s.node, s.dof}] && !slices.Contains(lifted, s.node) {
			lifted = append(lifted, s.node)
		}
	}
	if len(slack) > 0 {
		parts = append(parts, "the trusses "+some(slack)+" slack")
	}
	if len(lifted) > 0 {
		parts = append(parts, "the nodes "+some(lifted)+" lifted off their supports")
	}
	if c := m.describeContacts(); c != "" {
		parts = append(parts, c)
	}
	return strings.Join(parts, " and ")
}

// runUnilateral analyses a model with one-way parts by the active set.
func (m *Model) runUnilateral(ctx context.Context, opt Options) (*system, *Result, error) {
	u := m.uni
	u.reset(m)
	analysis := m.Analysis
	defer func() { m.Analysis = analysis }()
	seen := map[string]bool{}
	single := false
	for it := 1; ; it++ {
		u.apply(m)
		m.Analysis = "static"
		s, r, err := runSolve(ctx, m, opt)
		m.Analysis = analysis
		if err != nil {
			var solveErr *SolveError
			if what := u.describe(m); what != "" && errors.As(err, &solveErr) {
				return nil, nil, &SolveError{fmt.Sprintf("with %s: %s", what, solveErr.Message)}
			}
			return nil, nil, err
		}
		if u.update(m, r, single) == 0 {
			if analysis != "static" {
				s.release()
				if s, r, err = runSolve(ctx, m, opt); err != nil {
					return nil, nil, err
				}
			}
			r.Unilateral = u.summary(m, r, it)
			return s, r, nil
		}
		s.release()
		key := u.key(m)
		if seen[key] {
			single = true
		}
		seen[key] = true
		if it >= maxUnilateralIterations {
			return nil, nil, &SolveError{fmt.Sprintf("the one-way trusses, supports and springs did not settle in %d solutions", maxUnilateralIterations)}
		}
		if err := ctx.Err(); err != nil {
			return nil, nil, &SolveError{"the analysis was interrupted: " + err.Error()}
		}
	}
}
