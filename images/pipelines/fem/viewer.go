package fem

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// The viewer draws results on the objects of a glTF of type femObject: meshes of
// triangles without shared vertices. The results have, for each mesh, the point
// of each vertex (from 1) and the values of each field at those points
// ("OnNodes") or at the vertices ("OnGaussPoints"), for one or more modes, which
// it adds with the coefficients that it receives. See FORMAT.md, "Viewer export".

// ViewerExport are the files for the viewer, and the result they come from.
type ViewerExport struct {
	GLB     string         `json:"glb"` // base64
	Results *ViewerResults `json:"results"`
	Layout  ViewerLayout   `json:"layout"`
	Result  *Result        `json:"result"`
	// options.superposition: the result of each entry of dynamics, by its name (Result is that of all the loads together)
	Dynamics map[string]*Result `json:"dynamics,omitempty"`
}

// ViewerLayout is what ViewerCoordinates needs to write a message.
type ViewerLayout struct {
	Meshes     int       `json:"meshes"`
	Fields     int       `json:"fields"`
	ModeScales []float64 `json:"modeScales"`
}

// ViewerResults is the file of FEM results (version 1).
type ViewerResults struct {
	Metadata    ViewerMetadata `json:"metadata"`
	MeshResults []ViewerMesh   `json:"meshResults"`
}

type ViewerMetadata struct {
	Version           int           `json:"version"`
	ResultFields      []ViewerField `json:"resultFields"`
	DeformationFields []string      `json:"deformationFields"`
	// the sign of each deformation field in the viewer: the glTF has y up, so the viewer moves its +Z (the −y of the
	// model in 3D) by −Disp_Y (FORMAT.md, "Axes"); without it, all +1
	DeformationSigns []float64 `json:"deformationSigns,omitempty"`
	// where the x, y and z of the model point to in the axes of the glTF: the viewer draws its axes there
	// (FORMAT.md, "Axes")
	Axes          [][]float64 `json:"axes,omitempty"`
	Normalization string      `json:"normalization"`
	ModeScales    []float64   `json:"modeScales"`
	// the frames that the viewer plays (options.animation, viewer_animation.go)
	Animation *ViewerAnimation `json:"animation,omitempty"`
	// a body of revolution that turns
	Spin *ViewerSpin `json:"spin,omitempty"`
	// the model the results are of (ShownModel): the viewer sends it with the questions to the AI agent, which
	// solves it again to answer about what the user sees
	Model json.RawMessage `json:"model,omitempty"`
	// the legend of a FEM model drawn next to it, in 3D (a cross section, SectionStresses): the middle of the side
	// of it next to the model, in the axes of the glTF, its height, and on which side of the model it is
	Legend *ViewerLegend `json:"legend,omitempty"`
	// options.superposition: what each "<field>__<k>" is, how some of them move along the time, and the combinations
	// (viewer_superposition.go; docs/formato_resultados_fem.md, section 7)
	States             []ViewerState       `json:"states,omitempty"`
	Histories          []ViewerHistory     `json:"histories,omitempty"`
	Spectra            []ViewerSpectrum    `json:"spectra,omitempty"`
	Sequences          []ViewerSequence    `json:"sequences,omitempty"` // the envelope
	Combinations       []ViewerCombination `json:"combinations,omitempty"`
	DefaultCombination string              `json:"defaultCombination,omitempty"`
}

// ViewerLegend is a legend in 3D, beside its FEM model.
type ViewerLegend struct {
	At   [3]float64 `json:"at"`
	Size float64    `json:"size"`
	// 1: the legend goes from At towards +x (At is the middle of its left side); −1: towards −x (of its right side)
	Side float64 `json:"side"`
}

// MaxShownModelBytes is the largest model that goes with the files and the messages of the viewer.
const MaxShownModelBytes = 200_000

// ShownModel is a model (as the script gave it) to go with what the viewer shows; nil when it is larger than
// MaxShownModelBytes.
func ShownModel(raw any) json.RawMessage {
	b, err := json.Marshal(raw)
	if err != nil || len(b) > MaxShownModelBytes {
		return nil
	}
	return b
}

type ViewerField struct {
	ResultName  string  `json:"resultName"`
	Units       string  `json:"units"`
	Description string  `json:"description,omitempty"`
	MaxValue    float64 `json:"maxValue"`
	MinValue    float64 `json:"minValue"`
	// options.superposition: it has no values of its own, the viewer calculates it from others once they are added up
	Derived *ViewerDerived `json:"derived,omitempty"`
	// a reduced model: its values add up, also those that would not between load cases (Shell_Top_Von_Mises)
	Linear bool `json:"linear,omitempty"`
	// only a component of a derived result: the viewer does not offer it
	Hidden bool `json:"hidden,omitempty"`
	// the viewer draws it with arrows too
	Vector *ViewerVector `json:"vector,omitempty"`
}

// ViewerVector is how the viewer draws a result with arrows, and the results that give their components: the principal
// forces and moments of the shells (principalMax, principalMin: xx, yy, xy in the local axes of each element) or, in the
// results of GiD, the reactions (force, moment: x, y, z in the axes of the model).
type ViewerVector struct {
	Kind string            `json:"kind"`
	Of   map[string]string `json:"of"`
}

type ViewerMesh struct {
	Name               string                      `json:"name"`
	ElemConnectivities viewerIndices               `json:"elemConnectivities"`
	ResultFields       map[string]ViewerMeshValues `json:"resultFields"`
	// Bars: the section (from 0) of each point. The viewer shrinks the sections
	// when it shows a diagram.
	Rings []int `json:"rings,omitempty"`
	// Strips: what the viewer draws only when its field is the one shown.
	Diagram *ViewerDiagram `json:"diagram,omitempty"`
	// "loads" or "supports": symbols, drawn with their own colour and without results
	Symbols string `json:"symbols,omitempty"`
	// of the loads of a case (options.superposition): the states they are drawn with; without it, always
	Of []string `json:"of,omitempty"`
	// of the symbols: what each is ("Fz = −15 kN"), and of each point 1 + its label (0 none), for the pointer
	Labels  []string `json:"labels,omitempty"`
	LabelOf []int    `json:"labelOf,omitempty"`
	// shells: the local x of each element, which is a triangle of the mesh (in order), in the axes of the glTF: the
	// viewer draws the local axes, z being the normal of the triangle
	LocalX []float64 `json:"localX,omitempty"`
	// of the symbols: how far each point was moved to the surface of the solids of the bars (x, y, z in the axes of
	// the glTF); the viewer moves them back, to the axis, when it draws the bars as lines
	Lifts []float64 `json:"lifts,omitempty"`
	// bars: the points of their ends cut at a joint, and how far each was moved along the axis of its bar from its
	// station: point (from 0), x, y, z (in the axes of the glTF); the viewer moves them back when it draws the bars as
	// lines, so that these reach the nodes
	AxisShift []float64 `json:"axisShift,omitempty"`
	// frames: the local axes of each bar, at the section (as Rings) nearest to its middle: section, then its local x
	// and y (x, y, z in the axes of the glTF), as long as the viewer draws them; z = x × y
	BarAxes []float64 `json:"barAxes,omitempty"`
	// which edges of the triangles are edges of elements, and not only cuts of a quadrilateral or of a side: the lines that
	// the viewer draws with "Show mesh". A digit for each triangle (1 from its first vertex to the second, + 2 from the
	// second to the third, + 4 from the third to the first), in order; fewer digits than triangles: they repeat. None: all
	Edges string `json:"edges,omitempty"`
}

// ViewerSpin is the spin of a body that turns at a constant speed (the load spin): the viewer turns it, slowly.
type ViewerSpin struct {
	At    [3]float64 `json:"at"`    // a point of its axis, in the axes of the glTF
	Axis  [3]float64 `json:"axis"`  // its direction
	Speed float64    `json:"speed"` // rad/s
}

// ViewerDiagram makes a strip: each point moves Offsets (x, y, z in the axes of
// the glTF) times Scale (length per unit of force) times the value of the field.
// The viewer keeps the scale of the model saved for the updates that follow, so
// that the strips grow with the loads, unless the script gives it (Fixed).
type ViewerDiagram struct {
	Field   string    `json:"field"`
	Offsets []float64 `json:"offsets"`
	Scale   float64   `json:"scale"`
	Fixed   bool      `json:"fixed,omitempty"`
}

type viewerIndices struct {
	ItemSize int   `json:"itemSize"`
	Array    []int `json:"array"`
}

type ViewerMeshValues struct {
	NumberOfModes      int                    `json:"numberOfModes"`
	DefaultModalValues []float64              `json:"defaultModalValues"`
	ResultLocation     string                 `json:"resultLocation"`
	ModalValues        map[string]viewerArray `json:"modalValues"`
}

type viewerArray struct {
	ItemSize int       `json:"itemSize"`
	Array    []float64 `json:"array"`
}

// MarshalJSON writes the values with 6 significant digits (a millionth of each one: far below what a colour or a
// label shows): the results of a large model weigh half as much, or less.
func (a viewerArray) MarshalJSON() ([]byte, error) {
	b := make([]byte, 0, 16+8*len(a.Array))
	b = append(b, `{"itemSize":`...)
	b = strconv.AppendInt(b, int64(a.ItemSize), 10)
	b = append(b, `,"array":[`...)
	for i, v := range a.Array {
		if i > 0 {
			b = append(b, ',')
		}
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return nil, fmt.Errorf("a result is %v", v)
		}
		b = strconv.AppendFloat(b, v, 'g', 6, 64)
	}
	return append(b, "]}"...), nil
}

// minVertices is what the viewer needs in each mesh: it copies its table of 256
// colours to a buffer of the size of the mesh.
const minVertices = 258

const maxViewerVertices = 1_500_000

type viewerOptions struct {
	name        string
	plane       string
	thickness   bool
	revolve     float64 // the angle (rad) that the section of a body of revolution is turned; 0: not turned
	surface     string
	radius      float64
	time        float64
	hasTime     bool
	frequency   float64 // of a harmonic analysis: its response there (Hz); 0: its modes
	normalize   string
	ranges      map[string][]float64
	only        map[string]bool // fields: the results written (nil all), the displacements always
	diagrams    []string        // all of them by default
	scale       float64
	scales      map[string]float64
	compression bool
	symbols     bool    // the loads and the supports (viewer_symbols.go)
	mirror      [3]bool // membranes: the model drawn with its images in the planes x = 0, y = 0, z = 0
	sameShape   bool    // geometry false: an update without the geometry, that of the model saved (viewer_update.go)
	animation   *viewerAnimationOptions
	still       bool // animation: false
	auto        bool // animated without being asked (autoAnimate)
	superpose   *superpositionOptions
}

var diagramForces = []string{"N", "Vy", "Vz", "T", "My", "Mz"}

// symbolsByDefault: the loads and supports are drawn unless options.symbols is false (the tests of the other
// meshes leave them out)
var symbolsByDefault = true

