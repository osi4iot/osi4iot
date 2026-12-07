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
	// a solid swept along these points (in place, c not added): a rectangle size[0] (across, along the first normal,
	// y for a curve in a vertical plane xz) × size[1]; with cylinder, a circle of diameter size[0] (a tube with tube)
	sweep []vec3
	// a hollow sphere of this outer radius, with walls of tube, about c
	sphere float64
}

func (s testSolid) sphereMesh() (pts []vec3, tris [][3]int) {
	const lat, lon = 24, 48
	for e, R := range []float64{s.sphere, s.sphere - s.tube} {
		o := len(pts)
		pts = append(pts, vec3{0, 0, -R})
		for i := 1; i < lat; i++ {
			th := -math.Pi/2 + math.Pi*float64(i)/lat
			for j := 0; j < lon; j++ {
				ph := 2 * math.Pi * float64(j) / lon
				pts = append(pts, vec3{R * math.Cos(th) * math.Cos(ph), R * math.Cos(th) * math.Sin(ph), R * math.Sin(th)})
			}
		}
		pts = append(pts, vec3{0, 0, R})
		top := len(pts) - 1
		at := func(i, j int) int { return o + 1 + (i-1)*lon + (j % lon) }
		add := func(a, b, c int) {
			if e == 1 {
				b, c = c, b // the inner side faces in
			}
			tris = append(tris, [3]int{a, b, c})
		}
		for j := 0; j < lon; j++ {
			add(o, at(1, j+1), at(1, j))
			add(top, at(lat-1, j), at(lat-1, j+1))
			for i := 1; i+1 < lat; i++ {
				add(at(i, j), at(i, j+1), at(i+1, j+1))
				add(at(i, j), at(i+1, j+1), at(i+1, j))
			}
		}
	}
	return pts, tris
}

func (s testSolid) sweepMesh() (pts []vec3, tris [][3]int) {
	var ring [][2]float64
	var inner [][2]float64
	if s.cylinder {
		for i := 0; i < 24; i++ {
			a := 2 * math.Pi * float64(i) / 24
			ring = append(ring, [2]float64{s.size[0] / 2 * math.Cos(a), s.size[0] / 2 * math.Sin(a)})
			if s.tube > 0 {
				r := s.size[0]/2 - s.tube
				inner = append(inner, [2]float64{r * math.Cos(a), r * math.Sin(a)})
			}
		}
	} else {
		b, h := s.size[0]/2, s.size[1]/2
		ring = [][2]float64{{-b, -h}, {b, -h}, {b, h}, {-b, h}}
	}
	sweep := s.sweep
	closed := sweep[0].sub(sweep[len(sweep)-1]).norm() < 1e-9 // a ring: no ends
	if closed {
		sweep = sweep[:len(sweep)-1]
	}
	n := len(sweep)
	tangent := func(i int) vec3 {
		d := sweep[min(n-1, i+1)].sub(sweep[max(0, i-1)])
		if closed {
			d = sweep[(i+1)%n].sub(sweep[(i+n-1)%n])
		}
		return d.scale(1 / d.norm())
	}
	n1 := vec3{0, 1, 0}
	if math.Abs(tangent(0).dot(n1)) > 0.9 {
		n1 = vec3{0, 0, 1}
	}
	var rings [][2]int // first point of each ring: outer, inner
	for i, p := range sweep {
		t := tangent(i)
		n1 = n1.sub(t.scale(n1.dot(t)))
		n1 = n1.scale(1 / n1.norm())
		n2 := t.cross(n1)
		r := [2]int{len(pts), -1}
		for _, q := range ring {
			pts = append(pts, p.add(n1.scale(q[0])).add(n2.scale(q[1])))
		}
		if inner != nil {
			r[1] = len(pts)
			for _, q := range inner {
				pts = append(pts, p.add(n1.scale(q[0])).add(n2.scale(q[1])))
			}
		}
		rings = append(rings, r)
	}
	m := len(ring)
	band := func(a, b int, flip bool) {
		for k := 0; k < m; k++ {
			i, j := a+k, a+(k+1)%m
			x, y := b+k, b+(k+1)%m
			if flip {
				tris = append(tris, [3]int{i, y, j}, [3]int{i, x, y})
			} else {
				tris = append(tris, [3]int{i, j, y}, [3]int{i, y, x})
			}
		}
	}
	for i := 0; i+1 < n; i++ {
		band(rings[i][0], rings[i+1][0], false)
		if inner != nil {
			band(rings[i][1], rings[i+1][1], true)
		}
	}
	if closed {
		band(rings[n-1][0], rings[0][0], false)
		if inner != nil {
			band(rings[n-1][1], rings[0][1], true)
		}
		return pts, tris
	}
	for e, r := range []([2]int){rings[0], rings[n-1]} {
		if inner != nil {
			band(r[0], r[1], e == 1)
			continue
		}
		c := len(pts)
		var sum vec3
		for k := 0; k < m; k++ {
			sum = sum.add(pts[r[0]+k])
		}
		pts = append(pts, sum.scale(1/float64(m)))
		for k := 0; k < m; k++ {
			i, j := r[0]+k, r[0]+(k+1)%m
			if e == 0 {
				tris = append(tris, [3]int{c, j, i})
			} else {
				tris = append(tris, [3]int{c, i, j})
			}
		}
	}
	return pts, tris
}

// arc is a curve: the points of an arc of radius R about c in the plane of u and v, from angle a0 to a1.
func arc(c, u, v vec3, R, a0, a1 float64, n int) []vec3 {
	var out []vec3
	for i := 0; i <= n; i++ {
		a := a0 + (a1-a0)*float64(i)/float64(n)
		out = append(out, c.add(u.scale(R*math.Cos(a))).add(v.scale(R*math.Sin(a))))
	}
	return out
}

