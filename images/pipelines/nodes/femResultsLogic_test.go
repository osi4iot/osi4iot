package nodes

import (
	"context"
	"encoding/json"
	"math"
	"strings"
	"testing"

	"github.com/osi4iot/fem_go_lib/fem"
)

// a cantilever of 2 m, with 2000 N at its tip
const resultsBeam = `{"problem": "structural", "elemType": "FRAME3D", "nodes": [[0,0,0],[2,0,0]], "elements": [[0,1]],
  "materials": {"steel": {"E": 210e9, "nu": 0.3, "rho": 7850}}, "sections": {"s": {"A": 1e-2, "Iy": 1e-5, "Iz": 1e-5, "J": 1e-5}},
  "properties": [{"elements": "all", "material": "steel", "section": "s"}], "groups": {"foot": {"nodes": [0]}, "tip": {"nodes": [1]}},
  "supports": [{"nodes": "foot", "fix": "fixed"}], `

func resultsReport(t *testing.T, more string) *fem.Report {
	t.Helper()
	var model any
	if err := json.Unmarshal([]byte(resultsBeam+more), &model); err != nil {
		t.Fatal(err)
	}
	m, err := fem.Parse(model)
	if err != nil {
		t.Fatal(err)
	}
	r, err := fem.Solve(context.Background(), m, fem.Options{})
	if err != nil {
		t.Fatal(err)
	}
	data, err := json.Marshal(m.Report(r)) // as it is kept in the bucket
	var out fem.Report
	if err != nil || json.Unmarshal(data, &out) != nil {
		t.Fatal(err)
	}
	return &out
}

