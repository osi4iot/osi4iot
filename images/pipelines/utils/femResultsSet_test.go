package utils

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// testSet makes the files of the .zip of some results
func testSet(t *testing.T, results map[string]any, glb []byte) map[string][]byte {
	t.Helper()
	raw, err := json.Marshal(results)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := FemResultsZip(raw, glb, &out); err != nil {
		t.Fatal(err)
	}
	r, err := zip.NewReader(bytes.NewReader(out.Bytes()), int64(out.Len()))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{}
	for _, f := range r.File {
		in, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		if files[f.Name], err = io.ReadAll(in); err != nil {
			t.Fatal(err)
		}
	}
	return files
}

func processTestSet(t *testing.T, files map[string][]byte) (string, testManifest, error) {
	t.Helper()
	text := map[string]string{}
	for name, data := range files {
		text[name] = string(data)
	}
	dir, err := processTestZip(t, text, 1<<30)
	var m testManifest
	if err == nil {
		raw, readErr := os.ReadFile(filepath.Join(dir, FemManifest))
		if readErr != nil {
			t.Fatal(readErr)
		}
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		dir = filepath.Join(dir, m.Path)
		entries, _ := os.ReadDir(dir)
		if len(entries) != len(m.files()) {
			t.Errorf("%v, and the manifest says %v", entries, m.files())
		}
		for _, name := range m.files() {
			if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
				t.Error(err)
			}
		}
	}
	return dir, m, err
}

// a set says the same as the JSON that it comes from
func TestFemSetZip(t *testing.T) {
	_, want := convert(t, testContent(), nil)
	_, got, err := processTestSet(t, testSet(t, testContent(), nil))
	if err != nil {
		t.Fatal(err)
	}
	got.Path = want.Path
	if !reflect.DeepEqual(got, want) {
		t.Errorf("\n%+v\nwant\n%+v", got, want)
	}
}

// rewrite writes a file of a set again with DuckDB: "t" is its present table
func rewrite(t *testing.T, files map[string][]byte, name, query, options string) {
	t.Helper()
	dir := t.TempDir()
	from, to := filepath.Join(dir, "from.parquet"), filepath.Join(dir, "to.parquet")
	if err := os.WriteFile(from, files[name], 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := testDB(t).Exec(fmt.Sprintf("COPY (%s) TO '%s' (FORMAT parquet%s)", strings.ReplaceAll(query, "FROM t", "FROM '"+from+"'"), to, options)); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(to)
	if err != nil {
		t.Fatal(err)
	}
	files[name] = data
}

// the files of another program, with other names, codecs and row groups
func TestFemSetOfAnotherProgram(t *testing.T) {
	_, want := convert(t, testContent(), nil)
	files := testSet(t, testContent(), nil)
	for name := range files {
		if strings.HasSuffix(name, ".parquet") {
			rewrite(t, files, name, "SELECT * FROM t", ", COMPRESSION snappy")
		}
	}
	// (only what is asked of it: the extremes of the steps are calculated here)
	rewrite(t, files, "steps.parquet", "SELECT step, value, label FROM t", "")
	files["sequences.parquet"] = files["nodal_results_0000-0003.parquet"]
	delete(files, "nodal_results_0000-0003.parquet")
	files[FemManifest] = bytes.Replace(files[FemManifest], []byte("nodal_results_0000-0003.parquet"), []byte("sequences.parquet"), 1)
	files["other.parquet"] = files["mesh.parquet"]
	dir, got, err := processTestSet(t, files)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got.Ranges, want.Ranges) || got.Files.Steps[0].Nodal.Name != "nodal_results_0000-0003.parquet" {
		t.Errorf("%+v", got)
	}
	// one row group has all the steps: they are downloaded together
	if g := got.Files.Steps[0].Groups; len(g) != 1 || g[0].Last != 3 {
		t.Error(g)
	}
	if n := len(got.Warnings); n != len(want.Warnings)+2 && n != len(want.Warnings)+1 || !strings.Contains(strings.Join(got.Warnings, " "), "other.parquet is not used") {
		t.Errorf("%q", got.Warnings)
	}
	if v := query(t, testDB(t), fmt.Sprintf("SELECT VM__max FROM '%s/steps.parquet' WHERE step = 2", dir)); v != "[{VM__max: 8.0}]" {
		t.Error(v)
	}
}