func (s testSolid) mesh() (pts []vec3, tris [][3]int) {
	if len(s.sweep) > 0 {
		return s.sweepMesh()
	}
	if s.sphere > 0 {
		pts, tris = s.sphereMesh()
		for i := range pts {
			pts[i] = pts[i].add(s.c)
		}
		return pts, tris
	}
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
	best, bd := -1, tol
	for i, q := range r.Model["nodes"].([][]float64) {
		if d := (vec3{q[0], q[1], q[2]}).sub(p).norm(); d <= bd {
			best, bd = i, d
		}
	}
	if best < 0 {
		t.Fatalf("no node at %v; nodes %v", p, r.Model["nodes"])
	}
	return best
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

func elementsOf(r *SceneModel, set string) []int {
	return r.Model["elementSets"].(map[string]any)[set].([]int)
}

// An arch of a bent tube standing on the ground, with a tie between its legs: a curved bar along its axis, the tie
// joined to it at both ends.
func TestSceneCurvedArch(t *testing.T) {
	R := 1.0
	r := fromScene(t, SceneOptions{},
		testSolid{name: "Arco", material: "S275", cylinder: true, size: vec3{0.06, 0.06}, tube: 0.004,
			sweep: arc(vec3{0, 0, 0}, vec3{1, 0, 0}, vec3{0, 0, 1}, R, 0, math.Pi, 72)},
		testSolid{name: "Tirante", material: "S275", c: vec3{0, 0, 0.6}, size: vec3{2*math.Sqrt(R*R-0.36) - 0.06, 0.02, 0.02}},
	)
	o := reportObject(t, r, "Arco")
	tube, _ := o.Section.(map[string]any)["tube"].([]float64)
	if o.Role != "frame" || len(tube) != 2 || math.Abs(tube[0]-0.06) > 0.01*0.06 || math.Abs(tube[1]-0.004) > 0.01*0.004 || !strings.Contains(o.Note, "curved") || o.Elements < 24 {
		t.Fatalf("the arch: %+v %s", o, js(o.Section))
	}
	if tie := reportObject(t, r, "Tirante"); len(tie.Joined) != 1 {
		t.Errorf("the tie: %+v", tie)
	}
	joints := 0
	for _, j := range r.Report.Joints {
		if j.A == "Arco" && j.B == "Tirante" {
			joints++
		}
	}
	if joints != 2 {
		t.Errorf("%d joints of the tie to the arch, want 2: %+v", joints, r.Report.Joints)
	}
	// (between two rings of the mesh, 2.5° apart, its faces are 0.24 mm inside the tube: the section is 0.4% less)
	// on its axis: the feet; the top, between two nodes
	for _, p := range []vec3{{R, 0, 0}, {-R, 0, 0}} {
		nodeAt(t, r, p, 0.002)
	}
	nodeAt(t, r, vec3{0, 0, R}, 0.08)
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"nodes": map[string]any{"near": []float64{0, 0, R}}, "fz": -1000}},
	})
	if got := res.Summary.Reactions["fz"]; math.Abs(got-1000) > 1e-6*1000 {
		t.Errorf("vertical reaction %g, want 1000", got)
	}
	// an arch: its feet push out
	var fx []float64
	for _, f := range res.Reactions["fx"] {
		fx = append(fx, f)
	}
	if len(fx) != 2 || math.Abs(fx[0]+fx[1]) > 1e-6*1000 || math.Abs(fx[0]) < 50 {
		t.Errorf("horizontal reactions %v", fx)
	}
}

// A seat on two curved legs of rectangular section (a sledge chair): the legs reach the seat and the ground.
func TestSceneCurvedLegs(t *testing.T) {
	var solids []testSolid
	solids = append(solids, testSolid{name: "Asiento", material: "S275", c: vec3{0, 0, 0.46}, size: vec3{0.5, 0.5, 0.02}})
	for i, y := range []float64{-0.2, 0.2} {
		// from under the seat, down in a quarter of a circle of 0.45 m to the floor
		solids = append(solids, testSolid{name: []string{"PataI", "PataD"}[i], material: "S275", size: vec3{0.03, 0.04},
			sweep: arc(vec3{-0.2, y, 0.45 + 0.02}, vec3{0, 0, -1}, vec3{1, 0, 0}, 0.45, 0, math.Pi/2, 40)})
	}
	r := fromScene(t, SceneOptions{}, solids...)
	for _, name := range []string{"PataI", "PataD"} {
		o := reportObject(t, r, name)
		// 0.03 across the plane of the curve (local y, its normal), 0.04 in it
		if o.Role != "frame" || js(o.Section) != `{"rect":[0.04,0.03]}` || len(o.Joined) != 1 {
			t.Errorf("%s: %+v %s", name, o, js(o.Section))
		}
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"elements": "Asiento", "p": -4000}},
	})
	if got := res.Summary.Reactions["fz"]; math.Abs(got-1000) > 1e-6*1000 {
		t.Errorf("vertical reaction %g, want 1000", got)
	}
	// the curve and its length: the quarter of a circle, about 0.707 m
	length := 0.0
	nodes := r.Model["nodes"].([][]float64)
	els := r.Model["elements"].([][]int)
	for _, e := range elementsOf(r, "PataI") {
		a, b := vec3(nodes[els[e][0]][:3]), vec3(nodes[els[e][1]][:3])
		length += b.sub(a).norm()
	}
	if math.Abs(length-0.45*math.Pi/2) > 0.03 {
		t.Errorf("length of the leg %g, want about %g", length, 0.45*math.Pi/2)
	}
}

// A helix of rectangular section: each element with the orientation of its section; a ring is not a bar.
func TestSceneCurvedHelix(t *testing.T) {
	var helix []vec3
	for i := 0; i <= 120; i++ {
		a := 2 * math.Pi * float64(i) / 60
		helix = append(helix, vec3{0.5 * math.Cos(a), 0.5 * math.Sin(a), 0.1 + 0.15*a})
	}
	r := fromScene(t, SceneOptions{},
		testSolid{name: "Helice", material: "S275", size: vec3{0.04, 0.02}, sweep: helix},
		testSolid{name: "Base", material: "HA-25", c: vec3{0.5, 0, 0.05}, size: vec3{0.3, 0.3, 0.1}},
	)
	o := reportObject(t, r, "Helice")
	if o.Role != "frame" || o.Elements < 40 {
		t.Fatalf("the helix: %+v", o)
	}
	oriented := 0
	for _, p := range r.Model["properties"].([]any) {
		if p := p.(map[string]any); p["orientation"] != nil {
			if _, ok := p["elements"].(int); ok {
				oriented++
			}
		}
	}
	if oriented != o.Elements {
		t.Errorf("%d elements with their own orientation, want %d", oriented, o.Elements)
	}
	solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "Base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"gravity": []float64{0, 0, -9.81}}},
	})
	// a slender hoop is a ring (a closed bar); a wide flat one (a washer, not k times longer than wide) a plate
	ring := fromScene(t, SceneOptions{}, testSolid{name: "Aro", material: "S275", size: vec3{0.06, 0.01},
		sweep: arc(vec3{0, 0, 0}, vec3{1, 0, 0}, vec3{0, 1, 0}, 0.5, 0, 2*math.Pi, 96)})
	if o := reportObject(t, ring, "Aro"); o.Role != "frame" || !strings.Contains(o.Note, "a ring") {
		t.Errorf("a hoop: %+v", o)
	}
	washer := fromScene(t, SceneOptions{}, testSolid{name: "Arandela", material: "S275", size: vec3{0.01, 0.4},
		sweep: arc(vec3{0, 0, 0}, vec3{1, 0, 0}, vec3{0, 1, 0}, 0.5, 0, 2*math.Pi, 96)})
	if o := reportObject(t, washer, "Arandela"); o.Role != "shell" {
		t.Errorf("a washer: %+v", o)
	}
}

