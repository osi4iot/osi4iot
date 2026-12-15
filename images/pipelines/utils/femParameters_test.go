package utils

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
)

// the membrane of docs/formato_resultados_fem.md, section 14: an inflation with the wind from the front or from the side.
// Disp = p·(1 + front/1000)·(1 + 2·side/1000)/100, linear between the points in each variable.
func testParametric() (FemContent, []map[string]float64) {
	p, w := []float64{200, 300, 400}, []float64{0, 100, 200, 300}
	var points []map[string]float64
	for _, a := range p {
		for _, b := range w {
			points = append(points, map[string]float64{"p_int": a, "w_front": b})
		}
	}
	for _, a := range p {
		for _, b := range w[1:] {
			points = append(points, map[string]float64{"p_int": a, "w_lat": b})
		}
	}
	return FemContent{
		Parameters: []FemParameter{{Name: "p_int", Units: "Pa", Default: 300}, {Name: "w_front", Units: "Pa", Tolerance: 1}, {Name: "w_lat", Units: "Pa", Tolerance: 1}},
		Sequences: []FemSequence{{Name: "hangar", Axis: "parameters", First: 0, Last: 20, Entries: []int{1, 21}, Points: points, Play: "w_front", Families: []FemFamily{
			{Name: "frontal", Grid: map[string][]float64{"p_int": p, "w_front": w}, Order: []string{"p_int", "w_front"}},
			{Name: "lateral", Grid: map[string][]float64{"p_int": p, "w_lat": w}},
		}}},
	}, points
}

func testDisp(p map[string]float64) float64 {
	return p["p_int"] * (1 + p["w_front"]/1000) * (1 + 2*p["w_lat"]/1000) / 100
}

func TestParametricMix(t *testing.T) {
	c, points := testParametric()
	if err := c.Check(); err != nil {
		t.Fatal(err)
	}
	if missing, err := c.checkPoints(); err != nil || missing != nil {
		t.Fatal(missing, err)
	}
	no := false
	c.Sequences = append(c.Sequences, FemSequence{Name: "jumps", Axis: "parameters", First: 21, Last: 23, Points: []map[string]float64{{"p_int": 1}, {"p_int": 2}, {"p_int": 4}},
		Families: []FemFamily{{Name: "a", Grid: map[string][]float64{"p_int": {1, 2, 4}}, Interpolate: &no}}},
		FemSequence{Name: "loose", Axis: "parameters", First: 24, Last: 26, Points: []map[string]float64{{"p_int": 0, "w_lat": 0}, {"p_int": 10, "w_lat": 0}, {"p_int": 10, "w_lat": 100}},
			Families: []FemFamily{{Name: "b", Points: []map[string]float64{{"p_int": 0, "w_lat": 0}, {"p_int": 10, "w_lat": 0}, {"p_int": 10, "w_lat": 100}}}}})
	mixOf := func(sequence string, given map[string]float64) (*FemMix, error) {
		b, err := c.Combination(sequence)
		if err != nil {
			t.Fatal(err)
		}
		return c.Mix(b, nil, given, femGivenAxes{&c})
	}
	for _, v := range []struct {
		sequence string
		given    map[string]float64
		kind     string
		steps    string
		notice   string
	}{
		{"hangar", nil, "calculated", "map[4:1]", ""}, // those by default
		{"hangar", map[string]float64{"w_front": 100}, "calculated", "map[5:1]", ""},
		{"hangar", map[string]float64{"p_int": 310, "w_front": 140}, "interpolated", "map[5:0.54 6:0.36 9:0.06 10:0.04]", ""},
		{"hangar", map[string]float64{"w_lat": 150}, "interpolated", "map[15:0.5 16:0.5]", ""},
		{"hangar", map[string]float64{"w_front": 0.5, "w_lat": 100}, "calculated", "map[15:1]", ""}, // the noise of a sensor
		{"hangar", map[string]float64{"p_int": 500, "w_front": 300}, "calculated", "map[11:1]", "p_int = 500 Pa is out of what was calculated, from 200 to 400"},
		{"jumps", map[string]float64{"p_int": 3.5}, "nearest", "map[23:1]", "nearest point calculated: p_int = 4 Pa"},
		{"loose", map[string]float64{"p_int": 9, "w_lat": 20}, "nearest", "map[25:1]", "nearest"},
		{"loose", map[string]float64{"p_int": 10, "w_lat": 100}, "calculated", "map[26:1]", ""},
	} {
		mix, err := mixOf(v.sequence, v.given)
		if err != nil {
			t.Error(v.given, err)
			continue
		}
		steps := map[int]float64{}
		for k, w := range mix.Steps {
			steps[k] = math.Round(w*1e9) / 1e9
		}
		notices := strings.Join(mix.Place.Notices, "; ")
		if fmt.Sprint(steps) != v.steps || mix.Place.Kind != v.kind || (v.notice == "") != (notices == "") || !strings.Contains(notices, v.notice) {
			t.Errorf("%s %v: %v %s %q, want %s %s %q", v.sequence, v.given, steps, mix.Place.Kind, notices, v.steps, v.kind, v.notice)
		}
	}
	// the interpolation is exact for what is linear in each variable
	given := map[string]float64{"p_int": 333, "w_front": 222}
	mix, _ := mixOf("hangar", given)
	sum := 0.0
	for k, w := range mix.Steps {
		sum += w * testDisp(points[k])
	}
	if math.Abs(sum-testDisp(given)) > 1e-9 {
		t.Error(sum, testDisp(given))
	}
	for _, v := range []struct {
		given map[string]float64
		want  string
	}{
		{map[string]float64{"w_front": 100, "w_lat": 50}, "w_front = 100 Pa, w_lat = 50 Pa: not calculated together. What changes together is frontal (p_int, w_front); lateral (p_int, w_lat)"},
		{map[string]float64{"wind": 1}, `there is no parameter "wind": they are p_int, w_front, w_lat`},
		{map[string]float64{"p_int": math.NaN()}, "is NaN"},
	} {
		if _, err := mixOf("hangar", v.given); err == nil || !strings.Contains(err.Error(), v.want) {
			t.Error(v.given, err)
		}
	}
	// a point that did not converge: the nearest one when it is needed
	c.Sequences[0].Points = points[:20]
	c.Sequences[0].Last = 19
	if missing, err := c.checkPoints(); err != nil || len(missing) != 1 || !strings.Contains(missing[0], "p_int = 400 Pa, w_front = 0 Pa, w_lat = 300 Pa") {
		t.Error(missing, err)
	}
	if mix, err := mixOf("hangar", map[string]float64{"p_int": 390, "w_lat": 290}); err != nil || mix.Place.Kind != "nearest" || len(mix.Steps) != 1 {
		t.Error(mix, err)
	}
}

