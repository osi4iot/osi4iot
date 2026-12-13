package fem

import (
	"math"
	"sort"
	"strings"
)

// loadCase is the part of the loads that shares a time function and a phase.
type loadCase struct {
	name     string // the load case the loads name ("" none; combinations.go)
	function string
	phase    float64 // degrees
	fixed    bool    // the loads that a buckling analysis does not multiply
	nodal    [][6]float64
	nodalQ   []float64
	dT       []float64
	edges    []edgeLoad
	nodeConv []nodeConvection
	elems    []elementLoads
}

// useCase saves the loads of the current case and loads those of another.
func (m *Model) useCase(i int) {
	if i == m.current {
		return
	}
	m.saveCase()
	m.loadCase(i)
}

func (m *Model) saveCase() {
	c := &m.cases[m.current]
	c.nodal, c.nodalQ, c.dT, c.edges, c.nodeConv = m.nodal, m.nodalQ, m.dT, m.edges, m.nodeConv
	c.elems = make([]elementLoads, len(m.elems))
	for k, el := range m.elems {
		c.elems[k] = el.loads
	}
}

func (m *Model) loadCase(i int) {
	c := &m.cases[i]
	m.current = i
	m.nodal, m.nodalQ, m.dT, m.edges, m.nodeConv = c.nodal, c.nodalQ, c.dT, c.edges, c.nodeConv
	for k, el := range m.elems {
		el.loads = c.elems[k]
	}
}

func (m *Model) caseOf(c *object) int {
	if len(m.cases) == 0 {
		m.cases = []loadCase{{}}
	}
	named := m.readCase(c)
	var name string
	var phase float64
	if m.varies() {
		if name = c.str("function"); name != "" && m.dyn.functions[name] == nil {
			c.fail("function", "there is no function %q", name)
		}
	}
	if m.Analysis == "harmonic" {
		phase = c.numOr("phase", 0)
	}
	fixed := false
	if c.has("fixed") {
		b, ok := c.get("fixed").(bool)
		switch {
		case !ok:
			c.fail("fixed", "must be true or false")
		case m.Analysis != "buckling" && m.Analysis != "static":
			c.fail("fixed", fixedLoadsApply)
		default:
			fixed = b
		}
	}
	for _, k := range []string{"function", "phase"} {
		if c.has(k) && !c.used[k] {
			c.used[k] = true
			c.fail(k, "does not apply to a %s analysis", m.Analysis)
		}
	}
	for i := range m.cases {
		if m.cases[i].function == name && m.cases[i].phase == phase && m.cases[i].fixed == fixed && m.cases[i].name == named {
			return i
		}
	}
	n := len(m.Nodes)
	m.cases = append(m.cases, loadCase{name: named, function: name, phase: phase, fixed: fixed, nodal: make([][6]float64, n), nodalQ: make([]float64, n),
		dT: make([]float64, n), elems: make([]elementLoads, len(m.elems))})
	return len(m.cases) - 1
}

// cut fixes the ends of the sub-elements of the frames: their divisions, and
// where the loads of any case, or the masses, start, end or act.
func (m *Model) cut(e *errorList) {
	if len(m.cases) == 0 {
		m.cases = []loadCase{{}}
	}
	m.saveCase()
	total := 0
	for k, el := range m.elems {
		if el.typ.kind != kindFrame {
			continue
		}
		if total += el.divisions; total > 1_000_000 {
			e.add("elements", "there are too many divisions (more than 1000000)")
			return
		}
		at := []float64{}
		for i := 0; i <= el.divisions; i++ {
			at = append(at, float64(i)/float64(el.divisions))
		}
		for _, c := range m.cases {
			for _, p := range c.elems[k].point {
				at = append(at, p.at)
			}
			for _, d := range c.elems[k].dist {
				at = append(at, d.a, d.b)
			}
		}
		for _, p := range m.massPoint[k] {
			if !p.inside {
				at = append(at, p.at)
			}
		}
		if el.plastic != nil {
			at = append(at, el.plastic.at...)
		}
		sort.Float64s(at)
		cuts := at[:1]
		for _, x := range at[1:] {
			if x-cuts[len(cuts)-1] > 1e-9 {
				cuts = append(cuts, x)
			}
		}
		cuts[len(cuts)-1] = 1
		el.cuts = cuts
	}
}