// A cantilever chair made and exported by Blender 5.2 (testdata/scene_cantilever.glb): each side a steel tube of 25 mm
// bent along a bezier curve (with a round bevel, converted to a mesh: floor runner, front bend, upright, seat rail),
// an aluminium seat on the rails and a straight crossbar between the runners.
func TestSceneCurvedFromBlender(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_cantilever.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{})
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Lateral_Izq", "Lateral_Der"} {
		o := reportObject(t, r, name)
		D, _ := o.Section.(map[string]any)["circle"].(float64)
		if o.Role != "frame" || math.Abs(D-0.025) > 0.001 || js(o.Joined) != `["Asiento","Travesano"]` || o.Elements < 20 {
			t.Errorf("%s: %+v", name, o)
		}
	}
	if len(r.Report.Missing) > 0 || len(r.Report.Warnings) > 0 {
		t.Errorf("missing %v, warnings %v", r.Report.Missing, r.Report.Warnings)
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"elements": "Asiento", "p": -1000}},
	})
	want := 1000 * 0.5 * 0.44
	if got := res.Summary.Reactions["fz"]; math.Abs(got-want) > 1e-6*want {
		t.Errorf("vertical reaction %g, want %g", got, want)
	}
	// a cantilever: the seat goes down, carried by the bends
	if uz := res.Summary.Max["uz"]; uz.Value >= 0 {
		t.Errorf("the seat does not go down: %+v", uz)
	}
}

// A barrel vault on two walls: a curved shell on its mid-surface, glued to the walls along its springings.
func TestSceneCurvedVault(t *testing.T) {
	r := fromScene(t, SceneOptions{},
		testSolid{name: "Boveda", material: "HA-25", size: vec3{6, 0.1}, sweep: arc(vec3{0, 0, 0}, vec3{1, 0, 0}, vec3{0, 0, 1}, 3, 0, math.Pi, 48)},
		testSolid{name: "MuroA", material: "HA-25", c: vec3{3, 0, -1.5}, size: vec3{0.2, 6, 3}},
		testSolid{name: "MuroB", material: "HA-25", c: vec3{-3, 0, -1.5}, size: vec3{0.2, 6, 3}},
	)
	o := reportObject(t, r, "Boveda")
	th, _ := o.Section.(map[string]any)["t"].(float64)
	if o.Role != "shell" || math.Abs(th-0.1) > 1e-3 || !strings.Contains(o.Note, "curved") || js(o.Joined) != `["MuroA","MuroB"]` {
		t.Fatalf("the vault: %+v", o)
	}
	// on its mid-surface: the crown at z = 3 (the outer side is at 3.05)
	top := math.Inf(-1)
	for _, n := range r.Model["sets"].(map[string]any)["Boveda"].([]int) {
		top = math.Max(top, r.Model["nodes"].([][]float64)[n][2])
	}
	near(t, "crown", top, 3, 0.002)
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"elements": "Boveda", "p": -1000}},
	})
	// the pressure on a half cylinder: its plan, 6 × 6 m
	if got := math.Abs(res.Summary.Reactions["fz"]); math.Abs(got-36000) > 1e-4*36000 {
		t.Errorf("vertical reaction %g, want 36000", got)
	}
}

// A spherical tank on four columns that reach its bottom.
func TestSceneCurvedTank(t *testing.T) {
	solids := []testSolid{{name: "Deposito", material: "S275", c: vec3{0, 0, 2}, sphere: 1, tube: 0.02}}
	top := 2 - math.Sqrt(0.5)
	for _, p := range [][2]float64{{0.5, 0.5}, {-0.5, 0.5}, {-0.5, -0.5}, {0.5, -0.5}} {
		solids = append(solids, testSolid{name: "Pilar", material: "S275", c: vec3{p[0], p[1], top / 2}, size: vec3{0.1, 0.1, top}})
	}
	r := fromScene(t, SceneOptions{}, solids...)
	o := reportObject(t, r, "Deposito")
	th, _ := o.Section.(map[string]any)["t"].(float64)
	if o.Role != "shell" || math.Abs(th-0.02) > 1e-3 || len(o.Joined) != 4 {
		t.Fatalf("the tank: %+v", o)
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"gravity": []float64{0, 0, -9.81}}},
	})
	steel, _ := usualMaterial("S275")
	R := 1 - 0.01
	want := steel.Rho * 9.81 * (4*math.Pi*R*R*0.02 + 4*0.1*0.1*top)
	if got := res.Summary.Reactions["fz"]; math.Abs(got-want) > 0.03*want {
		t.Errorf("vertical reaction %g, want about %g", got, want)
	}
}

// Curved shells made and exported by Blender 5.2 (testdata/scene_shells.glb), given their thickness with Solidify: a
// barrel vault (half a cylinder of 3 m, 0.1 m) on two walls, and a spherical tank (1 m, 0.02 m) on four legs.
func TestSceneShellsFromBlender(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_shells.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{})
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]float64{"Boveda": 0.1, "Deposito": 0.02} {
		o := reportObject(t, r, name)
		th, _ := o.Section.(map[string]any)["t"].(float64)
		if o.Role != "shell" || math.Abs(th-want) > 1e-3*want || !strings.Contains(o.Note, "curved") {
			t.Errorf("%s: %+v", name, o)
		}
	}
	if o := reportObject(t, r, "Deposito"); len(o.Joined) != 4 {
		t.Errorf("the tank: %+v", o)
	}
	supports := []any{map[string]any{"nodes": "base", "fix": "fixed"}}
	for _, p := range [][2]float64{{10.5, 0.5}, {9.5, 0.5}, {9.5, -0.5}, {10.5, -0.5}} {
		supports = append(supports, map[string]any{"nodes": map[string]any{"near": []float64{p[0], p[1], 0}}, "fix": "fixed"})
	}
	res := solveScene(t, r, map[string]any{"supports": supports, "loads": []any{map[string]any{"gravity": []float64{0, 0, -9.81}}}})
	concrete, _ := usualMaterial("HA-25")
	steel, _ := usualMaterial("S275")
	top := 2 - math.Sqrt(0.5)
	weight := 9.81 * (concrete.Rho*(math.Pi*3*6*0.1+2*6*3*0.2) + steel.Rho*(4*math.Pi*0.99*0.99*0.02+4*0.1*0.1*top))
	if got := res.Summary.Reactions["fz"]; math.Abs(got-weight) > 0.03*weight {
		t.Errorf("vertical reaction %g, want about %g", got, weight)
	}
}

func solidVolume(t *testing.T, r *SceneModel, name string) float64 {
	t.Helper()
	nodes := r.Model["nodes"].([][]float64)
	elems := r.Model["elements"].([][]int)
	v := 0.0
	for _, e := range elementsOf(r, name) {
		p := make([]vec3, 4)
		for i, n := range elems[e] {
			p[i] = vec3{nodes[n][0], nodes[n][1], nodes[n][2]}
		}
		v += tetVolume(p, [4]int{0, 1, 2, 3})
	}
	return v
}

