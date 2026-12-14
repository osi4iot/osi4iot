package fem

import (
	"fmt"
	"math"
	"sort"
)

type elemKind int

const (
	kindBar elemKind = iota
	kindTruss
	kindFrame
	kindSolid
	kindShell
)

type elemType struct {
	name    string
	kind    elemKind
	nodes   int
	dim     int
	corners int // 2D continuum
	family  string
}

var elemTypes = map[string]*elemType{
	"BAR02":   {"BAR02", kindBar, 2, 2, 0, "BAR02"},
	"BAR03":   {"BAR03", kindBar, 3, 2, 0, "BAR03"},
	"TRUSS2D": {"TRUSS2D", kindTruss, 2, 2, 0, "2D bars"},
	"FRAME2D": {"FRAME2D", kindFrame, 2, 2, 0, "2D bars"},
	"TRUSS3D": {"TRUSS3D", kindTruss, 2, 3, 0, "3D structures"},
	"FRAME3D": {"FRAME3D", kindFrame, 2, 3, 0, "3D structures"},
	"SHELL3D": {"SHELL3D", kindShell, 3, 3, 3, "3D structures"},
	"TR03":    {"TR03", kindSolid, 3, 2, 3, "linear 2D continuum"},
	"QU04":    {"QU04", kindSolid, 4, 2, 4, "linear 2D continuum"},
	"TR06":    {"TR06", kindSolid, 6, 2, 3, "quadratic 2D continuum"},
	"QU08":    {"QU08", kindSolid, 8, 2, 4, "quadratic 2D continuum"},
	"QU09":    {"QU09", kindSolid, 9, 2, 4, "quadratic 2D continuum"},
	"TETRA4":  {"TETRA4", kindSolid, 4, 3, 0, "3D structures"},
	"TETRA10": {"TETRA10", kindSolid, 10, 3, 0, "3D structures"},
	"HEXA8":   {"HEXA8", kindSolid, 8, 3, 0, "3D structures"},
	"WEDGE6":  {"WEDGE6", kindSolid, 6, 3, 0, "3D structures"},
	"PYRA5":   {"PYRA5", kindSolid, 5, 3, 0, "3D structures"},
}

var typeAlias = map[string]string{"TRUSS02": "TRUSS2D", "FRAME02": "FRAME2D", "PENTA6": "WEDGE6", "PYRAMID5": "PYRA5"}

type vec3 [3]float64

func (a vec3) add(b vec3) vec3      { return vec3{a[0] + b[0], a[1] + b[1], a[2] + b[2]} }
func (a vec3) sub(b vec3) vec3      { return vec3{a[0] - b[0], a[1] - b[1], a[2] - b[2]} }
func (a vec3) scale(s float64) vec3 { return vec3{a[0] * s, a[1] * s, a[2] * s} }
func (a vec3) dot(b vec3) float64   { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }
func (a vec3) norm() float64        { return math.Sqrt(a.dot(a)) }
func (a vec3) cross(b vec3) vec3 {
	return vec3{a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]}
}

// Material has NaN in the properties that were not given.
type Material struct {
	E, Nu, G, Rho, Alpha, K, C, Sigma float64
	fy                                float64 // the yield strength (NaN: not given), for the plastic hinges (plastic.go)
	// orthotropic shells (shell_layers.go), 0 where not given: E is E1, Nu ν12 and G G12
	E2, G13, G23, Alpha2 float64
	Xt, Xc, Yt, Yc, S12  float64              // the strengths, for the Tsai–Wu index
	Fy2, Fs12            float64              // the yield strengths along 2 and in shear, for Hill's plasticity (shell_plastic.go)
	tables               map[string]tempTable // the properties that depend on the temperature (warm.go)
	ownG                 bool                 // G was given
}

// Section has NaN in the properties that were not given.
type Section struct {
	A, Iz, Iy, J, Hy, Hz, P, T float64
	Zy, Zz                     float64 // the plastic moduli, for bending about local y and z (plastic.go)
	// the shear areas along local y and z (Timoshenko, timoshenko.go): given, and those of the shape
	Avy, Avz, shapeAvy, shapeAvz float64
	round                        bool // a circle or a tube
	// the shape it was given with (rect, circle or tube) and its sizes, as in shape: the stresses in the section
	// (section_stresses.go)
	shape string
	dims  []float64
	// shells (shell_layers.go): the layers, the angle of an orthotropic material, the material of a layered one
	layers []layerSpec
	angle  float64
	mean   *Material
}

// RigidLinkMaterial is the material of the rigid arms and ties that join the parts of a model (FromScene): they are
// not drawn in the viewer, nor their forces.
const RigidLinkMaterial = "rigid_link"

// hidden: an element the viewer does not draw.
func (el *element) hidden() bool { return el.matName == RigidLinkMaterial }