// the files of an animation, with several files and row groups and the symbols of the loads
func TestFemSetSequence(t *testing.T) {
	dir, want, _ := testAnimation(t, 11, 60_000, 28_000)
	files := map[string][]byte{}
	for _, path := range append(want.paths(dir), filepath.Join(dir, "..", FemManifest)) {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		files[filepath.Base(path)] = data
	}
	_, got, err := processTestSet(t, files)
	if err != nil {
		t.Fatal(err)
	}
	got.Path = want.Path
	if !reflect.DeepEqual(got, want) {
		t.Errorf("\n%+v\nwant\n%+v", got, want)
	}
}

func (m testManifest) paths(dir string) (out []string) {
	for _, name := range m.files() {
		out = append(out, filepath.Join(dir, name))
	}
	return out
}

func TestFemSetProblems(t *testing.T) {
	const nodal, elem, steps = "nodal_states_0001-0003.parquet", "elem_states_0001-0003.parquet", "nodal_results_0000-0003.parquet"
	manifest := func(from, to string) func(*testing.T, map[string][]byte) {
		return func(t *testing.T, f map[string][]byte) {
			if !bytes.Contains(f[FemManifest], []byte(from)) {
				t.Fatalf("%s is not in %s", from, f[FemManifest])
			}
			f[FemManifest] = bytes.ReplaceAll(f[FemManifest], []byte(from), []byte(to))
		}
	}
	table := func(name, query string) func(*testing.T, map[string][]byte) {
		return func(t *testing.T, f map[string][]byte) { rewrite(t, f, name, query, "") }
	}
	for _, c := range []struct {
		want   string
		change func(*testing.T, map[string][]byte)
	}{
		{"its type must be", manifest(FemResultsType, "osi4iot-viewer-data")},
		{"its format is 4", manifest(`"format":3`, `"format":4`)},
		{"is not the name of a Parquet file", manifest(`"mesh.parquet"`, `"../mesh.parquet"`)},
		{"has no mesh.parquet", func(_ *testing.T, f map[string][]byte) { delete(f, "mesh.parquet") }},
		{"not a valid Parquet", func(_ *testing.T, f map[string][]byte) { f["mesh.parquet"] = []byte("PAR1 and nothing else PAR1") }},
		{"has no node 9", table("mesh.parquet", "SELECT * REPLACE (9::INT AS node_2) FROM t")},
		{"must have 1", table("mesh.parquet", "SELECT * FROM t UNION ALL SELECT * FROM t")},
		{"must have its three columns", table("mesh.parquet", "SELECT * EXCLUDE (local_z) FROM t")},
		{"not in order", table(nodal, "SELECT * FROM t ORDER BY node DESC")},
		{"must be of 32-bit floats", table(nodal, "SELECT * REPLACE (Disp_X__1::DOUBLE AS Disp_X__1) FROM t")},
		{"must be of 32-bit integers", table(nodal, "SELECT * REPLACE (node::BIGINT AS node) FROM t")},
		{"node is missing", table(nodal, "SELECT * REPLACE (NULL::INT AS node) FROM t")},
		{"Disp_Z__1 is not", table(nodal, "SELECT *, 0::FLOAT AS Disp_Z__1 FROM t")},
		{"Disp_X__9 is not", table(nodal, "SELECT *, 0::FLOAT AS Disp_X__9 FROM t")},
		{"a list or a structure", table(nodal, "SELECT * REPLACE ([Disp_X__1] AS Disp_X__1) FROM t")},
		{"its point is", table(elem, "SELECT * REPLACE (1::INT AS point) FROM t")},
		{"has no column Temp", table(steps, "SELECT * EXCLUDE (Temp) FROM t")},
		{"its step is", table(steps, "SELECT * FROM t ORDER BY node, step")},
		{"has no label", table("steps.parquet", "SELECT * REPLACE (NULL::VARCHAR AS label) FROM t")},
		{"has no value", table("steps.parquet", "SELECT * REPLACE (NULL::DOUBLE AS value) FROM t")},
		{"has no column c__3", table("histories_0000-0002.parquet", "SELECT * EXCLUDE (c__3) FROM t")},
		{"goes back in time", table("histories_0000-0002.parquet", "SELECT * REPLACE (-value AS value) FROM t")},
		{`combination "seismic"`, manifest(`"quake":1`, `"earthquake":1`)},
		{"steps from 2", manifest(`"first":2,"last":3`, `"first":3,"last":3`)},
		{"several 3D models", func(_ *testing.T, f map[string][]byte) { f["a.glb"], f["b.glb"] = []byte("x"), []byte("x") }},
		{"not a binary glTF", func(_ *testing.T, f map[string][]byte) { f["a.glb"] = []byte("x") }},
	} {
		files := testSet(t, testContent(), nil)
		c.change(t, files)
		if _, _, err := processTestSet(t, files); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
	// damaged in the middle: it is said, whatever the reader does with it
	files := testSet(t, testContent(), nil)
	data := files[nodal]
	for i := 8; i < len(data)/3; i++ {
		data[i] = 0xff
	}
	if _, _, err := processTestSet(t, files); err == nil {
		t.Error("a damaged file is taken")
	}
}

// the 3D model goes with the results, if it is that of their meshes
func TestFemSetModel(t *testing.T) {
	dir, err := writeGid(t, testGidMesh, testGidResults)
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{}
	for _, pattern := range []string{"*.*", "set_*/*"} {
		paths, _ := filepath.Glob(filepath.Join(dir, pattern))
		for _, path := range paths {
			if filepath.Ext(path) == ".msh" || filepath.Ext(path) == ".res" {
				continue
			}
			if files[filepath.Base(path)], err = os.ReadFile(path); err != nil {
				t.Fatal(err)
			}
		}
	}
	got, _, err := processTestSet(t, files)
	if err != nil {
		t.Fatal(err)
	}
	if glb, err := os.ReadFile(filepath.Join(got, "..", GidModel)); err != nil || !bytes.Equal(glb, files[GidModel]) {
		t.Error("the 3D model is not there", err)
	}
	var m testManifest
	if err := json.Unmarshal(files[FemManifest], &m); err != nil {
		t.Fatal(err)
	}
	files[GidModel] = bytes.Replace(files[GidModel], []byte(`"`+m.Meshes[0].Name+`"`), []byte(`"`+strings.Repeat("x", len(m.Meshes[0].Name))+`"`), -1)
	if _, _, err := processTestSet(t, files); err == nil || !strings.Contains(err.Error(), "in the same order") {
		t.Error(err)
	}
}

// the row groups of DuckDB do not begin with a step
func TestFemSetUnevenGroups(t *testing.T) {
	dir, want, _ := testAnimation(t, 11, 1<<30, 28_000)
	files := map[string][]byte{}
	for _, path := range append(want.paths(dir), filepath.Join(dir, "..", FemManifest)) {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		files[filepath.Base(path)] = data
	}
	for _, kind := range []string{"nodal", "elem"} {
		rewrite(t, files, kind+"_results_0000-0010.parquet", "SELECT * FROM t", ", ROW_GROUP_SIZE 4096")
	}
	_, got, err := processTestSet(t, files)
	if err != nil {
		t.Fatal(err)
	}
	// 2100 rows a step: the row groups begin in the steps 0, 1.95, 3.9, 5.85, 7.8 and 9.75
	if g := fmt.Sprint(got.Files.Steps[0].Groups); g != "[{0 1} {2 3} {4 5} {6 7} {8 9} {10 10}]" || !reflect.DeepEqual(got.Ranges, want.Ranges) {
		t.Error(g)
	}
	if !strings.Contains(strings.Join(got.Warnings, " "), "do not begin with a step") {
		t.Errorf("%q", got.Warnings)
	}
}
