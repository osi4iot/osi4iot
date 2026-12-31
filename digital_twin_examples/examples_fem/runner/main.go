// Runs the Function nodes of Examples_FEM with the platform's go.fem (only read: ../../../images/pipelines), as
// the pipeline does, and writes what build.py needs:
//
//	go run . <jobs.json> <out dir>
//
// jobs.json: [{"id", "script", "payload", "scene"?}]: the script of the node (prelude included), the values of its
// simulator and, for an example that reads the scene of its slide (fem.FromScene({slide})), the glb of that scene.
// For each job, in <out dir>/<id>/: live.json (the node's answer as the viewers receive it, without femModelUpdate, its
// size and the time), fem.glb and fem.json (fem.ToViewer: the FEM model "fem" saved in the slide), model.json
// (the model, at the simulator's defaults), rows.json (its results and targets), update.json (the live update), and extra/<name>.{glb,json} (other
// FEM models of the slide, as cross sections).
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

// precomputedMark is the line of the node of a precomputed example that build.py (PRECOMPUTED_MARK) replaces by its results
const precomputedMark = "const PRECOMPUTED = null; // the results of a precomputed example: build.py writes them here"

// liveMark is the line of the node of a View tab that build.py (LIVE_MARK) replaces by the analyses of its sliders
const liveMark = "const LIVE = null; // the analyses of the live sliders: build.py writes them here"

func (node) GetNodeContext() context.Context { return context.Background() }

type job struct {
	ID      string         `json:"id"`
	Script  string         `json:"script"`
	Payload map[string]any `json:"payload"`
	Scene   string         `json:"scene"`
	// other values of the simulator, to check that the node answers each one in time and in a message
	Variants []map[string]any `json:"variants"`
	// too long to solve live: solved once when the twin is built (the export), its results given to the node
	Precomputed bool `json:"precomputed"`
	// the sliders that a View tab answers (live.js): the script that analyses them (build_live.js), that of the node, with
	// liveMark (or precomputedMark), what buildLive takes, where they are checked and the functions of go.fem that a View tab may call
	Build     string           `json:"build"`
	View      string           `json:"view"`
	Live      map[string]any   `json:"live"`
	Checks    []map[string]any `json:"checks"`
	Tolerance float64          `json:"tolerance"`
	Allowed   []string         `json:"allowed"`
}

func fail(format string, a ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", a...)
	os.Exit(1)
}

// vm is a new runtime with go.fem as the Function nodes have it; FromScene({slide}) reads the scene given.
func vm(script, scene string) (*goja.Runtime, error) { return vmWith(script, scene, 0) }

// vmWith is vm with another time limit for go.fem (0 that of the nodes): a precomputed example is solved here once.
func vmWith(script, scene string, limit time.Duration) (*goja.Runtime, error) {
	r := goja.New()
	f := fl.NewFem(node{}, nil)
	if limit > 0 {
		fl.SetFemTimeout(f, limit)
	}
	_ = r.Set("REAL_FEM", f)
	sceneB64 := ""
	if scene != "" {
		glb, err := os.ReadFile(scene)
		if err != nil {
			return nil, err
		}
		sceneB64 = base64.StdEncoding.EncodeToString(glb)
	}
	_ = r.Set("SCENE_GLB", sceneB64)
	if _, err := r.RunString(`var SAVED_BYTES = 0;
		var FEM = new Proxy({}, { get: (t, k) => k === "FromScene"
			? (s, o) => REAL_FEM.FromScene(s && s.slide ? SCENE_GLB : s, o)
			: k === "SaveToSlide" ? (x) => { SAVED_BYTES = x.glb.length; return { saved: true, version: "runner" }; }
			: REAL_FEM[k] });
		var KV = {};
		var JOB = null; // what an example with a FEM Runner node sends to it (the second output)
		function Go() { return { All: () => ({ fem: FEM }), KvStore: () => ({
			GetStringValue: (k) => KV[k] || "", SetValue: (k, v) => { KV[k] = v; } }) }; }`); err != nil {
		return nil, err
	}
	if _, err := r.RunString(script); err != nil {
		return nil, fmt.Errorf("the node: %w", err)
	}
	return r, nil
}