type element struct {
	typ        *elemType
	nodes      []int
	mat        *Material
	base       *Material // with properties that depend on the temperature: the material as given (warm.go)
	sec        *Section
	matName    string
	secName    string
	orient     []float64
	offset     [2][]float64
	offLocal   bool
	divisions  int
	bar        *barGeometry // bars, trusses and frames
	shell      *shellGeometry
	loads      elementLoads
	conv       []convection
	cuts       []float64     // frames: ends of the sub-elements, as fractions
	releases   [2]endRelease // frames: the rotations released at each end (hinges.go)
	plastic    *plasticSpec  // frames: their plastic hinges (plastic.go)
	modesGiven bool          // incompatibleModes was given
	compatible bool          // HEXA8: without its incompatible modes (enhanced.go)
	j2spec     *j2Spec       // the continuum: its plasticity (j2.go)
	j2         *j2Law
	only       float64    // trusses: +1 tension only, −1 compression only (unilateral.go)
	gav        [2]float64 // frames: G times the shear area along local y and z (Timoshenko); 0: Euler–Bernoulli
	law        *shellLaw  // structural shells: the law through the thickness (shell_layers.go)
	slack      bool       // a truss with only that does not work now
}

// barGeometry is the axis of a bar: its ends (after the offsets) and local axes.
type barGeometry struct {
	a, b vec3
	axes [3]vec3
	arm  [2]vec3 // from each node to its end
	L    float64
}

func (g *barGeometry) toLocal(v vec3) vec3 {
	return vec3{g.axes[0].dot(v), g.axes[1].dot(v), g.axes[2].dot(v)}
}
func (g *barGeometry) toGlobal(v vec3) vec3 {
	return g.axes[0].scale(v[0]).add(g.axes[1].scale(v[1])).add(g.axes[2].scale(v[2]))
}

// barLoad is a load on the part [a, b] of a bar (as fractions), linear between
// q0 and q1, in local axes: three forces and three moments per unit length.
type barLoad struct {
	a, b   float64
	q0, q1 [6]float64
}

type pointLoad struct {
	at float64
	f  [6]float64 // local axes
}

type convection struct {
	h, tInf float64
	load    int // case of its tInf; its conductance acts always
}

type elementLoads struct {
	dist    []barLoad
	point   []pointLoad
	dT      [3]float64 // uniform, across local y, across local z
	body    vec3       // force per unit volume, gravity included
	spin    float64    // a body of revolution that turns: ρ·ω², its radial force per unit volume and radius
	qv      float64
	surface vec3 // shells: force per unit area, in local axes
	// shells: a pressure along +z local at each corner (a hydrostatic load), linear over the element
	corners [3]float64
}

type edgeLoad struct {
	edge
	q vec3
	p float64 // pressure
	// the pressure of a liquid at each node (towards the element, like p), linear along it; nil none
	pn   []float64
	flux float64
	conv *convection
}

type nodeConvection struct {
	node int
	area float64
	convection
}

type nodeMass struct {
	m float64
	J vec3
}

// Model is a validated model, ready to solve.
type Model struct {
	source    any // as it was given to Parse: its fingerprint (kept.go)
	Problem   string
	Dim       int
	Nodes     []vec3
	Analysis  string
	Stations  int
	planeType string
	spin      float64      // the speed of a body of revolution (rad/s), for its symbol in the viewer
	axisReach float64      // axisymmetric: the radius below which a node is on the axis
	axisHeld  map[int]bool // its nodes there, whose radial displacement is held without being asked
	elemType  string
	elems     []*element
	barAxis   vec3 // BAR02, BAR03: direction of their degree of freedom

	fixed        map[int]map[int]float64 // node → degree of freedom (0..5) → value; in the node's axes if it has them
	axes         map[int]mat3            // the local axes of the supports of a node (local_axes.go)
	supportAxes  map[int]bool            // whether the supports of a node are in local axes
	nodal        [][6]float64
	nodalQ       []float64 // heat or current
	edges        []edgeLoad
	dT           []float64
	nodeConv     []nodeConvection
	nodeMass     []nodeMass
	massLine     []float64 // extra mass per unit length of each element
	massPoint    [][]pointMass
	warnings     []string
	fixedBy      map[int]string           // time function of the temperature of a node
	thermal      *Model                   // thermomechanical: the thermal problem of the same mesh
	usual        map[string]UsualMaterial // the materials given by their name
	tRef         float64                  // the temperature without strains of a structural model (warm.go)
	heatContacts []*contactPair           // thermal: the contacts that heat goes through (thermal_contact.go)
	twoWay       bool                     // thermomechanical: the structure heats (thermomechanics.go), and the part of the
	plasticHeat  float64                  // plastic work that does
	heatSource   bool                     // thermal: the structure gives it heat (thermomechanics.go)
	coupled      bool                     // it is one of the two problems of a thermomechanical analysis
	dyn          dynamics
	cases        []loadCase   // the loads, grouped by time function and phase
	follows      []followLoad // the loads that turn with the structure (follower.go)
	warnedFollow bool
	current      int
	sel          *selector
	points       []PointLoad      // the concentrated loads, as they were given
	lineLoads    []segment        // where the distributed loads of the bars are
	springs      []nodeSpring     // elastic supports of the nodes
	lineJoints   []shellLineJoint // the nodes of the line hinges of shells (shell_hinges.go)
	// load cases and combinations (combinations.go)
	caseNames       map[string]bool
	unnamedLoad     []string // the paths of the loads without a case
	kinds           map[string]*caseKind
	combos          []combination
	showCombo       string
	baseCases       []loadCase   // the cases as read, while a combination is in the model
	baseFollows     []followLoad // the same for the follower loads
	reuse           *staticFactor
	superposed      bool               // its cases are solved one by one, for the viewer to add them up (viewer_superposition.go)
	plastic         bool               // plastic hinges of frames (plastic.go) or plasticity of the continuum (j2.go)
	uni             *unilateral        // one-way trusses, supports and springs (unilateral.go)
	surfaceSupports []*surfaceSupport  // the ground under surfaces (surface.go)
	contacts        []*contactPair     // pairs of surfaces in contact (contact.go)
	contactNL       bool               // contact by the penalty in the configuration now (contact_nl.go)
	cur             []vec3             // the positions of the nodes where contact is evaluated (nil: as given)
	shear           bool               // analysis.shearDeformation: Timoshenko frames (timoshenko.go)
	loadCount       int                // the entries of loads
	uniSupports     []uniSupport       // the one-way supports as read
	bilateral       map[[2]int]bool    // the degrees of freedom held both ways by a support
	lineHingesIn    []lineHinge        // the line hinges as given
	foundations     map[int]foundation // elastic ground under frames and shells
	mem             *membraneModel     // the membrane analysis (membrane_model.go)
	rad             []radSource        // radiation (radiation.go)
	zero            float64            // absolute zero on the scale of the temperatures
	sigma           float64            // the Stefan–Boltzmann constant
	geo             geoOptions         // geometry nonlinear (geometric.go)
	// the static path keeps its steps, for an animation in the viewer (path_animation.go): set by the export alone
	animatePath bool
}