// timeFunction is f(t).
type timeFunction struct {
	kind  string
	t, v  []float64
	dt    float64
	after *float64
	freq  float64
	phase float64
	t0    float64
	t1    float64
}

func (f *timeFunction) at(t float64) float64 {
	if f == nil {
		return 1
	}
	switch f.kind {
	case "harmonic":
		return math.Sin(2*math.Pi*f.freq*t + f.phase*math.Pi/180)
	case "step":
		if t >= f.t0 {
			return 1
		}
		return 0
	case "ramp":
		return math.Min(1, math.Max(0, (t-f.t0)/(f.t1-f.t0)))
	}
	last := len(f.v) - 1
	var i int
	var x float64
	if f.dt > 0 {
		x = t / f.dt
		// The steps of the analysis usually fall on the points of the table.
		if r := math.Round(x); math.Abs(x-r) < 1e-9*math.Max(1, r) {
			x = r
		}
		if x >= float64(last) {
			return f.end(x > float64(last))
		}
		i = int(x)
		x -= float64(i)
	} else {
		if t < f.t[0] {
			return 0
		}
		if t >= f.t[last] {
			return f.end(t > f.t[last]+1e-9*math.Abs(f.t[last]))
		}
		i = sort.SearchFloat64s(f.t, t)
		if f.t[i] > t {
			i--
		}
		x = (t - f.t[i]) / (f.t[i+1] - f.t[i])
	}
	return f.v[i] + x*(f.v[i+1]-f.v[i])
}

func (f *timeFunction) end(after bool) float64 {
	if after && f.after != nil {
		return *f.after
	}
	return f.v[len(f.v)-1]
}

// spacing is the time scale that the steps should resolve (0: none).
func (f *timeFunction) spacing() float64 {
	switch {
	case f.kind == "harmonic":
		return 1 / f.freq / 10
	case f.kind != "table":
		return 0
	case f.dt > 0:
		return f.dt
	}
	s := math.Inf(1)
	for i := 1; i < len(f.t); i++ {
		s = math.Min(s, f.t[i]-f.t[i-1])
	}
	return s
}

type dampingSpec struct {
	ratio    float64
	ratios   []float64
	rayleigh *Rayleigh
	f1, f2   float64
	x1, x2   float64
	kind     string // "", "ratio", "ratios", "rayleigh", "frequencies"
}

// Rayleigh damping: C = alpha·M + beta·K.
type Rayleigh struct {
	Alpha float64 `json:"alpha"`
	Beta  float64 `json:"beta"`
}

type baseSpec struct {
	dir      vec3
	function string
	scale    float64
	phase    float64
}

type historySpec struct {
	nodes, elems []int
	field        string
	at           float64
}

type dynamics struct {
	lumped      bool
	modes       int
	method      string
	motion      string // the explicit method: the function of the prescribed displacements (explicit.go)
	modalNM     bool   // modal superposition integrated with Newmark
	residual    bool   // modal superposition: the static correction is wanted (viewer_superposition.go)
	gamma, beta float64
	dt          float64
	steps       int
	frequencies []float64
	damping     dampingSpec
	base        *baseSpec
	spectrum    *spectrumSpec // the response spectrum analysis (spectrum.go)
	theta, tRef float64
	t0          any // initial temperatures, read with the selections
	temp0       []float64
	quasiStatic bool
	fromStatic  bool
	u0, v0      map[int]float64 // by degree of freedom
	functions   map[string]*timeFunction
	output      *object
	every       int
	history     []historySpec
	fields      string
	times       []float64
	absolute    bool
}

const maxSteps = 20000

