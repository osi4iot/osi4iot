package main

// types.go goes through the slides of the other types of the FEM Runner node: beam (solve), hall (parametric), strip
// (reduced) and cantilever (the FEM JSON in the node). The server's part is played here with the same go.fem: the
// result of fem.Solve of the job of the beam, the rom of fem.ReducedModel of the strip; the end messages carry them
// as the FEM Runner node does. Each slide's 3D model of the zip is the model of its default values.

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/dop251/goja"
	fl "pipelines/function_library"
	"pipelines/nodes/femjson"
)

// slideModel is the 3D model of a slide in the zip: what fem.ToViewer gives.
type slideModel struct{ glb, results []byte }

// loadWith gives the process of a node and some of its functions.
func (r runtime) loadWith(path string, names ...string) map[string]goja.Callable {
	src, err := os.ReadFile(path)
	if err != nil {
		fail("%v", err)
	}
	v, err := r.vm.RunString("(function () {\n" + string(src) + "\nreturn {process: process, " + strings.Join(mapNames(names), ", ") + "};\n})()")
	if err != nil {
		fail("%s: %v", path, err)
	}
	out := map[string]goja.Callable{}
	obj := v.ToObject(r.vm)
	for _, name := range append([]string{"process"}, names...) {
		f, ok := goja.AssertFunction(obj.Get(name))
		if !ok {
			fail("%s has no %s", path, name)
		}
		out[name] = f
	}
	return out
}

func mapNames(names []string) []string {
	out := []string{}
	for _, n := range names {
		out = append(out, n+": "+n)
	}
	return out
}

// fem calls a function of go.fem with plain arguments and gives its answer as plain data: that of the server, without
// the 10 s of a Function.
func (r runtime) fem(name string, args ...any) any {
	if r.vm.Get("SERVER_FEM") == nil {
		f := fl.NewFem(node{}, nil)
		fl.SetFemTimeout(f, 10*time.Minute)
		_ = r.vm.Set("SERVER_FEM", f)
	}
	f, ok := goja.AssertFunction(r.vm.Get("SERVER_FEM").ToObject(r.vm).Get(name))
	if !ok {
		fail("fem.%s", name)
	}
	values := []goja.Value{}
	for _, a := range args {
		values = append(values, r.vm.ToValue(a))
	}
	v, err := f(goja.Undefined(), values...)
	if err != nil {
		fail("fem.%s: %v", name, err)
	}
	return plain(v.Export())
}

// plain gives a value as JSON would (maps and slices of any)
func plain(v any) any {
	data, err := json.Marshal(v)
	if err != nil {
		fail("%v", err)
	}
	var out any
	_ = json.Unmarshal(data, &out)
	return out
}

func toViewer(r runtime, model any) slideModel {
	x, _ := r.fem("ToViewer", model).(map[string]any)
	glb, err := base64.StdEncoding.DecodeString(fmt.Sprint(x["glb"]))
	if err != nil {
		fail("glb: %v", err)
	}
	results, _ := json.Marshal(x["results"])
	return slideModel{glb, results}
}