type pointMass struct {
	at, m  float64
	inside bool // distributed with the shape functions, without an internal node
}

func (m *Model) bounds() (lo, hi vec3) {
	for i, p := range m.Nodes {
		for k := range p {
			if i == 0 || p[k] < lo[k] {
				lo[k] = p[k]
			}
			if i == 0 || p[k] > hi[k] {
				hi[k] = p[k]
			}
		}
	}
	return lo, hi
}

func (m *Model) structural() bool { return m.Problem == "structural" }

var dofNames = []string{"ux", "uy", "uz", "rx", "ry", "rz"}

// nodeDOFs tells the structural degrees of freedom each node has: those of the
// elements that reach it.
func (m *Model) nodeDOFs() [][6]bool {
	has := make([][6]bool, len(m.Nodes))
	for _, el := range m.elems {
		for _, n := range el.nodes {
			for _, d := range el.typ.dofs() {
				has[n][d] = true
			}
		}
	}
	return has
}

func (t *elemType) dofs() []int {
	switch {
	case t.kind == kindBar:
		return []int{0}
	case t.kind == kindFrame && t.dim == 2:
		return []int{0, 1, 5}
	case t.kind == kindFrame || t.kind == kindShell:
		return []int{0, 1, 2, 3, 4, 5}
	case t.dim == 2:
		return []int{0, 1}
	}
	return []int{0, 1, 2}
}

// ParseJSON reads and validates a model.
func ParseJSON(data []byte) (_ *Model, err error) {
	defer caught(&err, nil)
	v, err := decodeJSON(data)
	if err != nil {
		return nil, err
	}
	return Parse(v)
}

// Parse reads and validates a model already decoded from JSON. The error is a
// *ValidationError with every mistake found.
func Parse(v any) (_ *Model, err error) {
	defer caught(&err, nil)
	e := &errorList{}
	o := newObject("", v, e)
	if o.m == nil {
		return nil, &ValidationError{[]FieldError{{"model", "must be an object"}}}
	}
	if isSopy(o.m) {
		m, err := FromSopy(v)
		if err != nil {
			return nil, err
		}
		return Parse(m)
	}
	full, err := expandMesh(o.m)
	if err != nil {
		return nil, err
	}
	o.m = full
	if isMembraneModel(o.m) {
		m := parseMembrane(o)
		m.source = v
		return m, e.err()
	}
	if o.m["problem"] != "thermomechanical" {
		m := parseProblem(o, "")
		m.source = v
		return m, e.err()
	}
	// Two problems of the same mesh, each with its own loads and supports.
	m := parseProblem(o, "structural")
	if len(e.list) > 0 {
		return nil, e.err()
	}
	m.thermal = parseProblem(o, "thermal")
	m.source = v
	return m, e.err()
}