func TestParametricCheck(t *testing.T) {
	for want, change := range map[string]func(c *FemContent){
		`there is no parameter "x"`:    func(c *FemContent) { c.Sequences[0].Families[0].Grid["x"] = []float64{1} },
		"from the least":               func(c *FemContent) { c.Sequences[0].Families[0].Grid["p_int"] = []float64{2, 1} },
		"a grid or a list":             func(c *FemContent) { c.Sequences[0].Families[0].Grid = nil },
		"needs parameters":             func(c *FemContent) { c.Sequences[0].Families = nil },
		"is given twice":               func(c *FemContent) { c.Parameters[0].Name = "hangar" },
		"cannot be fixed":              func(c *FemContent) { c.Sequences[0].Families[0].Fixed = map[string]float64{"p_int": 1} },
		`order: "w_lat"`:               func(c *FemContent) { c.Sequences[0].Families[0].Order = []string{"w_lat"} },
		`play: there is no parameter`:  func(c *FemContent) { c.Sequences[0].Play = "x" },
		`history "h": there is no par`: func(c *FemContent) { c.Histories = []FemHistory{{Name: "h", Axis: "parameter", Parameter: "x"}} },
	} {
		c, _ := testParametric()
		change(&c)
		if err := c.Check(); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", want, err)
		}
	}
	for want, change := range map[string]func(p []map[string]float64){
		"are the same point": func(p []map[string]float64) { p[1] = p[0] },
		"is of no family":    func(p []map[string]float64) { p[1] = map[string]float64{"p_int": 250} },
	} {
		c, points := testParametric()
		change(points)
		if _, err := c.checkPoints(); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", want, err)
		}
	}
}

// testParametricResults is the membrane with its results, as a JSON
func testParametricResults() map[string]any {
	c, points := testParametric()
	var disp [][]float64
	for _, p := range points {
		u := testDisp(p)
		disp = append(disp, []float64{u, 2 * u, 3 * u})
	}
	return map[string]any{
		"metadata": map[string]any{"resultFields": []any{map[string]any{"resultName": "Disp_X", "units": "m"}}, "deformationFields": []string{"Disp_X"},
			"parameters": c.Parameters, "sequences": c.Sequences},
		"meshResults": []any{map[string]any{"name": "fabric", "elemConnectivities": map[string]any{"itemSize": 3, "array": []int{1, 2, 3}},
			"resultFields": map[string]any{"Disp_X": testField("Disp_X", "OnNodes", disp...)}}},
	}
}

