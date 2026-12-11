package fem

import (
	"fmt"
	"maps"
	"strings"
)

// FromSopy turns a model of sopy_fem (https://github.com/DanielDiCapua/sopy_fem)
// into one of this package.
func FromSopy(v any) (_ map[string]any, err error) {
	defer caught(&err, nil)
	e := &errorList{}
	o := newObject("", v, e)
	if o.m == nil {
		return nil, &ValidationError{[]FieldError{{"model", "must be an object"}}}
	}
	s := &sopy{o: o, e: e, out: map[string]any{}}
	s.convert()
	if err := e.err(); err != nil {
		return nil, err
	}
	return s.out, nil
}

// isSopy recognises the models of sopy_fem.
func isSopy(m map[string]any) bool {
	_, a := m["ProblemType"]
	_, b := m["Mesh"]
	return a && b
}

type sopy struct {
	o       *object
	e       *errorList
	out     map[string]any
	problem string
	typ     string
	nodes   []vec3
	elems   [][]int
	loads   []any
}

type list = []any
type dict = map[string]any

func (s *sopy) convert() {
	s.problem = map[string]string{"Structural_Mechanics": "structural", "Thermal": "thermal", "Electrical": "electrical"}[s.o.str("ProblemType")]
	if s.problem == "" {
		s.o.fail("ProblemType", "must be Structural_Mechanics, Thermal or Electrical")
		return
	}
	s.out["problem"] = s.problem
	if !s.mesh() {
		return
	}
	s.materials()
	s.constraints()
	s.staticLoads()
	s.masses()
	kind := s.o.str("AnalysisType")
	switch {
	case kind == "StaticAnalysis":
		for _, k := range []string{"Dynamic_Analysis_Description", "Dynamics_Loads"} {
			s.o.used[k] = true
		}
	case kind == "DynamicsAnalysis" && s.problem == "structural":
		s.dynamics()
	default:
		s.o.fail("AnalysisType", "must be StaticAnalysis, or DynamicsAnalysis in structures")
	}
	if len(s.loads) > 0 {
		s.out["loads"] = s.loads
	}
	s.history()
	s.o.done()
}

func (s *sopy) mesh() bool {
	if !s.o.has("Mesh") {
		s.o.fail("Mesh", "is required")
		return false
	}
	before := len(s.e.list)
	m := newObject("Mesh", s.o.get("Mesh"), s.e)
	name := m.str("ElemType")
	s.typ = name
	if a, ok := typeAlias[name]; ok {
		s.typ = a
	}
	switch s.typ {
	case "BAR02", "TRUSS2D", "FRAME2D", "TR03", "QU04":
	default:
		m.fail("ElemType", "%q is not an element that sopy_fem assembles: BAR02, TRUSS02, FRAME02, TR03 or QU04", name)
		return false
	}
	nodes, elems, props := list{}, list{}, list{}
	m.objects("Nodes", func(c *object) {
		x, y := c.numOr("x", 0), c.numOr("y", 0)
		s.nodes = append(s.nodes, vec3{x, y})
		nodes = append(nodes, list{x, y})
	})
	m.objects("Elements", func(c *object) {
		var e []int
		for _, v := range c.array("Connectivities") {
			e = append(e, s.index(c, "Connectivities", v, len(s.nodes)))
		}
		mat := c.integer("MaterialId", 1, 1, 1<<30)
		props = append(props, dict{"elements": float64(len(elems)), "material": fmt.Sprintf("m%d", mat), "section": fmt.Sprintf("s%d", mat)})
		s.elems = append(s.elems, e)
		elems = append(elems, indices(e...))
	})
	m.done()
	s.out["elemType"], s.out["nodes"], s.out["elements"], s.out["properties"] = s.typ, nodes, elems, props
	return len(s.e.list) == before
}

// index reads an index from 1.
func (s *sopy) index(c *object, key string, v any, count int) int {
	i, ok := toIndex(v)
	if !ok || i < 1 || i > count {
		c.fail(key, "%v does not exist (from 1 to %d)", v, count)
		return 0
	}
	return i - 1
}

func (s *sopy) node(c *object, key string) int { return s.index(c, key, c.get(key), len(s.nodes)) }

func (s *sopy) materials() {
	mats, secs := dict{}, dict{}
	plane := ""
	i := 0
	s.o.objects("Materials", func(c *object) {
		i++
		mat, sec := dict{}, dict{}
		copyTo := func(to dict, pairs ...string) {
			for k := 0; k < len(pairs); k += 2 {
				if v, ok := c.num(pairs[k]); ok {
					to[pairs[k+1]] = v
				}
			}
		}
		copyTo(mat, "Young", "E", "Poisson", "nu", "Density", "rho", "Thermal_Conductivity", "k", "Specific_Heat", "c", "Electrical_Conductivity", "sigma")
		copyTo(sec, "Area", "A", "Inertia", "Iz")
		b, ok1 := c.num("Width")
		h, ok2 := c.num("Height")
		if ok1 && ok2 { // as sopy_fem, they prevail over the area and the inertia
			sec["A"], sec["Iz"] = b*h, b*h*h*h/12
		}
		t, hasT := c.num("Thickness")
		p := c.oneOf("Plane_Type", "", "Plane_Stress", "Plane_Strain")
		if p != "" && plane != "" && p != plane {
			c.fail("Plane_Type", "must be the same in all the materials")
		}
		if p != "" {
			plane = p
		}
		if hasT && p != "Plane_Strain" { // sopy_fem takes a unit thickness in plane strain
			sec["t"] = t
		}
		mats[fmt.Sprintf("m%d", i)], secs[fmt.Sprintf("s%d", i)] = mat, sec
	})
	if plane != "" {
		s.out["planeType"] = strings.Replace(strings.ToLower(plane[:1])+plane[1:], "_", "", 1)
	}
	s.out["materials"], s.out["sections"] = mats, secs
}