// parseProblem reads a model, or one of the two problems of a thermomechanical one.
func parseProblem(o *object, part string) *Model {
	e := o.e
	m := &Model{Stations: 10, fixed: map[int]map[int]float64{}, fixedBy: map[int]string{}, coupled: part != "", caseNames: map[string]bool{}}
	// The keys that no model has are told first: the rest of the reading may stop.
	for k := range o.m {
		if !modelKeys[k] && !o.used[k] {
			o.used[k] = true
			e.add(k, "unknown key")
		}
	}
	o.used["scene"] = true // FromScene's options: nothing to read
	m.readMesh(o)
	if m.coupled {
		m.Problem = part
		for _, k := range []string{"supports", "springs", "masses", "initial", "temperatures"} {
			o.used[k] = true
		}
	}
	if len(e.list) > 0 { // the rest needs the mesh
		return m
	}
	s := newSelector(m, readSets(o, "sets"), readSets(o, "elementSets"))
	m.sel = s
	divisions := m.readAnalysis(o)
	if m.coupled && !m.varies() {
		e.add("analysis.type", "a thermomechanical problem needs the analysis thermomechanical")
		return m
	}
	m.readProperties(o, s, divisions)
	if len(e.list) > 0 {
		return m
	}
	m.geometry(e)
	if len(e.list) > 0 {
		return m
	}
	m.readFunctions(o)
	m.readSupports(o, s)
	m.settleAxis(o.e)
	m.readSprings(o, s)
	if m.Problem == "thermal" {
		m.readHeatContacts(o, s)
	} else {
		m.readContacts(o, s)
	}
	m.readLineHinges(o, s)
	m.readMasses(o, s)
	m.readLoads(o, s)
	if m.coupled {
		o.used["loadCases"], o.used["combinations"] = true, true
	} else {
		m.readCombinations(o)
	}
	m.readDynamicsOfModel(o, s)
	m.checkShells()
	m.checkGeometry(e)
	o.done()
	if len(e.list) == 0 {
		m.checkTables(e)
		m.settleWarm(e)
		m.settleReleases(e)
		m.settlePlastic(e)
		m.settleJ2(e)
		m.checkHot(e)
		m.checkSurfaces(e)
		m.settleContacts(e)
		m.settleHeatContacts(e)
		m.settleUnilateral(e)
		m.settleShear(e)
		m.settleShells(e)
		m.checkSteps(e)
	}
	if len(e.list) == 0 {
		m.cut(e)
		if len(e.list) == 0 && !m.coupled {
			m.warnStructure()
			m.warnMaterials()
		}
	}
	return m
}

func readSets(o *object, key string) map[string]any {
	if !o.has(key) {
		o.used[key] = true
		return nil
	}
	m, ok := o.get(key).(map[string]any)
	if !ok {
		o.fail(key, "must be an object {name: selection}")
	}
	return m
}

func (m *Model) readMesh(o *object) {
	if v := o.integer("version", 1, 1, 1); v != 1 {
		return
	}
	m.Problem = o.oneOf("problem", "", "structural", "thermal", "electrical", "thermomechanical")
	if m.Problem == "" {
		o.fail("problem", "is required: structural, thermal, electrical or thermomechanical")
	}
	m.planeType = o.oneOf("planeType", "planeStress", "planeStress", "planeStrain", "axisymmetric")
	name := o.str("elemType")
	typ := lookupType(o, "elemType", name)
	if typ == nil {
		return
	}
	m.elemType = typ.name
	for i, v := range o.array("nodes") {
		p, ok := toVector(v)
		path := fmt.Sprintf("nodes[%d]", i)
		if !ok {
			o.e.add(path, "must be an array of finite numbers")
			continue
		}
		if i == 0 {
			m.Dim = len(p)
		}
		if len(p) != typ.dim || len(p) != m.Dim {
			o.e.add(path, "has %d coordinates; %s needs %d", len(p), typ.name, typ.dim)
			continue
		}
		var x vec3
		copy(x[:], p)
		m.Nodes = append(m.Nodes, x)
	}
	m.Dim = typ.dim
	if len(m.Nodes) == 0 {
		o.fail("nodes", "there are no nodes")
		return
	}
	for i, v := range o.array("elements") {
		path := fmt.Sprintf("elements[%d]", i)
		a, ok := toVector(v)
		if !ok {
			o.e.add(path, "must be an array of node indices")
			continue
		}
		el := &element{typ: typ, divisions: -1}
		seen := map[int]bool{}
		for _, x := range a {
			n := int(x)
			if float64(n) != x || n < 0 || n >= len(m.Nodes) {
				o.e.add(path, "node %g does not exist (%d nodes, from 0)", x, len(m.Nodes))
				continue
			}
			if seen[n] {
				o.e.add(path, "node %d is repeated", n)
			}
			seen[n] = true
			el.nodes = append(el.nodes, n)
		}
		m.elems = append(m.elems, el)
	}
	if len(m.elems) == 0 {
		o.fail("elements", "there are no elements")
	}
	n := len(m.Nodes)
	m.nodal = make([][6]float64, n)
	m.nodalQ = make([]float64, n)
	m.dT = make([]float64, n)
	m.nodeMass = make([]nodeMass, n)
	m.massLine = make([]float64, len(m.elems))
	m.massPoint = make([][]pointMass, len(m.elems))
}

