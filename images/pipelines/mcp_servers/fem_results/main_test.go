package main

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// testResults writes three steps of two nodes and one triangle, in two files of each kind, as pipelines does
func testResults(t *testing.T) *FemResults {
	t.Helper()
	db, err := sql.Open("duckdb", "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "set_1"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, r := range [][2]int{{0, 1}, {2, 2}} {
		for kind, query := range map[string]string{
			// the value of a node is 100·step + node; that of the second mesh is not to be read
			"nodal": "SELECT step, mesh, node, (100*step + node + 5000*mesh)::FLOAT AS Disp_X, (-1000*step)::FLOAT AS Disp_Y FROM range(%d, %d) s(step), range(2) m(mesh), range(1, 3) n(node)",
			"elem":  "SELECT step, 0 AS mesh, 1 AS elem, point, (10*step + point)::FLOAT AS Stress FROM range(%d, %d) s(step), range(1, 4) p(point)",
		} {
			file := filepath.Join(dir, "set_1", fmt.Sprintf("%s_results_%04d-%04d.parquet", kind, r[0], r[1]))
			if _, err := db.Exec("COPY (" + fmt.Sprintf(query, r[0], r[1]+1) + ") TO " + quoteString(file) + " (FORMAT parquet)"); err != nil {
				t.Fatal(err)
			}
		}
	}
	metadata := `{"format": 2, "path": "set_1", "numberOfSteps": 3,
		"resultFields": [{"resultName": "Disp_X", "units": "m", "defaultModalValues": [0, 0, 1]}, {"resultName": "Disp_Y", "units": "m"}, {"resultName": "Stress", "units": "Pa"}],
		"meshes": [{"numNodes": 2, "numElems": 1, "nodalFields": ["Disp_X", "Disp_Y"], "elemFields": ["Stress"]}, {"numNodes": 2, "numElems": 0, "nodalFields": ["Disp_X"], "elemFields": []}],
		"ranges": [{"first": 0, "last": 1, "nodal": {"name": "nodal_results_0000-0001.parquet"}, "elem": {"name": "elem_results_0000-0001.parquet"}},
			{"first": 2, "last": 2, "nodal": {"name": "nodal_results_0002-0002.parquet"}, "elem": {"name": "elem_results_0002-0002.parquet"}}]}`
	if err := os.WriteFile(filepath.Join(dir, "metadata.json"), []byte(metadata), 0o644); err != nil {
		t.Fatal(err)
	}
	results, err := newFemResults(db, dir)
	if err != nil {
		t.Fatal(err)
	}
	return results
}

func TestSource(t *testing.T) {
	f := testResults(t)
	if got := strings.Join(f.resultsList.GetResultNames(), " "); got != "Disp_X Disp_Y Stress" || f.numNodes != 2 || f.numElements != 1 {
		t.Fatal(got, f.numNodes, f.numElements)
	}
	for _, c := range []struct {
		location string
		params   []float64
		names    []string
		query    string
		want     float64
	}{
		{"nodes", nil, []string{"Disp_X"}, "SELECT v0 FROM %s WHERE node = 2", 202},                      // the model's own factors
		{"nodes", nil, []string{"Disp_Y"}, "SELECT max(v0) FROM %s", 0},                                  // without them, the first step
		{"nodes", []float64{1, 0.5, 2}, []string{"Disp_X"}, "SELECT v0 FROM %s WHERE node = 1", 453.5},   // of both files
		{"nodes", []float64{0, 1e-7}, []string{"Disp_X"}, "SELECT 1e7 * v0 FROM %s WHERE node = 1", 101}, // a small factor is not 0
		{"nodes", []float64{0, 0, 0}, []string{"Disp_X"}, "SELECT count(*) + max(v0) FROM %s", 2},        // all 0
		{"nodes", []float64{0, 1}, []string{"Disp_X", "Disp_Y"}, "SELECT max(" + criticalExpression(2) + ") FROM %s", 1000},
		{"gauss_points", []float64{0, 1, 1}, []string{"Stress"}, "SELECT sum(v0) FROM %s WHERE elem = 1", 102},
	} {
		source, err := f.source(c.location, c.params, c.names...)
		if err != nil {
			t.Fatal(err)
		}
		var got float64
		if err := f.db.QueryRow(fmt.Sprintf(c.query, source)).Scan(&got); err != nil {
			t.Fatal(err, source)
		}
		if d := got - c.want; d > 1e-4 || d < -1e-4 {
			t.Errorf("%v %v: %v, want %v\n%s", c.names, c.params, got, c.want, source)
		}
	}
	// only the file of the step asked for
	if source, _ := f.source("nodes", nil, "Disp_X"); strings.Contains(source, "0000-0001") || !strings.Contains(source, "0002-0002") {
		t.Error(source)
	}
}

func TestOlderFormat(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "metadata.json"), []byte(`{"version": 1}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := newFemResults(nil, dir); err == nil {
		t.Error("the older format is taken as the present one")
	}
}