// A column on a footing meshed as a solid: the column reaches it with arms, and it stands on its base.
func TestSceneSolidFooting(t *testing.T) {
	r := fromScene(t, SceneOptions{Roles: map[string]string{"Zapata": "solid"}},
		testSolid{name: "Zapata", material: "HA-25", c: vec3{0, 0, 0.25}, size: vec3{1.2, 1, 0.5}},
		testSolid{name: "Pilar", material: "HA-25", c: vec3{0, 0, 2}, size: vec3{0.25, 0.25, 3}},
	)
	o := reportObject(t, r, "Zapata")
	if o.Role != "solid" || js(o.Joined) != `["Pilar"]` || !strings.Contains(o.Note, "(100.0 % of its volume)") {
		t.Fatalf("the footing: %+v", o)
	}
	if v := solidVolume(t, r, "Zapata"); math.Abs(v-0.6) > 1e-6 {
		t.Errorf("volume %g", v)
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"nodes": "Pilar.end", "fx": 1000, "fz": -10000}, map[string]any{"gravity": []float64{0, 0, -9.81}}},
	})
	concrete, _ := usualMaterial("HA-25")
	w := concrete.Rho * 9.81 * (0.6 + 0.25*0.25*3)
	near(t, "reaction", res.Summary.Reactions["fz"], 10000+w, 1e-6)
	near(t, "horizontal", res.Summary.Reactions["fx"], -1000, 1e-6)
	if res.Nodes["vonMises"] == nil {
		t.Error("no stresses in the footing")
	}
}

// Solids of any shape: a cylinder (option solids) keeps its volume; the nodes of its outside go to its surface.
func TestSceneSolidCylinder(t *testing.T) {
	r := fromScene(t, SceneOptions{Solids: true},
		testSolid{name: "Tambor", material: "S275", c: vec3{0, 0, 0.3}, size: vec3{1, 1, 0.6}, cylinder: true, axis: 2},
	)
	o := reportObject(t, r, "Tambor")
	if o.Role != "solid" {
		t.Fatalf("the drum: %+v", o)
	}
	want := math.Pi * 0.25 * 0.6
	if v := solidVolume(t, r, "Tambor"); math.Abs(v-want) > 0.03*want {
		t.Errorf("volume %g, want %g (%s)", v, want, o.Note)
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"gravity": []float64{0, 0, -9.81}}},
	})
	steel, _ := usualMaterial("S275")
	near(t, "weight", res.Summary.Reactions["fz"], steel.Rho*9.81*solidVolume(t, r, "Tambor"), 1e-6)
}

// Two solids one on the other: with the same cubes, their nodes are one; else they are tied.
func TestSceneSolidStack(t *testing.T) {
	for _, top := range []float64{1, 0.65} {
		r := fromScene(t, SceneOptions{Solids: true},
			testSolid{name: "Base", material: "HA-25", c: vec3{0, 0, 0.2}, size: vec3{1, 1, 0.4}},
			testSolid{name: "Bloque", material: "HA-25", c: vec3{0, 0, 0.6}, size: vec3{top, top, 0.4}},
		)
		if o := reportObject(t, r, "Bloque"); o.Role != "solid" || js(o.Joined) != `["Base"]` {
			t.Fatalf("the block: %+v", o)
		}
		ties := r.Model["elementSets"].(map[string]any)["rigid_ties"]
		if top == 1 && ties != nil || top != 1 && ties == nil {
			t.Errorf("plan %g: ties %v", top, ties)
		}
		res := solveScene(t, r, map[string]any{
			"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
			"loads":    []any{map[string]any{"gravity": []float64{0, 0, -9.81}}, map[string]any{"nodes": "Bloque", "fx": 100}},
		})
		concrete, _ := usualMaterial("HA-25")
		near(t, "weight", res.Summary.Reactions["fz"], concrete.Rho*9.81*(0.4+top*top*0.4), 1e-6)
	}
}

// A plate on a solid, and a rigid block on it: they reach it with arms.
func TestSceneSolidWithPlateAndBlock(t *testing.T) {
	r := fromScene(t, SceneOptions{Roles: map[string]string{"Peana": "solid"}},
		testSolid{name: "Peana", material: "HA-25", c: vec3{0, 0, 0.3}, size: vec3{1, 1, 0.6}},
		testSolid{name: "Tablero", material: "S275", c: vec3{0, 0, 0.61}, size: vec3{2, 2, 0.02}},
		testSolid{name: "Motor", material: "S275", c: vec3{0.5, 0, 0.32}, size: vec3{0.3, 0.3, 0.4}},
	)
	if o := reportObject(t, r, "Peana"); o.Role != "solid" || js(o.Joined) != `["Motor","Tablero"]` {
		t.Fatalf("the plinth: %+v", o)
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"elements": "Tablero", "p": -1000}},
	})
	near(t, "reaction", res.Summary.Reactions["fz"], 4000, 1e-6)
}

// A plastic water tank of Blender (testdata/scene_tank.glb): its body a surface without thickness (a cylinder with
// its floor and its lid), two stiffening rings (tori) around it, all of "Plástico azul". The body is a shell on its
// surface whose thickness is to be given, the rings closed curved bars joined to it all around; full of water, the
// wall between the rings swells as a membrane, p·r²/(E·t).
func TestSceneTankFromBlender(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank.glb")
	if err != nil {
		t.Fatal(err)
	}
	// (its wall has 128 sides: rows of 0.6 m are enough, and solve in a second)
	r, err := FromScene(data, SceneOptions{ShellSize: 0.6})
	if err != nil {
		t.Fatal(err)
	}
	body := reportObject(t, r, "Cuerpo principal")
	if body.Role != "shell" || !strings.Contains(body.Note, "open surface") || len(body.Joined) != 2 {
		t.Errorf("the body: %+v", body)
	}
	for _, name := range []string{"Pliegue de refuerzo 1", "Pliegue de refuerzo 2"} {
		o := reportObject(t, r, name)
		if o.Role != "frame" || !strings.Contains(o.Note, "a ring") || js(o.Joined) != `["Cuerpo principal"]` {
			t.Errorf("%s: %+v", name, o)
		}
	}
	if !strings.Contains(r.Report.Materials["Plástico azul"], "HDPE") || js(r.Report.Missing) != `["thickness of Cuerpo principal: sections.t_Cuerpo principal.t"]` {
		t.Errorf("materials %v, missing %v", r.Report.Materials, r.Report.Missing)
	}
	r.Model["sections"].(map[string]any)["t_Cuerpo principal"] = map[string]any{"t": 0.006}
	// the floor, on an elastic ground (Winkler), held across by the supports of its edge
	floor := r.Model["elementSets"].(map[string]any)["base"].([]int)
	if len(floor) < 100 {
		t.Fatalf("the floor: %d elements", len(floor))
	}
	ground := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": []string{"ux", "uy"}}},
		"springs":  []any{map[string]any{"elements": "base", "k": map[string]any{"uz": 50e6}}},
		"loads":    []any{map[string]any{"elements": "Cuerpo principal", "hydrostatic": map[string]any{"level": 1.6, "fluid": []float64{0, 0, 0.5}}}},
	})
	near(t, "water on the ground", ground.Summary.Reactions["fz"], 9810*1.6*math.Pi*1.034*1.034, 0.01)
	level := 1.6
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"elements": "Cuerpo principal", "hydrostatic": map[string]any{"level": level, "fluid": []float64{0, 0, 0.5}}}},
	})
	// the water on the floor (the radius of the wall: the floor goes up to it, with its bevel)
	R := 1.034
	near(t, "water on the floor", res.Summary.Reactions["fz"], 9810*level*math.Pi*R*R, 0.01)
	// the wall half way between the rings (z 0.62 and 1.12)
	z := 0.87
	n := nodeAt(t, r, vec3{R, 0, z}, 0.15)
	p := r.Model["nodes"].([][]float64)[n]
	radial := (res.Nodes["ux"][n]*p[0] + res.Nodes["uy"][n]*p[1]) / math.Hypot(p[0], p[1])
	hdpe, _ := usualMaterial("HDPE")
	near(t, "membrane", radial, 9810*(level-p[2])*R*R/(hdpe.E*0.006), 0.1)
}

