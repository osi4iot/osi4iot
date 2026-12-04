package nodes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"pipelines/common"
	"pipelines/fem"
	"pipelines/llmagent"
)

type femDrawn struct{ charts []common.XYChart }

func femTest(t *testing.T) (*femTools, *femDrawn, func(tool string, args map[string]any) (map[string]any, error)) {
	t.Helper()
	d := &femDrawn{}
	f := newFemTools(func(c common.XYChart) (string, error) {
		d.charts = append(d.charts, c)
		return fmt.Sprintf("chart_%024x", len(d.charts)), nil
	})
	return f, d, func(tool string, args map[string]any) (map[string]any, error) {
		for _, x := range f.tools() {
			if x.Name() != "fem_solver__"+tool {
				continue
			}
			// what the agent must say, which most tests are not about
			_, said := args["expected_size"]
			model, ok := args["model"].(string)
			if args["model"] != nil && !ok {
				data, err := json.Marshal(args["model"])
				model, ok = string(data), err == nil
			}
			if ok && tool == "solve" && !said {
				if m, err := fem.ParseJSON([]byte(model)); err == nil {
					full := map[string]any{"expected_size": m.Structure().Size, "expected_bars": m.Bars()}
					points := [][]float64{}
					for _, p := range m.Structure().PointLoads {
						points = append(points, p.At)
					}
					if len(points) > 0 {
						full["expected_points"] = points
					}
					if lines := m.Structure().LineLoads; len(lines) > 0 {
						full["expected_lines"] = lines
					}
					for k, v := range args {
						full[k] = v
					}
					args = full
				}
			}
			data, _ := json.Marshal(args)
			text, err := x.Execute(context.Background(), string(data))
			if err != nil {
				return nil, err
			}
			var out map[string]any
			if err := json.Unmarshal([]byte(text), &out); err != nil {
				t.Fatal(err)
			}
			return out, nil
		}
		t.Fatal("no tool " + tool)
		return nil, nil
	}
}

const femBeamModel = `{"problem":"structural","mesh":{"beam":{"L":4,"n":2}},"materials":{"m":{"E":1000,"rho":3}},"sections":{"s":{"A":100,"Iz":2}},
"supports":[{"nodes":"start","fix":"fixed"}],"loads":[{"nodes":"end","fy":-10}]}`

func dig(v any, path ...string) any {
	for _, k := range path {
		m, _ := v.(map[string]any)
		v = m[k]
	}
	return v
}

func TestFemToolSolve(t *testing.T) {
	_, _, call := femTest(t)
	r, err := call("solve", map[string]any{"model": femBeamModel, "nodes": "end", "elements": "[0]"})
	if err != nil {
		t.Fatal(err)
	}
	want := -0.10667
	if v, _ := dig(r, "node_values", "2", "uy").(float64); math.Abs(v-want) > 1e-9 {
		t.Errorf("uy = %v", dig(r, "node_values"))
	}
	if v, _ := dig(r, "element_values", "0", "extremes", "Mz", "min").(float64); v != -40 {
		t.Errorf("Mz: %v", dig(r, "element_values"))
	}
	if v, _ := dig(r, "reactions", "fy", "0").(float64); v != 10 {
		t.Errorf("reactions: %v", r["reactions"])
	}
	id, _ := r["model_id"].(string)
	// The same model with another load, and then other analysis: only the changes.
	r, err = call("solve", map[string]any{"model_id": id, "changes": `{"loads":[{"nodes":"end","fy":-20}]}`, "expected_points": "[[4, 0]]", "nodes": `{"x":4}`})
	if err != nil {
		t.Fatal(err)
	}
	if v, _ := dig(r, "node_values", "2", "uy").(float64); math.Abs(v-2*want) > 2e-5 {
		t.Errorf("changed load: %v", v)
	}
	r, err = call("solve", map[string]any{"model_id": r["model_id"], "changes": `{"analysis":{"type":"modal","modes":2},"loads":null,"mesh":{"beam":{"n":1}}}`, "expected_size": []float64{4, 0}, "nodes": "1"})
	if err != nil {
		t.Fatal(err)
	}
	if modes, _ := dig(r, "summary", "modes").([]any); len(modes) != 2 || r["nodes"] != 2.0 {
		t.Errorf("modal: %v", r)
	}
	if dig(r, "node_values", "1", "mode1_uy") == nil {
		t.Errorf("shape: %v", r["node_values"])
	}
	// The first model is still the first: the changes made another one.
	if r, err = call("solve", map[string]any{"model_id": id, "nodes": "2"}); err != nil || math.Abs(dig(r, "node_values", "2", "uy").(float64)-want) > 1e-9 {
		t.Errorf("the first model changed: %v %v", r, err)
	}
	// Some models send the object, not its text.
	var object any
	_ = json.Unmarshal([]byte(femBeamModel), &object)
	if _, err := call("solve", map[string]any{"model": object, "nodes": []any{0, 2}}); err != nil {
		t.Error(err)
	}
	// A transient: peaks, and the values of the last instant if they are asked for.
	tr := strings.Replace(femBeamModel, `"loads"`, `"analysis":{"type":"transient","dt":0.1,"steps":10},"output":{"fields":"last","history":[{"nodes":"end","fields":["uy"]}]},"loads"`, 1)
	r, err = call("solve", map[string]any{"model": tr, "nodes": "end", "elements": 1})
	if err != nil || dig(r, "node_values", "2", "uy") == nil || r["values_at_time"] != 1.0 || dig(r, "element_values", "1", "extremes") == nil {
		t.Errorf("transient: %v %v", r, err)
	}
	r, err = call("solve", map[string]any{"model": strings.Replace(tr, `"fields":"last",`, "", 1), "nodes": "end"})
	if err != nil || r["note"] == nil {
		t.Errorf("without fields: %v %v", r, err)
	}
	// Plane elements and shells.
	for _, typ := range []string{"QU08", "SHELL3D"} {
		r, err := call("solve", map[string]any{"model": `{"problem":"structural","mesh":{"rect":{"lx":2,"ly":1,"nx":4,"ny":2,"elemType":"` + typ + `"}},"materials":{"m":{"E":1000}},"sections":{"s":{"t":0.1}},
		"supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"boundary":"right","qx":5}]}`, "elements": "[0,3]", "nodes": "tr"})
		if err != nil || dig(r, "element_values", "3") == nil || len(dig(r, "node_values").(map[string]any)) != 1 {
			t.Errorf("%s: %v %v", typ, r, err)
		}
	}
}