func readViewerOptions(v any) (*viewerOptions, error) {
	e := &errorList{}
	if v == nil {
		v = map[string]any{}
	}
	o := newObject("options", v, e)
	p := &viewerOptions{name: "fem_mesh", ranges: map[string][]float64{}, scales: map[string]float64{}}
	if o.m == nil {
		return nil, e.err()
	}
	if s := o.str("name"); s != "" {
		p.name = s
		if !regexp.MustCompile(`^[A-Za-z0-9_-]{1,60}$`).MatchString(s) {
			o.fail("name", "must only have letters, digits, _ and - (60 at most)")
		}
	}
	p.plane = o.oneOf("plane", "xz", "xy", "xz", "yz")
	if v := o.numOr("revolve", 0); v < 0 || v > 360 {
		o.fail("revolve", "must be an angle from 0 to 360 degrees")
	} else {
		p.revolve = v * math.Pi / 180
	}
	if o.has("thickness") {
		b, ok := o.get("thickness").(bool)
		if !ok {
			o.fail("thickness", "must be true or false")
		}
		p.thickness = b
	}
	p.surface = o.oneOf("surface", "top", "top", "mid", "bottom")
	if o.has("radius") {
		p.radius = positive(o, "radius")
	}
	p.time, p.hasTime = o.num("time")
	if o.has("frequency") {
		p.frequency = positive(o, "frequency")
	}
	p.normalize = o.oneOf("normalize", "mass", "mass", "max")
	p.compression = o.oneOf("momentSide", "tension", "tension", "compression") == "compression"
	p.symbols = symbolsByDefault
	if o.has("symbols") {
		b, ok := o.get("symbols").(bool)
		if !ok {
			o.fail("symbols", "must be true or false")
		}
		p.symbols = b
	}
	if o.has("geometry") {
		b, ok := o.get("geometry").(bool)
		if !ok {
			o.fail("geometry", "must be true or false")
		}
		p.sameShape = ok && !b
	}
	for i, a := range o.array("mirror") {
		d, ok := map[any]int{"x": 0, "y": 1, "z": 2}[a]
		if !ok {
			e.add(fmt.Sprintf("%s[%d]", o.at("mirror"), i), "%v: x, y or z, the planes of symmetry x = 0, y = 0 or z = 0", a)
			continue
		}
		p.mirror[d] = true
	}
	readAnimation(o, p)
	p.superpose = readSuperposition(o)
	p.scale = 0.2
	if o.has("diagramScale") {
		p.scale = positive(o, "diagramScale")
	}
	if !o.has("diagrams") {
		p.diagrams = append(p.diagrams, diagramForces...)
	}
	for _, d := range o.array("diagrams") {
		name, _ := d.(string)
		ok := false
		for _, x := range diagramForces {
			ok = ok || x == name
		}
		if !ok {
			o.fail("diagrams", "%v is not one of %s", d, strings.Join(diagramForces, ", "))
			continue
		}
		p.diagrams = append(p.diagrams, name)
	}
	if o.has("diagramScales") {
		c := newObject(o.at("diagramScales"), o.get("diagramScales"), e)
		for _, x := range diagramForces {
			if c.has(x) {
				p.scales[x] = positive(c, x)
			}
		}
		c.done()
	}
	if o.has("fields") {
		p.only = map[string]bool{}
		for i, f := range o.array("fields") {
			name, ok := f.(string)
			name = p.fieldName(name)
			known := shellPrincipal[name] != nil || slices.Contains(solidPrincipalNames, name)
			for _, x := range fieldOrder {
				known = known || x.ResultName == name && !x.Hidden
			}
			if !ok || !known {
				e.add(fmt.Sprintf("%s[%d]", o.at("fields"), i), "%v is not the name of a field of the viewer (Von_Mises, Shell_Top_Von_Mises, Shell_Mx', Plastic_Strain…)", f)
				continue
			}
			p.only[name] = true
		}
	}
	if o.has("range") {
		c := newObject(o.at("range"), o.get("range"), e)
		for name := range c.m {
			if r := c.vector(name, 2); r != nil {
				if r[1] <= r[0] {
					c.fail(name, "must be [minimum, maximum]")
				}
				p.ranges[p.fieldName(name)] = r
			}
		}
	}
	o.done()
	return p, e.err()
}

// sameInstants tells whether a transient kept its full fields at the times asked for.
func sameInstants(r *Result, times []float64) bool {
	if len(r.Snapshots) != len(times) {
		return false
	}
	for i, t := range times {
		if math.Abs(r.Snapshots[i].Time-t) > 1e-9*math.Max(math.Abs(t), 1e-12) {
			return false
		}
	}
	return true
}

// viewerState is one of the modes of the file: the full fields of the model.
type viewerState struct {
	r *Result
	u []float64
	// Of each frame: the slopes of its deflection curves at the stations.
	slopeY, slopeZ map[int][]float64
	temp           []float64 // temperatures of the nodes, if there are
}

// viewerMesh is a mesh being built. A field has values at the points or, if it
// may jump between triangles, at the vertices.
type viewerMesh struct {
	name     string
	points   []vec3 // in the axes of the model
	vertices []int  // point of each vertex
	normals  []vec3 // of each vertex
	onPoints map[string][][]float64
	onVertex map[string][][]float64
	modes    int
	rings    []int  // of each point, in the bars
	force    string // of a strip
	offsets  []vec3 // of each point of a strip: its direction
	scale    float64
	symbols  string    // "loads" or "supports" (viewer_symbols.go)
	of       []string  // as ViewerMesh.Of
	labels   []string  // what each symbol is, for the pointer
	labelOf  []int     // of each point: 1 + its label (0 none)
	tag      int       // the label of the points being added
	lift     vec3      // how far the symbol being added is moved, out of the solids of the bars (viewer_symbols.go)
	lifts    []vec3    // of each point of the symbols, placed: the viewer takes it back when the bars are lines
	onBar    int       // 1 + the bar whose deformed axis the symbol being added moves with (0: with its nodes)
	localX   []vec3    // shells: the local x of each element (a triangle each, in order), placed as the points
	shifts   []float64 // bars: as ViewerMesh.AxisShift
	barAxes  []float64 // frames: as ViewerMesh.BarAxes
	edges    []byte    // of each triangle: as the digits of ViewerMesh.Edges
	axes     drawnAxes
}

func newViewerMesh(name string, modes int) *viewerMesh {
	return &viewerMesh{name: name, modes: modes, axes: modelAxes, onPoints: map[string][][]float64{}, onVertex: map[string][][]float64{}}
}

func (v *viewerMesh) point(p vec3) int {
	v.points = append(v.points, p)
	return len(v.points) - 1
}

// triangle adds an element that is a triangle: its three edges are lines of the mesh.
func (v *viewerMesh) triangle(a, b, c int) { v.part(a, b, c, 7) }

// part adds a triangle that is a part of a face: edges tells which of its edges are edges of the element (1 a–b, 2 b–c,
// 4 c–a).
func (v *viewerMesh) part(a, b, c int, edges byte) {
	n := v.points[b].sub(v.points[a]).cross(v.points[c].sub(v.points[a]))
	if l := n.norm(); l > 0 {
		n = n.scale(1 / l)
	} else {
		n = vec3{0, 0, 1}
	}
	v.vertices = append(v.vertices, a, b, c)
	v.normals = append(v.normals, n, n, n)
	v.edges = append(v.edges, '0'+edges)
}

// elementEdges gives ViewerMesh.Edges: the shortest run of digits that repeats along the mesh.
func (v *viewerMesh) elementEdges() string {
	if v.symbols != "" {
		return "0" // a symbol is not of the mesh
	}
	for n := 1; n <= 64 && n <= len(v.edges); n++ {
		repeats := true
		for i := n; i < len(v.edges) && repeats; i++ {
			repeats = v.edges[i] == v.edges[i-n]
		}
		if repeats {
			if n == 1 && v.edges[0] == '7' {
				return ""
			}
			return string(v.edges[:n])
		}
	}
	return string(v.edges)
}

// push adds the value of the next vertex, or point, of a field in a mode.
func (v *viewerMesh) push(to map[string][][]float64, field string, mode int, x float64) {
	if to[field] == nil {
		to[field] = make([][]float64, v.modes)
	}
	to[field][mode] = append(to[field][mode], x)
}

var dispFields = [3]string{"Disp_X", "Disp_Y", "Disp_Z"}

// drawnAxes tells the axis of the model that each axis of the drawing (the one with z up, viewerExporter.place) is: its
// displacement field and its sign. The fields have the names of the axes of the model, not of those of the drawing.
type drawnAxes struct {
	fields [3]string
	signs  [3]float64
}

// modelAxes are those of a model drawn as it is (3D, or 2D in the plane xy).
var modelAxes = drawnAxes{dispFields, [3]float64{1, 1, 1}}

func (x *viewerExporter) drawnAxes() drawnAxes {
	var out drawnAxes
	for i, name := range dispFields {
		var e vec3
		e[i] = 1
		for c, s := range x.place(e) {
			if s != 0 {
				out.fields[c], out.signs[c] = name, s
			}
		}
	}
	return out
}

// gltfAxes are the directions of the x, y and z of the model in the glTF (y up).
func (x *viewerExporter) gltfAxes() [][]float64 {
	out := make([][]float64, 3)
	for i := range out {
		var e vec3
		e[i] = 1
		p := x.place(e)
		out[i] = []float64{p[0], p[2], 0 - p[1]}
	}
	return out
}

// displace adds the displacement of the next point, in the axes of the drawing.
func (v *viewerMesh) displace(mode int, d vec3) {
	for c, name := range v.axes.fields {
		v.push(v.onPoints, name, mode, v.axes.signs[c]*d[c])
	}
}

// ExportViewer analyses a model and writes its results for the viewer.
func ExportViewer(ctx context.Context, m *Model, opt Options, options any) (_ *ViewerExport, err error) {
	opt.Budget = opt.Budget.scoped()
	defer caught(&err, opt.Budget)
	if m.mem != nil {
		return exportMembraneViewer(ctx, m, opt, options)
	}
	var out *ViewerExport
	err = buildViewer(ctx, m, opt, options, func(x *viewerExporter, r *Result) error {
		res, err := x.write()
		if err != nil {
			return err
		}
		glb, err := x.glb()
		if err != nil {
			return err
		}
		out = &ViewerExport{GLB: base64.StdEncoding.EncodeToString(glb), Results: res, Result: r,
			Layout: ViewerLayout{Meshes: len(x.meshes), Fields: len(res.Metadata.ResultFields), ModeScales: res.Metadata.ModeScales}}
		if x.content != nil {
			out.Dynamics = x.content.results
		}
		return nil
	})
	return out, err
}

