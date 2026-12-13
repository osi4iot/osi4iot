package utils

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"

	_ "github.com/duckdb/duckdb-go/v2"
)

type testManifest struct {
	FemContent
	Type          string                           `json:"type"`
	Format        int                              `json:"format"`
	Path          string                           `json:"path"`
	Axes          [][]int                          `json:"axes"`
	Animation     json.RawMessage                  `json:"animation"`
	NumberOfSteps int                              `json:"numberOfSteps"`
	Meshes        []FemMeshInfo                    `json:"meshes"`
	Files         FemSetFiles                      `json:"files"`
	Ranges        map[string]map[string][2]float64 `json:"ranges"`
	Warnings      []string                         `json:"warnings"`
	ResultFields  []struct {
		ResultName  string      `json:"resultName"`
		Description string      `json:"description"`
		Location    string      `json:"location"`
		Linear      *bool       `json:"linear"`
		States      []int       `json:"states"`
		Derived     *FemDerived `json:"derived"`
	} `json:"resultFields"`
}

func (m testManifest) files() []string {
	var out []string
	add := func(f *FemFile) {
		if f != nil {
			out = append(out, f.Name)
		}
	}
	add(m.Files.Mesh)
	add(m.Files.Points)
	add(m.Files.StepIndex)
	for _, f := range m.Files.States {
		add(f.Nodal)
		add(f.Elem)
	}
	for _, f := range m.Files.Steps {
		add(f.Nodal)
		add(f.Elem)
	}
	for _, f := range m.Files.Histories {
		add(&f.FemFile)
	}
	return out
}

