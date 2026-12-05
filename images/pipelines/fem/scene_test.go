package fem

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"math"
	"os"
	"strings"
	"testing"
)

// testSolid is a solid of a test scene, in the axes of the models (z up): a box or a cylinder of its sizes, centred
// at c, turned by rz about z; or with the node's own transform (trs).
type testSolid struct {
	name     string
	material string
	c        vec3
	size     vec3 // box: along x, y, z; cylinder: diameter, diameter, length along z (axis along "axis")
	rz       float64
	cylinder bool
	tube     float64 // wall thickness of a hollow cylinder
	axis     int     // cylinder: 0 x, 1 y, 2 z
	extras   map[string]any
	trs      bool // the node carries translation and rotation; the mesh is at the origin
	// a plate of the quadrilaterals (counter-clockwise, x y about c) of thickness size[2]: an outline with corners
	// and holes, as Blender gives its faces
	cells [][4][2]float64
}

func (s testSolid) mesh() (pts []vec3, tris [][3]int) {
	if len(s.cells) > 0 {
		h := s.size[2] / 2
		for _, q := range s.cells {
			o := len(pts)
			for _, z := range []float64{-h, h} {
				for _, p := range q {
					pts = append(pts, vec3{p[0], p[1], z})
				}
			}
			tris = append(tris, [3]int{o, o + 2, o + 1}, [3]int{o, o + 3, o + 2}, [3]int{o + 4, o + 5, o + 6}, [3]int{o + 4, o + 6, o + 7})
			for k := 0; k < 4; k++ {
				a, b := o+k, o+(k+1)%4
				tris = append(tris, [3]int{a, b, b + 4}, [3]int{a, b + 4, a + 4})
			}
		}
	} else if !s.cylinder {
		h := s.size.scale(0.5)
		for i := 0; i < 8; i++ {
			pts = append(pts, vec3{h[0] * float64(2*(i&1)-1), h[1] * float64(2*(i>>1&1)-1), h[2] * float64(2*(i>>2&1)-1)})
		}
		faces := [][4]int{{0, 2, 3, 1}, {4, 5, 7, 6}, {0, 1, 5, 4}, {2, 6, 7, 3}, {0, 4, 6, 2}, {1, 3, 7, 5}}
		for _, f := range faces {
			tris = append(tris, [3]int{f[0], f[1], f[2]}, [3]int{f[0], f[2], f[3]})
		}
	} else {
		const n = 32
		r, L := s.size[0]/2, s.size[2]
		rings := []float64{r}
		if s.tube > 0 {
			rings = append(rings, r-s.tube)
		}
		for _, rr := range rings {
			for _, z := range []float64{-L / 2, L / 2} {
				for i := 0; i < n; i++ {
					a := 2 * math.Pi * float64(i) / n
					pts = append(pts, vec3{rr * math.Cos(a), rr * math.Sin(a), z})
				}
			}
		}
		for i := 0; i < n; i++ {
			j := (i + 1) % n
			tris = append(tris, [3]int{i, j, n + j}, [3]int{i, n + j, n + i})
			if s.tube > 0 {
				o := 2 * n
				tris = append(tris, [3]int{o + i, o + n + j, o + j}, [3]int{o + i, o + n + i, o + n + j})
				tris = append(tris, [3]int{i, o + j, j}, [3]int{i, o + i, o + j}, [3]int{n + i, n + j, o + n + j}, [3]int{n + i, o + n + j, o + n + i})
			}
		}
		if s.tube == 0 {
			bottom, top := len(pts), len(pts)+1
			pts = append(pts, vec3{0, 0, -L / 2}, vec3{0, 0, L / 2})
			for i := 0; i < n; i++ {
				j := (i + 1) % n
				tris = append(tris, [3]int{bottom, j, i}, [3]int{top, n + i, n + j})
			}
		}
		for i, p := range pts {
			switch s.axis {
			case 0:
				pts[i] = vec3{p[2], p[0], p[1]}
			case 1:
				pts[i] = vec3{p[1], p[2], p[0]}
			}
		}
	}
	c, sn := math.Cos(s.rz), math.Sin(s.rz)
	for i, p := range pts {
		p = vec3{c*p[0] - sn*p[1], sn*p[0] + c*p[1], p[2]}
		if !s.trs {
			p = p.add(s.c)
		}
		pts[i] = p
	}
	return pts, tris
}

