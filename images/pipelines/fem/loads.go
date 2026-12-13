package fem

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
)

func (m *Model) setFixed(node, dof int, v float64) {
	if m.fixed[node] == nil {
		m.fixed[node] = map[int]float64{}
	}
	m.fixed[node][dof] = v
}

func dofIndex(name string) int {
	for i, n := range dofNames {
		if n == name {
			return i
		}
	}
	return -1
}

// onlyTransient rejects the keys of the loads that vary in time.
func onlyTransient(c *object) {
	for _, k := range []string{"function", "phase"} {
		if c.has(k) {
			c.used[k] = true
			c.fail(k, "does not apply here (for a moving support, use analysis.base)")
		}
	}
}

func (m *Model) readSupports(o *object, s *selector) {
	if !m.structural() {
		key, value := "temperatures", "T"
		if m.Problem == "electrical" {
			key, value = "voltages", "V"
		}
		o.objects(key, func(c *object) {
			if m.Analysis == "thermalTransient" {
				name := c.str("function")
				if name != "" && m.dyn.functions[name] == nil {
					c.fail("function", "there is no function %q", name)
				}
				for _, n := range s.nodes(c, "nodes") {
					m.fixedBy[n] = name
				}
			}
			if !c.used["function"] {
				onlyTransient(c)
			}
			v, ok := c.num(value)
			if !ok && !c.has(value) {
				c.fail(value, "is required")
			}
			for _, n := range s.nodes(c, "nodes") {
				m.setFixed(n, 0, v)
			}
		})
		return
	}
	has := m.nodeDOFs()
	// the names of the supports of each node: one that is fixed and also pinned or
	// on rollers is nearly always a mistake (all the bases fixed, and then one of them pinned)
	named := map[int][]string{}
	defer func() {
		var both []int
		for n, names := range named {
			if len(names) > 1 && slices.Contains(names, "fixed") && slices.ContainsFunc(names, func(x string) bool { return x != "fixed" }) {
				both = append(both, n)
			}
		}
		if len(both) > 0 {
			sort.Ints(both)
			m.warnings = append(m.warnings, "nodes in a fixed support and also in a pinned or roller one, which are fixed: "+some(both))
		}
	}()
	o.objects("supports", func(c *object) {
		onlyTransient(c)
		sel := s.nodes(c, "nodes")
		var strict bool
		fix := map[int]float64{}
		switch f := c.get("fix").(type) {
		case string:
			for _, n := range sel {
				named[n] = append(named[n], f)
			}
			keep := -1
			switch f {
			case "fixed":
				for d := range 6 {
					fix[d] = 0
				}
			case "pinned", "rollerX", "rollerY", "rollerZ":
				if f != "pinned" {
					keep = strings.Index("XYZ", f[6:])
				}
				for d := range 3 {
					if d != keep {
						fix[d] = 0
					}
				}
			default:
				c.fail("fix", "%q is not fixed, pinned, rollerX, rollerY or rollerZ", f)
			}
			if f == "rollerZ" && m.Dim == 2 {
				c.fail("fix", "rollerZ has no meaning in 2D")
			}
		case []any:
			strict = true
			for _, x := range f {
				name, _ := x.(string)
				d := dofIndex(name)
				if d < 0 {
					c.fail("fix", "%v is not one of %s", x, strings.Join(dofNames, ", "))
					continue
				}
				fix[d] = 0
			}
		case map[string]any:
			strict = true
			p := newObject(c.at("fix"), f, c.e)
			for d, name := range dofNames {
				if v, ok := p.num(name); ok {
					fix[d] = v
				}
			}
			p.done()
		default:
			c.fail("fix", "must be a name, a list of degrees of freedom or {name: value}")
		}
		if _, isString := c.get("axes").(string); isString {
			c.used["axes"] = true
			c.fail("axes", `the local axes of a support: {"x": [..], "y": [..]} (in 2D x, or angle)`)
		}
		r, turned := m.readAxes(c)
		sign := readOneWay(c)
		if sign != 0 {
			if turned {
				c.fail("unilateral", "a one-way support is in global axes")
			}
			for d, v := range fix {
				if v != 0 || d >= 3 {
					c.fail("unilateral", "a one-way support holds displacements (ux, uy, uz) at 0")
					break
				}
			}
		}
		if m.supportAxes == nil {
			m.supportAxes = map[int]bool{}
		}
		for _, n := range sel {
			if was, ok := m.supportAxes[n]; ok && was != turned {
				c.fail("nodes", "node %d is held in global axes by one support and in local axes by another: give all its supports in the same axes", n)
			}
			m.supportAxes[n] = turned
			if turned {
				m.setAxes(c, n, r)
			}
		}
		if turned {
			for _, v := range fix {
				if v != 0 {
					c.fail("fix", "a support in local axes takes no prescribed displacement other than 0")
					break
				}
			}
		}
		for _, n := range sel {
			for d, v := range fix {
				if has[n][d] {
					m.setFixed(n, d, v)
					if sign != 0 {
						m.uniSupports = append(m.uniSupports, uniSupport{node: n, dof: d, sign: sign})
					} else {
						if m.bilateral == nil {
							m.bilateral = map[[2]int]bool{}
						}
						m.bilateral[[2]int{n, d}] = true
					}
				} else if strict {
					c.fail("fix", "node %d has no %s", n, dofNames[d])
				}
			}
		}
	})
}

