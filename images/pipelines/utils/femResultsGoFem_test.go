package utils

import (
	"context"
	"encoding/json"
	"math"
	"strings"
	"testing"

	"github.com/osi4iot/fem_go_lib/fem"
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

// A reduced model of go.fem: its fields are states, and its cases, combinations.
func TestFemResultsOfReducedModel(t *testing.T) {
	var cases any
	one := func(p string) string {
		return `{"parameters":{"P":` + p + `},"model":{"problem":"structural","mesh":{"rect":{"lx":1,"ly":0.1,"nx":10,"ny":1,"elemType":"SHELL3D"}},"materials":{"m":{"E":2e9,"nu":0.3}},"sections":{"s":{"t":0.05}},
			"supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"nodes":"right","fz":-` + p + `}],"analysis":{"type":"static","geometry":"nonlinear"}}}`
	}
	if err := json.Unmarshal([]byte("["+one("100")+","+one("300")+","+one("600")+","+one("1000")+"]"), &cases); err != nil {
		t.Fatal(err)
	}
	x, err := fem.ExportReduced(context.Background(), cases, fem.Options{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(x.Results)
	var results map[string]any
	_ = json.Unmarshal(b, &results)
	_, manifest := convert(t, results, nil)
	if len(manifest.Warnings) != 0 || manifest.DefaultCombination != "case_4" || len(manifest.Combinations) != 4 {
		t.Errorf("default %q, %d combinations, warnings %v", manifest.DefaultCombination, len(manifest.Combinations), manifest.Warnings)
	}
	if len(manifest.States) != len(x.ROM.States) || manifest.States[0].Name != "pod_1" || manifest.States[0].Kind != "pod" {
		t.Errorf("states %+v", manifest.States)
	}
	derived, mises := 0, false
	for _, f := range x.Results.Metadata.ResultFields {
		if f.Derived != nil {
			derived++
		}
		mises = mises || f.ResultName == "Shell_Top_Von_Mises" // it is added up as the others
		// that of go.fem is the widest of its cases
		lo, hi := math.Inf(1), math.Inf(-1)
		for _, c := range manifest.Combinations {
			r, ok := manifest.Ranges[c.Name][f.ResultName]
			if !ok {
				t.Fatalf("%s has no range in %s", f.ResultName, c.Name)
			}
			lo, hi = math.Min(lo, r[0]), math.Max(hi, r[1])
		}
		if size := math.Max(math.Abs(f.MinValue), math.Abs(f.MaxValue)); size > 1e-6 && (math.Abs(lo-f.MinValue) > 1e-3*size || math.Abs(hi-f.MaxValue) > 1e-3*size) {
			t.Errorf("%s: %g to %g, and go.fem gives %g to %g", f.ResultName, lo, hi, f.MinValue, f.MaxValue)
		}
	}
	// the size of the displacement and the principal forces and moments
	if derived != 5 || !mises {
		t.Errorf("%d derived results, Shell_Top_Von_Mises %v", derived, mises)
	}
}

// The response spectrum and the envelope of go.fem, as the files have them.
func TestFemResultsOfSpectrum(t *testing.T) {
	for _, show := range []string{"seismic", "envelope"} {
		m, err := fem.ParseJSON([]byte(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,4],[6,4],[6,0]],"elements":[[0,1],[1,2],[2,3]],
			"materials":{"s":{"E":2.1e11,"rho":7850}},"sections":{"s":{"A":0.01,"Iz":1e-4,"hy":0.3}},"supports":[{"nodes":[0,3],"fix":"fixed"}],
			"loads":[{"elements":"all","gravity":[0,-9.81],"case":"G"},{"elements":1,"qy":-12000,"case":"Q"}],
			"loadCases":{"G":{"type":"permanent"},"Q":{"type":"variable"}},"combinations":[{"rule":"ULS"}]}`))
		if err != nil {
			t.Fatal(err)
		}
		var options any
		if err := json.Unmarshal([]byte(`{"superposition":{"dynamics":[{"name":"EC8","analysis":{"type":"spectrum","modes":4,"directions":{"x":1,"y":0.5},"directionCombination":"30%",
			"spectrum":{"ec8":{"ag":2,"ground":"B"}}}}],"envelope":true,"show":"`+show+`",
			"combinations":[{"name":"seismic","factors":{"G":1,"Q":0.3,"EC8":1}}]}}`), &options); err != nil {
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
		if len(manifest.Warnings) != 0 || manifest.DefaultCombination != show {
			t.Errorf("default %q, warnings %v", manifest.DefaultCombination, manifest.Warnings)
		}
		if s := manifest.Spectra; len(s) != 1 || s[0].DirectionRule != "30%" || len(s[0].States) != 4 {
			t.Errorf("spectra %+v", s)
		}
		if s := manifest.Sequences; len(s) != 1 || s[0].Axis != "envelope" || s[0].First != 0 || s[0].Last != 1 || s[0].Superposable {
			t.Errorf("sequences %+v", s)
		}
		// the ranges are those of go.fem, which calculates them apart
		for _, f := range x.Results.Metadata.ResultFields {
			if f.Derived != nil {
				if _, ok := manifest.Ranges["seismic"][f.ResultName]; ok {
					t.Errorf("%s has a range with a spectrum", f.ResultName)
				}
				continue
			}
			r, ok := manifest.Ranges["seismic"][f.ResultName]
			if show == "envelope" { // that of its steps: the widest of the combinations
				r, ok = [2]float64{math.Inf(1), math.Inf(-1)}, true
				for _, of := range manifest.Ranges {
					if e, has := of[f.ResultName]; has {
						r = [2]float64{math.Min(r[0], e[0]), math.Max(r[1], e[1])}
					}
				}
			}
			if size := math.Max(math.Abs(f.MinValue), math.Abs(f.MaxValue)); size > 1e-6 && (!ok || math.Abs(r[0]-f.MinValue) > 1e-4*size || math.Abs(r[1]-f.MaxValue) > 1e-4*size) {
				t.Errorf("%s: %v, and go.fem gives %g to %g", f.ResultName, r, f.MinValue, f.MaxValue)
			}
		}
	}
}

// What a spectrum needs to be used
func TestFemSpectrumCheck(t *testing.T) {
	for change, want := range map[string]string{
		``: "",
		`"rule":"matrix","matrix":[[1,0.5],[0.5,1]]`: "",
		`"rule":"matrix","matrix":[[1,0.5],[0.4,1]]`: "symmetric",
		`"rule":"matrix"`:       "2 rows",
		`"rule":"ABS"`:          "no rule",
		`"damping":0`:           "damping",
		`"states":[1,3]`:        "frequency",
		`"directions":[]`:       "no directions",
		`"directionRule":"40%"`: "no directionRule",
		`"directions":[{"name":"x","factor":1,"peaks":[1]}]`: "1 peaks",
	} {
		spectrum := map[string]any{"name": "E", "states": []int{1, 2}, "rule": "CQC", "damping": 0.05, "directions": []any{map[string]any{"name": "x", "factor": 1, "peaks": []int{1, 2}}}}
		if err := json.Unmarshal([]byte("{"+change+"}"), &spectrum); err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(map[string]any{"states": []any{map[string]any{"id": 1, "name": "m1", "frequency": 2}, map[string]any{"id": 2, "name": "m2", "frequency": 2.2}, map[string]any{"id": 3, "name": "G"}},
			"spectra": []any{spectrum}, "combinations": []any{map[string]any{"name": "both", "factors": map[string]int{"G": 1, "E": -2}}}})
		var c FemContent
		if err := json.Unmarshal(b, &c); err != nil {
			t.Fatal(err)
		}
		err := c.Check()
		if want == "" && err != nil || want != "" && (err == nil || !strings.Contains(err.Error(), want)) {
			t.Errorf("%s: %v, want %q", change, err, want)
		}
	}
}

type oneValue []float32 // of each state

func (v oneValue) State(_ string, id int) ([]float32, error) { return v[id-1 : id], nil }
func (v oneValue) Step(string, int) ([]float32, error)       { return nil, nil }

// The same numbers as the viewer (femContent.test.ts). √(p₁² + p₂² + 2ρp₁p₂) in each direction, with p·φ = (4.5, 5) and
// half of (1.5, 10), and ρ = 0.52322 for frequencies of 2 and 2.2 Hz and a damping of 5 %.
func TestFemSpectrumValues(t *testing.T) {
	rho := femCQC(2, 2.2, 0.05)
	of := func(rho, a, b float64) float64 { return math.Sqrt(a*a + b*b + 2*rho*a*b) }
	for _, c := range []struct {
		rule, directions string
		rho              float64
	}{{"CQC", "", rho}, {"CQC", "30%", rho}, {"SRSS", "", 0}, {"matrix", "", 0.5}} {
		content := FemContent{States: []FemState{{ID: 1, Name: "a", Frequency: 2}, {ID: 2, Name: "b", Frequency: 2.2}},
			Spectra: []FemSpectrum{{Name: "E", States: []int{1, 2}, Rule: c.rule, Damping: 0.05, Matrix: [][]float64{{1, 0.5}, {0.5, 1}}, DirectionRule: c.directions,
				Directions: []FemSpectrumDirection{{"x", 1, []float64{3, 2}}, {"y", 0.5, []float64{1, 4}}}}}}
		b, err := content.Combination("E")
		if err != nil {
			t.Fatal(err)
		}
		mix, err := content.Mix(b, nil, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		x, y := of(c.rho, 4.5, 5), of(c.rho, 0.75, 5)
		want := math.Hypot(x, y)
		if c.directions == "30%" {
			want = math.Max(x+0.3*y, y+0.3*x)
		}
		got, err := mix.Evaluate(FemResult{Name: "r"}, 1, oneValue{1.5, 2.5})
		if err != nil || math.Abs(got[0]-want) > 1e-9 {
			t.Errorf("%s %s: %v (%v), want %g", c.rule, c.directions, got, err, want)
		}
		t.Logf("%s %s: %.5f", c.rule, c.directions, got[0])
	}
}