func TestFemToolErrors(t *testing.T) {
	_, _, call := femTest(t)
	for name, c := range map[string]struct {
		args map[string]any
		want string
	}{
		"field":     {map[string]any{"model": strings.Replace(femBeamModel, "supports", "suports", 1)}, "suports"},
		"free":      {map[string]any{"model": strings.Replace(femBeamModel, `"fixed"`, `"pinned"`, 1)}, "move freely"},
		"json":      {map[string]any{"model": "{"}, "not valid JSON"},
		"array":     {map[string]any{"model": "[1]"}, "must be a JSON object"},
		"none":      {map[string]any{}, "required"},
		"both":      {map[string]any{"model": femBeamModel, "model_id": "x"}, "not both"},
		"unknown":   {map[string]any{"model_id": "model_00"}, "send the whole model"},
		"changes":   {map[string]any{"model": femBeamModel, "changes": `{"loads":null}`}, "model_id"},
		"parameter": {map[string]any{"modell": "x"}, "modell"},
		"nodes":     {map[string]any{"model": femBeamModel, "nodes": "left"}, "left"},
		"node 9":    {map[string]any{"model": femBeamModel, "nodes": "9"}, "does not exist"},
		"mesh":      {map[string]any{"model": strings.Replace(femBeamModel, `"beam"`, `"bean"`, 1)}, "bean"},
		"mesh two":  {map[string]any{"model": strings.Replace(femBeamModel, `"mesh"`, `"nodes":[[0,0]],"mesh"`, 1)}, "nodes: comes from mesh"},
		"too long":  {map[string]any{"model": strings.Repeat(" ", 1) + `{"x":"` + strings.Repeat("a", femMaxModelBytes) + `"}`}, "too long"},
		"too many":  {map[string]any{"model": strings.Replace(femBeamModel, `"n":2`, `"n":50`, 1), "nodes": "all"}, "30 at most"},
		"too big":   {map[string]any{"model": strings.Replace(femBeamModel, `"n":2`, `"n":150000`, 1)}, "limit"},
	} {
		if _, err := call("solve", c.args); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want %q", name, err, c.want)
		}
	}
	// Only the latest models are kept.
	first, err := call("solve", map[string]any{"model": femBeamModel})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < femMaxModels; i++ {
		if _, err := call("solve", map[string]any{"model": femBeamModel}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := call("solve", map[string]any{"model_id": first["model_id"]}); err == nil {
		t.Error("the models grow without limit")
	}
}

func TestFemToolChart(t *testing.T) {
	_, d, call := femTest(t)
	solve := func(model string) any {
		r, err := call("solve", map[string]any{"model": model})
		if err != nil {
			t.Fatal(err)
		}
		return r["model_id"]
	}
	with := func(more string) string { return strings.Replace(femBeamModel, `"loads"`, more+`,"loads"`, 1) }
	static := solve(femBeamModel)
	modal := solve(with(`"analysis":{"type":"modal","modes":3}`))
	tr := solve(with(`"analysis":{"type":"transient","dt":0.1,"steps":50},"output":{"history":[{"nodes":"end","fields":["uy","vy"]},{"elements":0,"fields":["Mz"]}]}`))
	ha := solve(with(`"analysis":{"type":"harmonic","method":"modal","modes":3,"frequencies":{"from":0.1,"to":3,"steps":50},"damping":{"ratio":0.02}}`))
	for _, c := range []struct {
		args map[string]any
		want string
	}{
		{map[string]any{"model_id": static, "kind": "deformed"}, ""},
		{map[string]any{"model_id": static, "kind": "diagram", "title": "Momentos"}, ""},
		{map[string]any{"model_id": static, "kind": "diagram", "field": "Vy", "elements": "[1]"}, ""},
		{map[string]any{"model_id": modal, "kind": "mode", "mode": 2}, ""},
		{map[string]any{"model_id": tr, "kind": "history"}, ""},
		{map[string]any{"model_id": tr, "kind": "deformed"}, ""},
		{map[string]any{"model_id": ha, "kind": "frequency_response"}, ""},
		{map[string]any{"model_id": static, "kind": "mode"}, "modal"},
		{map[string]any{"model_id": modal, "kind": "mode", "mode": 9}, "no mode 9"},
		{map[string]any{"model_id": modal, "kind": "deformed"}, "kind mode"},
		{map[string]any{"model_id": modal, "kind": "diagram"}, "no forces"},
		{map[string]any{"model_id": static, "kind": "history"}, "transient"},
		{map[string]any{"model_id": static, "kind": "frequency_response"}, "harmonic"},
		{map[string]any{"model_id": static, "kind": "diagram", "field": "Vz"}, "no Vz"},
		{map[string]any{"model_id": static, "kind": "pie"}, "kind must be"},
		{map[string]any{"kind": "deformed"}, "model_id"},
	} {
		n := len(d.charts)
		r, err := call("chart", c.args)
		if c.want != "" {
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Errorf("%v: %v, want %q", c.args, err, c.want)
			}
			continue
		}
		if err != nil || len(d.charts) != n+1 || len(d.charts[n].Series) == 0 {
			t.Errorf("%v: %v", c.args, err)
			continue
		}
		// The node finds the chart in the result of the call, to send it with the answer.
		data, _ := json.Marshal(r)
		if ids := chartIDs([]llmagent.ToolCall{{ToolName: "fem_solver__chart", Result: string(data)}}); len(ids) != 1 {
			t.Errorf("chart ids: %v", ids)
		}
	}
	// The diagram of two bars in line is one line, from 0 to 4 and from −40 to 0.
	line := d.charts[1].Series[0].Lines[0]
	if len(d.charts[1].Series) != 1 || d.charts[1].Title != "Momentos" || line[0][0] != 0 || math.Abs(line[0][1]+40) > 1e-9 || math.Abs(line[len(line)-1][0]-4) > 1e-9 {
		t.Errorf("diagram: %v", line)
	}
	// The deformed shape is drawn at a tenth of the size, downwards.
	shape := d.charts[0].Series[1].Lines
	end := shape[len(shape)-1]
	if y := end[len(end)-1][1]; math.Abs(y+0.4) > 1e-6 || !d.charts[0].EqualAxes {
		t.Errorf("deformed: %g", y)
	}
	// The second mode of a cantilever crosses the axis.
	up, down := false, false
	for _, l := range d.charts[3].Series[1].Lines {
		for _, p := range l {
			up, down = up || p[1] > 0.02, down || p[1] < -0.02
		}
	}
	if !up || !down {
		t.Error("the second mode is not the one drawn")
	}
	if !d.charts[6].LogY || len(d.charts[4].Series) != 3 {
		t.Errorf("series: %d", len(d.charts[4].Series))
	}
	// Models in space, and every kind of line.
	id := solve(`{"problem":"structural","mesh":{"rect":{"lx":2,"ly":1,"nx":4,"ny":2,"elemType":"SHELL3D"}},"materials":{"m":{"E":1000}},"sections":{"s":{"t":0.1}},
	"supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"elements":"all","p":-1}]}`)
	if _, err := call("chart", map[string]any{"model_id": id, "kind": "deformed"}); err != nil {
		t.Error(err)
	}
	if n := len(d.charts[len(d.charts)-1].Series[0].Lines); n != 4*3+5*2+8 {
		t.Errorf("%d sides", n)
	}
	f := newFemTools(func(common.XYChart) (string, error) { return "", errors.New("no service") })
	if _, err := f.chart(context.Background(), map[string]any{"model_id": "x", "kind": "deformed"}); err == nil {
		t.Error("unknown model")
	}
}