func (m *Model) readMasses(o *object, s *selector) {
	if !m.structural() {
		return
	}
	o.objects("masses", func(c *object) {
		if c.has("nodes") {
			mass, _ := c.num("m")
			j := c.vector("J", 3)
			if mass < 0 {
				c.fail("m", "must not be negative")
			}
			for _, n := range s.nodes(c, "nodes") {
				m.nodeMass[n].m += mass
				for k := range j {
					m.nodeMass[n].J[k] += j[k]
				}
			}
			return
		}
		sel := s.elements(c, "elements")
		if line, ok := c.num("mPerLength"); ok {
			for _, k := range sel {
				if m.elems[k].bar == nil {
					c.fail("elements", "element %d is not a bar", k)
					continue
				}
				m.massLine[k] += line
			}
			return
		}
		mass, ok := c.num("m")
		if !ok {
			c.fail("m", "give m (with at) or mPerLength")
		}
		inside := false
		if c.has("internalNode") {
			b, ok := c.get("internalNode").(bool)
			if !ok {
				c.fail("internalNode", "must be true or false")
			}
			inside = !b
		}
		for i, k := range sel {
			for _, at := range m.positions(c, k, i == 0) {
				m.massPoint[k] = append(m.massPoint[k], pointMass{at, mass, inside})
			}
		}
	})
}

// positions reads at or atDistance as fractions of the bar k.
func (m *Model) positions(c *object, k int, report bool) []float64 {
	key := "at"
	if c.has("atDistance") {
		key = "atDistance"
		if c.has("at") {
			c.fail("at", "give either at or atDistance")
		}
	}
	c.used["at"], c.used["atDistance"] = true, true
	el := m.elems[k]
	if el.typ.kind != kindFrame {
		c.fail("elements", "element %d is %s: only FRAME2D and FRAME3D take loads in the span", k, el.typ.name)
		return nil
	}
	var list []float64
	if v, ok := toNumber(c.m[key]); ok {
		list = []float64{v}
	} else if list, ok = toVector(c.m[key]); !ok {
		if report {
			c.fail(key, "must be a number or an array of numbers")
		}
		return nil
	}
	out := []float64{}
	for _, x := range list {
		if key == "atDistance" {
			x /= el.bar.L
		}
		if x <= 1e-9 || x >= 1-1e-9 {
			c.fail(key, "is not inside element %d (load its nodes instead)", k)
			continue
		}
		out = append(out, x)
	}
	return out
}

var forceKeys = []string{"fx", "fy", "fz", "mx", "my", "mz"}
var lineKeys = []string{"qx", "qy", "qz", "mx", "my", "mz"}

// components2D are the force components with a meaning in each dimension.
func (m *Model) component(k int) bool { return m.Dim == 3 || k == 0 || k == 1 || k == 5 }

