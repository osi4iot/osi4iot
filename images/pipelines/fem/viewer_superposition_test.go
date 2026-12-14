package fem

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
)

// a portal with five cases, a settlement of a support and an earthquake
const (
	portalCases = `"loads":[{"elements":"all","gravity":[0,-9.81],"case":"G"},{"elements":1,"qy":-12000,"case":"Q"},{"elements":1,"at":0.3,"fy":-20000,"case":"Q"},
		{"elements":1,"qy":-4000,"case":"S"},{"elements":1,"dT":25,"case":"T"},{"elements":0,"qx":3000,"case":"Wind +x"}],
	"loadCases":{"G":{"type":"permanent","label":"Self weight"},"Q":{"type":"variable"},"S":{"type":"variable","psi0":0.5},"T":{"type":"variable","psi0":0.6},"Wind +x":{"type":"variable","psi0":0.6}},
	"combinations":[{"rule":"ULS"},{"name":"mine","factors":{"G":1,"Q":0.3,"T":-0.5}}]`
	quakeAnalysis = `{"type":"transient","method":"modal","modes":%d,"dt":0.005,"steps":400,"damping":{"rayleigh":{"f1":2,"xi1":0.03,"f2":60,"xi2":0.03}},"base":{"direction":"%s","function":"quake","scale":9.81}}`
	quake         = `{"quake":{"type":"table","dt":0.05,"v":[0,0.2,-0.3,0.25,-0.1,0.3,-0.25,0.1,-0.2,0.15,0,0.05,0]}}`
)

