package fem

import (
	"context"
	"strings"
	"testing"
)

// the tests of the other meshes count them without the symbols
func init() { symbolsByDefault = false }

// The loads (arrows) and the supports (pyramids, cubes and springs) are two meshes of their own, with their own
// materials, which move with the nodes.
func TestViewerSymbols(t *testing.T) {
	m := parsed(t, `{"problem":"structural","mesh":{"beam":{"L":10,"n":4,"elemType":"FRAME3D"}},"materials":{"m":{"E":2e11,"nu":0.3}},
"sections":{"s":{"A":0.01,"Iy":2e-5,"Iz":4e-5,"J":5e-5,"hy":0.3,"hz":0.15}},
"supports":[{"nodes":"start","fix":["ux","uy","uz","rx"]},{"nodes":"end","fix":"fixed"}],
"springs":[{"nodes":{"x":5},"k":{"uz":1e7}}],
"loads":[{"nodes":{"x":2.5},"fz":-15000},{"elements":"all","qz":-5000}]}`)
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, mesh := range x.Results.MeshResults {
		names = append(names, mesh.Name+":"+mesh.Symbols)
	}
	if len(names) != 3 || names[1] != "fem_mesh_loads:loads" || names[2] != "fem_mesh_supports:supports" {
		t.Fatalf("meshes %v", names)
	}
	loads, supports := x.Results.MeshResults[1], x.Results.MeshResults[2]
	// a point load, and on each of the 4 bars 7 arrows joined by 6 prisms (an arrow: 8 + 12 triangles; a prism 8)
	if n := len(loads.ElemConnectivities.Array) / 3; n != (1+4*7)*(8+12)+4*6*8 {
		t.Errorf("%d triangles of arrows", n)
	}
	// what each is, for the pointer: a label for each point
	labels := strings.Join(loads.Labels, " | ")
	if !strings.Contains(labels, "Fz = −15.0 kN") || !strings.Contains(labels, "qz = −5.00 kN/m") || len(loads.LabelOf) != len(loads.ResultFields["Disp_Z"].ModalValues["Disp_Z__1"].Array) {
		t.Errorf("labels %q, %d points", labels, len(loads.LabelOf))
	}
	if s := strings.Join(supports.Labels, " | "); !strings.Contains(s, "Fixed (node 4)") || !strings.Contains(s, "Support (node 0): ux, uy, uz, rx") || !strings.Contains(s, "Spring kz = 10.0 MN/m") {
		t.Errorf("supports %q", s)
	}
	if len(supports.ElemConnectivities.Array) == 0 {
		t.Error("no supports")
	}
	// the arrows move with the nodes: they have the displacements
	moved := false
	for _, v := range loads.ResultFields["Disp_Z"].ModalValues["Disp_Z__1"].Array {
		moved = moved || v != 0
	}
	if !moved {
		t.Error("the arrows do not move with the beam")
	}
	// without symbols, and in the live update with the same meshes
	x, _ = ExportViewer(context.Background(), m, Options{}, map[string]any{"symbols": false, "diagrams": []any{}})
	if len(x.Results.MeshResults) != 1 {
		t.Errorf("%d meshes without symbols", len(x.Results.MeshResults))
	}
	u, err := UpdateViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}})
	if err != nil || len(u.Meshes) != 3 || u.Meshes[1].Symbols != "loads" {
		t.Fatal(err)
	}
	// a model without loads in some step still has both meshes (a triangle without area)
	free := parsed(t, `{"problem":"structural","mesh":{"beam":{"L":2,"n":1,"elemType":"FRAME3D"}},"materials":{"m":{"E":2e11,"nu":0.3,"rho":7850}},
"sections":{"s":{"A":0.01,"Iy":2e-5,"Iz":4e-5,"J":5e-5}},"supports":[{"nodes":"start","fix":"fixed"}],"loads":[{"nodes":"end","fz":0}],
"analysis":{"type":"modal","modes":1}}`)
	if x, err := ExportViewer(context.Background(), free, Options{}, map[string]any{"symbols": true, "diagrams": []any{}}); err != nil || len(x.Results.MeshResults) != 3 {
		t.Errorf("%v", err)
	}
}

func parsed(t *testing.T, text string) *Model {
	t.Helper()
	m, err := ParseJSON([]byte(text))
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// The local axes of the shells: three meshes of needles (one triangle each) at the centres of some elements, z along
// the normal.
func TestViewerLocalAxes(t *testing.T) {
	m := parsed(t, `{"problem":"structural","mesh":{"box":{"lx":4,"ly":4,"lz":4,"cell":0.5}},"materials":{"c":{"E":30e9,"nu":0.2}},
"sections":{"s":{"t":0.2}},"springs":[{"elements":"bottom","k":{"ux":5e7,"uy":5e7,"uz":5e7}}],
"loads":[{"elements":"walls","hydrostatic":{"level":3,"fluid":[2,2,1]}}]}`)
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"symbols": true})
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]ViewerMesh{}
	for _, mesh := range x.Results.MeshResults {
		byName[mesh.Symbols] = mesh
	}
	for _, kind := range []string{"axisX", "axisY", "axisZ"} {
		mesh, ok := byName[kind]
		if !ok {
			t.Fatalf("no %s", kind)
		}
		if n := len(mesh.ElemConnectivities.Array) / 3; n == 0 || n > maxShellSymbols {
			t.Errorf("%s: %d needles", kind, n)
		}
		if len(mesh.Labels) == 0 || !strings.Contains(mesh.Labels[0], "local") {
			t.Errorf("%s: %v", kind, mesh.Labels[:1])
		}
	}
	// the pressures of the shells are at most maxShellSymbols arrows (of 20 triangles)
	if n := len(byName["loads"].ElemConnectivities.Array) / 3; n > maxShellSymbols*20 {
		t.Errorf("%d triangles of loads", n)
	}
	// z points out of the box (its normals do): the tip of a needle of the bottom is below it
	z := byName["axisZ"]
	label := z.Labels[0]
	if !strings.Contains(label, "(0.00, 0.00, -1.00)") && !strings.Contains(label, "(-0.00, -0.00, -1.00)") && !strings.Contains(label, "-1.00)") {
		t.Errorf("the first element is of the bottom: %s", label)
	}
}
