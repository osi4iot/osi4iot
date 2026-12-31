// The 3D model a node of the laboratory saves in its slide, made with the platform's go.fem (only read:
// ../../../images/pipelines): go run . <node.js> <payload.json> <out dir>
// Runs process(payload) of the Function node as its button Save in 3D launches it, keeps what it passes to fem.SaveToSlide instead of
// saving it, and writes model.glb and results.json (as SaveToSlide keeps them) and answer.json (its answer, without
// femModelUpdate).
package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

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

func main() {
	if len(os.Args) != 4 {
		fail("go run . <node.js> <payload.json> <out dir>")
	}
	vm := goja.New()
	_ = vm.Set("REAL_FEM", fl.NewFem(node{}, nil))
	// fem.SaveToSlide keeps the export; the rest are those of go.fem
	if _, err := vm.RunString(`var SAVED = null;
		var FEM = new Proxy({}, { get: (t, k) => k === "SaveToSlide"
			? (x, o) => { SAVED = { export: x, options: o }; return { saved: true, version: "local" }; }
			: REAL_FEM[k] });
		function Go() { return { All: () => ({ fem: FEM }) }; }`); err != nil {
		fail("%v", err)
	}
	src, err := os.ReadFile(os.Args[1])
	if err != nil {
		fail("%v", err)
	}
	if _, err := vm.RunString(string(src)); err != nil {
		fail("the node: %v", err)
	}
	payload, err := os.ReadFile(os.Args[2])
	if err != nil {
		fail("%v", err)
	}
	if _, err := vm.RunString("var PAYLOAD = " + string(payload) + "; PAYLOAD.action = { name: \"save_\" + PAYLOAD.$slide };"); err != nil {
		fail("the payload: %v", err)
	}
	answer, err := vm.RunString(`(() => { const a = process({ topic: "sim2dtm", payload: PAYLOAD });
		if (!a) return "null"; const p = Object.assign({}, a.payload); delete p.femModelUpdate; return JSON.stringify(p); })()`)
	if err != nil || answer.String() == "null" {
		fail("the node does not answer: %v", err)
	}
	saved := vm.Get("SAVED").Export()
	s, _ := saved.(map[string]any)
	if s == nil {
		fail("the node did not call fem.SaveToSlide: %s", answer.String())
	}
	export, _ := s["export"].(map[string]any)
	glb, err := base64.StdEncoding.DecodeString(fmt.Sprint(export["glb"]))
	if err != nil {
		fail("glb: %v", err)
	}
	results, err := json.Marshal(export["results"])
	if err != nil {
		fail("results: %v", err)
	}
	options, _ := json.Marshal(s["options"])
	out := os.Args[3]
	_ = os.MkdirAll(out, 0o755)
	for name, data := range map[string][]byte{"model.glb": glb, "results.json": results, "answer.json": []byte(answer.String()),
		"options.json": options} {
		if err := os.WriteFile(filepath.Join(out, name), data, 0o644); err != nil {
			fail("%v", err)
		}
	}
}