// A simply supported beam with divisions has modes inside its only bar.
func TestFemToolModeInsideBar(t *testing.T) {
	_, d, call := femTest(t)
	r, err := call("solve", map[string]any{"model": `{"problem":"structural","mesh":{"beam":{"L":4,"n":1}},"materials":{"m":{"E":1e6,"rho":3}},"sections":{"s":{"A":100,"Iz":2}},
	"supports":[{"nodes":"start","fix":"pinned"},{"nodes":"end","fix":"pinned"}],"analysis":{"type":"modal","modes":1}}`})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := call("chart", map[string]any{"model_id": r["model_id"], "kind": "mode"}); err != nil {
		t.Fatal(err)
	}
	top := 0.0
	for _, p := range d.charts[0].Series[1].Lines[0] {
		top = math.Max(top, math.Abs(p[1]))
	}
	if math.Abs(top-0.4) > 1e-6 {
		t.Errorf("the mode is not drawn: %g", top)
	}
}

// The node has the tools only if it chooses them; without the setting it has all the
// other servers.
func TestFemToolsAreChosen(t *testing.T) {
	for _, c := range []struct {
		settings map[string]interface{}
		want     bool
	}{
		{map[string]interface{}{}, false},
		{map[string]interface{}{"mcpServers": []interface{}{}}, false},
		{map[string]interface{}{"mcpServers": []interface{}{"sensor_history"}}, false},
		{map[string]interface{}{"mcpServers": []interface{}{"sensor_history", "fem_solver"}}, true},
	} {
		selected, unknown := parseAiAgentMcpServers(c.settings)
		n := &AiAgentNode{mcpSelected: selected}
		if n.mcpChosen("fem_solver") != c.want || len(unknown) > 0 {
			t.Errorf("%v: %v %v", c.settings, n.mcpChosen("fem_solver"), unknown)
		}
		if !n.mcpChosen("sensor_history") && (selected == nil || selected["sensor_history"]) {
			t.Errorf("%v: sensor_history is lost", c.settings)
		}
	}
	size := 0
	for _, x := range newFemTools(nil).tools() {
		p, _ := json.Marshal(x.Parameters())
		size += len(x.Name()) + len(x.Description()) + len(p)
	}
	t.Logf("the tools take up about %d characters of context", size)
	// (4000 before the sections of fem.SectionStresses and draw_sections)
	if size > 4400 {
		t.Errorf("the tools take up too much context: %d characters", size)
	}
}

func TestMergePatch(t *testing.T) {
	a := map[string]any{"a": 1.0, "b": map[string]any{"c": 2.0, "d": 3.0}, "e": []any{1.0}}
	got := mergePatch(a, map[string]any{"a": nil, "b": map[string]any{"c": nil, "x": map[string]any{"y": nil, "z": 1.0}}, "e": []any{}})
	data, _ := json.Marshal(got)
	if string(data) != `{"b":{"d":3,"x":{"z":1}},"e":[]}` {
		t.Errorf("%s", data)
	}
	if data, _ = json.Marshal(a); string(data) != `{"a":1,"b":{"c":2,"d":3},"e":[1]}` {
		t.Errorf("the model changed: %s", data)
	}
}