// sceneGLB writes a test scene as Blender would: y up.
func sceneGLB(t *testing.T, solids ...testSolid) []byte {
	t.Helper()
	var bin bytes.Buffer
	type obj = map[string]any
	var nodes, meshes, accessors, views, materials []any
	matIndex := map[string]int{}
	for _, s := range solids {
		pts, tris := s.mesh()
		start := bin.Len()
		for _, p := range pts {
			g := vec3{p[0], p[2], -p[1]} // the models' (x, y, z) in the glTF: (x, z, −y)
			for _, v := range g {
				_ = binary.Write(&bin, binary.LittleEndian, float32(v))
			}
		}
		views = append(views, obj{"buffer": 0, "byteOffset": start, "byteLength": bin.Len() - start})
		accessors = append(accessors, obj{"bufferView": len(views) - 1, "componentType": 5126, "count": len(pts), "type": "VEC3"})
		start = bin.Len()
		for _, tr := range tris {
			for _, i := range tr {
				_ = binary.Write(&bin, binary.LittleEndian, uint32(i))
			}
		}
		views = append(views, obj{"buffer": 0, "byteOffset": start, "byteLength": bin.Len() - start})
		accessors = append(accessors, obj{"bufferView": len(views) - 1, "componentType": 5125, "count": 3 * len(tris), "type": "SCALAR"})
		prim := obj{"attributes": obj{"POSITION": len(accessors) - 2}, "indices": len(accessors) - 1}
		if s.material != "" {
			k, ok := matIndex[s.material]
			if !ok {
				k = len(materials)
				matIndex[s.material] = k
				materials = append(materials, obj{"name": s.material})
			}
			prim["material"] = k
		}
		meshes = append(meshes, obj{"name": s.name, "primitives": []any{prim}})
		node := obj{"name": s.name, "mesh": len(meshes) - 1}
		if s.extras != nil {
			node["extras"] = s.extras
		}
		if s.trs {
			node["translation"] = []float64{s.c[0], s.c[2], -s.c[1]}
		}
		nodes = append(nodes, node)
	}
	roots := make([]int, len(nodes))
	for i := range roots {
		roots[i] = i
	}
	for bin.Len()%4 != 0 {
		bin.WriteByte(0)
	}
	doc := obj{"asset": obj{"version": "2.0"}, "scene": 0, "scenes": []any{obj{"nodes": roots}}, "nodes": nodes, "meshes": meshes,
		"accessors": accessors, "bufferViews": views, "buffers": []any{obj{"byteLength": bin.Len()}}}
	if len(materials) > 0 {
		doc["materials"] = materials
	}
	js, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	for len(js)%4 != 0 {
		js = append(js, ' ')
	}
	var out bytes.Buffer
	for _, u := range []uint32{0x46546C67, 2, uint32(12 + 8 + len(js) + 8 + bin.Len()), uint32(len(js)), 0x4E4F534A} {
		_ = binary.Write(&out, binary.LittleEndian, u)
	}
	out.Write(js)
	_ = binary.Write(&out, binary.LittleEndian, uint32(bin.Len()))
	_ = binary.Write(&out, binary.LittleEndian, uint32(0x004E4942))
	out.Write(bin.Bytes())
	return out.Bytes()
}

