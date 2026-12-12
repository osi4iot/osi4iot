// The initial 3D model of a frame, made with the platform's go.fem (only read: ../../../images/pipelines),
// as fem.SaveToSlide would save it: go run . <node.js> <payload.json> <out dir>
// Runs process(payload) of the Function node (it must answer) and fem.ToViewer(viewerModel(payload, fem) or
// modelOf(payload, fem), viewerOptions(payload) when the node has it), and writes
// model.glb and results.json (the FEM results, as SaveToSlide keeps them).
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
	f := fl.NewFem(node{}, nil)
	_ = vm.Set("Go", func() map[string]any {
		return map[string]any{"All": func() map[string]any { return map[string]any{"fem": f} }}
	})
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
	if _, err := vm.RunString("var PAYLOAD = " + string(payload)); err != nil {
		fail("the payload: %v", err)
	}
	answer, err := vm.RunString("JSON.stringify(process({ topic: 'sim2dtm', payload: PAYLOAD }))")
	if err != nil || answer.String() == "null" {
		fail("the node does not answer: %v", err)
	}
	x, err := vm.RunString("(() => { const { fem } = Go().All(); const m = typeof viewerModel === 'function' ? viewerModel(PAYLOAD, fem) : modelOf(PAYLOAD, fem); return typeof viewerOptions === 'function' ? fem.ToViewer(m, viewerOptions(PAYLOAD)) : fem.ToViewer(m); })()")
	if err != nil {
		fail("ToViewer: %v", err)
	}
	export, _ := x.Export().(map[string]any)
	glb, err := base64.StdEncoding.DecodeString(fmt.Sprint(export["glb"]))
	if err != nil {
		fail("glb: %v", err)
	}
	results, err := json.Marshal(export["results"])
	if err != nil {
		fail("results: %v", err)
	}
	out := os.Args[3]
	_ = os.MkdirAll(out, 0o755)
	if err := os.WriteFile(filepath.Join(out, "model.glb"), glb, 0o644); err != nil {
		fail("%v", err)
	}
	if err := os.WriteFile(filepath.Join(out, "results.json"), results, 0o644); err != nil {
		fail("%v", err)
	}
	if err := os.WriteFile(filepath.Join(out, "answer.json"), []byte(answer.String()), 0o644); err != nil {
		fail("%v", err)
	}
}
