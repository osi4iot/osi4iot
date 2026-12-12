package fem

import (
	"fmt"
	"math"
)

// The membrane analysis (analysis.type "membrane"): fabric (MEMBRANE3) and cables or straps (CABLE3D) with large
// displacements, the fabric wrinkling instead of taking compression and the cables going slack, under pressures that
// follow the surface as it moves and the air of closed chambers (inflated tubes). It is read and solved apart from
// the linear analyses (membrane_solve.go): only the format and the selectors are shared. FORMAT.md §6.8.

const (
	kindMembrane elemKind = iota + 100
	kindCable
)

var (
	membraneType = &elemType{"MEMBRANE3", kindMembrane, 3, 3, 3, "membranes"}
	cableType    = &elemType{"CABLE3D", kindCable, 2, 3, 0, "membranes"}
	memTypes     = map[string]*elemType{"MEMBRANE3": membraneType, "CABLE3D": cableType}
)

// membraneModel is what a membrane analysis needs besides the nodes and the elements of its Model.
type membraneModel struct {
	el       []memElem
	fixed    [][3]bool
	axes     map[int]mat3    // the nodes held in local axes (one of their translations or two): those axes
	held     map[int][3]bool // and which of their local translations are held
	nodal    []vec3
	p        []float64 // pressure along the normal of each membrane (its nodes counter-clockwise), from loads
	pf       []float64 // the same, of the loads that follow the membranes (follower: true; nil: none)
	gravity  vec3
	chambers []chamber
	maxIter  int
	tol      float64
	patm     float64
	// the chambers are inflated in this many steps at least, each a state of the viewer's animation (0: as many as needed)
	increments int
	rubber     bool         // some fabric is hyperelastic (membrane_rubber.go)
	dyn        *memDynamics // the dynamics (analysis dt and steps), or nil (membrane_dynamics.go)
}

type memElem struct {
	cable bool
	n     [3]int
	// membranes: the stiffness and the compliance per unit width (N/m) in the axes of the material (x: warp), the
	// gradients of the shape functions in those axes on the unloaded element, its area and the axes
	D, C [3][3]float64
	g    [3][2]float64
	A0   float64
	axes [2]vec3
	nh   float64 // the shear modulus times the thickness of a rubber (neo-Hookean, membrane_rubber.go); 0: linear fabric
	// cables
	EA, L0 float64
	// mass per unit area (membranes) or length (cables)
	mu float64
}

// chamber is a closed volume of air: its walls (membranes) push outwards with its pressure. closed: the amount of
// air is kept (Boyle) once the chamber is inflated at p; else p is kept (a blower).
type chamber struct {
	name   string
	elems  []int
	p      float64
	byV    bool    // inflated to the volume V (its pressure is found), not to the pressure p
	V      float64 // over ground
	closed bool
	ground float64 // z of the plane that closes it (the floor)
	sign   float64 // +1 if the normals of its walls look outwards
}

// isMembraneModel tells whether a model asks for the membrane analysis.
func isMembraneModel(m map[string]any) bool {
	a, ok := m["analysis"].(map[string]any)
	return ok && a["type"] == "membrane"
}

var membraneKeys = map[string]bool{"version": true, "problem": true, "elemType": true, "nodes": true, "elements": true,
	"materials": true, "sections": true, "properties": true, "sets": true, "elementSets": true, "supports": true,
	"loads": true, "chambers": true, "analysis": true, "scene": true, "functions": true, "output": true}