func fromScene(t *testing.T, opts SceneOptions, solids ...testSolid) *SceneModel {
	t.Helper()
	r, err := FromScene(sceneGLB(t, solids...), opts)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func reportObject(t *testing.T, r *SceneModel, name string) SceneObject {
	t.Helper()
	for _, o := range r.Report.Objects {
		if o.Name == name {
			return o
		}
	}
	t.Fatalf("no object %s in %+v", name, r.Report.Objects)
	return SceneObject{}
}

// solveScene completes the model of a scene with supports, loads and analysis, and solves it.
func solveScene(t *testing.T, r *SceneModel, extra map[string]any) *Result {
	t.Helper()
	m := map[string]any{}
	for k, v := range r.Model {
		m[k] = v
	}
	for k, v := range extra {
		m[k] = v
	}
	js, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	model, err := ParseJSON(js)
	if err != nil {
		t.Fatalf("%v\nmodel: %s", err, js)
	}
	res, err := Solve(context.Background(), model, Options{})
	if err != nil {
		t.Fatalf("%v\nmodel: %s", err, js)
	}
	return res
}

func nodeAt(t *testing.T, r *SceneModel, p vec3, tol float64) int {
	t.Helper()
	for i, q := range r.Model["nodes"].([][]float64) {
		if (vec3{q[0], q[1], q[2]}).sub(p).norm() <= tol {
			return i
		}
	}
	t.Fatalf("no node at %v; nodes %v", p, r.Model["nodes"])
	return -1
}

func TestScenePortal(t *testing.T) {
	r := fromScene(t, SceneOptions{},
		testSolid{name: "PilarIzq", material: "Acero", c: vec3{0, 0, 1.5}, size: vec3{0.3, 0.3, 3}},
		testSolid{name: "PilarDer", material: "Acero", c: vec3{5, 0, 1.5}, size: vec3{0.3, 0.3, 3}},
		testSolid{name: "Dintel", material: "Acero.001", c: vec3{2.5, 0, 3.25}, size: vec3{5.3, 0.3, 0.5}},
	)
	for _, name := range []string{"PilarIzq", "PilarDer", "Dintel"} {
		if o := reportObject(t, r, name); o.Role != "frame" || len(o.Joined) == 0 {
			t.Errorf("%s: %+v", name, o)
		}
	}
	if len(r.Report.Missing) > 0 || r.Report.Materials["Acero"] == "" {
		t.Errorf("materials: %v, missing %v", r.Report.Materials, r.Report.Missing)
	}
	// centre-line model: the columns reach the axis of the beam, and the beam goes from axis to axis
	for _, p := range []vec3{{0, 0, 0}, {0, 0, 3.25}, {5, 0, 3.25}, {5, 0, 0}} {
		nodeAt(t, r, p, 1e-6)
	}
	if n := len(r.Model["nodes"].([][]float64)); n != 4 {
		t.Errorf("%d nodes, want 4: %v", n, r.Model["nodes"])
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"elements": "Dintel", "qz": -10000}},
	})
	if got := res.Summary.Reactions["fz"]; math.Abs(got-50000) > 1 {
		t.Errorf("vertical reaction %g, want 50000", got)
	}
}

func TestSceneSlabOnColumns(t *testing.T) {
	var solids []testSolid
	for _, x := range []float64{0.15, 3.85} {
		for _, y := range []float64{0.15, 2.85} {
			solids = append(solids, testSolid{name: "Pilar", material: "Hormigón HA-25", c: vec3{x, y, 1.5}, size: vec3{0.3, 0.3, 3}})
		}
	}
	solids = append(solids, testSolid{name: "Losa", material: "Hormigón HA-25", c: vec3{2, 1.5, 3.1}, size: vec3{4, 3, 0.2}})
	r := fromScene(t, SceneOptions{}, solids...)
	if o := reportObject(t, r, "Losa"); o.Role != "shell" || len(o.Joined) != 4 {
		t.Errorf("slab: %+v", o)
	}
	for _, name := range []string{"Pilar", "Pilar_2", "Pilar_3", "Pilar_4"} {
		if o := reportObject(t, r, name); o.Role != "frame" || o.Elements != 1 {
			t.Errorf("%s: %+v", name, o)
		}
	}
	// the columns end at the mid-plane of the slab, at a node of its mesh
	nodeAt(t, r, vec3{0.15, 0.15, 3.1}, 1e-6)
	nodeAt(t, r, vec3{3.85, 2.85, 3.1}, 1e-6)
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"gravity": []float64{0, 0, -9.81}}},
	})
	// the weight of slab and columns, with the density of the table
	k, _ := usualMaterial("HA-25")
	want := k.Rho * 9.81 * (4*3*0.2 + 4*0.3*0.3*3.1)
	if got := res.Summary.Reactions["fz"]; math.Abs(got-want) > 0.02*want {
		t.Errorf("vertical reaction %g, want about %g", got, want)
	}
}