// drawAs checks the options that depend on the kind of model.
func (m *Model) drawAs(p *viewerOptions) error {
	if p.mirror != ([3]bool{}) {
		return &ValidationError{[]FieldError{{"options.mirror", "only applies to the membrane analysis"}}}
	}
	if m.axisymmetric() && p.thickness { // a body of revolution is drawn turned
		p.thickness = false
		if p.revolve == 0 {
			p.revolve = 1.5 * math.Pi
		}
	} else if p.revolve > 0 && !m.axisymmetric() {
		return &ValidationError{[]FieldError{{"options.revolve", `only applies to models of planeType "axisymmetric"`}}}
	}
	return nil
}

// buildViewer analyses a model and builds its meshes, for what done writes.
func buildViewer(ctx context.Context, m *Model, opt Options, options any, done func(*viewerExporter, *Result) error) error {
	p, err := readViewerOptions(options)
	if err != nil {
		return err
	}
	if err := m.drawAs(p); err != nil {
		return err
	}
	if p.superpose != nil {
		return buildSuperposed(ctx, m, opt, p, done)
	}
	m.autoAnimate(p)
	direct := m.Analysis == "thermalTransient" || m.Analysis == "transient" && m.dyn.method != "modal"
	if direct && p.animation != nil {
		// The full fields at the instants of the frames.
		if p.hasTime {
			return &ValidationError{[]FieldError{{"options.time", "is not used with options.animation, which shows all the analysis"}}}
		}
		times, err := animationTimes(m, p.animation)
		if err != nil {
			return err
		}
		saved, fields := m.dyn.times, m.dyn.fields
		m.dyn.times, m.dyn.fields = times, "times"
		defer func() { m.dyn.times, m.dyn.fields = saved, fields }()
	} else if direct {
		// The full fields at the time asked for.
		t := m.dyn.dt * float64(m.dyn.steps)
		if p.hasTime {
			t = p.time
		}
		if t < 0 || t > m.dyn.dt*float64(m.dyn.steps)*(1+1e-9) {
			return &ValidationError{[]FieldError{{"options.time", "is outside the analysis"}}}
		}
		saved, fields := m.dyn.times, m.dyn.fields
		m.dyn.times, m.dyn.fields = []float64{t}, "times"
		defer func() { m.dyn.times, m.dyn.fields = saved, fields }()
	} else if p.hasTime {
		return &ValidationError{[]FieldError{{"options.time", "only applies to a direct or thermal transient"}}}
	}
	// a static path (geometry nonlinear, plasticity) animated: the analysis keeps its steps (path_animation.go)
	path := p.animation != nil && m.Analysis == "static" && (m.geo.on || m.plastic)
	if path {
		if len(m.combos) > 0 {
			return &ValidationError{[]FieldError{{"options.animation", "a static path is animated without load combinations"}}}
		}
		if p.animation.frames > maxStateFrames {
			return &ValidationError{[]FieldError{{"options.animation.frames", "a static path takes at most 100 frames (each is the whole fields)"}}}
		}
		saved := m.animatePath
		m.animatePath = true
		defer func() { m.animatePath = saved }()
	}
	if p.frequency > 0 && m.Analysis != "harmonic" {
		return &ValidationError{[]FieldError{{"options.frequency", "only applies to a harmonic analysis"}}}
	}
	if m.Analysis == "harmonic" && m.dyn.method == "direct" {
		return &ValidationError{[]FieldError{{"analysis.method", "the viewer needs modal superposition in a harmonic analysis"}}}
	}
	var s *system
	var r *Result
	// the explicit method keeps its instants whole (explicit.go): a run kept at the instants asked for is taken
	explicit := m.Analysis == "transient" && m.dyn.method == "explicit"
	if !direct || explicit {
		var done func()
		s, r, done = takeRun(m)
		// animated without being asked: what the run kept has is enough (its instants, if they end where the analysis
		// does, or its result alone)
		enough := s != nil && p.auto && (path || len(r.Snapshots) > 0 && sameInstants(&Result{Snapshots: r.Snapshots[len(r.Snapshots)-1:]}, m.dyn.times[len(m.dyn.times)-1:]))
		// one that its time limit stopped is shown up to there: solved again, with less time, it would stop before
		enough = enough || explicit && s != nil && r.Convergence != nil && r.Convergence.TimedOut && len(r.Snapshots) > 0 && !p.hasTime
		if s != nil && !enough && (path && s.path == nil || direct && !sameInstants(r, m.dyn.times)) {
			done() // a path animated needs its steps, a transient its instants
			s, r = nil, nil
		} else if s != nil {
			defer done()
			m = s.m // solved just now (KeepForViewer)
		}
	}
	if s == nil {
		if s, r, err = run(ctx, m, opt); err != nil {
			return err
		}
	}
	defer s.release()
	// a modal or harmonic analysis is shown by its modes
	if (m.Analysis == "modal" || m.Analysis == "harmonic" || m.Analysis == "buckling" || m.Analysis == "spectrum") && len(s.pairs) == 0 {
		return &SolveError{"the analysis found no modes to show"}
	}
	if path && s.path == nil && !p.auto {
		return &SolveError{"the path has no steps to animate (it stopped under the fixed loads)"}
	}
	x := &viewerExporter{m: m, s: s, p: p}
	x.setStates(r)
	for {
		if err := x.checkSize(); err != nil {
			return err
		}
		largest := x.setCoefficients(r)
		if err := x.animate(r, largest); err != nil {
			return err
		}
		x.build()
		err := done(x, r)
		var large *tooLargeError
		if !errors.As(err, &large) || !x.p.auto || !x.shots {
			m.loadCase(0)
			return err
		}
		x = x.fewer() // animated without being asked: with the frames that fit
	}
}

type viewerExporter struct {
	m      *Model
	s      *system
	p      *viewerOptions
	states []viewerState
	scales []float64   // of each mode
	coefs  []float64   // default coefficients, of the modes as written
	combos [][]float64 // the combinations that give the ranges
	meshes []*viewerMesh
	plain  bool // one state, which is the response itself
	// options.superposition: what each state is (viewer_superposition.go)
	content *superposed
	reduced bool // a reduced model: the results that do not add are reduced too (viewer_reduced.go)
	// the response spectrum of what is shown (viewer_envelope.go)
	spectral *viewerSpectral
	live     bool // for a message, which has no envelope
	// the fields left out of a message so that it fits (update)
	dropped map[string]bool
	// a state of each snapshot of a direct or thermal transient, and the frames (viewer_animation.go)
	shots     bool
	animation *ViewerAnimation
	pathLoads []float64 // of a static path: the load factor of each state
	shotTimes []float64 // of the snapshots: the time of each state
	// the bars on each node, for the symbols (viewer_symbols.go)
	barsAt map[int][]int
	// the box around the support symbols of each node, where the arrows of its reactions end
	supportBox map[int][2]vec3
	// the outward normal of the boundary of the continuum (2D and 3D elements) at its nodes, and how far the
	// next node of the boundary is: the supports there are drawn outside it, side by side
	outward map[int]vec3
	spacing map[int]float64
	// how far that symbol is moved out of the solids of the bars: its reactions move with it (lifts)
	supportLift map[int]vec3
	span        float64 // the size of the model (drawnStations)
}

// setStates collects the modes of the file. What the analysis leaves in the
// system is its last state.
func (x *viewerExporter) setStates(r *Result) {
	switch {
	case x.s.pairs != nil:
		x.s.clearLoads()
		for _, p := range x.s.pairs {
			for d := range x.s.u {
				x.s.u[d] = 0
			}
			phi := globalCopy(x.s.skew, p.phi)
			for e, d := range x.s.dofOf {
				x.s.u[d] = phi[e]
			}
			x.addState(x.s.result())
		}
	case x.s.path != nil && x.p.animation != nil:
		x.shots = true
		x.setPathStates()
	case x.m.varies() && x.p.animation != nil && len(x.s.shots) > 0 && len(x.s.shots) == len(r.Snapshots) && (len(x.s.shots) > 1 || !x.p.auto):
		x.shots = true
		x.setShotStates(r)
	case x.m.varies():
		x.plain = true
		if n := len(x.s.shots); n > 0 && x.s.shots[n-1].result != nil { // kept whole (explicit.go)
			copy(x.s.u, x.s.shots[n-1].u)
			x.s.shots[n-1].loads()
			x.addState(x.s.shots[n-1].result)
			return
		}
		copy(x.s.u, x.s.shot)
		x.s.shotLoads()
		x.addState(x.s.result())
	default:
		x.plain = true
		x.addState(r)
	}
}

func (x *viewerExporter) addState(r *Result) {
	st := viewerState{r: r, u: append([]float64(nil), x.s.u...), slopeY: map[int][]float64{}, slopeZ: map[int][]float64{}, temp: x.s.temps}
	if x.s.per == 1 {
		st.temp = st.u
	}
	for k, f := range x.s.frames {
		for _, p := range f.stations(x.m.Stations) {
			sub := f.subs[p.sub]
			st.slopeY[k] = append(st.slopeY[k], sub.fields.f[7].derivative().at(p.x-sub.x0))
			z := 0.0
			if f.el.typ.dim == 3 {
				z = sub.fields.f[8].derivative().at(p.x - sub.x0)
			}
			st.slopeZ[k] = append(st.slopeZ[k], z)
		}
	}
	x.states = append(x.states, st)
}

// clearLoads leaves only the displacements as the cause of the fields.
func (s *system) clearLoads() {
	for _, p := range s.pieces {
		for i := range p.f {
			p.f[i] = 0
		}
	}
	for i := range s.nodal {
		s.nodal[i] = 0
	}
	for i := range s.m.dT {
		s.m.dT[i] = 0
	}
	for k, el := range s.m.elems {
		el.loads.dT = [3]float64{}
		if f := s.frames[k]; f != nil {
			for _, sub := range f.subs {
				sub.f, sub.q0, sub.q1, sub.dT = [12]float64{}, [6]float64{}, [6]float64{}, [3]float64{}
			}
		}
	}
}

func (x *viewerExporter) checkSize() error {
	vertices := 0
	for k, el := range x.m.elems {
		switch {
		case el.hidden():
		case el.typ.kind == kindSolid:
			vertices += 60
		case el.typ.kind == kindShell:
			vertices += 3
		case x.s.frames[k] != nil:
			vertices += (x.m.Stations + 2*len(el.cuts)) * (72 + 8*len(x.p.diagrams)) // (and the zeros of the strips)
		default:
			vertices += 90
		}
	}
	if n := vertices * len(x.states); n > 8*maxViewerVertices || vertices > maxViewerVertices {
		return &SolveError{fmt.Sprintf("the model is too large for the viewer (about %d vertices and %d modes)", vertices, len(x.states))}
	}
	return nil
}

