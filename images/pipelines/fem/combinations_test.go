package fem

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"testing"
)

// a continuous beam of two spans, 2 × 5 m: the dead load on both, the live load on each span apart and a
// horizontal force
const twoSpans = `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[5,0],[10,0]],"elements":[[0,1],[1,2]],
	"materials":{"m":{"E":2e8}},"sections":{"s":{"A":0.01,"Iz":1e-4}},
	"supports":[{"nodes":0,"fix":"pinned"},{"nodes":[1,2],"fix":["uy"]}],
	"loads":[{"elements":[0,1],"qy":-10,"case":"G"},{"elements":0,"qy":-20,"case":"Q1"},{"elements":1,"qy":-20,"case":"Q2"},
		{"nodes":1,"fx":5,"case":"W"},{"elements":1,"at":0.4,"fy":-7,"case":"Q2"}],
	%s"analysis":{"type":"static"%s}}`

func combos(extra, analysis string) string {
	return strings.Replace(strings.Replace(twoSpans, "%s", extra, 1), "%s", analysis, 1)
}

// only gives the model with a single combination of the factors given.
func only(f map[string]float64) string {
	var parts []string
	for _, k := range stringKeys(f) {
		parts = append(parts, fmt.Sprintf("%q:%g", k, f[k]))
	}
	return combos(`"combinations":[{"name":"X","factors":{`+strings.Join(parts, ",")+`}}],`, "")
}

// Each combination is the sum of its cases times their factors, and the envelope the extremes over them.
func TestCombinationsExplicit(t *testing.T) {
	list := []map[string]float64{{"G": 1.35, "Q1": 1.5}, {"G": 1.35, "Q1": 1.5, "Q2": 1.5}, {"G": 1, "W": 1.5}}
	r := solve(t, combos(`"combinations":[{"name":"A","factors":{"G":1.35,"Q1":1.5}},{"name":"B","factors":{"G":1.35,"Q1":1.5,"Q2":1.5}},
		{"name":"C","factors":{"G":1,"W":1.5}}],`, ""))
	if len(r.Combinations) != 3 || *r.Combination != "A" || r.Combinations[1].Expression != "1.35·G + 1.5·Q1 + 1.5·Q2" {
		t.Fatalf("combinations %+v", r.Combinations)
	}
	// every combination alone, and each case alone: the fields are the sums of those of the cases
	cases := map[string]*Result{}
	for _, c := range []string{"G", "Q1", "Q2", "W"} {
		cases[c] = solve(t, only(map[string]float64{c: 1}))
	}
	var each []*Result
	for _, f := range list {
		x := solve(t, only(f))
		each = append(each, x)
		for n := range 3 {
			sum := 0.0
			for c, v := range f {
				sum += v * cases[c].Nodes["uy"][n]
			}
			near(t, "uy", x.Nodes["uy"][n]+1, sum+1, 1e-12)
		}
		for k := range 2 {
			for i := range x.Elements.Mz[k] {
				sum := 0.0
				for c, v := range f {
					sum += v * cases[c].Elements.Mz[k][i]
				}
				near(t, "Mz", x.Elements.Mz[k][i]+1, sum+1, 1e-12)
			}
		}
	}
	// the result is that of A, and the envelope the extremes of the three
	for n := range 3 {
		near(t, "uy of A", r.Nodes["uy"][n]+1, each[0].Nodes["uy"][n]+1, 1e-12)
	}
	env := r.Envelope
	for k := range 2 {
		for i := range each[0].Elements.Mz[k] {
			lo, hi, loBy, hiBy := math.Inf(1), math.Inf(-1), -1, -1
			for c, x := range each {
				if v := x.Elements.Mz[k][i]; v < lo {
					lo, loBy = v, c
				}
				if v := x.Elements.Mz[k][i]; v > hi {
					hi, hiBy = v, c
				}
			}
			near(t, "Mz min", env.Elements["Mz"].Min[k][i]+1, lo+1, 1e-12)
			near(t, "Mz max", env.Elements["Mz"].Max[k][i]+1, hi+1, 1e-12)
			if math.Abs(lo-hi) > 1e-9 && (env.Elements["Mz"].MinBy[k][i] != loBy || env.Elements["Mz"].MaxBy[k][i] != hiBy) {
				t.Errorf("element %d station %d: by %d %d, want %d %d", k, i, env.Elements["Mz"].MinBy[k][i], env.Elements["Mz"].MaxBy[k][i], loBy, hiBy)
			}
		}
	}
	// over the middle support the hogging moment is greatest with both spans loaded (B)
	last := len(env.Elements["Mz"].Min[0]) - 1
	if env.Elements["Mz"].MinBy[0][last] != 1 {
		t.Errorf("the moment over the support comes from %d", env.Elements["Mz"].MinBy[0][last])
	}
	for _, n := range []string{"0", "1", "2"} {
		var vals []float64
		for _, x := range each {
			vals = append(vals, x.Reactions["fy"][n])
		}
		near(t, "reaction max", env.Reactions["fy"][n].Max, slices.Max(vals), 1e-12)
		near(t, "reaction min", env.Reactions["fy"][n].Min, slices.Min(vals), 1e-12)
	}
	if g := env.Governing["Mz"]; g.Combination != 1 {
		t.Errorf("governing Mz %+v", g)
	}
	// the combination shown
	c := solve(t, combos(`"combinations":[{"name":"A","factors":{"G":1.35,"Q1":1.5}},{"name":"C","factors":{"G":1,"W":1.5}}],`, `,"combination":"C"`))
	near(t, "ux of C", c.Nodes["ux"][1], each[2].Nodes["ux"][1], 1e-12)
	// without combinations each case is one
	alone := solve(t, combos("", ""))
	if len(alone.Combinations) != 4 || alone.Combinations[2].Expression != "1·Q2" {
		t.Fatalf("cases %+v", alone.Combinations)
	}
}