func TestSceneWallsAndSlab(t *testing.T) {
	r := fromScene(t, SceneOptions{ShellSize: 0.5},
		testSolid{name: "MuroA", material: "HA-30", c: vec3{2, 0.1, 1.5}, size: vec3{4, 0.2, 3}},
		testSolid{name: "MuroB", material: "HA-30", c: vec3{2, 2.9, 1.5}, size: vec3{4, 0.2, 3}},
		testSolid{name: "Losa", material: "HA-30", c: vec3{2, 1.5, 3.1}, size: vec3{4, 3, 0.2}},
	)
	for _, name := range []string{"MuroA", "MuroB", "Losa"} {
		if o := reportObject(t, r, name); o.Role != "shell" {
			t.Errorf("%s: %+v", name, o)
		}
	}
	// the walls reach the mid-plane of the slab, and share its nodes along the line
	sets := r.Model["sets"].(map[string]any)
	shared := 0
	slab := map[int]bool{}
	for _, n := range sets["Losa"].([]int) {
		slab[n] = true
	}
	for _, n := range sets["MuroA"].([]int) {
		if slab[n] {
			shared++
			if z := r.Model["nodes"].([][]float64)[n][2]; math.Abs(z-3.1) > 1e-6 {
				t.Errorf("shared node %d at z %g", n, z)
			}
		}
	}
	if shared < 9 {
		t.Errorf("%d nodes shared by the wall and the slab, want at least 9", shared)
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"elements": "Losa", "p": -5000}},
	})
	if got := res.Summary.Reactions["fz"]; math.Abs(got-5000*4*3) > 1e-6*5000*4*3 {
		t.Errorf("vertical reaction %g, want %g", got, 5000*4*3.0)
	}
}

func TestSceneRigidBlock(t *testing.T) {
	r := fromScene(t, SceneOptions{},
		testSolid{name: "Zapata", material: "HA-25", c: vec3{0, 0, 0.25}, size: vec3{1, 1, 0.5}},
		testSolid{name: "Pilar", material: "S275", c: vec3{0, 0, 2}, size: vec3{0.2, 0.2, 3}},
		testSolid{name: "Adorno", material: "HA-25", c: vec3{5, 5, 0.25}, size: vec3{0.5, 0.5, 0.5}},
	)
	if o := reportObject(t, r, "Zapata"); o.Role != "rigid" || len(o.Joined) != 1 {
		t.Errorf("block: %+v", o)
	}
	if o := reportObject(t, r, "Adorno"); o.Role != "ignored" {
		t.Errorf("a block alone: %+v", o)
	}
	masses, _ := r.Model["masses"].([]any)
	if len(masses) != 1 {
		t.Fatalf("masses %v", masses)
	}
	k, _ := usualMaterial("HA-25")
	if m := masses[0].(map[string]any)["m"].(float64); math.Abs(m-k.Rho*0.5) > 1e-3*m {
		t.Errorf("mass %g, want %g", m, k.Rho*0.5)
	}
	// the column keeps its bottom at the top of the block, joined to its centre with an offset
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "Zapata", "fix": "fixed"}},
		"loads":    []any{map[string]any{"nodes": "Pilar.end", "fx": 1000}},
	})
	// the moment at the centre of the block: 1000 N at 3.5 − 0.25 m above it
	got := 0.0
	for _, m := range res.Reactions["my"] {
		got += m
	}
	if math.Abs(math.Abs(got)-1000*3.25) > 1 {
		t.Errorf("moment at the block %g, want ±3250", got)
	}
}

