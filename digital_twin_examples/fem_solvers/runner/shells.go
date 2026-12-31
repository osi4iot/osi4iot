package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// shells goes through a session of the slide of the shells: each size, solved in the pipeline (the 3D model of the zip),
// calculated on the server, its end and the refresh.
func shells(r runtime, nodes, out string) {
	check := func(ok bool, format string, a ...any) {
		if !ok {
			fail("shells: "+format, a...)
		}
	}
	node, status := r.load(filepath.Join(nodes, "shells.js"), ""), r.load(filepath.Join(nodes, "server_status.js"), "shells")
	sim := func(values map[string]any) map[string]any {
		p := map[string]any{"$slide": "shells", "n": 16, "solver": "auto", "calc": 0, "local": 0, "clear": 0}
		for k, v := range values {
			p[k] = v
		}
		return map[string]any{"topic": "sim2dtm", "payload": asAction(p)}
	}
	panelOf := func(msgs []map[string]any) map[string]any {
		check(len(msgs) > 0 && msgs[0] != nil, "no message to dtm2sim")
		payload, _ := msgs[0]["payload"].(map[string]any)
		panel, _ := payload["shells"].(map[string]any)
		check(panel != nil, "no panel of the slide: %v", msgs[0])
		return panel
	}

	for _, n := range []int{4, 16, 64, 120, 200, 320, 400} {
		msgs, ms := r.call(node, sim(map[string]any{"n": n}))
		size := fmt.Sprint(panelOf(msgs)["size"])
		check(strings.Contains(size, "equations") && ms < 5000, "n=%d: %s (%.0f ms)", n, size, ms)
		fmt.Printf("shells n=%d: %.0f ms, %s\n", n, ms, size)
	}

	msgs, _ := r.call(node, sim(map[string]any{"n": 500, "calc": 1})) // told, not cut to another n
	check(strings.Contains(fmt.Sprint(panelOf(msgs)["size"]), "up to n = 400") && msgs[1] == nil, "n=500: %v", msgs)

	// the deflection comes near the reference with the mesh
	for _, n := range []int{8, 32, 64, 16} { // the last one is the model of the zip
		msgs, ms := r.call(node, sim(map[string]any{"local": 1, "n": n}))
		text := fmt.Sprint(panelOf(msgs)["server"])
		check(strings.HasPrefix(text, "✅") && ms < 7000, "local n=%d: %s (%.0f ms)", n, text, ms)
		fmt.Printf("shells n=%d: %.0f ms, %s\n", n, ms, text)
	}
	saved, _ := r.vm.Get("SAVED").Export().(map[string]any)
	check(saved != nil, "the pipeline did not save the model")
	if o, _ := saved["options"].(map[string]any); o["slide"] != "shells" {
		fail("shells: saved in %v", saved["options"])
	}
	export, _ := saved["export"].(map[string]any)
	glb, err := base64.StdEncoding.DecodeString(fmt.Sprint(export["glb"]))
	check(err == nil, "glb: %v", err)
	results, err := json.Marshal(export["results"])
	check(err == nil, "results: %v", err)

	msgs, _ = r.call(node, sim(map[string]any{"local": 1, "n": 200}))
	check(strings.HasPrefix(fmt.Sprint(panelOf(msgs)["server"]), "⚠️"), "local, large: %v", panelOf(msgs)["server"])

	msgs, ms := r.call(node, sim(map[string]any{"calc": 1, "n": 200, "solver": "mumps"}))
	check(len(msgs) == 2 && msgs[1] != nil, "calc: no job")
	job, _ := json.Marshal(msgs[1]["payload"])
	check(strings.Contains(string(job), `"solver":"mumps"`) && ms < 7000, "calc: %.0f ms", ms)
	fmt.Printf("shells n=200: the job in %.0f ms, %d kB\n", ms, len(job)/1024)
	if err := os.WriteFile(filepath.Join(out, "shells_job.json"), job, 0o644); err != nil {
		fail("%v", err)
	}
	for _, m := range []map[string]any{
		{"accepted": true, "jobId": "fj_shells", "fem_runner_type": "viewer", "state": "queued"},
		{"jobId": "fj_shells", "fem_runner_type": "viewer", "state": "done", "attempts": 1, "cpuSeconds": 9.2, "wallSeconds": 7.4, "peakMemoryMB": 2010, "slide": "shells", "savedToSlide": true},
	} {
		msgs, _ = r.call(status, map[string]any{"topic": "dtm2sim", "payload": m})
		panelOf(msgs)
	}
	check(len(msgs) == 2 && msgs[1] != nil, "the end asks for no refresh")
	msgs, _ = r.call(node, msgs[1])
	panel := panelOf(msgs)
	mumps, _ := panel["mumps_eq"].([]any)
	check(strings.Contains(fmt.Sprint(panel["size"]), "n = 200") && strings.Count(fmt.Sprint(panel["runs"]), "✅") == 5 && len(mumps) == 1,
		"refresh: %v", panel)
	msgs, _ = r.call(node, sim(map[string]any{"clear": 1}))
	check(strings.Contains(fmt.Sprint(panelOf(msgs)["runs"]), "No runs yet"), "clear: %v", panelOf(msgs)["runs"])

	for name, data := range map[string][]byte{"shells_model.glb": glb, "shells_results.json": results} {
		if err := os.WriteFile(filepath.Join(out, name), data, 0o644); err != nil {
			fail("%v", err)
		}
	}
}