// A hoop around a thin cylinder: a ring, a closed curved bar (its start is its end), joined to the wall all around.
func TestSceneRing(t *testing.T) {
	r := fromScene(t, SceneOptions{},
		testSolid{name: "Virola", material: "S275", c: vec3{0, 0, 0.75}, size: vec3{2, 2, 1.5}, cylinder: true, axis: 2, tube: 0.01},
		testSolid{name: "Aro", material: "S275", size: vec3{0.04}, cylinder: true, sweep: arc(vec3{0, 0, 1}, vec3{1, 0, 0}, vec3{0, 1, 0}, 1.02, 0, 2*math.Pi, 96)},
	)
	o := reportObject(t, r, "Aro")
	d, _ := o.Section.(map[string]any)["circle"].(float64)
	if o.Role != "frame" || !strings.Contains(o.Note, "a ring") || math.Abs(d-0.04) > 0.002 || js(o.Joined) != `["Virola"]` {
		t.Fatalf("the hoop: %+v", o)
	}
	sets := r.Model["sets"].(map[string]any)
	if sets["Aro.start"] != sets["Aro.end"] {
		t.Errorf("not closed: %v %v", sets["Aro.start"], sets["Aro.end"])
	}
	if w := reportObject(t, r, "Virola"); w.Role != "shell" {
		t.Errorf("the wall: %+v", w)
	}
	res := solveScene(t, r, map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"gravity": []float64{0, 0, -9.81}}},
	})
	steel, _ := usualMaterial("S275")
	want := steel.Rho * 9.81 * (2*math.Pi*0.995*1.5*0.01 + math.Pi*0.02*0.02*2*math.Pi*1.02)
	near(t, "weight", res.Summary.Reactions["fz"], want, 0.02)
}

// The tank of Blender, solved, is far from the limit of a slide (50 MB): its rings are many short bars, drawn with few stations.
func TestSceneTankViewerSize(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{Thicknesses: map[string]float64{"Cuerpo principal": 0.005}, Materials: map[string]any{"Plástico": "PVC"}})
	if err != nil {
		t.Fatal(err)
	}
	m := map[string]any{}
	for k, v := range r.Model {
		m[k] = v
	}
	m["springs"] = []any{map[string]any{"elements": "base", "k": map[string]any{"ux": 50e6, "uy": 50e6, "uz": 50e6}}}
	m["loads"] = []any{map[string]any{"gravity": []float64{0, 0, -9.81}},
		map[string]any{"elements": "Cuerpo principal", "hydrostatic": map[string]any{"level": 1.6, "fluid": []float64{0, 0, 0.5}}}}
	js, _ := json.Marshal(m)
	var raw any
	_ = json.Unmarshal(js, &raw)
	model, err := Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(context.Background(), model, Options{MaxMemoryMB: 1024}, nil)
	if err != nil {
		t.Fatal(err)
	}
	res, _ := json.Marshal(x.Results)
	if size := len(x.GLB)*3/4 + len(res); size > 12<<20 {
		t.Errorf("the tank takes %.1f MB in the viewer", float64(size)/(1<<20))
	}
}

// A part of a shell with its own thickness: the lid of the tank (one object with its floor and wall).
func TestSceneShellPartThickness(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{Thicknesses: map[string]float64{"Cuerpo principal": 0.005, "Cuerpo principal.top": 0.2}})
	if err != nil {
		t.Fatal(err)
	}
	o := r.Report.Objects[0]
	if o.Parts["top"] == 0 || o.Parts["bottom"] == 0 || o.Parts["sides"] == 0 {
		t.Fatalf("parts %v", o.Parts)
	}
	if s := r.Model["sections"].(map[string]any)["t_Cuerpo principal.top"]; s == nil || s.(map[string]any)["t"] != 0.2 {
		t.Errorf("section of the lid %v", s)
	}
	m, err := ParseJSON([]byte(mustJSON(t, r.Model)))
	if err != nil {
		t.Fatal(err)
	}
	thick, thin := 0, 0
	for _, el := range m.elems {
		if el.sec == nil {
			continue
		}
		switch el.sec.T {
		case 0.2:
			thick++
		case 0.005:
			thin++
		}
	}
	if thick != o.Parts["top"] || thin != o.Parts["bottom"]+o.Parts["sides"] {
		t.Errorf("%d elements 0.2 thick and %d 0.005, parts %v", thick, thin, o.Parts)
	}
	for _, w := range r.Report.Warnings {
		if strings.Contains(w, "thicknesses") {
			t.Error(w)
		}
	}
}

