package utils

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// The Gauss points of each element give a linear field exactly, at all its nodes.
func TestGiDExtrapolation(t *testing.T) {
	field := func(p [3]float64) float64 { return 3 + 2*p[0] - 5*p[1] + 7*p[2] }
	for family, counts := range map[string][]int{"linear": {2, 3, 5}, "triangle": {3, 6}, "quadrilateral": {4, 9}, "tetrahedra": {4, 10}, "hexahedra": {8, 27}, "prism": {6}, "pyramid": {5}} {
		shape := gidShapes[family]
		for _, per := range shape.per {
			for _, count := range counts {
				p := &gidPoints{family: family, count: count, ends: true}
				at := gidInternal(family, count)
				if family == "linear" {
					at = gidLine(count, true)
				}
				for n, weights := range p.to(shape, per) {
					want := field(shape.natural(n))
					if family == "linear" {
						want = field(gidLine(per, true)[n])
					}
					got := 0.0
					for g, w := range weights {
						got += w * field(at[g])
					}
					if math.Abs(got-want) > 1e-7 || p.unknown {
						t.Errorf("%s of %d nodes with %d points: node %d has %g, want %g (unknown %v)", family, per, count, n, got, want, p.unknown)
					}
				}
			}
		}
	}
	// a place that is not known: the mean
	p := &gidPoints{family: "triangle", count: 4}
	if w := p.to(gidShapes["triangle"], 3); !p.unknown || len(w) != 3 || w[0][3] != 0.25 {
		t.Errorf("4 points in a triangle: %v", w)
	}
	// the faces of the quadratic elements have all their nodes
	for family, want := range map[string]map[int]int{"tetrahedra": {4: 3, 10: 6}, "hexahedra": {8: 4, 20: 8, 27: 9}} {
		s := gidShapes[family]
		for per, n := range want {
			for _, f := range s.faces {
				nodes := s.onFace(f, per)
				if len(nodes) != n || slices.Contains(nodes, -1) || gidParts[n] == nil {
					t.Errorf("%s of %d nodes: the face %v has %v", family, per, f, nodes)
				}
			}
		}
	}
}

