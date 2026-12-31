// Runs the two Function nodes of the twin as the platform would, with the go.fem of the pipelines (only read:
// ../../../images/pipelines) and an in-memory store shared by both: go run . <nodes dir> <out dir>
//
// shells.go does the same with the slide of the shells (shells_model.glb, shells_results.json). It goes through a session: the default values, "Solve in the pipeline" (whose fem.SaveToSlide is kept: the 3D model
// of the zip), "Calculate on the server" (the job of output 2), the accepted, progress and end messages of a FEM Runner
// node for that job, the refresh they ask for, and "Clear the table". It writes steps.json (what each step answered) and
// model.glb and results.json (the model saved by the pipeline, as fem.SaveToSlide keeps it), and stops on what is wrong.
package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/dop251/goja"
	"pipelines/common"
	fl "pipelines/function_library"
)

type node struct{ common.Node }

func (node) GetNodeContext() context.Context { return context.Background() }

func fail(format string, a ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", a...)
	os.Exit(1)
}

// the store of the twin and fem, shared by the nodes; fem.SaveToSlide keeps what it is given
const shared = `var KV = {};
var STORE = { GetStringValue: (k) => (k in KV ? KV[k] : ""), SetValue: (k, v) => { KV[k] = v; }, DeleteEntry: (k) => { delete KV[k]; } };
var SAVED = null;
var FEM = new Proxy({}, { get: (t, k) => k === "SaveToSlide"
	? (x, o) => { SAVED = { export: x, options: o }; return { saved: true, version: "local" }; }
	: REAL_FEM[k] });
function Go() { return { All: () => ({ fem: FEM, kvStore: STORE }), KvStore: () => STORE }; }`

// the action that each button launches (build.py): "slide/button"
var actions = map[string]string{
	"solvers/calc":  "solve_block_on_server",
	"solvers/local": "solve_block_in_pipeline",
	"solvers/clear": "clear_block_runs",
	"shells/calc":   "solve_shells_on_server",
	"shells/local":  "solve_shells_in_pipeline",
	"shells/clear":  "clear_shells_runs",
	"beam/calc":     "solve_beam",
	"hall/calc":     "hall_study",
	"hall/live":     "hall_forget_study",
	"strip/calc":    "strip_reduced_model",
	"strip/live":    "strip_forget_model",
}

// asAction gives the message of the Action node of the button that is 1 in a payload; without one, that of the sliders
func asAction(payload map[string]any) map[string]any {
	p := map[string]any{}
	for k, v := range payload {
		name := actions[fmt.Sprint(payload["$slide"])+"/"+k]
		if name == "" {
			p[k] = v
		} else if v == 1 {
			p["action"] = map[string]any{"name": name}
		}
	}
	return p
}

type runtime struct{ vm *goja.Runtime }

// load gives a node: its process, in its own scope, with the store and fem of the runtime. slide is the one of a node
// that several slides have, as build.py puts it.
func (r runtime) load(path, slide string) goja.Callable {
	src, err := os.ReadFile(path)
	if err != nil {
		fail("%v", err)
	}
	if slide != "" {
		src = []byte(strings.Replace(string(src), `const SLIDE = "solvers";`, `const SLIDE = "`+slide+`";`, 1))
	}
	v, err := r.vm.RunString("(function () {\n" + string(src) + "\nreturn process;\n})()")
	if err != nil {
		fail("%s: %v", path, err)
	}
	f, ok := goja.AssertFunction(v)
	if !ok {
		fail("%s has no process", path)
	}
	return f
}

// call gives the messages of the outputs of a node (one per output, nil where it sends none)
func (r runtime) call(f goja.Callable, msg map[string]any) ([]map[string]any, float64) {
	begin := time.Now()
	v, err := f(goja.Undefined(), r.vm.ToValue(msg))
	ms := float64(time.Since(begin).Microseconds()) / 1000
	if err != nil {
		fail("the node: %v", err)
	}
	data, err := json.Marshal(v.Export())
	if err != nil {
		fail("%v", err)
	}
	var out []map[string]any
	if json.Unmarshal(data, &out) != nil {
		var one map[string]any
		if err := json.Unmarshal(data, &one); err != nil {
			fail("the answer of the node: %s", data)
		}
		out = []map[string]any{one}
	}
	return out, ms
}