var femBlock = regexp.MustCompile("(?s)```json\n(.*?)```")

// The examples of the skill that teaches the format to the agents are right.
func TestFemSkillExamples(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "admin_api", "src", "components", "skill", "builtinSkills.ts"))
	if err != nil {
		t.Skip("the source of admin_api is not here")
	}
	text := string(data)
	i := strings.Index(text, "const FEM_MODELLING_SKILL_MD")
	text = text[i:]
	text = strings.ReplaceAll(text[:strings.Index(text, "`;\n")], "\\`", "`")
	blocks := femBlock.FindAllStringSubmatch(text, -1)
	if len(blocks) < 3 {
		t.Fatalf("%d examples", len(blocks))
	}
	_, _, call := femTest(t)
	for k, b := range blocks {
		r, err := call("solve", map[string]any{"model": b[1]})
		if err != nil {
			t.Errorf("example %d: %v", k, err)
		} else if w := r["warnings"]; w != nil {
			t.Errorf("example %d: %v", k, w)
		}
	}
}

// A model that is not the structure described is refused, and cannot be used later.
func TestFemToolExpected(t *testing.T) {
	f, _, call := femTest(t)
	const rest = `"problem":"structural","materials":{"m":{"E":210e9,"nu":0.3}},"sections":{"s":{"shape":{"rect":[0.25,0.25]}}}`
	const byHand = `"elemType":"FRAME3D","nodes":[[0,0,0],[3,0,0],[3,3,0],[0,3,0],[0,0,3],[3,0,3],[3,3,3],[0,3,3]],"supports":[{"nodes":{"z":0},"fix":"fixed"}]`
	// what an agent once made of "4 columns and 4 beams at 3 m": beams at the base too, and the load on them
	wrong := `{` + rest + `,` + byHand + `,"elements":[[0,1],[1,2],[2,3],[3,0],[0,4],[1,5],[2,6],[3,7],[4,5],[5,6],[6,7],[7,4]],"loads":[{"elements":[0,1,2,3],"qz":-50000}]}`
	frame := func(load string) string {
		return `{` + rest + `,"mesh":{"frame":{"x":[3],"y":[3],"z":[3]}},"supports":[{"nodes":"base","fix":"fixed"}],"loads":[{"elements":"beams","qz":` + load + `}]}`
	}
	size, load := []float64{3, 3, 3}, []float64{0, 0, -600000}
	const square = "[[[0,0,3],[3,0,3]],[[3,0,3],[3,3,3]],[[3,3,3],[0,3,3]],[[0,3,3],[0,0,3]]]"
	for name, c := range map[string]struct {
		args map[string]any
		want string
	}{
		"12 bars, 8 expected":  {map[string]any{"model": wrong, "expected_size": size, "expected_bars": 8}, "12 bars, not 8"},
		"12 bars, 12 expected": {map[string]any{"model": wrong, "expected_size": size, "expected_bars": 12, "expected_load": load}, "join fixed nodes only"},
		"a beam":               {map[string]any{"model": femBeamModel, "expected_size": "[4, 4, 4]"}, "its size is"},
		"no size":              {map[string]any{"model": frame("-5"), "expected_size": nil}, "expected_size is required"},
		"no bars":              {map[string]any{"model": frame("-5"), "expected_size": size}, "expected_bars is required"},
		"a size that is not":   {map[string]any{"model": frame("-5"), "expected_size": "big", "expected_bars": 8}, "not valid JSON"},
		"another load":         {map[string]any{"model": frame("-50"), "expected_size": size, "expected_bars": 8, "expected_load": load, "expected_lines": square}, "total of the loads"},
	} {
		if _, err := call("solve", c.args); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if len(f.models) != 0 || len(f.order) != 0 {
		t.Error("a model refused was kept")
	}
	r, err := call("solve", map[string]any{"model": frame("-50000"), "expected_size": size, "expected_bars": 8, "expected_load": load, "expected_lines": square, "elements": "beams"})
	if err != nil {
		t.Fatal(err)
	}
	extremes := dig(r, "element_values", "4", "extremes", "Mz")
	if a, b := dig(extremes, "max").(float64), dig(extremes, "min").(float64); math.Abs(a-31272) > 5 || math.Abs(b+24978) > 5 {
		t.Errorf("%v", extremes)
	}
	if n := dig(r, "summary", "max", "N", "value").(float64); math.Abs(n+150000) > 1 {
		t.Errorf("%v", n)
	}
	// a refused variant leaves the model it came from
	id := r["model_id"]
	if _, err := call("solve", map[string]any{"model_id": id, "expected_bars": 12}); err == nil {
		t.Error("accepted")
	}
	if _, err := call("solve", map[string]any{"model_id": id}); err != nil {
		t.Error(err)
	}
}

const femFrameModel = `{"problem":"structural","mesh":{"frame":{"x":[3],"y":[3],"z":[3]}},"materials":{"m":{"E":210e9,"nu":0.3}},
"sections":{"s":{"shape":{"rect":[0.25,0.25]}}},"supports":[{"nodes":"base","fix":"fixed"}],"loads":[{"elements":"beams","qz":-50000}]}`

// What is wrong in a JSON text is told, also where it ends and what it lacks.
func TestExplainJSON(t *testing.T) {
	_, _, call := femTest(t)
	cut := strings.TrimSuffix(femFrameModel, "]}")
	for text, want := range map[string]string{
		cut:                      "it is incomplete. It ends in «",
		femFrameModel[:40]:       "to close, in this order: ",
		`{"a":[{"b":"c`:          "the text in quotes is not closed; then, to close, in this order: }]}",
		`{"a":[1,{"b":"}]\\"}`:   "in this order: ]}",
		`{"problem":structural}`: "after «{\"problem\":s» and before «tructural}»",
		femFrameModel + `}`:      "after «",
		`{"a": "ñ", "b": ñññ}`:   "after «",
	} {
		_, err := call("solve", map[string]any{"model": text})
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", text, err)
		}
	}
	if _, err := call("solve", map[string]any{"model": cut}); !strings.Contains(err.Error(), "in this order: ]}") {
		t.Error(err)
	}
}