// dofs are the names of the degrees of freedom of the element, and of its forces.
func (s *sopy) dofs() (dof, force []string) {
	switch s.typ {
	case "BAR02":
		return []string{"ux"}, []string{"fx"}
	case "FRAME2D":
		return []string{"ux", "uy", "rz"}, []string{"fx", "fy", "mz"}
	}
	return []string{"ux", "uy"}, []string{"fx", "fy"}
}

func (s *sopy) constraints() {
	names, _ := s.dofs()
	var supports, fields list
	s.o.objects("Constraints", func(c *object) {
		n := s.node(c, "Node")
		act, val := c.array("Activation"), c.array("Values")
		fix := dict{}
		for i, a := range act {
			on, ok := toNumber(a)
			if b, is := a.(bool); is {
				ok = true
				if b {
					on = 1
				}
			}
			if !ok {
				c.fail("Activation", "must be an array of 0 and 1")
				return
			}
			if on == 0 {
				continue
			}
			if i >= len(val) {
				c.fail("Values", "must have as many numbers as Activation")
				return
			}
			v, ok := toNumber(val[i])
			if !ok {
				c.fail("Values", "must be an array of numbers")
				return
			}
			switch {
			case s.problem == "thermal" && i == 0:
				fields = append(fields, dict{"nodes": float64(n), "T": v})
			case s.problem == "electrical" && i == 0:
				fields = append(fields, dict{"nodes": float64(n), "V": v})
			case s.problem == "structural" && i < len(names):
				fix[names[i]] = v
			default:
				c.fail("Activation", "has more values than degrees of freedom")
			}
		}
		if len(fix) > 0 {
			supports = append(supports, dict{"nodes": float64(n), "fix": fix})
		}
	})
	if supports != nil {
		s.out["supports"] = supports
	}
	if fields != nil {
		s.out[map[string]string{"thermal": "temperatures", "electrical": "voltages"}[s.problem]] = fields
	}
}

// nodalLoad adds the forces of a node; those that are zero are left out.
func (s *sopy) nodalLoad(c *object, key string, node int, values []float64, extra dict) {
	_, names := s.dofs()
	if s.problem != "structural" {
		names = []string{map[string]string{"thermal": "Q", "electrical": "I"}[s.problem]}
	}
	load := dict{"nodes": float64(node)}
	for i, v := range values {
		if v == 0 {
			continue
		}
		if i >= len(names) {
			c.fail(key, "has more values than degrees of freedom")
			return
		}
		load[names[i]] = v
	}
	if len(load) == 1 {
		return
	}
	maps.Copy(load, extra)
	s.loads = append(s.loads, load)
}

func (s *sopy) vector(c *object, key string) []float64 {
	v, ok := toVector(c.get(key))
	if !ok {
		c.fail(key, "must be an array of numbers")
	}
	return v
}

func (s *sopy) staticLoads() {
	if !s.o.has("Loads") {
		s.o.used["Loads"] = true
		return
	}
	l := newObject("Loads", s.o.get("Loads"), s.e)
	l.objects("Point_Loads", func(c *object) {
		s.nodalLoad(c, "Values", s.node(c, "Node"), s.vector(c, "Values"), nil)
	})
	l.objects("Line_Loads", func(c *object) {
		a, b := s.node(c, "Node_ini"), s.node(c, "Node_end")
		qx, qy := c.numOr("qx", 0), c.numOr("qy", 0)
		// Frames, and bars of the axial problem, know what happens inside them.
		if s.problem == "structural" && (s.typ == "FRAME2D" || s.typ == "BAR02") {
			for k, e := range s.elems {
				if len(e) == 2 && (e[0] == a && e[1] == b || e[0] == b && e[1] == a) {
					load := dict{"elements": float64(k), "qx": qx}
					if s.typ == "FRAME2D" {
						load["qy"] = qy
					}
					s.loads = append(s.loads, load)
					return
				}
			}
			if s.typ == "FRAME2D" {
				c.fail("Node_ini", "no element joins the nodes %d and %d", a+1, b+1)
				return
			}
		}
		// In the rest sopy_fem gives half of the load to each node.
		half := s.nodes[a].sub(s.nodes[b]).norm() / 2
		v := []float64{qx * half, qy * half}
		if s.typ == "BAR02" || s.problem != "structural" {
			v = v[:1]
		}
		s.nodalLoad(c, "qx", a, v, nil)
		s.nodalLoad(c, "qx", b, v, nil)
	})
	l.objects("Body_Loads", func(c *object) {
		k := s.index(c, "Elem", c.get("Elem"), len(s.elems))
		qx, qy := c.numOr("qx", 0), c.numOr("qy", 0)
		if s.problem != "structural" || s.typ == "FRAME2D" || s.typ == "BAR02" {
			c.fail("Elem", "body loads are for TRUSS02, TR03 and QU04")
			return
		}
		s.loads = append(s.loads, dict{"elements": float64(k), "bx": qx, "by": qy})
	})
	l.done()
}

