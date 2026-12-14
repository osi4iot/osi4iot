package fem

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"testing"
)

// fakeViewer does what the workers of the frontend do (calFemResultwithSABCode.ts)
// with the files of the export.
type fakeViewer struct {
	*ViewerExport
	names []string
	pos   [][][3]float64 // [mesh][vertex], as in the glTF
}

func view(t *testing.T, model, options string) *fakeViewer {
	t.Helper()
	m, err := ParseJSON([]byte(model))
	if err != nil {
		t.Fatal(err)
	}
	o, err := decodeJSON([]byte(options))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(context.Background(), m, Options{}, o)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeViewer{ViewerExport: x}
	f.readGLB(t)
	f.check(t)
	return f
}

func (f *fakeViewer) readGLB(t *testing.T) {
	data, err := base64.StdEncoding.DecodeString(f.GLB)
	if err != nil {
		t.Fatal(err)
	}
	u := func(i int) int { return int(binary.LittleEndian.Uint32(data[i:])) }
	if string(data[:4]) != "glTF" || u(4) != 2 || u(8) != len(data) || string(data[16:20]) != "JSON" {
		t.Fatal("not a binary glTF")
	}
	n := u(12)
	var doc struct {
		Scenes []struct{ Nodes []int }
		Nodes  []struct {
			Name   string
			Mesh   int
			Extras map[string]string
		}
		Meshes []struct {
			Primitives []struct {
				Attributes map[string]int
				Indices    *int
			}
		}
		Accessors   []struct{ BufferView, Count, ComponentType int }
		BufferViews []struct{ ByteOffset, ByteLength int }
		Buffers     []struct{ ByteLength int }
	}
	if err := json.Unmarshal(data[20:20+n], &doc); err != nil {
		t.Fatal(err)
	}
	bin := data[20+n+8:]
	if n%4 != 0 || u(20+n) != len(bin) || doc.Buffers[0].ByteLength != len(bin) || string(data[20+n+4:20+n+8]) != "BIN\x00" {
		t.Fatal("wrong chunks")
	}
	for _, i := range doc.Scenes[0].Nodes {
		node := doc.Nodes[i]
		if node.Extras["type"] != "femObject" {
			t.Errorf("%s is not a femObject", node.Name)
		}
		p := doc.Meshes[node.Mesh].Primitives[0]
		if p.Indices != nil {
			t.Error("the vertices must not be shared")
		}
		for name := range p.Attributes {
			a := doc.Accessors[p.Attributes[name]]
			v := doc.BufferViews[a.BufferView]
			if v.ByteLength != 12*a.Count || a.ComponentType != 5126 {
				t.Errorf("accessor of %s", name)
			}
			var list [][3]float64
			for k := 0; k < a.Count; k++ {
				var q [3]float64
				for c := range q {
					q[c] = float64(math.Float32frombits(binary.LittleEndian.Uint32(bin[v.ByteOffset+12*k+4*c:])))
				}
				list = append(list, q)
				if name == "NORMAL" && math.Abs(q[0]*q[0]+q[1]*q[1]+q[2]*q[2]-1) > 1e-4 {
					t.Errorf("%s: normal %v", node.Name, q)
					break
				}
			}
			if name == "POSITION" {
				f.pos = append(f.pos, list)
			}
		}
		f.names = append(f.names, node.Name)
	}
}

// check verifies what the viewer takes for granted.
func (f *fakeViewer) check(t *testing.T) {
	r := f.Results
	if len(r.MeshResults) != len(f.pos) || f.Layout.Meshes != len(f.pos) || f.Layout.Fields != len(r.Metadata.ResultFields) {
		t.Fatalf("%d meshes with results and %d in the glTF", len(r.MeshResults), len(f.pos))
	}
	modes := len(f.Layout.ModeScales)
	for i, m := range r.MeshResults {
		n := len(f.pos[i])
		if m.Name != f.names[i] || len(m.ElemConnectivities.Array) != n || n%3 != 0 || n < 256 {
			t.Errorf("mesh %s: %d vertices, %d connectivities", m.Name, n, len(m.ElemConnectivities.Array))
		}
		top := 0
		for _, p := range m.ElemConnectivities.Array {
			top = max(top, p)
			if p < 1 {
				t.Fatal("points are numbered from 1")
			}
		}
		for _, fd := range r.Metadata.ResultFields {
			if fd.Derived != nil {
				continue // the viewer calculates it
			}
			v, ok := m.ResultFields[fd.ResultName]
			if !ok || v.NumberOfModes != modes || len(v.DefaultModalValues) != modes || len(v.ModalValues) != modes {
				t.Fatalf("mesh %s: field %s", m.Name, fd.ResultName)
			}
			for k := 1; k <= modes; k++ {
				a := v.ModalValues[fmt.Sprintf("%s__%d", fd.ResultName, k)].Array
				if len(a) > n || v.ResultLocation == "OnGaussPoints" && len(a) != n || v.ResultLocation == "OnNodes" && len(a) < top {
					t.Fatalf("mesh %s, %s: %d values for %d vertices and %d points", m.Name, fd.ResultName, len(a), n, top)
				}
			}
		}
	}
	for _, fd := range r.Metadata.ResultFields {
		if float32(fd.MaxValue) <= float32(fd.MinValue) {
			t.Errorf("%s: range %g to %g", fd.ResultName, fd.MinValue, fd.MaxValue)
		}
	}
	// a thermal or electric problem has no displacements, nor fields that move the mesh
	moves := false
	for _, fd := range r.Metadata.ResultFields {
		moves = moves || fd.ResultName == "Disp_X"
	}
	if moves != (len(r.Metadata.DeformationFields) == 3) || !moves && len(r.Metadata.DeformationFields) != 0 {
		t.Errorf("deformationFields %v", r.Metadata.DeformationFields)
	}
}