// setCoefficients chooses the normalisation, the coefficients shown by default
// and the combinations that the response goes through.
func (x *viewerExporter) setCoefficients(r *Result) []float64 {
	n := len(x.states)
	x.scales = make([]float64, n)
	largest := make([]float64, n)
	for i, st := range x.states {
		x.scales[i] = 1
		for d, v := range st.u {
			if x.s.per == 6 && d%6 < 3 {
				largest[i] = math.Max(largest[i], math.Abs(v))
			}
		}
		if x.s.pairs != nil && x.p.normalize == "max" && largest[i] > 0 {
			x.scales[i] = largest[i]
		}
	}
	x.coefs = make([]float64, n)
	if x.plain {
		x.coefs[0] = 1
		x.combos = [][]float64{{1}}
		return largest
	}
	if x.shots {
		// each frame is one of the states: what is shown first is the last
		x.combos = nil
		for i := range n {
			q := make([]float64, n)
			q[i] = 1
			x.combos = append(x.combos, q)
		}
		x.coefs[n-1] = 1
		return largest
	}
	lo, hi := x.m.bounds()
	size := hi.sub(lo).norm()
	if len(r.ModalCoords) > 0 {
		// The response: at most 200 of its steps for the ranges, and the step that
		// moves most as what is shown before the first message.
		step := max(1, len(r.ModalCoords)/200)
		best := -1.0
		for i := 0; i < len(r.ModalCoords); i += step {
			q := make([]float64, n)
			moved := 0.0
			for k := range q {
				q[k] = r.ModalCoords[i][k] * x.scales[k]
				moved += math.Abs(r.ModalCoords[i][k]) * largest[k]
			}
			x.combos = append(x.combos, q)
			if moved > best {
				best = moved
				x.coefs = q
			}
		}
		return largest
	}
	for i, p := range x.s.pairs {
		if !p.rigid && largest[i] > 0 {
			x.coefs[i] = 0.1 * size / largest[i] * x.scales[i]
			break
		}
	}
	x.combos = [][]float64{x.coefs}
	return largest
}

// place takes a point or a displacement of the model to the axes where z is up.
func (x *viewerExporter) place(v vec3) vec3 {
	if x.m.Dim == 2 {
		switch x.p.plane {
		case "xz":
			return vec3{v[0], -v[2], v[1]}
		case "yz":
			return vec3{v[2], v[0], v[1]}
		}
	}
	return v
}

func (x *viewerExporter) mesh(name string) *viewerMesh {
	v := newViewerMesh(x.p.name+name, len(x.states))
	v.axes = x.drawnAxes()
	x.meshes = append(x.meshes, v)
	return v
}

func (x *viewerExporter) build() {
	has := map[elemKind]bool{}
	for _, el := range x.m.elems {
		if !el.hidden() {
			has[el.typ.kind] = true
		}
	}
	suffix := func(name string) string {
		if len(has) == 1 {
			return ""
		}
		return name
	}
	if has[kindSolid] {
		x.solids(x.mesh(suffix("_solids")))
	}
	if has[kindShell] {
		x.shells(x.mesh(suffix("_shells")))
	}
	if has[kindFrame] {
		x.bars(x.mesh(suffix("_frames")), kindFrame)
	}
	if has[kindTruss] {
		x.bars(x.mesh(suffix("_trusses")), kindTruss)
	}
	if has[kindBar] {
		x.bars(x.mesh(""), kindBar)
	}
	for _, d := range x.p.diagrams {
		x.diagram(d)
	}
	x.symbols()
}

// alone tells whether each state is shown by itself: the one of a static analysis, or the frames of an animation of
// instants or of a path (between two of them the viewer mixes them, which is close enough), not modes that add up.
// Only then the fields that do not add (von Mises, the size of the displacement) are written.
func (x *viewerExporter) alone() bool { return x.plain || x.shots }

func (x *viewerExporter) nodeDisp(st *viewerState, n int) vec3 {
	if x.s.per != 6 {
		return vec3{}
	}
	d := vec3{st.u[6*n], st.u[6*n+1], st.u[6*n+2]}
	if x.m.barAxis != (vec3{}) {
		d = x.m.barAxis.scale(st.u[6*n])
	}
	if st.r != nil && st.r.Contact != nil { // a worn surface is drawn where it is, not inside the other body
		d = d.add(st.r.Contact.lost[n])
	}
	return d
}

var solidFields = [][2]string{{"Stress_Sx", "sxx"}, {"Stress_Sy", "syy"}, {"Stress_Txy", "sxy"}, {"Stress_Sz", "szz"},
	{"Stress_Tyz", "syz"}, {"Stress_Tzx", "sxz"}, {"Von_Mises", "vonMises"}, {"Plastic_Strain", "plasticStrain"},
	{"Contact_Pressure", "contactPressure"}, {"Contact_Wear", "wear"}, {"Ground_Pressure", "groundPressure"}, {"Heat_Flux_X", "qx"}, {"Heat_Flux_Y", "qy"}, {"Heat_Flux_Z", "qz"}}

// solids draws the 2D continuum, on its plane or with its thickness, and the outside of the 3D one.
func (x *viewerExporter) solids(v *viewerMesh) {
	m := x.m
	type key struct {
		node, side int
	}
	index := map[key]int{}
	last := 1 // the number of the last side
	if x.p.revolve > 0 {
		last = max(3, int(math.Ceil(x.p.revolve/(math.Pi/24))))
	}
	// point is a node, or the average of some (the centre of QU08).
	point := func(nodes []int, weights []float64, side int, id int, t float64) int {
		k := key{id, side}
		if i, ok := index[k]; ok {
			return i
		}
		var p vec3
		for i, n := range nodes {
			p = p.add(m.Nodes[n].scale(weights[i]))
		}
		turn := func(q vec3) vec3 { return q }
		switch {
		case x.p.revolve > 0: // about y, the last side on the plane of the model
			s, c := math.Sincos(x.p.revolve * (float64(side)/float64(last) - 1))
			turn = func(q vec3) vec3 { return vec3{c * q[0], q[1], s * q[0]} }
			p = turn(p)
		case x.p.thickness && m.Dim == 2:
			p[2] = (float64(side) - 0.5) * t
		}
		index[k] = v.point(x.place(p))
		for s := range x.states {
			st := &x.states[s]
			var d vec3
			temp := 0.0
			for i, n := range nodes {
				d = d.add(x.nodeDisp(st, n).scale(weights[i]))
				if st.temp != nil {
					temp += weights[i] * st.temp[n]
				}
			}
			v.displace(s, x.place(turn(d)))
			if st.temp != nil {
				v.push(v.onPoints, "Temperature", s, temp)
			}
			for _, f := range solidFields {
				if vals := st.r.Nodes[f[1]]; vals != nil && (f[1] != "vonMises" || x.alone()) {
					sum := 0.0
					for i, n := range nodes {
						sum += weights[i] * vals[n]
					}
					v.push(v.onPoints, f[0], s, sum)
				}
			}
		}
		return index[k]
	}
	if m.Dim == 3 {
		for _, f := range m.freeFaces() {
			at := func(i int) int { return point([]int{f.nodes[i]}, []float64{1}, 0, f.nodes[i], 0) }
			for _, t := range faceTriangles(len(f.nodes)) {
				v.part(at(t[0]), at(t[1]), at(t[2]), edgesOfPart(len(f.nodes), t))
			}
		}
		return
	}
	sides := []int{0}
	both := x.p.thickness || x.p.revolve > 0
	if both {
		sides = []int{0, last}
		if x.p.revolve > 2*math.Pi-1e-9 {
			sides = nil // a whole turn has no section
		}
	}
	for e, el := range m.elems {
		if el.typ.kind != kindSolid {
			continue
		}
		t := el.sec.T
		for _, side := range sides {
			at := func(i int) int { return point([]int{el.nodes[i]}, []float64{1}, side, el.nodes[i], t) }
			tri := func(a, b, c int, edges byte) {
				if both && side == 0 {
					a, b = b, a
					edges = edges&1 | edges&2<<1 | edges&4>>1
				}
				v.part(a, b, c, edges)
			}
			switch el.typ.name {
			case "TR03", "QU04", "TR06":
				for _, t := range faceTriangles(len(el.nodes)) {
					tri(at(t[0]), at(t[1]), at(t[2]), edgesOfPart(len(el.nodes), t))
				}
			default:
				var c int
				if el.typ.name == "QU09" {
					c = at(8)
				} else {
					n, _, _ := el.typ.shape(0, 0)
					c = point(el.nodes, n, side, -1-e, t)
				}
				for i := range 4 {
					tri(c, at(i), at(4+i), 2)
					tri(c, at(4+i), at((i+1)%4), 2)
				}
			}
		}
	}
	if !both {
		return
	}
	for _, f := range m.freeEdges() {
		el := m.elems[f.elem]
		chain := f.nodes
		if len(chain) == 3 {
			chain = []int{f.nodes[0], f.nodes[2], f.nodes[1]}
		}
		for i := 0; i+1 < len(chain); i++ {
			at := func(n, side int) int { return point([]int{n}, []float64{1}, side, n, el.sec.T) }
			for s := range last {
				a, b, c, d := at(chain[i], s), at(chain[i+1], s), at(chain[i+1], s+1), at(chain[i], s+1)
				// not the line across at the node in the middle of a side of three
				first, second := byte(1|2), byte(2|4)
				if i+2 < len(chain) {
					first = 1
				}
				if i > 0 {
					second = 2
				}
				v.part(a, b, c, first)
				v.part(a, c, d, second)
			}
		}
	}
}

// spin is the spin of the body of revolution drawn turned; nil if it does not turn.
func (x *viewerExporter) spin() *ViewerSpin {
	if x.m.spin == 0 || x.p.revolve == 0 {
		return nil
	}
	gltf := func(p vec3) [3]float64 { return [3]float64{p[0], p[2], 0 - p[1]} }
	at, end := x.place(vec3{}), x.place(vec3{0, 1, 0})
	return &ViewerSpin{At: gltf(at), Axis: gltf(end.sub(at)), Speed: x.m.spin}
}