func TestParametricFiles(t *testing.T) {
	dir, m := convert(t, testParametricResults(), nil)
	if len(m.Warnings) > 0 || len(m.Parameters) != 3 || m.NumberOfSteps != 21 || m.DefaultCombination != "default" || len(m.Sequences[0].Families) != 2 || m.Sequences[0].Points != nil {
		t.Fatalf("%+v %q", m.FemContent, m.Warnings)
	}
	db := testDB(t)
	steps := fmt.Sprintf("read_parquet('%s/steps.parquet')", dir)
	if got := query(t, db, "SELECT step, value, param__p_int, param__w_front, param__w_lat, round(Disp_X__max, 4) AS top FROM "+steps+" WHERE step IN (6, 20) ORDER BY step"); got != "[{step: 6, value: NULL, param__p_int: 300.0, param__w_front: 200.0, param__w_lat: 0.0, top: 10.8}, {step: 20, value: NULL, param__p_int: 400.0, param__w_front: 0.0, param__w_lat: 300.0, top: 19.2}]" {
		t.Error(got)
	}
	// the same set in a .zip gives the same files
	files := testSet(t, testParametricResults(), nil)
	if _, again, err := processTestSet(t, files); err != nil || len(again.Warnings) > 0 || fmt.Sprint(again.Sequences) != fmt.Sprint(m.Sequences) || fmt.Sprint(again.Ranges) != fmt.Sprint(m.Ranges) {
		t.Error(err, again.Warnings, again.Sequences)
	}
	rewrite(t, files, "steps.parquet", "SELECT * REPLACE (250.0::DOUBLE AS param__p_int) FROM t", "")
	if _, _, err := processTestSet(t, files); err == nil || !strings.Contains(err.Error(), "the same point") {
		t.Error(err)
	}
}

// a moving load: each state is a position, and a history gives their coefficients along x
func TestMovingLoad(t *testing.T) {
	results := map[string]any{
		"metadata": map[string]any{"resultFields": []any{map[string]any{"resultName": "Disp_X", "units": "m"}}, "deformationFields": []string{"Disp_X"},
			"parameters": []any{map[string]any{"name": "x_truck", "units": "m"}, map[string]any{"name": "x_car", "units": "m", "default": 5}},
			"states":     []any{map[string]any{"id": 1, "name": "G"}, map[string]any{"id": 2, "name": "pos_1", "kind": "position"}, map[string]any{"id": 3, "name": "pos_2", "kind": "position"}, map[string]any{"id": 4, "name": "pos_3", "kind": "position"}},
			"histories": []any{map[string]any{"name": "truck", "parameter": "x_truck", "units": "m", "states": []int{2, 3, 4}, "values": []float64{0, 5, 10}},
				map[string]any{"name": "car", "axis": "parameter", "parameter": "x_car", "units": "m", "states": []int{2, 3, 4}, "values": []float64{0, 5, 10}}},
			"combinations": []any{map[string]any{"name": "ULS", "factors": map[string]any{"G": 1.35, "truck": 1.5, "car": 0.1}}}},
		"meshResults": []any{map[string]any{"name": "deck", "elemConnectivities": map[string]any{"itemSize": 3, "array": []int{1, 2, 3}},
			"resultFields": map[string]any{"Disp_X": testField("Disp_X", "OnNodes", []float64{1, 1, 1}, []float64{10, 0, 0}, []float64{0, 20, 0}, []float64{0, 0, 30})}}},
	}
	_, m := convert(t, results, nil)
	if len(m.Warnings) > 0 || m.DefaultCombination != "ULS" || len(m.Histories) != 2 || m.Histories[0].Parameter != "x_truck" || m.Histories[0].Axis != "parameter" {
		t.Fatalf("%+v %q", m.FemContent, m.Warnings)
	}
	// the scale takes in every position of both
	if r := m.Ranges["ULS"]["Disp_X"]; math.Abs(r[0]-1.35) > 1e-5 || math.Abs(r[1]-(1.35+1.6*30)) > 1e-5 {
		t.Error(r)
	}
	raw, _ := json.Marshal(results["metadata"])
	var metadata map[string]json.RawMessage
	_ = json.Unmarshal(raw, &metadata)
	c, _, err := declaredContent(metadata, 4)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := c.Combination("ULS")
	mix, err := c.Mix(b, nil, map[string]float64{"x_truck": 7}, femGivenAxes{c})
	if err != nil {
		t.Fatal(err)
	}
	if got := mix.States; len(got) != 3 || math.Abs(got[3]-(1.5*0.6+0.1)) > 1e-12 || math.Abs(got[4]-0.6) > 1e-12 || got[1] != 1.35 {
		t.Error(got)
	}
	if moved, _ := c.Moved(b.Factors); fmt.Sprint(moved) != "[x_truck x_car]" || mix.Place.Values["x_car"] != 5 {
		t.Error(moved, mix.Place)
	}
}
