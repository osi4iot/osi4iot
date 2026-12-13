package utils

import (
	"database/sql"
	"encoding/binary"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// As RamSeries writes them: the coordinates in the first mesh, and the triangles of the loads and the supports again in
// meshes of their own. The numbers of the nodes have gaps.
const testGidMesh = `# encoding utf-8
MESH "Fixed constraints Auto1" dimension 3 ElemType Triangle Nnode 3
Unit "m"
Coordinates
1 0 0 0
2 1 0 0
5 1 2 0
9 0 2 3
End Coordinates
Elements
70 1 2
End Elements
MESH "Self weight load Auto1" dimension 3 ElemType Triangle Nnode 3
Coordinates
End Coordinates
Elements
10 1 2 5
End Elements
MESH "Mesh_1" dimension 3 ElemType Triangle Nnode 3
Coordinates
End Coordinates
Elements
12 5 9 1
10 1 2 5 4
End Elements
mesh "beams" dimension 3 elemtype Linear nnode 2
Elements
30 1 2
End Elements
`

const testGidResults = `GiD Post Results File 1.2
GaussPoints "Triangles" ElemType Triangle
Number Of Gauss Points: 3
Natural Coordinates: Internal
End GaussPoints
GaussPoints "Given" ElemType Triangle
Number Of Gauss Points: 3
Natural Coordinates: Given
0.2 0.2
0.6 0.2
0.2 0.6
End GaussPoints
GaussPoints "Beams" ElemType Linear
Number Of Gauss Points: 1
Natural Coordinates: Internal
End GaussPoints
Result "Local axes" "Automatic local axes" 1 LocalAxes OnGaussPoints "__internal_Triangle_1"
Values
10 0 0 0
End Values
Result "Displacements" "Mode_10" 1 Vector OnNodes
ComponentNames "Disp_X" "Disp_Y" "Disp_Z" "|Displacements|"
Unit "m"
Values
1 1 10 100
2 2 20 200
5 5 50 500
9 9 90 1e-300
End Values
Result "Displacements_2" "Mode_10" 1 Vector OnNodes
ComponentNames "Disp_X" "Disp_Y" "Disp_Z" "|Displacements|"
Unit "m"
Values
1 1 10 100
2 2 20 200
5 5 50 500
9 9 90 1e-300
End Values
Result "Displacements" "Mode_2" 1 Vector OnNodes
ComponentNames "Disp_X" "Disp_Y" "Disp_Z" "|Displacements|"
Unit "m"
Values
5 -5 0 0
1 -1 0 0
End Values
Result "Reactions" "Mode_2" 1 Vector OnNodes
ComponentNames "Px" "Py" "Pz" "|Reactions|"
Unit "N"
Values
1 7 0 0
End Values
Result "Shells//Stresses_Top" "Mode_2" 1 Matrix OnGaussPoints "Triangles"
ComponentNames "Sx" "Sy" "Sz" "Txy" "Tyz" "Txz"
Unit "Pa"
Values
10 3 0 0 0 0 0
  5 0 0 0 0 0
  4 0 0 0 0 0
12 1 0 0 2 0 0
  1 0 0 2 0 0
  1 0 0 2 0 0
End Values
Result "Shells//Stresses_Top//Von_mises" "Mode_2" 1 Scalar OnGaussPoints "Triangles"
Unit "Pa"
Values
10 3
 5
 4
12 3.6
 3.6
 3.6
End Values
Result "Shells//Stresses_Bottom" "Mode_2" 1 Matrix OnGaussPoints "Given"
ComponentNames "Sx" "Sy" "Sz" "Txy" "Tyz" "Txz"
Unit "Pa"
Values
10 1 0 0
 2 0 0
 3 0 0
End Values
Result "N" "Mode_2" 1 Scalar OnGaussPoints "Beams"
Values
30 1
End Values
Result "Displacements" "Wind load" 0.5 Vector OnNodes
Values
1 0 0 0.5
End Values
ResultGroup "Wind load" 0 OnNodes
ResultDescription "Displacements" Vector
ResultDescription "Temperature" Scalar
Unit "C"
Values
1 0 0 0 20
2 0 0 0 -3.40282346638528860e+38
5 0 0 0 22
9 0 0 0 23
End Values
`

func writeGid(t *testing.T, mesh, results string) (dir string, err error) {
	t.Helper()
	dir = t.TempDir()
	msh, res := filepath.Join(dir, "a.post.msh"), filepath.Join(dir, "a.post.res")
	for path, text := range map[string]string{msh: mesh, res: strings.ReplaceAll(results, "\n", "\r\n")} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir, NewFemResultsProcessor(dir, "a.post.res", "today").ProcessGiDFiles(msh, res)
}

func TestGiD(t *testing.T) {
	dir, err := writeGid(t, testGidMesh, testGidResults)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, FemManifest))
	if err != nil {
		t.Fatal(err)
	}
	var m testManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}

	// each analysis with one step is a state, by its number, and its kind is not guessed from its name
	if len(m.States) != 2 || m.States[0].Name != "Mode_2" || m.States[1].Name != "Mode_10" || m.States[0].Kind != "" {
		t.Errorf("states %+v", m.States)
	}
	if len(m.Sequences) != 1 || m.Sequences[0].Name != "Wind_load" || m.Sequences[0].Label != "Wind load" || m.NumberOfSteps != 2 {
		t.Errorf("sequences %+v", m.Sequences)
	}
	// the meshes of the load and the support are copies
	if len(m.Meshes) != 1 || m.Meshes[0].Name != "Mesh_1" || m.Meshes[0].NumNodes != 4 || m.Meshes[0].NumElems != 2 {
		t.Errorf("meshes %+v", m.Meshes)
	}
	derived, nonlinear := map[string]string{}, []string{}
	var names []string
	for _, f := range m.ResultFields {
		names = append(names, f.ResultName)
		if f.Derived != nil {
			derived[f.ResultName] = f.Derived.Rule
		}
		if f.Linear != nil && !*f.Linear {
			nonlinear = append(nonlinear, f.ResultName)
		}
	}
	want := "Disp_X Disp_Y Disp_Z Displacements Px Py Pz Reactions Stresses_Top_Sx Stresses_Top_Sy Stresses_Top_Sz Txy Tyz Txz Von_mises Stresses_Bottom_Sx Stresses_Bottom_Sy Stresses_Bottom_Sz Temperature"
	if got := strings.Join(names, " "); got != want {
		t.Errorf("results\n%s, want\n%s", got, want)
	}
	if len(derived) != 3 || derived["Von_mises"] != "vonMises" || derived["Displacements"] != "magnitude" || len(nonlinear) != 0 {
		t.Errorf("derived %v, nonlinear %v", derived, nonlinear)
	}
	for _, part := range []string{"1 elements of type linear2", "the same as others: Displacements_2", "Shells//Stresses_Bottom", "the result N is left out"} {
		if !slices.ContainsFunc(m.Warnings, func(w string) bool { return strings.Contains(w, part) }) {
			t.Errorf("no warning says %q: %q", part, m.Warnings)
		}
	}

	db, err := sql.Open("duckdb", "")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	set := filepath.Join(dir, m.Path)
	read := func(file, query string) string {
		rows, err := db.Query("SELECT coalesce(round(v, 3)::VARCHAR, '-') FROM (" + strings.Replace(query, "FILE", "'"+filepath.Join(set, file)+"'", 1) + ")")
		if err != nil {
			t.Fatal(query, err)
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				t.Fatal(err)
			}
			out = append(out, s)
		}
		return strings.Join(out, " ")
	}
	for _, c := range []struct{ file, query, want string }{
		// the nodes by order of appearance: 5, 9, 1, 2
		{"mesh.parquet", "SELECT unnest([node_1, node_2, node_3]) v FROM FILE", "1 2 3 3 4 1"},
		{"nodal_states_0001-0002.parquet", `SELECT "Disp_X__2" v FROM FILE ORDER BY node`, "5.0 9.0 1.0 2.0"},
		{"nodal_states_0001-0002.parquet", `SELECT "Disp_Z__2" v FROM FILE ORDER BY node`, "500.0 0.0 100.0 200.0"},
		// without a value, none; but the reactions, only given at the supports, are 0
		{"nodal_states_0001-0002.parquet", `SELECT "Disp_X__1" v FROM FILE ORDER BY node`, "-5.0 - -1.0 -"},
		{"nodal_states_0001-0002.parquet", `SELECT "Px__1" v FROM FILE ORDER BY node`, "0.0 0.0 7.0 0.0"},
		// from the middles of the sides to the vertices (3 − 5 + 4, 3 + 5 − 4, −3 + 5 + 4)
		{"elem_states_0001-0002.parquet", `SELECT "Stresses_Top_Sx__1" v FROM FILE ORDER BY elem, point`, "1.0 1.0 1.0 2.0 4.0 6.0"},
		{"elem_states_0001-0002.parquet", `SELECT "Stresses_Bottom_Sx__1" v FROM FILE ORDER BY elem, point`, "- - - -0.5 2.0 4.5"}, // 1 at (0.2, 0.2), and it grows 2.5 and 5
		{"nodal_results_0000-0001.parquet", `SELECT "Temperature" v FROM FILE WHERE step = 0 ORDER BY node`, "22.0 23.0 20.0 -"},
		{"nodal_results_0000-0001.parquet", `SELECT "Disp_Z" v FROM FILE WHERE step = 1 ORDER BY node`, "- - 0.5 -"},
		{"steps.parquet", `SELECT value v FROM FILE ORDER BY step`, "0.0 0.5"},
	} {
		if got := read(c.file, c.query); got != c.want {
			t.Errorf("%s: %s, want %s", c.query, got, c.want)
		}
	}

	// the 3D model: a vertex for each corner of the triangles, in their order, with y up
	glb, err := os.ReadFile(filepath.Join(dir, GidModel))
	if err != nil {
		t.Fatal(err)
	}
	size := binary.LittleEndian.Uint32(glb[12:])
	if int(binary.LittleEndian.Uint32(glb[8:])) != len(glb) || !json.Valid(glb[20:20+size]) || len(glb) != 28+int(size)+2*6*12 {
		t.Fatalf("the glb is not valid: %d bytes", len(glb))
	}
	var at []float32
	for i := range 6 {
		at = append(at, math.Float32frombits(binary.LittleEndian.Uint32(glb[28+int(size)+4*i:])))
	}
	if !slices.Equal(at, []float32{1, 0, -2, 0, 3, -2}) { // the nodes 5 and 9
		t.Errorf("the vertices begin with %v", at)
	}
}