// The tank of Blender in three parts (testdata/scene_tank_parts.glb): its wall an open cylinder, and its floor and lid
// each a dish, a flat face (only the lower one of the floor, the upper one of the lid) with a bevelled rim. The dishes
// are plates of their face, not squares, and the wall, which ends at their rims, is joined to both (their outline at
// the mid-plane is inside the rim); the thicknesses given are those of the three. Full of water, on an elastic ground,
// the model holds.
func TestSceneTankParts(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank_parts.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{Thicknesses: map[string]float64{"Paredes": 0.005, "base": 0.005, "Cubierta": 0.2}, Materials: map[string]any{"Plástico azul": "PVC"}})
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]float64{"base": 0.005, "Cubierta": 0.2, "Paredes": 0.005} {
		o := reportObject(t, r, name)
		if o.Role != "shell" || o.Section.(map[string]any)["t"] != want {
			t.Errorf("%s: %+v", name, o)
		}
		if name != "Paredes" && (!strings.Contains(o.Note, "meshed to its outline") || js(o.Joined) != `["Paredes"]`) {
			t.Errorf("%s: %+v", name, o)
		}
	}
	if w := reportObject(t, r, "Paredes"); js(w.Joined) != `["Cubierta","base"]` {
		t.Errorf("the wall: %+v", w)
	}
	level := 1.5
	res := solveScene(t, r, map[string]any{
		"springs": []any{map[string]any{"elements": "base", "k": map[string]any{"ux": 50e6, "uy": 50e6, "uz": 50e6}}},
		"loads": []any{map[string]any{"gravity": []float64{0, 0, -9.81}},
			map[string]any{"elements": "Paredes", "hydrostatic": map[string]any{"level": level, "fluid": []float64{0, 0, 0.5}}},
			map[string]any{"elements": "base", "hydrostatic": map[string]any{"level": level, "fluid": []float64{0, 0, 0.5}}}},
	})
	near(t, "the ground holds the load", res.Summary.Reactions["fz"], -res.Summary.Applied["fz"], 1e-3)
	// the water on the floor is most of it (its face reaches the radius of the rim, 1.036 m at its mid-plane)
	if water := 9810 * level * math.Pi * 1.03 * 1.03; res.Summary.Reactions["fz"] < water {
		t.Errorf("reactions %g, the water alone %g", res.Summary.Reactions["fz"], water)
	}
}

// The lid of the tank a little smaller, 4 mm short of the wall all around (more than half the thickness of the wall
// and the tolerance): they are apart, and the wall is joined only to the floor.
func TestSceneTankPartsApart(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank_parts.glb")
	if err != nil {
		t.Fatal(err)
	}
	meshes, err := readGLB(data)
	if err != nil {
		t.Fatal(err)
	}
	for i := range meshes {
		if meshes[i].name == "Cubierta" {
			for k, p := range meshes[i].points {
				s := (1.0443 - 0.004) / 1.0443
				meshes[i].points[k] = vec3{p[0] * s, p[1] * s, p[2]}
			}
		}
	}
	b := &sceneBuilder{opts: SceneOptions{Slenderness: 10, Thicknesses: map[string]float64{"Paredes": 0.005}}, reg: map[[3]int64][]int{}}
	r, err := b.build(meshes)
	if err != nil {
		t.Fatal(err)
	}
	if w := reportObject(t, r, "Paredes"); js(w.Joined) != `["base"]` {
		t.Errorf("the wall: %+v", w)
	}
	if lid := reportObject(t, r, "Cubierta"); len(lid.Joined) != 0 {
		t.Errorf("the lid: %+v", lid)
	}
}

// The tank of Blender as three surfaces without thickness (testdata/scene_tank_surfaces.glb): its wall an open
// cylinder of 128 tall faces, its floor and lid fans of 128 triangles. The structure takes them as a geometry, not as
// a mesh: the wall in rows of nearly equilateral triangles (a row has at most a quarter more than the next one), the
// floor and the lid with triangles that grow from those of the wall, whose nodes on their outlines they share (no
// arms), and none with a sharp angle.
func TestSceneTankSurfaces(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank_surfaces.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{Thicknesses: map[string]float64{"Paredes": 0.005, "Base": 0.005, "Cubierta": 0.2}})
	if err != nil {
		t.Fatal(err)
	}
	if links := r.Model["elementSets"].(map[string]any)["rigid_links"]; links != nil {
		t.Errorf("%d arms: the shells do not share their nodes", len(links.([]int)))
	}
	nodes := r.Model["nodes"].([][]float64)
	elems := r.Model["elements"].([][]int)
	sets := r.Model["elementSets"].(map[string]any)
	// the smallest angle of the triangles of each part, and the share of them under 30°
	for name, want := range map[string][2]float64{"Paredes": {35, 0}, "Base": {15, 0.06}, "Cubierta": {15, 0.06}} {
		worst, sharp := 180.0, 0
		list := sets[name].([]int)
		for _, e := range list {
			var p [3]vec3
			for k := 0; k < 3; k++ {
				q := nodes[elems[e][k]]
				p[k] = vec3{q[0], q[1], q[2]}
			}
			a := 180.0
			for k := 0; k < 3; k++ {
				u, v := p[(k+1)%3].sub(p[k]), p[(k+2)%3].sub(p[k])
				a = math.Min(a, math.Acos(u.dot(v)/(u.norm()*v.norm()))*180/math.Pi)
			}
			worst = math.Min(worst, a)
			if a < 30 {
				sharp++
			}
		}
		if worst < want[0] || float64(sharp) > want[1]*float64(len(list)) {
			t.Errorf("%s: %d triangles, the smallest angle %.1f°, %d under 30°", name, len(list), worst, sharp)
		}
	}
	// the floor shares the nodes of the foot of the wall
	floor := map[int]bool{}
	for _, e := range sets["Base"].([]int) {
		for _, n := range elems[e] {
			floor[n] = true
		}
	}
	shared, foot := 0, 0
	for _, e := range sets["Paredes"].([]int) {
		for _, n := range elems[e] {
			if nodes[n][2] < 1e-6 {
				foot++
				if floor[n] {
					shared++
				}
			}
		}
	}
	if foot == 0 || shared != foot {
		t.Errorf("%d of %d nodes of the foot of the wall in the floor", shared, foot)
	}
}

// The point fluid of the pressure of a liquid in a tank is the centre of the tank, which the report gives in the
// scene's coordinates; one outside the liquid (the corner of the box, as if the origin were at a corner) pushes part
// of the wall inwards and the tank sideways, which the solver warns of.
func TestSceneTankFluidPoint(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank_surfaces.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{Thicknesses: map[string]float64{"Paredes": 0.1, "Base": 0.1, "Cubierta": 0.2}})
	if err != nil {
		t.Fatal(err)
	}
	w := reportObject(t, r, "Paredes")
	if js(w.Box) != `[[-1.045,-1.045,0],[1.045,1.045,1.75]]` || js(w.Centre) != `[0,0,0.875]` {
		t.Errorf("the wall: box %v, centre %v", w.Box, w.Centre)
	}
	for _, c := range []struct {
		fluid []float64
		warn  bool
	}{{[]float64{0, 0, 0.5}, false}, {[]float64{1.045, 1.045, 0.75}, true}} {
		loads := []any{}
		for _, s := range []string{"Paredes", "Base"} {
			loads = append(loads, map[string]any{"elements": s, "hydrostatic": map[string]any{"level": 1.5, "fluid": c.fluid}})
		}
		res := solveScene(t, r, map[string]any{
			"springs": []any{map[string]any{"elements": "base", "k": map[string]any{"ux": 5e8, "uy": 5e8, "uz": 5e8}}},
			"loads":   loads,
		})
		sideways := math.Hypot(res.Summary.Reactions["fx"], res.Summary.Reactions["fy"])
		warned := strings.Contains(strings.Join(res.Warnings, "\n"), "the liquid pushes Paredes sideways")
		if warned != c.warn || (sideways > 1) != c.warn {
			t.Errorf("fluid %v: reactions %v, warnings %q", c.fluid, res.Summary.Reactions, res.Warnings)
		}
	}
}