func (f *fakeViewer) index(t *testing.T, name string) int {
	for i, n := range f.names {
		if n == name {
			return i
		}
	}
	t.Fatalf("there is no mesh %s: %v", name, f.names)
	return -1
}

func (f *fakeViewer) field(mesh, vertex int, name string, coefs []float64) float64 {
	v := f.Results.MeshResults[mesh].ResultFields[name]
	i := vertex
	if v.ResultLocation == "OnNodes" {
		i = f.Results.MeshResults[mesh].ElemConnectivities.Array[vertex] - 1
	}
	if coefs == nil {
		coefs = v.DefaultModalValues
	}
	sum := 0.0
	for k, c := range coefs {
		sum += c * v.ModalValues[fmt.Sprintf("%s__%d", name, k+1)].Array[i]
	}
	return sum
}

// deformed is the position on the screen, taken back to the axes of the model.
func (f *fakeViewer) deformed(mesh, vertex int, coefs []float64) (was, is vec3) {
	p := f.pos[mesh][vertex]
	d := f.Results.Metadata.DeformationFields
	if len(d) == 0 {
		return vec3{p[0], -p[2], p[1]}, vec3{p[0], -p[2], p[1]}
	}
	sign := []float64{1, 1, 1}
	if s := f.Results.Metadata.DeformationSigns; s != nil {
		sign = s
	}
	q := [3]float64{p[0] + sign[0]*f.field(mesh, vertex, d[0], coefs), p[1] + sign[2]*f.field(mesh, vertex, d[2], coefs), p[2] + sign[1]*f.field(mesh, vertex, d[1], coefs)}
	return vec3{p[0], -p[2], p[1]}, vec3{q[0], -q[2], q[1]}
}

// drawn is the position of a vertex of a strip when its field is shown, with the
// displacement of the bar taken away.
func (f *fakeViewer) drawn(mesh, vertex int, coefs []float64) vec3 {
	m := f.Results.MeshResults[mesh]
	i := m.ElemConnectivities.Array[vertex] - 1
	x := f.field(mesh, vertex, m.Diagram.Field, coefs)
	p := f.pos[mesh][vertex]
	q := [3]float64{}
	for c := range q {
		q[c] = p[c] + x*m.Diagram.Scale*m.Diagram.Offsets[3*i+c]
	}
	return vec3{q[0], -q[2], q[1]}
}

func TestViewerAxes(t *testing.T) {
	// A shell moved as a rigid body in the three directions.
	f := view(t, `{"problem":"structural","elemType":"SHELL3D","nodes":[[0,0,0],[1,0,0],[0,2,0]],"elements":[[0,1,2]],"materials":{"m":{"E":1000}},
	"sections":{"s":{"t":0.1}},"supports":[{"nodes":"all","fix":{"ux":0.1,"uy":0.2,"uz":0.3,"rx":0,"ry":0,"rz":0}}]}`, `{}`)
	for v := range 3 {
		was, is := f.deformed(0, v, nil)
		for c, want := range []float64{0.1, 0.2, 0.3} {
			near(t, "motion", is[c]-was[c], want, 1e-6)
		}
		near(t, "Disp_Y keeps its sign", f.field(0, v, "Disp_Y", nil), 0.2, 1e-9)
	}
	if was, _ := f.deformed(0, 2, nil); math.Abs(was[1]-2) > 1e-6 {
		t.Errorf("node 2 is at %v", was)
	}
	if a := fmt.Sprint(f.Results.Metadata.Axes); a != "[[1 0 0] [0 0 -1] [0 1 0]]" {
		t.Errorf("3D: axes %s", a)
	}
	// A 2D model: in any plane, its fields have the names of its own axes, and the mesh moves along them.
	for plane, axes := range map[string]string{"xz": "[[1 0 0] [0 1 0] [0 0 1]]", "xy": "[[1 0 0] [0 0 -1] [0 1 0]]", "yz": "[[0 0 -1] [0 1 0] [1 0 0]]"} {
		f := view(t, `{"problem":"structural","elemType":"TR03","nodes":[[0,0],[1,0],[0,2]],"elements":[[0,1,2]],"materials":{"m":{"E":1000}},
	"sections":{"s":{"t":0.1}},"supports":[{"nodes":"all","fix":{"ux":0.1,"uy":0.2}}]}`, `{"plane":"`+plane+`"}`)
		if a := fmt.Sprint(f.Results.Metadata.Axes); a != axes {
			t.Errorf("%s: axes %s", plane, a)
		}
		for v := range 3 {
			for name, want := range map[string]float64{"Disp_X": 0.1, "Disp_Y": 0.2, "Disp_Z": 0} {
				near(t, plane+" "+name, f.field(0, v, name, nil), want, 1e-9)
			}
			was, is := f.deformed(0, v, nil)
			moved := is.sub(was)
			for c, along := range f.Results.Metadata.Axes { // of the glTF, and moved has z up
				near(t, plane+" motion", moved[0]*along[0]+moved[2]*along[1]-moved[1]*along[2], []float64{0.1, 0.2, 0}[c], 1e-6)
			}
		}
	}
}