func lookupType(o *object, key, name string) *elemType {
	if a, ok := typeAlias[name]; ok {
		name = a
	}
	t := elemTypes[name]
	if t == nil {
		names := []string{}
		for k := range elemTypes {
			names = append(names, k)
		}
		sort.Strings(names)
		o.fail(key, "%q is not an element type %v", name, names)
		return nil
	}
	return t
}

func (m *Model) readAnalysis(o *object) (divisions int) {
	divisions, m.Analysis, m.sigma, m.tRef = 4, "static", stefanBoltzmannSI, 20
	if !o.has("analysis") && m.Problem == "structural" {
		m.readSteps(newObject("analysis", map[string]any{}, o.e)) // the defaults of the steps, for the plastic hinges
	}
	if o.has("analysis") {
		a := newObject("analysis", o.get("analysis"), o.e)
		m.Analysis = a.oneOf("type", "static", "static", "modal", "harmonic", "transient", "thermalTransient", "thermomechanical", "buckling", "spectrum")
		// the constants of radiation, for the thermal problems
		for _, k := range []string{"absoluteZero", "stefanBoltzmann"} {
			if a.has(k) && !m.coupled && m.Problem != "thermal" {
				a.used[k] = true
				a.fail(k, "applies to thermal problems only")
			}
		}
		m.readGeometry(a)
		m.showCombo = a.str("combination")
		m.zero = a.numOr("absoluteZero", 0)
		m.tRef = 20
		if m.Problem == "structural" && !m.coupled {
			m.tRef = a.numOr("Tref", 20)
		}
		if a.has("stefanBoltzmann") {
			m.sigma = positive(a, "stefanBoltzmann")
		}
		divisions = a.integer("frameDivisions", 4, 1, 1000)
		m.dyn.lumped = a.oneOf("mass", "consistent", "consistent", "lumped") == "lumped"
		if a.has("shearDeformation") {
			a.used["shearDeformation"] = true
			m.shear, _ = a.get("shearDeformation").(bool)
			if _, ok := a.get("shearDeformation").(bool); !ok {
				a.fail("shearDeformation", "must be true or false")
			}
		}
		m.readDynamics(a)
	}
	if o.has("output") {
		out := newObject("output", o.get("output"), o.e)
		m.Stations = out.integer("stations", 10, 10, 1000)
		m.dyn.output = out // read when the selections can be resolved
	}
	return divisions
}

func (m *Model) readProperties(o *object, s *selector, divisions int) {
	mats, secs := map[string]*Material{}, map[string]*Section{}
	var oneMat, oneSec string
	given := readSets(o, "materials")
	described := map[string]any{}
	for name, v := range given {
		usual, is := v.(string)
		if !is {
			described[name] = v
		} else if mat := m.namedMaterial(o, "materials."+name, name, usual); mat != nil {
			mats[name], oneMat = mat, name
		}
	}
	eachNamed(&object{path: o.path, m: map[string]any{"materials": described}, used: map[string]bool{}, e: o.e}, "materials", func(name string, c *object) {
		mats[name], oneMat = readMaterial(c), name
	})
	eachNamed(o, "sections", func(name string, c *object) {
		secs[name], oneSec = readSection(c), name
	})
	resolveLayers(o, mats, secs)
	for _, el := range m.elems {
		if len(mats) == 1 {
			el.matName = oneMat
		}
		if len(secs) == 1 {
			el.secName = oneSec
		}
	}
	family := elemTypes[m.elemType].family
	o.objects("properties", func(c *object) {
		sel := s.elements(c, "elements")
		mat, sec := c.str("material"), c.str("section")
		if mat != "" && mats[mat] == nil {
			c.fail("material", "there is no material %q", mat)
		}
		if sec != "" && secs[sec] == nil {
			c.fail("section", "there is no section %q", sec)
		}
		var typ *elemType
		if name := c.str("elemType"); name != "" {
			if typ = lookupType(c, "elemType", name); typ != nil && typ.family != family {
				c.fail("elemType", "%s cannot be mixed with %s", typ.name, m.elemType)
			}
		}
		orient := c.vector("orientation", 3)
		offset, hasOffset := readOffset(c, m.Dim)
		offLocal := c.oneOf("offsetAxes", "global", "global", "local") == "local"
		div := c.integer("divisions", -1, 1, 1000)
		releases, hasReleases := m.readReleases(c)
		plastic, hasPlastic := m.readPlastic(c)
		j2, hasJ2 := m.readPlasticity(c)
		only, hasOnly := readOnly(c)
		compatible, hasModes := readIncompatible(c)
		for _, k := range sel {
			if hasOnly {
				m.elems[k].only = only
			}
			if hasModes {
				m.elems[k].compatible, m.elems[k].modesGiven = compatible, true
			}
			if hasReleases {
				m.elems[k].releases = releases
			}
			if hasPlastic {
				m.elems[k].plastic = plastic
			}
			if hasJ2 {
				m.elems[k].j2spec = j2
			}
			el := m.elems[k]
			if mat != "" {
				el.matName = mat
			}
			if sec != "" {
				el.secName = sec
			}
			if typ != nil {
				el.typ = typ
			}
			if orient != nil {
				el.orient = orient
			}
			if hasOffset {
				el.offset, el.offLocal = offset, offLocal
			}
			if div > 0 {
				el.divisions = div
			}
		}
	})
	shell := map[int]bool{}
	for _, el := range m.elems {
		if el.typ.kind == kindShell {
			for _, n := range el.nodes {
				shell[n] = true
			}
		}
	}
	for k, el := range m.elems {
		path := fmt.Sprintf("elements[%d]", k)
		if len(el.nodes) != el.typ.nodes {
			o.e.add(path, "%s has %d nodes, not %d", el.typ.name, el.typ.nodes, len(el.nodes))
		}
		if el.divisions < 0 {
			el.divisions = divisions
			// The internal nodes are not joined to the shell that the bar stiffens.
			if el.typ.kind == kindFrame && len(el.nodes) == 2 && shell[el.nodes[0]] && shell[el.nodes[1]] {
				el.divisions = 1
			}
		}
		el.sec = secs[el.secName]
		if el.mat = mats[el.matName]; el.mat == nil && el.sec != nil && el.sec.mean != nil {
			el.mat = el.sec.mean
		}
		if el.mat == nil {
			o.e.add(path, "has no material (see properties)")
			continue
		}
		if el.sec == nil {
			if el.typ.kind != kindSolid {
				o.e.add(path, "%s needs a section (see properties)", el.typ.name)
				continue
			}
			nan := math.NaN()
			el.sec = &Section{A: nan, Iz: nan, Iy: nan, J: nan, Hy: nan, Hz: nan, P: nan, T: nan}
		}
		if el.typ.kind == kindSolid && (math.IsNaN(el.sec.T) || m.axisymmetric()) { // (a body of revolution has no thickness)
			c := *el.sec
			c.T = 1
			el.sec = &c
		}
		m.checkProperties(o.e, path, el)
	}
}