// Two hexahedra, a quadrilateral, two beams and a cable, as RamSeries writes them: the results of the cables with "_2",
// the loads on a face of a volume in a mesh of their own.
func TestGiDMixed(t *testing.T) {
	var mesh strings.Builder
	mesh.WriteString("MESH \"solid\" dimension 3 ElemType Hexahedra Nnode 8\nCoordinates\n")
	for x := range 3 {
		for k, p := range [][2]int{{0, 0}, {1, 0}, {1, 1}, {0, 1}} {
			fmt.Fprintf(&mesh, "%d %d %d %d\n", 4*x+k+1, x, p[0], p[1])
		}
	}
	mesh.WriteString(`20 0 5 0
21 2 5 0
22 2 7 0
23 0 7 0
30 0 9 0
31 1 9 0
32 2 9 0
33 2 9 -3
End Coordinates
Elements
1 1 2 3 4 5 6 7 8
2 5 6 7 8 9 10 11 12
End Elements
MESH "plate" dimension 3 ElemType Quadrilateral Nnode 4
Elements
3 20 21 22 23
End Elements
MESH "Pressure load Auto1" dimension 3 ElemType Quadrilateral Nnode 4
Elements
9 1 2 3 4
End Elements
MESH "clamped" dimension 3 ElemType Linear Nnode 2
Elements
10 20 23
End Elements
MESH "beams" dimension 3 ElemType Linear Nnode 2
Elements
4 30 31
5 31 32
End Elements
MESH "cable" dimension 3 ElemType Linear Nnode 2
Elements
6 32 33
End Elements
`)
	results := `GiD Post Results File 1.2
GaussPoints "Beams" ElemType Linear
Number Of Gauss Points: 3
  Nodes included
Natural Coordinates: Internal
End GaussPoints
GaussPoints "Axes" ElemType Linear
Number Of Gauss Points: 1
  Nodes not included
Natural Coordinates: Internal
End GaussPoints
GaussPoints "Quads" ElemType Quadrilateral
Number Of Gauss Points: 4
Natural Coordinates: Internal
End GaussPoints
`
	for step := range 2 {
		at := func(name, kind, place string) string {
			return fmt.Sprintf("Result %q \"Static\" %d %s %s\n", name, step, kind, place)
		}
		results += at("Displacements", "Vector", "OnNodes") + "ComponentNames \"Disp_X\" \"Disp_Y\" \"Disp_Z\" \"|Displacements|\"\nUnit \"m\"\nValues\n"
		for _, n := range []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 20, 21, 22, 23, 30, 31, 32, 33} {
			results += fmt.Sprintf("%d 0 0 %d\n", n, n*step)
		}
		results += "End Values\n"
		// the beams sag between their nodes
		results += at("Displacements_2", "Vector", `OnGaussPoints "Beams"`) + fmt.Sprintf("Unit \"m\"\nValues\n4 0 0 %d\n 0 0 %d\n 0 0 %d\n5 0 0 %d\n 0 0 0\n 0 0 %d\nEnd Values\n", 30*step, -8*step, 31*step, 31*step, 32*step)
		results += at("Beams//Axial_Force", "Scalar", `OnGaussPoints "Beams"`) + "Unit \"N\"\nValues\n4 1\n 1\n 1\n5 2\n 2\n 2\nEnd Values\n"
		results += at("Beams//Axial_Force_2", "Scalar", `OnGaussPoints "Beams"`) + "Unit \"N\"\nValues\n6 50\n 50\n 50\nEnd Values\n"
		results += at("Beams//Z'_Momentus", "Scalar", `OnGaussPoints "Beams"`) + "Unit \"N*m\"\nValues\n4 -4\n 0\n 4\n5 3\n 1\n -1\nEnd Values\n"
		results += at("Beams//Z'_Momentus_2", "Scalar", `OnGaussPoints "Beams"`) + "Unit \"N*m\"\nValues\n6 0\n 0\n 0\nEnd Values\n"
		results += at("Beams//Local_Axes", "LocalAxes", `OnGaussPoints "Axes"`) + "Values\n4 0 0 0\n5 0 0 0\nEnd Values\n"
		results += at("Solids//Stresses", "Matrix", "OnNodes") + "ComponentNames \"Sx\" \"Sy\" \"Sz\" \"Txy\" \"Tyz\" \"Txz\"\nUnit \"Pa\"\nValues\n1 5 0 0 0 0 0\n20 0 0 0 0 0 0\nEnd Values\n"
		results += at("Solids//Principal_stresses//Si", "Scalar", "OnNodes") + "Unit \"Pa\"\nValues\n1 5\nEnd Values\n"
		results += at("Shells//Strengths//Axial_Force", "Matrix", `OnGaussPoints "Quads"`) + "ComponentNames \"Nx'\" \"Ny'\" \"Nxy'\"\nUnit \"N/m\"\nValues\n3 1 0 0\n 1 0 0\n 1 0 0\n 1 0 0\nEnd Values\n"
		results += at("Total_Energy", "Scalar", "OnNodes") + fmt.Sprintf("Unit \"N*m\"\nValues\n1 %d\nEnd Values\n", 7*step)
	}
	dir, err := writeGid(t, mesh.String(), results)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, FemManifest))
	var m testManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	if len(m.Warnings) > 0 {
		t.Errorf("warnings %q", m.Warnings)
	}
	var meshes []string
	has := map[string][]string{}
	for _, mesh := range m.Meshes {
		meshes = append(meshes, fmt.Sprintf("%s %d", mesh.Name, mesh.NumElems))
		has[mesh.Name] = append(slices.Clone(mesh.NodalFields), mesh.ElemFields...)
	}
	// the 10 outer faces of the solid, in two triangles each; a bar of 3 sections, 2·2·8 triangles and 2·6 at its ends;
	// the strips, with a point more where the moment changes sign between two stations. Neither the load nor the support
	want := "solid 20, plate 2, beams 88, cable 44, _N-beams 8, _Mz-beams 10, _N-cable 4"
	if got := strings.Join(meshes, ", "); got != want {
		t.Errorf("meshes\n%s, want\n%s", got, want)
	}
	for _, c := range []struct {
		mesh, field string
		want        bool
	}{{"solid", "Stress_Sx", true}, {"plate", "Stress_Sx", false}, {"beams", "Stress_Sx", false}, {"plate", "Shell_Nx'", true}, {"solid", "Shell_Nx'", false},
		{"beams", "Bending_Moment_Z", true}, {"cable", "Bending_Moment_Z", false}, {"cable", "Axial_Force", true}, {"cable", "Total_Energy", true}, {"_Mz-beams", "Disp_Z", true}} {
		if got := slices.Contains(has[c.mesh], c.field); got != c.want {
			t.Errorf("%s in %s: %v", c.field, c.mesh, got)
		}
	}
	var names []string
	for _, f := range m.ResultFields {
		names = append(names, f.ResultName)
	}
	if got := strings.Join(names, " "); got != "Disp_X Disp_Y Disp_Z Disp_Magnitude Stress_Sx Stress_Sy Stress_Sz Stress_Txy Stress_Tyz Stress_Tzx Stress_S1 Stress_S2 Stress_S3 Von_Mises Axial_Force Bending_Moment_Z Shell_Nx' Shell_Ny' Shell_Nxy' Shell_N1 Shell_N2 Total_Energy" {
		t.Errorf("results %s", got)
	}
	if r := m.Ranges["default"]["Disp_Z"]; r[0] != -8 || r[1] != 33 {
		t.Errorf("the displacements between the nodes of the bars are not used: %v", r)
	}

	// the solid is seen from outside, and the positive moments are drawn at −y (the z of the glTF)
	meshFile, _ := os.CreateTemp(t.TempDir(), "msh")
	_, _ = meshFile.WriteString(mesh.String())
	_, _ = meshFile.Seek(0, 0)
	g, err := readGidMeshes("a", meshFile)
	if err != nil {
		t.Fatal(err)
	}
	r, err := readGidResults("a", strings.NewReader(results), g)
	if err != nil {
		t.Fatal(err)
	}
	_, drawn, _, err := gidSimulationData(g, r)
	if err != nil {
		t.Fatal(err)
	}
	solid, volume := drawn[0], 0.0
	for i := 0; i < len(solid.vertices); i += 3 {
		a, b, c := solid.points[solid.vertices[i]].at, solid.points[solid.vertices[i+1]].at, solid.points[solid.vertices[i+2]].at
		volume += gidDot(a, gidCross(b, c)) / 6
	}
	if math.Abs(volume-2) > 1e-9 || solid.elementEdges() != "36" {
		t.Errorf("the solid has a volume of %g, with the edges %q", volume, solid.elementEdges())
	}
	if s := drawn[5]; s.strip.name != "Bending_Moment_Z" || !slices.Equal(s.offsets[:6], []float32{0, 0, 0, 0, 0, 1}) || s.scale <= 0 {
		t.Errorf("the strip of %s moves by %v × %g", s.strip.name, s.offsets[:6], s.scale)
	}
}
