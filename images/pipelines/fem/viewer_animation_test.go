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
}

// Results with steps are animated without being asked, with the frames that fit in a message; not with animation
// false, nor at an instant (time), nor those of a single state (the viewer scales them).
func TestViewerAnimationByDefault(t *testing.T) {
	direct := dynBeam(clamped, `[{"nodes":1,"fy":-30,"function":"f"}]`, `{"type":"transient","dt":0.05,"steps":40}`, `,"functions":{"f":{"type":"step"}}`)
	static := beam(clamped, `[{"nodes":1,"fy":-3}]`, "")
	for _, c := range []struct {
		model, options string
		frames         int
	}{{direct, `{}`, 40}, {direct, `{"animation":false}`, 0}, {direct, `{"time":0.5}`, 0}, {static, `{}`, 0}} {
		a, n := view(t, c.model, c.options).Results.Metadata.Animation, 0
		if a != nil {
			n = len(a.Frames)
		}
		if n != c.frames {
			t.Errorf("%s: %d frames, expected %d", c.options, n, c.frames)
		}
	}
	// a path of a mesh whose 40 steps do not fit in a message: fewer, the last one the result
	plate := func(nx, ny int) *Model {
		m, err := ParseJSON([]byte(fmt.Sprintf(`{"problem":"structural","mesh":{"rect":{"lx":4,"ly":1,"nx":%d,"ny":%d}},"materials":{"m":{"E":1e6,"nu":0.3}},
			"sections":{"s":{"t":0.1}},"supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"nodes":"right","fy":-5}],
			"analysis":{"type":"static","geometry":"nonlinear","increments":40}}`, nx, ny)))
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	frames := func(m *Model) int {
		u, err := UpdateViewer(t.Context(), m, Options{}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if u.Animation == nil {
			return 0
		}
		a, n := u.Animation, len(u.Animation.Frames)
		if a.Kind != "path" || a.Loads[0] != 0 || a.Loads[n-1] != 1 || a.Frames[n-1][n-1] != 1 || u.Coefs[n-1] != 1 || len(u.Meshes[0].Values[0]) != n {
			t.Errorf("animation %+v", a)
		}
		return n
	}
	if small, large := frames(plate(4, 1)), frames(plate(40, 10)); small != 40 || large < 3 || large >= 40 {
		t.Errorf("%d and %d frames", small, large)
	}
}

// A static path animated: the snap-through of a shallow truss (geometry nonlinear, arc length), a clamped beam that
// collapses by plastic hinges (geometry linear), and a strip that yields (plasticity of the continuum). Each frame is
// a step of the path, with its load factor; the first is the start, the last the result.
func TestViewerAnimationPath(t *testing.T) {
	const EA, b, h = 1e8, 2.0, 0.25
	L := math.Hypot(b, h)
	limit := 2 * EA * h * h * h / (3 * math.Sqrt(3) * L * L * L)
	truss := fmt.Sprintf(`{"problem":"structural","elemType":"TRUSS2D","nodes":[[-2,0],[2,0],[0,0.25]],"elements":[[0,2],[1,2]],
		"materials":{"m":{"E":%g}},"sections":{"s":{"A":1}},"supports":[{"nodes":[0,1],"fix":"pinned"},{"nodes":2,"fix":["ux"]}],
		"loads":[{"nodes":2,"fy":%g}],
		"analysis":{"type":"static","geometry":"nonlinear","control":"arcLength","monitor":{"node":2,"dof":"uy"},"increments":20,"maxSteps":300}}`,
		EA, -1.5*limit)
	f := view(t, truss, `{"animation":{"frames":30}}`)
	a := f.Results.Metadata.Animation
	if a == nil || a.Kind != "path" || len(a.Frames) != 30 || len(a.Loads) != 30 || len(a.Times) != 30 || a.Duration != 8 {
		t.Fatalf("animation %+v", a)
	}
	near(t, "start", a.Loads[0], 0, 0)
	near(t, "end", a.Loads[29], 1, 1e-9)
	peak, dropped := 0, false
	for i, l := range a.Loads {
		if l > a.Loads[peak] && !dropped {
			peak = i
		}
		if l < a.Loads[peak]-0.1 {
			dropped = true // past the limit load the path comes down
		}
		if a.Times[i] != float64(i) || a.Frames[i][i] != 1 {
			t.Fatalf("frame %d: time %g, %v", i, a.Times[i], a.Frames[i])
		}
	}
	if !dropped || a.Loads[peak] < 1/1.5-0.02 || a.Loads[peak] > 1/1.5+0.02 {
		t.Errorf("the path does not go over the limit load: %v", a.Loads)
	}
	// The apex (drawn in the plane xz: its uy is Disp_Y, as in the model) at the start, and at the end where the result has it.
	apex, best := -1, math.Inf(1)
	for v := range f.pos[0] {
		if d := math.Hypot(f.pos[0][v][0], f.pos[0][v][1]-h); d < best {
			apex, best = v, d
		}
	}
	near(t, "apex at the start", f.field(0, apex, "Disp_Y", a.Frames[0]), 0, 1e-12)
	near(t, "apex at the end", f.field(0, apex, "Disp_Y", a.Frames[29]), f.Result.Nodes["uy"][2], 1e-9)
	near(t, "shown first", f.field(0, apex, "Disp_Y", nil), f.Result.Nodes["uy"][2], 1e-9)
	// along the path: the uy of each frame is that of a step of the result's path at that load
	for i, l := range a.Loads {
		uy := f.field(0, apex, "Disp_Y", a.Frames[i])
		found := false
		for _, pt := range f.Result.Path {
			if math.Abs(pt.Load-l) < 1e-6 && math.Abs(pt.Value-uy) < 1e-9 {
				found = true
			}
		}
		if !found && i > 0 {
			t.Errorf("frame %d (load %g, uy %g) is no step of the path", i, l, uy)
		}
	}

	// The clamped beam: elastic up to the first hinges at 12·Mp/L² (M = w·L²/12 at the ends), collapse at 16·Mp/L².
	beam := `{"problem":"structural","mesh":{"beam":{"L":6,"n":1}},"materials":{"steel":{"E":2e11}},"sections":{"s":{"A":0.01,"Iz":1e-4}},
		"properties":[{"elements":0,"divisions":12,"plasticHinges":{"at":[0,0.5,1],"Mp":100000}}],
		"supports":[{"nodes":"start","fix":"fixed"},{"nodes":"end","fix":"fixed"}],"loads":[{"elements":0,"qy":-60000}],
		"analysis":{"type":"static","collapse":true}}`
	f = view(t, beam, `{"animation":true,"diagrams":["Mz"]}`)
	a = f.Results.Metadata.Animation
	if a == nil || a.Kind != "path" || len(a.Frames) < 5 {
		t.Fatalf("animation %+v", a)
	}
	mesh := f.index(t, "fem_mesh_Mz")
	end := -1
	for v := range f.pos[mesh] {
		if was, _ := f.deformed(mesh, v, nil); math.Abs(was[0]) < 1e-9 {
			end = v
		}
	}
	elastic := 0
	for i, l := range a.Loads {
		M := f.field(mesh, end, "Bending_Moment_Z", a.Frames[i])
		if w := l * 60000; w < 12*100000/36.0*0.98 {
			near(t, fmt.Sprintf("M at the end, frame %d", i), M, -w*36/12, 1e-6*100000)
			elastic++
		} else if math.Abs(M) > 100000*(1+1e-6) {
			t.Errorf("frame %d: M %g past Mp", i, M)
		}
	}
	if elastic < 2 {
		t.Errorf("%d frames before the first hinges", elastic)
	}
	near(t, "collapse", a.Loads[len(a.Loads)-1]*60000, 16*100000/36.0, 0.01*16*100000/36)

	// The continuum: the last frame is the result, its von Mises that of the export without animation.
	strip := `{"problem":"structural","elemType":"QU04","planeType":"planeStress","nodes":[[0,0],[1,0],[2,0],[0,0.2],[1,0.2],[2,0.2]],
		"elements":[[0,1,4,3],[1,2,5,4]],"materials":{"s":{"E":2e11,"nu":0.3}},"sections":{"t":{"t":0.01}},
		"properties":[{"elements":"all","plasticity":{"fy":2.5e8,"hardening":2e9}}],"supports":[{"nodes":[0,3],"fix":["ux"]},{"nodes":0,"fix":["uy"]}],"loads":[{"nodes":[2,5],"fx":300000}],
		"analysis":{"type":"static","increments":10}}`
	f = view(t, strip, `{"animation":{"frames":6}}`)
	plain := view(t, strip, `{}`)
	a = f.Results.Metadata.Animation
	if a == nil || a.Kind != "path" || len(a.Frames) != 6 {
		t.Fatalf("animation %+v", a)
	}
	for v := range f.pos[0] {
		near(t, "von Mises at the end", f.field(0, v, "Von_Mises", a.Frames[5]), plain.field(0, v, "Von_Mises", nil), 1e-6*2.5e8)
	}
	// the strip is statically determinate: σ = λ·2·300 kN/(0.2·0.01) at every frame, elastic or yielding
	for i, l := range a.Loads {
		near(t, fmt.Sprintf("von Mises at frame %d", i), f.field(0, 0, "Von_Mises", a.Frames[i]), l*600000/(0.2*0.01), 1e-3*2.5e8)
	}
	if a.Loads[1]*3e8 < 2.5e8 || a.Loads[1] > 0.95 {
		t.Errorf("the frames do not go through the yielding: %v", a.Loads)
	}

	// A buckling mode grows and shrinks: no frequency, its critical factor (Euler: π²EI/L² for 1 N).
	f = view(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,4]],"elements":[[0,1]],"materials":{"steel":{"E":2.1e11}},
		"sections":{"s":{"A":0.0064,"Iz":3.413e-6}},"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux"]}],
		"loads":[{"nodes":1,"fy":-1}],"analysis":{"type":"buckling","modes":2,"frameDivisions":8}}`, `{"animation":true}`)
	a = f.Results.Metadata.Animation
	if a == nil || a.Kind != "mode" || a.Frequency != 0 || a.Mode != 1 {
		t.Fatalf("animation %+v", a)
	}
	near(t, "critical factor", a.Factor, math.Pi*math.Pi*2.1e11*3.413e-6/16, 1e-3*a.Factor)

	// No path to animate: a linear static analysis.
	m, err := ParseJSON([]byte(`{"problem":"structural","mesh":{"beam":{"L":6,"n":2}},"materials":{"steel":{"E":2e11}},
		"sections":{"s":{"A":0.01,"Iz":1e-4}},"supports":[{"nodes":"start","fix":"fixed"}],"loads":[{"elements":0,"qy":-60000}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"animation": true}); err == nil ||
		!strings.Contains(err.Error(), "only applies") {
		t.Errorf("a linear static analysis animated: %v", err)
	}
}