// sideLengths are the shortest and longest sides of the triangles of an element set whose centre passes keep.
func sideLengths(r *SceneModel, set string, keep func(c vec3) bool) (n int, lo, hi float64) {
	nodes := r.Model["nodes"].([][]float64)
	elems := r.Model["elements"].([][]int)
	lo = math.Inf(1)
	for _, e := range r.Model["elementSets"].(map[string]any)[set].([]int) {
		var p [3]vec3
		for k := 0; k < 3; k++ {
			q := nodes[elems[e][k]]
			p[k] = vec3{q[0], q[1], q[2]}
		}
		if !keep(p[0].add(p[1]).add(p[2]).scale(1.0 / 3)) {
			continue
		}
		n++
		for k := 0; k < 3; k++ {
			d := p[(k+1)%3].sub(p[k]).norm()
			lo, hi = math.Min(lo, d), math.Max(hi, d)
		}
	}
	return
}

// The sizes asked for: a zone of refine on one object (the foot of the wall of the tank, not its floor), a sphere on
// a plate (the centre of the lid), the largest size of an object (meshSizes). The wall is held to the floor by its
// row on it only, not by the rows over it within the thickness.
func TestSceneMeshSizes(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank_surfaces.glb")
	if err != nil {
		t.Fatal(err)
	}
	th := map[string]float64{"Paredes": 0.1, "Base": 0.1, "Cubierta": 0.2}
	foot := func(c vec3) bool { return c[2] < 0.25 }
	top := func(c vec3) bool { return c[2] > 1 }
	all := func(vec3) bool { return true }
	solve := func(r *SceneModel) *Result {
		return solveScene(t, r, map[string]any{
			"springs": []any{map[string]any{"elements": "base", "k": map[string]any{"ux": 5e8, "uy": 5e8, "uz": 5e8}}},
			"loads": []any{
				map[string]any{"elements": "Paredes", "hydrostatic": map[string]any{"level": 1.5, "fluid": []float64{0, 0, 0.5}}},
				map[string]any{"elements": "Base", "hydrostatic": map[string]any{"level": 1.5, "fluid": []float64{0, 0, 0.5}}}},
		})
	}
	plain, err := FromScene(data, SceneOptions{Thicknesses: th})
	if err != nil {
		t.Fatal(err)
	}
	water := solve(plain).Summary.Reactions["fz"]

	r, err := FromScene(data, SceneOptions{Thicknesses: th, Refine: []SceneRefine{{Z: []float64{0, 0.3}, Size: 0.04, Objects: []string{"Paredes"}}}})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, hi := sideLengths(r, "Paredes", foot); hi > 0.045 {
		t.Errorf("the foot of the wall: sides up to %.3f m", hi)
	}
	if _, lo, _ := sideLengths(r, "Paredes", top); lo < 0.08 {
		t.Errorf("the top of the wall: sides from %.3f m", lo)
	}
	if _, _, hi := sideLengths(r, "Base", all); hi < 0.15 {
		t.Errorf("the floor refined as well: sides up to %.3f m", hi)
	}
	if links := r.Model["elementSets"].(map[string]any)["rigid_links"]; links != nil {
		t.Errorf("%d arms: the rows of the wall over the floor are held to it", len(links.([]int)))
	}
	near(t, "the same water (on a floor of a few more sides)", solve(r).Summary.Reactions["fz"], water, 5e-3)

	r, err = FromScene(data, SceneOptions{Thicknesses: th, Refine: []SceneRefine{{At: []float64{0, 0, 1.75}, Radius: 0.2, Size: 0.02}},
		MeshSizes: map[string]float64{"Paredes": 0.06}})
	if err != nil {
		t.Fatal(err)
	}
	if n, _, hi := sideLengths(r, "Cubierta", func(c vec3) bool { return math.Hypot(c[0], c[1]) < 0.15 }); n == 0 || hi > 0.03 {
		t.Errorf("the centre of the lid: %d triangles, sides up to %.3f m", n, hi)
	}
	if _, lo, hi := sideLengths(r, "Paredes", all); lo < 0.05 || hi > 0.07 {
		t.Errorf("the wall: sides of %.3f to %.3f m", lo, hi)
	}
}

// A zone of refine on a plate that nothing is glued to (the top of the table): graded from it, the rest as before.
func TestSceneRefinePlate(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_table.glb")
	if err != nil {
		t.Fatal(err)
	}
	plain, err := FromScene(data, SceneOptions{})
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{Refine: []SceneRefine{{At: []float64{0, 0, 0.765}, Size: 0.02}}, MeshSizes: map[string]float64{"Pata_1": 0.1}})
	if err != nil {
		t.Fatal(err)
	}
	if n, _, hi := sideLengths(r, "Tablero", func(c vec3) bool { return math.Hypot(c[0], c[1]) < 0.03 }); n == 0 || hi > 0.035 {
		t.Errorf("the centre of the top: %d triangles, sides up to %.3f m", n, hi)
	}
	n0, _, _ := sideLengths(plain, "Tablero", func(vec3) bool { return true })
	if n, _, hi := sideLengths(r, "Tablero", func(vec3) bool { return true }); n <= n0 || hi > 0.4 {
		t.Errorf("the top: %d triangles (%d before), sides up to %.3f m", n, n0, hi)
	}
	if !strings.Contains(strings.Join(r.Report.Warnings, "\n"), "meshSizes: Pata_1 is a bar") {
		t.Errorf("warnings %q", r.Report.Warnings)
	}
	support := map[string]any{"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads": []any{map[string]any{"gravity": []float64{0, 0, -9.81}}}}
	near(t, "the same weight", solveScene(t, r, support).Summary.Reactions["fz"], solveScene(t, plain, support).Summary.Reactions["fz"], 2e-3)
	for _, bad := range []SceneOptions{
		{Refine: []SceneRefine{{Z: []float64{0, 1}}}},
		{Refine: []SceneRefine{{At: []float64{0, 0, 0}, Z: []float64{0, 1}, Size: 0.1}}},
		{Refine: []SceneRefine{{Z: []float64{1, 0}, Size: 0.1}}},
		{MeshSizes: map[string]float64{"Tablero": -1}},
	} {
		if _, err := FromScene(data, bad); err == nil {
			t.Errorf("%+v: no error", bad)
		}
	}
}

