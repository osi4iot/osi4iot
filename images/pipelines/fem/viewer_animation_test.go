package fem

import (
	"context"
	"fmt"
	"math"
	"strings"
	"testing"
)

func TestViewerAnimationThermal(t *testing.T) {
	model := heatBar("BAR02", 10, `"temperatures":[{"nodes":{"x":0},"T":0},{"nodes":{"x":1},"T":0}],
	"analysis":{"type":"thermalTransient","dt":0.01,"steps":50,"theta":0.5,"T0":1},"output":{"history":[{"nodes":5,"fields":["T"]}]}`)
	f := view(t, model, `{"animation":{"frames":11,"duration":5}}`)
	a := f.Results.Metadata.Animation
	if a == nil || a.Kind != "transient" || len(a.Frames) != 11 || len(a.Times) != 11 || a.Duration != 5 || !a.Loop {
		t.Fatalf("animation %+v", a)
	}
	near(t, "first", a.Times[0], 0, 1e-12)
	near(t, "last", a.Times[10], 0.5, 1e-9)
	// Each frame is the temperature of its instant: that of the middle node follows its history.
	history := f.Result.History[0]
	checked := 0
	for i, frame := range a.Frames {
		step := int(math.Round(a.Times[i] / 0.01))
		for v := range f.pos[0] {
			if was, _ := f.deformed(0, v, nil); math.Abs(was[0]-0.5) < 1e-9 {
				near(t, fmt.Sprintf("T at %g", a.Times[i]), f.field(0, v, "Temperature", frame), history.Values[step][0], 1e-6)
				checked++
			}
		}
	}
	if checked < 11 {
		t.Errorf("%d temperatures checked", checked)
	}
	// The legend covers the whole animation: from 0 to the initial 1.
	for _, fd := range f.Results.Metadata.ResultFields {
		if fd.ResultName == "Temperature" {
			near(t, "max", fd.MaxValue, 1, 1e-9)
			near(t, "min", fd.MinValue, 0, 1e-9)
		}
	}
	// What is shown before playing: the last instant.
	near(t, "shown", f.Results.MeshResults[0].ResultFields["Temperature"].DefaultModalValues[10], 1, 0)
}

func TestViewerAnimationDynamics(t *testing.T) {
	checked := 0
	// A mode that vibrates over a period.
	f := view(t, dynBeam(clamped, `[]`, `{"type":"modal","modes":3,"frameDivisions":8}`, ""), `{"animation":{"mode":2,"frames":20}}`)
	a := f.Results.Metadata.Animation
	if a == nil || a.Kind != "mode" || a.Mode != 2 || len(a.Frames) != 21 || !a.Loop || a.Duration != 2 {
		t.Fatalf("animation %+v", a)
	}
	w := f.Result.Modes[1].Omega
	near(t, "frequency", a.Frequency, w/(2*math.Pi), 1e-9)
	near(t, "period", a.Times[20], 2*math.Pi/w, 1e-9)
	near(t, "quarter", a.Frames[5][1], f.Results.MeshResults[0].ResultFields["Disp_X"].DefaultModalValues[1], 1e-6)
	near(t, "other modes", a.Frames[5][0]+a.Frames[5][2], 0, 0)
	near(t, "start", a.Frames[0][1], 0, 0)

	// A transient by modal superposition: its modal coordinates.
	model := dynBeam(clamped, `[{"nodes":1,"fy":-30,"function":"f"}]`, `{"type":"transient","dt":0.05,"steps":60,"method":"modal","modes":4}`,
		`,"functions":{"f":{"type":"step"}}`)
	f = view(t, model, `{"animation":true}`)
	a = f.Results.Metadata.Animation
	if a == nil || a.Kind != "transient" || len(a.Frames) != 61 || a.Duration != 8 {
		t.Fatalf("animation %+v", a)
	}
	for i := range a.Frames {
		for k, q := range a.Frames[i] {
			near(t, "coordinate", q, f.Result.ModalCoords[i][k]*f.Results.Metadata.ModeScales[k], 1e-5*(1+math.Abs(q)))
		}
	}

	// A direct transient: the fields at the instants.
	model = dynBeam(clamped, `[{"elements":0,"qy":-10,"function":"f"}]`, `{"type":"transient","dt":0.05,"steps":40}`,
		`,"functions":{"f":{"type":"ramp","t1":2}},"output":{"history":[{"elements":0,"at":0,"fields":["Mz"]}]}`)
	f = view(t, model, `{"animation":{"frames":5}}`)
	a = f.Results.Metadata.Animation
	if a == nil || len(a.Frames) != 5 || len(f.Results.Metadata.ModeScales) != 5 {
		t.Fatalf("animation %+v", a)
	}
	for i, frame := range a.Frames {
		step := int(math.Round(a.Times[i] / 0.05))
		for v := range f.pos[0] {
			if math.Abs(f.pos[0][v][0]) < 1e-5 {
				near(t, "M", f.field(0, v, "Bending_Moment_Z", frame), f.Result.History[0].Values[step][0], 1e-5)
				checked++
			}
		}
	}
	if checked < 5 {
		t.Errorf("%d moments checked", checked)
	}
}

func TestViewerAnimationErrors(t *testing.T) {
	static := beam(clamped, `[{"nodes":1,"fy":-3}]`, "")
	direct := dynBeam(clamped, `[{"nodes":1,"fy":-30,"function":"f"}]`, `{"type":"transient","dt":0.05,"steps":40}`, `,"functions":{"f":{"type":"step"}}`)
	for _, c := range []struct{ model, options, want string }{
		{static, `{"animation":true}`, "options.animation"},
		{static, `{"animation":"yes"}`, "options.animation"},
		{direct, `{"animation":{"frames":101}}`, "options.animation.frames"},
		{direct, `{"animation":true,"time":0.5}`, "options.time"},
		{dynBeam(clamped, `[]`, `{"type":"modal","modes":2}`, ""), `{"animation":{"mode":5}}`, "options.animation.mode"},
	} {
		m, err := ParseJSON([]byte(c.model))
		if err != nil {
			t.Fatal(err)
		}
		o, _ := decodeJSON([]byte(c.options))
		_, err = ExportViewer(context.Background(), m, Options{}, o)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v", c.options, err)
		}
	}
	// Without the option there is no animation.
	if f := view(t, direct, `{}`); f.Results.Metadata.Animation != nil {
		t.Error("an animation without asking for it")
	}
}