func TestSceneLateralJoint(t *testing.T) {
	// a leg beside a rail: their axes do not meet, they are joined with an offset
	r := fromScene(t, SceneOptions{},
		testSolid{name: "Pata", material: "S275", c: vec3{0, 0, 0.5}, size: vec3{0.04, 0.04, 1}},
		testSolid{name: "Travesano", material: "S275", c: vec3{0.04, 0.5, 0.8}, size: vec3{0.04, 1.04, 0.04}},
	)
	if o := reportObject(t, r, "Pata"); len(o.Joined) != 1 {
		t.Fatalf("leg: %+v", o)
	}
	found := false
	for _, p := range r.Model["properties"].([]any) {
		if _, ok := p.(map[string]any)["offset"]; ok {
			found = true
		}
	}
	if !found {
		t.Errorf("no offset in %v", r.Model["properties"])
	}
	solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"nodes": "Travesano.end", "fz": -100}},
	})
}

func TestSceneSections(t *testing.T) {
	r := fromScene(t, SceneOptions{},
		testSolid{name: "Redondo", material: "S275", c: vec3{0, 0, 1}, size: vec3{0.1, 0.1, 2}, cylinder: true, axis: 2},
		testSolid{name: "Tubo", material: "S275", c: vec3{3, 0, 1}, size: vec3{0.2, 0.2, 3}, cylinder: true, tube: 0.01, axis: 0},
		testSolid{name: "Viga", material: "S275", c: vec3{0, 3, 1}, size: vec3{0.1, 3, 0.3}, rz: 0.3},
		testSolid{name: "Chapa", material: "S275", c: vec3{0, 6, 1}, size: vec3{2, 1.5, 0.01}},
		testSolid{name: "Bloque", material: "S275", c: vec3{0, 9, 1}, size: vec3{1, 1, 0.5}},
		testSolid{name: "Forzada", material: "S275", c: vec3{0, 12, 1}, size: vec3{0.5, 0.5, 3}, extras: map[string]any{"fem_role": "frame"}},
	)
	if o := reportObject(t, r, "Redondo"); o.Role != "frame" || !strings.Contains(js(o.Section), `"circle":0.1`) {
		t.Errorf("round bar: %+v %s", o, js(o.Section))
	}
	if o := reportObject(t, r, "Tubo"); o.Role != "frame" || !strings.Contains(js(o.Section), `"tube":[0.2,0.01]`) {
		t.Errorf("tube: %+v %s", o, js(o.Section))
	}
	o := reportObject(t, r, "Viga")
	if o.Role != "frame" || js(o.Section) != `{"rect":[0.1,0.3]}` {
		t.Errorf("beam: %+v %s", o, js(o.Section))
	}
	// its height (0.3 m) is vertical: the orientation is z
	for _, p := range r.Model["properties"].([]any) {
		if p := p.(map[string]any); p["elements"] == "Viga" {
			if or := p["orientation"].([]float64); math.Abs(math.Abs(or[2])-1) > 1e-9 {
				t.Errorf("orientation of the beam %v", or)
			}
		}
	}
	if o := reportObject(t, r, "Chapa"); o.Role != "shell" || js(o.Section) != `{"t":0.01}` {
		t.Errorf("plate: %+v", o)
	}
	if o := reportObject(t, r, "Bloque"); o.Role != "ignored" {
		t.Errorf("a block alone: %+v", o)
	}
	if o := reportObject(t, r, "Forzada"); o.Role != "frame" {
		t.Errorf("forced role: %+v", o)
	}
}