func TestGiDErrors(t *testing.T) {
	for _, c := range []struct{ what, mesh, results, want string }{
		{"binary", testGidMesh, "\x1f\x8b\x00", "not a text file of results of GiD"},
		{"cut in a number", testGidMesh, testGidResults + "Result \"T\" \"A\" 1 Scalar OnNodes\nValues\n1 -", "not complete"},
		{"cut in the values", testGidMesh, testGidResults + "Result \"T\" \"A\" 1 Scalar OnNodes\nValues\n1 2\n", "not complete"},
		{"other values", testGidMesh, testGidResults + "Result \"T\" \"A\" 1 Vector OnNodes\nValues\n1 2 3 4\n2 5\nEnd Values\n", "needs 3 values"},
		{"no triangles", "MESH \"a\" dimension 3 ElemType Hexahedra Nnode 8\nElements\n1 1 2 3 4 5 6 7 8\nEnd Elements\n", testGidResults, "no triangles"},
		{"a node missing", strings.Replace(testGidMesh, "9 0 2 3\n", "", 1), testGidResults, "has no coordinates"},
		{"no results", testGidMesh, "GiD Post Results File 1.0\n", "no results"},
		{"meshes that change", testGidMesh, "GiD Post Results File 1.0\nOnGroup \"a\"\n", "Group"},
	} {
		if _, err := writeGid(t, c.mesh, c.results); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want %q", c.what, err, c.want)
		}
	}
}