// The combinations of EN 1990 from the kinds of the cases.
func TestCombinationsRules(t *testing.T) {
	kinds := `"loadCases":{"G":{"type":"permanent"},"Q1":{"type":"variable","group":"live"},"Q2":{"type":"variable","group":"live"},
		"W":{"type":"variable","psi0":0.6,"psi1":0.2,"psi2":0}},`
	expr := func(r *Result) []string {
		var out []string
		for _, c := range r.Combinations {
			out = append(out, c.Expression)
		}
		return out
	}
	uls := solve(t, combos(kinds+`"combinations":[{"rule":"ULS"}],`, ""))
	got := expr(uls)
	// permanent unfavourable or favourable × (alone, Q1 leading ± W, Q2 leading ± W, W leading with none, Q1 or Q2)
	if len(got) != 16 {
		t.Fatalf("%d ULS combinations: %q", len(got), got)
	}
	for _, want := range []string{"1.35·G", "1·G", "1.35·G + 1.5·Q1 + 0.9·W", "1·G + 1.5·W", "1.35·G + 1.05·Q2 + 1.5·W", "1.35·G + 1.5·Q2"} {
		if !slices.Contains(got, want) {
			t.Errorf("no %q in %q", want, got)
		}
	}
	for _, c := range got {
		if strings.Contains(c, "Q1") && strings.Contains(c, "Q2") {
			t.Errorf("%q: Q1 and Q2 are of one group", c)
		}
	}
	if uls.Combinations[0].Name != "ULS 1" || uls.Combinations[0].Rule != "ULS" {
		t.Errorf("%+v", uls.Combinations[0])
	}
	sls := expr(solve(t, combos(kinds+`"combinations":[{"rule":"SLS","name":"char"},{"rule":"SLSfrequent"},{"rule":"SLSquasiPermanent"}],`, "")))
	for _, want := range []string{"1·G + 1·Q1 + 0.6·W", "1·G + 0.7·Q2 + 1·W", "1·G + 0.5·Q1", "1·G + 0.3·Q2 + 0.2·W", "1·G + 0.3·Q1"} {
		if !slices.Contains(sls, want) {
			t.Errorf("no %q in %q", want, sls)
		}
	}
	// a rule and a combination given
	both := solve(t, combos(kinds+`"combinations":[{"rule":"SLSquasiPermanent","name":"QP"},{"name":"mine","factors":{"G":1.1}}],`, ""))
	if n := len(both.Combinations); both.Combinations[n-1].Name != "mine" || both.Combinations[0].Name != "QP 1" {
		t.Errorf("%+v", both.Combinations)
	}
}

// Buckling: the lowest factor over the combinations, a fixed load multiplied by its combination's factor; geometry
// nonlinear: each combination its own path.
func TestCombinationsBucklingNonlinear(t *testing.T) {
	column := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,4]],"elements":[[0,1]],
		"materials":{"m":{"E":2e8}},"sections":{"s":{"A":0.01,"Iz":1e-4}},
		"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux"]}],
		"loads":[{"nodes":1,"fy":-100,"case":"G"%s},{"nodes":1,"fy":-200,"case":"Q"}],
		"combinations":[{"name":"light","factors":{"G":1,"Q":0.5}},{"name":"heavy","factors":{"G":1.35,"Q":1.5}}],
		"analysis":{"type":"buckling","frameDivisions":8}}`
	r := solve(t, strings.Replace(column, "%s", "", 1))
	pcr := math.Pi * math.Pi * 2e8 * 1e-4 / 16
	near(t, "heavy", *r.Combinations[1].CriticalFactor, pcr/(1.35*100+1.5*200), 1e-3)
	near(t, "light", *r.Combinations[0].CriticalFactor, pcr/(100+0.5*200), 1e-3)
	if *r.Combination != "heavy" || *r.Summary.CriticalFactor != *r.Combinations[1].CriticalFactor {
		t.Errorf("shown %s, critical %g", *r.Combination, *r.Summary.CriticalFactor)
	}
	// G fixed: (1.35·100) + λ·(1.5·200) = Pcr
	f := solve(t, strings.Replace(column, "%s", `,"fixed":true`, 1))
	near(t, "fixed G", *f.Combinations[1].CriticalFactor, (pcr-135)/300, 1e-3)

	// geometry nonlinear: a cantilever under the combination and under the loads multiplied by hand
	beam := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[3,0]],"elements":[[0,1]],
		"materials":{"m":{"E":2e6}},"sections":{"s":{"A":0.01,"Iz":1e-4}},"supports":[{"nodes":0,"fix":"fixed"}],
		"loads":%s,"analysis":{"type":"static","geometry":"nonlinear","increments":4}}`
	c := solve(t, fmt.Sprintf(beam, `[{"nodes":1,"fy":-4,"case":"G"},{"nodes":1,"fx":-3,"case":"Q"}],
		"combinations":[{"name":"A","factors":{"G":1.35,"Q":1.5}},{"name":"B","factors":{"G":1,"Q":0}}]`))
	d := solve(t, fmt.Sprintf(beam, `[{"nodes":1,"fy":-5.4},{"nodes":1,"fx":-4.5}]`))
	near(t, "nonlinear uy", c.Nodes["uy"][1], d.Nodes["uy"][1], 1e-9)
	if !*c.Combinations[0].Converged || math.Abs(c.Envelope.Nodes["uy"].Min[1]-d.Nodes["uy"][1]) > 1e-9 {
		t.Errorf("%+v", c.Combinations[0])
	}
}