// Each user has their models: the last one can be used in another question.
func TestFemToolLastModel(t *testing.T) {
	f, d, call := femTest(t)
	user := "ana"
	f.user = func() string { return user }
	if _, err := call("solve", map[string]any{"model_id": "last"}); err == nil || f.context(user, false) != "" {
		t.Error("there was no model")
	}
	var object any
	_ = json.Unmarshal([]byte(femFrameModel), &object)
	r, err := call("solve", map[string]any{"model": object, "changes": map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	id := r["model_id"].(string)
	if note := f.context(user, false); !strings.Contains(note, id) || !strings.Contains(note, "8 FRAME3D") || f.context("eva", false) != "" || f.context(anonymousChatUser, false) != "" {
		t.Error(note)
	}
	// on a slide with a simulator: its inputs are changed with it, and the last model only when the user speaks of it
	if note := f.context(user, true); !strings.HasPrefix(note, "[Finite elements: the slide shown has a simulator") ||
		!strings.Contains(note, "do not call fem_solver__solve for it") || !strings.Contains(note, "Only when the user speaks of that model") ||
		!strings.Contains(note, id) || strings.Contains(f.context(user, false), "simulator") {
		t.Error(note)
	}
	for _, args := range []map[string]any{{"model_id": "last"}, {"model_id": id, "model": map[string]any{}}, {"model_id": "last", "model": "", "changes": ""}} {
		if r, err := call("solve", args); err != nil || r["model_id"] != id {
			t.Errorf("%v: %v %v", args, r, err)
		}
	}
	// a diagram of more bars than fit
	r, err = call("chart", map[string]any{"model_id": "last", "kind": "diagram", "field": "Mz"})
	if err != nil || !strings.Contains(fmt.Sprint(r["drawn"]), "6 of the 8") || len(d.charts[0].Series) != 6 {
		t.Errorf("%v %v", r, err)
	}
	for _, name := range []string{"bar 4", "bar 5", "bar 6", "bar 7"} { // the beams
		found := false
		for _, x := range d.charts[0].Series {
			found = found || x.Name == name
		}
		if !found {
			t.Errorf("%s is not drawn", name)
		}
	}
	// for the flows
	args := map[string]any{"modelo": id, "otro": "model_x", "n": 3}
	if err := f.expandModels(args); err != nil || args["otro"] != "model_x" {
		t.Error(args, err)
	}
	if m, err := fem.ParseJSON([]byte(args["modelo"].(string))); err != nil || m.Elements() != 8 {
		t.Error(err)
	}
	user = "eva"
	for _, x := range []string{id, "last"} {
		if _, err := call("solve", map[string]any{"model_id": x}); err == nil {
			t.Errorf("%s: the model of another user", x)
		}
	}
	if err := f.expandModels(map[string]any{"modelo": id}); err == nil {
		t.Error("the model of another user, in a flow")
	}
	if err := (*femTools)(nil).expandModels(args); err != nil {
		t.Error(err)
	}
	// the models of a user do not push out those of the others
	for i := 0; i < femMaxModels+3; i++ {
		if _, err := call("solve", map[string]any{"model": femBeamModel}); err != nil {
			t.Fatal(err)
		}
	}
	if len(f.models) != femMaxModels+1 || len(f.order) != femMaxModels+1 {
		t.Error(len(f.models), len(f.order))
	}
	user = "ana"
	if _, err := call("solve", map[string]any{"model_id": "last"}); err != nil {
		t.Error(err)
	}
	for _, args := range []map[string]any{{"model": map[string]any{}}, {"model": "{}"}} {
		if _, err := call("solve", args); err == nil || !strings.Contains(err.Error(), "empty") {
			t.Errorf("%v: %v", args, err)
		}
	}
}

func TestFemToolModelType(t *testing.T) {
	for asText, want := range map[bool]string{false: "object", true: "string"} {
		f := newFemTools(nil)
		f.asText = asText
		p := f.tools()[0].Parameters()
		if p["model"].Type != want || p["changes"].Type != want {
			t.Error(p["model"], p["changes"])
		}
	}
}

// A sketch of a portal, 5 m x 2.5 m, with 20 kN in the middle of the beam: an agent put them in the corner, which has the
// same size, bars and total load.
func TestFemToolPointLoads(t *testing.T) {
	f, _, call := femTest(t)
	model := func(load string) string {
		return `{"problem":"structural","mesh":{"frame":{"x":[5],"z":[2.5]}},"materials":{"m":{"E":210e9}},
"sections":{"c":{"shape":{"rect":[0.3,0.3]}},"b":{"shape":{"rect":[0.3,0.5]}}},
"properties":[{"elements":"columns","section":"c","material":"m"},{"elements":"beams","section":"b","material":"m"}],
"supports":[{"nodes":"base","fix":"fixed"}],"loads":[` + load + `]}`
	}
	solve := func(load string, points any) (map[string]any, error) {
		args := map[string]any{"model": model(load), "expected_size": []float64{5, 2.5}, "expected_bars": 3, "expected_load": []float64{0, -20000}}
		if points != nil {
			args["expected_points"] = points
		}
		return call("solve", args)
	}
	const corner, middle = `{"nodes":2,"fy":-20000}`, `{"point":[2.5,2.5],"fy":-20000}`
	for _, c := range []struct {
		load   string
		points any
		want   string
	}{
		{corner, nil, "expected_points is required"},
		{corner, "[[2.5, 2.5]]", "at [0,2.5] (in a node), where the description has none"},
		{corner, "[2.5, 2.5]", "no concentrated load at [2.5,2.5]"},
		{middle, "[[2, 2.5]]", "no concentrated load at [2,2.5]"},
		{middle, "[]", "expected_points is required"},
		{middle, `"x"`, "expected.points"},
		{`{"elements":"beams","qy":-4000}`, "[[2.5, 2.5]]", "no concentrated load"},
	} {
		if _, err := solve(c.load, c.points); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s %v: %v", c.load, c.points, err)
		}
	}
	if len(f.models) != 0 {
		t.Error("a model refused was kept")
	}
	for _, load := range []string{middle, `{"elements":"beams","at":0.5,"fy":-20000}`} {
		r, err := solve(load, "[[2.5, 2.5]]")
		if err != nil {
			t.Fatal(err)
		}
		if v := dig(r, "summary", "max", "Mz", "value").(float64); math.Abs(v-19226) > 1 {
			t.Error(v)
		}
		list := dig(r, "summary", "structure", "pointLoads").([]any)
		if len(list) != 1 || dig(list[0], "on") != "bar" || fmt.Sprint(dig(list[0], "at")) != "[2.5 2.5]" || dig(list[0], "load", "fy") != -20000.0 {
			t.Error(list)
		}
	}
}

// The load of the beam of a portal, on a column or on a part of the beam: the total may be the same.
func TestFemToolLineLoads(t *testing.T) {
	f, _, call := femTest(t)
	solve := func(load string, lines any) (map[string]any, error) {
		args := map[string]any{"model": `{"problem":"structural","mesh":{"frame":{"x":[5,5],"z":[2.5]}},"materials":{"m":"HA-25"},
"sections":{"s":{"shape":{"rect":[0.3,0.3]}}},"supports":[{"nodes":"base","fix":"fixed"}],"loads":[` + load + `]}`, "expected_size": []float64{10, 2.5}, "expected_bars": 5}
		if lines != nil {
			args["expected_lines"] = lines
		}
		return call("solve", args)
	}
	const beam = "[[[0, 2.5], [10, 2.5]]]"
	for _, c := range []struct {
		load  string
		lines any
		want  string
	}{
		{`{"elements":"beams","qy":-4000}`, nil, "expected_lines is required"},
		{`{"elements":"beams","qy":-4000}`, "[]", "expected_lines is required"},
		{`{"elements":"beams","qy":-4000}`, "7", "expected.lines"},
		{`{"elements":"columns","qy":-4000}`, beam, "a distributed load along [[0,0],[0,2.5]]"},
		{`{"elements":3,"qy":-8000}`, beam, "no distributed load along all of [[0,2.5],[10,2.5]]"},
		{`{"elements":"beams","qy":-8000,"span":[0,0.5]}`, beam, "no distributed load along all"},
		{`{"elements":"beams","qy":-4000}`, "[[[0, 2.5], [5, 2.5]]]", "where the description has none (or only in a part)"},
	} {
		if _, err := solve(c.load, c.lines); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s %v: %v", c.load, c.lines, err)
		}
	}
	if len(f.models) != 0 {
		t.Error("a model refused was kept")
	}
	r, err := solve(`{"elements":"beams","qy":-4000}`, "[[[0, 2.5], [5, 2.5]], [[10, 2.5], [5, 2.5]]]")
	if err != nil {
		t.Fatal(err)
	}
	if v := dig(r, "summary", "structure", "usualMaterials", "m", "usual"); v != "Reinforced concrete C25/30 (Spanish HA-25)" || !strings.Contains(fmt.Sprint(r["materials"]), "Tell the user") {
		t.Error(v, r["materials"])
	}
	// in a variant
	changes := map[string]any{"loads": []any{map[string]any{"elements": 4, "qy": -1}}}
	if _, err := call("solve", map[string]any{"model_id": "last", "changes": changes}); err == nil || !strings.Contains(err.Error(), "expected_lines is required when") {
		t.Error(err)
	}
	if _, err := call("solve", map[string]any{"model_id": "last", "changes": changes, "expected_lines": "[[5, 2.5], [10, 2.5]]"}); err != nil {
		t.Error(err)
	}
	// and the material changes as a whole
	r, err = call("solve", map[string]any{"model_id": "last", "changes": map[string]any{"materials": map[string]any{"m": "steel"}}})
	if err != nil || dig(r, "summary", "structure", "usualMaterials", "m", "E") != 210e9 {
		t.Error(r, err)
	}
	r, err = call("solve", map[string]any{"model_id": "last", "changes": map[string]any{"materials": map[string]any{"m": map[string]any{"E": 5e9}}}})
	if err != nil || dig(r, "summary", "structure", "usualMaterials") != nil || r["materials"] != nil {
		t.Error(r, err)
	}
}