func parseMembrane(o *object) *Model {
	e := o.e
	m := &Model{Stations: 10, Analysis: "membrane", Problem: "structural", Dim: 3, fixed: map[int]map[int]float64{}}
	mm := &membraneModel{}
	m.mem = mm
	for k := range o.m {
		if !membraneKeys[k] {
			o.used[k] = true
			e.add(k, "unknown key, or one that the membrane analysis does not take")
		}
	}
	o.used["scene"] = true
	o.integer("version", 1, 1, 1)
	if p := o.str("problem"); p != "structural" {
		o.fail("problem", "the membrane analysis is a structural problem")
	}
	name := o.str("elemType")
	typ := memTypes[name]
	if typ == nil {
		o.fail("elemType", "%q: the membrane analysis takes MEMBRANE3 (fabric) and CABLE3D (cables, straps)", name)
		return m
	}
	m.elemType = typ.name
	for i, v := range o.array("nodes") {
		p, ok := toVector(v)
		if !ok || len(p) != 3 {
			e.add(fmt.Sprintf("nodes[%d]", i), "must be [x, y, z]")
			continue
		}
		m.Nodes = append(m.Nodes, vec3{p[0], p[1], p[2]})
	}
	if len(m.Nodes) == 0 {
		o.fail("nodes", "there are no nodes")
		return m
	}
	for i, v := range o.array("elements") {
		a, ok := toVector(v)
		path := fmt.Sprintf("elements[%d]", i)
		if !ok {
			e.add(path, "must be an array of node indices")
			continue
		}
		el := &element{typ: typ}
		for _, x := range a {
			n := int(x)
			if float64(n) != x || n < 0 || n >= len(m.Nodes) {
				e.add(path, "node %g does not exist (%d nodes, from 0)", x, len(m.Nodes))
				continue
			}
			el.nodes = append(el.nodes, n)
		}
		m.elems = append(m.elems, el)
	}
	if len(m.elems) == 0 {
		o.fail("elements", "there are no elements")
	}
	if len(e.list) > 0 {
		return m
	}
	s := newSelector(m, readSets(o, "sets"), readSets(o, "elementSets"))
	m.sel = s
	mm.readAnalysis(o)
	if mm.dyn == nil {
		for _, k := range []string{"functions", "output"} {
			if o.has(k) {
				o.used[k] = true
				e.add(k, "is for the membrane dynamics (analysis dt and steps)")
			}
		}
	} else {
		m.readFunctions(o)
	}
	mm.readProperties(m, o, s)
	if len(e.list) > 0 {
		return m
	}
	mm.fixed = make([][3]bool, len(m.Nodes))
	mm.nodal = make([]vec3, len(m.Nodes))
	mm.p = make([]float64, len(m.elems))
	mm.readSupports(m, o, s)
	mm.readLoads(m, o, s)
	mm.readChambers(m, o, s)
	if mm.dyn != nil {
		mm.readOutput(o, s)
	}
	o.done()
	if len(e.list) == 0 {
		mm.check(m, e)
	}
	return m
}

func (mm *membraneModel) readAnalysis(o *object) {
	a := newObject("analysis", o.get("analysis"), o.e)
	a.str("type")
	mm.readDynamics(a)
	mm.maxIter = a.integer("maxIterations", 60, 1, 10000)
	tol := 1e-4
	if mm.dyn != nil {
		tol = 1e-7 // of the out-of-balance forces of each step against its inertia and its forces
	}
	mm.tol = a.numOr("tolerance", tol)
	if mm.tol <= 0 || mm.tol >= 1 {
		a.fail("tolerance", "must be between 0 and 1 (a fraction of the largest load on a node)")
	}
	if a.has("increments") {
		mm.increments = a.integer("increments", 1, 1, 400)
		if mm.dyn != nil {
			a.fail("increments", "are the steps of the inflation of the static analysis: not with dt and steps")
		}
	}
	mm.patm = a.numOr("patm", 101325)
	if mm.patm <= 0 {
		a.fail("patm", "must be positive (Pa)")
	}
	a.done()
}

type fabric struct {
	E, E1, E2, Nu, G, Rho float64
	rubber                bool
}