func TestViewerFrame(t *testing.T) {
	// A 2D cantilever is drawn in the vertical plane: its y is up.
	model := dynBeam(clamped, `[{"elements":0,"at":0.5,"fy":-30}]`, `{"type":"static"}`, "")
	model = strings.Replace(model, `"hy":0.5`, `"hy":0.5,"hz":0.2`, 1)
	f := view(t, model, `{"diagrams":["Mz","Vy"],"name":"beam"}`)
	if strings.Join(f.names, ",") != "beam,beam_Mz,beam_Vy" {
		t.Errorf("meshes %v", f.names)
	}
	r := f.Result.Elements
	last := len(r.X[0]) - 1
	tip, up := 0, 0
	for v := range f.pos[0] {
		was, is := f.deformed(0, v, nil)
		k := 0
		for i, x := range r.X[0] {
			if math.Abs(x-was[0]) < 1e-5 {
				k = i
			}
		}
		if math.Abs(was[2]) > 0.25+1e-6 || math.Abs(was[1]) > 0.1+1e-6 {
			t.Errorf("the prism goes out of the section: %v", was)
		}
		near(t, "uz", is[2]-was[2], r.Uy[0][k], 1e-4)
		if k == last {
			tip++
			if was[2] > 0.2 { // the section turns: what is above moves forward
				up++
				near(t, "turn", is[0]-was[0], -0.25*f.Result.Nodes["rz"][1], 1e-4)
			}
		}
	}
	if tip == 0 || up == 0 {
		t.Error("there is nothing at the tip")
	}
	// The colours jump at the load: V is 30 before it, and 0 after.
	var before, after bool
	for v := 0; v+2 < len(f.pos[0]); v += 3 {
		a, _ := f.deformed(0, v, nil)
		b, _ := f.deformed(0, v+1, nil)
		c, _ := f.deformed(0, v+2, nil)
		mid := (a[0] + b[0] + c[0]) / 3
		if mid > 0.01 && mid < 1.99 {
			before = true
			near(t, "V before", f.field(0, v, "Shear_Y", nil), 30, 1e-6)
		} else if mid > 2.01 && mid < 3.99 {
			after = true
			near(t, "V after", f.field(0, v, "Shear_Y", nil), 0, 1e-6)
		}
	}
	if !before || !after {
		t.Error("no triangles on one side of the load")
	}
	// The moment is drawn on the side in tension (above); until then the strip is
	// flat, on the axis, and it moves with the bar.
	mz := f.index(t, "beam_Mz")
	top := 0.0
	for v := range f.pos[mz] {
		was, is := f.deformed(mz, v, nil)
		near(t, "flat", math.Abs(was[1])+math.Abs(was[2]), 0, 1)
		for k, x := range r.X[0] {
			if math.Abs(x-was[0]) < 1e-5 {
				near(t, "moves with the bar", is[2]-was[2], r.Uy[0][k], 1e-4)
			}
		}
		q := f.drawn(mz, v, nil)
		top = math.Max(top, q[2])
		if q[2] < -1e-6 {
			t.Errorf("the moment is drawn on the compressed side: %v", q)
		}
	}
	// The sections of the bar: the points at the same x.
	rings := f.Results.MeshResults[0].Rings
	at := map[int]float64{}
	for v, p := range f.Results.MeshResults[0].ElemConnectivities.Array {
		if x, ok := at[rings[p-1]]; ok {
			near(t, "ring", f.pos[0][v][0], x, 1e-5)
		}
		at[rings[p-1]] = f.pos[0][v][0]
	}
	if len(at) != len(r.X[0]) {
		t.Errorf("%d sections and %d stations", len(at), len(r.X[0]))
	}
	near(t, "width", top, 0.2*4, 1e-5)
	f = view(t, model, `{"diagrams":["Mz"],"diagramScales":{"Mz":0.01},"momentSide":"compression","plane":"xy"}`)
	low := 0.0
	for v := range f.pos[1] {
		was := f.drawn(1, v, nil)
		low = math.Min(low, was[1])
		near(t, "plane", was[2], 0, 1)
	}
	near(t, "scale", low, -0.6, 1e-5)
	for _, fd := range f.Results.Metadata.ResultFields {
		if fd.ResultName == "Disp_Y" && (fd.MaxValue > 0.3 || fd.MinValue < -0.3) {
			t.Errorf("the strips change the range of %s: %g %g", fd.ResultName, fd.MinValue, fd.MaxValue)
		}
	}
}

