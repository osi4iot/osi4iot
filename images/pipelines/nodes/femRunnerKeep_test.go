package nodes

import (
	"testing"
)

func TestFemRunnerKeepModel(t *testing.T) {
	cfg, err := parseFemRunnerConfig(map[string]any{"keepModel": " frame "})
	if err != nil || cfg.KeepModel != "frame" {
		t.Fatalf("%v %v", cfg, err)
	}
	model := map[string]any{"problem": "structural", "parameters": map[string]any{"q": map[string]any{"default": 1.0}}}
	body, err := cfg.femJobBody(map[string]any{"model": model, "parameters": map[string]any{"q": 2.0}}, "t", "n")
	if err != nil || body["keepModel"] != "frame" || body["parameters"].(map[string]any)["q"] != 2.0 {
		t.Fatalf("%v %v", body, err)
	}
	// a message with parameters for something else, and a study: each of its points has a model of its own
	body, err = cfg.femJobBody(map[string]any{"model": map[string]any{"problem": "structural"}, "parameters": 3.0}, "t", "n")
	if err != nil || body["parameters"] != nil || body["keepModel"] != "frame" {
		t.Fatalf("%v %v", body, err)
	}
	body, err = cfg.femJobBody(map[string]any{"fem_runner_type": "parametric", "study": map[string]any{}, "points": []any{1.0}}, "t", "n")
	if err != nil || body["keepModel"] != nil {
		t.Fatalf("%v %v", body, err)
	}
	if got := cfg.modelOf(femJobAnswer{FemModelVersion: 3}) + "," + cfg.modelOf(femJobAnswer{}); got != "frame," {
		t.Errorf("the model of the job: %q", got)
	}
	if _, err := parseFemRunnerConfig(map[string]any{"keepModel": "a b"}); err == nil {
		t.Error("a name that is not valid")
	}
	cfg, err = parseFemRunnerConfig(map[string]any{"keepModel": "frame", "modelSource": "twin", "twinModel": "tower"})
	if err != nil || cfg.KeepModel != "" || cfg.modelOf(femJobAnswer{FemModelVersion: 1}) != "tower" {
		t.Errorf("a model of the twin is not kept again: %v %v", cfg, err)
	}
}
