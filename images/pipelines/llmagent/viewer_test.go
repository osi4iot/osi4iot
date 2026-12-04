package llmagent

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestViewerContext(t *testing.T) {
	var payload map[string]any
	_ = json.Unmarshal([]byte(`{"viewer": {"sensors": ["Strain gauges", "Wind speed"], "genericObjects": ["Sea", "", "Tower\nbase"],
		"assets": [], "femResults": ["Disp_Z"], "other": ["x"],
		"simulator": [{"field": "windSpeed", "label": "Wind speed", "units": "m/sec", "min": 0, "max": 29, "value": 2},
			{"field": "windDirection", "label": "Wind direction", "units": "degrees", "min": 0, "max": 360, "value": null},
			{"field": "edges", "label": "Edges", "units": "", "options": ["simply supported", "clamped"], "value": "clamped"}]}}`), &payload)
	ctx := ViewerContext(payload["viewer"])
	for _, want := range []string{
		`sensor collections (sensorsVisibilityState): "Strain gauges", "Wind speed"`,
		`generic object collections (genericObjectsVisibilityState): "Sea", "Towerbase"`,
		`FEM results (femSimulationResult): "Disp_Z"`,
		`"windSpeed" (Wind speed, m/sec, 0 to 29, now 2), "windDirection" (Wind direction, degrees, 0 to 360), "edges" (Edges, one of "simply supported", "clamped", now "clamped")`,
		"exact names",
	} {
		if !strings.Contains(ctx, want) {
			t.Errorf("missing %q in %q", want, ctx)
		}
	}
	if strings.Contains(ctx, "asset collections") || strings.Contains(ctx, `"x"`) {
		t.Errorf("empty or unknown lists told: %q", ctx)
	}
	if !strings.HasSuffix(ctx, "]\n\n") {
		t.Errorf("context must end the line: %q", ctx)
	}
	for _, none := range []any{nil, "x", map[string]any{}, map[string]any{"sensors": []any{1, ""}}} {
		if got := ViewerContext(none); got != "" || ViewerHasSimulator(none) {
			t.Errorf("%v: %q", none, got)
		}
	}
	// a change of an input is done with the simulator, not with fem_solver
	if !ViewerHasSimulator(payload["viewer"]) || !strings.Contains(ctx, "is done by sending it") || !strings.Contains(ctx, "not with fem_solver") {
		t.Errorf("the simulator: %q", ctx)
	}
}

// Where the user is: the slides and the frames (the one shown of each), the panels in sight, the simulator and the
// animation of the FEM results
func TestViewerContextWhereTheUserIs(t *testing.T) {
	var viewer any
	_ = json.Unmarshal([]byte(`{"slides":["Viga","Losa \"A\""],"currentSlide":{"position":2,"title":"Losa \"A\""},
"frames":["1 Idea","2 Results"],"currentFrame":{"position":1,"name":"1 Idea"},
"panels":[{"type":"model"},{"type":"chart","title":"Deflection"}],"simulatorRunning":false,
"maximizedPanel":"Deflection","fullscreen":"the slide","timeRange":{"from":"now-6h","to":"now","refresh":"","display":"Last 6 hours"},
"femAnimation":{"kind":"mode","playing":true,"instant":"Mode 1 · 3.21 Hz · 90°","time":0.1,"start":0,"end":0.4,"speed":2,"loop":true}}`), &viewer)
	got := ViewerContext(viewer)
	for _, want := range []string{
		`slides (uiOpts.goTo.slide, by position or title): 1 "Viga", 2 "Losa \"A\""; shown now: 2 "Losa \"A\""`,
		`frames of the slide shown (uiOpts.goTo.frame, by position or name): 1 "1 Idea", 2 "2 Results"; shown now: 1 "1 Idea"`,
		`panels in sight (uiOpts.panel.panel, by position, title or type): 1 model, 2 chart "Deflection"`,
		`panel maximized (full page): "Deflection"`,
		`in full screen: "the slide"`,
		`range of time of the charts (uiOpts.timeRange): from "now-6h" to "now" (Last 6 hours), not refreshed`,
		`simulator (uiOpts.simulator.running): stopped`,
		`animation of the FEM results (uiOpts.femAnimation): a mode, playing at "Mode 1 · 3.21 Hz · 90°", time from 0 to 0.4, speed 2×, in a loop`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in\n%s", want, got)
		}
	}
	// without them, as before
	if got := ViewerContext(map[string]any{"sensors": []any{"S"}}); strings.Contains(got, "slides") || strings.Contains(got, "simulator (") {
		t.Errorf("%s", got)
	}
}