func TestSceneMaterials(t *testing.T) {
	for name, want := range map[string]string{"Acero.003": "M002", "Hormigon_HA-30": "M024", "Pintura_acero": "M002", "Aluminio": "M011"} {
		if k, _ := resolveMaterial(name); k == nil || k.ID != want {
			t.Errorf("%s: %v, want %s", name, k, want)
		}
	}
	for _, name := range []string{"Nogal", "Material.001", ""} {
		if k, _ := resolveMaterial(name); k != nil {
			t.Errorf("%s: %s", name, k.ID)
		}
	}
	solids := []testSolid{
		{name: "A", material: "Nogal", c: vec3{0, 0, 1}, size: vec3{0.1, 0.1, 2}},
		{name: "B", c: vec3{0, 1, 1}, size: vec3{0.1, 0.1, 2}},
	}
	r := fromScene(t, SceneOptions{}, solids...)
	if len(r.Report.Missing) != 2 || r.Report.Materials["Nogal"] != "" {
		t.Errorf("missing %v, materials %v", r.Report.Missing, r.Report.Materials)
	}
	r = fromScene(t, SceneOptions{Materials: map[string]any{"Nogal": "C24", "B": map[string]any{"E": 1e10, "nu": 0.3, "rho": 500}}}, solids...)
	if len(r.Report.Missing) != 0 || r.Model["materials"].(map[string]any)["C24"] != "C24" {
		t.Errorf("missing %v, materials %v", r.Report.Missing, r.Model["materials"])
	}
}

func TestSceneReader(t *testing.T) {
	// a node with its own translation and a turned mesh
	r := fromScene(t, SceneOptions{}, testSolid{name: "Barra", material: "S275", c: vec3{1, 2, 3}, size: vec3{4, 0.2, 0.2}, rz: math.Pi / 4, trs: true})
	o := reportObject(t, r, "Barra")
	if o.Role != "frame" || math.Abs(o.Size[0]-4) > 1e-6 {
		t.Fatalf("%+v", o)
	}
	nodes := r.Model["nodes"].([][]float64)
	h := 2 / math.Sqrt2
	for _, p := range []vec3{{1 - h, 2 - h, 3}, {1 + h, 2 + h, 3}} {
		nodeAt(t, r, p, 1e-5)
	}
	if len(nodes) != 2 {
		t.Errorf("nodes %v", nodes)
	}
	if _, err := FromScene([]byte("not a glb"), SceneOptions{}); err == nil {
		t.Error("no error for a file that is not a glb")
	}
}

// A table made and exported by Blender 5.2 (testdata/scene_table.glb): a steel top on four legs (two with their scale
// applied, two with it in the transform), a rail under the top turned 90° about z, a granite base on the top (a
// block) and a wooden box marked fem_role = ignore.
func TestSceneFromBlender(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_table.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"Tablero": "shell", "Pata_1": "frame", "Pata_2": "frame", "Pata_3": "frame", "Pata_4": "frame",
		"Travesano": "frame", "Peana": "rigid", "Caja": "ignored"}
	for name, role := range want {
		if o := reportObject(t, r, name); o.Role != role {
			t.Errorf("%s: %+v, want %s", name, o, role)
		}
	}
	if o := reportObject(t, r, "Travesano"); len(o.Joined) != 3 || js(o.Section) != `{"rect":[0.04,0.06]}` {
		t.Errorf("rail: %+v %s", o, js(o.Section))
	}
	if len(r.Report.Missing) > 0 {
		t.Errorf("missing %v (materials %v)", r.Report.Missing, r.Report.Materials)
	}
	// the legs reach the mid-plane of the top
	for _, p := range []vec3{{-0.75, -0.4, 0.765}, {0.75, 0.4, 0.765}, {-0.75, -0.4, 0}} {
		nodeAt(t, r, p, 1e-5)
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"gravity": []float64{0, 0, -9.81}}},
	})
	steel, _ := usualMaterial("S275")
	granite, _ := usualMaterial("granito")
	weight := 9.81 * (steel.Rho*(1.6*0.9*0.03+4*0.05*0.05*0.765+1.5*0.04*0.06) + granite.Rho*0.25*0.25*0.1)
	if got := res.Summary.Reactions["fz"]; math.Abs(got-weight) > 0.03*weight {
		t.Errorf("vertical reaction %g, want about %g", got, weight)
	}
}

