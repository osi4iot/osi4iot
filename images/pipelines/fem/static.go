package fem

import (
	"context"
	"errors"
	"fmt"
	"math"
	"reflect"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Options bound a call.
type Options struct {
	MaxMemoryMB int     // 512 by default
	Budget      *Budget // memory shared with other calls; nil: no limit but the previous
	// KeepForViewer keeps the solution, for the next export to the viewer of the same model (kept.go), with the steps
	// of a static path for its animation
	KeepForViewer bool
}

// SolveError is a model that is valid but has no solution, or needs too much.
type SolveError struct{ Message string }

func (e *SolveError) Error() string { return e.Message }

// tooLargeText ends the message of a model that needs more memory than its limit.
const tooLargeText = ") and the limit is "

// TooLarge tells whether a calculation was refused because the model needs more memory than its limit
// (MaxMemoryMB): a coarser mesh is needed.
func TooLarge(err error) bool {
	var e *SolveError
	return errors.As(err, &e) && strings.Contains(e.Message, tooLargeText)
}

// system is a model assembled on its equations.
type system struct {
	m        *Model
	per      int // degrees of freedom per node in the numbering of the pieces
	nodes    int // the model's and the internal ones
	pieces   []*piece
	frames   map[int]*frameBar
	byElem   map[int]*piece
	brickNow *geoSolid // the HEXA8 whose results were asked last (enhanced.go)
	nodal    []float64
	u        []float64
	// a harmonic analysis by modal superposition: the coordinates of its modes at a frequency (rad/s), for the viewer
	forced  func(w float64) ([]complex128, error)
	eq      []int // equation of each degree of freedom; -1 prescribed, -2 it does not exist
	dofOf   []int // degree of freedom of each equation
	k       *skyline[float64]
	profile int
	// base: the profile of the tangent without the contact (nil without contact), which a nonlinear analysis couples
	// only where the contact meets now
	base []int
	mass []*piece
	// elementMass are the masses of the elements, one per stiffness piece.
	elementMass []*piece
	pairs       []eigenpair       // of a modal analysis or superposition
	residuals   []modalResidual   // the static correction of a modal superposition (response.go)
	peaks       [][3]float64      // a response spectrum: the largest coefficient of each elastic mode in each direction
	shot        []float64         // displacements of the last snapshot
	temps       []float64         // temperatures of the nodes, in a thermomechanical analysis
	shotLoads   func()            // sets the loads of the last snapshot
	shots       []viewerShot      // every snapshot, for an animation in the viewer (viewer_animation.go)
	release     func()            // gives back the memory reserved
	start       func([][]float64) // changes the start vectors of the modes, in the tests
	denseMax    int               // up to these equations the modes come from a dense solution
	// geometry nonlinear with analysis.imperfection: the positions of the hidden nodes of the frames, and the shapes
	imperfectX   map[int]vec3
	imperfection []ImperfectionUsed
	nElem        int         // the first pieces are those of the elements
	springs      []*piece    // the elastic supports: stiffness only
	extra        []float64   // inertia and damping forces, for the reactions
	extraScale   float64     // the largest of the terms summed in extra, when they may cancel
	geo          *geoProblem // the nonlinear analysis that gave u, whose elements give the forces
	skew         skewSet     // the nodes whose equations are in local axes (local_axes.go)
	skewOf       map[int]int
	globalMass   *skyline[float64]  // the mass of a dynamic analysis in the global axes, with supports in local ones
	joints       []frameJoint       // the released ends of the frames and the nodes of the line hinges (hinges.go)
	lineJoints   []frameJoint       // those of the line hinges of shells (shell_hinges.go)
	shellNodes   map[*element][]int // the nodes of the shells on a line hinge, some of them hidden
	partner      map[int]int        // the node of each hidden node of a joint
	jointK       []*piece           // the springs of the semi-rigid joints
	penalty      bool               // 3D with geometry nonlinear: the rotations of the joints tied by a penalty
	tie          *tieSet            // the slave nodes in contact (contact.go)
	con          *contactRun        // the contact by the penalty (contact_nl.go)
	tied         []*piece           // the pieces of the stiffness on the unknowns, with them
	plasticOrder int                // the plastic hinges yielded so far (plastic.go)
	j2           []*geoSolid        // the elastoplastic elements of the continuum (j2.go)
	j2By         map[*element]*geoSolid
	j2s          []*shellJ2 // the elastoplastic shells (shell_plastic.go)
	j2sBy        map[*element]*shellJ2
	plasticLast  plasticSteps // the last step reached
	path         *pathFrames  // the steps of a static path, for an animation in the viewer (path_animation.go)
}

// Solve analyses a validated model.
func Solve(ctx context.Context, m *Model, opt Options) (_ *Result, err error) {
	opt.Budget = opt.Budget.scoped()
	defer caught(&err, opt.Budget)
	if m.mem != nil {
		r, err := solveMembrane(ctx, m)
		if err == nil {
			keepMembrane(m, r)
		}
		return r, err
	}
	// a solution kept keeps the steps of a static path too, for its animation (path_animation.go)
	if opt.KeepForViewer && m.Analysis == "static" && (m.geo.on || m.plastic) && len(m.combos) == 0 && !m.animatePath {
		m.animatePath = true
		defer func() { m.animatePath = false }()
	}
	s, r, err := run(ctx, m, opt)
	if err != nil {
		return nil, err
	}
	s.release()
	if opt.KeepForViewer {
		keepRun(m, s, r)
	}
	return r, nil
}

// run analyses a model and returns the system too, as the analysis leaves it. The
// caller must release it.
func run(ctx context.Context, m *Model, opt Options) (s *system, r *Result, err error) {
	if len(m.combos) > 0 && (m.Analysis == "static" || m.Analysis == "buckling") && m.mem == nil {
		begin := time.Now()
		s, r, err = runCombinations(ctx, m, opt)
		if err == nil {
			r.TimeMs = float64(time.Since(begin).Microseconds()) / 1000
		}
		return s, r, err
	}
	return runOne(ctx, m, opt)
}

// runOne analyses the loads in the model.
func runOne(ctx context.Context, m *Model, opt Options) (s *system, r *Result, err error) {
	if m.uni != nil && m.mem == nil {
		begin := time.Now()
		if s, r, err = m.runUnilateral(ctx, opt); err == nil {
			r.TimeMs = float64(time.Since(begin).Microseconds()) / 1000
		}
		return s, r, err
	}
	return runSolve(ctx, m, opt)
}

// runSolve analyses the loads in the model as it is.
func runSolve(ctx context.Context, m *Model, opt Options) (s *system, r *Result, err error) {
	begin := time.Now()
	if m.mem != nil {
		// the exports that need a linear system (drawings, live updates, stresses in cross sections)
		return nil, nil, &ValidationError{[]FieldError{{"analysis.type", "this function does not take a membrane analysis: fem.Solve, fem.ToViewer and fem.ViewerUpdate do"}}}
	}
	v := m.resultValues()
	if len(m.combos) > 0 && m.Analysis == "static" && !m.superposed {
		v *= 5 // the envelope: least, greatest and their combinations
	}
	if v > maxValues {
		return nil, nil, &SolveError{fmt.Sprintf("the result would have about %d values and the limit is %d: use fewer divisions or stations", v, maxValues)}
	}
	var hidden map[int]vec3
	var used []ImperfectionUsed
	if m.geo.on && m.Analysis == "static" && len(m.geo.imperfect) > 0 {
		var restore func()
		if restore, hidden, used, err = m.applyImperfection(ctx, opt); err != nil {
			return nil, nil, err
		}
		defer restore()
	}
	if m.Problem == "thermal" {
		m.cold()
	}
	s = newSystem(m)
	s.imperfectX, s.imperfection = hidden, used
	sys := s // the results named below are nil on error
	defer func() {
		if err != nil {
			sys.release()
		}
	}()
	if err = s.number(ctx, opt); err != nil {
		return nil, nil, err
	}
	switch m.Analysis {
	case "static":
		if m.geo.on {
			r, err = s.geometric(ctx, opt)
		} else if m.plastic || m.contactNL {
			r, err = s.plasticStatic(ctx, opt)
		} else if m.heatBent() {
			r, err = s.staticHeat(ctx)
		} else if terms := m.radiationTerms(); len(terms) > 0 {
			var conv *Convergence
			if conv, err = s.staticRadiation(ctx, terms); err == nil {
				r = s.result()
				r.Solver, r.Convergence = "Newton-Raphson", conv
				s.warnRadiation(terms, r)
			}
		} else if err = s.static(ctx); err == nil {
			r = s.result()
		}
	case "modal":
		r, err = s.modalAnalysis(ctx)
	case "spectrum":
		r, err = s.spectrumAnalysis(ctx)
	case "buckling":
		r, err = s.buckling(ctx, opt)
	case "harmonic":
		r, err = s.harmonic(ctx)
	case "transient":
		if m.thermal != nil {
			r, err = s.thermomechanical(ctx, opt)
		} else if m.geo.on && m.dyn.method == "explicit" {
			r, err = s.explicit(ctx)
		} else if m.geo.on {
			r, err = s.geoTransient(ctx)
		} else {
			r, err = s.transient(ctx)
		}
	case "thermalTransient":
		r, err = s.thermalTransient(ctx)
	}
	if err != nil {
		return nil, nil, err
	}
	if !finite(reflect.ValueOf(r)) {
		return nil, nil, &SolveError{"the results overflow: check the magnitudes of the model"}
	}
	if r.Summary != nil {
		r.Summary.Structure = m.Structure()
	}
	r.TimeMs = float64(time.Since(begin).Microseconds()) / 1000
	return s, r, nil
}

// maxValues bounds the numbers of a result.
const maxValues = 5_000_000

// finite tells whether every number of a result can be written as JSON.
func finite(v reflect.Value) bool {
	switch v.Kind() {
	case reflect.Float64:
		return !math.IsNaN(v.Float()) && !math.IsInf(v.Float(), 0)
	case reflect.Pointer:
		return v.IsNil() || finite(v.Elem())
	case reflect.Struct:
		for i := 0; i < v.NumField(); i++ {
			if v.Type().Field(i).IsExported() && !finite(v.Field(i)) {
				return false
			}
		}
	case reflect.Slice:
		if x, ok := reflect.TypeAssert[[]float64](v); ok {
			for _, f := range x {
				if math.IsNaN(f) || math.IsInf(f, 0) {
					return false
				}
			}
			return true
		}
		for i := 0; i < v.Len(); i++ {
			if !finite(v.Index(i)) {
				return false
			}
		}
	case reflect.Map:
		for it := v.MapRange(); it.Next(); {
			if !finite(it.Value()) {
				return false
			}
		}
	}
	return true
}

// resultValues estimates them before anything is allocated.
func (m *Model) resultValues() int {
	v := 16 * len(m.Nodes)
	if m.Analysis != "static" {
		v += 6 * len(m.Nodes) * m.dyn.modes
		kept := len(m.dyn.frequencies)
		if m.varies() {
			kept = m.dyn.steps/m.dyn.every + 1
			v += kept * m.dyn.modes
		}
		series := 1
		for _, h := range m.dyn.history {
			series += len(h.nodes) + len(h.elems)
		}
		v += kept * 2 * series
		if len(m.dyn.times) == 0 {
			return v
		}
		v += 16 * len(m.Nodes) * len(m.dyn.times)
	}
	snapshots := max(1, len(m.dyn.times))
	if m.Analysis == "transient" && m.dyn.method == "explicit" { // its instants keep the von Mises stress alone (explicit.go)
		return v + len(m.elems)*(90+9*len(m.dyn.times))
	}
	for _, el := range m.elems {
		switch el.typ.kind {
		case kindShell:
			v += 90 * snapshots
		case kindSolid:
			v += 8 * len(el.typ.stiffnessPoints()) * snapshots
		case kindFrame:
			if m.structural() {
				v += 11 * (m.Stations + 2*len(el.cuts)) * snapshots
			}
		}
	}
	return v
}

// SolveJSON reads, validates and analyses a model.
func SolveJSON(ctx context.Context, data []byte, opt Options) (_ *Result, err error) {
	opt.Budget = opt.Budget.scoped()
	defer caught(&err, opt.Budget)
	m, err := ParseJSON(data)
	if err != nil {
		return nil, err
	}
	return Solve(ctx, m, opt)
}

func newSystem(m *Model) *system {
	s := &system{release: func() {}, denseMax: 200, m: m, per: 1, nodes: len(m.Nodes), frames: map[int]*frameBar{}, byElem: map[int]*piece{}}
	if m.structural() {
		s.per = 6
	}
	hidden := func() int { s.nodes++; return s.nodes - 1 }
	if m.structural() {
		s.lineHingeNodes(hidden)
	}
	for k, el := range m.elems {
		var p *piece
		switch {
		case el.typ.kind == kindSolid:
			p = m.solidPiece(el)
		case el.typ.kind == kindShell:
			p = s.onHidden(el, m.shellPiece(el))
		case !m.structural():
			p = m.fieldLine(el)
		case el.typ.kind == kindBar:
			p = m.barPiece(el)
		case el.typ.kind == kindTruss:
			p = m.trussPiece(el)
		case el.typ.kind == kindFrame:
			f := m.frame(k, hidden)
			s.frames[k] = f
			for _, sub := range f.subs {
				s.pieces = append(s.pieces, sub.piece)
			}
			continue
		}
		s.byElem[k] = p
		s.pieces = append(s.pieces, p)
	}
	s.nElem = len(s.pieces)
	for _, x := range m.edges {
		s.pieces = append(s.pieces, m.edgePiece(x))
	}
	for _, c := range m.nodeConv {
		p := newPiece(1)
		p.dofs[0], p.k[0], p.f[0] = c.node, c.h*c.area, c.h*c.area*c.tInf
		s.pieces = append(s.pieces, p)
	}
	if m.structural() {
		s.springs = s.springPieces()
		s.setJoints()
		if len(m.contacts) > 0 && !m.contactNL {
			s.tie = m.newTies()
		}
	}
	s.nodal = make([]float64, s.per*s.nodes)
	for i := range m.Nodes {
		if s.per == 1 {
			s.nodal[i] = m.nodalQ[i]
			continue
		}
		copy(s.nodal[6*i:6*i+6], m.nodal[i][:])
	}
	return s
}

// number numbers the equations, with RCM if it gives a smaller profile, and
// checks that the matrix fits.
func (s *system) number(ctx context.Context, opt Options) error {
	m := s.m
	total := s.per * s.nodes
	s.eq, s.u = make([]int, total), make([]float64, total)
	for i := range s.eq {
		s.eq[i] = -2
	}
	exists := func(node, d int) { s.eq[s.per*node+d] = 0 }
	if s.per == 1 {
		for i := range s.eq {
			s.eq[i] = 0
		}
	} else {
		for i, has := range m.nodeDOFs() {
			for d, ok := range has {
				if ok {
					exists(i, d)
				}
			}
		}
		for _, f := range s.frames {
			for _, sub := range f.subs[:len(f.subs)-1] {
				for _, d := range f.el.typ.dofs() {
					exists(sub.piece.dofs[6]/6, d)
				}
			}
			for _, j := range f.joints {
				for _, d := range f.el.typ.dofs() {
					exists(j.node, d)
					exists(j.hidden, d)
				}
			}
		}
		for _, j := range s.lineJoints {
			for d := range 6 {
				exists(j.hidden, d)
			}
		}
	}
	var dofs [][6]bool
	if s.per == 6 && len(m.axes) > 0 {
		dofs = m.nodeDOFs()
	}
	for node, fix := range m.fixed {
		if dofs != nil && m.skewed(node, dofs) {
			continue // its components held are equations in its local axes, taken out of the matrices
		}
		for d, v := range fix {
			s.eq[s.per*node+d] = -1
			s.u[s.per*node+d] = v
		}
	}
	if err := s.tieJoints(); err != nil {
		return err
	}
	if s.tie != nil {
		for _, tn := range s.tie.nodes {
			s.eq[tn.gone] = -3 // its normal displacement is the master's
		}
	}
	near := make([]map[int]bool, s.nodes)
	for i := range near {
		near[i] = map[int]bool{}
	}
	for _, p := range s.stiffness() {
		dofs := s.withPartners(p.dofs)
		for _, a := range dofs {
			for _, b := range dofs {
				if a/s.per != b/s.per {
					near[a/s.per][b/s.per] = true
				}
			}
		}
	}
	for _, pair := range m.heatContacts {
		for _, pn := range pair.pen {
			for _, a := range pn.nodes {
				for _, b := range pn.nodes {
					if a != b {
						near[a][b] = true
					}
				}
			}
		}
	}
	// The static analysis with geometry nonlinear couples through the contact only the nodes that meet (contactProfile):
	// its order is that of the structure alone, and the best is the one with the least profile without the contact.
	// The others may couple any nodes of the surfaces: a chain keeps them near.
	fitted := m.geo.on && (m.Analysis == "static" || m.Analysis == "transient" && len(m.contacts) > 0 &&
		!slices.ContainsFunc(m.contacts, func(pair *contactPair) bool { return !pair.dual() }))
	for _, group := range s.contactGroups() {
		for i := 1; i < len(group) && !fitted; i++ {
			near[group[i-1]][group[i]], near[group[i]][group[i-1]] = true, true
		}
	}
	adj := make([][]int, s.nodes)
	for i, set := range near {
		for j := range set {
			adj[i] = append(adj[i], j)
		}
		sort.Ints(adj[i])
	}
	cost := func(first []int) int {
		if fitted && s.base != nil {
			return profile(s.base)
		}
		return profile(first)
	}
	first := s.assign(sequence(0, s.nodes-1, 1))
	plain := cost(first)
	order := rcm(adj)
	if other := s.assign(order); cost(other) <= plain {
		first = other
	} else {
		first = s.assign(sequence(0, s.nodes-1, 1))
	}
	s.profile = profile(first)
	limit := opt.MaxMemoryMB
	if limit <= 0 {
		limit = 512
	}
	// The matrices kept at once, and the modes.
	values := 2 * s.profile
	if m.Analysis == "thermalTransient" {
		values = 3 * s.profile
	} else if m.Analysis != "static" {
		values = 4*s.profile + 4*len(first)*(m.dyn.modes+8)
	}
	if mb := float64(values) * 8 / (1 << 20); mb > float64(limit) {
		return &SolveError{fmt.Sprintf("the model needs about %.0f MB (%d equations, profile %d) and the limit is %d MB", mb, len(first), s.profile, limit)}
	}
	release, err := opt.Budget.take(float64(values) * 8)
	if err != nil {
		return err
	}
	s.release = release
	// What cannot end in time, however fast the machine, is not begun.
	if deadline, ok := ctx.Deadline(); ok && work(first) > 2e10*time.Until(deadline).Seconds() {
		return &SolveError{fmt.Sprintf("the model is too large for the time limit (%d equations, profile %d)", len(first), s.profile)}
	}
	s.k = newSkyline[float64](first)
	s.setSkew()
	return nil
}

// assign gives the equations in the order of the nodes, and returns the first
// row of each column.
func (s *system) assign(order []int) []int {
	s.dofOf = s.dofOf[:0]
	for _, node := range order {
		for d := 0; d < s.per; d++ {
			if k := s.per*node + d; s.eq[k] >= 0 {
				s.eq[k] = len(s.dofOf)
				s.dofOf = append(s.dofOf, k)
			}
		}
	}
	first := sequence(0, len(s.dofOf)-1, 1)
	for _, p := range s.stiffness() {
		dofs := s.withPartners(p.dofs)
		lo := math.MaxInt
		for _, d := range dofs {
			if e := s.eq[d]; e >= 0 && e < lo {
				lo = e
			}
		}
		for _, d := range dofs {
			if e := s.eq[d]; e >= 0 && lo < first[e] {
				first[e] = lo
			}
		}
	}
	// the profile without the contact: a nonlinear analysis fits it to the nodes that meet (contactProfile)
	s.base = nil
	if groups := s.contactGroups(); len(groups) > 0 {
		s.base = append([]int(nil), first...)
	}
	for _, group := range s.contactGroups() { // all the translations of a group coupled
		lo := math.MaxInt
		for _, n := range group {
			for d := range 3 {
				if e := s.eq[6*n+d]; e >= 0 && e < lo {
					lo = e
				}
			}
		}
		for _, n := range group {
			for d := range 3 {
				if e := s.eq[6*n+d]; e >= 0 && lo < first[e] {
					first[e] = lo
				}
			}
		}
	}
	return first
}

func profile(first []int) int {
	p := 0
	for j, f := range first {
		p += j - f + 1
	}
	return p
}

// staticRHS assembles the stiffness into s.k and gives the loads on the equations, with those of the prescribed
// values.
func (s *system) staticRHS() []float64 {
	rhs := make([]float64, s.k.n)
	for e, d := range s.dofOf {
		if !s.tie.tiedLoad(d) {
			rhs[e] = s.nodal[d]
		}
	}
	for _, p := range s.stiffness() {
		for i, di := range p.dofs {
			ei := s.eq[di]
			if ei < 0 {
				continue
			}
			rhs[ei] += p.f[i]
			for j, dj := range p.dofs {
				k := p.k[i*p.n+j]
				switch ej := s.eq[dj]; {
				case ej == -1:
					rhs[ei] -= k * s.u[dj]
				case ej >= ei:
					s.k.add(ei, ej, k)
				}
			}
		}
	}
	return rhs
}

func (s *system) static(ctx context.Context) error {
	rhs := s.staticRHS()
	localMatrix(s.skew, s.k, true)
	localVector(s.skew, rhs)
	var a *skyline[float64]
	linear := (len(s.m.combos) > 0 || s.m.superposed) && s.m.Analysis == "static" && !s.m.geo.on && s.m.uni == nil
	if f := s.m.reuse; linear && f != nil && f.k.n == s.k.n { // a combination after the first: the same stiffness
		s.k, a = f.k, f.a
	} else {
		a = s.k.clone()
		_, err := s.k.factorise(ctx)
		if pivot, ok := errors.AsType[*pivotError](err); ok {
			return &SolveError{s.free(s.dofOf[pivot.eq])}
		} else if err != nil {
			return &SolveError{"the analysis was interrupted: " + err.Error()}
		}
		if linear {
			s.m.reuse = &staticFactor{owner: s, k: s.k, a: a}
		}
	}
	x := append([]float64(nil), rhs...)
	s.k.solve(x)
	// One step of refinement, which also measures the error of the solution.
	res := residual(a, x, rhs)
	s.k.solve(res)
	var size, change float64
	for i := range x {
		size, change = math.Max(size, math.Abs(x[i])), math.Max(change, math.Abs(res[i]))
		x[i] += res[i]
	}
	if change > 1e-3*size {
		return &SolveError{"the system is too ill-conditioned to be solved: stiffnesses too different, or almost a mechanism"}
	}
	globalVector(s.skew, x)
	for e, d := range s.dofOf {
		if math.IsNaN(x[e]) || math.IsInf(x[e], 0) {
			return &SolveError{"the solution overflows: check the magnitudes of the model"}
		}
		s.u[d] = x[e]
	}
	if s.tie != nil {
		s.tie.recover(s.u)
	}
	return nil
}

func residual(a *skyline[float64], x, b []float64) []float64 {
	r := a.mul(x)
	for i := range r {
		r[i] = b[i] - r[i]
	}
	return r
}

func (s *system) free(d int) string {
	node := d / s.per
	name := "temperature"
	if s.per == 6 {
		name = dofNames[d%6]
	} else if s.m.Problem == "electrical" {
		name = "voltage"
	}
	where := fmt.Sprintf("of node %d", node)
	if node >= len(s.m.Nodes) {
		where = "of an internal point of a bar"
		for _, j := range s.joints {
			if j.hidden == node && j.end >= 0 {
				where = fmt.Sprintf("of the released %s of element %d at node %d (a mechanism through its hinges)", j.endName(), j.elem, j.node)
			} else if j.hidden == node {
				where = fmt.Sprintf("of the shells of line hinge %d at node %d (a mechanism through its hinges)", j.line, j.node)
			}
		}
	}
	if s.per == 6 {
		if len(s.joints) > 0 {
			return fmt.Sprintf("the structure can move freely: the motion involves %s %s (missing supports, or a mechanism, which the released ends of its bars may make)", name, where)
		}
		return fmt.Sprintf("the structure can move freely: the motion involves %s %s (missing supports, or a mechanism)", name, where)
	}
	return fmt.Sprintf("the solution is not unique: the %s %s is not determined (no prescribed value reaches it)", name, where)
}

// Result of an analysis. Arrays are indexed by node or element of the model.
type Result struct {
	Problem   string                        `json:"problem"`
	Analysis  string                        `json:"analysis"`
	ElemType  string                        `json:"elemType"`
	DOFs      int                           `json:"dofs"`
	FreeDOFs  int                           `json:"freeDofs"`
	Solver    string                        `json:"solver"`
	Profile   int                           `json:"profile"`
	TimeMs    float64                       `json:"timeMs"`
	Nodes     map[string][]float64          `json:"nodes,omitempty"`
	Reactions map[string]map[string]float64 `json:"reactions,omitempty"`
	// the reactions of the supports in local axes, in those axes (fx… the components along the local x…)
	LocalReactions map[string]map[string]float64 `json:"localReactions,omitempty"`
	// the released ends of the frames: their relative rotations and the moments of the semi-rigid ones (hinges.go)
	Hinges []HingeResult `json:"hinges,omitempty"`
	// the forces of the springs of the nodes on the structure, as the reactions
	SpringReactions map[string]map[string]float64 `json:"springReactions,omitempty"`
	Elements        *ElementResults               `json:"elements,omitempty"`
	Gauss           map[string][][]float64        `json:"gauss,omitempty"`
	Shells          *ShellResults                 `json:"shells,omitempty"`
	// membrane analysis: the forces of the fabric, the air of the chambers and how the iterations went
	Membranes   *MembraneResults  `json:"membranes,omitempty"`
	Chambers    []ChamberResult   `json:"chambers,omitempty"`
	Convergence *Convergence      `json:"convergence,omitempty"`
	Path        []PathPoint       `json:"path,omitempty"`       // geometry nonlinear: the path of equilibrium
	Plastic     *PlasticSummary   `json:"plastic,omitempty"`    // plastic hinges: the collapse, the sequence of yielding, the pushover
	Unilateral  *UnilateralResult `json:"unilateral,omitempty"` // one-way trusses, supports and springs: which work
	Contact     *ContactResult    `json:"contact,omitempty"`    // the pairs of surfaces in contact (contact.go)
	// the ground supports on surfaces (surface.go)
	SurfaceSupports []SurfaceSupportResult `json:"surfaceSupports,omitempty"`
	Spectrum        *SpectrumResult        `json:"spectrum,omitempty"` // the response spectrum: each mode and the base shear
	Critical        []CriticalPoint        `json:"critical,omitempty"` // geometry nonlinear: the critical points of the path (stability.go)
	// geometry nonlinear: the shapes of linear buckling added to the geometry (imperfection.go)
	Imperfection []ImperfectionUsed `json:"imperfection,omitempty"`
	Energy       *EnergyHistory     `json:"energy,omitempty"`   // nonlinear dynamics: the balance of energy
	Explicit     *ExplicitResult    `json:"explicit,omitempty"` // the explicit method: its substeps (explicit.go)
	Summary      *Summary           `json:"summary"`

	Modes          []Mode             `json:"modes,omitempty"`
	Buckling       []BucklingMode     `json:"buckling,omitempty"` // the buckling factors and shapes (buckling.go)
	TotalMass      map[string]float64 `json:"totalMass,omitempty"`
	RigidBodyModes int                `json:"rigidBodyModes,omitempty"`
	Frequencies    []float64          `json:"frequencies,omitempty"`
	Time           []float64          `json:"time,omitempty"`
	History        []*Series          `json:"history,omitempty"`
	ModalCoords    [][]float64        `json:"modalCoordinates,omitempty"`
	Snapshots      []Snapshot         `json:"snapshots,omitempty"`
	Rayleigh       *Rayleigh          `json:"rayleigh,omitempty"`

	Warnings []string `json:"warnings"`

	// load combinations (combinations.go): the one of these results, the summary of each and the envelope
	Combination  *string             `json:"combination,omitempty"`
	Combinations []CombinationResult `json:"combinations,omitempty"`
	Envelope     *Envelope           `json:"envelope,omitempty"`
	shown        int

	// membrane analysis: the result when the chambers were inflated, before the other loads (the animation of
	// fem.ToViewer)
	inflated *Result
	// and at each of the steps of analysis.increments
	inflation []*Result
	// other loads come after the inflation
	loaded bool
	// the membrane dynamics: the states the viewer animates, and their times
	frames     []*Result
	frameTimes []float64
}

// ElementResults of bars, trusses and frames. The lists of elements without
// that result are null.
type ElementResults struct {
	X        [][]float64          `json:"x,omitempty"`
	N        [][]float64          `json:"N,omitempty"`
	Vy       [][]float64          `json:"Vy,omitempty"`
	Vz       [][]float64          `json:"Vz,omitempty"`
	T        [][]float64          `json:"T,omitempty"`
	My       [][]float64          `json:"My,omitempty"`
	Mz       [][]float64          `json:"Mz,omitempty"`
	Ux       [][]float64          `json:"ux,omitempty"`
	Uy       [][]float64          `json:"uy,omitempty"`
	Uz       [][]float64          `json:"uz,omitempty"`
	Rx       [][]float64          `json:"rx,omitempty"`
	Extremes []map[string]Extreme `json:"extremes,omitempty"`
	Stress   []*float64           `json:"stress,omitempty"`
	Strain   []*float64           `json:"strain,omitempty"`
	Q        []*float64           `json:"q,omitempty"`
	I        []*float64           `json:"I,omitempty"`
}

// Peak is the largest absolute value of a field and where it is.
type Peak struct {
	Value   float64  `json:"value"`
	Node    *int     `json:"node,omitempty"`
	Element *int     `json:"element,omitempty"`
	X       *float64 `json:"x,omitempty"`
}

// Range is the lowest and the highest value of a field, with their sign.
type Range struct {
	Min Peak `json:"min"`
	Max Peak `json:"max"`
}

// Summary is the short result, for an LLM.
type Summary struct {
	// the largest value of each field in magnitude (with its sign)
	Max map[string]Peak `json:"max,omitempty"`
	// the lowest and the highest of each field: "the largest positive moment" is range.Mz.max
	Range     map[string]Range   `json:"range,omitempty"`
	Applied   map[string]float64 `json:"applied,omitempty"`
	Reactions map[string]float64 `json:"reactions,omitempty"`
	// of the springs and foundations, already in reactions
	Springs     map[string]float64 `json:"springs,omitempty"`
	Equilibrium float64            `json:"equilibriumError"`

	Modes          []ModeSummary `json:"modes,omitempty"`
	CriticalFactor *float64      `json:"criticalFactor,omitempty"` // buckling: the smallest factor of the loads
	Peaks          []SeriesPeak  `json:"peaks,omitempty"`

	Structure *Structure       `json:"structure,omitempty"` // what was analysed
	Membrane  *MembraneSummary `json:"membrane,omitempty"`
}

func (s *system) result() *Result {
	m := s.m
	r := &Result{Problem: m.Problem, Analysis: m.Analysis, ElemType: m.elemType, FreeDOFs: s.k.n, Solver: "skyline",
		Profile: s.profile, Nodes: map[string][]float64{}, Reactions: map[string]map[string]float64{},
		Warnings: append([]string{}, m.warnings...)}
	for _, e := range s.eq {
		if e != -2 {
			r.DOFs++
		}
	}
	r.Summary = &Summary{Max: map[string]Peak{}, Range: map[string]Range{}, Applied: map[string]float64{}, Reactions: map[string]float64{}}
	s.nodalResults(r)
	s.lineResults(r)
	s.solidResults(r)
	s.shellResults(r)
	r.Hinges = s.hingeResults()
	return r
}

func (r *Result) peak(name string, v float64, p Peak) {
	p.Value = v
	if old, ok := r.Summary.Max[name]; !ok || math.Abs(v) > math.Abs(old.Value) {
		r.Summary.Max[name] = p
	}
	if r.Summary.Range == nil {
		return
	}
	got, ok := r.Summary.Range[name]
	if !ok {
		r.Summary.Range[name] = Range{Min: p, Max: p}
		return
	}
	if v < got.Min.Value {
		got.Min = p
	}
	if v > got.Max.Value {
		got.Max = p
	}
	r.Summary.Range[name] = got
}

func (s *system) nodalResults(r *Result) {
	m := s.m
	forces := append([]float64(nil), s.nodal...)
	react := make([]float64, len(s.u))
	for d := range react {
		react[d] = -s.nodal[d]
	}
	// The internal forces also count for the scale of the equilibrium error: a
	// self-equilibrated state has no external ones.
	var worst, scale float64
	scale = s.extraScale
	for d, f := range s.extra {
		react[d] += f
		scale = math.Max(scale, math.Abs(f))
	}
	for _, p := range append(slices.Clip(s.pieces), s.jointK...) {
		res := p.residual(s.u)
		for i, d := range p.dofs {
			if s.per == 1 || d%6 < 3 {
				scale = math.Max(scale, math.Max(math.Abs(res[i]), math.Abs(p.f[i])))
			}
			react[d] += res[i]
			forces[d] += p.f[i]
		}
	}
	s.jointReactions(react)
	if (s.tie != nil || len(m.contacts) > 0) && !m.contactNL {
		s.contactForces(react)
	}
	springs := s.springForces()
	sprung := map[int]bool{} // the degrees of freedom with a spring of their own
	for _, sp := range m.springs {
		sprung[6*sp.node+sp.dof] = true
		if sp.axes != nil { // along a local axis: its force has every global component of its translations (or rotations)
			for c := range 3 {
				sprung[6*sp.node+3*(sp.dof/3)+c] = s.eq[6*sp.node+3*(sp.dof/3)+c] != -2
			}
		}
	}
	values, names := []string{"T"}, []string{"Q"}
	switch {
	case m.Problem == "electrical":
		values, names = []string{"V"}, []string{"I"}
	case s.per == 6:
		values, names = dofNames, forceKeys
	}
	used := make([]bool, s.per)
	for i, e := range s.eq {
		used[i%s.per] = used[i%s.per] || e != -2
	}
	for d, name := range values {
		if !used[d] {
			continue
		}
		v := make([]float64, len(m.Nodes))
		for i := range v {
			v[i] = s.u[s.per*i+d]
			node := i
			r.peak(name, v[i], Peak{Node: &node})
		}
		r.Nodes[name] = v
		at, spring := map[string]float64{}, map[string]float64{}
		var sumR, sumF, sumS float64
		for i := range m.Nodes {
			j := s.per*i + d
			if s.eq[j] == -1 || s.skewHeld(i, d) {
				at[strconv.Itoa(i)] = react[j]
				sumR += react[j]
			} else if sprung[j] {
				spring[strconv.Itoa(i)] = react[j]
			}
		}
		// a free degree of freedom held by springs (also those inside the frames): its
		// reaction is theirs
		for j := d; springs != nil && j < len(springs); j += s.per {
			if s.eq[j] >= 0 && springs[j] != 0 && !s.skewHeld(j/s.per, d) {
				sumR += react[j]
				sumS += react[j]
			}
		}
		if len(spring) > 0 {
			if r.SpringReactions == nil {
				r.SpringReactions = map[string]map[string]float64{}
			}
			r.SpringReactions[names[d]] = spring
		}
		if springs != nil && d < 3 {
			if r.Summary.Springs == nil {
				r.Summary.Springs = map[string]float64{}
			}
			r.Summary.Springs[names[d]] = sumS
		}
		sumI := 0.0
		for i := d; i < len(forces); i += s.per {
			sumF += forces[i]
			if s.extra != nil {
				sumI += s.extra[i]
			}
		}
		if len(at) > 0 {
			r.Reactions[names[d]] = at
		}
		if d < 3 {
			r.Summary.Applied[names[d]], r.Summary.Reactions[names[d]] = sumF, sumR
			if d > 0 || !m.axisymmetric() || s.per == 1 { // (the radial forces of a whole circle are not a resultant)
				worst = math.Max(worst, math.Abs(sumF+sumR-sumI))
			}
			for _, x := range at {
				scale = math.Max(scale, math.Abs(x))
			}
			scale = math.Max(scale, math.Abs(sumF))
		}
	}
	// With convection, part of the heat leaves without a reaction: the balance
	// includes it.
	if s.per == 1 {
		lost := 0.0
		for _, p := range s.pieces {
			for i := range p.dofs {
				for j, d := range p.dofs {
					lost += p.k[i*p.n+j] * s.u[d]
				}
			}
		}
		for _, f := range s.extra {
			lost += f
		}
		worst = math.Abs(r.Summary.Applied[names[0]] + r.Summary.Reactions[names[0]] - lost)
	}
	if scale > 0 {
		r.Summary.Equilibrium = worst / scale
	}
	if s.per == 6 && m.structural() && m.Analysis == "static" {
		m.surfaceResults(r, s.u)
	}
	if s.per == 6 && m.structural() && (m.Analysis == "static" || m.contactNL) {
		m.contactResults(r)
		m.warnPenetration(r)
	}
	if s.per == 6 && m.structural() {
		r.Warnings = append(r.Warnings, s.idleSupports(react, scale)...)
		r.LocalReactions = s.localReactions(react)
	}
}

// idleSupports tells of the supports of bars that take no force while there are loads: they fix
// directions in which nothing pushes (a roller that fixes uy under loads along z), which is
// usually a mistake. Only the nodes of bars: a corner of a clamped plate takes nothing. Only in 3D: in
// a plane model a support that takes nothing holds it sideways (the top of a pinned column).
func (s *system) idleSupports(react []float64, scale float64) []string {
	m := s.m
	if scale == 0 || len(m.fixed) < 2 || m.Dim != 3 {
		return nil
	}
	ofBars := map[int]bool{}
	notBars := map[int]bool{}
	for _, el := range m.elems {
		for _, n := range el.nodes {
			if el.typ.kind == kindSolid || el.typ.kind == kindShell {
				notBars[n] = true
			} else {
				ofBars[n] = true
			}
		}
	}
	var idle []int
	var fixes []string
	for n, dofs := range m.fixed {
		if !ofBars[n] || notBars[n] {
			continue
		}
		biggest, names := 0.0, []string{}
		for d, v := range dofs {
			if s.eq[6*n+d] != -1 {
				continue // not a degree of freedom of this model
			}
			if v != 0 {
				biggest = math.Inf(1) // a prescribed movement is not idle
			}
			biggest = math.Max(biggest, math.Abs(react[6*n+d]))
			names = append(names, dofNames[d])
		}
		if len(names) > 0 && biggest < 1e-9*scale {
			idle = append(idle, n)
			if fixes == nil {
				sort.Strings(names)
				fixes = names
			}
		}
	}
	if len(idle) == 0 {
		return nil
	}
	sort.Ints(idle)
	return []string{fmt.Sprintf("the supports at the nodes %s take no force: the loads act along directions that they do not fix "+
		"(node %d fixes %s). If they should hold the structure, fix the direction of the loads (in 3D the vertical is z: uz)",
		some(idle), idle[0], strings.Join(fixes, ", "))}
}

func (s *system) lineResults(r *Result) {
	m := s.m
	out := &ElementResults{}
	n := len(m.elems)
	list := func(p *[][]float64) [][]float64 {
		if *p == nil {
			*p = make([][]float64, n)
		}
		return *p
	}
	value := func(p *[]*float64, k int, v float64) {
		if *p == nil {
			*p = make([]*float64, n)
		}
		(*p)[k] = &v
	}
	any := false
	for k, el := range m.elems {
		if el.typ.kind == kindSolid || el.typ.kind == kindShell {
			continue
		}
		any = true
		elem := k
		if !m.structural() {
			grad := (s.u[el.nodes[1]] - s.u[el.nodes[0]]) / el.bar.L
			if m.Problem == "thermal" {
				value(&out.Q, k, -el.mat.K*grad)
				r.peak("q", -el.mat.K*grad, Peak{Element: &elem})
			} else {
				value(&out.I, k, -el.mat.Sigma*el.sec.A*grad)
				r.peak("I", -el.mat.Sigma*el.sec.A*grad, Peak{Element: &elem})
			}
			continue
		}
		if el.typ.kind == kindFrame {
			s.frameResults(r, out, k, list)
			continue
		}
		x, force := s.axial(el, s.byElem[k])
		if s.geo != nil {
			x, force = s.geo.axial(k)
		}
		mean := 0.0
		for i, f := range force {
			at := x[i]
			r.peak("N", f, Peak{Element: &elem, X: &at})
			mean += f / float64(len(force))
		}
		list(&out.X)[k], list(&out.N)[k] = x, force
		value(&out.Stress, k, mean/el.sec.A)
		strain := mean / (el.mat.E * el.sec.A)
		if el.loads.dT[0] != 0 {
			strain += el.mat.Alpha * el.loads.dT[0]
		}
		value(&out.Strain, k, strain)
	}
	if any {
		r.Elements = out
	}
}

// axial gives the axial force of bars and trusses at their ends (and middle).
func (s *system) axial(el *element, p *piece) (x, n []float64) {
	m, L := s.m, el.bar.L
	if el.typ.nodes == 2 {
		// From the end forces, so that the loads along the bar are included.
		res := p.residual(s.u)
		a := vec3{res[0]}
		b := vec3{res[1]}
		if el.typ.kind == kindTruss {
			if el.slack {
				return []float64{0, L}, []float64{0, 0}
			}
			a, b = vec3{res[0], res[1], res[2]}, vec3{res[3], res[4], res[5]}
			return []float64{0, L}, []float64{-a.dot(el.bar.axes[0]), b.dot(el.bar.axes[0])}
		}
		sign := el.bar.axes[0].dot(m.barAxis)
		return []float64{0, L}, []float64{-sign * a[0], sign * b[0]}
	}
	sign := el.bar.axes[0].dot(m.barAxis)
	// Linear fit on the two points where the strain of a quadratic bar is best.
	var f [2]float64
	for g, xi := range line2 {
		_, dn, _ := m.lineAt(el, xi)
		strain := 0.0
		for i, k := range el.nodes {
			strain += sign * dn[i] * s.u[6*k]
		}
		f[g] = el.mat.E*el.sec.A*strain - m.thermalForce(el)
	}
	mid, slope := (f[0]+f[1])/2, (f[1]-f[0])/2*math.Sqrt(3)
	return []float64{0, L / 2, L}, []float64{mid - slope, mid, mid + slope}
}

func (s *system) frameResults(r *Result, out *ElementResults, k int, list func(*[][]float64) [][]float64) {
	f := s.frames[k]
	for _, sub := range f.subs {
		if s.geo != nil {
			s.geo.recover(sub)
		} else {
			sub.recover(f.el, s.u)
		}
	}
	st := f.stations(s.m.Stations)
	xs := make([]float64, len(st))
	for i, p := range st {
		xs[i] = p.x
	}
	list(&out.X)[k] = xs
	if out.Extremes == nil {
		out.Extremes = make([]map[string]Extreme, len(s.m.elems))
	}
	ext := map[string]Extreme{}
	to := [10]*[][]float64{&out.N, &out.Vy, &out.Vz, &out.T, &out.My, &out.Mz, &out.Ux, &out.Uy, &out.Uz, &out.Rx}
	for c, name := range barFieldNames {
		if f.subs[0].fields.f[c] == nil {
			continue
		}
		v := make([]float64, len(st))
		for i, p := range st {
			sub := f.subs[p.sub]
			v[i] = sub.fields.f[c].at(p.x - sub.x0)
		}
		list(to[c])[k] = v
		e := f.extreme(c)
		ext[name] = e
		if c < 6 {
			elem := k
			r.peak(name, e.Max, Peak{Element: &elem, X: &e.XMax})
			r.peak(name, e.Min, Peak{Element: &elem, X: &e.XMin})
		}
	}
	out.Extremes[k] = ext
	s.barDisplacementPeaks(r, out, k)
}

// barDisplacementPeaks adds to the peaks of the nodal displacements those along the bar, at its stations (what
// the viewer draws): between two nodes a beam can move more than at them. In the global axes, as at the nodes.
func (s *system) barDisplacementPeaks(r *Result, out *ElementResults, k int) {
	el := s.m.elems[k]
	if el.bar == nil || k >= len(out.X) || out.X[k] == nil {
		return
	}
	at := func(list [][]float64, i int) float64 {
		if k < len(list) && i < len(list[k]) {
			return list[k][i]
		}
		return 0
	}
	for i, x := range out.X[k] {
		g := el.bar.toGlobal(vec3{at(out.Ux, i), at(out.Uy, i), at(out.Uz, i)})
		for d, name := range dofNames[:3] {
			if _, nodal := r.Nodes[name]; !nodal {
				continue
			}
			elem, xi := k, x
			r.peak(name, g[d], Peak{Element: &elem, X: &xi})
		}
	}
}

var stressNames = []string{"sxx", "syy", "sxy", "szz", "vonMises", "exx", "eyy", "gxy"}

func (s *system) solidResults(r *Result) {
	m := s.m
	names := m.solidNames()
	var found bool
	for _, el := range m.elems {
		found = found || el.typ.kind == kindSolid
	}
	if !found {
		return
	}
	gauss := make([][][]float64, len(names))
	nodal := make([][]float64, len(names))
	for c := range names {
		gauss[c] = make([][]float64, len(m.elems))
		nodal[c] = make([]float64, len(m.Nodes))
	}
	count := make([]float64, len(m.Nodes))
	extra := map[*elemType][][]float64{}
	for k, el := range m.elems {
		if el.typ.kind != kindSolid {
			continue // (bars and shells joined to the continuum)
		}
		if extra[el.typ] == nil {
			extra[el.typ] = el.typ.extrapolation()
		}
		for q, g := range el.typ.stiffnessPoints() {
			var values []float64
			if s.geo != nil {
				values = s.geo.solidValues(el, q)
			} else if e := s.j2Of(el); e != nil {
				values = e.values(q, m.planeType == "planeStrain", 1)
			} else {
				values = s.pointValues(el, g)
			}
			for c, v := range values {
				gauss[c][k] = append(gauss[c][k], v)
			}
		}
		for i, node := range el.nodes {
			count[node]++
			for c := range names {
				for g, w := range extra[el.typ][i] {
					nodal[c][node] += w * gauss[c][k][g]
				}
			}
		}
	}
	for i, n := range count {
		for c := range names {
			if n > 0 {
				nodal[c][i] /= n
			}
		}
	}
	// Von Mises comes from the smoothed stresses: extrapolated directly it could
	// be negative.
	if m.structural() {
		for i := range m.Nodes {
			if m.Dim == 3 {
				nodal[6][i] = vonMises3([]float64{nodal[0][i], nodal[1][i], nodal[2][i], nodal[3][i], nodal[4][i], nodal[5][i]})
			} else {
				nodal[4][i] = vonMises(nodal[0][i], nodal[1][i], nodal[3][i], nodal[2][i])
			}
		}
	}
	r.Gauss = map[string][][]float64{}
	for c, name := range names {
		if name == "szz" && m.Dim == 2 && m.planeType == "planeStress" {
			continue
		}
		r.Gauss[name], r.Nodes[name] = gauss[c], nodal[c]
		for i, v := range nodal[c] {
			if count[i] == 0 {
				continue
			}
			node := i
			r.peak(name, v, Peak{Node: &node})
		}
	}
}

func vonMises(x, y, z, t float64) float64 {
	return math.Sqrt(math.Max(0, (sq(x-y)+sq(y-z)+sq(z-x))/2+3*t*t))
}

func (s *system) pointValues(el *element, g gaussPoint) []float64 {
	m := s.m
	if el.typ.dim == 3 {
		return s.solid3Values(el, g)
	}
	n, dx, dy, _ := m.at(el, g.xi, g.eta)
	if !m.structural() {
		var gx, gy float64
		for i, k := range el.nodes {
			gx += dx[i] * s.u[k]
			gy += dy[i] * s.u[k]
		}
		return []float64{-el.mat.K * gx, -el.mat.K * gy}
	}
	if m.axisymmetric() {
		x := s.brick(el)
		for q, p := range el.typ.stiffnessPoints() {
			if p == g {
				return x.values(q, false, 1)
			}
		}
	}
	var ex, ey, gxy float64
	for i, k := range el.nodes {
		ux, uy := s.u[6*k], s.u[6*k+1]
		ex += dx[i] * ux
		ey += dy[i] * uy
		gxy += dy[i]*ux + dx[i]*uy
	}
	d, th := m.elasticity(el)
	a := m.initialStrain(el, n)
	mx, my := ex-th*a, ey-th*a
	sx, sy, txy := d[0][0]*mx+d[0][1]*my, d[0][1]*mx+d[1][1]*my, d[2][2]*gxy
	sz := 0.0
	if m.planeType == "planeStrain" {
		sz = el.mat.Nu*(sx+sy) - el.mat.E*a
	}
	return []float64{sx, sy, txy, sz, vonMises(sx, sy, sz, txy), ex, ey, gxy}
}
