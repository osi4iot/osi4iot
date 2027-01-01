package nodes

import (
	"strings"
	"testing"
)

func TestFemRunnerConfig(t *testing.T) {
	cfg, err := parseFemRunnerConfig(map[string]any{})
	if err != nil || cfg.Kind != "viewer" || cfg.OnNew != femRunnerOnNewCancel || cfg.Progress {
		t.Fatalf("defaults %+v %v", cfg, err)
	}
	for _, bad := range []map[string]any{
		{"kind": "transient"},
		{"onNew": "drop"},
		{"maxSeconds": -1},
		{"fem": "beam"},
	} {
		if _, err := parseFemRunnerConfig(bad); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
}

func TestFemJobBody(t *testing.T) {
	cfg := &femRunnerConfig{Kind: "viewer", Slide: "s1", Fem: "beam", MaxSeconds: 600, OnNew: femRunnerOnNewQueue}
	model := map[string]any{"nodes": []any{}}
	body, err := cfg.femJobBody(map[string]any{"model": model, "viewer": map[string]any{"deformed": true}}, "7", "n1")
	if err != nil {
		t.Fatal(err)
	}
	if body["kind"] != "viewer" || body["slide"] != "s1" || body["fem"] != "beam" || body["maxSeconds"] != 600 ||
		body["digitalTwinId"] != "7" || body["nodeUid"] != "n1" || body["source"] != "pipeline" || body["viewer"] == nil {
		t.Errorf("viewer body %v", body)
	}
	// solve: numbers, never to a slide
	body, err = cfg.femJobBody(map[string]any{"kind": "solve", "model": model, "viewer": map[string]any{}}, "7", "n1")
	if err != nil || body["slide"] != nil || body["viewer"] != nil {
		t.Errorf("solve body %v %v", body, err)
	}
	body, err = cfg.femJobBody(map[string]any{"kind": "parametric", "study": map[string]any{}, "points": []any{map[string]any{}}}, "7", "n1")
	if err != nil || body["points"] == nil || body["model"] != nil {
		t.Errorf("parametric body %v %v", body, err)
	}
	for _, bad := range []map[string]any{
		{},
		{"kind": "parametric", "study": map[string]any{}, "points": []any{}},
		{"kind": "reduced", "cases": []any{map[string]any{}}},
		{"kind": "other", "model": model},
	} {
		if _, err := cfg.femJobBody(bad, "7", "n1"); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
}

func TestJsonPayload(t *testing.T) {
	type point struct {
		Label string `json:"label"`
	}
	p, err := jsonPayload(map[string]any{"kind": "parametric", "points": []point{{"a"}, {"b"}}})
	if err != nil {
		t.Fatal(err)
	}
	points, ok := p["points"].([]any)
	if !ok || len(points) != 2 || points[1].(map[string]any)["label"] != "b" {
		t.Errorf("points %#v", p["points"])
	}
}

func TestFemRunnerPayloads(t *testing.T) {
	ok := acceptedPayload(201, []byte(`{"id":"fj_abcdefgh","kind":"viewer","state":"queued"}`))
	if ok["accepted"] != true || ok["jobId"] != "fj_abcdefgh" {
		t.Errorf("accepted %v", ok)
	}
	refused := acceptedPayload(429, []byte(`{"message":"The organization has used 10 of its 10 CPU seconds","status":429}`))
	if refused["accepted"] != false || !strings.Contains(refused["error"].(string), "CPU seconds") || refused["status"] != 429 {
		t.Errorf("refused %v", refused)
	}
	job := &femRunnerJob{JobId: "fj_abcdefgh", Kind: "parametric"}
	if p := progressPayload(job, femJobEvent{State: "progress", Warnings: []string{"the mesh reached the most cells"}}); len(p["warnings"].([]string)) != 1 {
		t.Errorf("the warnings of a job that goes on: %v", p)
	}
	p := progressPayload(job, femJobEvent{State: "progress", Done: 3, Total: 8, Log: "point 3"})
	if p["done"] != 3 || p["total"] != 8 || p["log"] != "point 3" {
		t.Errorf("progress %v", p)
	}
	end := endPayload(job, femJobAnswer{State: "failed", Error: "singular", Slide: "s1", Fem: "fem"}, nil)
	if end["state"] != "failed" || end["error"] != "singular" || end["slide"] != "s1" || end["result"] != nil {
		t.Errorf("end %v", end)
	}
	saved := endPayload(job, femJobAnswer{State: "done", Slide: "s1", Fem: "fem", SavedToSlide: true}, nil)
	if saved["savedToSlide"] != true || saved["saveError"] != nil {
		t.Errorf("saved %v", saved)
	}
	for _, c := range []struct {
		a    femJobAnswer
		want bool
	}{
		{femJobAnswer{State: "running", Slide: "s1"}, false},
		{femJobAnswer{State: "done"}, true},
		{femJobAnswer{State: "done", Slide: "s1"}, false},
		{femJobAnswer{State: "done", Slide: "s1", SavedToSlide: true}, true},
		{femJobAnswer{State: "done", Slide: "s1", SaveError: "too large"}, true},
		{femJobAnswer{State: "failed", Slide: "s1"}, true},
	} {
		if c.a.settled() != c.want {
			t.Errorf("settled %+v = %v", c.a, !c.want)
		}
	}
	if f := resultFile("solve", "done", []string{"result.json"}); f != "result.json" {
		t.Errorf("solve result %q", f)
	}
	if f := resultFile("reduced", "done", []string{"model.glb", "rom.json"}); f != "rom.json" {
		t.Errorf("reduced result %q", f)
	}
	if f := resultFile("solve", "failed", []string{"result.json"}); f != "" {
		t.Errorf("failed result %q", f)
	}
	if f := resultFile("viewer", "done", []string{"result.json"}); f != "" {
		t.Errorf("viewer result %q", f)
	}
}

func TestFemRunnerTwinModel(t *testing.T) {
	settings := map[string]any{"modelSource": "twin", "twinModel": "nave", "twinVersion": 3.0,
		"twinParameters": map[string]any{"wind": "{{dev2pdb_1.speed|0}}", "snow": " ", "load": "[10, 20]", "k": 5.0}}
	cfg, err := parseFemRunnerConfig(settings)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.OnlyOnChange || cfg.TwinValues != `{"k": 5, "load": [10, 20], "wind": {{dev2pdb_1.speed|0}}}` {
		t.Errorf("config %+v", cfg)
	}
	payload, err := cfg.twinPayload(map[string]any{"wind": 1.0, "k": 5.0}, map[string]any{"parameters": map[string]any{"wind": 7.0}})
	if err != nil {
		t.Fatal(err)
	}
	body, err := cfg.femJobBody(payload, "7", "n1")
	if err != nil {
		t.Fatal(err)
	}
	model, _ := body["femModel"].(map[string]any)
	values, _ := body["parameters"].(map[string]any)
	if model["name"] != "nave" || model["version"] != 3 || values["wind"] != 7.0 || values["k"] != 5.0 || body["model"] != nil {
		t.Errorf("body %v", body)
	}
	if _, err := cfg.twinPayload(nil, map[string]any{"parameters": 3}); err == nil {
		t.Error("parameters that are not an object accepted")
	}
	end := endPayload(&femRunnerJob{JobId: "fj_1", Model: "nave"}, femJobAnswer{State: "done", FemModelVersion: 3, Parameters: map[string]any{"wind": 7.0}}, nil)
	if run, _ := end["run"].(map[string]any); run["model"] != "nave" || run["version"] != 3 {
		t.Errorf("end %v", end)
	}
	for _, bad := range []map[string]any{
		{"modelSource": "twin"},
		{"modelSource": "twin", "twinModel": "nave", "kind": "parametric"},
		{"modelSource": "twin", "twinModel": "nave", "twinVersion": -1.0},
		{"modelSource": "twin", "twinModel": "nave", "twinParameters": "x"},
	} {
		if _, err := parseFemRunnerConfig(bad); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
}