func main() {
	if len(os.Args) != 3 {
		fail("go run . <nodes dir> <out dir>")
	}
	nodes, out := os.Args[1], os.Args[2]
	vm := goja.New()
	_ = vm.Set("REAL_FEM", fl.NewFem(node{}, nil))
	if _, err := vm.RunString(shared); err != nil {
		fail("%v", err)
	}
	r := runtime{vm}
	shells(r, nodes, out)
	for slide, m := range types(r, nodes) {
		for name, data := range map[string][]byte{slide + "_model.glb": m.glb, slide + "_results.json": m.results} {
			if err := os.WriteFile(filepath.Join(out, name), data, 0o644); err != nil {
				fail("%v", err)
			}
		}
	}
	if _, err := vm.RunString("SAVED = null;"); err != nil {
		fail("%v", err)
	}
	bench, status := r.load(filepath.Join(nodes, "benchmark.js"), ""), r.load(filepath.Join(nodes, "server_status.js"), "solvers")
	sim := func(values map[string]any) map[string]any {
		p := map[string]any{"$slide": "solvers", "n": 6, "elemType": "TETRA10", "solver": "auto", "calc": 0, "local": 0, "clear": 0}
		for k, v := range values {
			p[k] = v
		}
		return map[string]any{"topic": "sim2dtm", "payload": asAction(p)}
	}
	panelOf := func(msgs []map[string]any) map[string]any {
		if len(msgs) == 0 || msgs[0] == nil {
			fail("no message to dtm2sim")
		}
		payload, _ := msgs[0]["payload"].(map[string]any)
		panel, _ := payload["solvers"].(map[string]any)
		if panel == nil {
			fail("no panel of the slide: %v", msgs[0])
		}
		return panel
	}
	type step struct {
		Name     string         `json:"name"`
		Ms       float64        `json:"ms"`
		Panel    map[string]any `json:"panel"`
		Job      map[string]any `json:"job,omitempty"`
		Refresh  bool           `json:"refresh,omitempty"`
		JobBytes int            `json:"jobBytes,omitempty"`
	}
	steps := []step{}
	check := func(ok bool, format string, a ...any) {
		if !ok {
			fail(format, a...)
		}
	}

	// the default values, and each size the simulator offers (the estimate must stay well within the 10 s)
	msgs, ms := r.call(bench, sim(nil))
	panel := panelOf(msgs)
	check(strings.Contains(fmt.Sprint(panel["size"]), "equations"), "defaults: %v", panel["size"])
	steps = append(steps, step{Name: "defaults", Ms: ms, Panel: panel})
	for _, typ := range []string{"HEXA8", "TETRA4", "TETRA10"} {
		for _, n := range []int{2, 14, 24} {
			msgs, ms = r.call(bench, sim(map[string]any{"n": n, "elemType": typ}))
			size := fmt.Sprint(panelOf(msgs)["size"])
			check(strings.Contains(size, "equations") && ms < 3000, "%s n=%d: %s (%.0f ms)", typ, n, size, ms)
			steps = append(steps, step{Name: fmt.Sprintf("%s n=%d", typ, n), Ms: ms, Panel: map[string]any{"size": size}})
		}
	}
	// the cube; and a mesh larger than go.fem generates, refused by the node before fem.Estimate
	for _, c := range []struct {
		n    int
		typ  string
		want string
	}{{19, "TETRA10", "173.4 k equations"}, {40, "TETRA10", "go.fem generates at most"}, {45, "TETRA4", "go.fem generates at most"}} {
		msgs, ms = r.call(bench, sim(map[string]any{"n": c.n, "elemType": c.typ, "shape": "cube"}))
		size := fmt.Sprint(panelOf(msgs)["size"])
		check(strings.Contains(size, c.want) && ms < 3000, "cube %s n=%d: %s (%.0f ms)", c.typ, c.n, size, ms)
		steps = append(steps, step{Name: fmt.Sprintf("cube %s n=%d", c.typ, c.n), Ms: ms, Panel: map[string]any{"size": size}})
	}

	// solved in the pipeline: the model of the zip
	msgs, ms = r.call(bench, sim(map[string]any{"local": 1}))
	panel = panelOf(msgs)
	check(strings.HasPrefix(fmt.Sprint(panel["server"]), "✅"), "local: %v", panel["server"])
	steps = append(steps, step{Name: "solve in the pipeline", Ms: ms, Panel: panel})
	saved, _ := vm.Get("SAVED").Export().(map[string]any)
	check(saved != nil, "the pipeline did not save the model")
	export, _ := saved["export"].(map[string]any)
	glb, err := base64.StdEncoding.DecodeString(fmt.Sprint(export["glb"]))
	if err != nil {
		fail("glb: %v", err)
	}
	results, err := json.Marshal(export["results"])
	if err != nil {
		fail("results: %v", err)
	}

	// too large for the pipeline
	msgs, _ = r.call(bench, sim(map[string]any{"local": 1, "n": 12}))
	check(strings.HasPrefix(fmt.Sprint(panelOf(msgs)["server"]), "⚠️"), "local, large: %v", panelOf(msgs)["server"])

	// calculated on the server: the job, and what the FEM Runner node would say of it
	// the iterative solver: the model asks for it, and the panel says who solves it
	msgs, ms = r.call(bench, sim(map[string]any{"calc": 1, "n": 8, "solver": "iterative"}))
	check(len(msgs) == 2 && msgs[1] != nil, "iterative: no job")
	check(strings.Contains(fmt.Sprint(msgs[1]["payload"]), "solver:iterative") && strings.Contains(fmt.Sprint(panelOf(msgs)["size"]), "**iterative**"),
		"iterative: %v", msgs)
	steps = append(steps, step{Name: "calculate with the iterative solver", Ms: ms, Panel: panelOf(msgs)})
	for n, want := range map[int]string{3: "**skyline**", 5: "**MUMPS**", 6: "**iterative**", 24: "**iterative**"} { // TETRA10: 24 k equations with n = 6
		msgs, _ = r.call(bench, sim(map[string]any{"n": n}))
		check(strings.Contains(fmt.Sprint(panelOf(msgs)["size"]), want), "auto, n=%d: %v", n, panelOf(msgs)["size"])
	}
	msgs, ms = r.call(bench, sim(map[string]any{"calc": 1, "n": 10, "solver": "auto"}))
	check(len(msgs) == 2 && msgs[1] != nil, "calc: no job")
	job, _ := msgs[1]["payload"].(map[string]any)
	model, _ := job["model"].(map[string]any)
	analysis, _ := model["analysis"].(map[string]any)
	check(job["fem_runner_type"] == "viewer" && analysis["solver"] == "auto", "calc: job %v", job)
	jobBytes, _ := json.Marshal(job)
	steps = append(steps, step{Name: "calculate on the server", Ms: ms, Panel: panelOf(msgs), Job: job, JobBytes: len(jobBytes)})
	for _, m := range []map[string]any{
		{"accepted": true, "jobId": "fj_test", "fem_runner_type": "viewer", "state": "queued"},
		{"jobId": "fj_test", "fem_runner_type": "viewer", "state": "running", "attempt": 1, "cpuSeconds": 3.5, "log": "solver: MUMPS (direct) goes on, the iterative one gives up: the iterations do not converge"},
		{"jobId": "fj_test", "fem_runner_type": "viewer", "state": "done", "attempts": 1, "cpuSeconds": 9.2, "wallSeconds": 7.4, "peakMemoryMB": 1210, "slide": "solvers", "savedToSlide": true},
	} {
		msgs, ms = r.call(status, map[string]any{"topic": "dtm2sim", "payload": m})
		text := fmt.Sprint(panelOf(msgs)["server"])
		refresh := len(msgs) == 2 && msgs[1] != nil
		steps = append(steps, step{Name: "server: " + fmt.Sprint(m["state"]), Ms: ms, Panel: panelOf(msgs), Refresh: refresh})
		if m["state"] == "done" {
			check(strings.HasPrefix(text, "✅") && refresh, "end: %s", text)
			msgs, _ = r.call(bench, msgs[1])
			panel = panelOf(msgs)
			check(strings.Contains(fmt.Sprint(panel["size"]), "n = 10") && strings.Count(fmt.Sprint(panel["runs"]), "✅") == 2,
				"refresh: %v", panel)
			mumps, _ := panel["mumps_eq"].([]any)
			check(len(mumps) == 1, "chart: %v", panel)
			steps = append(steps, step{Name: "refresh", Panel: panel})
		}
	}

	// the table cleared
	msgs, _ = r.call(bench, sim(map[string]any{"clear": 1}))
	check(strings.Contains(fmt.Sprint(panelOf(msgs)["runs"]), "No runs yet"), "clear: %v", panelOf(msgs)["runs"])

	_ = os.MkdirAll(out, 0o755)
	stepsJSON, _ := json.MarshalIndent(steps, "", "  ")
	for name, data := range map[string][]byte{"model.glb": glb, "results.json": results, "steps.json": stepsJSON} {
		if err := os.WriteFile(filepath.Join(out, name), data, 0o644); err != nil {
			fail("%v", err)
		}
	}
	fmt.Printf("ok: %d steps, the pipeline's model %d kB\n", len(steps), (len(glb)+len(results))/1024)
}