func (m *Model) readLoads(o *object, s *selector) {
	has := m.nodeDOFs()
	o.objects("loads", func(c *object) {
		m.loadCount++
		if m.coupled {
			isThermal := false
			for _, k := range []string{"Q", "q", "qv", "h", "Tinf", "emissivity", "Tsur"} {
				isThermal = isThermal || c.has(k)
			}
			if isThermal == m.structural() { // a load of the other problem
				for k := range c.m {
					c.used[k] = true
				}
				return
			}
		}
		m.useCase(m.caseOf(c))
		if m.structural() {
			m.readStructuralLoad(c, s, has)
		} else {
			m.readFieldLoad(c, s)
		}
	})
	m.useCase(0)
}

func (m *Model) readStructuralLoad(c *object, s *selector, has [][6]bool) {
	follow := m.readFollower(c)
	dead := func(what string) {
		if follow {
			c.fail("follower", "%s does not turn with the structure: give it without follower", what)
		}
	}
	switch {
	case c.has("gravity"):
		dead("the weight")
		m.readGravity(c, s)
	case c.has("spin"):
		dead("the centrifugal force")
		m.readSpin(c, s)
	case c.has("point"):
		m.readPointLoad(c, has, follow)
	case c.has("boundary"):
		var q vec3
		q[0], q[1] = c.numOr("qx", 0), c.numOr("qy", 0)
		if m.Dim == 3 {
			q[2] = c.numOr("qz", 0)
		}
		p := c.numOr("p", 0)
		var level, gamma float64
		var fluid []float64
		hydro := c.has("hydrostatic")
		if hydro {
			level, gamma, fluid, hydro = m.hydrostatic(c)
		}
		up := 2 // the vertical: z in 3D, y in 2D
		if m.Dim == 2 {
			up = 1
		}
		if follow && q != (vec3{}) {
			c.fail("follower", "only the pressure on a boundary follows it (p, hydrostatic): give qx, qy, qz in a load without follower")
		}
		for _, x := range s.boundary(c, "boundary") {
			load := edgeLoad{edge: x, q: q, p: p}
			if hydro && fluid != nil && !m.facesTowards(x, vec3{fluid[0], fluid[1], fluid[2]}) {
				continue // a dry face: it does not look towards the liquid
			}
			if hydro {
				load.pn = make([]float64, len(x.nodes))
				for i, n := range x.nodes {
					load.pn[i] = gamma * math.Max(0, level-m.Nodes[n][up])
				}
			}
			m.edges = append(m.edges, load)
			if follow {
				f := followLoad{kind: followSide, side: x, elem: x.elem, p: p}
				if hydro {
					f.hydro = &followHydro{level: level, gamma: gamma, sign: 1, up: up}
				}
				m.addFollow(f)
			}
		}
	case c.has("nodes") && c.has("dT"):
		dead("a temperature")
		dT, _ := c.num("dT")
		for _, n := range s.nodes(c, "nodes") {
			m.dT[n] += dT
		}
		continuum := false
		for k, el := range m.elems {
			if el.typ.kind != kindSolid {
				continue // (bars and shells take theirs by elements)
			}
			continuum = true
			if math.IsNaN(el.mat.Alpha) {
				c.fail("dT", "the material of element %d needs alpha", k)
				break
			}
		}
		if !continuum {
			c.fail("nodes", "only the continuum (2D, 3D) takes dT at nodes: give elements instead")
		}
	case c.has("nodes"):
		var f [6]float64
		any := false
		for k, name := range forceKeys {
			if v, ok := c.num(name); ok {
				f[k], any = v, true
			}
		}
		if !any {
			c.e.add(c.path, "has no force (%s)", strings.Join(forceKeys, ", "))
		}
		for _, n := range s.nodes(c, "nodes") {
			for k, v := range f {
				if v != 0 && !has[n][k] {
					c.fail(forceKeys[k], "node %d has no %s", n, dofNames[k])
					continue
				}
				m.nodal[n][k] += v
			}
			m.notePoint(m.Nodes[n], "node", f)
			if follow {
				m.followNode(c, has, n, f)
			}
		}
	case c.has("elements"):
		m.readElementLoad(c, s.elements(c, "elements"), follow)
	default:
		c.e.add(c.path, "needs point, nodes, elements, boundary or gravity")
	}
}