func (x *viewerExporter) shells(v *viewerMesh) {
	index := map[int]int{}
	for n := range x.m.Nodes {
		index[n] = -1
	}
	for k, el := range x.m.elems {
		if el.typ.kind != kindShell {
			continue
		}
		var at [3]int
		for i, n := range el.nodes {
			if index[n] < 0 {
				index[n] = v.point(x.m.Nodes[n])
				for s := range x.states {
					v.displace(s, x.nodeDisp(&x.states[s], n))
					if x.states[s].temp != nil {
						v.push(v.onPoints, "Temperature", s, x.states[s].temp[n])
					}
					// the fields of the nodes: on the points (a third, or less, of the values on the vertices)
					for _, f := range [][2]string{{"Plastic_Strain", "plasticStrain"}, {"Contact_Pressure", "contactPressure"}, {"Contact_Wear", "wear"}, {"Ground_Pressure", "groundPressure"}} {
						if ps := x.states[s].r.Nodes[f[1]]; ps != nil { // shell_plastic.go, contact.go, surface.go
							v.push(v.onPoints, f[0], s, ps[n])
						}
					}
				}
			}
			at[i] = index[n]
		}
		v.triangle(at[0], at[1], at[2])
		if el.shell != nil {
			v.localX = append(v.localX, x.place(el.shell.axes[0]))
		}
		for s := range x.states {
			sh := x.states[s].r.Shells
			if x.s.per == 1 {
				for i := range 3 {
					v.push(v.onVertex, "Shell_Flux_X", s, sh.smoothF[0][k][i])
					v.push(v.onVertex, "Shell_Flux_Y", s, sh.smoothF[1][k][i])
				}
				continue
			}
			for c, vals := range sh.smooth {
				if vals == nil || sh.instant && x.p.only == nil { // a smaller message, if they are not asked for
					continue
				}
				for i := range 3 {
					v.push(v.onVertex, "Shell_"+shellNames[c]+"'", s, vals[k][i])
				}
			}
			for c, name := range []string{"Shell_Qx'", "Shell_Qy'"} {
				if sh.smoothQ[c] == nil || sh.instant && x.p.only == nil {
					continue
				}
				for i := range 3 {
					v.push(v.onVertex, name, s, sh.smoothQ[c][k][i])
				}
			}
			for _, f := range []struct {
				face, name string
				stress     *ShellStress
			}{{"top", "Top", sh.Top}, {"mid", "Mid", sh.Mid}, {"bottom", "Bottom", sh.Bottom}} {
				field := "Shell_" + f.name + "_Von_Mises"
				if x.alone() || x.reduced {
					// the middle only when it is asked for and, in the many instants of the explicit method, one face
					if !x.p.only[field] && x.p.surface != f.face && (f.face == "mid" || sh.instant) {
						continue
					}
					for i := range 3 {
						v.push(v.onVertex, field, s, f.stress.Smoothed[k][i])
					}
				} else if x.content != nil && f.face != "mid" && f.stress.smooth[0] != nil {
					// its components, which add up
					for c, name := range shellFaceFields(f.name) {
						for i := range 3 {
							v.push(v.onVertex, name, s, f.stress.smooth[c][k][i])
						}
					}
				}
			}
		}
	}
}

var forceFields = map[string]string{"N": "Axial_Force", "Vy": "Shear_Y", "Vz": "Shear_Z", "T": "Torsion", "My": "Bending_Moment_Y", "Mz": "Bending_Moment_Z"}

func forceValues(r *Result, name string, k int) []float64 {
	e := r.Elements
	if e == nil {
		return nil
	}
	list := map[string][][]float64{"N": e.N, "Vy": e.Vy, "Vz": e.Vz, "T": e.T, "My": e.My, "Mz": e.Mz}[name]
	if list == nil {
		return nil
	}
	return list[k]
}

// hasForce tells whether some bar of the model has that force.
func (x *viewerExporter) hasForce(name string) bool {
	for k, el := range x.m.elems {
		if el.bar != nil && !el.hidden() && forceValues(x.states[0].r, name, k) != nil {
			return true
		}
	}
	return false
}

// profile is the section of a bar, as offsets in its local y and z.
func (x *viewerExporter) profile(el *element) [][2]float64 {
	if el.sec.Hy > 0 && el.sec.Hz > 0 && !el.sec.round && x.p.radius == 0 {
		y, z := el.sec.Hy/2, el.sec.Hz/2
		return [][2]float64{{-y, -z}, {y, -z}, {y, z}, {-y, z}}
	}
	r := x.p.radius
	if r == 0 {
		if r = math.Sqrt(el.sec.A / math.Pi); el.sec.round {
			r = el.sec.Hy / 2
		}
		// An area alone may be far from the size of the model.
		r = math.Min(r, el.bar.L/10)
	}
	out := [][2]float64{}
	for i := range 12 {
		a := 2 * math.Pi * float64(i) / 12
		out = append(out, [2]float64{r * math.Cos(a), r * math.Sin(a)})
	}
	return out
}

// stationsOf gives where the results of a bar are, as distances.
func (x *viewerExporter) stationsOf(k int) []float64 {
	el := x.m.elems[k]
	if x.s.frames[k] != nil {
		return x.states[0].r.Elements.X[k]
	}
	if el.typ.nodes == 3 {
		mid := x.m.Nodes[el.nodes[2]].sub(el.bar.a).dot(el.bar.axes[0])
		return []float64{0, mid, el.bar.L}
	}
	return []float64{0, el.bar.L}
}

// drawnStations are the stations of a bar that the viewer draws: all of them, but on a bar short against the model (the
// many short pieces of a ring) those at least a 150th of the model apart, with its ends and both sides of each jump.
func (x *viewerExporter) drawnStations(at []float64) []int {
	if x.span == 0 {
		lo, hi := vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
		for _, n := range x.m.Nodes {
			for c := range 3 {
				lo[c], hi[c] = math.Min(lo[c], n[c]), math.Max(hi[c], n[c])
			}
		}
		x.span = math.Max(hi.sub(lo).norm(), 1e-9)
	}
	step := x.span / 150
	idx := make([]int, 0, len(at))
	for i := range at {
		last := i == len(at)-1
		jump := !last && at[i+1] == at[i] || i > 0 && at[i-1] == at[i]
		if i == 0 || last || jump || at[i]-at[idx[len(idx)-1]] >= step && at[len(at)-1]-at[i] >= step/2 {
			idx = append(idx, i)
		}
	}
	return idx
}

// motion is the displacement of a point of the section at a station: offsets y
// and z in the section, and a along the axis (the ends of the bars that are cut
// at a joint), moved with the section as a rigid body.
func (x *viewerExporter) motion(st *viewerState, k, i int, a, y, z float64) vec3 {
	el := x.m.elems[k]
	if f := x.s.frames[k]; f != nil {
		e := st.r.Elements
		d := vec3{e.Ux[k][i], e.Uy[k][i], 0}
		rx := 0.0
		if el.typ.dim == 3 {
			d[2], rx = e.Uz[k][i], e.Rx[k][i]
		}
		// The section turns with the slopes: θz = uy', θy = −uz'.
		d[0] -= y*st.slopeY[k][i] + z*st.slopeZ[k][i]
		d[1] += a*st.slopeY[k][i] - z*rx
		d[2] += a*st.slopeZ[k][i] + y*rx
		return el.bar.toGlobal(d)
	}
	n := []int{el.nodes[0], el.nodes[1]}
	if el.typ.nodes == 3 {
		n = []int{el.nodes[0], el.nodes[2], el.nodes[1]}
	}
	return x.nodeDisp(st, n[i])
}

// bars draws a prism along each bar, with a ring of points at each station. The
// ends of the frames that meet at a joint are cut there (joints.go), and the
// blocks of the joints are drawn after the bars.
func (x *viewerExporter) bars(v *viewerMesh, kind elemKind) {
	cuts, blocks := x.joints(kind)
	section := -1
	// value adds the fields of the next vertices, which belong to stations of
	// bar k.
	value := func(k int, stations ...int) {
		for s := range x.states {
			st := &x.states[s]
			for _, i := range stations {
				if x.s.per == 1 {
					if st.r.Elements.Q != nil {
						v.push(v.onVertex, "Heat_Flux", s, *st.r.Elements.Q[k])
					} else {
						v.push(v.onVertex, "Current", s, *st.r.Elements.I[k])
					}
					continue
				}
				for _, name := range diagramForces {
					if f := forceValues(st.r, name, k); f != nil {
						v.push(v.onVertex, forceFields[name], s, f[min(i, len(f)-1)])
					}
				}
			}
		}
	}
	for k, el := range x.m.elems {
		if el.typ.kind != kind || el.hidden() {
			continue
		}
		at := x.stationsOf(k)
		ring := x.profile(el)
		n := len(ring)
		base := len(v.points)
		cutA, isA := cuts[[2]int{k, 0}]
		cutB, isB := cuts[[2]int{k, 1}]
		idx := x.drawnStations(at)
		if x.s.per == 6 {
			// the local axes of the bar, at its section nearest to the middle
			mid := 0
			for j, i := range idx {
				if math.Abs(at[i]-el.bar.L/2) < math.Abs(at[idx[mid]]-el.bar.L/2) {
					mid = j
				}
			}
			l := math.Min(0.3*el.bar.L, 0.05*x.span)
			ax, ay := x.place(el.bar.axes[0].scale(l)), x.place(el.bar.axes[1].scale(l))
			v.barAxes = append(v.barAxes, float64(section+1+mid), round6(ax[0]), round6(ax[2]), round6(-ax[1]), round6(ay[0]), round6(ay[2]), round6(-ay[1]))
		}
		for _, i := range idx {
			a0 := at[i]
			section++
			for _, c := range ring {
				// A cut end takes the stations it passes to the cut.
				a := a0
				if isA {
					t := cutA.inward(el, barEnd{k, 0, el.bar.axes[0]}, c)
					if i == 0 || a < t {
						a = t
					}
				}
				if isB {
					t := el.bar.L - cutB.inward(el, barEnd{k, 1, el.bar.axes[0].scale(-1)}, c)
					if i == len(at)-1 || a > t {
						a = t
					}
				}
				p := el.bar.a.add(el.bar.toGlobal(vec3{a, c[0], c[1]}))
				point := v.point(x.place(p))
				if a != a0 {
					back := x.place(el.bar.axes[0].scale(a0 - a))
					v.shifts = append(v.shifts, float64(point), round6(back[0]), round6(back[2]), round6(-back[1]))
				}
				v.rings = append(v.rings, section)
				for s := range x.states {
					st := &x.states[s]
					var d vec3
					if x.s.per == 6 {
						d = x.place(x.motion(st, k, i, a-a0, c[0], c[1]))
					}
					v.displace(s, d)
					if st.temp == nil {
						continue
					}
					t := a / el.bar.L
					val := st.temp[el.nodes[0]]*(1-t) + st.temp[el.nodes[1]]*t
					if el.typ.nodes == 3 && i == 1 {
						val = st.temp[el.nodes[2]]
					}
					v.push(v.onPoints, x.potential(), s, val)
				}
			}
		}
		for j := 0; j+1 < len(idx); j++ {
			i, next := idx[j], idx[j+1]
			if at[next] == at[i] {
				continue // a jump: the next stretch begins with the other value
			}
			for c := range ring {
				d := (c + 1) % n
				a1, a2 := base+j*n+c, base+j*n+d
				b1, b2 := a1+n, a2+n
				// the sections only at the ends of the element: those of the stations are not of the mesh
				first, second := byte(2), byte(4)
				if j == 0 {
					first |= 1
				}
				if j+2 == len(idx) {
					second |= 2
				}
				v.part(a1, a2, b2, first)
				value(k, i, i, next)
				v.part(a1, b2, b1, second)
				value(k, i, next, next)
			}
		}
		last, end := len(idx)-1, idx[len(idx)-1]
		for c := 1; c+1 < n; c++ {
			v.part(base, base+c+1, base+c, 0)
			value(k, 0, 0, 0)
			v.part(base+last*n, base+last*n+c, base+last*n+c+1, 0)
			value(k, end, end, end)
		}
	}
	x.blocks(v, blocks, section, value)
}