func call(r *goja.Runtime, payload map[string]any) (map[string]any, error) {
	data, _ := json.Marshal(payload)
	v, err := r.RunString(`(() => { let a = process({ topic: "sim2dtm", payload: ` + string(data) + ` });
		if (Array.isArray(a)) { JOB = a[1] ? a[1].payload : null; a = a[0]; } else { JOB = null; }
		return a === null ? "null" : JSON.stringify(a); })()`)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(v.String()), &out); err != nil {
		return nil, fmt.Errorf("the answer: %w", err)
	}
	return out, nil
}

func write(dir, name string, data []byte) {
	_ = os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755)
	if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
		fail("%v", err)
	}
}

// exported writes the glb and the results of what fem.ToViewer returned
func exported(dir, base string, x map[string]any) {
	glb, err := base64.StdEncoding.DecodeString(fmt.Sprint(x["glb"]))
	if err != nil {
		fail("%s: glb: %v", dir, err)
	}
	results, _ := json.Marshal(x["results"])
	write(dir, base+".glb", glb)
	write(dir, base+".json", results)
}

// precompute runs the export of an example too long for the live node (with a long time limit), writes what build.py
// needs as for the others, and precomputed.json: the results the node is given (PRECOMPUTED); live.json is its
// answer with them.
func precompute(j job, dir string) bool {
	p := map[string]any{"$export": 1}
	for k, v := range j.Payload {
		p[k] = v
	}
	r, err := vmWith(j.Script, j.Scene, 30*time.Minute)
	if err != nil {
		fmt.Printf("%-28s ERROR %v\n", j.ID, err)
		return false
	}
	x, err := call(r, p)
	if err != nil || x == nil || x["export"] == nil {
		fmt.Printf("%-28s ERROR export: %v %v\n", j.ID, err, x["panel"])
		return false
	}
	exported(dir, "fem", x["export"].(map[string]any))
	model, _ := json.Marshal(x["model"])
	rows, _ := json.MarshalIndent(x["rows"], "", " ")
	write(dir, "model.json", model)
	write(dir, "rows.json", rows)
	panel, _ := x["panel"].(map[string]any)
	data := map[string]any{}
	for k, v := range panel {
		if k != "table" && k != "text" && k != "status" {
			data[k] = v
		}
	}
	pre, _ := json.Marshal(map[string]any{"rows": x["rows"], "text": panel["text"], "data": data, "ms": x["ms"]})
	write(dir, "precomputed.json", pre)
	// the node of the View tab as the platform runs it: with its results
	if strings.Count(j.View, precomputedMark) != 1 {
		fmt.Printf("%-28s ERROR the script has no mark of PRECOMPUTED\n", j.ID)
		return false
	}
	r2, err := vm(strings.Replace(j.View, precomputedMark, "const PRECOMPUTED = "+string(pre)+";", 1), j.Scene)
	if err != nil {
		fmt.Printf("%-28s ERROR %v\n", j.ID, err)
		return false
	}
	if err := asViewTab(r2, j.Allowed); err != nil {
		fmt.Printf("%-28s ERROR %v\n", j.ID, err)
		return false
	}
	begin := time.Now()
	live, err := call(r2, j.Payload)
	ms := float64(time.Since(begin).Microseconds()) / 1000
	if err != nil || live == nil {
		fmt.Printf("%-28s ERROR live: %v\n", j.ID, err)
		return false
	}
	payload, _ := live["payload"].(map[string]any)
	status := fmt.Sprint(payload[j.ID].(map[string]any)["status"])
	answer, _ := json.MarshalIndent(map[string]any{"payload": payload, "ms": ms, "updateBytes": 0}, "", " ")
	write(dir, "live.json", answer)
	fmt.Printf("%-28s %8.0f ms (precomputed in %v ms)  %s\n", j.ID, ms, x["ms"], status)
	variants := []map[string]any{}
	for _, v := range j.Variants {
		begin := time.Now()
		a, err := call(r2, v)
		out := map[string]any{"payload": v, "ms": float64(time.Since(begin).Microseconds()) / 1000, "status": fmt.Sprintf("❌ %v", err)}
		if err == nil && a != nil {
			out["status"] = a["payload"].(map[string]any)[j.ID].(map[string]any)["status"]
		}
		variants = append(variants, out)
	}
	list, _ := json.Marshal(variants)
	write(dir, "variants.json", list)
	return true
}

// asViewTab leaves in go.fem the functions that a View tab may call: the platform refuses a node with another one
func asViewTab(r *goja.Runtime, allowed []string) error {
	list, _ := json.Marshal(allowed)
	_, err := r.RunString(`FEM = ((all) => { const o = {}; for (const k of ` + string(list) + `) o[k] = all[k]; return o; })(FEM);`)
	return err
}