// readPointLoad reads a concentrated load by its position: {point: [x, y], fx, fy…}. It
// goes to the node that is there or, if there is none, inside the bar that passes by it.
func (m *Model) readPointLoad(c *object, has [][6]bool, follow bool) {
	v := c.vector("point", m.Dim)
	var f [6]float64
	any := false
	for k, name := range forceKeys {
		if x, ok := c.num(name); ok {
			f[k], any = x, true
		}
	}
	if !any {
		c.e.add(c.path, "has no force (%s)", strings.Join(forceKeys, ", "))
	}
	if v == nil {
		return
	}
	var p vec3
	copy(p[:], v)
	lo, hi := m.bounds()
	tol := 1e-3 * hi.sub(lo).norm()
	best, near := -1, math.Inf(1)
	for n, x := range m.Nodes {
		if d := x.sub(p).norm(); d < near {
			best, near = n, d
		}
	}
	if near <= tol {
		for k, x := range f {
			if x != 0 && !has[best][k] {
				c.fail(forceKeys[k], "node %d, which is there, has no %s", best, dofNames[k])
				return
			}
			m.nodal[best][k] += x
		}
		m.notePoint(m.Nodes[best], "node", f)
		if follow {
			m.followNode(c, has, best, f)
		}
		return
	}
	var bars []int
	for k, el := range m.elems {
		if el.typ.kind == kindSolid || el.typ.kind == kindShell {
			continue
		}
		a := m.Nodes[el.nodes[0]]
		d := m.Nodes[el.nodes[1]].sub(a)
		t := p.sub(a).dot(d) / d.dot(d)
		if t > 0 && t < 1 && a.add(d.scale(t)).sub(p).norm() <= tol {
			bars = append(bars, k)
		}
	}
	switch {
	case len(bars) == 0:
		c.fail("point", "there is no node or bar at %v (the model goes from %v to %v)", v, coords(lo, m.Dim), coords(hi, m.Dim))
	case len(bars) > 1:
		c.fail("point", "the bars %v cross at %v without a node: give elements and at", bars, v)
	case m.elems[bars[0]].typ.kind != kindFrame:
		c.fail("point", "there is no node at %v, and the bar there is %s, which only takes loads at its nodes", v, m.elems[bars[0]].typ.name)
	default:
		el := m.elems[bars[0]]
		for k, x := range f {
			if x != 0 && !m.component(k) {
				c.fail(forceKeys[k], "has no meaning in 2D")
				return
			}
		}
		a := m.Nodes[el.nodes[0]]
		d := m.Nodes[el.nodes[1]].sub(a)
		at := p.sub(a).dot(d) / d.dot(d)
		el.loads.point = append(el.loads.point, pointLoad{at, m.localLoad(el, f, false)})
		m.notePoint(m.alongBar(bars[0], at), "bar", f)
		if follow {
			m.followPoint(c, bars[0], at, m.localLoad(el, f, false))
		}
	}
}

// alongBar is a point of a bar, as a fraction of it.
func (m *Model) alongBar(k int, at float64) vec3 {
	a, b := m.Nodes[m.elems[k].nodes[0]], m.Nodes[m.elems[k].nodes[1]]
	return a.add(b.sub(a).scale(at))
}

// notePoint keeps where a concentrated load is, to tell it.
func (m *Model) notePoint(p vec3, on string, f [6]float64) {
	if f != [6]float64{} {
		m.points = append(m.points, PointLoad{at: p, On: on, force: f})
	}
}

// noteLine keeps where a distributed load is, to tell it.
func (m *Model) noteLine(k int, a, b float64, q0, q1 [6]float64) {
	if q0 != [6]float64{} || q1 != [6]float64{} {
		m.lineLoads = append(m.lineLoads, segment{m.alongBar(k, a), m.alongBar(k, b)})
	}
}