func (m *Model) checkProperties(e *errorList, path string, el *element) {
	need := func(v float64, what, name string) {
		if math.IsNaN(v) {
			e.add(path, "the %s needs %s", what, name)
		}
	}
	mat, sec := "material "+el.matName, "section "+el.secName
	line := el.typ.kind != kindSolid && el.typ.kind != kindShell
	if el.typ.kind == kindShell {
		need(el.sec.T, sec, "t")
	}
	m.checkOrtho(e, path, el)
	if line {
		need(el.sec.A, sec, "A")
	}
	switch m.Problem {
	case "structural":
		need(el.mat.E, mat, "E")
		if m.coupled {
			need(el.mat.Alpha, mat, "alpha")
		}
		if el.typ.kind == kindFrame {
			need(el.sec.Iz, sec, "Iz")
			if el.typ.dim == 3 {
				need(el.sec.Iy, sec, "Iy")
				need(el.sec.J, sec, "J")
				if !math.IsNaN(el.mat.E) {
					need(el.mat.G, mat, "G")
				}
			}
		}
	case "thermal":
		need(el.mat.K, mat, "k")
		if m.Analysis == "thermalTransient" {
			need(el.mat.Rho, mat, "rho")
			need(el.mat.C, mat, "c")
		}
	case "electrical":
		need(el.mat.Sigma, mat, "sigma")
		if el.typ.kind != kindBar {
			e.add(path, "%s has no electrical problem (only BAR02 and BAR03)", el.typ.name)
		}
	}
	if el.offset[0] != nil && el.typ.kind != kindFrame {
		e.add(path, "%s takes no offset", el.typ.name)
	}
	if el.orient != nil && el.typ.name != "FRAME3D" && el.typ.kind != kindShell {
		e.add(path, "%s takes no orientation", el.typ.name)
	}
}

func readOffset(c *object, dim int) (out [2][]float64, ok bool) {
	if !c.has("offset") {
		c.used["offset"] = true
		return out, false
	}
	if _, isMap := c.get("offset").(map[string]any); isMap {
		p := newObject(c.at("offset"), c.get("offset"), c.e)
		out[0], out[1] = p.vector("start", dim), p.vector("end", dim)
		p.done()
		for i := range out {
			if out[i] == nil {
				out[i] = make([]float64, dim)
			}
		}
		return out, true
	}
	v := c.vector("offset", dim)
	return [2][]float64{v, v}, v != nil
}

func eachNamed(o *object, key string, f func(string, *object)) {
	set := readSets(o, key)
	names := []string{}
	for k := range set {
		names = append(names, k)
	}
	sort.Strings(names)
	for _, k := range names {
		c := newObject(key+"."+k, set[k], o.e)
		if c.m != nil {
			f(k, c)
			c.done()
		}
	}
}