// Modal superposition: the message makes the viewer draw the displacements and
// the diagrams of each instant, with any normalisation.
func TestViewerSuperposition(t *testing.T) {
	model := dynBeam(clamped, `[{"nodes":1,"fy":-30,"function":"f"}]`, `{"type":"transient","dt":0.05,"steps":60,"method":"modal","modes":12,"frameDivisions":4}`,
		`,"functions":{"f":{"type":"ramp","t1":0.5}},"output":{"history":[{"nodes":1,"fields":["uy","rz"]},{"elements":0,"at":0,"fields":["Mz"]}]}`)
	for _, norm := range []string{"mass", "max"} {
		f := view(t, model, `{"normalize":"`+norm+`","diagrams":["Mz"],"diagramScales":{"Mz":0.001}}`)
		for _, step := range []int{7, 33, 60} {
			msg, err := ViewerCoordinates(f.Result.ModalCoords[step], f.Layout)
			if err != nil {
				t.Fatal(err)
			}
			if len(msg) != 2 || len(msg[0]) != f.Layout.Fields || len(msg[0][0]) != 12 {
				t.Fatalf("message %d×%d×%d", len(msg), len(msg[0]), len(msg[0][0]))
			}
			found, strip := false, false
			for v := range f.pos[0] {
				was, is := f.deformed(0, v, msg[0][0])
				if was[0] > 3.999 {
					found = true
					near(t, norm+" uy", is[2]-was[2], f.Result.History[0].Values[step][0], 1e-4)
				}
			}
			for v := range f.pos[1] {
				was, _ := f.deformed(1, v, msg[1][0])
				is := f.drawn(1, v, msg[1][0])
				near(t, "the strip begins flat", was[2], 0, 1)
				if was[0] < 1e-6 && f.Results.MeshResults[1].ElemConnectivities.Array[v] == 2 {
					strip = true
					near(t, norm+" Mz", is[2]-was[2], -0.001*f.Result.History[2].Values[step][0], 1e-4)
				}
				if was[0] < 1e-6 {
					near(t, "colour", f.field(1, v, "Bending_Moment_Z", msg[1][0]), f.Result.History[2].Values[step][0], 1e-6)
				}
			}
			if !found || !strip {
				t.Error("the vertices were not found")
			}
		}
		// Before any message it shows an instant, within the ranges.
		for _, fd := range f.Results.Metadata.ResultFields {
			for v := range f.pos[0] {
				if x := f.field(0, v, fd.ResultName, nil); x < fd.MinValue-1e-6*math.Abs(x) || x > fd.MaxValue+1e-6*math.Abs(x) {
					t.Errorf("%s = %g is out of its range (%g, %g)", fd.ResultName, x, fd.MinValue, fd.MaxValue)
					break
				}
			}
		}
		if norm == "max" {
			for k := range f.Layout.ModeScales {
				top := 0.0
				for _, name := range []string{"Disp_X", "Disp_Y"} {
					for _, x := range f.Results.MeshResults[0].ResultFields[name].ModalValues[fmt.Sprintf("%s__%d", name, k+1)].Array {
						top = math.Max(top, math.Abs(x))
					}
				}
				if top < 0.8 || top > 5 { // the corners of the section also turn
					t.Errorf("mode %d has a maximum of %g", k, top)
				}
			}
		}
	}
	if _, err := ViewerCoordinates([]float64{1}, ViewerLayout{1, 1, []float64{1, 1}}); err == nil {
		t.Error("the number of modes must match")
	}
}

func TestViewerModal(t *testing.T) {
	f := view(t, dynBeam(`[]`, `[]`, `{"type":"modal","modes":2,"frameDivisions":8}`, ""), `{}`)
	// The first elastic mode, with 10 % of the size of the model.
	c := f.Results.MeshResults[0].ResultFields["Disp_Y"].DefaultModalValues
	if len(c) != 5 || c[0] != 0 || c[1] != 0 || c[2] != 0 || c[3] == 0 || c[4] != 0 {
		t.Errorf("default coefficients %v", c)
	}
	top := 0.0
	for v := range f.pos[0] {
		was, is := f.deformed(0, v, nil)
		top = math.Max(top, math.Abs(is[2]-was[2]))
	}
	near(t, "10 %", top, 0.4, 1e-4)
	for _, fd := range f.Results.Metadata.ResultFields {
		if fd.ResultName == "Disp_Y" && fd.MinValue != -fd.MaxValue {
			t.Error("the range of a mode is symmetric")
		}
	}
}

// Every field of a solid at every vertex, for each element and both drawings.
func TestViewerSolids(t *testing.T) {
	for _, typ := range []string{"TR03", "TR06", "QU04", "QU08", "QU09"} {
		for _, thick := range []bool{false, true} {
			mesh, err := Generate("rect", map[string]any{"lx": 2.0, "ly": 1.0, "nx": 2.0, "ny": 2.0, "elemType": typ})
			if err != nil {
				t.Fatal(err)
			}
			for k, v := range map[string]string{"materials": `{"m":{"E":1000,"nu":0,"alpha":0.001}}`, "sections": `{"s":{"t":0.4}}`,
				"supports": `[{"nodes":"left","fix":["ux"]},{"nodes":"all","fix":["uy"]}]`, "loads": `[{"boundary":"right","qx":40},{"nodes":"all","dT":3}]`} {
				mesh[k], _ = decodeJSON([]byte(v))
			}
			mesh["problem"] = "structural"
			f := view(t, js(mesh), fmt.Sprintf(`{"thickness":%v}`, thick))
			area, volume := 0.0, 0.0
			for v := range f.pos[0] {
				was, is := f.deformed(0, v, nil)
				near(t, typ+" ux", is[0]-was[0], (0.1+0.003)*was[0], 2e-5)
				near(t, "stress", f.field(0, v, "Stress_Sx", nil), 100, 1e-6)
				if v%3 == 0 {
					b, _ := f.deformed(0, v+1, nil)
					c, _ := f.deformed(0, v+2, nil)
					n := b.sub(was).cross(c.sub(was))
					area += n.norm() / 2
					volume += was.dot(n) / 6
				}
			}
			if thick {
				// Closed and facing outwards: the divergence theorem gives its volume.
				near(t, typ+" volume", math.Abs(volume), 2*0.4, 1e-5)
				near(t, typ+" area", area, 2*2+6*0.4, 1e-5)
			} else {
				near(t, typ+" area", area, 2, 1e-5)
			}
			found := false
			for _, fd := range f.Results.Metadata.ResultFields {
				found = found || fd.ResultName == "Von_Mises"
			}
			if !found {
				t.Error("a static analysis has von Mises")
			}
		}
	}
}