// forceTop gives the longest of the bars that have a force, its largest value and
// how many bars they are.
func (x *viewerExporter) forceTop(name string) (longest, top float64, count int) {
	for k, el := range x.m.elems {
		if el.bar == nil || el.hidden() || forceValues(x.states[0].r, name, k) == nil {
			continue
		}
		count++
		longest = math.Max(longest, el.bar.L)
		for i := range forceValues(x.states[0].r, name, k) {
			for _, q := range x.combos {
				sum := 0.0
				for s := range x.states {
					sum += q[s] / x.scales[s] * forceValues(x.states[s].r, name, k)[i]
				}
				peak := x.spectral.at(func(s int) float64 { return forceValues(x.states[s].r, name, k)[i] / x.scales[s] })
				top = math.Max(top, math.Abs(sum)+peak)
			}
		}
	}
	return
}

// diagram makes the strip of an internal force along the axis of each bar. It is
// written flat, so it is not seen: the viewer gives it its width, which follows
// the coefficients, when its field is the one shown.
func (x *viewerExporter) diagram(name string) {
	if x.s.per != 6 {
		return
	}
	longest, top, count := x.forceTop(name)
	if count == 0 {
		return
	}
	// A force that is only the rounding of the others has no scale.
	largest := 0.0
	for _, other := range diagramForces {
		l, t, _ := x.forceTop(other)
		if l > 0 && (other == "T" || other == "My" || other == "Mz") {
			t /= l
		}
		largest = math.Max(largest, t)
	}
	size := top
	if longest > 0 && (name == "T" || name == "My" || name == "Mz") {
		size /= longest
	}
	scale := x.p.scales[name]
	if scale == 0 && size > 1e-9*largest {
		scale = x.p.scale * longest / top
	}
	v := x.mesh("_" + name)
	v.force, v.scale = name, scale
	for k, el := range x.m.elems {
		if el.bar == nil || el.hidden() || forceValues(x.states[0].r, name, k) == nil {
			continue
		}
		at := x.stationsOf(k)
		side := el.bar.axes[1]
		switch name {
		case "Vz", "My":
			side = el.bar.axes[2]
		case "Mz": // a positive moment has tension at −y
			side = side.scale(-1)
		}
		if x.p.compression && (name == "Mz" || name == "My") {
			side = side.scale(-1)
		}
		// Where the force changes sign between two stations the strip has a point at its zero, so that it goes to
		// the axis and changes side there: with only its two ends, it would cross the axis aslant. (The viewer takes
		// a live update of a strip with other points: fitsModel.) With several states, the zeros of the first one (of
		// the last one in an animation of instants or of a path).
		ref := x.states[0].r
		if x.shots { // the instants or the steps of a path: the zeros of the last one, shown first (often 0 at the start)
			ref = x.states[len(x.states)-1].r
		}
		own := forceValues(ref, name, k)
		exact := x.exactForces(k, at)
		value := func(force string, f []float64, i, next int, t float64) float64 {
			if exact != nil && t > 0 {
				return exact(force, lerp(at[i], at[next], t))
			}
			return lerp(f[min(i, len(f)-1)], f[min(next, len(f)-1)], t)
		}
		type sample struct {
			i, next int
			t       float64 // from station i to next
			// on a rigid arm (offset) along the axis: 0 none, 1 that of the start, 2 that of the end; t then goes
			// from the node (0) to the end of the bar (1)
			arm int
		}
		var samples []sample
		idx := x.drawnStations(at)
		armSamples := func(end int) []sample {
			length := el.bar.arm[end].norm()
			if length == 0 || el.bar.arm[end].cross(el.bar.axes[0]).norm() > 1e-6*length {
				return nil // no arm, or one across the bar: it has no diagram
			}
			out := []sample{{arm: end + 1}}
			// the zero of the force along it, where it changes sign (linear)
			a, b := armForce(ref, name, k, end, at, 1, length), armForce(ref, name, k, end, at, 0, length)
			if a*b < 0 {
				out = append(out, sample{arm: end + 1, t: b / (b - a)})
			}
			if end == 1 { // from the end of the bar to the node
				for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
					out[i], out[j] = out[j], out[i]
				}
			}
			return out
		}
		samples = append(samples, armSamples(0)...)
		for j, i := range idx {
			next := idx[min(j+1, len(idx)-1)]
			samples = append(samples, sample{i, next, 0, 0})
			if j+1 == len(idx) || at[next] == at[i] {
				continue
			}
			a, b := own[min(i, len(own)-1)], own[min(next, len(own)-1)]
			if a*b >= 0 {
				continue
			}
			t := a / (a - b)
			{
				if exact != nil { // the zero of the force itself, not of its chord
					lo, hi := 0.0, 1.0
					for range 40 {
						mid := (lo + hi) / 2
						if (value(name, own, i, next, mid) < 0) == (a < 0) {
							lo = mid
						} else {
							hi = mid
						}
					}
					t = (lo + hi) / 2
				}
			}
			samples = append(samples, sample{i, next, t, 0})
		}
		samples = append(samples, armSamples(1)...)
		base := len(v.points)
		for _, smp := range samples {
			i, t, next := smp.i, smp.t, smp.next
			p := el.bar.a.add(el.bar.axes[0].scale(lerp(at[i], at[next], t)))
			end, station := smp.arm-1, 0
			if smp.arm > 0 {
				if end == 1 {
					station = len(at) - 1
				}
				face := el.bar.a.add(el.bar.axes[0].scale(at[station]))
				p = face.sub(el.bar.arm[end].scale(1 - t))
			}
			for edge := range 2 {
				v.point(x.place(p))
				v.offsets = append(v.offsets, x.place(side.scale(float64(edge))))
				for s := range x.states {
					var d vec3
					if smp.arm > 0 { // rigid: between its node and the end of the bar
						n := el.nodes[end]
						u := x.states[s].u
						node := vec3{u[6*n], u[6*n+1], u[6*n+2]}
						d = node.add(x.motion(&x.states[s], k, station, 0, 0, 0).sub(node).scale(t))
					} else {
						d = x.motion(&x.states[s], k, i, 0, 0, 0)
						if t > 0 {
							d = d.add(x.motion(&x.states[s], k, next, 0, 0, 0).sub(d).scale(t))
						}
					}
					v.displace(s, x.place(d))
					// the forces are on the points: each point is at one place of the bar
					for _, other := range diagramForces {
						// The strips of trusses and frames are in the same mesh: what a
						// truss does not have is zero.
						val := 0.0
						if f := forceValues(x.states[s].r, other, k); f != nil {
							if smp.arm > 0 {
								val = armForce(x.states[s].r, other, k, end, at, t, el.bar.arm[end].norm())
							} else {
								val = value(other, f, i, next, t)
							}
						} else if !x.hasForce(other) {
							continue
						}
						v.push(v.onPoints, forceFields[other], s, val)
					}
				}
			}
		}
		for n := 0; n+1 < len(samples); n++ {
			from, to := samples[n], samples[n+1]
			if from.arm == 0 && to.arm == 0 && to.t == 0 && at[to.i] == at[from.i] {
				continue // two stations at the same place
			}
			a, b := base+2*n, base+2*n+2
			v.part(a, b, b+1, 1|2)
			v.part(a, b+1, a+1, 2|4)
		}
		normal := x.place(el.bar.axes[0].cross(side))
		for j := range v.normals {
			if v.vertices[j] >= base {
				v.normals[j] = normal
			}
		}
	}
}

func lerp(a, b, t float64) float64 { return a + (b-a)*t }

// armForce is a force of frame k on the rigid arm (offset) of an end (0 start, 1 end) along its axis, at t from its
// node (0) to the end of the bar (1), length long: the arm carries no loads, so the forces of that end stay and the moments change
// with the shears (dMz/dx = Vy, dMy/dx = −Vz along the bar).
func armForce(r *Result, name string, k, end int, at []float64, t, length float64) float64 {
	f := forceValues(r, name, k)
	if f == nil {
		return 0
	}
	i := 0
	if end == 1 {
		i = len(at) - 1
	}
	value := f[min(i, len(f)-1)]
	e := r.Elements
	// how far along the axis from the end of the bar: back from the start, on from the end
	dx := -(1 - t) * length
	if end == 1 {
		dx = -dx
	}
	shear := func(list [][]float64) float64 {
		if list == nil || list[k] == nil {
			return 0
		}
		return list[k][min(i, len(list[k])-1)]
	}
	switch name {
	case "Mz":
		value += shear(e.Vy) * dx
	case "My":
		value -= shear(e.Vz) * dx
	}
	return value
}

// exactForces gives the forces of frame k at any point of it, from the polynomials of its sub-elements, when the
// model has one state and they are those of its results at the stations (nil: they are not, and the points between
// stations are interpolated).
func (x *viewerExporter) exactForces(k int, at []float64) func(force string, pos float64) float64 {
	f := x.s.frames[k]
	if f == nil || len(x.states) != 1 {
		return nil
	}
	of := func(force string, pos float64) float64 {
		v := f.forcesAt(pos)
		return map[string]float64{"N": v.N, "Vy": v.Vy, "Vz": v.Vz, "T": v.T, "My": v.My, "Mz": v.Mz}[force]
	}
	for _, force := range diagramForces {
		list := forceValues(x.states[0].r, force, k)
		for i := 0; list != nil && i < len(at) && i < len(list); i++ {
			// at a point load the stations are two, before and after it: only one of them can agree
			if i+1 < len(at) && at[i+1] == at[i] || i > 0 && at[i-1] == at[i] {
				continue
			}
			if d := math.Abs(of(force, at[i]) - list[i]); d > 1e-6*(1+math.Abs(list[i])) {
				return nil
			}
		}
	}
	return of
}