func resultsConfig(t *testing.T, values ...any) *femResultsConfig {
	t.Helper()
	cfg, err := parseFemResultsConfig(map[string]any{"values": values})
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func TestFemResultsValues(t *testing.T) {
	r := resultsReport(t, `"loads": [{"nodes": "tip", "fz": -2000}]}`)
	uz := 2000 * 8 / (3 * 210e9 * 1e-5) * 1000 // mm
	cfg := resultsConfig(t,
		map[string]any{"name": "arrow", "field": "Disp_Z", "group": "tip", "statistic": "abs", "scale": "1e3", "check": "<", "limit": 2.0},
		map[string]any{"name": "foot", "field": "reaction fz", "group": "foot", "check": ">=", "limit": "1999"},
		map[string]any{"name": "down", "field": "uz", "statistic": "min"})
	out, ok, err := cfg.payload(r)
	if err != nil {
		t.Fatal(err)
	}
	values := out["values"].(map[string]any)
	if math.Abs(values["arrow"].(float64)-uz) > 1e-6 || math.Abs(values["foot"].(float64)-2000) > 1e-6 || math.Abs(values["down"].(float64)*1000+uz) > 1e-6 {
		t.Errorf("values %v, the arrow is %g", values, uz)
	}
	checks := out["checks"].([]any)
	if ok || out["ok"] != false || checks[0].(map[string]any)["ok"] != false || checks[1].(map[string]any)["ok"] != true {
		t.Errorf("an arrow of %g mm is not less than 2: %v", uz, checks)
	}
	if at := out["where"].(map[string]any)["arrow"].(map[string]any); at["node"] != 1.0 || at["value"] != nil {
		t.Errorf("where %v", at)
	}
	for _, bad := range []map[string]any{{"name": "a", "field": "uz", "group": "head"}, {"name": "a", "field": "vonMises"}, {"name": "a", "field": "uz", "statistic": "series"}} {
		if _, _, err := resultsConfig(t, bad).payload(r); err == nil {
			t.Errorf("%v accepted", bad)
		} else if bad["group"] != nil && !strings.Contains(err.Error(), "foot, tip") {
			t.Errorf("the message says the groups there are: %v", err)
		}
	}
	if out, ok, err := (&femResultsConfig{}).payload(r); err != nil || !ok || out["groups"].(map[string]any)["tip"] == nil {
		t.Errorf("without values, the whole report: %v %v", out, err)
	}
}

func TestFemResultsSeries(t *testing.T) {
	r := resultsReport(t, `"loads": [{"nodes": "tip", "fz": -2000, "function": "step"}], "functions": {"step": {"type": "table", "t": [0, 1], "v": [1, 1]}},
  "analysis": {"type": "transient", "method": "direct", "dt": 0.001, "steps": 30}, "output": {"history": [{"nodes": "tip", "fields": ["uz"]}]}}`)
	out, ok, err := resultsConfig(t, map[string]any{"name": "tip", "field": "uz", "group": "tip", "statistic": "series", "scale": 1000.0}).payload(r)
	if err != nil || !ok {
		t.Fatal(err)
	}
	series := out["series"].(map[string]any)
	if list := series["tip"].([]float64); len(list) != 31 || len(series["time"].([]float64)) != 31 || list[5] >= 0 {
		t.Errorf("series %v", series)
	}
	// what a Rainflow node reads of it
	rain := &rainflowConfig{Field: "payload.series.tip", Scale: 1}
	if got := rain.samples("t", out); len(got) != 31 {
		t.Errorf("rainflow reads %d samples", len(got))
	}
}

func TestFemResultsStudy(t *testing.T) {
	point := func(v float64) fem.ReportPoint {
		x := fem.ReportValue{Value: v}
		return fem.ReportPoint{Parameters: map[string]float64{"wind": v}, Fields: map[string]fem.ReportRange{"shell vonMises": {Min: x, Max: x}}}
	}
	r := &fem.Report{Fields: map[string]fem.ReportRange{"shell vonMises": {Max: fem.ReportValue{Value: 3}}},
		Points: []fem.ReportPoint{point(1), {Problem: "did not converge"}, point(3)}}
	out, _, err := resultsConfig(t, map[string]any{"name": "stress", "field": "von Mises"}).payload(r)
	if err != nil {
		t.Fatal(err)
	}
	points := out["points"].([]any)
	if out["values"].(map[string]any)["stress"] != 3.0 || points[0].(map[string]any)["values"].(map[string]any)["stress"] != 1.0 || points[1].(map[string]any)["problem"] == nil {
		t.Errorf("%v", out)
	}
}

func TestFemResultsConfig(t *testing.T) {
	value := func(more ...any) map[string]any {
		v := map[string]any{"name": "a", "field": "uz"}
		for i := 0; i < len(more); i += 2 {
			v[more[i].(string)] = more[i+1]
		}
		return map[string]any{"values": []any{v}}
	}
	for _, bad := range []map[string]any{{"source": "other"}, {"source": "model"}, {"source": "model", "model": "../x"}, value("name", ""), value("name", "a.b"),
		value("field", ""), value("statistic", "mean"), value("scale", 0.0), value("check", "<"), value("check", "=", "limit", 1.0),
		value("check", "<", "limit", 1.0, "statistic", "series"), {"values": []any{value()["values"].([]any)[0], value()["values"].([]any)[0]}}} {
		if _, err := parseFemResultsConfig(bad); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
	if _, err := parseFemResultsConfig(map[string]any{"source": "model", "model": "tower"}); err != nil {
		t.Error(err)
	}
	for _, c := range []struct {
		payload map[string]any
		id      string
		skip    bool
		fails   bool
	}{
		{map[string]any{"jobId": "fj_12345678", "state": "done"}, "fj_12345678", false, false},
		{map[string]any{"jobId": "fj_12345678", "state": "failed"}, "", true, false},
		{map[string]any{"jobId": "fj_12345678", "accepted": true}, "", true, false},
		{map[string]any{"jobId": "../../org_2"}, "", false, true},
		{map[string]any{}, "", false, true},
	} {
		id, skip, err := femJobOfMessage(c.payload)
		if id != c.id || (skip != "") != c.skip || (err != nil) != c.fails {
			t.Errorf("%v: %q %q %v", c.payload, id, skip, err)
		}
	}
	// a model of the twin is calculated one at a time, unless the settings say it
	twin := map[string]any{"modelSource": "twin", "twinModel": "tower"}
	if cfg, err := parseFemRunnerConfig(twin); err != nil || cfg.OnNew != femRunnerOnNewSkip {
		t.Errorf("%+v %v", cfg, err)
	}
}
