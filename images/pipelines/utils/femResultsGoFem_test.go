package utils

import (
	"context"
	"encoding/json"
	"math"
	"strings"
	"testing"

	"pipelines/fem"
)

// What go.fem writes with options.superposition is what the results file says (docs/formato_resultados_fem.md,
// section 7): the content is used, and not deduced.
func TestFemResultsOfSuperposition(t *testing.T) {
	m, err := fem.ParseJSON([]byte(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,4],[6,4],[6,0]],"elements":[[0,1],[1,2],[2,3]],
		"materials":{"s":{"E":2.1e11,"rho":7850}},"sections":{"s":{"A":0.01,"Iz":1e-4,"hy":0.3}},"supports":[{"nodes":[0,3],"fix":"fixed"}],
		"loads":[{"elements":"all","gravity":[0,-9.81],"case":"G"},{"elements":1,"qy":-12000,"case":"Q"}],
		"loadCases":{"G":{"type":"permanent"},"Q":{"type":"variable"}},"combinations":[{"rule":"ULS"}]}`))
	if err != nil {
		t.Fatal(err)
	}
	var options any
	if err := json.Unmarshal([]byte(`{"superposition":{"dynamics":[{"name":"quake","analysis":{"type":"transient","method":"modal","modes":3,"dt":0.01,"steps":300,
		"damping":{"ratio":0.05},"base":{"direction":"x","function":"a"}},"functions":{"a":{"type":"harmonic","frequency":2}}}],
		"combinations":[{"name":"seismic","factors":{"G":1,"Q":0.3,"quake":1}}]}}`), &options); err != nil {
		t.Fatal(err)
	}
	x, err := fem.ExportViewer(context.Background(), m, fem.Options{}, options)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(x.Results)
	var results map[string]any
	_ = json.Unmarshal(b, &results)
	_, manifest := convert(t, results, nil)
	if len(manifest.Warnings) != 0 {
		t.Errorf("warnings %v", manifest.Warnings)
	}
	var names []string
	for _, s := range manifest.States {
		names = append(names, s.Name)
	}
	if got := strings.Join(names, " "); got != "G Q mode_1 mode_2 mode_3 quake_residual" {
		t.Errorf("states %s", got)
	}
	if h := manifest.Histories; len(h) != 1 || h[0].Name != "quake" || h[0].Frames != 301 {
		t.Errorf("histories %+v", h)
	}
	if manifest.DefaultCombination != "seismic" || manifest.Combinations[0].Frame == nil || len(manifest.Animation) != 0 {
		t.Errorf("default %q, animation %s", manifest.DefaultCombination, manifest.Animation)
	}
	found := false
	for _, f := range manifest.ResultFields {
		found = found || f.ResultName == "Disp_Magnitude" && f.Derived != nil && f.Location == "nodes"
	}
	if !found {
		t.Errorf("fields %+v", manifest.ResultFields)
	}
	// the colour scale of go.fem is that of the values of the files
	for _, f := range x.Results.Metadata.ResultFields {
		r, ok := manifest.Ranges["seismic"][f.ResultName]
		if size := math.Max(math.Abs(f.MinValue), math.Abs(f.MaxValue)); size > 1e-6 && (!ok || math.Abs(r[0]-f.MinValue) > 0.02*size || math.Abs(r[1]-f.MaxValue) > 0.02*size) {
			t.Errorf("%s: %v, and go.fem gives %g to %g", f.ResultName, r, f.MinValue, f.MaxValue)
		}
	}
	if len(manifest.Ranges["ULS_1"]) == 0 {
		t.Error("no ranges of ULS_1")
	}
}