// convert writes the Parquet files of some results and reads their manifest, whose files must be those of the folder
func convert(t *testing.T, results map[string]any, sizes func(p *FemResultsProcessor)) (string, testManifest) {
	t.Helper()
	raw, err := json.Marshal(results)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	jsonPath := filepath.Join(dir, "fem.json")
	if err := os.WriteFile(jsonPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	p := NewFemResultsProcessor(filepath.Join(dir, "parquet"), "fem.json", "today")
	if sizes != nil {
		sizes(p)
	}
	if err := p.ProcessJSONFile(jsonPath); err != nil {
		t.Fatal(err)
	}
	raw, err = os.ReadFile(filepath.Join(dir, "parquet", "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !FemResultsManifestMatches(raw, "fem.json", "today") || FemResultsManifestMatches(raw, "fem.json", "yesterday") ||
		FemResultsManifestMatches([]byte(`{"fileName": "fem.json", "date": "today"}`), "fem.json", "today") {
		t.Error("FemResultsManifestMatches")
	}
	var m testManifest
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	if FemResultsPath(raw) != m.Path || m.Path == "" || FemResultsPath([]byte(`{"path": "../x"}`)) != "" {
		t.Error("FemResultsPath", m.Path)
	}
	if m.Files.States == nil || m.Files.Steps == nil || m.Files.Histories == nil { // admin_api and the viewer take lists
		t.Errorf("a list of files is null: %+v", m.Files)
	}
	if m.Type != FemResultsType || m.Animation != nil {
		t.Error(m.Type, string(m.Animation))
	}
	set := filepath.Join(dir, "parquet", m.Path)
	entries, _ := os.ReadDir(set)
	if len(entries) != len(m.files()) {
		t.Errorf("%v, and the manifest says %v", entries, m.files())
	}
	for _, name := range m.files() {
		if _, err := os.Stat(filepath.Join(set, name)); err != nil {
			t.Error(err)
		}
	}
	return set, m
}

func testField(name, location string, entries ...[]float64) map[string]any {
	values := map[string]any{}
	defaults := make([]float64, len(entries))
	for k, v := range entries {
		values[fmt.Sprintf("%s__%d", name, k+1)] = map[string]any{"itemSize": 1, "array": v}
	}
	defaults[len(entries)-1] = 1
	return map[string]any{"numberOfModes": len(entries), "defaultModalValues": defaults, "resultLocation": location, "modalValues": values}
}

func testDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("duckdb", "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func query(t *testing.T, db *sql.DB, q string) string {
	t.Helper()
	var out string
	if err := db.QueryRow("SELECT CAST(list(q) AS VARCHAR) FROM (" + q + ") q").Scan(&out); err != nil {
		t.Fatal(q, err)
	}
	return strings.ReplaceAll(out, "'", "")
}

// testAnimation converts an animation of steps of a strip of triangles, whose values cannot be compressed, and a symbol
func testAnimation(t *testing.T, steps int, fileBytes, chunkBytes int64) (string, testManifest, map[string][][]float64) {
	t.Helper()
	const elems = 700
	rng := rand.New(rand.NewSource(1))
	random := func(n int) [][]float64 {
		out := make([][]float64, steps)
		for k := range out {
			out[k] = make([]float64, n)
			for i := range out[k] {
				out[k][i] = rng.NormFloat64()
			}
		}
		return out
	}
	var nodes []int
	for e := 1; e <= elems; e++ {
		nodes = append(nodes, e, e+1, e+2)
	}
	values := map[string][][]float64{"Contact": random(elems + 2), "Disp_Y": random(elems + 2), "Disp_X": random(elems + 2), "Shell_Mx": random(3 * elems)}
	fields := map[string]any{"Shell_Mx": testField("Shell_Mx", "OnGaussPoints", values["Shell_Mx"]...)}
	for _, name := range []string{"Contact", "Disp_Y", "Disp_X"} {
		fields[name] = testField(name, "OnNodes", values[name]...)
	}
	times, frames := make([]float64, steps), make([][]float64, steps)
	for k := range frames {
		times[k], frames[k] = 0.1*float64(k), make([]float64, steps)
		frames[k][k] = 1
	}
	set, m := convert(t, map[string]any{
		"metadata": map[string]any{
			"version": 1, "axes": [][]int{{1, 0, 0}}, "deformationFields": []string{"Disp_X", "Disp_Y"},
			"animation":    map[string]any{"kind": "transient", "times": times, "frames": frames, "duration": 8, "loop": false},
			"resultFields": []map[string]any{{"resultName": "Contact", "description": "Contact pressure"}, {"resultName": "Shell_Mx"}, {"resultName": "Disp_X"}, {"resultName": "Disp_Y"}},
		},
		"meshResults": []map[string]any{
			{"name": "fem_mesh", "elemConnectivities": map[string]any{"itemSize": 3, "array": nodes}, "resultFields": fields},
			// the symbols have all the results, on their nodes, as fem writes them
			{"name": "fem_mesh_loads", "symbols": "loads", "elemConnectivities": map[string]any{"itemSize": 3, "array": []int{1, 2, 3}},
				"labels": []string{"Fz = -15 kN"}, "labelOf": []int{1, 1, 0}, "lifts": []float64{0, 0.5, 0, 0, 0.5, 0, 1, 2, 3},
				"resultFields": map[string]any{"Disp_X": testField("Disp_X", "OnNodes", random(3)...), "Shell_Mx": testField("Shell_Mx", "OnNodes", random(3)...)}},
		},
	}, func(p *FemResultsProcessor) { p.fileBytes, p.chunkBytes = fileBytes, chunkBytes })
	return set, m, values
}

func TestFemResultsSequence(t *testing.T) {
	// a step of Shell_Mx takes 2100 · 4 bytes: 3 in a row group, and 2 groups of its file (which has only that result)
	dir, m, values := testAnimation(t, 11, 60_000, 28_000)
	if m.NumberOfSteps != 11 || len(m.Axes) != 1 || m.ResultFields[0].Description != "Contact pressure" || m.ResultFields[1].Location != "elements" {
		t.Errorf("%+v", m)
	}
	if len(m.States)+len(m.Histories) != 0 || len(m.Sequences) != 1 {
		t.Fatalf("%+v", m.FemContent)
	}
	if s := m.Sequences[0]; s.Name != "animation" || s.Axis != "time" || s.Last != 10 || s.Superposable || s.Loop || s.Duration != 8 || s.Values != nil {
		t.Errorf("%+v", s)
	}
	if m.DefaultCombination != "default" || fmt.Sprint(m.Combinations) != "[{default  map[animation:1] <nil>}]" {
		t.Error(m.DefaultCombination, m.Combinations)
	}
	if got := fmt.Sprint(m.Meshes[0].NodalFields, m.Meshes[0].ElemFields, m.Meshes[1].NodalFields, m.Meshes[1].ElemFields, m.Meshes[0].NumNodes, m.Meshes[0].NumElems, m.Meshes[1].Labels); got != "[Disp_X Disp_Y Contact] [Shell_Mx] [Disp_X] [] 702 700 [Fz = -15 kN]" {
		t.Error(got)
	}
	ranges := m.Files.Steps
	if len(ranges) != 2 || ranges[0].First != 0 || ranges[0].Last != 5 || ranges[1].Last != 10 || len(ranges[0].Groups) != 2 ||
		ranges[1].Elem.Name != "elem_results_0006-0010.parquet" || ranges[1].Nodal.Name != "nodal_results_0006-0010.parquet" {
		t.Fatalf("%+v", ranges)
	}

	db := testDB(t)
	for _, r := range ranges {
		for _, f := range []*FemFile{r.Nodal, r.Elem} {
			info, err := os.Stat(filepath.Join(dir, f.Name))
			if err != nil || info.Size() != f.Bytes {
				t.Errorf("%s: %v, the manifest says %d", f.Name, err, f.Bytes)
			}
			// the row groups are those of the manifest: a reader can leave out the others by their steps
			got := query(t, db, fmt.Sprintf("SELECT stats_min_value::INT AS a, stats_max_value::INT AS b FROM parquet_metadata('%s') WHERE path_in_schema = 'step' ORDER BY row_group_id", filepath.Join(dir, f.Name)))
			want := ""
			for _, g := range r.Groups {
				want += fmt.Sprintf(", {a: %d, b: %d}", g.First, g.Last)
			}
			if got != "["+want[2:]+"]" {
				t.Errorf("%s: %v, the manifest says %v", f.Name, got, r.Groups)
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
			if want := float32(values[name][step][i]); v != want {
				t.Fatalf("%s, step %d, row %d: %v, want %v", name, step, i, v, want)
			}
			n++
		}
		rows.Close()
		if want := 11 * len(values[name][0]); n != want {
			t.Errorf("%s: %d values, want %d", name, n, want)
		}
	}
	if got := query(t, db, fmt.Sprintf("SELECT count(Disp_X) a, count(*) - count(Disp_Y) b FROM '%s/nodal_results_*.parquet' WHERE mesh = 1", dir)); got != "[{a: 33, b: 33}]" {
		t.Error(got)
	}
	if got := query(t, db, fmt.Sprintf("SELECT count(*) a, max(node_3) b FROM '%s/mesh.parquet'", dir)); got != "[{a: 701, b: 702}]" {
		t.Error(got)
	}
	if got := query(t, db, fmt.Sprintf("SELECT * FROM '%s/points.parquet' WHERE node = 3", dir)); got != "[{mesh: 1, node: 3, label: 0, lift_x: 1.0, lift_y: 2.0, lift_z: 3.0}]" {
		t.Error(got)
	}

	// the smallest and the largest of each step, without those of the symbols, and of the whole combination
	for name, of := range values {
		low, high, _ := FemRange(of[3])
		got := query(t, db, fmt.Sprintf("SELECT value, abs(%s__min - %v) < 1e-6 a, abs(%s__max - %v) < 1e-6 b FROM '%s/steps.parquet' WHERE step = 3", name, low, name, high, dir))
		if got != "[{value: 0.30000000000000004, a: true, b: true}]" {
			t.Error(name, got)
		}
		var all []float64
		for _, v := range of {
			all = append(all, v...)
		}
		low, high, _ = FemRange(all)
		if r := m.Ranges["default"][name]; math.Abs(r[0]-low) > 1e-6 || math.Abs(r[1]-high) > 1e-6 {
			t.Errorf("%s: %v, want %v to %v", name, r, low, high)
		}
	}
}

// a small animation goes whole in a file and a row group
func TestFemResultsSequenceSmall(t *testing.T) {
	_, m, _ := testAnimation(t, 11, femFileBytes, femChunkBytes)
	if f := m.Files.Steps; len(f) != 1 || len(f[0].Groups) != 1 || f[0].Last != 10 {
		t.Errorf("%+v", f)
	}
	// and what does not fit in a file goes a step in each
	_, m, _ = testAnimation(t, 3, 1, 1)
	if f := m.Files.Steps; len(f) != 3 || f[2].First != 2 {
		t.Errorf("%+v", f)
	}
}

// testContent are two load cases, a mode, two steps of a linear transient and two cases of a nonlinear analysis
func testContent() map[string]any {
	triangle := map[string]any{"itemSize": 3, "array": []int{1, 2, 3}}
	return map[string]any{
		"metadata": map[string]any{
			"deformationFields": []string{"Disp_X"},
			"resultFields": []map[string]any{{"resultName": "Disp_X", "units": "m"}, {"resultName": "Sx"}, {"resultName": "Sy"}, {"resultName": "Temp"}, {"resultName": "Von_Mises"},
				{"resultName": "VM", "derived": map[string]any{"rule": "vonMises", "of": map[string]string{"xx": "Sx", "yy": "Sy"}}},
				{"resultName": "Bad", "derived": map[string]any{"rule": "vonMises", "of": map[string]string{"xx": "Nothing"}}}},
			"states": []map[string]any{{"id": 2, "name": "Q", "kind": "load"}, {"id": 1, "name": "G", "kind": "load", "label": "Self weight"},
				{"id": 3, "name": "mode_1", "kind": "vibration", "frequency": 2.5}},
			"histories": []map[string]any{{"name": "quake", "axis": "time", "units": "s", "states": []int{3}, "values": []float64{0, 1, 2}, "coefficients": [][]float64{{0}, {2}, {-1}}}},
			"sequences": []map[string]any{{"name": "wind", "axis": "time", "entries": []int{4, 5}, "values": []float64{0, 4}, "superposable": true},
				{"name": "contact", "axis": "case", "entries": []int{6, 7}, "labels": []string{"ULS 1", "ULS 2"}}},
			"combinations": []map[string]any{{"name": "seismic", "factors": map[string]float64{"G": 1, "Q": 0.5, "quake": 1}},
				{"name": "both", "factors": map[string]float64{"G": 1, "quake": 1, "wind": 2}}},
		},
		"meshResults": []map[string]any{{"name": "fem_mesh", "elemConnectivities": triangle, "localX": []float64{1, 0, 0}, "resultFields": map[string]any{
			"Disp_X":    testField("Disp_X", "OnNodes", []float64{1, 2, 3}, []float64{10, 20, 30}, []float64{100, 0, -100}, []float64{7, 7, 7}, []float64{9, 9, 9}, []float64{4, 5, 6}, []float64{-4, -5, -6}),
			"Sx":        testField("Sx", "OnGaussPoints", []float64{1, 1, 1}, []float64{2, 2, 2}, []float64{3, 0, 0}, []float64{0, 0, 0}, []float64{0, 0, 0}, []float64{8, 8, 8}, []float64{0, 0, 0}),
			"Sy":        testField("Sy", "OnGaussPoints", []float64{0, 1, 2}, []float64{0, 0, 0}, []float64{0, 0, 0}, []float64{0, 0, 0}, []float64{0, 0, 0}, []float64{0, 0, 8}, []float64{0, 0, 0}),
			"Temp":      testField("Temp", "OnNodes", []float64{0, 0, 0}, []float64{0, 0, 0}, []float64{0, 0, 0}, []float64{0, 0, 0}, []float64{0, 0, 0}, []float64{0, 0, 0}, []float64{0, 0, 0}),
			"Von_Mises": testField("Von_Mises", "OnGaussPoints", []float64{5, 5, 5}, []float64{6, 6, 6}, []float64{7, 7, 7}, []float64{0, 0, 0}, []float64{0, 0, 0}, []float64{1, 1, 1}, []float64{2, 2, 2}),
		}}},
	}
}

func TestFemResultsContent(t *testing.T) {
	dir, m := convert(t, testContent(), nil)
	if len(m.Warnings) != 2 || !strings.Contains(m.Warnings[0], "Von_Mises") && !strings.Contains(m.Warnings[1], "Von_Mises") {
		t.Errorf("%q", m.Warnings)
	}
	if m.States[0].Name != "G" || m.States[2].Frequency != 2.5 || m.Histories[0].Frames != 3 || m.Sequences[1].First != 2 || m.Sequences[1].Last != 3 || m.DefaultCombination != "seismic" {
		t.Errorf("%+v", m.FemContent)
	}
	if got := strings.Join(m.files(), " "); got != "mesh.parquet steps.parquet nodal_states_0001-0003.parquet elem_states_0001-0003.parquet nodal_results_0000-0001.parquet elem_results_0000-0001.parquet nodal_results_0002-0003.parquet elem_results_0002-0003.parquet histories_0000-0002.parquet" &&
		// (both sequences fit in a file, in row groups apart)
		got != "mesh.parquet steps.parquet nodal_states_0001-0003.parquet elem_states_0001-0003.parquet nodal_results_0000-0003.parquet elem_results_0000-0003.parquet histories_0000-0002.parquet" {
		t.Error(got)
	}
	if g := m.Files.Steps[0].Groups; len(g) != 2 || g[0].Last != 1 {
		t.Errorf("a row group has steps of two sequences: %v", g)
	}
	db := testDB(t)
	for q, want := range map[string]string{
		"SELECT * FROM '%s/nodal_states_*.parquet' WHERE node = 2": "[{mesh: 0, node: 2, Disp_X__1: 2.0, Disp_X__2: 20.0, Disp_X__3: 0.0, Temp__1: 0.0}]",
		// Sy is 0 in the states 2 and 3: it has no columns for them
		"SELECT * FROM '%s/elem_states_*.parquet' WHERE point = 3":                                          "[{mesh: 0, elem: 1, point: 3, Sx__1: 1.0, Sx__2: 2.0, Sx__3: 0.0, Sy__1: 2.0, Von_Mises__1: 5.0, Von_Mises__2: 6.0, Von_Mises__3: 7.0}]",
		"SELECT * FROM '%s/histories_*.parquet' WHERE frame = 1":                                            "[{history: 0, frame: 1, value: 1.0, c__3: 2.0}]",
		"SELECT step, value, label, Disp_X__min, VM__max FROM '%s/steps.parquet' WHERE step > 0 ORDER BY 1": "[{step: 1, value: 4.0, label: NULL, Disp_X__min: 9.0, VM__max: 0.0}, {step: 2, value: NULL, label: ULS 1, Disp_X__min: 4.0, VM__max: 8.0}, {step: 3, value: NULL, label: ULS 2, Disp_X__min: -6.0, VM__max: 0.0}]",
		"SELECT * FROM '%s/mesh.parquet'":                                                                   "[{mesh: 0, elem: 1, node_1: 1, node_2: 2, node_3: 3, local_x: 1.0, local_y: 0.0, local_z: 0.0}]",
	} {
		if got := query(t, db, fmt.Sprintf(q, dir)); got != want {
			t.Errorf("%s:\n%s, want\n%s", q, got, want)
		}
	}
	for _, f := range m.ResultFields {
		switch f.ResultName {
		case "Sy":
			if fmt.Sprint(f.States) != "[1]" {
				t.Error(f.States)
			}
		case "Von_Mises":
			if f.Linear == nil || *f.Linear {
				t.Error("Von_Mises is taken as linear")
			}
		case "Bad":
			if f.Derived != nil {
				t.Error("a derived result without components stays")
			}
		}
	}
	// G + 0.5 Q + quake: at t = 1, 1 + 5 + 200; at t = 1, 3 + 15 − 200
	if r := m.Ranges["seismic"]["Disp_X"]; r != [2]float64{-182, 206} {
		t.Error(r)
	}
	if _, ok := m.Ranges["seismic"]["Von_Mises"]; ok {
		t.Error("the von Mises of the states is added up")
	}
}

// the states go to other files when they pass the size or the columns of one
func TestFemResultsStateFiles(t *testing.T) {
	dir, m := convert(t, testContent(), func(p *FemResultsProcessor) { p.fileColumns = 6; p.fileBytes = 1 << 20 })
	if f := m.Files.States; len(f) != 2 || f[0].Last != 2 || f[1].Nodal.Name != "nodal_states_0003-0003.parquet" {
		t.Errorf("%+v", f)
	}
	if got := query(t, testDB(t), fmt.Sprintf("SELECT Sx__3 FROM '%s/elem_states_0003-0003.parquet' WHERE point = 1", dir)); got != "[{Sx__3: 3.0}]" {
		t.Error(got)
	}
	// and the histories
	_, m = convert(t, testContent(), func(p *FemResultsProcessor) { p.fileBytes = 64 })
	if f := m.Files.Histories; len(f) != 2 || f[1].First != 2 || f[1].Name != "histories_0002-0002.parquet" {
		t.Errorf("%+v", f)
	}
}

// what a file says of itself and cannot be used is told, and the results are still there
func TestFemResultsWrongContent(t *testing.T) {
	results := testContent()
	results["metadata"].(map[string]any)["states"] = []map[string]any{{"id": 1, "name": "G"}}
	_, m := convert(t, results, nil)
	if len(m.States) != 7 || m.States[6].Name != "state_7" || len(m.Sequences) != 0 || len(m.Warnings) == 0 || !strings.Contains(m.Warnings[0]+m.Warnings[1], "__2") {
		t.Errorf("%+v %q", m.FemContent, m.Warnings)
	}
}

func TestInferredContent(t *testing.T) {
	describe := func(c *FemContent, steps []int) string {
		out := fmt.Sprint(len(c.States), " states ", len(steps), " steps")
		for _, s := range c.Sequences {
			out += " " + s.Axis
		}
		for _, h := range c.Histories {
			out += fmt.Sprint(" history of ", h.States)
		}
		return out
	}
	for animation, want := range map[string]string{
		`{"kind": "transient", "times": [0, 1, 2], "frames": [[1, 0, 0], [0, 1, 0], [0, 0, 1]]}`:          "0 states 3 steps time",
		`{"kind": "path", "times": [0, 1, 2], "loads": [0, 1, 0.5], "frames": [[1,0,0],[0,1,0],[0,0,1]]}`: "0 states 3 steps loadFactor",
		`{"kind": "transient", "times": [0, 1], "frames": [[0.2, 0, 0.4], [0.1, 0, 0]]}`:                  "3 states 0 steps history of [1 3]", // modes
		`{"kind": "mode", "mode": 2, "times": [0, 1], "frames": [[0, 0, 0], [0, 1, 0]], "frequency": 3}`:  "3 states 0 steps history of [2]",
		`{"kind": "transient", "times": [0, 1], "frames": [[1, 0], [0, 1]]}`:                              "3 states 0 steps", // of other results
		`null`: "3 states 0 steps", // load cases
		``:     "3 states 0 steps",
	} {
		if got := describe(inferredContent(json.RawMessage(animation), 3)); got != want {
			t.Errorf("%s: %s, want %s", animation, got, want)
		}
	}
	c, _ := inferredContent(json.RawMessage(`{"kind": "mode", "mode": 2, "times": [0, 1], "frames": [[0, 0, 0], [0, 1, 0]], "factor": 3}`), 3)
	if s := c.States[1]; s.Name != "mode_2" || s.Kind != "buckling" || s.Factor != 3 {
		t.Errorf("%+v", s)
	}
}