// A size for a part of a shell (the floor of the one-piece tank of Blender): that part finer, the rest about as it
// was (that surface is taken coarser than its sizes, to keep its triangles; so is the rest with the part asked).
func TestSceneMeshSizePart(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{Thicknesses: map[string]float64{"Cuerpo principal": 0.006},
		MeshSizes: map[string]float64{"Cuerpo principal.bottom": 0.05, "Cuerpo principal.lid": 0.05}})
	if err != nil {
		t.Fatal(err)
	}
	all := func(vec3) bool { return true }
	if n, _, hi := sideLengths(r, "Cuerpo principal.bottom", all); n == 0 || hi > 0.07 {
		t.Errorf("the floor: %d triangles, sides up to %.3f m (0.185 without its size)", n, hi)
	}
	if _, _, hi := sideLengths(r, "Cuerpo principal.sides", all); hi < 0.09 {
		t.Errorf("the wall: sides up to %.3f m (0.108 without the size of the floor)", hi)
	}
	if n := reportObject(t, r, "Cuerpo principal").Elements; n > 2*7548 {
		t.Errorf("%d triangles (7548 without the size of the floor)", n)
	}
	if !strings.Contains(strings.Join(r.Report.Warnings, "\n"), `meshSizes: there is no object "Cuerpo principal.lid"`) {
		t.Errorf("warnings %q", r.Report.Warnings)
	}
}

// Built again with a finer floor, the model of a tank keeps its options, the thickness given afterwards, and its
// supports and loads; a support by node numbers (of the earlier mesh) is left out.
func TestSceneCarryOver(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{Roles: map[string]string{"Pliegue de refuerzo 2": "ignore"}})
	if err != nil {
		t.Fatal(err)
	}
	r.Model["sections"].(map[string]any)["t_Cuerpo principal"] = map[string]any{"t": 0.006}
	r.Model["supports"] = []any{map[string]any{"nodes": "base", "fix": []string{"ux", "uy"}}, map[string]any{"nodes": []int{0, 1}, "fix": "fixed"}}
	r.Model["springs"] = []any{map[string]any{"elements": "base", "k": map[string]any{"uz": 50e6}}}
	r.Model["loads"] = []any{map[string]any{"elements": "Cuerpo principal", "hydrostatic": map[string]any{"level": 1.6, "fluid": []float64{0, 0, 0.5}}}}
	data2, err := json.Marshal(r.Model)
	if err != nil {
		t.Fatal(err)
	}
	var old map[string]any
	if err := json.Unmarshal(data2, &old); err != nil {
		t.Fatal(err)
	}
	opts, ok := SceneOptionsOf(old)
	if !ok || opts.Roles["Pliegue de refuerzo 2"] != "ignore" {
		t.Fatalf("options %+v, %v", opts, ok)
	}
	opts.MeshSizes = map[string]float64{"Cuerpo principal.bottom": 0.05}
	again, err := FromScene(data, opts)
	if err != nil {
		t.Fatal(err)
	}
	taken, dropped := again.CarryOver(old)
	if js(taken) != `["loads","sections.t_Cuerpo principal","springs","supports"]` || js(dropped) != `["supports[1]"]` || len(again.Report.Missing) != 0 {
		t.Errorf("taken %v, dropped %v, missing %v", taken, dropped, again.Report.Missing)
	}
	if reportObject(t, again, "Pliegue de refuerzo 2").Role != "ignored" {
		t.Error("the role given before is not kept")
	}
	if a, b := reportObject(t, r, "Cuerpo principal").Elements, reportObject(t, again, "Cuerpo principal").Elements; b <= a {
		t.Errorf("%d triangles, %d before: the floor is not finer", b, a)
	}
	res := solveScene(t, again, nil)
	near(t, "water on the ground", res.Summary.Reactions["fz"], 9810*1.6*math.Pi*1.034*1.034, 0.01)
}

// The lid of a tank meshed finer, at 10 cm: the nodes of the wall at its edge, a fraction of a millimetre from its
// outline, are its nodes (an arm that short would leave the equations without precision: a mechanism).
func TestSceneMeshSizePlateGlued(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank_surfaces.glb")
	if err != nil {
		t.Fatal(err)
	}
	r, err := FromScene(data, SceneOptions{Thicknesses: map[string]float64{"Paredes": 0.1, "Base": 0.1, "Cubierta": 0.2},
		MeshSizes: map[string]float64{"Cubierta": 0.1}})
	if err != nil {
		t.Fatal(err)
	}
	res := solveScene(t, r, map[string]any{"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads": []any{map[string]any{"gravity": []any{0, 0, -9.81}}}})
	near(t, "weight", res.Summary.Reactions["fz"], 29871.9, 0.005)
}

// The lid and the floor of a tank of surfaces share the nodes of the wall along their edges, and have no others there
// (a node of a plate on the side of a triangle of the wall would leave the meshes apart between the nodes they share):
// also with the lid meshed finer than the wall, which then takes the size of the lid near it.
func TestScenePlateEdgeConforming(t *testing.T) {
	data, err := os.ReadFile("testdata/scene_tank_surfaces.glb")
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range []float64{0, 0.05} {
		o := SceneOptions{Thicknesses: map[string]float64{"Paredes": 0.1, "Base": 0.1, "Cubierta": 0.2}}
		if h > 0 {
			o.MeshSizes = map[string]float64{"Cubierta": h}
		}
		r, err := FromScene(data, o)
		if err != nil {
			t.Fatal(err)
		}
		elems := r.Model["elements"].([][]int)
		sets := r.Model["elementSets"].(map[string]any)
		wall := map[int]bool{}
		for _, k := range sets["Paredes"].([]int) {
			for _, n := range elems[k] {
				wall[n] = true
			}
		}
		for _, plate := range []string{"Cubierta", "Base"} {
			sides := map[[2]int]int{}
			for _, k := range sets[plate].([]int) {
				e := elems[k]
				for i := 0; i < 3; i++ {
					a, b := min(e[i], e[(i+1)%3]), max(e[i], e[(i+1)%3])
					sides[[2]int{a, b}]++
				}
			}
			edge, own := map[int]bool{}, 0
			for s, n := range sides {
				if n == 1 {
					edge[s[0]], edge[s[1]] = true, true
				}
			}
			for n := range edge {
				if !wall[n] {
					own++
				}
			}
			if len(edge) == 0 || own > 0 {
				t.Errorf("size %v, %s: %d nodes on its edge, %d of them not of the wall", h, plate, len(edge), own)
			}
		}
		if arms, _ := sets["rigid_links"].([]int); len(arms) > 0 {
			t.Errorf("size %v: %d rigid arms", h, len(arms))
		}
	}
}
