package main

import (
	"bytes"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mark3labs/mcp-go/mcp"
)

// testResults are a triangle with two load cases, a mode with a history, a transient of three steps in two files and two
// cases of a nonlinear analysis, as pipelines writes them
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
	for name, query := range map[string]string{
		// (the values of the second mesh are not to be read)
		"nodal_states_0001-0002":  "SELECT mesh, node, (node + 5000*mesh)::FLOAT AS Disp_X__1, (10*node)::FLOAT AS Disp_X__2 FROM range(2) m(mesh), range(1, 4) n(node)",
		"nodal_states_0003-0003":  "SELECT mesh, node, (100*(2 - node))::FLOAT AS Disp_X__3 FROM range(2) m(mesh), range(1, 4) n(node)",
		"elem_states_0001-0002":   "SELECT 0 AS mesh, 1 AS elem, point, point::FLOAT AS Sx__1, 3::FLOAT AS Sy__2, 5::FLOAT AS VM__1, 6::FLOAT AS VM__2 FROM range(1, 4) p(point)",
		"elem_states_0003-0003":   "SELECT 0 AS mesh, 1 AS elem, point, 7::FLOAT AS VM__3 FROM range(1, 4) p(point)",
		"nodal_results_0000-0001": "SELECT step, mesh, node, (step + node/10 + 5000*mesh)::FLOAT AS Disp_X FROM range(2) s(step), range(2) m(mesh), range(1, 4) n(node)",
		"nodal_results_0002-0004": "SELECT step, mesh, node, (CASE step WHEN 2 THEN -20 WHEN 3 THEN 3 ELSE 4 END + node/10)::FLOAT AS Disp_X FROM range(2, 5) s(step), range(1) m(mesh), range(1, 4) n(node)",
		"elem_results_0000-0001":  "SELECT step, 0 AS mesh, 1 AS elem, point, 0::FLOAT AS Sx, 0::FLOAT AS Sy, 1::FLOAT AS VM FROM range(2) s(step), range(1, 4) p(point)",
		"elem_results_0002-0004":  "SELECT step, 0 AS mesh, 1 AS elem, point, 0::FLOAT AS Sx, 0::FLOAT AS Sy, step::FLOAT AS VM FROM range(2, 5) s(step), range(1, 4) p(point)",
		// the second mesh has the largest values of the steps 0 and 1
		"steps":               "SELECT * FROM (VALUES (0, 0.0, NULL, 0.1, 5000.3, 1, 1), (1, 0.5, NULL, 1.1, 5001.3, 1, 1), (2, 2.0, NULL, -19.9, -19.7, 2, 2), (3, NULL, 'ULS 1', 3.1, 3.3, 3, 3), (4, NULL, 'ULS 2', 4.1, 4.3, 4, 4)) v(step, value, label, Disp_X__min, Disp_X__max, VM__min, VM__max)",
		"histories_0000-0002": "SELECT * FROM (VALUES (0, 0, 0.0, 0.0), (0, 1, 1.0, 2.0), (0, 2, 2.0, -1.0)) v(history, frame, value, c__3)",
	} {
		if _, err := db.Exec("COPY (" + query + ") TO " + quoteString(filepath.Join(dir, "set_1", name+".parquet")) + " (FORMAT parquet)"); err != nil {
			t.Fatal(name, err)
		}
	}
	manifest := `{"format": 3, "path": "set_1", "numberOfSteps": 5,
		"resultFields": [{"resultName": "Disp_X", "units": "m"}, {"resultName": "Sx", "units": "Pa", "states": [1]}, {"resultName": "Sy", "units": "Pa", "states": [2]}, {"resultName": "VM", "units": "Pa", "linear": false},
			{"resultName": "Mises", "units": "Pa", "derived": {"rule": "vonMises", "of": {"xx": "Sx", "xy": "Sy"}}}],
		"states": [{"id": 1, "name": "G", "label": "Self weight", "kind": "load"}, {"id": 2, "name": "Q"}, {"id": 3, "name": "mode_1", "kind": "vibration", "frequency": 2.5}],
		"histories": [{"name": "quake", "axis": "time", "units": "s", "states": [3], "firstRow": 0, "frames": 3}],
		"sequences": [{"name": "wind", "axis": "time", "units": "s", "first": 0, "last": 2, "superposable": true}, {"name": "contact", "axis": "case", "first": 3, "last": 4}],
		"spectra": [{"name": "EC8", "states": [3], "rule": "SRSS", "directions": [{"name": "x", "factor": 1, "peaks": [0.5]}]}],
		"combinations": [{"name": "ULS", "factors": {"G": 1, "Q": 2}}, {"name": "seismic", "factors": {"G": 1, "quake": 1}}, {"name": "all", "factors": {"G": 1, "quake": 1, "wind": 1}}, {"name": "spectral", "factors": {"G": 1, "EC8": 1}}],
		"defaultCombination": "ULS",
		"meshes": [{"numNodes": 3, "numElems": 1, "nodalFields": ["Disp_X"], "elemFields": ["Sx", "Sy", "VM"]}, {"name": "loads", "symbols": "loads", "numNodes": 3, "numElems": 0, "nodalFields": ["Disp_X"], "elemFields": []}],
		"files": {"states": [{"first": 1, "last": 2, "nodal": {"name": "nodal_states_0001-0002.parquet"}, "elem": {"name": "elem_states_0001-0002.parquet"}},
				{"first": 3, "last": 3, "nodal": {"name": "nodal_states_0003-0003.parquet"}, "elem": {"name": "elem_states_0003-0003.parquet"}}],
			"steps": [{"first": 0, "last": 1, "nodal": {"name": "nodal_results_0000-0001.parquet"}, "elem": {"name": "elem_results_0000-0001.parquet"}},
				{"first": 2, "last": 4, "nodal": {"name": "nodal_results_0002-0004.parquet"}, "elem": {"name": "elem_results_0002-0004.parquet"}}],
			"stepIndex": {"name": "steps.parquet"}, "histories": [{"first": 0, "last": 2, "name": "histories_0000-0002.parquet"}]}}`
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	f, err := newFemResults(db, dir)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestAnswers(t *testing.T) {
	f := testResults(t)
	type args = map[string]any
	for _, c := range []struct {
		tool string
		args args
		want string
	}{
		{"max", args{"result_name": "Disp_X"}, "Max value 63m in Node 3"}, // the default: 3 + 2 · 30
		{"max", args{"result_name": "Disp_X", "params": []any{0.0, 1.0}}, "Max value 30m in Node 3"},
		{"max", args{"result_name": "Disp_X", "params": []any{0.0, 0.0, 1.0}}, "Max value 100m in Node 1"},
		{"min", args{"result_name": "Disp_X", "coefficients": args{"G": -2.0}}, "Min value -6m in Node 3"},
		{"max", args{"result_name": "Disp_X", "combination": "Q"}, `Max value 30m in Node 3 (combination "Q")`}, // a state alone
		// with the history: at its end, in an instant, between two, and the worst
		{"max", args{"result_name": "Disp_X", "combination": "seismic"}, `Max value 103m in Node 3 (combination "seismic", t = 2 s, step 3 of 3)`},
		{"max", args{"result_name": "Disp_X", "combination": "seismic", "at": 0.5}, `Max value 101m in Node 1 (combination "seismic", t = 0.5 s)`},
		{"max", args{"result_name": "Disp_X", "combination": "seismic", "over": "time"}, `Max value 201m in Node 1 (combination "seismic", t = 1 s, step 2 of 3)`},
		{"critical", args{"result_names": []any{"Disp_X"}, "over": "combinations"}, `Critical value 202.7m in Node 3 (combination "all", t = 1 s)`},
		// a history and a sequence: G + 2 · mode + wind at 1 s, a third of the way between its steps at 0.5 and 2 s
		{"max", args{"result_name": "Disp_X", "combination": "all", "at": 1.0}, `Max value 195.1m in Node 1 (combination "all", t = 1 s)`},
		// the sequences: the largest of the second mesh is not looked at
		{"max", args{"result_name": "Disp_X", "combination": "wind", "over": "time"}, `Max value 1.3m in Node 3 (combination "wind", t = 0.5 s, step 2 of 3)`},
		{"critical", args{"result_names": []any{"Disp_X"}, "combination": "wind", "over": "time"}, `Critical value 19.9m in Node 1 (combination "wind", t = 2 s, step 3 of 3)`},
		{"max", args{"result_name": "Disp_X", "combination": "wind", "step": 1.0}, `Max value 0.3m in Node 3 (combination "wind", t = 0 s, step 1 of 3)`},
		{"max", args{"result_name": "Disp_X", "combination": "contact", "case": "ULS 1"}, `Max value 3.3m in Node 3 (combination "contact", case "ULS 1")`},
		{"max", args{"result_name": "VM", "combination": "contact", "over": "time"}, `Max value 4Pa at element 1, gauss point 1 (combination "contact", case "ULS 2")`},
		// what is calculated from the components: √(Sx² + 3 Sxy²), with Sy as the shear
		{"max", args{"result_name": "Mises"}, "Max value 10.817Pa at element 1, gauss point 3"},
		{"max", args{"result_name": "VM", "combination": "Q"}, `Max value 6Pa at element 1, gauss point 1 (combination "Q")`},
		{"node", args{"result_name": "Disp_X", "node_id": 2.0}, "Node value for 'Disp_X': 42m"},
		{"node", args{"result_name": "Disp_X", "node_id": 1.0, "combination": "seismic", "over": "time"}, `Node value for 'Disp_X': max= 201m (combination "seismic", t = 1 s, step 2 of 3), min= -99m (combination "seismic", t = 2 s, step 3 of 3)`},
		{"node", args{"result_name": "Disp_X", "node_id": 1.0, "combination": "wind", "over": "time"}, `Node value for 'Disp_X': max= 1.1m (combination "wind", t = 0.5 s, step 2 of 3), min= -19.9m (combination "wind", t = 2 s, step 3 of 3)`},
		{"elem", args{"result_name": "Sx", "element_id": 1.0}, "Element values for 'Sx': avg= 2Pa, min= 1Pa, max= 3Pa"},
		{"elem", args{"result_name": "Sx", "element_id": 1.0, "combination": "Q"}, `Element values for 'Sx': avg= 0.0Pa, min= 0.0Pa, max= 0.0Pa (combination "Q")`},
		// a spectrum: 1, 2, 3 ± 0.5 · |100, 0, −100|
		{"max", args{"result_name": "Disp_X", "combination": "spectral"}, `Max value 53m in Node 3 (combination "spectral")`},
		{"min", args{"result_name": "Disp_X", "combination": "spectral"}, `Min value -49m in Node 1 (combination "spectral")`},
		{"critical", args{"result_names": []any{"Disp_X"}, "coefficients": args{"G": -1.0, "EC8": 2.0}}, "Critical value 103m in Node 3"},
		{"node", args{"result_name": "Disp_X", "node_id": 1.0, "combination": "spectral"}, `Node value for 'Disp_X', with a response spectrum: max= 51m, min= -49m (combination "spectral")`},
		// what cannot be answered is said
		{"max", args{"result_name": "VM"}, "error: the values of VM do not add up"},
		{"max", args{"result_name": "Disp_X", "coefficients": args{"contact": 1.0, "G": 1.0}}, `error: the sequence "contact" is of a nonlinear analysis`},
		{"max", args{"result_name": "Disp_X", "combination": "nothing"}, `error: there is no combination "nothing"`},
		{"max", args{"result_name": "Disp_X", "coefficients": args{"X": 1.0}}, `error: there is no state, history, sequence or spectrum "X"`},
		{"max", args{"result_name": "Mises", "combination": "spectral"}, "error: Mises is not given with a spectrum"},
		{"max", args{"result_name": "Disp_X", "coefficients": args{"EC8": 1.0, "contact": 1.0}}, `error: the sequence "contact" is of a nonlinear`},
		{"max", args{"result_name": "Disp_X", "combination": "seismic", "at": 7.0}, "error: 'at' is out of the results, which go from t = 0 s to t = 2 s"},
		{"max", args{"result_name": "Disp_X", "combination": "contact", "case": "ULS 9"}, `error: there is no case "ULS 9"`},
		{"max", args{"result_name": "Disp_X", "at": 1.0}, "error: this combination does not change"},
		{"max", args{"result_name": "Disp_X", "combination": "wind", "step": 4.0}, "error: invalid 'step' argument: they go from 1 to 3"},
		{"node", args{"result_name": "Disp_X", "node_id": 0.0}, "error: invalid or missing 'node_id'"},
	} {
		call := map[string]func() (*mcp.CallToolResult, error){
			"max":      func() (*mcp.CallToolResult, error) { return f.extremeValue(c.args, "Max", largest) },
			"min":      func() (*mcp.CallToolResult, error) { return f.extremeValue(c.args, "Min", smallest) },
			"critical": func() (*mcp.CallToolResult, error) { return f.extremeValue(c.args, "Critical", critical) },
			"node":     func() (*mcp.CallToolResult, error) { return f.valueAt(c.args, onNodes) },
			"elem":     func() (*mcp.CallToolResult, error) { return f.valueAt(c.args, onElements) },
		}[c.tool]
		r, err := call()
		got := ""
		if err != nil {
			got = "error: " + err.Error()
		} else {
			got = r.Content[0].(mcp.TextContent).Text
		}
		if got != c.want && !(err != nil && strings.HasPrefix(c.want, "error") && strings.HasPrefix(got, c.want)) {
			t.Errorf("%s %v:\n%s, want\n%s", c.tool, c.args, got, c.want)
		}
	}
}