func (m *Model) readDynamics(a *object) {
	d := &m.dyn
	d.gamma, d.beta, d.method = 0.5, 0.25, "direct"
	defer a.done()
	switch m.Analysis {
	case "static":
		return
	case "thermalTransient", "thermomechanical":
		m.readThermalAnalysis(a)
		return
	}
	if !m.structural() {
		a.fail("type", "%s needs a structural problem", m.Analysis)
	}
	if a.has("modes") {
		d.modes = a.integer("modes", 0, 1, 1000)
	}
	if m.Analysis == "spectrum" {
		m.readSpectrum(a)
		return
	}
	if m.Analysis == "modal" || m.Analysis == "buckling" {
		if d.modes == 0 {
			d.modes = 6
			if m.Analysis == "buckling" {
				d.modes = 4
			}
		}
		return
	}
	def := "direct"
	if m.Analysis == "harmonic" {
		def = "modal"
	}
	if m.Analysis == "transient" {
		d.method = a.oneOf("method", def, "direct", "modal", "explicit")
	} else {
		d.method = a.oneOf("method", def, "direct", "modal")
	}
	if d.method == "explicit" {
		if !m.geo.on {
			a.fail("method", "the explicit method is for geometry nonlinear (analysis.geometry)")
		}
		d.motion = a.str("motion")
	}
	if d.method == "modal" && d.modes == 0 {
		a.fail("modes", "is required by modal superposition")
	}
	readDamping(a, d)
	m.readBase(a)
	if m.Analysis == "harmonic" {
		readFrequencies(a, d)
		return
	}
	d.dt = positive(a, "dt")
	if math.IsNaN(d.dt) {
		a.fail("dt", "is required")
	}
	if d.steps = a.integer("steps", 0, 1, maxSteps); d.steps == 0 {
		a.fail("steps", "is required (from 1 to %d)", maxSteps)
	}
	readNewmark(a, d)
	if d.method == "modal" {
		d.modalNM = a.oneOf("modalIntegration", "duhamel", "duhamel", "newmark") == "newmark"
	}
	if a.has("initial") {
		d.fromStatic = a.oneOf("initial", "rest", "rest", "static") == "static"
	}
}

func readNewmark(a *object, d *dynamics) {
	if a.has("newmark") {
		n := newObject(a.at("newmark"), a.get("newmark"), a.e)
		d.gamma, d.beta = n.numOr("gamma", 0.5), n.numOr("beta", 0.25)
		if d.gamma < 0.5 {
			n.fail("gamma", "below 1/2 the integration is unstable for any dt")
		}
		if d.beta < 0 {
			n.fail("beta", "must not be negative")
		}
		n.done()
	}
}

func readFrequencies(a *object, d *dynamics) {
	if !a.has("frequencies") {
		a.fail("frequencies", "is required")
		return
	}
	if v, ok := toVector(a.get("frequencies")); ok {
		d.frequencies = v
	} else {
		f := newObject(a.at("frequencies"), a.get("frequencies"), a.e)
		from, to := f.numOr("from", 0), f.numOr("to", 0)
		n := f.integer("steps", 100, 1, maxSteps)
		log := f.oneOf("scale", "linear", "linear", "log") == "log"
		if !(to > from) || log && from <= 0 {
			f.e.add(f.path, "needs from < to (and from > 0 in logarithmic scale)")
		}
		f.done()
		for i := 0; i <= n; i++ {
			x := float64(i) / float64(n)
			if log {
				d.frequencies = append(d.frequencies, from*math.Pow(to/from, x))
			} else {
				d.frequencies = append(d.frequencies, from+(to-from)*x)
			}
		}
	}
	if len(d.frequencies) == 0 || len(d.frequencies) > maxSteps+1 {
		a.fail("frequencies", "must be between 1 and %d", maxSteps)
	}
	for _, f := range d.frequencies {
		if f < 0 {
			a.fail("frequencies", "must not be negative")
			break
		}
	}
}