// buildLive analyses the live sliders of an example: the 3D model saved in the slide, with those analyses, and what the node
// of the View tab keeps (live_data.json). view.json says what is wrong in it, against direct analyses, and how long it takes.
func buildLive(j job, dir string) error {
	js := func(x any) string { data, _ := json.Marshal(x); return string(data) }
	r, err := vmWith(j.Build, j.Scene, 5*time.Minute)
	if err != nil {
		return err
	}
	v, err := r.RunString(`var BUILT = buildLive(` + js(j.Payload) + `, ` + js(j.Live) + `);
		JSON.stringify({ live: BUILT.live, file: { glb: BUILT.file.glb, results: BUILT.file.results } })`)
	if err != nil {
		return fmt.Errorf("the live sliders: %w", err)
	}
	var built struct {
		Live json.RawMessage `json:"live"`
		File map[string]any  `json:"file"`
	}
	if err := json.Unmarshal([]byte(v.String()), &built); err != nil {
		return err
	}
	exported(dir, "fem", built.File)
	write(dir, "live_data.json", built.Live)
	wrong := []string{}
	for i, p := range j.Checks {
		v, err := r.RunString(fmt.Sprintf(`JSON.stringify(checkLive(BUILT.live, %s, BUILT.file, %g, %t))`, js(p), j.Tolerance, i < 2))
		if err != nil {
			return fmt.Errorf("the check of %s: %w", js(p), err)
		}
		var list []string
		_ = json.Unmarshal([]byte(v.String()), &list)
		for _, w := range list {
			wrong = append(wrong, js(p)+": "+w)
		}
	}
	// what Calculate draws must be of the model saved: the viewer takes it by the names of its meshes
	var update struct{ Meshes []struct{ Name string } }
	data, _ := os.ReadFile(filepath.Join(dir, "update.json"))
	_ = json.Unmarshal(data, &update)
	if meshes, next := built.File["results"].(map[string]any)["meshResults"].([]any), 0; len(update.Meshes) > 0 {
		for _, m := range meshes {
			name := m.(map[string]any)["name"]
			for next < len(update.Meshes) && update.Meshes[next].Name != name {
				next++
			}
			if next == len(update.Meshes) {
				wrong = append(wrong, fmt.Sprintf("the mesh %v of the slide is not in what Calculate draws", name))
				break
			}
		}
	}
	// the node, as a View tab runs it
	script := strings.Replace(j.View, liveMark, "const LIVE = "+string(built.Live)+";", 1)
	n, err := vm(script, "")
	if err != nil {
		return err
	}
	if err := asViewTab(n, j.Allowed); err != nil {
		return err
	}
	slowest := 0.0
	ask := func(p map[string]any, want string) {
		begin := time.Now()
		a, err := call(n, p)
		slowest = max(slowest, float64(time.Since(begin).Microseconds())/1000)
		if err != nil {
			wrong = append(wrong, js(p)+": "+err.Error())
			return
		}
		panel, _ := a["payload"].(map[string]any)[j.ID].(map[string]any)
		if !strings.HasPrefix(fmt.Sprint(panel["status"]), want) {
			wrong = append(wrong, fmt.Sprintf("%s: %v", js(p), panel["status"]))
		}
	}
	ask(j.Payload, "✅")
	for _, p := range j.Checks {
		ask(p, "✅")
	}
	for _, s := range j.Live["others"].([]any) {
		p := map[string]any{}
		for k, v := range j.Payload {
			p[k] = v
		}
		p[fmt.Sprint(s.(map[string]any)["name"])] = "another"
		ask(p, "👉")
	}
	out, _ := json.MarshalIndent(map[string]any{"wrong": wrong, "ms": slowest, "bytes": len(built.Live)}, "", " ")
	write(dir, "view.json", out)
	fmt.Printf("%-28s %8.1f ms %6.0f kB  live: %d checks, %d wrong\n", j.ID, slowest, float64(len(built.Live))/1024, len(j.Checks), len(wrong))
	return nil
}