// fieldOrder is the order of the fields in the file, with their units in SI.
var fieldOrder = []ViewerField{
	{ResultName: "Disp_X", Units: "m"}, {ResultName: "Disp_Y", Units: "m"}, {ResultName: "Disp_Z", Units: "m"},
	{ResultName: "Disp_Magnitude", Units: "m", Description: "|displacement|: of one state (static) or of the frames of an animation, not of modes"},
	{ResultName: "Temperature", Units: "°C"}, {ResultName: "Voltage", Units: "V"},
	// the stresses in cross sections (section_stresses.go): τ of the face whose normal is the local x of the bar
	{ResultName: "Normal_Stress", Units: "Pa"}, {ResultName: "Shear_Stress", Units: "Pa", Description: "|τ|"},
	{ResultName: "Shear_Stress_Y", Units: "Pa", Description: "τxy, along the local y of the bar"},
	{ResultName: "Shear_Stress_Z", Units: "Pa", Description: "τxz, along the local z of the bar"},
	{ResultName: "Stress_Sx", Units: "Pa"}, {ResultName: "Stress_Sy", Units: "Pa"}, {ResultName: "Stress_Sz", Units: "Pa"},
	{ResultName: "Stress_Txy", Units: "Pa"}, {ResultName: "Stress_Tyz", Units: "Pa"}, {ResultName: "Stress_Tzx", Units: "Pa"},
	{ResultName: "Von_Mises", Units: "Pa"},
	{ResultName: "Plastic_Strain", Units: "", Description: "the equivalent plastic strain of the continuum and shells with plasticity (in shells, the largest through the thickness)"},
	{ResultName: "Contact_Pressure", Units: "Pa", Description: "the pressure of contact on the slave surfaces (positive pushing)"},
	{ResultName: "Contact_Wear", Units: "m", Description: "the depth worn, on the slave surfaces"},
	{ResultName: "Ground_Pressure", Units: "Pa", Description: "the pressure of the ground supports on surfaces (positive pushing)"},
	{ResultName: "Heat_Flux_X", Units: "W/m²"}, {ResultName: "Heat_Flux_Y", Units: "W/m²"}, {ResultName: "Heat_Flux_Z", Units: "W/m²"},
	// those of the shells with ' are in the local axes of each element
	{ResultName: "Shell_Nx'", Units: "N/m"}, {ResultName: "Shell_Ny'", Units: "N/m"}, {ResultName: "Shell_Nxy'", Units: "N/m"},
	// the moments of the shells are per unit length: N·m/m (as N, but it tells what they are)
	{ResultName: "Shell_Mx'", Units: "N·m/m"}, {ResultName: "Shell_My'", Units: "N·m/m"}, {ResultName: "Shell_Mxy'", Units: "N·m/m"},
	{ResultName: "Shell_Qx'", Units: "N/m"}, {ResultName: "Shell_Qy'", Units: "N/m"},
	{ResultName: "Shell_Top_Von_Mises", Units: "Pa", Description: "von Mises on the top face, that of the local +z"},
	{ResultName: "Shell_Mid_Von_Mises", Units: "Pa"}, {ResultName: "Shell_Bottom_Von_Mises", Units: "Pa"},
	{ResultName: "Shell_Top_Sx'", Units: "Pa", Hidden: true}, {ResultName: "Shell_Top_Sy'", Units: "Pa", Hidden: true}, {ResultName: "Shell_Top_Sxy'", Units: "Pa", Hidden: true},
	{ResultName: "Shell_Bottom_Sx'", Units: "Pa", Hidden: true}, {ResultName: "Shell_Bottom_Sy'", Units: "Pa", Hidden: true}, {ResultName: "Shell_Bottom_Sxy'", Units: "Pa", Hidden: true},
	{ResultName: "Shell_Flux_X", Units: "W/m²"}, {ResultName: "Shell_Flux_Y", Units: "W/m²"},
	{ResultName: "Axial_Force", Units: "N"}, {ResultName: "Shear_Y", Units: "N"}, {ResultName: "Shear_Z", Units: "N"},
	{ResultName: "Torsion", Units: "N·m"}, {ResultName: "Bending_Moment_Y", Units: "N·m"}, {ResultName: "Bending_Moment_Z", Units: "N·m"},
	{ResultName: "Heat_Flux", Units: "W/m²"}, {ResultName: "Current", Units: "A"},
	// of a membrane analysis (membrane_viewer.go)
	membraneViewerFields[0], membraneViewerFields[1], membraneViewerFields[2], membraneViewerFields[3],
	membraneViewerFields[4],
}

// shellPrincipal are the principal forces and moments of the shells, which the viewer calculates from the others.
var shellPrincipal = map[string]*struct {
	rule, units, description string
	of                       map[string]string
}{
	"Shell_N1": {"planeMax", "N/m", "the larger principal membrane force", shellComponents("N")},
	"Shell_N2": {"planeMin", "N/m", "the smaller principal membrane force", shellComponents("N")},
	"Shell_M1": {"planeMax", "N·m/m", "the larger principal moment", shellComponents("M")},
	"Shell_M2": {"planeMin", "N·m/m", "the smaller principal moment", shellComponents("M")},
}

var shellPrincipalNames = []string{"Shell_N1", "Shell_N2", "Shell_M1", "Shell_M2"}

func shellComponents(kind string) map[string]string {
	return map[string]string{"xx": "Shell_" + kind + "x'", "yy": "Shell_" + kind + "y'", "xy": "Shell_" + kind + "xy'"}
}

// shellFaceFields are the stresses of a face of the shells (Top, Bottom).
func shellFaceFields(face string) [3]string {
	return [3]string{"Shell_" + face + "_Sx'", "Shell_" + face + "_Sy'", "Shell_" + face + "_Sxy'"}
}

func shellFaceComponents(face string) map[string]string {
	f := shellFaceFields(face)
	return map[string]string{"xx": f[0], "yy": f[1], "xy": f[2]}
}

// solidStress are the stresses of the solids by their component, and oldStress their names until December 2026.
var (
	solidStress = map[string]string{"xx": "Stress_Sx", "yy": "Stress_Sy", "zz": "Stress_Sz", "xy": "Stress_Txy", "yz": "Stress_Tyz", "xz": "Stress_Tzx"}
	oldStress   = map[string]string{"Stress_XX": "Stress_Sx", "Stress_YY": "Stress_Sy", "Stress_ZZ": "Stress_Sz",
		"Stress_XY": "Stress_Txy", "Stress_YZ": "Stress_Tyz", "Stress_XZ": "Stress_Tzx"}
	// the principal stresses of the solids, which the viewer calculates from the others
	solidPrincipalNames = []string{"Stress_S1", "Stress_S2", "Stress_S3"}
)

// fieldName gives the present name of a field, which a script may have from before: those of the shells had no ', and
// their von Mises stress was that of options.surface.
func (p *viewerOptions) fieldName(name string) string {
	if now := oldStress[name]; now != "" {
		return now
	}
	if name == "Shell_Von_Mises" {
		return map[string]string{"top": "Shell_Top_Von_Mises", "mid": "Shell_Mid_Von_Mises", "bottom": "Shell_Bottom_Von_Mises"}[p.surface]
	}
	for _, f := range fieldOrder {
		if strings.HasSuffix(f.ResultName, "'") && f.ResultName == name+"'" {
			return f.ResultName
		}
	}
	return name
}

// componentOfAsked tells whether a field is a component of a derived one that options.fields asks for.
func (x *viewerExporter) componentOfAsked(field string) bool {
	for _, name := range shellPrincipalNames {
		for _, of := range shellPrincipal[name].of {
			if of == field && x.p.only[name] {
				return true
			}
		}
	}
	for _, face := range []string{"Top", "Bottom"} {
		if x.p.only["Shell_"+face+"_Von_Mises"] && slices.Contains(shellFaceComponentNames(face), field) {
			return true
		}
	}
	if !strings.HasPrefix(field, "Stress_") {
		return false
	}
	return x.content != nil && x.p.only["Von_Mises"] || slices.ContainsFunc(solidPrincipalNames, func(name string) bool { return x.p.only[name] })
}

func shellFaceComponentNames(face string) []string {
	f := shellFaceFields(face)
	return f[:]
}

func isDisplacement(field string) bool {
	return field == dispFields[0] || field == dispFields[1] || field == dispFields[2]
}

// drawn tells whether a field is written: the internal forces only with a strip.
func (x *viewerExporter) drawn(field string) bool {
	if x.p.only != nil && !x.p.only[field] && !isDisplacement(field) && !x.componentOfAsked(field) {
		return false
	}
	for force, name := range forceFields {
		if name != field {
			continue
		}
		for _, v := range x.meshes {
			if v.force == force {
				return true
			}
		}
		return false
	}
	return true
}