func readDamping(a *object, d *dynamics) {
	if !a.has("damping") {
		return
	}
	p := newObject(a.at("damping"), a.get("damping"), a.e)
	defer p.done()
	s := &d.damping
	notNegative := func(o *object, key string, v float64) {
		if v < 0 {
			o.fail(key, "must not be negative")
		}
	}
	switch {
	case p.has("ratio"):
		s.kind = "ratio"
		s.ratio, _ = p.num("ratio")
		notNegative(p, "ratio", s.ratio)
		s.f1, s.f2 = p.numOr("f1", 0), p.numOr("f2", 0)
		if (s.f1 != 0 || s.f2 != 0) && !(s.f1 > 0 && s.f2 > s.f1) {
			p.fail("f1", "f1 and f2 must be 0 < f1 < f2")
		}
	case p.has("ratios"):
		s.kind = "ratios"
		v, ok := toVector(p.get("ratios"))
		if !ok || len(v) == 0 {
			p.fail("ratios", "must be an array of numbers")
		}
		for _, x := range v {
			notNegative(p, "ratios", x)
		}
		s.ratios = v
		if d.method == "direct" {
			p.fail("ratios", "needs modal superposition (method: modal)")
		}
	case p.has("rayleigh"):
		r := newObject(p.at("rayleigh"), p.get("rayleigh"), p.e)
		if r.has("f1") || r.has("f2") {
			f1, f2 := r.numOr("f1", 0), r.numOr("f2", 0)
			x1, x2 := r.numOr("xi1", 0), r.numOr("xi2", 0)
			if !(f1 > 0 && f2 > f1) {
				r.fail("f1", "f1 and f2 must be 0 < f1 < f2")
			}
			notNegative(r, "xi1", x1)
			notNegative(r, "xi2", x2)
			s.kind, s.f1, s.f2, s.x1, s.x2 = "frequencies", f1, f2, x1, x2
		} else {
			s.kind = "rayleigh"
			s.rayleigh = &Rayleigh{r.numOr("alpha", 0), r.numOr("beta", 0)}
			notNegative(r, "alpha", s.rayleigh.Alpha)
			notNegative(r, "beta", s.rayleigh.Beta)
		}
		r.done()
	default:
		p.e.add(p.path, "must have ratio, ratios or rayleigh")
	}
}

// rayleighFrom fits α and β to the ratios at two frequencies (Hz).
func rayleighFrom(f1, x1, f2, x2 float64) *Rayleigh {
	a, b := 2*math.Pi*f1, 2*math.Pi*f2
	return &Rayleigh{2 * a * b * (x1*b - x2*a) / (b*b - a*a), 2 * (x2*b - x1*a) / (b*b - a*a)}
}

func (m *Model) readBase(a *object) {
	if !a.has("base") {
		return
	}
	b := newObject(a.at("base"), a.get("base"), a.e)
	defer b.done()
	s := &baseSpec{scale: 1}
	if name, ok := b.get("direction").(string); ok {
		for k, x := range []string{"x", "y", "z"} {
			if name == x && k < m.Dim {
				s.dir[k] = 1
			}
		}
	} else if v := b.vector("direction", m.Dim); v != nil {
		copy(s.dir[:], v)
	}
	if n := s.dir.norm(); n > 0 {
		s.dir = s.dir.scale(1 / n)
	} else {
		b.fail("direction", "must be x, y, z (in 3D) or a vector")
	}
	if m.Analysis == "harmonic" {
		v, ok := b.num("acceleration")
		if !ok {
			b.fail("acceleration", "is required")
		}
		s.scale, s.phase = v, b.numOr("phase", 0)
	} else {
		s.function = b.str("function")
		s.scale = b.numOr("scale", 1)
		if s.function == "" {
			b.fail("function", "is required")
		}
	}
	m.dyn.base = s
}

// varies tells whether the analysis has loads that depend on time.
func (m *Model) varies() bool {
	return m.Analysis == "transient" || m.Analysis == "thermalTransient"
}