// shellArea is the area of the elements of a set of shells, and whether every one is inside where.
func shellArea(t *testing.T, r *SceneModel, set string, where func(c vec3) bool) float64 {
	t.Helper()
	nodes := r.Model["nodes"].([][]float64)
	els := r.Model["elements"].([][]int)
	area := 0.0
	for _, e := range r.Model["elementSets"].(map[string]any)[set].([]int) {
		n := els[e]
		a, b, c := vec3(nodes[n[0]][:3]), vec3(nodes[n[1]][:3]), vec3(nodes[n[2]][:3])
		area += b.sub(a).cross(c.sub(a)).norm() / 2
		if !where(a.add(b).add(c).scale(1.0 / 3)) {
			t.Errorf("an element of %s at %v", set, a.add(b).add(c).scale(1.0/3))
		}
	}
	return area
}

// An L-shaped slab with a hole, on columns: its mesh follows its outline and leaves the hole empty.
func TestScenePolygonalPlate(t *testing.T) {
	// an L of 6 × 4 m without its corner of 3 × 2, and a hole of 1 × 1 at (1..2, 1..2), as Blender's faces
	cells := [][4][2]float64{
		{{0, 0}, {1, 0}, {1, 1}, {0, 1}}, {{1, 0}, {2, 0}, {2, 1}, {1, 1}}, {{2, 0}, {6, 0}, {6, 1}, {2, 1}},
		{{0, 1}, {1, 1}, {1, 2}, {0, 2}}, {{2, 1}, {6, 1}, {6, 2}, {2, 2}},
		{{0, 2}, {1, 2}, {1, 4}, {0, 4}}, {{1, 2}, {2, 2}, {2, 4}, {1, 4}}, {{2, 2}, {3, 2}, {3, 4}, {2, 4}},
	}
	solids := []testSolid{{name: "Losa", material: "HA-25", c: vec3{0, 0, 3.1}, size: vec3{0, 0, 0.2}, cells: cells}}
	for _, p := range [][2]float64{{0.15, 0.15}, {5.85, 0.15}, {5.85, 1.85}, {2.85, 3.85}, {0.15, 3.85}, {2.85, 1.85}} {
		solids = append(solids, testSolid{name: "Pilar", material: "HA-25", c: vec3{p[0], p[1], 1.5}, size: vec3{0.3, 0.3, 3}})
	}
	r := fromScene(t, SceneOptions{ShellSize: 0.4}, solids...)
	o := reportObject(t, r, "Losa")
	if o.Role != "shell" || len(o.Joined) != 6 || !strings.Contains(o.Note, "outline") {
		t.Errorf("slab: %+v", o)
	}
	inL := func(c vec3) bool {
		x, y := c[0], c[1]
		in := x > 0 && y > 0 && (y < 2 && x < 6 || x < 3 && y < 4)
		hole := x > 1 && x < 2 && y > 1 && y < 2
		return in && !hole
	}
	want := 6*2 + 3*2 - 1.0
	if a := shellArea(t, r, "Losa", inL); math.Abs(a-want) > 1e-6 {
		t.Errorf("area %g, want %g", a, want)
	}
	// the corners of the outline and of the hole are nodes
	for _, p := range []vec3{{3, 2, 3.1}, {1, 1, 3.1}, {2, 2, 3.1}, {6, 0, 3.1}} {
		nodeAt(t, r, p, 1e-5)
	}
	nodeAt(t, r, vec3{2.85, 1.85, 3.1}, 1e-5) // a column at its own point
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"elements": "Losa", "p": -5000}},
	})
	if got := res.Summary.Reactions["fz"]; math.Abs(got-5000*want) > 1e-6*5000*want {
		t.Errorf("vertical reaction %g, want %g", got, 5000*want)
	}
}