func (x *viewerExporter) write() (*ViewerResults, error) {
	var used []ViewerField
	// a thermal or electric problem does not move the mesh: it has no displacements
	moves := x.s.per != 1
	deformation, signs := []string{}, []float64(nil)
	if moves {
		// the viewer moves the +X, the +Z (the −y of the drawing) and the +Y of the glTF by them
		axes := x.drawnAxes()
		deformation, signs = axes.fields[:], []float64{axes.signs[0], -axes.signs[1], axes.signs[2]}
	}
	// the size of the displacement (how much an axisymmetric tank swells), only where each state is shown alone: the
	// viewer adds the states (modes) value by value, and the size of a sum is not the sum of the sizes
	if moves && x.alone() {
		for _, v := range x.meshes {
			if v.symbols != "" {
				continue // a symbol has its own colour: it is not coloured by a result
			}
			dx, dy, dz := v.onPoints[dispFields[0]], v.onPoints[dispFields[1]], v.onPoints[dispFields[2]]
			if len(dx) != len(x.states) || len(dy) != len(dx) || len(dz) != len(dx) {
				continue
			}
			mag := make([][]float64, len(dx))
			for s := range dx {
				mag[s] = make([]float64, len(dx[s]))
				for i := range mag[s] {
					mag[s][i] = math.Sqrt(dx[s][i]*dx[s][i] + dy[s][i]*dy[s][i] + dz[s][i]*dz[s][i])
				}
			}
			v.onPoints["Disp_Magnitude"] = mag
		}
	}
	for _, f := range fieldOrder {
		if !moves && isDisplacement(f.ResultName) {
			continue
		}
		// the viewer moves every mesh by the three displacements
		found := moves && isDisplacement(f.ResultName)
		for _, v := range x.meshes {
			found = found || v.onPoints[f.ResultName] != nil || v.onVertex[f.ResultName] != nil
		}
		if found && x.drawn(f.ResultName) && !x.dropped[f.ResultName] {
			f.Hidden = f.Hidden || x.p.only != nil && !x.p.only[f.ResultName] && !isDisplacement(f.ResultName)
			used = append(used, f)
		}
	}
	var derived []ViewerField
	if x.content != nil || x.alone() {
		derived = x.derivedFields(used)
	}
	for name := range x.p.ranges {
		known := false
		for _, f := range append(slices.Clone(used), derived...) {
			known = known || f.ResultName == name
		}
		if x.content != nil {
			known = known || name == "Disp_Magnitude" || name == "Von_Mises"
		}
		known = known || x.dropped[name]
		if !known {
			return nil, &ValidationError{[]FieldError{{"options.range." + name, "there is no such field"}}}
		}
	}
	modes := len(x.states)
	res := &ViewerResults{Metadata: ViewerMetadata{Version: 1, DeformationFields: deformation, DeformationSigns: signs, Axes: x.gltfAxes(),
		Normalization: x.p.normalize, ModeScales: x.scales, Animation: x.animation, Spin: x.spin()}}
	if c := x.content; c != nil {
		res.Metadata.States, res.Metadata.Histories, res.Metadata.Combinations, res.Metadata.DefaultCombination = c.states, c.histories, c.combinations, c.shown.Name
		res.Metadata.Spectra = c.spectra
	}
	env, err := x.newEnvelope(used)
	if err != nil {
		return nil, err
	}
	coefs, envelopeShown := x.coefs, false
	if env != nil {
		e := x.content.envelope
		envelopeShown = x.content.shown.Name == e.Name
		res.Metadata.Sequences = []ViewerSequence{e.ViewerSequence}
		// two entries more: the least and the greatest values
		modes += 2
		res.Metadata.ModeScales = append(slices.Clone(x.scales), 1, 1)
		coefs = append(slices.Clone(x.coefs), 0, 0)
		if envelopeShown {
			coefs[modes-1] = 1
		}
		if a := x.animation; a != nil {
			longer := *a
			longer.Frames = nil
			for _, q := range a.Frames {
				longer.Frames = append(longer.Frames, append(slices.Clone(q), 0, 0))
			}
			res.Metadata.Animation = &longer
		}
	}
	lo, hi := make([]float64, len(used)), make([]float64, len(used))
	seen := make([]bool, len(used))
	for _, v := range x.meshes {
		// The viewer needs a minimum of vertices: triangles without area.
		for len(v.vertices) < minVertices {
			last := len(v.vertices) - 1
			v.part(v.vertices[last], v.vertices[last], v.vertices[last], 0)
			for name, list := range v.onVertex {
				for s := range list {
					f := list[s][last]
					v.onVertex[name][s] = append(list[s], f, f, f)
				}
			}
		}
		out := ViewerMesh{Name: v.name, ElemConnectivities: viewerIndices{ItemSize: 3}, ResultFields: map[string]ViewerMeshValues{}}
		for _, p := range v.vertices {
			out.ElemConnectivities.Array = append(out.ElemConnectivities.Array, p+1)
		}
		out.Rings = v.rings
		out.Edges = v.elementEdges()
		out.AxisShift, out.BarAxes = v.shifts, v.barAxes
		out.Symbols, out.Of = v.symbols, v.of
		for _, a := range v.localX {
			// as the points of the glTF: (x, z, −y)
			out.LocalX = append(out.LocalX, round6(a[0]), round6(a[2]), round6(-a[1]))
		}
		if len(v.labels) > 0 {
			out.Labels, out.LabelOf = v.labels, v.labelOf
		}
		for _, d := range v.lifts {
			if d != (vec3{}) {
				for _, d := range v.lifts {
					out.Lifts = append(out.Lifts, round6(d[0]), round6(d[2]), round6(-d[1]))
				}
				break
			}
		}
		if v.force != "" {
			out.Diagram = &ViewerDiagram{Field: forceFields[v.force], Scale: v.scale, Fixed: x.p.scales[v.force] > 0}
			for _, d := range v.offsets {
				out.Diagram.Offsets = append(out.Diagram.Offsets, d[0], d[2], -d[1])
			}
		}
		for i, f := range used {
			location, list := "OnNodes", v.onPoints[f.ResultName]
			if list == nil && v.onVertex[f.ResultName] != nil {
				location, list = "OnGaussPoints", v.onVertex[f.ResultName]
			}
			vals := ViewerMeshValues{NumberOfModes: modes, DefaultModalValues: coefs, ResultLocation: location, ModalValues: map[string]viewerArray{}}
			var ends [2][]float64
			if env != nil && list != nil {
				ends[0], ends[1] = env.of(list)
			}
			for s := range modes {
				a := make([]float64, len(v.points))
				if k := s - len(x.states); k >= 0 {
					if list != nil {
						a = ends[k]
					}
				} else if list != nil {
					a = make([]float64, len(list[s]))
					for j, y := range list[s] {
						a[j] = y / x.scales[s]
					}
				}
				vals.ModalValues[fmt.Sprintf("%s__%d", f.ResultName, s+1)] = viewerArray{1, a}
			}
			out.ResultFields[f.ResultName] = vals
			// The strips only show their own field.
			if list == nil || v.force != "" && forceFields[v.force] != f.ResultName {
				continue
			}
			widen := func(a, b float64) {
				if !seen[i] || a < lo[i] {
					lo[i] = a
				}
				if !seen[i] || b > hi[i] {
					hi[i] = b
				}
				seen[i] = true
			}
			if envelopeShown {
				for j := range ends[0] {
					widen(ends[0][j], ends[1][j])
				}
				continue
			}
			for j := range list[0] {
				peak := x.spectral.at(func(s int) float64 { return list[s][j] / x.scales[s] })
				for _, q := range x.combos {
					sum := 0.0
					for s := range list {
						if q[s] != 0 {
							sum += q[s] / x.scales[s] * list[s][j]
						}
					}
					widen(sum-peak, sum+peak)
				}
			}
		}
		res.MeshResults = append(res.MeshResults, out)
	}
	for _, f := range derived {
		a, b := x.derivedRange(f)
		used, lo, hi = append(used, f), append(lo, a), append(hi, b)
	}
	for i, f := range used {
		f.MinValue, f.MaxValue = lo[i], hi[i]
		f.Linear = x.reduced && f.Derived == nil
		if !x.plain && x.content == nil && len(x.combos) == 1 { // a mode moves both ways
			top := math.Max(math.Abs(lo[i]), math.Abs(hi[i]))
			f.MinValue, f.MaxValue = -top, top
		}
		if r := x.p.ranges[f.ResultName]; r != nil {
			f.MinValue, f.MaxValue = r[0], r[1]
		}
		// The viewer works in single precision: it needs two different numbers.
		if top := math.Max(math.Abs(f.MinValue), math.Abs(f.MaxValue)); f.MaxValue-f.MinValue <= 1e-5*top || top < 1e-30 {
			f.MaxValue = f.MinValue + math.Max(1e-3*top, 1e-9)
		}
		res.Metadata.ResultFields = append(res.Metadata.ResultFields, f)
	}
	return res, nil
}

// glb writes the meshes in a binary glTF. Its axes have y up: (x, z, −y).
func (x *viewerExporter) glb() ([]byte, error) {
	type object = map[string]any
	var bin bytes.Buffer
	var nodes, meshes, accessors, views []object
	var order []int
	write := func(list []vec3, bounds bool) int {
		lo, hi := [3]float32{}, [3]float32{}
		start := bin.Len()
		for i, p := range list {
			q := [3]float32{float32(p[0]), float32(p[2]), float32(-p[1])}
			for c := range q {
				if i == 0 || q[c] < lo[c] {
					lo[c] = q[c]
				}
				if i == 0 || q[c] > hi[c] {
					hi[c] = q[c]
				}
			}
			_ = binary.Write(&bin, binary.LittleEndian, q)
		}
		views = append(views, object{"buffer": 0, "byteOffset": start, "byteLength": bin.Len() - start, "target": 34962})
		a := object{"bufferView": len(views) - 1, "componentType": 5126, "count": len(list), "type": "VEC3"}
		if bounds {
			a["min"], a["max"] = lo, hi
		}
		accessors = append(accessors, a)
		return len(accessors) - 1
	}
	for i, v := range x.meshes {
		pos := make([]vec3, len(v.vertices))
		for j, p := range v.vertices {
			pos[j] = v.points[p]
		}
		p, n := write(pos, true), write(v.normals, false)
		material := map[string]int{"": 0, "loads": 1, "supports": 2, "reactions": 3, "reaction_moments": 4}[v.symbols]
		meshes = append(meshes, object{"name": v.name, "primitives": []object{{"attributes": object{"POSITION": p, "NORMAL": n}, "material": material}}})
		nodes = append(nodes, object{"name": v.name, "mesh": i, "extras": object{"type": "femObject"}})
		order = append(order, i)
	}
	doc, err := json.Marshal(object{
		"asset": object{"version": "2.0", "generator": "osi4iot fem"}, "scene": 0, "scenes": []object{{"name": "Scene", "nodes": order}},
		"nodes": nodes, "meshes": meshes, "accessors": accessors, "bufferViews": views, "buffers": []object{{"byteLength": bin.Len()}},
		"materials": []object{
			{"name": "fem", "doubleSided": true, "pbrMetallicRoughness": object{"baseColorFactor": []float64{0.8, 0.8, 0.8, 1}, "metallicFactor": 0.0, "roughnessFactor": 0.8}},
			// the loads, red, and the supports, blue (viewer_symbols.go)
			{"name": "fem_loads", "doubleSided": true, "pbrMetallicRoughness": object{"baseColorFactor": []float64{0.9, 0.15, 0.12, 1}, "metallicFactor": 0.0, "roughnessFactor": 0.6}},
			{"name": "fem_supports", "doubleSided": true, "pbrMetallicRoughness": object{"baseColorFactor": []float64{0.2, 0.45, 0.95, 1}, "metallicFactor": 0.0, "roughnessFactor": 0.6}},
			// the reactions, green
			{"name": "fem_reactions", "doubleSided": true, "pbrMetallicRoughness": object{"baseColorFactor": []float64{0.15, 0.7, 0.3, 1}, "metallicFactor": 0.0, "roughnessFactor": 0.6}},
			// the moments of the reactions, purple
			{"name": "fem_reaction_moments", "doubleSided": true, "pbrMetallicRoughness": object{"baseColorFactor": []float64{0.62, 0.3, 0.85, 1}, "metallicFactor": 0.0, "roughnessFactor": 0.6}},
		},
	})
	if err != nil {
		return nil, err
	}
	for len(doc)%4 != 0 {
		doc = append(doc, ' ')
	}
	var out bytes.Buffer
	for _, u := range []uint32{0x46546C67, 2, uint32(12 + 8 + len(doc) + 8 + bin.Len()), uint32(len(doc)), 0x4E4F534A} {
		_ = binary.Write(&out, binary.LittleEndian, u)
	}
	out.Write(doc)
	_ = binary.Write(&out, binary.LittleEndian, uint32(bin.Len()))
	_ = binary.Write(&out, binary.LittleEndian, uint32(0x004E4942))
	out.Write(bin.Bytes())
	return out.Bytes(), nil
}

// ViewerCoordinates writes modal coordinates, as the analysis gives them, in the
// form of the messages of the twin: femResultsModalValues[mesh][field][mode].
func ViewerCoordinates(q []float64, l ViewerLayout) (_ [][][]float64, err error) {
	defer caught(&err, nil)
	if len(q) != len(l.ModeScales) {
		return nil, fmt.Errorf("there are %d modal coordinates and the model has %d modes", len(q), len(l.ModeScales))
	}
	if l.Meshes < 0 || l.Fields < 0 || l.Meshes > 100 || l.Fields > 100 {
		return nil, fmt.Errorf("the layout is not that of fem.ToViewer")
	}
	scaled := make([]float64, len(q))
	for i, v := range q {
		scaled[i] = v * l.ModeScales[i]
	}
	out := make([][][]float64, l.Meshes)
	for m := range out {
		out[m] = make([][]float64, l.Fields)
		for f := range out[m] {
			out[m][f] = append([]float64(nil), scaled...)
		}
	}
	return out, nil
}