// Shells and the continuum: their envelopes.
func TestCombinationsShells(t *testing.T) {
	r := solve(t, plateStrip(4, 2, 1, 1, `"supports":[{"nodes":`+stripColumn(0, 2)+`,"fix":"fixed"}],
		"loads":[{"elements":"all","qz":-10,"case":"G"},{"nodes":14,"fz":3,"case":"Q"}],
		"combinations":[{"name":"A","factors":{"G":1}},{"name":"B","factors":{"G":1,"Q":1}},{"name":"C","factors":{"G":0.8,"Q":2}}],`))
	e := r.Envelope.Shells["Mx"]
	if e == nil || len(e.Min) != 16 || e.Min[0][0] > e.Max[0][0] || r.Envelope.Shells["vonMisesTop"] == nil {
		t.Fatalf("shell envelope %+v", e)
	}
}

func TestCombinationsErrors(t *testing.T) {
	for _, c := range []struct{ model, want string }{
		{strings.Replace(combos("", ""), `{"nodes":1,"fx":5,"case":"W"}`, `{"nodes":1,"fx":5}`, 1), "has no case"},
		{combos(`"combinations":[{"name":"A","factors":{"G":1,"X":2}}],`, ""), "no load case \"X\""},
		{combos(`"combinations":[{"rule":"ULS"}],`, ""), "has no type"},
		{combos(`"combinations":[{"name":"A","factors":{"G":1}},{"name":"A","factors":{"G":2}}],`, ""), "second combination"},
		{combos(`"combinations":[{"name":"A","factors":{"G":1}}],`, `,"combination":"B"`), "no combination \"B\""},
		{combos(`"combinations":[{"factors":{"G":1}}],`, ""), "name"},
		{strings.Replace(combos("", ""), `"type":"static"`, `"type":"modal"`, 1), "static and buckling"},
		{combos(`"loadCases":{"G":{"type":"permanent","psi0":0.5}},`, ""), "variable"},
	} {
		_, err := SolveJSON(t.Context(), []byte(c.model), Options{})
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
	// too many combinations
	var cases, kinds []string
	for i := range 12 {
		cases = append(cases, fmt.Sprintf(`{"nodes":1,"fx":%d,"case":"Q%d"}`, i+1, i))
		kinds = append(kinds, fmt.Sprintf(`"Q%d":{"type":"variable"}`, i))
	}
	many := strings.Replace(strings.Replace(twoSpans, `{"nodes":1,"fx":5,"case":"W"}`, strings.Join(cases, ","), 1), "%s",
		`"loadCases":{"G":{"type":"permanent"},"W":{"type":"variable"},`+strings.Join(kinds, ",")+`},"combinations":[{"rule":"ULS"}],`, 1)
	many = strings.Replace(many, "%s", "", 1)
	if _, err := SolveJSON(t.Context(), []byte(many), Options{}); err == nil || !strings.Contains(err.Error(), "more than 500") {
		t.Errorf("%v", err)
	}
}

func TestCombinationsViewer(t *testing.T) {
	m, err := ParseJSON([]byte(combos(`"combinations":[{"name":"A","factors":{"G":1.35,"Q1":1.5}},{"name":"C","factors":{"G":1,"W":1.5}}],`, `,"combination":"C"`)))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(t.Context(), m, Options{}, map[string]any{"symbols": true})
	if err != nil {
		t.Fatal(err)
	}
	if x.Result == nil || x.Result.Combination == nil || *x.Result.Combination != "C" {
		t.Fatalf("result %+v", x.Result)
	}
	// the loads drawn are those of C: the horizontal force, 1.5 × 5
	var labels []string
	for _, mesh := range x.Results.MeshResults {
		if mesh.Symbols == "loads" {
			labels = mesh.Labels
		}
	}
	if s := strings.Join(labels, "|"); !strings.Contains(s, "7.5") {
		t.Errorf("load labels %q", s)
	}
}