// readFunctions is called before the loads, which refer to them.
func (m *Model) readFunctions(o *object) {
	m.dyn.functions = map[string]*timeFunction{}
	if !m.varies() && (m.mem == nil || m.mem.dyn == nil) {
		return
	}
	eachNamed(o, "functions", func(name string, c *object) {
		f := &timeFunction{kind: c.oneOf("type", "", "table", "harmonic", "step", "ramp")}
		m.dyn.functions[name] = f
		switch f.kind {
		case "table":
			v, ok := toVector(c.get("v"))
			if !ok || len(v) < 2 {
				c.fail("v", "must be an array of two or more numbers")
				v = []float64{0, 0}
			}
			f.v = v
			if c.has("dt") {
				f.dt = positive(c, "dt")
			} else {
				t, ok := toVector(c.get("t"))
				if !ok || len(t) != len(v) {
					c.fail("t", "must have as many numbers as v (or give dt)")
				}
				for i := 1; i < len(t); i++ {
					if t[i] <= t[i-1] {
						c.fail("t", "must increase")
						break
					}
				}
				f.t = t
			}
			if x, ok := c.num("after"); ok {
				f.after = &x
			}
		case "harmonic":
			f.freq, f.phase = positive(c, "frequency"), c.numOr("phase", 0)
			if math.IsNaN(f.freq) {
				c.fail("frequency", "is required")
			}
		case "step":
			f.t0 = c.numOr("t0", 0)
		case "ramp":
			f.t0, f.t1 = c.numOr("t0", 0), c.numOr("t1", 1)
			if f.t1 <= f.t0 {
				c.fail("t1", "must be greater than t0")
			}
		default:
			c.fail("type", "is required: table, harmonic, step or ramp")
		}
	})
	if b := m.dyn.base; b != nil && b.function != "" && m.dyn.functions[b.function] == nil {
		o.e.add("analysis.base.function", "there is no function %q", b.function)
	}
}

var nodeFields = []string{"ux", "uy", "uz", "rx", "ry", "rz", "vx", "vy", "vz", "ax", "ay", "az"}

func (m *Model) readDynamicsOfModel(o *object, s *selector) {
	d := &m.dyn
	if m.Analysis == "transient" {
		d.u0, d.v0 = map[int]float64{}, map[int]float64{}
		has := m.nodeDOFs()
		o.objects("initial", func(c *object) {
			sel := s.nodes(c, "nodes")
			for key, to := range map[string]map[int]float64{"u": d.u0, "v": d.v0} {
				if !c.has(key) {
					continue
				}
				p := newObject(c.at(key), c.get(key), c.e)
				for i, name := range dofNames {
					v, ok := p.num(name)
					if !ok {
						continue
					}
					for _, n := range sel {
						if !has[n][i] {
							p.fail(name, "node %d has no %s", n, name)
							continue
						}
						if _, fixed := m.fixed[n][i]; !fixed {
							to[6*n+i] = v
						}
					}
				}
				p.done()
			}
		})
		if d.fromStatic && len(d.u0) > 0 {
			o.fail("initial", "the displacements come from analysis.initial: static")
		}
	}
	if m.Analysis == "thermalTransient" {
		m.readInitialTemperature(o, s)
	}
	if m.Analysis == "harmonic" || m.Analysis == "modal" || m.Analysis == "spectrum" {
		for _, n := range sortedKeys(m.fixed) {
			for _, v := range m.fixed[n] {
				if v != 0 && m.Analysis != "modal" {
					o.fail("supports", "a %s analysis takes no prescribed displacements (node %d)", m.Analysis, n)
				}
			}
		}
	}
	d.every, d.fields = 1, "none"
	if d.output == nil {
		return
	}
	out := d.output
	if m.varies() || m.Analysis == "harmonic" {
		d.every = 1
		if m.varies() {
			d.every = out.integer("every", 1, 1, maxSteps)
			if v, ok := toVector(out.m["fields"]); ok {
				out.used["fields"] = true
				sort.Float64s(v)
				d.times, d.fields = v, "times"
				for _, t := range v {
					if t < 0 || t > d.dt*float64(d.steps)*(1+1e-9) {
						out.fail("fields", "the time %g is outside the analysis", t)
					}
				}
			} else {
				d.fields = out.oneOf("fields", "none", "none", "last")
			}
			if d.fields == "last" {
				d.times = []float64{d.dt * float64(d.steps)}
			}
		}
		if out.has("absoluteAcceleration") {
			b, ok := out.get("absoluteAcceleration").(bool)
			if !ok {
				out.fail("absoluteAcceleration", "must be true or false")
			}
			d.absolute = b
		}
		out.objects("history", func(c *object) { m.readHistory(c, s) })
	}
	out.done()
}

