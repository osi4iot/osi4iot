package nodes

import (
	"encoding/json"
	"testing"
	"time"
)

func TestFemTemplateDecide(t *testing.T) {
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	st := &femRunnerTemplateState{}
	if d := st.decide("h1", now, true, 5*time.Second); d != femTemplateSend {
		t.Fatalf("first: %s", d)
	}
	if d := st.decide("h1", now.Add(10*time.Second), true, 5*time.Second); d != femTemplateSkip {
		t.Errorf("same values: %s", d)
	}
	if d := st.decide("h2", now.Add(2*time.Second), true, 5*time.Second); d != femTemplateWait || !st.Dirty {
		t.Errorf("within the interval: %s %v", d, st.Dirty)
	}
	if st.due(now.Add(3*time.Second), 5*time.Second) || !st.due(now.Add(5*time.Second), 5*time.Second) {
		t.Errorf("due")
	}
	if d := st.decide("h2", now.Add(6*time.Second), true, 5*time.Second); d != femTemplateSend || st.Dirty || st.LastHash != "h2" {
		t.Errorf("after the interval: %s %+v", d, st)
	}
	// without "only on change", the same values are sent again
	if d := st.decide("h2", now.Add(20*time.Second), false, 0); d != femTemplateSend {
		t.Errorf("not only on change: %s", d)
	}
}

func TestFemRunnerTemplateConfig(t *testing.T) {
	if _, err := parseFemRunnerConfig(map[string]any{"modelSource": "node", "kind": "parametric"}); err == nil {
		t.Error("parametric with the FEM JSON in the node")
	}
	cfg, err := parseFemRunnerConfig(map[string]any{"modelSource": "node", "kind": "solve", "minInterval": 2.5, "femJson": "{}"})
	if err != nil || cfg.MinInterval != 2500*time.Millisecond || !cfg.OnlyOnChange {
		t.Errorf("%+v %v", cfg, err)
	}
	for payload, want := range map[string]string{
		`{"fem_runner_type": "solve"}`: "solve", `{"kind": "reduced"}`: "reduced", `{}`: "viewer",
		`{"kind": "solve", "fem_runner_type": "parametric"}`: "parametric",
	} {
		var p map[string]any
		_ = json.Unmarshal([]byte(payload), &p)
		got, err := (&femRunnerConfig{Kind: "viewer"}).femRunnerType(p)
		if err != nil || got != want {
			t.Errorf("%s: %s %v", payload, got, err)
		}
	}
}