// positive reads a property that must be greater than zero (NaN if missing).
func positive(c *object, key string) float64 {
	v, ok := c.num(key)
	if !ok {
		return math.NaN()
	}
	if v <= 0 {
		c.fail(key, "must be greater than 0")
	}
	return v
}

func readMaterial(c *object) *Material {
	tables := readWarm(c)
	c = untabled(c, tables)
	mat := &Material{tables: tables, ownG: c.has("G"), E: positive(c, "E"), Nu: c.numOr("nu", 0.3), G: positive(c, "G"), Rho: positive(c, "rho"),
		Alpha: c.numOr("alpha", math.NaN()), K: positive(c, "k"), C: positive(c, "c"), Sigma: positive(c, "sigma"), fy: positive(c, "fy")}
	zero := func(key string) float64 {
		if v := positive(c, key); v > 0 {
			return v
		}
		return 0
	}
	mat.E2, mat.G13, mat.G23, mat.Alpha2 = zero("E2"), zero("G13"), zero("G23"), zero("alpha2")
	mat.Xt, mat.Xc, mat.Yt, mat.Yc, mat.S12 = zero("Xt"), zero("Xc"), zero("Yt"), zero("Yc"), zero("S12")
	mat.Fy2, mat.Fs12 = zero("fy2"), zero("fs12")
	if mat.isOrtho() {
		if math.IsNaN(mat.G) {
			c.fail("G", "an orthotropic material (E2) needs G, its G12")
		}
		if mat.Nu < 0 {
			c.fail("nu", "of an orthotropic material (ν12) must not be negative")
		}
	} else {
		for _, k := range []string{"G13", "G23", "alpha2", "fy2", "fs12"} {
			if c.has(k) {
				c.fail(k, "applies to an orthotropic material (with E2)")
			}
		}
		if mat.Nu <= -1 || mat.Nu >= 0.5 {
			c.fail("nu", "must be between -1 and 0.5")
		}
	}
	if math.IsNaN(mat.G) {
		mat.G = mat.E / (2 * (1 + mat.Nu))
	}
	return mat
}

func readSection(c *object) *Section {
	s := &Section{A: positive(c, "A"), Iz: positive(c, "Iz"), Iy: positive(c, "Iy"), J: positive(c, "J"),
		Hy: positive(c, "hy"), Hz: positive(c, "hz"), P: positive(c, "P"), T: positive(c, "t"), Zy: positive(c, "Zy"), Zz: positive(c, "Zz"),
		Avy: positive(c, "Avy"), Avz: positive(c, "Avz")}
	readLayers(c, s)
	if c.has("I") {
		if c.has("Iz") {
			c.fail("I", "is the same as Iz: give only one")
		}
		s.Iz = positive(c, "I")
	}
	if !c.has("shape") {
		return s
	}
	var f Section
	sh := newObject(c.at("shape"), c.get("shape"), c.e)
	switch {
	case sh.has("rect"):
		v := sh.vector("rect", 2)
		if v == nil || v[0] <= 0 || v[1] <= 0 {
			sh.fail("rect", "must be [width (local z), height (local y)], greater than 0")
			break
		}
		b, h := v[0], v[1]
		lo, hi := math.Min(b, h), math.Max(b, h)
		// Saint-Venant torsion of a rectangle: the series converges very fast.
		sum := 0.0
		for n := 1; n <= 19; n += 2 {
			k := float64(n)
			sum += math.Tanh(k*math.Pi*hi/(2*lo)) / math.Pow(k, 5)
		}
		j := hi * lo * lo * lo * (1.0/3 - 64*lo/(math.Pow(math.Pi, 5)*hi)*sum)
		f = Section{A: b * h, Iz: b * h * h * h / 12, Iy: h * b * b * b / 12, J: j, Hy: h, Hz: b, P: 2 * (b + h), Zz: b * h * h / 4, Zy: h * b * b / 4}
		s.shape, s.dims = "rect", []float64{b, h}
		s.shapeAvy, s.shapeAvz = 5*b*h/6, 5*b*h/6
	case sh.has("circle"):
		s.round = true
		d := positive(sh, "circle")
		i := math.Pi * math.Pow(d, 4) / 64
		f = Section{A: math.Pi * d * d / 4, Iz: i, Iy: i, J: 2 * i, Hy: d, Hz: d, P: math.Pi * d, Zy: d * d * d / 6, Zz: d * d * d / 6}
		s.shape, s.dims = "circle", []float64{d}
		s.shapeAvy, s.shapeAvz = 0.9*f.A, 0.9*f.A
	case sh.has("tube"):
		s.round = true
		v := sh.vector("tube", 2)
		if v == nil || v[0] <= 0 || v[1] <= 0 || 2*v[1] >= v[0] {
			sh.fail("tube", "must be [diameter, thickness], with a thickness smaller than the radius")
			break
		}
		d, in := v[0], v[0]-2*v[1]
		i := math.Pi * (math.Pow(d, 4) - math.Pow(in, 4)) / 64
		z := (d*d*d - in*in*in) / 6
		f = Section{A: math.Pi * (d*d - in*in) / 4, Iz: i, Iy: i, J: 2 * i, Hy: d, Hz: d, P: math.Pi * d, Zy: z, Zz: z}
		s.shape, s.dims = "tube", []float64{d, v[1]}
		s.shapeAvy, s.shapeAvz = 0.5*f.A, 0.5*f.A
	default:
		sh.e.add(sh.path, "must be {rect: [b, h]}, {circle: d} or {tube: [d, t]}")
	}
	sh.done()
	for _, x := range []struct{ to, from *float64 }{{&s.A, &f.A}, {&s.Iz, &f.Iz}, {&s.Iy, &f.Iy}, {&s.J, &f.J},
		{&s.Hy, &f.Hy}, {&s.Hz, &f.Hz}, {&s.P, &f.P}, {&s.Zy, &f.Zy}, {&s.Zz, &f.Zz}} {
		if math.IsNaN(*x.to) && *x.from > 0 {
			*x.to = *x.from
		}
	}
	return s
}