func sortedKeys[T any](set map[int]T) []int {
	keys := []int{}
	for k := range set {
		keys = append(keys, k)
	}
	sort.Ints(keys)
	return keys
}

func (m *Model) readHistory(c *object, s *selector) {
	var h historySpec
	var valid []string
	if c.has("nodes") {
		h.nodes, valid = s.nodes(c, "nodes"), nodeFields
		if !m.structural() {
			valid = []string{"T"}
		}
	} else {
		h.elems = s.elements(c, "elements")
		valid = append(append([]string{}, barFieldNames[:]...), "sxx", "syy", "sxy", "szz", "vonMises",
			"Nx", "Ny", "Nxy", "Mx", "Mxy", "vonMisesTop", "vonMisesBottom")
		h.at = c.numOr("at", 0)
		if h.at < 0 || h.at > 1 {
			c.fail("at", "must be between 0 and 1")
		}
	}
	names := c.array("fields")
	if m.coupled { // the temperatures belong to one problem, and the rest to the other
		var own []any
		for _, x := range names {
			if (x == "T" && c.has("nodes")) != m.structural() {
				own = append(own, x)
			}
		}
		if len(names) > 0 && len(own) == 0 {
			c.used["at"] = true
			return
		}
		names = own
	}
	if len(names) == 0 {
		c.fail("fields", "is required: some of %v", valid)
	}
	if !m.structural() && h.nodes == nil {
		c.fail("elements", "the histories of a thermal analysis are of nodes (T)")
		return
	}
	has := m.nodeDOFs()
	for _, v := range names {
		name, _ := v.(string)
		ok := false
		for _, x := range valid {
			ok = ok || x == name
		}
		if !ok {
			c.fail("fields", "%v is not one of %v", v, valid)
			continue
		}
		if strings.HasPrefix(name, "vonMises") && m.Analysis == "harmonic" {
			c.fail("fields", "vonMises is not linear: it has no amplitude and phase")
		}
		for _, n := range h.nodes {
			if name == "T" {
				break
			}
			if d, _ := nodeField(name); !has[n][d] {
				c.fail("fields", "node %d has no %s", n, name)
				break
			}
		}
		for _, k := range h.elems {
			if !m.elementHas(m.elems[k], name) {
				c.fail("fields", "element %d is %s, which has no %s", k, m.elems[k].typ.name, name)
				break
			}
		}
		x := h
		x.field = name
		m.dyn.history = append(m.dyn.history, x)
	}
}

// nodeField gives the degree of freedom of a field and its derivative in time.
func nodeField(name string) (dof, order int) {
	switch name[0] {
	case 'v':
		return int(name[1] - 'x'), 1
	case 'a':
		return int(name[1] - 'x'), 2
	}
	return dofIndex(name), 0
}

func (m *Model) elementHas(el *element, name string) bool {
	solid := name[0] == 's' || name == "vonMises"
	shell := strings.HasPrefix(name, "vonMises") && name != "vonMises"
	for _, x := range shellNames {
		shell = shell || name == x
	}
	if el.typ.kind == kindShell {
		return shell
	}
	switch {
	case shell && name != "My":
		return false
	case el.typ.kind == kindSolid:
		return solid && (name != "szz" || m.Dim == 3 || m.planeType != "planeStress")
	case solid:
		return false
	case el.typ.kind == kindFrame:
		return el.typ.dim == 3 || name == "N" || name == "Vy" || name == "Mz" || name == "ux" || name == "uy"
	}
	return name == "N"
}