func (m *Model) readElementLoad(c *object, sel []int, follow bool) {
	dead := func(what string) {
		if follow {
			c.fail("follower", "%s does not turn with the structure: give it without follower", what)
		}
	}
	switch {
	case c.has("at") || c.has("atDistance"):
		var f [6]float64
		for k, name := range forceKeys {
			f[k] = c.numOr(name, 0)
			if f[k] != 0 && !m.component(k) {
				c.fail(name, "has no meaning in 2D")
			}
		}
		local := c.oneOf("axes", "global", "global", "local") == "local"
		for i, k := range sel {
			for _, at := range m.positions(c, k, i == 0) {
				el := m.elems[k]
				q := m.localLoad(el, f, local)
				el.loads.point = append(el.loads.point, pointLoad{at, q})
				if follow {
					m.followPoint(c, k, at, q)
				}
				g := f
				if local && el.bar != nil {
					a, b := el.bar.toGlobal(vec3{q[0], q[1], q[2]}), el.bar.toGlobal(vec3{q[3], q[4], q[5]})
					g = [6]float64{a[0], a[1], a[2], b[0], b[1], b[2]}
				}
				m.notePoint(m.alongBar(k, at), "bar", g)
			}
		}
	case c.has("dT") || c.has("dTy") || c.has("dTz"):
		dead("a temperature")
		dT := [3]float64{c.numOr("dT", 0), c.numOr("dTy", 0), c.numOr("dTz", 0)}
		for _, k := range sel {
			el := m.elems[k]
			switch {
			case el.typ.kind == kindSolid:
				c.fail("elements", "element %d is a continuum (%s): give dT at nodes", k, el.typ.name)
			case math.IsNaN(el.mat.Alpha):
				c.fail("elements", "the material of element %d needs alpha", k)
			case el.typ.kind == kindShell && dT[1] == 0:
				el.loads.dT[0] += dT[0]
				el.loads.dT[2] += dT[2]
			case el.typ.kind != kindFrame && (dT[1] != 0 || dT[2] != 0):
				c.fail("elements", "element %d is %s, which has no gradient across its depth", k, el.typ.name)
			case dT[1] != 0 && math.IsNaN(el.sec.Hy):
				c.fail("dTy", "the section of element %d needs hy", k)
			case dT[2] != 0 && (m.Dim == 2 || math.IsNaN(el.sec.Hz)):
				c.fail("dTz", "element %d needs to be 3D and have hz in its section", k)
			default:
				for i := range dT {
					el.loads.dT[i] += dT[i]
				}
			}
		}
	case c.has("bx") || c.has("by") || c.has("bz"):
		dead("a body force")
		b := vec3{c.numOr("bx", 0), c.numOr("by", 0), c.numOr("bz", 0)}
		if m.Dim == 2 && b[2] != 0 {
			c.fail("bz", "has no meaning in 2D")
		}
		for _, k := range sel {
			m.elems[k].loads.body = m.elems[k].loads.body.add(b)
		}
	case c.has("hydrostatic"):
		m.readHydrostatic(c, sel, follow)
	case c.has("p"):
		p, _ := c.num("p")
		for _, k := range sel {
			el := m.elems[k]
			if el.typ.kind != kindShell {
				c.fail("elements", "element %d is %s: only shells take a pressure", k, el.typ.name)
				continue
			}
			el.loads.surface[2] += p
			if follow {
				m.addFollow(followLoad{kind: followFace, elem: k, p: p})
			}
		}
	default:
		m.readLineLoad(c, sel, follow)
	}
}

// hydrostatic reads {level, gamma, fluid?}; ok false: an error was given.
func (m *Model) hydrostatic(c *object) (level, gamma float64, fluid []float64, ok bool) {
	h := newObject(c.at("hydrostatic"), c.get("hydrostatic"), c.e)
	defer h.done()
	up := "z"
	if m.Dim == 2 {
		up = "y"
	}
	level, ok = h.num("level")
	if !ok {
		h.fail("level", "is required: the height (%s) of the surface of the liquid", up)
	}
	gamma = h.numOr("gamma", 9810)
	if gamma <= 0 {
		h.fail("gamma", "must be positive: the weight of the liquid per unit volume (N/m³; water 9810)")
		ok = false
	}
	if h.has("fluid") {
		// a point in the liquid: [x, y] in a 2D model (or [x, y, 0]), [x, y, z] in 3D
		sizes := []int{3}
		if m.Dim == 2 {
			sizes = []int{2, 3}
		}
		if fluid = h.vector("fluid", sizes...); fluid == nil {
			ok = false
		} else if len(fluid) == 2 {
			fluid = append(fluid, 0)
		}
	}
	return level, gamma, fluid, ok
}