// Each model solved is shown, and what could not be shown is told.
func TestFemToolShows(t *testing.T) {
	f, _, call := femTest(t)
	var shown []map[string]any
	answer, fail := `{"ok":true,"guardado":true}`, error(nil)
	f.show = func(_ context.Context, m map[string]any, _ []any) (string, bool, error) {
		shown = append(shown, m)
		return answer, true, fail
	}
	r, err := call("solve", map[string]any{"model": femFrameModel})
	if err != nil || len(shown) != 1 || !strings.Contains(r["viewer"].(string), "already in the 3D viewer") || !strings.Contains(r["viewer"].(string), "guardado") {
		t.Fatal(r, err, len(shown))
	}
	// a variant too, whole
	if _, err := call("solve", map[string]any{"model_id": "last", "changes": map[string]any{"materials": map[string]any{"m": map[string]any{"E": 30e9}}}}); err != nil || len(shown) != 2 {
		t.Fatal(err, len(shown))
	}
	if dig(shown[1], "materials", "m", "E") != 30e9 || dig(shown[1], "mesh", "frame") == nil || dig(shown[0], "materials", "m", "E") != 210e9 {
		t.Error(shown[1])
	}
	// what is refused is not shown
	if _, err := call("solve", map[string]any{"model": femFrameModel, "expected_size": []float64{1, 1, 1}, "expected_bars": 8}); err == nil || len(shown) != 2 {
		t.Error(err, len(shown))
	}
	for _, c := range []struct {
		answer string
		err    error
		want   string
	}{{`{"ok":false,"error":"too soon"}`, nil, "could not be shown in the 3D viewer: too soon"}, {"", errors.New("no flow"), "no flow"}} {
		answer, fail = c.answer, c.err
		r, err := call("solve", map[string]any{"model_id": "last"})
		if err != nil || !strings.Contains(r["viewer"].(string), c.want) || r["summary"] == nil {
			t.Error(r, err)
		}
	}
}