func TestViewerMixedAndThermal(t *testing.T) {
	g := grid(2, 2, false, flat(1, 1))
	elems := append(append([][]int{}, g.elems...), []int{3, 4}, []int{4, 5}, []int{0, 8})
	model := fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{"m":{"E":1000,"nu":0.3,"rho":1}},
	"sections":{"s":{"t":0.1},"b":{"shape":{"tube":[0.1,0.01]}},"c":{"A":0.001}},
	"properties":[{"elements":"all","section":"s"},{"elements":[8,9],"elemType":"FRAME3D","section":"b","offset":[0,0,-0.1]},{"elements":10,"elemType":"TRUSS3D","section":"c"}],
	"supports":[{"nodes":{"x":0},"fix":"fixed"}],"loads":[{"elements":{"from":0,"to":7},"p":-1}]%%s}`, js(g.nodes), js(elems))
	f := view(t, fmt.Sprintf(model, ""), `{"diagrams":["N","My"],"surface":"bottom","name":"m"}`)
	if strings.Join(f.names, ",") != "m_shells,m_frames,m_trusses,m_N,m_My" {
		t.Errorf("meshes %v", f.names)
	}
	// Each vertex of the shells has the motion of its node.
	for v := range f.pos[0] {
		was, is := f.deformed(0, v, nil)
		for n, p := range g.nodes {
			if p.sub(was).norm() < 1e-6 {
				near(t, "uz", is[2]-was[2], f.Result.Nodes["uz"][n], 1e-4)
			}
		}
	}
	// The offset beam is drawn below; at its end it moves as a rigid body with the node.
	for v := range f.pos[1] {
		was, is := f.deformed(1, v, nil)
		if was[2] > -0.04 || was[2] < -0.16 {
			t.Fatalf("the beam is at %v", was)
		}
		if was[0] > 0.999 {
			r := was.sub(vec3{1, 0.5, 0})
			th := vec3{f.Result.Nodes["rx"][5], f.Result.Nodes["ry"][5], f.Result.Nodes["rz"][5]}
			d := vec3{f.Result.Nodes["ux"][5], f.Result.Nodes["uy"][5], f.Result.Nodes["uz"][5]}.add(th.cross(r))
			if is.sub(was).sub(d).norm() > 1e-3*d.norm()+1e-6 {
				t.Errorf("end of the beam: %v, want %v", is.sub(was), d)
			}
		}
	}
	view(t, fmt.Sprintf(model, `,"analysis":{"type":"modal","modes":3}`), `{"normalize":"max","diagrams":["Mz"]}`)
	view(t, fmt.Sprintf(model, `,"analysis":{"type":"harmonic","method":"modal","modes":3,"frequencies":[1]}`), `{}`)
	// The instant of a direct transient.
	tr := view(t, fmt.Sprintf(model, `,"analysis":{"type":"transient","dt":0.01,"steps":20},"output":{"history":[{"nodes":5,"fields":["uz"]}]}`), `{"time":0.1}`)
	for v := range tr.pos[0] {
		if was, is := tr.deformed(0, v, nil); (was.sub(vec3{1, 0.5, 0})).norm() < 1e-6 {
			near(t, "instant", is[2]-was[2], tr.Result.History[0].Values[10][0], 1e-3)
		}
	}
	// Temperatures.
	for _, c := range []struct{ typ, nodes string }{{"BAR02", "[[0,0],[2,0]]"}, {"TRUSS3D", "[[0,0,0],[2,0,0]]"}} {
		f = view(t, fmt.Sprintf(`{"problem":"thermal","elemType":"%s","nodes":%s,"elements":[[0,1]],"materials":{"m":{"k":5}},"sections":{"s":{"A":0.01}},
		"temperatures":[{"nodes":0,"T":10},{"nodes":1,"T":30}]}`, c.typ, c.nodes), `{"range":{"Temperature":[0,50]}}`)
		for v := range f.pos[0] {
			was, is := f.deformed(0, v, nil)
			near(t, "T", f.field(0, v, "Temperature", nil), 10+10*was[0], 1e-5)
			near(t, "still", is.sub(was).norm(), 0, 1)
			near(t, "flux", f.field(0, v, "Heat_Flux", nil), -50, 1e-9)
		}
	}
	f = view(t, `{"problem":"thermal","elemType":"SHELL3D","nodes":[[0,0,0],[1,0,0],[0,1,0]],"elements":[[0,1,2]],"materials":{"m":{"k":5}},
	"sections":{"s":{"t":0.1}},"temperatures":[{"nodes":0,"T":10},{"nodes":1,"T":30}]}`, `{}`)
	near(t, "shell T", f.field(0, 1, "Temperature", nil), 30, 1e-9)
	for _, fd := range f.Results.Metadata.ResultFields {
		if isDisplacement(fd.ResultName) {
			t.Errorf("a thermal problem has %s", fd.ResultName)
		}
	}
	f = view(t, `{"problem":"electrical","elemType":"BAR02","nodes":[[0,0],[1,0]],"elements":[[0,1]],"materials":{"m":{"sigma":1}},"sections":{"s":{"A":1}},
	"voltages":[{"nodes":0,"V":2},{"nodes":1,"V":7}]}`, `{}`)
	near(t, "V", f.field(0, 0, "Voltage", nil), 2, 1e-9)
	// A bar whose axis is not x, and equal values in a field.
	f = view(t, `{"problem":"structural","elemType":"BAR03","nodes":[[0,0],[0,2],[0,1]],"elements":[[0,1,2]],"materials":{"m":{"E":1e12}},"sections":{"s":{"A":1}},
	"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fx":1e11}]}`, `{"diagrams":["N"]}`)
	for v := range f.pos[0] {
		was, is := f.deformed(0, v, nil)
		near(t, "bar", is[2]-was[2], 0.1*was[2], 1e-4)
		near(t, "N", f.field(0, v, "Axial_Force", nil), 1e11, 1e-9)
	}
}

func TestViewerErrors(t *testing.T) {
	m, err := ParseJSON([]byte(dynBeam(clamped, `[]`, `{"type":"static"}`, "")))
	if err != nil {
		t.Fatal(err)
	}
	for text, path := range map[string]string{`{"nme":1}`: "options.nme", `{"name":"a b"}`: "options.name", `{"diagrams":["Q"]}`: "options.diagrams",
		`{"plane":"zz"}`: "options.plane", `{"range":{"Nothing":[0,1]}}`: "options.range.Nothing", `{"range":{"Disp_X":[1,0]}}`: "options.range.Disp_X",
		`{"time":1}`: "options.time", `3`: "options", `{"diagramScale":0}`: "options.diagramScale", `{"thickness":1}`: "options.thickness"} {
		o, _ := decodeJSON([]byte(text))
		_, err := ExportViewer(context.Background(), m, Options{}, o)
		v, ok := err.(*ValidationError)
		if !ok || v.Errors[0].Path != path {
			t.Errorf("%s: %v", text, err)
		}
	}
	// The budget is given back, and the model can be used again.
	b := NewBudget()
	for range 2 {
		x, err := ExportViewer(context.Background(), m, Options{Budget: b}, nil)
		if err != nil || b.used != 0 || x.Result == nil {
			t.Errorf("%v, %g bytes", err, b.used)
		}
	}
}

const spanLoads = `[{"elements":0,"qy":-10},{"elements":0,"at":0.5,"fy":-7},{"elements":0,"dT":20,"dTy":5}]`

// Each vertex has the force of its own station, and not of a neighbour.
func TestViewerForceAtVertices(t *testing.T) {
	f := view(t, dynBeam(clamped, `[{"elements":0,"qy":-10}]`, `{"type":"static"}`, ""), `{"diagrams":["Vy","Mz"]}`)
	for mesh := range f.pos {
		for v := range f.pos[mesh] {
			x := f.pos[mesh][v][0]
			near(t, "V", f.field(mesh, v, "Shear_Y", nil), 10*(4-x), 1e-5)
			near(t, "M", f.field(mesh, v, "Bending_Moment_Z", nil), -5*sq(4-x), 1e-5)
		}
	}
}

// The fields of a mode are those of its shape: the loads of the model do not
// enter, and the export leaves them as they were.
func TestViewerModesHaveNoLoads(t *testing.T) {
	an := `{"type":"transient","dt":0.05,"steps":20,"method":"modal","modes":3}`
	loaded := dynBeam(clamped, spanLoads, an, "")
	a := view(t, loaded, `{"range":{"Axial_Force":[0,1]}}`).Results.MeshResults[0]
	b := view(t, dynBeam(clamped, `[{"elements":0,"at":0.5,"fy":0}]`, an, ""), `{}`).Results.MeshResults[0]
	for _, name := range []string{"Axial_Force", "Shear_Y", "Bending_Moment_Z", "Disp_Y", "Disp_X"} {
		for k := 1; k <= 3; k++ {
			key := fmt.Sprintf("%s__%d", name, k)
			x, y := a.ResultFields[name].ModalValues[key].Array, b.ResultFields[name].ModalValues[key].Array
			if len(x) != len(y) {
				t.Fatalf("%s: %d and %d values", key, len(x), len(y))
			}
			top := 0.0
			for _, v := range y {
				top = math.Max(top, math.Abs(v))
			}
			for i := range x {
				if math.Abs(x[i]-y[i]) > 1e-6*top+1e-9 {
					t.Errorf("%s: %g, without loads %g", key, x[i], y[i])
					break
				}
			}
		}
	}
	m, err := ParseJSON([]byte(loaded))
	if err != nil {
		t.Fatal(err)
	}
	before := m.elems[0].loads.dT
	if _, err := ExportViewer(context.Background(), m, Options{}, nil); err != nil {
		t.Fatal(err)
	}
	if m.elems[0].loads.dT != before || before[0] != 20 {
		t.Errorf("the loads changed: %v", m.elems[0].loads.dT)
	}
}

// The instant of a direct transient has the loads of that instant, not of the last.
func TestViewerInstant(t *testing.T) {
	model := dynBeam(clamped, `[{"elements":0,"qy":-10,"function":"f"}]`, `{"type":"transient","dt":0.05,"steps":40}`,
		`,"functions":{"f":{"type":"ramp","t1":2}},"output":{"history":[{"elements":0,"at":0,"fields":["Mz"]},{"elements":0,"at":0.3,"fields":["Mz"]}]}`)
	f := view(t, model, `{"time":0.5}`)
	found := 0
	for v := range f.pos[0] {
		for h, x := range []float64{0, 1.2} {
			if math.Abs(f.pos[0][v][0]-x) < 1e-5 {
				found++
				near(t, "M", f.field(0, v, "Bending_Moment_Z", nil), f.Result.History[h].Values[10][0], 1e-5)
			}
		}
	}
	if found == 0 {
		t.Error("no vertices")
	}
}

// What is drawn, and its ranges, do not depend on the normalisation.
func TestViewerNormalisation(t *testing.T) {
	for _, an := range []string{`{"type":"modal","modes":3}`, `{"type":"transient","dt":0.05,"steps":40,"method":"modal","modes":3}`} {
		a := view(t, dynBeam(clamped, spanLoads, an, ""), `{"normalize":"mass"}`)
		b := view(t, dynBeam(clamped, spanLoads, an, ""), `{"normalize":"max"}`)
		for i, fa := range a.Results.Metadata.ResultFields {
			fb := b.Results.Metadata.ResultFields[i]
			if d := math.Abs(fa.MaxValue-fb.MaxValue) + math.Abs(fa.MinValue-fb.MinValue); d > 1e-6*(math.Abs(fa.MaxValue)+math.Abs(fa.MinValue))+1e-9 {
				t.Errorf("%s: range %g %g, and %g %g", fa.ResultName, fa.MinValue, fa.MaxValue, fb.MinValue, fb.MaxValue)
			}
			for v := 0; v < len(a.pos[0]); v += 7 {
				near(t, fa.ResultName, b.field(0, v, fa.ResultName, nil), a.field(0, v, fa.ResultName, nil), 1e-6)
			}
		}
	}
}

// The width of the strips is not a displacement: it does not change the ranges.
func TestViewerStripsAndRanges(t *testing.T) {
	model := dynBeam(clamped, `[{"nodes":1,"fy":-3}]`, `{"type":"transient","dt":0.05,"steps":40,"method":"modal","modes":3}`, "")
	a := view(t, model, `{}`)
	b := view(t, model, `{"diagramScales":{"Mz":1000}}`)
	for i, fa := range a.Results.Metadata.ResultFields {
		if fb := b.Results.Metadata.ResultFields[i]; fa != fb {
			t.Errorf("%v, with the diagram %v", fa, fb)
		}
	}
}

// Where a force changes sign between two stations, its strip goes to the axis at the zero and changes side there:
// no triangle has values of both signs.
func TestViewerDiagramChangesSideAtItsZero(t *testing.T) {
	model := func(loads string) string {
		return `{"problem":"structural","mesh":{"beam":{"L":6,"n":1}},"materials":{"m":{"E":1e9}},"sections":{"s":{"shape":{"rect":[0.3,0.5]}}},
			"supports":[{"nodes":"all","fix":"fixed"}],"loads":` + loads + `}`
	}
	strip := func(loads string) (*fakeViewer, int) {
		f := view(t, model(loads), `{"diagrams":["Mz"]}`)
		for i, m := range f.Results.MeshResults {
			if strings.HasSuffix(m.Name, "_Mz") {
				return f, i
			}
		}
		t.Fatal("no strip of Mz")
		return nil, 0
	}
	f, mesh := strip(`[{"elements":0,"qy":-10}]`)
	zero, top := false, 0.0
	for v := range f.pos[mesh] {
		top = math.Max(top, math.Abs(f.field(mesh, v, "Bending_Moment_Z", nil)))
	}
	for v := range f.pos[mesh] {
		x, m := f.pos[mesh][v][0], f.field(mesh, v, "Bending_Moment_Z", nil)
		// M = q/12·(6Lx − 6x² − L²): the forces of the points between stations are exact too
		if want := 10.0 / 12 * (6*6*x - 6*x*x - 36); math.Abs(m-want) > 1e-5*top {
			t.Errorf("M(%g) = %g, want %g", x, m, want)
		}
		if math.Abs(m) < 1e-6*top && math.Abs(x-6*(0.5-0.5/math.Sqrt(3))) < 1e-6 {
			zero = true
		}
	}
	if !zero {
		t.Error("no point at the zero of the moment, x = 0.2113 L")
	}
	connectivity := f.Results.MeshResults[mesh].ElemConnectivities.Array
	for tri := 0; tri+2 < len(connectivity); tri += 3 {
		var lo, hi float64
		for c := range 3 {
			m := f.field(mesh, tri+c, "Bending_Moment_Z", nil)
			lo, hi = math.Min(lo, m), math.Max(hi, m)
		}
		if lo < -1e-6*top && hi > 1e-6*top {
			t.Fatalf("triangle %d goes from %g to %g: it crosses the axis", tri/3, lo, hi)
		}
	}

}

// With several states (modes, instants) the strips change side at the zeros of the first one, and the other states
// are on their chords there.
func TestViewerDiagramOfModes(t *testing.T) {
	f := view(t, `{"problem":"structural","mesh":{"beam":{"L":6,"n":1}},"materials":{"m":{"E":1e9,"rho":2500}},"sections":{"s":{"shape":{"rect":[0.3,0.5]}}},
		"supports":[{"nodes":"all","fix":"fixed"}],"analysis":{"type":"modal","modes":3}}`, `{"diagrams":["Mz"]}`)
	mesh := -1
	for i, m := range f.Results.MeshResults {
		if strings.HasSuffix(m.Name, "_Mz") {
			mesh = i
		}
	}
	modes := f.Results.MeshResults[mesh].ResultFields["Bending_Moment_Z"].NumberOfModes
	if modes < 2 {
		t.Fatalf("%d modes", modes)
	}
	values := func(mode int) (map[float64]float64, []float64, float64) {
		coefs := make([]float64, modes)
		coefs[mode] = 1
		at := map[float64]float64{}
		for v := range f.pos[mesh] {
			at[f.pos[mesh][v][0]] = f.field(mesh, v, "Bending_Moment_Z", coefs)
		}
		var xs []float64
		top := 0.0
		for x, m := range at {
			xs = append(xs, x)
			top = math.Max(top, math.Abs(m))
		}
		sort.Float64s(xs)
		return at, xs, top
	}
	first, xs, top := values(0)
	zeros := 0
	for i := 1; i+1 < len(xs); i++ {
		a, m, b := first[xs[i-1]], first[xs[i]], first[xs[i+1]]
		if a*b >= 0 || math.Abs(m) > 1e-9*top {
			if a*m < -1e-9*top*top {
				t.Errorf("the first mode changes sign at x = %g without a point at its zero", xs[i])
			}
			continue
		}
		zeros++
		for mode := 1; mode < modes; mode++ {
			at, _, top := values(mode)
			if want := lerp(at[xs[i-1]], at[xs[i+1]], (xs[i]-xs[i-1])/(xs[i+1]-xs[i-1])); math.Abs(at[xs[i]]-want) > 1e-4*top {
				t.Errorf("mode %d, x = %g: %g, not on its chord (%g)", mode+1, xs[i], at[xs[i]], want)
			}
		}
	}
	if zeros == 0 {
		t.Error("the moment of the first mode has no zero")
	}
}

// The size of the displacement, with one state: |d| at each point; not with modes (their sum is not that of sizes).
func TestViewerDispMagnitude(t *testing.T) {
	f := view(t, beam(clamped, `[{"nodes":1,"fx":30,"fy":-4}]`, ""), `{}`)
	for v := range f.pos[0] {
		x, y, z := f.field(0, v, "Disp_X", nil), f.field(0, v, "Disp_Y", nil), f.field(0, v, "Disp_Z", nil)
		near(t, "|d|", f.field(0, v, "Disp_Magnitude", nil), math.Sqrt(x*x+y*y+z*z), 1e-5*(1+math.Abs(x)+math.Abs(y)))
	}
	m := view(t, dynBeam(`[]`, `[]`, `{"type":"modal","modes":2}`, ""), `{}`)
	for _, fd := range m.Results.Metadata.ResultFields {
		if fd.ResultName == "Disp_Magnitude" {
			t.Error("a modal analysis has no Disp_Magnitude")
		}
	}
}

// A beam with rigid arms to the faces of wide columns, hinged at the faces: its strip of Mz goes on over the arms to the
// nodes, from 0 at each face to V·c/2 at each node, with the arms moving rigidly with their nodes.
func TestViewerDiagramOverRigidArms(t *testing.T) {
	const L, c, q = 6.0, 0.6, 30e3
	f := view(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,4],[6,4],[6,0]],"elements":[[0,1],[1,2],[2,3]],
		"materials":{"c":{"E":3e10,"nu":0.2}},"sections":{"col":{"shape":{"rect":[0.3,0.6]}},"beam":{"shape":{"rect":[0.3,0.6]}}},
		"properties":[{"elements":[0,2],"section":"col"},
			{"elements":1,"section":"beam","offset":{"start":[0.3,0],"end":[-0.3,0]},"releases":{"start":["rz"],"end":["rz"]}}],
		"supports":[{"nodes":[0,3],"fix":"fixed"}],"loads":[{"elements":1,"qy":-30000}]}`, `{"diagrams":["Mz"]}`)
	mesh := -1
	for i, m := range f.Results.MeshResults {
		if strings.HasSuffix(m.Name, "_Mz") {
			mesh = i
		}
	}
	if mesh < 0 {
		t.Fatal("no strip of Mz")
	}
	V := q * (L - c) / 2
	atNode := map[float64]bool{}
	for v := range f.pos[mesh] {
		x, z := f.pos[mesh][v][0], f.pos[mesh][v][1]
		if math.Abs(z-4) > 1e-9 {
			continue // the columns
		}
		m := f.field(mesh, v, "Bending_Moment_Z", nil)
		switch {
		case x < c/2-1e-9 || x > L-c/2+1e-9: // on an arm: linear from 0 at the face
			s := x - (L - c/2)
			if x < c/2 {
				s = c/2 - x
			}
			if want := -V * s; math.Abs(m-want) > 1e-6*V {
				t.Errorf("M on the arm at x = %g: %g, want %g", x, m, want)
			}
			if math.Abs(x) < 1e-9 || math.Abs(x-L) < 1e-9 {
				atNode[x] = true
			}
		case math.Abs(x-L/2) < 1e-9:
			if want := q * (L - c) * (L - c) / 8; math.Abs(m-want) > 1e-6*want {
				t.Errorf("midspan M %g, want %g", m, want)
			}
		}
	}
	if !atNode[0] || !atNode[L] {
		t.Errorf("the strip does not reach both nodes: %v", atNode)
	}
}