// readHydrostatic reads the pressure of a liquid on shells: {elements, hydrostatic: {level, gamma, fluid}}.
// p = gamma·(level − z) below the level (z is the vertical of 3D models) and 0 above, at each corner, linear over
// the element; it pushes away from the point fluid, inside the liquid, whatever the normals of the elements.
func (m *Model) readHydrostatic(c *object, sel []int, follow bool) {
	level, gamma, fluid, ok := m.hydrostatic(c)
	if fluid == nil && ok {
		c.fail("hydrostatic", "needs fluid: a point [x, y, z] inside the liquid, which the pressure pushes away from")
	}
	if !ok || fluid == nil {
		return
	}
	inside := vec3{fluid[0], fluid[1], fluid[2]}
	// the horizontal push of the liquid on these elements, and the sum of its size on each one: in a tank, around
	// which the liquid pushes the wall from inside, they cancel out
	var push vec3
	sideways := 0.0
	defer func() {
		if h := math.Hypot(push[0], push[1]); sideways > 0 && h > 0.2*sideways {
			name, ok := c.get("elements").(string)
			if !ok {
				name = "these elements"
			}
			m.warnings = append(m.warnings, fmt.Sprintf("the liquid pushes %s sideways with %.4g N (fx %.4g, fy %.4g): "+
				"right for one side of a dam, but in a tank or a pipe the point fluid %v is not inside the liquid, and "+
				"part of the wall is pushed inwards. Give a point inside it (the centre of the tank: objects[].centre of "+
				"fem_solver__from_scene)", name, h, push[0], push[1], fluid))
		}
	}()
	for _, k := range sel {
		el := m.elems[k]
		if el.typ.kind != kindShell {
			c.fail("elements", "element %d is %s: only shells take a hydrostatic load", k, el.typ.name)
			continue
		}
		a, b, d := m.Nodes[el.nodes[0]], m.Nodes[el.nodes[1]], m.Nodes[el.nodes[2]]
		normal := b.sub(a).cross(d.sub(a)) // local z
		centre := a.add(b).add(d).scale(1.0 / 3)
		sign := 1.0
		if centre.sub(inside).dot(normal) < 0 {
			sign = -1 // the liquid is on the side of +z: it pushes towards −z
		}
		if follow {
			m.addFollow(followLoad{kind: followFace, elem: k, hydro: &followHydro{level: level, gamma: gamma, sign: sign, up: 2}})
		}
		mean := 0.0
		for i, n := range el.nodes[:3] {
			if depth := level - m.Nodes[n][2]; depth > 0 {
				el.loads.corners[i] += sign * gamma * depth
				mean += gamma * depth / 3
			}
		}
		f := normal.scale(sign * mean / 2) // |normal| is twice the area
		push = push.add(f)
		sideways += math.Hypot(f[0], f[1])
	}
}