func (mm *membraneModel) readProperties(m *Model, o *object, s *selector) {
	mats := map[string]*fabric{}
	secs := map[string][2]float64{} // t, A
	var oneMat, oneSec string
	eachNamed(o, "materials", func(name string, c *object) {
		nan := math.NaN()
		f := &fabric{E: c.numOr("E", nan), E1: c.numOr("E1", nan), E2: c.numOr("E2", nan), Nu: c.numOr("nu", 0.3),
			G: c.numOr("G", nan), Rho: c.numOr("rho", 0)}
		f.rubber = c.oneOf("model", "linear", "linear", "neo-Hookean") == "neo-Hookean"
		if f.rubber {
			if math.IsNaN(f.E) || f.E <= 0 {
				c.fail("E", "is required by neo-Hookean (> 0): the modulus of the small strains, three times the shear modulus")
			}
			if c.has("E1") || c.has("E2") || c.has("G") || c.has("nu") && f.Nu != 0.5 {
				c.fail("model", "neo-Hookean is isotropic and incompressible: it takes E and rho only")
			}
			if mm.dyn != nil {
				c.fail("model", "neo-Hookean is for the static analysis: not with dt and steps")
			}
			f.Nu = 0.5
		}
		if f.Nu < 0 || f.Nu >= 0.5 && math.IsNaN(f.E1) && !f.rubber {
			c.fail("nu", "must be between 0 and 0.5")
		}
		if f.Rho < 0 {
			c.fail("rho", "cannot be negative")
		}
		mats[name], oneMat = f, name
	})
	eachNamed(o, "sections", func(name string, c *object) {
		secs[name], oneSec = [2]float64{c.numOr("t", math.NaN()), c.numOr("A", math.NaN())}, name
	})
	type assigned struct {
		typ       *elemType
		mat, sec  string
		orient    []float64
		hasOrient bool
	}
	as := make([]assigned, len(m.elems))
	for k, el := range m.elems {
		as[k] = assigned{typ: el.typ}
		if len(mats) == 1 {
			as[k].mat = oneMat
		}
		if len(secs) == 1 {
			as[k].sec = oneSec
		}
	}
	o.objects("properties", func(c *object) {
		sel := s.elements(c, "elements")
		mat, sec := c.str("material"), c.str("section")
		if mat != "" && mats[mat] == nil {
			c.fail("material", "there is no material %q", mat)
		}
		if sec != "" {
			if _, ok := secs[sec]; !ok {
				c.fail("section", "there is no section %q", sec)
			}
		}
		var typ *elemType
		if name := c.str("elemType"); name != "" {
			if typ = memTypes[name]; typ == nil {
				c.fail("elemType", "%q: the membrane analysis takes MEMBRANE3 and CABLE3D", name)
			}
		}
		// orientation: one vector for all the elements, or a list with one per element selected (the warp of a
		// curved surface turns with it)
		var orient []float64
		var orients [][]float64
		if list, ok := c.m["orientation"].([]any); ok && len(list) > 0 {
			if _, nested := list[0].([]any); nested {
				c.used["orientation"] = true
				if len(list) != len(sel) {
					c.fail("orientation", "has %d vectors and %d elements are selected: one per element, or a single vector", len(list), len(sel))
				}
				for i, v := range list {
					p, ok := toVector(v)
					if !ok || len(p) != 3 {
						c.fail("orientation", "item %d must be [x, y, z]", i)
						p = nil
					}
					orients = append(orients, p)
				}
			}
		}
		if orients == nil {
			orient = c.vector("orientation", 3)
		}
		for i, k := range sel {
			if orients != nil && i < len(orients) && orients[i] != nil {
				as[k].orient, as[k].hasOrient = orients[i], true
			}
			if mat != "" {
				as[k].mat = mat
			}
			if sec != "" {
				as[k].sec = sec
			}
			if typ != nil {
				as[k].typ = typ
			}
			if orient != nil {
				as[k].orient, as[k].hasOrient = orient, true
			}
		}
	})
	mm.el = make([]memElem, len(m.elems))
	for k, el := range m.elems {
		path := fmt.Sprintf("elements[%d]", k)
		a := as[k]
		el.typ, el.matName, el.secName = a.typ, a.mat, a.sec
		if len(el.nodes) != a.typ.nodes {
			o.e.add(path, "%s has %d nodes, not %d", a.typ.name, a.typ.nodes, len(el.nodes))
			continue
		}
		f := mats[a.mat]
		if f == nil {
			o.e.add(path, "has no material (see properties)")
			continue
		}
		sec, ok := secs[a.sec]
		if !ok {
			o.e.add(path, "%s needs a section (see properties)", a.typ.name)
			continue
		}
		x := &mm.el[k]
		copy(x.n[:], el.nodes)
		mat, sc := "material "+a.mat, "section "+a.sec
		if a.typ == cableType {
			x.cable = true
			if a.hasOrient {
				o.e.add(path, "CABLE3D takes no orientation")
			}
			if math.IsNaN(sec[1]) || sec[1] <= 0 {
				o.e.add(path, "the %s needs A (> 0)", sc)
				continue
			}
			if math.IsNaN(f.E) || f.E <= 0 {
				o.e.add(path, "the %s needs E (> 0): a cable is isotropic", mat)
				continue
			}
			if f.rubber {
				o.e.add(path, "the %s is neo-Hookean: only for MEMBRANE3", mat)
				continue
			}
			x.L0 = m.Nodes[el.nodes[1]].sub(m.Nodes[el.nodes[0]]).norm()
			if x.L0 == 0 {
				o.e.add(path, "has length 0")
				continue
			}
			x.EA, x.mu = f.E*sec[1], f.Rho*sec[1]
			continue
		}
		t := sec[0]
		if math.IsNaN(t) || t <= 0 {
			o.e.add(path, "the %s needs t (> 0)", sc)
			continue
		}
		e1, e2 := f.E1, f.E2
		if math.IsNaN(e1) != math.IsNaN(e2) {
			o.e.add(path, "the %s needs both E1 (warp) and E2 (weft), or E", mat)
			continue
		}
		if math.IsNaN(e1) {
			e1, e2 = f.E, f.E
		}
		if math.IsNaN(e1) || e1 <= 0 || e2 <= 0 {
			o.e.add(path, "the %s needs E, or E1 and E2 (> 0)", mat)
			continue
		}
		nu12 := f.Nu
		nu21 := nu12 * e2 / e1
		if nu12*nu21 >= 1 {
			o.e.add(path, "the %s has ν12·ν21 ≥ 1", mat)
			continue
		}
		g := f.G
		if math.IsNaN(g) {
			g = math.Sqrt(e1*e2) / (2 * (1 + nu12))
		}
		d := 1 - nu12*nu21
		x.D = [3][3]float64{{t * e1 / d, t * nu12 * e2 / d, 0}, {t * nu12 * e2 / d, t * e2 / d, 0}, {0, 0, t * g}}
		x.C = invert3(x.D)
		if f.rubber {
			x.nh, mm.rubber = t*f.E/3, true
		}
		x.mu = f.Rho * t
		if !mm.geometry(m, k, a.orient) {
			o.e.add(path, "has no area (its nodes are aligned)")
		}
	}
}