func (s *sopy) masses() {
	if !s.o.has("Masses") {
		s.o.used["Masses"] = true
		return
	}
	var out list
	m := newObject("Masses", s.o.get("Masses"), s.e)
	m.objects("Lumped_Mass", func(c *object) {
		x := dict{"nodes": float64(s.node(c, "Node"))}
		t := s.vector(c, "Traslational_mass")
		for _, v := range t {
			if v != t[0] {
				c.fail("Traslational_mass", "must be the same in every direction")
			}
		}
		if len(t) > 0 {
			x["m"] = t[0]
		}
		if j, ok := c.num("Rotational_mass"); ok { // about z
			x["J"] = list{0.0, 0.0, j}
		}
		out = append(out, x)
	})
	m.objects("Line_Mass", func(c *object) {
		a, b := s.node(c, "Node_ini"), s.node(c, "Node_end")
		v, _ := c.num("Mass_per_Length")
		for k, e := range s.elems {
			if len(e) == 2 && (e[0] == a && e[1] == b || e[0] == b && e[1] == a) {
				out = append(out, dict{"elements": float64(k), "mPerLength": v})
				return
			}
		}
		c.fail("Node_ini", "no element joins the nodes %d and %d", a+1, b+1)
	})
	m.done()
	if s.typ != "FRAME2D" && s.typ != "TRUSS2D" {
		return // sopy_fem only takes them in frames and trusses
	}
	if out != nil && s.problem == "structural" {
		s.out["masses"] = out
	}
}

func (s *sopy) dynamics() {
	if !s.o.has("Dynamic_Analysis_Description") {
		s.o.fail("Dynamic_Analysis_Description", "is required")
		return
	}
	d := newObject("Dynamic_Analysis_Description", s.o.get("Dynamic_Analysis_Description"), s.e)
	modes := d.integer("Num_Modes", 1, 1, 1000)
	steps := d.integer("Num_increments", 2, 2, maxSteps+1)
	dt := positive(d, "DeltaT")
	an := dict{"type": "transient", "method": "modal", "modalIntegration": "newmark", "modes": float64(modes),
		"dt": dt, "steps": float64(steps - 1)} // its first increment is t = 0
	if v := d.numOr("Damping_ratio", 0); v != 0 {
		an["damping"] = dict{"ratio": v}
	}
	d.done()
	s.out["analysis"] = an
	// In its dynamic analyses only the harmonic loads act.
	s.loads = nil
	functions := dict{}
	if s.o.has("Dynamics_Loads") {
		l := newObject("Dynamics_Loads", s.o.get("Dynamics_Loads"), s.e)
		l.objects("Harmonic_Point_Loads", func(c *object) {
			n := s.node(c, "Node")
			f := positive(c, "Load_Frequency(Hz)")
			name := fmt.Sprintf("f%d", len(functions)+1)
			functions[name] = dict{"type": "harmonic", "frequency": f}
			s.nodalLoad(c, "Amplitudes", n, s.vector(c, "Amplitudes"), dict{"function": name})
		})
		l.done()
	}
	if len(functions) > 0 {
		s.out["functions"] = functions
	}
}

// history takes the evolutions that the model plots.
func (s *sopy) history() {
	if s.typ == "FRAME2D" {
		// One element per bar, as sopy_fem.
		an, _ := s.out["analysis"].(dict)
		if an == nil {
			an = dict{"type": "static"}
		}
		an["frameDivisions"] = 1.0
		s.out["analysis"] = an
	}
	post, _ := s.o.get("Postprocess").(dict)
	if post == nil || s.out["analysis"] == nil || s.out["analysis"].(dict)["type"] != "transient" {
		return
	}
	c := newObject("Postprocess", post, s.e)
	var h list
	names, _ := s.dofs()
	c.objects("Show_dynamics_evolution", func(c *object) {
		n := s.node(c, "Node")
		field := map[string]string{"Disp_x": "ux", "Disp_y": "uy"}[c.str("Result")]
		ok := false
		for _, x := range names {
			ok = ok || x == field
		}
		if !ok {
			c.fail("Result", "must be Disp_x or Disp_y, and exist in the element")
			return
		}
		h = append(h, dict{"nodes": float64(n), "fields": list{field}})
	})
	if h != nil {
		s.out["output"] = dict{"history": h}
	}
}
