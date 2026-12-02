package fem

import (
	"context"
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
	// a point load and 5 arrows on each of the 4 bars, of 16 triangles each; a pin with a plate, a cube and a spring
	if n := len(loads.ElemConnectivities.Array) / 3; n != (1+4*5)*(8+12) {
		t.Errorf("%d triangles of arrows", n)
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