// geometry sets the axes of a membrane (x along the projection of orient on its plane: the warp; by default
// horizontal, global Z × normal, or global X if it is horizontal, as SHELL3D), its area and its gradients.
func (mm *membraneModel) geometry(m *Model, k int, orient []float64) bool {
	x := &mm.el[k]
	p0, p1, p2 := m.Nodes[x.n[0]], m.Nodes[x.n[1]], m.Nodes[x.n[2]]
	n := p1.sub(p0).cross(p2.sub(p0))
	a2 := n.norm()
	if a2 < 1e-14*(p1.sub(p0).dot(p1.sub(p0))+p2.sub(p0).dot(p2.sub(p0))) || a2 == 0 {
		return false
	}
	n = n.scale(1 / a2)
	var ref vec3
	if orient != nil {
		ref = vec3{orient[0], orient[1], orient[2]}
	}
	e1 := ref.sub(n.scale(ref.dot(n)))
	if orient == nil || e1.norm() < 1e-6*ref.norm() {
		e1 = vec3{0, 0, 1}.cross(n)
		if e1.norm() < math.Sin(math.Pi/180) {
			e1 = vec3{1, 0, 0}.sub(n.scale(n[0]))
		}
	}
	e1 = e1.scale(1 / e1.norm())
	e2 := n.cross(e1)
	x.axes = [2]vec3{e1, e2}
	var X, Y [3]float64
	for i, p := range [3]vec3{p0, p1, p2} {
		X[i], Y[i] = e1.dot(p.sub(p0)), e2.dot(p.sub(p0))
	}
	det := (X[1]-X[0])*(Y[2]-Y[0]) - (X[2]-X[0])*(Y[1]-Y[0])
	x.A0 = det / 2
	x.g = [3][2]float64{{(Y[1] - Y[2]) / det, (X[2] - X[1]) / det}, {(Y[2] - Y[0]) / det, (X[0] - X[2]) / det},
		{(Y[0] - Y[1]) / det, (X[1] - X[0]) / det}}
	return x.A0 > 0
}

