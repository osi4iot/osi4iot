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
	r, err = call("solve", map[string]any{"model_id": id, "changes": `{"loads":[{"nodes":"end","fy":-20}]}`, "nodes": `{"x":4}`})
	if err != nil {
		t.Fatal(err)
	}
	if v, _ := dig(r, "node_values", "2", "uy").(float64); math.Abs(v-2*want) > 2e-5 {
		t.Errorf("changed load: %v", v)
	}
	r, err = call("solve", map[string]any{"model_id": r["model_id"], "changes": `{"analysis":{"type":"modal","modes":2},"loads":null,"mesh":{"beam":{"n":1}}}`, "nodes": "1"})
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
		"changes":   {map[string]any{"model": femBeamModel, "changes": "{}"}, "model_id"},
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
	if size > 4000 {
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
func TestFemToolExpectedSize(t *testing.T) {
	f, _, call := femTest(t)
	for _, size := range []any{[]float64{4, 4, 4}, "[4, 4, 4]"} {
		if _, err := call("solve", map[string]any{"model": femBeamModel, "expected_size": size}); err == nil || !strings.Contains(err.Error(), "not the structure") {
			t.Errorf("%v", err)
		}
	}
	if len(f.models) != 0 || len(f.order) != 0 {
		t.Error("the model refused was kept")
	}
	if _, err := call("solve", map[string]any{"model": femBeamModel, "expected_size": "big"}); err == nil {
		t.Error("a size that is not one was accepted")
	}
	r, err := call("solve", map[string]any{"model": femBeamModel, "expected_size": []float64{4, 0}})
	if err != nil {
		t.Fatal(err)
	}
	if n := dig(r, "summary", "structure", "elements", "FRAME2D"); n != 2.0 {
		t.Errorf("%v", n)
	}
	// a refused variant leaves the model it came from
	id := r["model_id"]
	if _, err := call("solve", map[string]any{"model_id": id, "expected_size": []float64{5}}); err == nil {
		t.Error("accepted")
	}
	if _, err := call("solve", map[string]any{"model_id": id}); err != nil {
		t.Error(err)
	}
}