// The response of a harmonic analysis at a frequency: its largest movement is the amplitude of the history there.
func TestViewerHarmonicFrequency(t *testing.T) {
	model := dynBeam(clamped, `[{"nodes":1,"fy":-30}]`, `{"type":"harmonic","method":"modal","modes":3,"frequencies":[2,5],"damping":{"ratio":0.05}}`,
		`,"output":{"history":[{"nodes":1,"fields":["uy"]}]}`)
	for i, hz := range []float64{2, 5} {
		f := view(t, model, fmt.Sprintf(`{"frequency":%g}`, hz))
		a := f.Results.Metadata.Animation
		if a == nil || a.Kind != "mode" || a.Frequency != hz || a.Mode != 0 || len(a.Frames) != defaultModeFrames+1 {
			t.Fatalf("animation %+v", a)
		}
		largest := 0.0
		for _, frame := range a.Frames {
			for v := range f.pos[0] {
				largest = math.Max(largest, math.Abs(f.field(0, v, "Disp_Y", frame)))
			}
		}
		near(t, "amplitude", largest, f.Result.History[0].Amplitude[i][0], 3e-3)
	}
	m, err := ParseJSON([]byte(dynBeam(clamped, `[]`, `{"type":"modal","modes":2}`, "")))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"frequency": 3.0}); err == nil || !strings.Contains(err.Error(), "options.frequency") {
		t.Errorf("error %v", err)
	}
}