func main() {
	// go run . eval <script.js> <expression>: prints the expression (to try things)
	if len(os.Args) == 4 && os.Args[1] == "eval" {
		script, err := os.ReadFile(os.Args[2])
		if err != nil {
			fail("%v", err)
		}
		r, err := vm(string(script), os.Getenv("SCENE"))
		if err != nil {
			fail("%v", err)
		}
		v, err := r.RunString(os.Args[3])
		if err != nil {
			fail("%v", err)
		}
		fmt.Println(v.String())
		return
	}
	if len(os.Args) != 3 {
		fail("go run . <jobs.json> <out dir>")
	}
	data, err := os.ReadFile(os.Args[1])
	if err != nil {
		fail("%v", err)
	}
	var jobs []job
	if err := json.Unmarshal(data, &jobs); err != nil {
		fail("jobs: %v", err)
	}
	failed := 0
	for _, j := range jobs {
		dir := filepath.Join(os.Args[2], j.ID)
		if j.Precomputed {
			if !precompute(j, dir) {
				failed++
			}
			continue
		}
		r, err := vm(j.Script, j.Scene)
		if err != nil {
			fmt.Printf("%-28s ERROR %v\n", j.ID, err)
			failed++
			continue
		}
		// as the platform runs it: the live answer
		begin := time.Now()
		live, err := call(r, j.Payload)
		ms := float64(time.Since(begin).Microseconds()) / 1000
		if err != nil || live == nil {
			fmt.Printf("%-28s ERROR live: %v\n", j.ID, err)
			failed++
			continue
		}
		payload, _ := live["payload"].(map[string]any)
		update, _ := json.Marshal(payload["femModelUpdate"])
		delete(payload, "femModelUpdate")
		panel, _ := payload[j.ID].(map[string]any)
		status := fmt.Sprint(panel["status"])
		answer, _ := json.MarshalIndent(map[string]any{"payload": payload, "ms": ms, "updateBytes": len(update)}, "", " ")
		write(dir, "live.json", answer)
		write(dir, "update.json", update) // the live update, to look at (out/ is not kept)
		// the model saved in the slide
		p := map[string]any{"$export": 1}
		for k, v := range j.Payload {
			p[k] = v
		}
		r2, _ := vm(j.Script, j.Scene)
		x, err := call(r2, p)
		if err != nil || x == nil || x["export"] == nil {
			fmt.Printf("%-28s ERROR export: %v (%s)\n", j.ID, err, status)
			failed++
			continue
		}
		exported(dir, "fem", x["export"].(map[string]any))
		model, _ := json.Marshal(x["model"])
		rows, _ := json.MarshalIndent(x["rows"], "", " ")
		write(dir, "model.json", model)
		write(dir, "rows.json", rows)
		if extra, ok := x["extra"].(map[string]any); ok {
			for name, e := range extra {
				exported(dir, "extra/"+name, e.(map[string]any))
			}
		}
		fmt.Printf("%-28s %8.0f ms %6.0f kB  %s\n", j.ID, ms, float64(len(update))/1024, status)
		if j.Build != "" {
			if err := buildLive(j, dir); err != nil {
				fmt.Printf("%-28s ERROR %v\n", j.ID, err)
				failed++
				continue
			}
		}
		var variants []map[string]any
		for _, v := range j.Variants {
			r3, _ := vm(j.Script, j.Scene)
			begin := time.Now()
			a, err := call(r3, v)
			ms := float64(time.Since(begin).Microseconds()) / 1000
			out := map[string]any{"payload": v, "ms": ms}
			if err != nil || a == nil {
				out["status"] = fmt.Sprintf("❌ %v", err)
			} else {
				pl, _ := a["payload"].(map[string]any)
				u, _ := json.Marshal(pl["femModelUpdate"])
				panel, _ := pl[j.ID].(map[string]any)
				out["status"], out["updateBytes"] = fmt.Sprint(panel["status"]), len(u)
				// the job for the FEM Runner node: its size and points (what build.py checks)
				if job, _ := r3.RunString(`JOB === null ? "" : JSON.stringify(JOB)`); job != nil && job.String() != "" {
					var x struct {
						Kind   string `json:"kind"`
						Points []any  `json:"points"`
					}
					_ = json.Unmarshal([]byte(job.String()), &x)
					out["job"] = map[string]any{"kind": x.Kind, "points": len(x.Points), "bytes": len(job.String())}
				}
			}
			variants = append(variants, out)
		}
		if len(variants) > 0 {
			data, _ := json.MarshalIndent(variants, "", " ")
			write(dir, "variants.json", data)
		}
	}
	if failed > 0 {
		fail("%d failed", failed)
	}
}