func (m *Model) readLineLoad(c *object, sel []int, follow bool) {
	var q0, q1 [6]float64
	any := false
	for k, name := range lineKeys {
		if !c.has(name) {
			c.used[name] = true
			continue
		}
		any = true
		if v, ok := toNumber(c.m[name]); ok {
			q0[k], q1[k] = v, v
			c.used[name] = true
		} else if v := c.vector(name, 2); v != nil {
			q0[k], q1[k] = v[0], v[1]
		}
		if !m.component(k) {
			c.fail(name, "has no meaning in 2D")
		}
	}
	if !any {
		c.e.add(c.path, "has no load")
	}
	local := c.oneOf("axes", "global", "global", "local") == "local"
	span, dist := c.vector("span", 2), c.vector("spanDistance", 2)
	for _, k := range sel {
		el := m.elems[k]
		a, b := 0.0, 1.0
		if el.typ.kind == kindShell {
			if q0 != q1 || q0[3] != 0 || q0[4] != 0 || q0[5] != 0 || span != nil || dist != nil {
				c.e.add(c.path, "element %d is SHELL3D, which only takes uniform qx, qy and qz", k)
				continue
			}
			if follow {
				c.fail("follower", "on shells only the pressure follows them (p, hydrostatic)")
				continue
			}
			q := vec3{q0[0], q0[1], q0[2]}
			if !local {
				q = el.shell.toLocal(q)
			}
			el.loads.surface = el.loads.surface.add(q)
			continue
		}
		if el.typ.kind == kindSolid || el.typ.kind == kindTruss {
			c.fail("elements", "element %d is %s, which takes no distributed load", k, el.typ.name)
			continue
		}
		if span != nil {
			a, b = span[0], span[1]
		} else if dist != nil {
			a, b = dist[0]/el.bar.L, dist[1]/el.bar.L
		}
		if a < 0 || b > 1+1e-9 || a >= b {
			c.fail("span", "must be inside element %d, with its start before its end", k)
			continue
		}
		if el.typ.kind == kindBar {
			if a > 0 || b < 1-1e-9 {
				c.fail("span", "element %d is %s, which only takes loads along all its length", k, el.typ.name)
				continue
			}
			for i := 1; i < 6; i++ {
				if q0[i] != 0 || q1[i] != 0 {
					c.fail(lineKeys[i], "element %d is %s, which only takes qx (along the bar)", k, el.typ.name)
				}
			}
			// qx follows the axis of the model, like ux, whatever the order of the nodes.
			sign := el.bar.axes[0].dot(m.barAxis)
			el.loads.dist = append(el.loads.dist, barLoad{0, 1, [6]float64{q0[0] * sign}, [6]float64{q1[0] * sign}})
			m.noteLine(k, 0, 1, q0, q1)
			continue
		}
		el.loads.dist = append(el.loads.dist, barLoad{a, math.Min(b, 1), m.localLoad(el, q0, local), m.localLoad(el, q1, local)})
		m.noteLine(k, a, math.Min(b, 1), q0, q1)
		if follow {
			m.addFollow(followLoad{kind: followBar, elem: k, a: a, b: math.Min(b, 1), q0: m.localLoad(el, q0, local), q1: m.localLoad(el, q1, local)})
		}
	}
}

func (m *Model) localLoad(el *element, f [6]float64, local bool) [6]float64 {
	if local {
		return f
	}
	a := el.bar.toLocal(vec3{f[0], f[1], f[2]})
	b := el.bar.toLocal(vec3{f[3], f[4], f[5]})
	return [6]float64{a[0], a[1], a[2], b[0], b[1], b[2]}
}

func (m *Model) readGravity(c *object, s *selector) {
	v := c.vector("gravity", m.Dim)
	if v == nil {
		return
	}
	var g vec3
	copy(g[:], v)
	if m.axisymmetric() && g[0] != 0 {
		c.fail("gravity", "must be along the axis (y) of an axisymmetric model: [0, g]")
		return
	}
	if len(m.elems) > 0 && m.elems[0].typ.kind == kindBar {
		// Only the component along the bars does something.
		g = m.barAxis.scale(g.dot(m.barAxis))
	}
	sel := sequence(0, len(m.elems)-1, 1)
	all := true
	if c.has("elements") {
		sel = s.elements(c, "elements")
		all = c.m["elements"] == any("all")
	}
	for _, k := range sel {
		el := m.elems[k]
		if math.IsNaN(el.mat.Rho) {
			c.fail("gravity", "the material of element %d needs rho", k)
			return
		}
		el.loads.body = el.loads.body.add(g.scale(el.mat.Rho))
		if line := m.massLine[k]; line != 0 {
			// As a body force of the same resultant.
			el.loads.body = el.loads.body.add(g.scale(line / el.sec.A))
		}
		for _, p := range m.massPoint[k] {
			w := g.scale(p.m)
			el.loads.point = append(el.loads.point, pointLoad{p.at, m.localLoad(el, [6]float64{w[0], w[1], w[2]}, false)})
		}
	}
	if !all {
		return
	}
	for n, x := range m.nodeMass {
		if len(m.elems) > 0 && m.elems[0].typ.kind == kindBar {
			m.nodal[n][0] += x.m * g.dot(m.barAxis)
			continue
		}
		for k := range g {
			m.nodal[n][k] += x.m * g[k]
		}
	}
}