func invert3(a [3][3]float64) (r [3][3]float64) {
	det := a[0][0]*(a[1][1]*a[2][2]-a[1][2]*a[2][1]) - a[0][1]*(a[1][0]*a[2][2]-a[1][2]*a[2][0]) +
		a[0][2]*(a[1][0]*a[2][1]-a[1][1]*a[2][0])
	r[0][0] = (a[1][1]*a[2][2] - a[1][2]*a[2][1]) / det
	r[0][1] = (a[0][2]*a[2][1] - a[0][1]*a[2][2]) / det
	r[0][2] = (a[0][1]*a[1][2] - a[0][2]*a[1][1]) / det
	r[1][0] = (a[1][2]*a[2][0] - a[1][0]*a[2][2]) / det
	r[1][1] = (a[0][0]*a[2][2] - a[0][2]*a[2][0]) / det
	r[1][2] = (a[0][2]*a[1][0] - a[0][0]*a[1][2]) / det
	r[2][0] = (a[1][0]*a[2][1] - a[1][1]*a[2][0]) / det
	r[2][1] = (a[0][1]*a[2][0] - a[0][0]*a[2][1]) / det
	r[2][2] = (a[0][0]*a[1][1] - a[0][1]*a[1][0]) / det
	return r
}

var memDOF = map[string]int{"ux": 0, "uy": 1, "uz": 2}