func TestDescribe(t *testing.T) {
	got := testResults(t).describe()
	for _, want := range []string{"Mesh: 3 nodes, 1 elements.", "Disp_X [m]", "- G (Self weight), load", "- mode_1, vibration, 2.5 Hz",
		"History of the states quake: 3 steps, from t = 0 s to t = 2 s.", "the cases: ULS 1, ULS 2; it goes alone", "- ULS = 1·G + 2·Q (the one shown by default)", "Response spectrum EC8: the largest response of 1 modes, by SRSS, along 1·x.", "spectral = 1·EC8 + 1·G"} {
		if !strings.Contains(got, want) {
			t.Errorf("%q is missing in\n%s", want, got)
		}
	}
}

// parametricResults is a membrane with an inflation and a wind from the front or from the side (nonlinear, 3 + 2 points),
// or a bridge with a moving load (the states are its positions)
func parametricResults(t *testing.T, moving bool) *FemResults {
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
	files := map[string]string{
		"nodal_steps": "SELECT step, 0 AS mesh, node, (10*step + node)::FLOAT AS Disp_X FROM range(6) s(step), range(1, 4) n(node)",
		"steps": "SELECT *, 10*step + 1 AS Disp_X__min, 10*step + 3 AS Disp_X__max FROM (VALUES (0, 200.0::DOUBLE, 0.0::DOUBLE, 0.0::DOUBLE), (1, 200, 100, 0), (2, 400, 0, 0), (3, 400, 100, 0), (4, 200, 0, 100), (5, 400, 0, 100))" +
			" v(step, param__p_int, param__w_front, param__w_lat) ORDER BY step",
	}
	manifest := `{"format": 3, "path": "set_1", "parameters": [{"name": "p_int", "units": "Pa", "default": 200}, {"name": "w_front", "units": "Pa"}, {"name": "w_lat", "label": "Side wind", "units": "Pa"}],
		"resultFields": [{"resultName": "Disp_X", "units": "m"}],
		"sequences": [{"name": "hangar", "axis": "parameters", "first": 0, "last": 5, "families": [{"name": "frontal", "grid": {"p_int": [200, 400], "w_front": [0, 100]}}, {"name": "lateral", "grid": {"p_int": [200, 400], "w_lat": [0, 100]}}]}],
		"combinations": [{"name": "shown", "factors": {"hangar": 1}}], "defaultCombination": "shown",
		"meshes": [{"numNodes": 3, "numElems": 1, "nodalFields": ["Disp_X"]}],
		"files": {"steps": [{"first": 0, "last": 5, "nodal": {"name": "nodal_steps.parquet"}}], "stepIndex": {"name": "steps.parquet"}}}`
	if moving {
		files = map[string]string{
			"nodal_states": "SELECT 0 AS mesh, node, 1::FLOAT AS Disp_X__1, (CASE node WHEN 1 THEN 10 ELSE 0 END)::FLOAT AS Disp_X__2, (CASE node WHEN 2 THEN 20 ELSE 0 END)::FLOAT AS Disp_X__3 FROM range(1, 4) n(node)",
			"histories":    "SELECT * FROM (VALUES (0, 0, 0.0::DOUBLE, 1.0::DOUBLE, 0.0::DOUBLE), (0, 1, 5, 0, 1)) v(history, frame, value, c__2, c__3)",
		}
		manifest = `{"format": 3, "path": "set_1", "parameters": [{"name": "x", "units": "m"}], "resultFields": [{"resultName": "Disp_X", "units": "m"}],
			"states": [{"id": 1, "name": "G"}, {"id": 2, "name": "pos_1"}, {"id": 3, "name": "pos_2"}],
			"histories": [{"name": "truck", "axis": "parameter", "parameter": "x", "units": "m", "states": [2, 3], "frames": 2}],
			"combinations": [{"name": "ULS", "factors": {"G": 1, "truck": 1.5}}], "defaultCombination": "ULS",
			"meshes": [{"numNodes": 3, "numElems": 1, "nodalFields": ["Disp_X"]}],
			"files": {"states": [{"first": 1, "last": 3, "nodal": {"name": "nodal_states.parquet"}}], "histories": [{"first": 0, "last": 1, "name": "histories.parquet"}]}}`
	}
	for name, query := range files {
		if _, err := db.Exec("COPY (" + query + ") TO " + quoteString(filepath.Join(dir, "set_1", name+".parquet")) + " (FORMAT parquet)"); err != nil {
			t.Fatal(name, err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	f, err := newFemResults(db, dir)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestParameters(t *testing.T) {
	type args = map[string]any
	for _, c := range []struct {
		moving bool
		args   args
		want   string
	}{
		{false, args{}, "Max value 3m in Node 3 (p_int = 200 Pa; w_front = 0 Pa; w_lat = 0 Pa)"},
		{false, args{"parameters": args{"p_int": 250.0, "w_front": 100.0}}, "Max value 18m in Node 3 (p_int = 250 Pa; w_front = 100 Pa; w_lat = 0 Pa; interpolated)"},
		{false, args{"parameters": args{"p_int": 900.0}}, "Max value 23m in Node 3 (p_int = 400 Pa; w_front = 0 Pa; w_lat = 0 Pa; p_int = 900 Pa is out of what was calculated, from 200 to 400: the values are those of 400)"},
		{false, args{"over": "parameters"}, "Max value 53m in Node 3 (p_int = 400 Pa; w_front = 0 Pa; w_lat = 100 Pa)"},
		{false, args{"over": "parameters", "parameters": args{"p_int": 200.0}}, "Max value 43m in Node 3 (p_int = 200 Pa; w_front = 0 Pa; w_lat = 100 Pa)"},
		{false, args{"over": "combinations"}, `Max value 53m in Node 3 (combination "shown", p_int = 400 Pa; w_front = 0 Pa; w_lat = 100 Pa)`},
		{false, args{"parameters": args{"w_front": 50.0, "w_lat": 50.0}}, "error: w_front = 50 Pa, w_lat = 50 Pa: not calculated together"},
		{false, args{"parameters": args{"wind": 50.0}}, `error: there is no parameter "wind"`},
		{false, args{"over": "time"}, "error: this combination does not change along the time, but with parameters"},
		{false, args{"over": "parameters", "parameters": args{"p_int": 250.0}}, "error: nothing was calculated with those values"},
		{true, args{}, "Max value 16m in Node 1 (x = 0 m)"},
		{true, args{"parameters": args{"x": 4.0}}, "Max value 25m in Node 2 (x = 4 m)"},
		{true, args{"over": "parameters"}, "Max value 31m in Node 2 (x = 5 m)"},
		{true, args{"combination": "G", "parameters": args{"x": 4.0}}, `error: these values do not depend on "x"`},
	} {
		f := parametricResults(t, c.moving)
		c.args["result_name"] = "Disp_X"
		r, err := f.extremeValue(c.args, "Max", largest)
		got := ""
		if err != nil {
			got = "error: " + err.Error()
		} else {
			got = r.Content[0].(mcp.TextContent).Text
		}
		if got != c.want && !(strings.HasPrefix(c.want, "error") && strings.HasPrefix(got, c.want)) {
			t.Errorf("%v:\n%s, want\n%s", c.args, got, c.want)
		}
	}
	f := parametricResults(t, false)
	if r, err := f.valueAt(map[string]any{"result_name": "Disp_X", "node_id": 2.0, "over": "parameters"}, onNodes); err != nil || !strings.Contains(r.Content[0].(mcp.TextContent).Text, "max= 52m (p_int = 400 Pa") {
		t.Error(r, err)
	}
	for moving, wants := range map[bool][]string{
		false: {"- p_int, by default p_int = 200 Pa", "- w_lat (Side wind)", "Nonlinear analyses hangar: 6", "- lateral: change together p_int from 200 to 400 Pa (2 values), w_lat from 0 to 100 Pa (2 values)"},
		true:  {"History of the states truck: 2 steps", "it moves with the parameter x"},
	} {
		got := parametricResults(t, moving).describe()
		for _, want := range wants {
			if !strings.Contains(got, want) {
				t.Errorf("%q is missing in\n%s", want, got)
			}
		}
	}
}

// A model with several meshes, each one with its own results
func TestSeveralMeshes(t *testing.T) {
	f := testResults(t)
	f.manifest.Meshes[0].Name, f.manifest.Meshes[1].Name, f.manifest.Meshes[1].Symbols = "slab", "beams", ""
	f.meshes = []int{0, 1}
	for _, c := range []struct {
		do   func() (*mcp.CallToolResult, error)
		want string
	}{
		{func() (*mcp.CallToolResult, error) {
			return f.extremeValue(map[string]any{"result_name": "Disp_X"}, "Max", largest)
		}, `Max value 5063m in Node 3 of the mesh "beams"`},
		{func() (*mcp.CallToolResult, error) {
			return f.extremeValue(map[string]any{"result_name": "Mises"}, "Max", largest)
		}, `Max value 10.817Pa at element 1, gauss point 3 of the mesh "slab"`},
		{func() (*mcp.CallToolResult, error) {
			return f.valueAt(map[string]any{"result_name": "Disp_X", "node_id": 2.0}, onNodes)
		}, `Node value of the mesh "slab" for 'Disp_X': 42m`},
		{func() (*mcp.CallToolResult, error) {
			return f.valueAt(map[string]any{"result_name": "Disp_X", "node_id": 2.0, "mesh": "beams"}, onNodes)
		}, `Node value of the mesh "beams" for 'Disp_X': 5042m`},
		{func() (*mcp.CallToolResult, error) { return f.count(func(m Mesh) int { return m.NumElems }), nil }, "mesh \"slab\": 1\nmesh \"beams\": 0"},
	} {
		r, err := c.do()
		if err != nil {
			t.Error(err)
		} else if got := r.Content[0].(mcp.TextContent).Text; got != c.want {
			t.Errorf("%s, want %s", got, c.want)
		}
	}
	if got := f.describe(); !strings.Contains(got, `- "beams": 3 nodes, 0 elements; Disp_X`+"\n") || !strings.Contains(got, "; Disp_X, Sx, Sy, VM, Mises\n") {
		t.Error(got)
	}
}

// the sums that are not done twice: only the files of the states and steps asked for are read
func TestOnlyWhatIsNeeded(t *testing.T) {
	f := testResults(t)
	for _, name := range []string{"nodal_states_0003-0003", "nodal_results_0000-0001", "elem_states_0001-0002"} {
		if err := os.Remove(filepath.Join(f.setPath, name+".parquet")); err != nil {
			t.Fatal(err)
		}
	}
	for _, args := range []map[string]any{{"result_name": "Disp_X"}, {"result_name": "Disp_X", "combination": "contact"}} {
		if _, err := f.extremeValue(args, "Max", largest); err != nil {
			t.Error(args, err)
		}
	}
}

func TestOlderFormat(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(`{"format": 2, "meshes": [{}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := newFemResults(nil, dir); err == nil || !strings.Contains(fmt.Sprint(err), "format 2") {
		t.Error(err)
	}
}

// the values are combined as in pipelines: the file is the same
func TestSameContent(t *testing.T) {
	for _, name := range []string{"fem_content.go", "fem_parameters.go"} {
		ours, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		theirs, err := os.ReadFile("../../utils/" + name)
		if err != nil {
			t.Skip(err)
		}
		after := func(b []byte) []byte { _, rest, _ := bytes.Cut(b, []byte("\n")); return rest }
		if !bytes.Equal(after(ours), after(theirs)) {
			t.Errorf("%s is not that of pipelines/utils: copy it, with package main", name)
		}
	}
}