// A wall across a slab, oblique to its edges, and a beam on a plate along its diagonal: joined all along.
func TestSceneObliqueJoints(t *testing.T) {
	r := fromScene(t, SceneOptions{ShellSize: 0.4},
		testSolid{name: "Losa", material: "HA-30", c: vec3{0, 0, 3.1}, size: vec3{8, 6, 0.2}},
		testSolid{name: "Muro", material: "HA-30", c: vec3{0, 0, 1.5}, size: vec3{5, 0.2, 3}, rz: 0.5},
		testSolid{name: "Chapa", material: "S275", c: vec3{20, 0, 0}, size: vec3{3, 2, 0.01}},
		testSolid{name: "Diagonal", material: "S275", c: vec3{20, 0, 0.055}, size: vec3{3, 0.1, 0.1}, rz: math.Atan2(2, 3)},
	)
	if len(r.Report.Warnings) > 0 {
		t.Errorf("warnings %v", r.Report.Warnings)
	}
	sets := r.Model["sets"].(map[string]any)
	nodes := r.Model["nodes"].([][]float64)
	slab := map[int]bool{}
	for _, n := range sets["Losa"].([]int) {
		slab[n] = true
	}
	shared := 0
	for _, n := range sets["Muro"].([]int) {
		if slab[n] {
			shared++
			// on the line of the wall, at the mid-plane of the slab
			p := vec3(nodes[n][:3])
			if d := math.Abs(-math.Sin(0.5)*p[0] + math.Cos(0.5)*p[1]); d > 1e-5 || math.Abs(p[2]-3.1) > 1e-6 {
				t.Errorf("shared node %d at %v", n, p)
			}
		}
	}
	if shared < 12 {
		t.Errorf("%d nodes shared by the wall and the slab, want at least 12 (5 m every 0.4)", shared)
	}
	if o := reportObject(t, r, "Diagonal"); o.Role != "frame" || o.Elements < 8 {
		t.Errorf("the diagonal: %+v", o)
	}
	if a := shellArea(t, r, "Losa", func(vec3) bool { return true }); math.Abs(a-48) > 1e-6 {
		t.Errorf("area of the slab %g", a)
	}
	solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}, map[string]any{"nodes": "Chapa", "fix": "fixed"}},
		"loads":    []any{map[string]any{"gravity": []float64{0, 0, -9.81}}},
	})
}

// Two plates side by side in one plane, the side of one longer than that of the other: joined where they meet.
func TestSceneSideBySide(t *testing.T) {
	r := fromScene(t, SceneOptions{ShellSize: 0.25},
		testSolid{name: "A", material: "S275", c: vec3{0, 0, 1}, size: vec3{2, 4, 0.02}},
		testSolid{name: "B", material: "S275", c: vec3{2, 0.5, 1}, size: vec3{2, 2, 0.02}},
	)
	sets := r.Model["sets"].(map[string]any)
	a := map[int]bool{}
	for _, n := range sets["A"].([]int) {
		a[n] = true
	}
	shared := 0
	for _, n := range sets["B"].([]int) {
		if a[n] {
			shared++
		}
	}
	if shared != 9 {
		t.Errorf("%d nodes shared, want 9 (2 m every 0.25)", shared)
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "A", "fix": "fixed"}},
		"loads":    []any{map[string]any{"elements": "B", "p": -1000}},
	})
	if got := res.Summary.Reactions["fz"]; math.Abs(got-4000) > 1e-6*4000 {
		t.Errorf("vertical reaction %g, want 4000", got)
	}
}