func (mm *membraneModel) readSupports(m *Model, o *object, s *selector) {
	o.objects("supports", func(c *object) {
		nodes := s.nodes(c, "nodes")
		var dofs []int
		switch v := c.get("fix").(type) {
		case string:
			switch v {
			case "pinned", "fixed":
				dofs = []int{0, 1, 2}
			default:
				if d, ok := memDOF[v]; ok {
					dofs = []int{d}
				} else {
					c.fail("fix", "%q: pinned (or fixed), ux, uy, uz, or a list of them: the membrane analysis has no rotations", v)
				}
			}
		case []any:
			for _, x := range v {
				name, _ := x.(string)
				d, ok := memDOF[name]
				if !ok {
					c.fail("fix", "%v: a list of ux, uy, uz", x)
					continue
				}
				dofs = append(dofs, d)
			}
		default:
			c.fail("fix", "is required: pinned, ux, uy, uz or a list of them")
		}
		r, turned := m.readAxes(c)
		if m.supportAxes == nil {
			m.supportAxes = map[int]bool{}
		}
		for _, n := range nodes {
			if was, ok := m.supportAxes[n]; ok && was != turned {
				c.fail("nodes", "node %d is held in global axes by one support and in local axes by another: give all its supports in the same axes", n)
			}
			m.supportAxes[n] = turned
			if turned {
				m.setAxes(c, n, r)
			}
		}
		if turned && len(dofs) > 0 && len(dofs) < 3 {
			if mm.axes == nil {
				mm.axes, mm.held = map[int]mat3{}, map[int][3]bool{}
			}
			for _, n := range nodes {
				mm.axes[n] = r
				h := mm.held[n]
				for _, d := range dofs {
					h[d] = true
					if m.fixed[n] == nil {
						m.fixed[n] = map[int]float64{}
					}
					m.fixed[n][d] = 0
				}
				mm.held[n] = h
			}
			return
		}
		for _, n := range nodes {
			for _, d := range dofs {
				mm.fixed[n][d] = true
				if m.fixed[n] == nil {
					m.fixed[n] = map[int]float64{}
				}
				m.fixed[n][d] = 0
			}
		}
	})
}

func (mm *membraneModel) readLoads(m *Model, o *object, s *selector) {
	o.objects("loads", func(c *object) {
		follow := false
		if c.has("follower") {
			b, ok := c.get("follower").(bool)
			if !ok {
				c.fail("follower", "must be true or false")
			}
			follow = b
		} else {
			c.used["follower"] = true
		}
		if follow && !c.has("elements") {
			c.fail("follower", "only the pressures on the membranes follow them (elements, p): the nodes of a membrane do not turn")
		}
		switch {
		case c.has("gravity"):
			g := c.vector("gravity", 3)
			if g != nil {
				mm.gravity = mm.gravity.add(vec3{g[0], g[1], g[2]})
			}
		case c.has("nodes"):
			nodes := s.nodes(c, "nodes")
			f := vec3{c.numOr("fx", 0), c.numOr("fy", 0), c.numOr("fz", 0)}
			to := mm.nodal
			if x := mm.loadFunction(m, c); x != nil {
				to = x.nodal
			}
			for _, n := range nodes {
				to[n] = to[n].add(f)
			}
		case c.has("elements"):
			sel := s.elements(c, "elements")
			p, ok := c.num("p")
			if !ok {
				c.fail("p", "is required: the pressure along the normal of the membranes (Pa), positive along +z local")
			}
			to := mm.p
			x := mm.loadFunction(m, c)
			if x != nil {
				to = x.p
			}
			if follow {
				if mm.pf == nil {
					mm.pf = make([]float64, len(m.elems))
				}
				to = mm.pf
				if x != nil {
					to = x.pf
				}
			}
			for _, k := range sel {
				if mm.el[k].cable {
					c.fail("elements", "element %d is a cable: pressures act on membranes", k)
					return
				}
				to[k] += p
			}
		default:
			c.fail("nodes", "a load has nodes (fx, fy, fz), elements (p) or gravity")
		}
	})
}

// loadFunction is the sum of the loads of the function of a load (c.function), or nil if it has none.
func (mm *membraneModel) loadFunction(m *Model, c *object) *memTimed {
	name := c.str("function")
	if name == "" {
		return nil
	}
	if mm.dyn == nil {
		c.fail("function", "loads vary in time only in the membrane dynamics (analysis dt and steps)")
		return nil
	}
	f := m.dyn.functions[name]
	if f == nil {
		c.fail("function", "there is no function %q", name)
		return nil
	}
	return mm.timed(name, f, len(m.Nodes), len(m.elems))
}