// In a variant, what it changes must be told too.
func TestFemToolVariant(t *testing.T) {
	_, _, call := femTest(t)
	portal := `{"problem":"structural","mesh":{"frame":{"x":[4],"z":[2.5]}},"materials":{"m":{"E":210e9}},"sections":{"s":{"shape":{"rect":[0.2,0.2]}}},
"supports":[{"nodes":"base","fix":"fixed"}],"loads":[{"point":[2,2.5],"fy":-10000}]}`
	if _, err := call("solve", map[string]any{"model": portal}); err != nil {
		t.Fatal(err)
	}
	moved := map[string]any{"loads": []any{map[string]any{"point": []any{1.0, 2.5}, "fy": -10000}}}
	for _, c := range []struct {
		args map[string]any
		want string
	}{
		{map[string]any{"changes": moved}, "expected_points is required"},
		{map[string]any{"changes": moved, "expected_points": "[[3, 2.5]]"}, "no concentrated load at [3,2.5]"},
		{map[string]any{"changes": map[string]any{"mesh": map[string]any{"frame": map[string]any{"x": []any{6}}}}}, "expected_size is required"},
		{map[string]any{"changes": moved, "expected_points": "[[1, 2.5]]"}, ""},
		{map[string]any{"changes": map[string]any{"supports": []any{map[string]any{"nodes": "base", "fix": "pinned"}}}}, ""},
		{map[string]any{"changes": map[string]any{"sections": map[string]any{"s": map[string]any{"shape": map[string]any{"rect": []any{0.3, 0.3}}}}}}, ""},
	} {
		c.args["model_id"] = "last"
		if _, err := call("solve", c.args); (err != nil) != (c.want != "") || err != nil && !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v: %v", c.args, err)
		}
	}
	// the variants follow one another
	r, _ := call("solve", map[string]any{"model_id": "last"})
	if at := fmt.Sprint(dig(r, "summary", "structure", "pointLoads")); !strings.Contains(at, "at:[1 2.5]") || dig(r, "reactions", "mz") != nil {
		t.Error(at, r["reactions"])
	}
}

func TestFemShowArguments(t *testing.T) {
	text := AiToolParameter{Name: "modelo", Type: "string", Required: true}
	for want, list := range map[string][]AiToolParameter{
		"modelo": {text, {Name: "plano", Type: "string"}, {Name: "n", Type: "number"}},
		"":       {{Name: "plano", Type: "string"}},
		" ":      {text, {Name: "otro", Type: "string", Required: true}},
		"  ":     {{Name: "n", Type: "number", Required: true}},
	} {
		args, taken, err := femShowArguments(&AiToolNode{Parameters: list}, map[string]any{"a": 1}, nil)
		if ok := strings.TrimSpace(want) != ""; (err == nil) != ok || ok && (len(args) != 2 || args[want] != `{"a":1}` || args["plano"] != "[]" || !taken) {
			t.Errorf("%q: %v %v", want, args, err)
		}
	}
	// the sections, in the first optional text; without one they are not taken
	args, taken, err := femShowArguments(&AiToolNode{Parameters: []AiToolParameter{text, {Name: "n", Type: "number"}, {Name: "secciones", Type: "string"}, {Name: "b", Type: "string"}}},
		map[string]any{}, []any{map[string]any{"element": 1.0}})
	if err != nil || !taken || args["secciones"] != `[{"element":1}]` || args["b"] != nil {
		t.Error(args, err)
	}
	if args, taken, err := femShowArguments(&AiToolNode{Parameters: []AiToolParameter{text}}, map[string]any{}, []any{1}); err != nil || taken || len(args) != 1 {
		t.Error(args, taken, err)
	}
}