// geometry computes the axes of the bars and checks the shape of the elements.
func (m *Model) geometry(e *errorList) {
	for k, el := range m.elems {
		path := fmt.Sprintf("elements[%d]", k)
		if el.typ.kind == kindSolid {
			check := checkJacobian
			if el.typ.dim == 3 {
				check = checkSolid3
			}
			if msg := check(m, el); msg != "" {
				e.add(path, "%s", msg)
			}
			continue
		}
		if el.typ.kind == kindShell {
			g, msg := newShellGeometry(m, el)
			if msg != "" {
				e.add(path, "%s", msg)
			}
			el.shell = g
			continue
		}
		g, msg := newBarGeometry(m, el)
		if msg != "" {
			e.add(path, "%s", msg)
			continue
		}
		el.bar = g
		if el.typ.kind != kindBar {
			continue
		}
		if k == 0 || m.barAxis == (vec3{}) {
			m.barAxis = g.axes[0]
		}
		// The thermal and electrical bars may form any network.
		if m.structural() {
			off := m.Nodes[el.nodes[0]].sub(m.Nodes[m.elems[0].nodes[0]])
			if g.axes[0].cross(m.barAxis).norm() > 1e-6 || off.cross(m.barAxis).norm() > 1e-6*(g.L+off.norm()) {
				e.add(path, "the nodes of structural bars must be collinear (use TRUSS2D)")
			}
		}
		if el.typ.nodes == 3 {
			mid := m.Nodes[el.nodes[2]].sub(g.a)
			x := mid.dot(g.axes[0]) / g.L
			if mid.cross(g.axes[0]).norm() > 1e-6*g.L || x <= 0.25 || x >= 0.75 {
				e.add(path, "the middle node of BAR03 must be on the bar, in its central half")
			}
		}
	}
	has := m.nodeDOFs()
	for i, h := range has {
		if h == ([6]bool{}) {
			e.add(fmt.Sprintf("nodes[%d]", i), "belongs to no element")
		}
	}
}

func newBarGeometry(m *Model, el *element) (*barGeometry, string) {
	g := &barGeometry{a: m.Nodes[el.nodes[0]], b: m.Nodes[el.nodes[1]]}
	axes := func() string {
		d := g.b.sub(g.a)
		if g.L = d.norm(); g.L == 0 {
			return "has zero length"
		}
		x := d.scale(1 / g.L)
		ref := vec3{0, 0, 1}
		if m.Dim == 2 {
			ref = vec3{-x[1], x[0], 0}
		} else if el.orient != nil {
			copy(ref[:], el.orient)
		} else if math.Hypot(x[0], x[1]) < 1e-6 {
			ref = vec3{1, 0, 0}
		}
		y := ref.sub(x.scale(ref.dot(x)))
		if ref.norm() == 0 || y.norm() < 1e-6*ref.norm() {
			return "its orientation is parallel to the bar"
		}
		y = y.scale(1 / y.norm())
		g.axes = [3]vec3{x, y, x.cross(y)}
		return ""
	}
	if el.offset[0] == nil || !m.structural() {
		return g, axes()
	}
	if el.offLocal {
		if msg := axes(); msg != "" {
			return g, msg
		}
	}
	for i := range g.arm {
		copy(g.arm[i][:], el.offset[i])
		if el.offLocal {
			g.arm[i] = g.toGlobal(g.arm[i])
		}
	}
	g.a, g.b = g.a.add(g.arm[0]), g.b.add(g.arm[1])
	return g, axes()
}

var modelKeys = map[string]bool{"version": true, "problem": true, "elemType": true, "planeType": true, "nodes": true, "elements": true,
	"materials": true, "sections": true, "properties": true, "sets": true, "elementSets": true, "supports": true, "springs": true, "contacts": true, "lineHinges": true, "loadCases": true, "combinations": true, "temperatures": true,
	"voltages": true, "loads": true, "masses": true, "initial": true, "functions": true, "analysis": true, "output": true,
	// the options of FromScene that built it (§13)
	"scene": true}