func (mm *membraneModel) readChambers(m *Model, o *object, s *selector) {
	o.objects("chambers", func(c *object) {
		ch := chamber{name: c.str("name"), elems: s.elements(c, "elements"), closed: false}
		if ch.name == "" {
			ch.name = fmt.Sprintf("chamber %d", len(mm.chambers))
		}
		p, ok := c.num("p")
		ch.p = p
		ch.V, ch.byV = c.num("V")
		switch {
		case ok == ch.byV:
			c.fail("p", "is required: the gauge pressure of the air (Pa); or V instead, the volume it is inflated to (m³)")
		case ch.byV && ch.V <= 0:
			c.fail("V", "must be positive (m³)")
		case ch.byV && mm.dyn != nil:
			c.fail("V", "is for the static analysis: not with dt and steps")
		}
		if v, has := c.get("closed").(bool); has {
			ch.closed = v
		} else if c.has("closed") {
			c.fail("closed", "must be true or false")
		}
		lo := math.Inf(1)
		for _, k := range ch.elems {
			if mm.el[k].cable {
				c.fail("elements", "element %d is a cable: a chamber has membranes", k)
				return
			}
			for _, n := range mm.el[k].n {
				lo = math.Min(lo, m.Nodes[n][2])
			}
		}
		ch.ground = c.numOr("ground", lo)
		mm.chambers = append(mm.chambers, ch)
	})
}

// check tells what makes the model unsolvable before trying.
func (mm *membraneModel) check(m *Model, e *errorList) {
	supported := false
	for _, f := range mm.fixed {
		supported = supported || f[0] || f[1] || f[2]
	}
	supported = supported || len(mm.held) > 0
	if !supported {
		e.add("supports", "the membrane analysis needs supports")
	}
	if mm.dyn != nil {
		for k, x := range mm.el {
			if x.mu <= 0 {
				e.add(fmt.Sprintf("elements[%d]", k), "the membrane dynamics needs the mass of every element: rho in its material")
				break
			}
		}
	}
	for i := range mm.chambers {
		ch := &mm.chambers[i]
		v := mm.volume(m.Nodes, ch)
		if v == 0 && mm.flat(m, ch) {
			ch.sign = 1 // a flat envelope lying on its floor: its normals tell the side the air is on
			continue
		}
		if v == 0 {
			e.add(fmt.Sprintf("chambers[%d].elements", i), "enclose no volume over z = %g", ch.ground)
			continue
		}
		ch.sign = 1
		if v < 0 {
			ch.sign = -1 // the normals look inwards: it pushes along them
		}
	}
	used := make([]bool, len(m.Nodes))
	for _, x := range mm.el {
		k := 3
		if x.cable {
			k = 2
		}
		for _, n := range x.n[:k] {
			used[n] = true
		}
	}
	free := 0
	for n, u := range used {
		if !u {
			free++
			if free <= 3 {
				m.warnings = append(m.warnings, fmt.Sprintf("node %d belongs to no element", n))
			}
		}
	}
	if free > 0 {
		for n := range used {
			if !used[n] {
				mm.fixed[n] = [3]bool{true, true, true}
			}
		}
	}
}

// flat tells whether the walls of a chamber lie on its floor: two sheets joined at their edges, of which one is meshed.
func (mm *membraneModel) flat(m *Model, ch *chamber) bool {
	for _, k := range ch.elems {
		for _, n := range mm.el[k].n {
			if m.Nodes[n][2] != ch.ground {
				return false
			}
		}
	}
	return len(ch.elems) > 0
}

// volume of a chamber over the plane z = ground, with the normals of its walls (positive when they look outwards):
// the sum over the walls of (z − ground) by their area projected on the floor. It is the volume enclosed by the walls
// and the floor, which needs no element.
func (mm *membraneModel) volume(x []vec3, ch *chamber) float64 {
	v := 0.0
	for _, k := range ch.elems {
		n := mm.el[k].n
		a, b, c := x[n[0]], x[n[1]], x[n[2]]
		nz := (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]) // 2 × projected area, signed
		v += ((a[2]+b[2]+c[2])/3 - ch.ground) * nz / 2
	}
	return v
}