// The stresses in cross sections: computed with each solve of the user until other ones are asked for or a model is
// written whole, and given to the flow that shows the models only when the agent asks to draw them; also for the
// model of the viewer.
func TestFemToolSections(t *testing.T) {
	f, _, call := femTest(t)
	var given [][]any
	f.show = func(_ context.Context, _ map[string]any, sections []any) (string, bool, error) {
		given = append(given, sections)
		return `{"ok":true}`, true, nil
	}
	// computed, not drawn
	r, err := call("solve", map[string]any{"model": femFrameModel, "sections": `[{"element": 0, "at": 0, "name": "base"}]`})
	if err != nil {
		t.Fatal(err)
	}
	list, _ := r["sections"].([]any)
	if len(list) != 1 || dig(list[0], "name") != "base" || dig(list[0], "N").(float64) >= 0 || len(given) != 1 || len(given[0]) != 0 ||
		strings.Contains(r["viewer"].(string), "sections are drawn") || !strings.Contains(f.context("", false), "draw_sections true (uiOpts cannot") {
		t.Fatal(r, given)
	}
	// drawn when asked ("show them in the 3D model")
	r, err = call("solve", map[string]any{"model_id": "last", "draw_sections": true})
	if err != nil || len(given) != 2 || len(given[1]) != 1 || !strings.Contains(r["viewer"].(string), "sections are drawn") ||
		!strings.Contains(f.context("", false), "drawn in the 3D viewer") {
		t.Fatal(r, err, given)
	}
	given = given[:1]
	// the flow drew the model but not the sections: the agent is told
	answer := `{"ok":true,"sections_error":"the slide already has 20 FEM models"}`
	f.show = func(_ context.Context, _ map[string]any, sections []any) (string, bool, error) {
		given = append(given, sections)
		return answer, true, nil
	}
	r, _ = call("solve", map[string]any{"model_id": "last"})
	if v := r["viewer"].(string); !strings.Contains(v, "already in the 3D viewer") || !strings.Contains(v, "sections could not be drawn: the slide already has 20") {
		t.Fatal(v)
	}
	answer = `{"ok":true}`
	given = given[:1]
	// kept in a variant
	r, err = call("solve", map[string]any{"model_id": "last", "changes": map[string]any{"materials": map[string]any{"m": map[string]any{"E": 30e9}}}})
	if err != nil || r["sections"] == nil || len(given[1]) != 1 || !strings.Contains(f.context("", false), `"name":"base"`) {
		t.Fatal(r, err, given)
	}
	// wrong ones are told, and not drawn
	r, err = call("solve", map[string]any{"model_id": "last", "sections": `{"element": 99}`})
	if err != nil || !strings.Contains(fmt.Sprint(r["sections_error"]), "there is no bar 99") || len(given[2]) != 0 {
		t.Fatal(r, err, given)
	}
	// "[]" removes them; and a model written whole has none
	if _, err = call("solve", map[string]any{"model_id": "last", "sections": "[]"}); err != nil || len(given[3]) != 0 || strings.Contains(f.context("", false), "cross sections") {
		t.Fatal(err, given)
	}
	_, _ = call("solve", map[string]any{"model_id": "last", "sections": `[{"element": 0}]`, "draw_sections": true})
	if r, err = call("solve", map[string]any{"model": femFrameModel}); err != nil || r["sections"] != nil || len(given[5]) != 0 {
		t.Fatal(r, err, given)
	}
	if _, err := call("solve", map[string]any{"model_id": "last", "sections": `"x"`}); err == nil {
		t.Error("sections must be a list")
	}
	// the model of the viewer is not shown again, unless sections are asked for it
	var model map[string]any
	_ = json.Unmarshal([]byte(femFrameModel), &model)
	f.setShown("", model)
	n := len(given)
	if _, err := call("solve", map[string]any{"model_id": "shown"}); err != nil || len(given) != n {
		t.Fatal(err, len(given))
	}
	if r, err := call("solve", map[string]any{"model_id": "shown", "sections": `[{"element": 0}]`, "draw_sections": true}); err != nil || len(given) != n+1 || len(given[n]) != 1 || r["sections"] == nil {
		t.Fatal(r, err, len(given))
	}
	// other sections are not drawn until asked again: those drawn are taken away
	if r, err := call("solve", map[string]any{"model_id": "shown", "sections": `[{"element": 1}]`}); err != nil || len(given) != n+2 || len(given[n+1]) != 0 || r["sections"] == nil {
		t.Fatal(r, err, given)
	}
}

// The model the viewer shows (sent with the prompt) is solved with model_id "shown", and it is not put in the
// viewer again, nor its variants.
func TestFemToolShownModel(t *testing.T) {
	f, _, call := femTest(t)
	user := "ana"
	f.user = func() string { return user }
	shown := 0
	f.show = func(context.Context, map[string]any, []any) (string, bool, error) {
		shown++
		return `{"ok":true}`, true, nil
	}
	if _, err := call("solve", map[string]any{"model_id": "shown"}); err == nil || !strings.Contains(err.Error(), "fem_results") {
		t.Fatal("without a model in the viewer:", err)
	}
	var model map[string]any
	if err := json.Unmarshal([]byte(femFrameModel), &model); err != nil {
		t.Fatal(err)
	}
	f.setShown(user, model)
	if !strings.Contains(f.context(user, false), `model_id \"shown\"`) && !strings.Contains(f.context(user, false), `model_id "shown"`) {
		t.Errorf("the agent is not told: %q", f.context(user, false))
	}
	r, err := call("solve", map[string]any{"model_id": "shown"})
	if err != nil || r["summary"] == nil || r["viewer"] != nil {
		t.Fatal(r, err)
	}
	// a variant: solved, and not shown either
	r2, err := call("solve", map[string]any{"model_id": "shown", "changes": map[string]any{"materials": map[string]any{"m": map[string]any{"E": 30e9}}}})
	if err != nil || r2["viewer"] != nil || shown != 0 {
		t.Fatal(r2, err, shown)
	}
	// the variant of the variant either (model_id "last")
	if _, err := call("solve", map[string]any{"model_id": "last", "changes": map[string]any{"materials": map[string]any{"m": map[string]any{"E": 20e9}}}}); err != nil || shown != 0 {
		t.Fatal(err, shown)
	}
	// another user does not see it; a prompt without a model forgets it
	user = "luis"
	if _, err := call("solve", map[string]any{"model_id": "shown"}); err == nil {
		t.Error("another user solved the model of ana's viewer")
	}
	user = "ana"
	f.setShown(user, nil)
	if _, err := call("solve", map[string]any{"model_id": "shown"}); err == nil {
		t.Error("the model was not forgotten")
	}
}