func portal(settlement float64, rest string) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,4],[6,4],[6,0]],"elements":[[0,1],[1,2],[2,3]],
	"materials":{"steel":{"E":2.1e11,"alpha":1.2e-5,"rho":7850}},"sections":{"s":{"A":0.01,"Iz":1e-4,"hy":0.3}},
	"supports":[{"nodes":0,"fix":"fixed"},{"nodes":3,"fix":{"ux":0,"uy":%g,"rz":0}}],%s}`, settlement, rest)
}

// mix are the coefficients of a combination of a file, as the viewer finds them: at the frame of its history.
func (f *fakeViewer) mix(t *testing.T, factors map[string]float64, frame int) []float64 {
	t.Helper()
	m := f.Results.Metadata
	q := make([]float64, len(m.States))
	left := len(factors)
	for i, s := range m.States {
		if s.ID != i+1 {
			t.Fatalf("state %d has the id %d", i+1, s.ID)
		}
		if v, ok := factors[s.Name]; ok {
			q[i] += v
			left--
		}
	}
	for _, h := range m.Histories {
		if v, ok := factors[h.Name]; ok {
			for k, id := range h.States {
				q[id-1] += v * h.Coefficients[frame][k]
			}
			left--
		}
	}
	if left != 0 {
		t.Fatalf("there is something in %v that the file does not have: %+v", factors, m.States)
	}
	return q
}

// same compares every field of b, shown alone, with that of a with some coefficients.
func sameFields(t *testing.T, what string, a *fakeViewer, q []float64, b *fakeViewer, tol float64) {
	t.Helper()
	compared := 0
	for i, mesh := range b.Results.MeshResults {
		if mesh.Symbols != "" {
			continue
		}
		k := a.index(t, mesh.Name)
		for _, fd := range b.Results.Metadata.ResultFields {
			if fd.ResultName == "Disp_Magnitude" || fd.ResultName == "Von_Mises" || mesh.Diagram != nil && mesh.Diagram.Field != fd.ResultName {
				continue
			}
			got, want := a.Results.MeshResults[k].ResultFields[fd.ResultName], mesh.ResultFields[fd.ResultName]
			if mesh.Diagram != nil { // the strips have other points where the force changes sign: the greatest values
				got, want := a.extremes(k, fd.ResultName, q), b.extremes(i, fd.ResultName, nil)
				near(t, what+" "+fd.ResultName+" max", got[1], want[1], tol*math.Max(1, math.Abs(want[1])+math.Abs(want[0])))
				near(t, what+" "+fd.ResultName+" min", got[0], want[0], tol*math.Max(1, math.Abs(want[1])+math.Abs(want[0])))
				compared++
				continue
			}
			top := 0.0
			for _, v := range want.ModalValues[fd.ResultName+"__1"].Array {
				top = math.Max(top, math.Abs(v))
			}
			for j, v := range want.ModalValues[fd.ResultName+"__1"].Array {
				sum := 0.0
				for s, c := range q {
					sum += c * got.ModalValues[fmt.Sprintf("%s__%d", fd.ResultName, s+1)].Array[j]
				}
				if math.Abs(sum-v) > tol*top {
					t.Fatalf("%s, %s at %d: %g, and alone %g", what, fd.ResultName, j, sum, v)
				}
				compared++
			}
		}
	}
	if compared < 10 {
		t.Errorf("%s: %d values compared", what, compared)
	}
}

func (f *fakeViewer) extremes(mesh int, field string, q []float64) [2]float64 {
	out := [2]float64{math.Inf(1), math.Inf(-1)}
	for v := range f.pos[mesh] {
		x := f.field(mesh, v, field, q)
		out[0], out[1] = math.Min(out[0], x), math.Max(out[1], x)
	}
	return out
}

func TestSuperposedCases(t *testing.T) {
	model := portal(-0.01, portalCases)
	f := view(t, model, `{"superposition":true,"symbols":true}`)
	m := f.Results.Metadata
	names := []string{}
	for _, s := range m.States {
		names = append(names, s.Name)
	}
	if got := strings.Join(names, " "); got != "G Q S T Wind_x imposed" {
		t.Fatalf("states %s", got)
	}
	if m.States[0].Label != "Self weight" || m.States[4].Label != "Wind +x" || m.States[0].Kind != "load" {
		t.Errorf("labels %+v", m.States)
	}
	if m.DefaultCombination != "ULS_1" || m.Animation != nil || len(m.Histories) != 0 {
		t.Errorf("default %q, animation %v", m.DefaultCombination, m.Animation)
	}
	for _, b := range m.Combinations {
		if b.Factors["imposed"] != 1 {
			t.Errorf("%s: the settlement acts in every combination: %v", b.Name, b.Factors)
		}
	}
	// each combination is that of its own analysis, the settlement included
	for _, i := range []int{0, 7, len(m.Combinations) - 1} {
		b := m.Combinations[i]
		name := strings.SplitN(b.Label, ":", 2)[0]
		alone := view(t, portal(-0.01, portalCases+fmt.Sprintf(`,"analysis":{"combination":%q}`, name)), `{}`)
		sameFields(t, b.Name, f, f.mix(t, b.Factors, 0), alone, 1e-5)
	}
	// the arrows of each case are only of it (the weight and the temperature have none)
	for _, s := range names[:5] {
		mesh := f.Results.MeshResults[f.index(t, "fem_mesh_loads_"+s)]
		if len(mesh.Of) != 1 || mesh.Of[0] != s || s != "G" && s != "T" && len(mesh.Labels) == 0 {
			t.Errorf("loads of %s: of %v, %d labels", s, mesh.Of, len(mesh.Labels))
		}
	}
	// the size of the displacement is calculated after adding up
	last := m.ResultFields[len(m.ResultFields)-1]
	if last.ResultName != "Disp_Magnitude" || last.Derived == nil || last.Derived.Rule != "magnitude" || last.Derived.Of["z"] != "Disp_Z" || !(last.MaxValue > 0.009) {
		t.Errorf("derived %+v", last)
	}
}

func TestSuperposedEarthquake(t *testing.T) {
	export := func(dir string, correction bool, modes int) *fakeViewer {
		return view(t, portal(0, portalCases), fmt.Sprintf(`{"superposition":{"dynamics":[
			{"name":"quake_x","label":"Earthquake","analysis":%s,"functions":%s,"masses":[{"elements":1,"mPerLength":800}],"correction":%v}],
			"combinations":[{"name":"seismic","factors":{"G":1,"Q":0.3,"quake_x":1}}]}}`, fmt.Sprintf(quakeAnalysis, modes, dir), quake, correction))
	}
	f := export("x", true, 2)
	m := f.Results.Metadata
	if len(m.Histories) != 1 || len(m.Histories[0].Values) != 401 || len(m.Histories[0].States) != 3 {
		t.Fatalf("history %+v", m.Histories)
	}
	kinds := map[string]int{}
	for _, s := range m.States {
		kinds[s.Kind]++
		if s.Kind == "vibration" && !(s.Frequency > 0) {
			t.Errorf("mode without frequency: %+v", s)
		}
	}
	if kinds["load"] != 5 || kinds["vibration"] != 2 || kinds["correction"] != 1 {
		t.Errorf("states %v", kinds)
	}
	if m.DefaultCombination != "seismic" || m.Combinations[0].Frame == nil {
		t.Fatalf("default %q: %+v", m.DefaultCombination, m.Combinations[0])
	}
	a := m.Animation
	if a == nil || len(a.Frames) != 200 || len(a.Frames[0]) != len(m.States) || a.Frames[100][0] != 1 || a.Frames[100][1] != 0.3 {
		t.Fatalf("animation %+v", a)
	}
	// what is shown first is the instant of the combination that moves most
	for k, v := range f.mix(t, m.Combinations[0].Factors, *m.Combinations[0].Frame) {
		near(t, "coefficient", f.Results.MeshResults[0].ResultFields["Disp_X"].DefaultModalValues[k], v, 1e-5*(1+math.Abs(v)))
	}

	// The same instants of the direct transient, which is of the whole structure, with steps short enough not to count:
	// what is left is the modes that the superposition does not have. (The load of 0 divides the beam where the cases do.)
	frames := []int{40, 77, 130, 250}
	for _, c := range []struct {
		dir, field string
		with       float64 // the error allowed with the static correction
	}{{"x", "Disp_X", 0.002}, {"x", "Bending_Moment_Z", 0.005}, {"y", "Disp_Y", 0.005}, {"y", "Bending_Moment_Z", 0.005}} {
		with, without := export(c.dir, true, 2), export(c.dir, false, 2)
		var top, e1, e2 float64
		for _, frame := range frames {
			a := strings.NewReplacer(`"method":"modal","modes":2,"dt":0.005,"steps":400`, `"method":"direct","dt":0.0005,"steps":2600`).Replace(fmt.Sprintf(quakeAnalysis, 2, c.dir))
			d := view(t, portal(0, fmt.Sprintf(`"loads":[{"elements":1,"at":0.3,"fy":0}],"masses":[{"elements":1,"mPerLength":800}],"analysis":%s,"functions":%s`, a, quake)),
				fmt.Sprintf(`{"time":%g}`, float64(frame)*0.005))
			mesh := "fem_mesh"
			if c.field == "Bending_Moment_Z" {
				mesh = "fem_mesh_Mz"
			}
			want := d.extremes(d.index(t, mesh), c.field, nil)
			q := with.mix(t, map[string]float64{"quake_x": 1}, frame)
			x := with.extremes(with.index(t, mesh), c.field, q)
			y := without.extremes(without.index(t, mesh), c.field, without.mix(t, map[string]float64{"quake_x": 1}, frame))
			for i := range want {
				top = math.Max(top, math.Abs(want[i]))
				e1, e2 = math.Max(e1, math.Abs(x[i]-want[i])), math.Max(e2, math.Abs(y[i]-want[i]))
			}
		}
		t.Logf("%s, base along %s, 2 modes: error %.2g with the static correction, %.2g without it", c.field, c.dir, e1/top, e2/top)
		if e1 > c.with*top || e1 > 1.05*e2 {
			t.Errorf("%s, base along %s: error %g with the static correction and %g without it", c.field, c.dir, e1/top, e2/top)
		}
	}
}

func TestSuperposedLoadsInTime(t *testing.T) {
	// a load that is put slowly is the static one: the correction gives what the only mode does not have
	opts := `{"diagrams":["Mz"],"superposition":{"dynamics":[{"name":"crane","analysis":{"type":"transient","method":"modal","modes":1,"dt":0.05,"steps":200,"damping":{"ratio":0.2}},
		"functions":{"slow":{"type":"ramp","t1":8}},"loads":[{"elements":1,"at":0.7,"fy":-5000,"function":"slow"}]}]}}`
	f := view(t, portal(0, portalCases), opts)
	alone := view(t, portal(0, `"loads":[{"elements":1,"at":0.7,"fy":-5000},{"elements":1,"at":0.3,"fy":0}]`), `{"diagrams":["Mz"]}`)
	sameFields(t, "crane", f, f.mix(t, map[string]float64{"crane": 1}, 200), alone, 2e-3)
}

func TestSuperposedDirections(t *testing.T) {
	entry := func(name, dir string) string {
		return fmt.Sprintf(`{"name":%q,"analysis":%s,"functions":%s}`, name, fmt.Sprintf(quakeAnalysis, 3, dir), quake)
	}
	f := view(t, portal(0, portalCases), `{"normalize":"max","animation":{"frames":30,"duration":2,"loop":false},"superposition":{"dynamics":[`+entry("ex", "x")+","+entry("ey", "y")+`],
		"combinations":[{"name":"both","factors":{"ex":1,"ey":0.3}}]}}`)
	m := f.Results.Metadata
	if len(m.States) != 5+3+2 || m.Histories[0].States[0] != m.Histories[1].States[0] {
		t.Errorf("the two directions have the same modes: %+v", m.States)
	}
	if a := m.Animation; a == nil || len(a.Frames) != 30 || a.Duration != 2 || a.Loop || m.Combinations[0].Frame != nil {
		t.Errorf("animation %+v", a)
	}
	for _, s := range m.States {
		if s.Kind == "vibration" {
			x, y := f.extremes(0, "Disp_X", onlyState(len(m.States), s.ID)), f.extremes(0, "Disp_Y", onlyState(len(m.States), s.ID))
			top := math.Max(math.Max(-x[0], x[1]), math.Max(-y[0], y[1]))
			if top < 0.9 || top > 1.6 || s.Scale == 1 {
				t.Errorf("%s: its largest displacement is %g", s.Name, top)
			}
		}
	}
}

func onlyState(n, id int) []float64 {
	q := make([]float64, n)
	q[id-1] = 1
	return q
}

func TestSuperposedContinuum(t *testing.T) {
	plate := `{"problem":"structural","elemType":"QU04","planeType":"planeStress","nodes":[[0,0],[1,0],[2,0],[0,1],[1,1],[2,1]],"elements":[[0,1,4,3],[1,2,5,4]],
		"materials":{"m":{"E":1e6,"nu":0.3,"rho":1}},"sections":{"s":{"t":0.1}},"supports":[{"nodes":[0,3],"fix":"pinned"}],
		"loads":[{"nodes":5,"fy":-10,"case":"a"},{"nodes":2,"fx":20,"case":"b"}]}`
	f := view(t, plate, `{"superposition":{"combinations":[{"name":"c","factors":{"a":2,"b":-1}}]}}`)
	var vm *ViewerField
	for i, fd := range f.Results.Metadata.ResultFields {
		if fd.ResultName == "Von_Mises" {
			vm = &f.Results.Metadata.ResultFields[i]
		}
	}
	if vm == nil || vm.Derived == nil || vm.Derived.Of["xy"] != "Stress_Txy" {
		t.Fatalf("von Mises %+v", vm)
	}
	top := 0.0
	for v := range f.pos[0] {
		x, y, xy := f.field(0, v, "Stress_Sx", nil), f.field(0, v, "Stress_Sy", nil), f.field(0, v, "Stress_Txy", nil)
		top = math.Max(top, vonMises(x, y, 0, xy))
	}
	near(t, "largest von Mises", vm.MaxValue, top, 1e-6*top)
	// a live update has no files: without the results that are calculated from others
	m, _ := ParseJSON([]byte(plate))
	u, err := UpdateViewer(context.Background(), m, Options{}, map[string]any{"superposition": true, "symbols": true})
	if err != nil {
		t.Fatal(err)
	}
	if len(u.States) != 2 || len(u.Coefs) != 2 || len(u.Meshes[0].Values) != len(u.Fields) {
		t.Errorf("update: %+v, %v", u.States, u.Coefs)
	}
	for _, fd := range u.Fields {
		if fd.Derived != nil {
			t.Errorf("%s in an update", fd.ResultName)
		}
	}
	of := 0
	for _, mesh := range u.Meshes {
		of += len(mesh.Of)
	}
	if of != 2 {
		t.Errorf("%d meshes of loads", of)
	}
}

// The model is left as it was: it can be solved, and exported again
func TestSuperpositionLeavesTheModel(t *testing.T) {
	m, err := ParseJSON([]byte(portal(-0.01, portalCases)))
	if err != nil {
		t.Fatal(err)
	}
	export := func(o any) string {
		x, err := ExportViewer(context.Background(), m, Options{}, o)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(x.Results)
		return string(b)
	}
	once := map[string]any{"superposition": true}
	a, plain := export(once), export(nil)
	if export(once) != a || export(nil) != plain {
		t.Error("the second export is another")
	}
	fresh, _ := ParseJSON([]byte(portal(-0.01, portalCases)))
	m = fresh
	if export(nil) != plain {
		t.Error("the export after a superposition is another")
	}
}

func TestSuperpositionErrors(t *testing.T) {
	ok := portal(0, portalCases)
	dyn := func(rest string) string { return `{"superposition":{"dynamics":[` + rest + `]}}` }
	for _, c := range []struct{ model, options, want string }{
		{portal(0, `"loads":[{"elements":1,"qy":-1}],"analysis":{"geometry":"nonlinear"}`), `{"superposition":true}`, "linear"},
		{portal(0, `"analysis":{"type":"modal"}`), `{"superposition":true}`, "static"},
		{portal(0, `"loads":[]`), `{"superposition":true}`, "nothing to add up"},
		{ok, `{"superposition":true,"time":1}`, "options.time"},
		{ok, `{"superposition":1}`, "options.superposition"},
		{ok, `{"superposition":{"show":"nobody"}}`, "nobody"},
		{ok, `{"superposition":{"combinations":[{"name":"a","factors":{"nobody":1}}]}}`, "combinations[0].factors.nobody"},
		{ok, `{"superposition":{"combinations":[{"name":"a b","factors":{"G":1}}]}}`, "combinations[0].name"},
		{ok, dyn(`{"name":"e"}`), "dynamics[0].analysis"},
		{ok, dyn(`{"name":"e","analysis":{"type":"transient","dt":0.1,"steps":5}}`), "modal"},
		{ok, dyn(`{"name":"e","analysis":{"type":"modal","modes":"many"}}`), "dynamics[0].analysis.modes"},
		{ok, dyn(`{"name":"e","analysis":{"type":"modal"}},{"name":"e","analysis":{"type":"modal"}}`), "twice"},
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
