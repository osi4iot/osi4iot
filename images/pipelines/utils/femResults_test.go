package utils

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"testing"

	_ "github.com/duckdb/duckdb-go/v2"
)

type testMetadata struct {
	Format        int            `json:"format"`
	Path          string         `json:"path"`
	Axes          [][]int        `json:"axes"`
	NumberOfSteps int            `json:"numberOfSteps"`
	StepAccess    string         `json:"stepAccess"`
	Meshes        []FemMeshInfo  `json:"meshes"`
	Ranges        []FemFileRange `json:"ranges"`
	ResultFields  []struct {
		ResultName         string    `json:"resultName"`
		Description        string    `json:"description"`
		DefaultModalValues []float64 `json:"defaultModalValues"`
		StepMin            []float64 `json:"stepMin"`
		StepMax            []float64 `json:"stepMax"`
	} `json:"resultFields"`
}

// testFemResults converts an animation of steps of a strip of triangles, whose values cannot be compressed, and a symbol
func testFemResults(t *testing.T, steps int, fileBytes, chunkBytes int64) (string, testMetadata, map[string]ResultField) {
	t.Helper()
	const elems = 700
	rng := rand.New(rand.NewSource(1))
	mesh := MeshResult{Name: "fem_mesh", ElemConnectivities: ElemConnectivities{ItemSize: 3}, ResultFields: map[string]ResultField{}}
	for e := 1; e <= elems; e++ {
		mesh.ElemConnectivities.Array = append(mesh.ElemConnectivities.Array, e, e+1, e+2)
	}
	field := func(name, location string, n int) ResultField {
		f := ResultField{NumberOfModes: steps, ResultLocation: location, ModalValues: map[string]ModalValue{}, DefaultModalValues: make([]float64, steps)}
		f.DefaultModalValues[steps-1] = 1
		for k := 1; k <= steps; k++ {
			values := make([]float64, n)
			for i := range values {
				values[i] = rng.NormFloat64()
			}
			f.ModalValues[fmt.Sprintf("%s__%d", name, k)] = ModalValue{ItemSize: 1, Array: values}
		}
		return f
	}
	for _, name := range []string{"Contact", "Disp_Y", "Disp_X"} {
		mesh.ResultFields[name] = field(name, "OnNodes", elems+2)
	}
	mesh.ResultFields["Shell_Mx"] = field("Shell_Mx", "OnGaussPoints", 3*elems)
	// the symbols have all the results, on their nodes, as fem writes them
	loads := MeshResult{Name: "fem_mesh_loads", Symbols: "loads", ElemConnectivities: ElemConnectivities{ItemSize: 3, Array: []int{1, 2, 3}},
		ResultFields: map[string]ResultField{"Disp_X": field("Disp_X", "OnNodes", 3), "Shell_Mx": field("Shell_Mx", "OnNodes", 3)}}
	frames := make([][]float64, steps)
	for k := range frames {
		frames[k] = make([]float64, steps)
		frames[k][k] = 1
	}
	raw, err := json.Marshal(map[string]any{
		"metadata": map[string]any{
			"version": 1, "axes": [][]int{{1, 0, 0}}, "animation": map[string]any{"frames": frames}, "deformationFields": []string{"Disp_X", "Disp_Y"},
			"resultFields": []map[string]any{{"resultName": "Contact", "description": "Contact pressure"}, {"resultName": "Shell_Mx"}, {"resultName": "Disp_X"}, {"resultName": "Disp_Y"}},
		},
		"meshResults": []map[string]any{
			{"name": mesh.Name, "elemConnectivities": mesh.ElemConnectivities, "resultFields": mesh.ResultFields},
			{"name": loads.Name, "symbols": loads.Symbols, "elemConnectivities": loads.ElemConnectivities, "resultFields": loads.ResultFields},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	jsonPath := filepath.Join(dir, "fem.json")
	if err := os.WriteFile(jsonPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	p := NewFemResultsProcessor(filepath.Join(dir, "parquet"), "fem.json", "today")
	p.fileBytes, p.chunkBytes = fileBytes, chunkBytes
	if err := p.ProcessJSONFile(jsonPath); err != nil {
		t.Fatal(err)
	}
	raw, err = os.ReadFile(filepath.Join(dir, "parquet", "metadata.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !FemResultsMetadataMatches(raw, "fem.json", "today") || FemResultsMetadataMatches(raw, "fem.json", "yesterday") ||
		FemResultsMetadataMatches([]byte(`{"fileName": "fem.json", "date": "today"}`), "fem.json", "today") {
		t.Error("FemResultsMetadataMatches")
	}
	var m testMetadata
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	if FemResultsPath(raw) != m.Path || m.Path == "" || FemResultsPath([]byte(`{"path": "../x"}`)) != "" {
		t.Error("FemResultsPath", m.Path)
	}
	return filepath.Join(dir, "parquet", m.Path), m, mesh.ResultFields
}

func TestFemResultsParquet(t *testing.T) {
	// a step of Shell_Mx takes 2100 · 4 bytes: 3 in a row group, and 2 groups of its file (which has only that result)
	dir, m, fields := testFemResults(t, 11, 60_000, 28_000)
	if m.NumberOfSteps != 11 || m.StepAccess != "range" || len(m.Axes) != 1 || m.ResultFields[0].Description != "Contact pressure" {
		t.Errorf("%+v", m)
	}
	if got := fmt.Sprint(m.Meshes); got != "[{fem_mesh  702 700 [Disp_X Disp_Y Contact] [Shell_Mx]} {fem_mesh_loads loads 3 1 [Disp_X] []}]" {
		t.Error(got)
	}
	if len(m.Ranges) != 2 || m.Ranges[0].First != 0 || m.Ranges[0].Last != 5 || m.Ranges[1].Last != 10 || len(m.Ranges[0].Groups) != 2 ||
		m.Ranges[1].Elem.Name != "elem_results_0006-0010.parquet" || m.Ranges[1].Nodal.Name != "nodal_results_0006-0010.parquet" {
		t.Fatalf("%+v", m.Ranges)
	}

	db, err := sql.Open("duckdb", "")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	entries, _ := os.ReadDir(dir)
	if len(entries) != 5 {
		t.Errorf("%v", entries)
	}
	for _, r := range m.Ranges {
		for _, f := range []*FemFile{r.Nodal, r.Elem} {
			info, err := os.Stat(filepath.Join(dir, f.Name))
			if err != nil || info.Size() != f.Bytes {
				t.Errorf("%s: %v, its metadata say %d", f.Name, err, f.Bytes)
			}
			// the row groups are those of the metadata: a reader can leave out the others by their steps
			rows, err := db.Query(fmt.Sprintf("SELECT stats_min_value::INT, stats_max_value::INT FROM parquet_metadata('%s') WHERE path_in_schema = 'step' ORDER BY row_group_id", filepath.Join(dir, f.Name)))
			if err != nil {
				t.Fatal(err)
			}
			var groups []FemStepRange
			for rows.Next() {
				var g FemStepRange
				if err := rows.Scan(&g.First, &g.Last); err != nil {
					t.Fatal(err)
				}
				groups = append(groups, g)
			}
			rows.Close()
			if fmt.Sprint(groups) != fmt.Sprint(r.Groups) {
				t.Errorf("%s: %v, its metadata say %v", f.Name, groups, r.Groups)
			}
		}
	}

	// every value is in its place
	for name, kind := range map[string]string{"Contact": "nodal", "Disp_X": "nodal", "Disp_Y": "nodal", "Shell_Mx": "elem"} {
		index := "node - 1"
		if kind == "elem" {
			index = "3 * (elem - 1) + point - 1"
		}
		rows, err := db.Query(fmt.Sprintf("SELECT step, %s, %s FROM '%s/%s_results_*.parquet' WHERE mesh = 0", index, name, dir, kind))
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for rows.Next() {
			var step, i int
			var v float32
			if err := rows.Scan(&step, &i, &v); err != nil {
				t.Fatal(err)
			}
			if want := float32(fields[name].ModalValues[fmt.Sprintf("%s__%d", name, step+1)].Array[i]); v != want {
				t.Fatalf("%s, step %d, row %d: %v, want %v", name, step, i, v, want)
			}
			n++
		}
		rows.Close()
		if want := 11 * len(fields[name].ModalValues[name+"__1"].Array); n != want {
			t.Errorf("%s: %d values, want %d", name, n, want)
		}
	}
	var n, nulls int
	if err := db.QueryRow(fmt.Sprintf("SELECT count(Disp_X), count(*) - count(Disp_Y) FROM '%s/nodal_results_*.parquet' WHERE mesh = 1", dir)).Scan(&n, &nulls); err != nil || n != 33 || nulls != 33 {
		t.Error(n, nulls, err)
	}
	if err := db.QueryRow(fmt.Sprintf("SELECT count(*), max(node_3) FROM '%s/mesh.parquet'", dir)).Scan(&n, &nulls); err != nil || n != 701 || nulls != 702 {
		t.Error(n, nulls, err)
	}

	// the smallest and the largest of each step, without those of the symbols
	for _, f := range m.ResultFields {
		values := fields[f.ResultName].ModalValues[f.ResultName+"__4"].Array
		low, high := values[0], values[0]
		for _, v := range values {
			low, high = min(low, v), max(high, v)
		}
		if len(f.StepMin) != 11 || f.StepMin[3] != low || f.StepMax[3] != high || len(f.DefaultModalValues) != 11 {
			t.Errorf("%s: %v to %v, want %v to %v", f.ResultName, f.StepMin, f.StepMax, low, high)
		}
	}
}

// a small animation goes whole in a file and a row group
func TestFemResultsParquetSmall(t *testing.T) {
	_, m, _ := testFemResults(t, 11, femFileBytes, femChunkBytes)
	if len(m.Ranges) != 1 || len(m.Ranges[0].Groups) != 1 || m.Ranges[0].Last != 10 {
		t.Errorf("%+v", m.Ranges)
	}
	// and what does not fit in a file goes a step in each
	_, m, _ = testFemResults(t, 3, 1, 1)
	if len(m.Ranges) != 3 || m.Ranges[2].First != 2 {
		t.Errorf("%+v", m.Ranges)
	}
}

func TestStepAccess(t *testing.T) {
	for animation, want := range map[string]string{
		`{"frames": [[0, 0, 0], [1, 0, 0], [0.5, 0.5, 0], [0, 0, 1]]}`: "range",
		`{"frames": [[0.2, 0.1, 0.4]]}`:                                "all", // modes
		`{"frames": [[1, 0, 0.5]]}`:                                    "all",
		`null`:                                                         "all", // load cases
		``:                                                             "all",
	} {
		if got := stepAccess(json.RawMessage(animation), 3); got != want {
			t.Errorf("%s: %s", animation, got)
		}
	}
}