func types(r runtime, dir string) map[string]slideModel {
	models := map[string]slideModel{}
	panelOf := func(slide string, msgs []map[string]any) map[string]any {
		if len(msgs) == 0 || msgs[0] == nil {
			fail("%s: no message to dtm2sim", slide)
		}
		payload, _ := msgs[0]["payload"].(map[string]any)
		panel, _ := payload[slide].(map[string]any)
		if panel == nil {
			fail("%s: no panel of the slide: %v", slide, msgs[0])
		}
		return panel
	}
	sim := func(slide string, values map[string]any) map[string]any {
		p := map[string]any{"$slide": slide}
		for k, v := range values {
			p[k] = v
		}
		return map[string]any{"topic": "sim2dtm", "payload": p}
	}
	check := func(ok bool, format string, a ...any) {
		if !ok {
			fail(format, a...)
		}
	}
	server := func(f goja.Callable, slide string, end map[string]any) map[string]any {
		for _, m := range []map[string]any{{"accepted": true, "jobId": "fj_" + slide, "state": "queued"},
			{"jobId": "fj_" + slide, "state": "running", "attempt": 1, "cpuSeconds": 1.5}, end} {
			m["jobId"], m["fem_runner_type"] = "fj_"+slide, end["fem_runner_type"]
			msgs, _ := r.call(f, map[string]any{"topic": "sim2dtm", "payload": m})
			panel := panelOf(slide, msgs)
			check(len(msgs) == 2 && msgs[1] == nil, "%s: the server's messages send no job", slide)
			if _, ok := m["attempts"]; ok {
				return panel
			}
			check(!strings.HasPrefix(fmt.Sprint(panel["server"]), "❌"), "%s: %v", slide, panel["server"])
		}
		return nil
	}

	// solve: the beam
	beam := r.loadWith(filepath.Join(dir, "beam.js"), "beamModel")["process"]
	msgs, _ := r.call(beam, sim("beam", map[string]any{"L": 8, "profile": "IPE 300", "q": 10}))
	check(strings.Contains(fmt.Sprint(panelOf("beam", msgs)["result"]), "No beam solved yet"), "beam: %v", msgs)
	msgs, _ = r.call(beam, sim("beam", map[string]any{"L": 8, "profile": "IPE 300", "q": 10, "calc": 1}))
	check(len(msgs) == 2 && msgs[1] != nil, "beam: no job")
	job, _ := msgs[1]["payload"].(map[string]any)
	check(job["fem_runner_type"] == "solve" && job["model"] != nil, "beam: job %v", job)
	result := r.fem("Solve", job["model"])
	panel := server(beam, "beam", map[string]any{"fem_runner_type": "solve", "state": "done", "attempts": 1, "cpuSeconds": 0.2,
		"wallSeconds": 0.3, "peakMemoryMB": 60, "result": result})
	check(strings.HasPrefix(fmt.Sprint(panel["server"]), "✅"), "beam: %v", panel["server"])
	table := fmt.Sprint(panel["result"])
	// the deflection and the moment against the beam theory: 5qL⁴/384EI, qL²/8
	wantDeflection := 5 * 10e3 * math.Pow(8, 4) / (384 * 2.1e11 * 8356e-8)
	w, _ := panel["w"].([]any)
	mid := w[len(w)/2].(float64) / 1000
	check(math.Abs(mid-wantDeflection) < 0.01*wantDeflection && strings.Contains(table, "80.0 kN·m** | q·L²/8 = 80.0") &&
		strings.Contains(table, "40.0 and 40.0 kN"), "beam: %.5f m against %.5f; %s", mid, wantDeflection, table)
	fmt.Printf("beam (solve): mid-span %.2f mm, theory %.2f mm; the result %d kB\n", 1000*mid, 1000*wantDeflection, len(must(json.Marshal(result)))/1024)
	msgs, _ = r.call(beam, sim("beam", map[string]any{"L": 6, "profile": "IPE 240", "q": 5}))
	check(strings.Contains(fmt.Sprint(panelOf("beam", msgs)["server"]), "last beam solved: IPE 300"), "beam, again: %v", msgs)

	// parametric: the hall
	hallNode := r.loadWith(filepath.Join(dir, "hall.js"), "hall", "hallMesh", "pointOf")
	hall := hallNode["process"]
	msgs, ms := r.call(hall, sim("hall", map[string]any{"p": 300, "dir": "none", "w": 75}))
	payload, _ := msgs[0]["payload"].(map[string]any)
	check(payload["femModelUpdate"] != nil && ms < 5000, "hall, live: %v (%.0f ms)", panelOf("hall", msgs), ms)
	fmt.Printf("hall (parametric): the live analysis in %.0f ms\n", ms)
	msgs, ms = r.call(hall, sim("hall", map[string]any{"p": 300, "dir": "none", "w": 75, "calc": 1}))
	check(len(msgs) == 2 && msgs[1] != nil && ms < 5000, "hall: no job")
	job, _ = msgs[1]["payload"].(map[string]any)
	points, _ := job["points"].([]any)
	check(job["fem_runner_type"] == "parametric" && job["study"] != nil && len(points) == 143, "hall: job %v points", len(points))
	jobJSON, _ := json.Marshal(job)
	fmt.Printf("hall: the job of %d points in %.0f ms, %.1f MB\n", len(points), ms, float64(len(jobJSON))/1e6)
	panel = server(hall, "hall", map[string]any{"fem_runner_type": "parametric", "state": "done", "attempts": 1, "cpuSeconds": 60,
		"wallSeconds": 18, "peakMemoryMB": 600, "done": 143, "total": 143, "slide": "hall", "savedToSlide": true})
	check(strings.Contains(fmt.Sprint(panel["server"]), "143 of 143"), "hall end: %v", panel)
	hallView := r.load(filepath.Join(dir, "hall_view.js"), "")
	msgs, _ = r.call(hall, sim("hall", map[string]any{"p": 350, "dir": "side", "w": 100}))
	check(len(msgs) == 0 || msgs[0] == nil, "hall: with the study, the sliders are of the View tab: %v", msgs)
	msgs, _ = r.call(hallView, sim("hall", map[string]any{"p": 350, "dir": "side", "w": 100}))
	payload, _ = msgs[0]["payload"].(map[string]any)
	check(fmt.Sprint(payload["femResultsParameters"]) == "map[p_int:350 w_side:100]", "hall, interpolated: %v", payload)
	msgs, _ = r.call(hall, sim("hall", map[string]any{"p": 350, "dir": "side", "w": 100, "live": 1}))
	payload, _ = msgs[0]["payload"].(map[string]any)
	check(payload["femModelUpdate"] != nil, "hall, back to live: %v", payload)
	msgs, _ = r.call(hallView, sim("hall", map[string]any{"p": 350, "dir": "side", "w": 100}))
	check(strings.Contains(fmt.Sprint(panelOf("hall", msgs)["view"]), "no study"), "hall, the View tab without a study: %v", msgs)
	mesh, err := hallNode["hallMesh"](goja.Undefined(), r.vm.ToValue(1))
	check(err == nil, "%v", err)
	at, _ := hallNode["pointOf"](goja.Undefined(), r.vm.ToValue(map[string]any{"p": 300, "dir": "none", "w": 75}))
	model, err := hallNode["hall"](goja.Undefined(), at, mesh)
	check(err == nil, "%v", err)
	models["hall"] = toViewer(r, plain(model.Export()))

	// reduced: the strip
	stripNode := r.loadWith(filepath.Join(dir, "strip.js"), "strip", "cases")
	strip := stripNode["process"]
	msgs, ms = r.call(strip, sim("strip", map[string]any{"k": 3.2, "T": 2.2}))
	payload, _ = msgs[0]["payload"].(map[string]any)
	check(payload["femModelUpdate"] != nil && ms < 5000, "strip, live: %v (%.0f ms)", panelOf("strip", msgs), ms)
	fmt.Printf("strip (reduced): the live analysis in %.0f ms\n", ms)
	msgs, _ = r.call(strip, sim("strip", map[string]any{"k": 3.2, "T": 2.2, "calc": 1}))
	check(len(msgs) == 2 && msgs[1] != nil, "strip: no job")
	job, _ = msgs[1]["payload"].(map[string]any)
	cases, _ := job["cases"].([]any)
	check(job["fem_runner_type"] == "reduced" && len(cases) == 25, "strip: job %v cases", len(cases))
	reduced, _ := r.fem("ReducedModel", job["cases"], map[string]any{"reduction": map[string]any{"tolerance": 0.001}}).(map[string]any)
	rom := reduced["rom"]
	panel = server(strip, "strip", map[string]any{"fem_runner_type": "reduced", "state": "done", "attempts": 1, "cpuSeconds": 20,
		"wallSeconds": 8, "peakMemoryMB": 300, "slide": "strip", "savedToSlide": true, "result": rom})
	check(strings.HasPrefix(fmt.Sprint(panel["server"]), "✅") && strings.Contains(fmt.Sprint(panel["rom"]), "Fields kept"), "strip end: %v", panel)
	stripView := r.load(filepath.Join(dir, "strip_view.js"), "")
	msgs, _ = r.call(strip, sim("strip", map[string]any{"k": 2, "T": 0}))
	check(len(msgs) == 0 || msgs[0] == nil, "strip: with the rom, the sliders are of the View tab: %v", msgs)
	msgs, ms = r.call(stripView, sim("strip", map[string]any{"k": 2, "T": 0}))
	payload, _ = msgs[0]["payload"].(map[string]any)
	q, _ := payload["femResultsModalValues"].(map[string]any)
	check(len(q) > 0 && ms < 1000, "strip, coefficients: %v", payload)
	fmt.Printf("strip: the coefficients in %.0f ms: %v; %s\n", ms, q, strings.ReplaceAll(fmt.Sprint(panel["rom"]), "\n", " "))
	msgs, _ = r.call(stripView, sim("strip", map[string]any{"k": 2, "T": 0, "live": 1}))
	check(len(msgs) == 0 || msgs[0] == nil, "strip: a button in the View tab: %v", msgs)
	msgs, _ = r.call(strip, sim("strip", map[string]any{"k": 2, "T": 0, "live": 1}))
	payload, _ = msgs[0]["payload"].(map[string]any)
	check(payload["femModelUpdate"] != nil, "strip, back to live: %v", payload)
	model, err = stripNode["strip"](goja.Undefined(), r.vm.ToValue(3.2), r.vm.ToValue(2.2))
	check(err == nil, "%v", err)
	models["strip"] = toViewer(r, plain(model.Export()))

	// the FEM JSON in the node: the cantilever, with the platform's code of the FEM Runner node
	gauge := r.load(filepath.Join(dir, "gauge.js"), "")
	template := string(must(os.ReadFile(filepath.Join(dir, "cantilever.fem.json"))))
	known := func(ref string) error {
		if ref == "sim2dtm" {
			return nil
		}
		return fmt.Errorf("topic %q not found in the digital twin", ref)
	}
	render := func(values map[string]any) map[string]any {
		msgs, _ := r.call(gauge, sim("cantilever", values))
		check(len(msgs) == 2 && msgs[1] != nil, "cantilever: no reading")
		reading := plain(msgs[1]["payload"])
		check(strings.Contains(fmt.Sprint(panelOf("cantilever", msgs)["reading"]), `"span.m"`), "cantilever: %v", msgs[0])
		_, err := femjson.Check(template, known) // as the node does when it starts
		check(err == nil, "cantilever: %v", err)
		model, err := femjson.Render(template, map[string]any{"sim2dtm": reading, "payload": reading})
		check(err == nil, "cantilever: %v", err)
		return model
	}
	model0, _ := femjson.Render(template, map[string]any{}) // before any message: the defaults
	cantilever := render(map[string]any{"span": 3, "profile": "IPE 300", "F": 10, "angle": 0})
	text := string(must(json.Marshal(cantilever)))
	check(text == string(must(json.Marshal(model0))) && strings.Contains(text, `"L":3`) && strings.Contains(text, `"profile":"IPE 300"`) &&
		strings.Contains(text, `"fz":-10000`), "cantilever: %s", text)
	tilted := string(must(json.Marshal(render(map[string]any{"span": 4, "profile": "IPE 200", "F": 20, "angle": 30}))))
	check(strings.Contains(tilted, `"L":4`) && strings.Contains(tilted, `"IPE 200"`) && strings.Contains(tilted, `"fy":10000`) &&
		strings.Contains(tilted, `"fz":-17321`), "cantilever, tilted: %s", tilted)
	solved, _ := r.fem("Solve", cantilever).(map[string]any)
	uz := solved["nodes"].(map[string]any)["uz"].([]any)
	tip := -uz[len(uz)-1].(float64)
	wantTip := 10e3 * 27 / (3 * 2.1e11 * 8356e-8) // P·L³/3EI
	check(math.Abs(tip-wantTip) < 0.01*wantTip, "cantilever: the tip %.5f against %.5f", tip, wantTip)
	fmt.Printf("cantilever (FEM JSON): the tip %.2f mm, P·L³/3EI %.2f mm\n", 1000*tip, 1000*wantTip)
	models["cantilever"] = toViewer(r, cantilever)
	// its "Server status" has one output: its slide has no table to draw again
	status := r.load(filepath.Join(dir, "server_status.js"), "cantilever")
	for _, m := range []map[string]any{{"accepted": true, "jobId": "fj_c", "state": "queued"},
		{"jobId": "fj_c", "state": "running", "attempt": 1, "cpuSeconds": 0.5},
		{"jobId": "fj_c", "state": "done", "attempts": 1, "cpuSeconds": 1, "wallSeconds": 1, "peakMemoryMB": 80, "slide": "cantilever", "savedToSlide": true}} {
		v, err := status(goja.Undefined(), r.vm.ToValue(map[string]any{"topic": "dtm2sim", "payload": m}))
		check(err == nil, "cantilever status: %v", err)
		one, ok := v.Export().(map[string]any)
		check(ok && one["payload"] != nil, "cantilever status: not one message: %v", v.Export())
	}
	return models
}

func must[T any](v T, err error) T {
	if err != nil {
		fail("%v", err)
	}
	return v
}