// readFieldLoad reads the loads of the thermal and electrical problems.
func (m *Model) readFieldLoad(c *object, s *selector) {
	if m.Problem == "electrical" {
		i, ok := c.num("I")
		if !ok {
			c.fail("I", "is required")
		}
		for _, n := range s.nodes(c, "nodes") {
			m.nodalQ[n] += i
		}
		return
	}
	var conv *convection
	if c.has("h") || c.has("Tinf") {
		if !c.has("Tinf") {
			c.fail("Tinf", "is required with h")
		}
		h := positive(c, "h")
		t, _ := c.num("Tinf")
		conv = &convection{h, t, m.current}
	}
	rad := readRadiation(c, conv)
	switch {
	case c.has("boundary"):
		q, ok := c.num("q")
		if !ok && conv == nil && rad == nil {
			c.e.add(c.path, "needs q (flux), h and Tinf (convection) or emissivity (radiation)")
		}
		for _, x := range s.boundary(c, "boundary") {
			if ok || conv != nil {
				m.edges = append(m.edges, edgeLoad{edge: x, flux: q, conv: conv})
			}
			if rad != nil {
				m.rad = append(m.rad, radSource{edge: &x, elem: -1, node: -1, radiation: *rad})
			}
		}
	case c.has("elements"):
		qv, ok := c.num("qv")
		face := "both"
		if m.Dim == 3 {
			face = c.oneOf("face", "both", "top", "bottom", "both")
		}
		if !ok && conv == nil && rad == nil {
			c.e.add(c.path, "needs qv (generation), h and Tinf (convection) or emissivity (radiation)")
		}
		for _, k := range s.elements(c, "elements") {
			el := m.elems[k]
			el.loads.qv += qv
			if rad != nil {
				switch {
				case el.typ.kind == kindSolid:
					c.fail("elements", "element %d is a continuum (%s): its radiation goes on a boundary", k, el.typ.name)
				case el.typ.kind == kindShell:
					sides := 1.0
					if face == "both" {
						sides = 2
					}
					m.rad = append(m.rad, radSource{elem: k, node: -1, sides: sides, radiation: *rad})
				case math.IsNaN(el.sec.P):
					c.fail("elements", "the section of element %d needs P (perimeter)", k)
				default:
					m.rad = append(m.rad, radSource{elem: k, node: -1, radiation: *rad})
				}
			}
			if conv == nil {
				continue
			}
			if el.typ.kind == kindSolid {
				c.fail("elements", "element %d is a continuum (%s): its convection goes on a boundary", k, el.typ.name)
			} else if el.typ.kind == kindShell {
				x := *conv
				if face == "both" {
					x.h *= 2
				}
				el.conv = append(el.conv, x)
			} else if math.IsNaN(el.sec.P) {
				c.fail("elements", "the section of element %d needs P (perimeter)", k)
			} else {
				el.conv = append(el.conv, *conv)
			}
		}
	case c.has("nodes"):
		q, ok := c.num("Q")
		if !ok && conv == nil && rad == nil {
			c.e.add(c.path, "needs Q (heat), h and Tinf (convection) or emissivity (radiation)")
		}
		for _, n := range s.nodes(c, "nodes") {
			m.nodalQ[n] += q
			if conv == nil && rad == nil {
				continue
			}
			var at []*element
			for _, el := range m.elems {
				for _, x := range el.nodes {
					if x == n {
						at = append(at, el)
					}
				}
			}
			if len(at) != 1 || at[0].bar == nil || n != at[0].nodes[0] && n != at[0].nodes[1] {
				c.fail("nodes", "node %d is not the free end of one bar", n)
				continue
			}
			if conv != nil {
				m.nodeConv = append(m.nodeConv, nodeConvection{n, at[0].sec.A, *conv})
			}
			if rad != nil {
				m.rad = append(m.rad, radSource{elem: -1, node: n, area: at[0].sec.A, radiation: *rad})
			}
		}
	default:
		c.e.add(c.path, "needs nodes, elements or boundary")
	}
}

// facesTowards: the outside of a face (or of an edge) looks towards the point.
func (m *Model) facesTowards(x edge, p vec3) bool {
	a, b := m.Nodes[x.nodes[0]], m.Nodes[x.nodes[1]]
	var normal, centre vec3
	if x.face {
		c := m.Nodes[x.nodes[2]]
		normal, centre = b.sub(a).cross(c.sub(a)), a.add(b).add(c).scale(1.0/3)
	} else {
		normal, centre = vec3{b[1] - a[1], a[0] - b[0], 0}, a.add(b).scale(0.5)
	}
	return p.sub(centre).dot(normal) > 0
}
