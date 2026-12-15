// The table of the example slide, calculated as the assistant would (fem_solver__from_scene, then fem_solver__solve and
// its model shown over the scene): with the platform's go.fem (only read: ../../../images/pipelines).
//
//	go run . <scene.glb> <out dir>
//
// Writes model.glb and results.json (the FEM model "fem" of the slide, as the platform saves it, with the model kept
// in the results so that the chat can ask about it: model_id "shown"), model.json and report.json.
package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/osi4iot/fem_go_lib/fem"
)

func fail(format string, a ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", a...)
	os.Exit(1)
}

func main() {
	if len(os.Args) != 3 {
		fail("go run . <scene.glb> <out dir>")
	}
	glb, err := os.ReadFile(os.Args[1])
	if err != nil {
		fail("%v", err)
	}
	// the scene as it is: the box is left out by its fem_role (ignore), the granite base is a rigid block
	scene, err := fem.FromScene(glb, fem.SceneOptions{})
	if err != nil {
		fail("FromScene: %v", err)
	}
	if len(scene.Report.Missing) > 0 {
		fail("missing: %v", scene.Report.Missing)
	}
	// as the agent writes it: the legs fixed to the floor, the weight of everything and 2 kN/m² on the top
	model := map[string]any{}
	for k, v := range scene.Model {
		model[k] = v
	}
	model["supports"] = []any{map[string]any{"nodes": "base", "fix": "fixed"}}
	model["loads"] = []any{
		map[string]any{"gravity": []float64{0, 0, -9.81}},
		map[string]any{"elements": "Top", "p": -2000},
	}
	data, err := json.Marshal(model)
	if err != nil {
		fail("%v", err)
	}
	var raw map[string]any
	if err := json.Unmarshal(data, &raw); err != nil {
		fail("%v", err)
	}
	m, err := fem.Parse(raw)
	if err != nil {
		fail("Parse: %v", err)
	}
	x, err := fem.ExportViewer(context.Background(), m, fem.Options{}, nil)
	if err != nil {
		fail("ExportViewer: %v", err)
	}
	x.Results.Metadata.Model = fem.ShownModel(raw)
	out := os.Args[2]
	_ = os.MkdirAll(out, 0o755)
	g, err := base64.StdEncoding.DecodeString(x.GLB)
	if err != nil {
		fail("glb: %v", err)
	}
	results, err := json.Marshal(x.Results)
	if err != nil {
		fail("results: %v", err)
	}
	report, _ := json.MarshalIndent(scene.Report, "", "  ")
	summary, _ := json.MarshalIndent(x.Result.Summary, "", "  ")
	for name, b := range map[string][]byte{"model.glb": g, "results.json": results, "model.json": data,
		"report.json": report, "summary.json": summary} {
		if err := os.WriteFile(filepath.Join(out, name), b, 0o644); err != nil {
			fail("%v", err)
		}
	}
	fields := []string{}
	for _, f := range x.Results.Metadata.ResultFields {
		fields = append(fields, fmt.Sprintf("%s [%.4g, %.4g] %s", f.ResultName, f.MinValue, f.MaxValue, f.Units))
	}
	b, _ := json.MarshalIndent(fields, "", "  ")
	fmt.Printf("nodes %d, elements %d\n%s\n", scene.Report.Nodes, scene.Report.Elements, b)
}
