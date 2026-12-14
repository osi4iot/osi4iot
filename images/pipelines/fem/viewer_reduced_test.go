package fem

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
)

func exportReduced(t *testing.T, cases, options string) (*ReducedExport, error) {
	t.Helper()
	c, err := decodeJSON([]byte(cases))
	if err != nil {
		t.Fatal(err)
	}
	o, err := decodeJSON([]byte(options))
	if err != nil {
		t.Fatal(err)
	}
	return ExportReduced(context.Background(), c, Options{}, o)
}

func reducedView(t *testing.T, cases, options string) (*fakeViewer, *ReducedModel) {
	t.Helper()
	x, err := exportReduced(t, cases, options)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeViewer{ViewerExport: &ViewerExport{GLB: x.GLB, Results: x.Results, Layout: x.Layout}}
	f.readGLB(t)
	f.check(t)
	return f, x.ROM
}

// against compares the reduced model at some parameters with the analysis of that model: the largest difference of each
// result, against its largest value.
func (f *fakeViewer) against(t *testing.T, rom *ReducedModel, parameters map[string]float64, model, options string) map[string]float64 {
	t.Helper()
	// as a script keeps it
	data, _ := json.Marshal(rom)
	kept := &ReducedModel{}
	if err := json.Unmarshal(data, kept); err != nil {
		t.Fatal(err)
	}
	named, err := ReducedCoefficients(kept, parameters)
	if err != nil {
		t.Fatal(err)
	}
	q := make([]float64, len(rom.States))
	for k, name := range rom.States {
		q[k] = named[name]
	}
	full := view(t, model, options)
	out := map[string]float64{}
	for m, mesh := range f.Results.MeshResults {
		if mesh.Symbols != "" || mesh.Diagram != nil {
			continue
		}
		if full.Results.MeshResults[m].Name != mesh.Name {
			t.Fatalf("mesh %s, not %s", mesh.Name, full.Results.MeshResults[m].Name)
		}
		for name := range mesh.ResultFields {
			top, off := 0.0, 0.0
			for v := range mesh.ElemConnectivities.Array {
				y := full.field(m, v, name, nil)
				top, off = math.Max(top, math.Abs(y)), math.Max(off, math.Abs(y-f.field(m, v, name, q)))
			}
			if top > 0 {
				out[name] = off / top
			}
		}
	}
	return out
}

func caseList(params []map[string]float64, model func(map[string]float64) string) string {
	var out []string
	for _, p := range params {
		data, _ := json.Marshal(p)
		out = append(out, fmt.Sprintf(`{"parameters":%s,"model":%s}`, data, model(p)))
	}
	return "[" + strings.Join(out, ",") + "]"
}

// Two loads of a linear frame: two fields, and any other values are exact.
func TestReducedLinear(t *testing.T) {
	model := func(p map[string]float64) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,4],[6,4],[6,0]],"elements":[[0,1],[1,2],[2,3]],
			"materials":{"s":{"E":2.1e11}},"sections":{"s":{"A":0.01,"Iz":1e-4}},"supports":[{"nodes":[0,3],"fix":"fixed"}],
			"loads":[{"nodes":[1],"fx":%g},{"elements":1,"qy":%g}]}`, p["H"], p["q"])
	}
	f, rom := reducedView(t, caseList([]map[string]float64{{"H": 0, "q": -1e4}, {"H": 2e4, "q": -1e4}, {"H": 0, "q": -3e4}, {"H": 2e4, "q": -3e4}}, model), `{}`)
	if len(rom.States) != 2 || rom.Error > 1e-5 || rom.LeaveOneOut == nil || *rom.LeaveOneOut > 1e-5 {
		t.Errorf("%d states, errors %g, %v", len(rom.States), rom.Error, rom.LeaveOneOut)
	}
	m := f.Results.Metadata
	if len(m.States) != 2 || m.States[0].Kind != "pod" || m.States[0].Name != "pod_1" || len(m.Combinations) != 4 || m.DefaultCombination != "case_4" {
		t.Errorf("states %+v, %d combinations, default %s", m.States, len(m.Combinations), m.DefaultCombination)
	}
	for name, off := range f.against(t, rom, map[string]float64{"H": 7e3, "q": -1.7e4}, model(map[string]float64{"H": 7e3, "q": -1.7e4}), `{}`) {
		if name != "Disp_Magnitude" && off > 2e-5 {
			t.Errorf("%s differs %g", name, off)
		}
	}
	for _, c := range rom.Cases {
		for _, q := range c.Coefficients {
			if math.Abs(q) > 1+1e-6 {
				t.Errorf("%s has a coefficient %g", c.Name, q)
			}
		}
	}
}

func bigDeflection(p map[string]float64) string {
	return fmt.Sprintf(`{"problem":"structural","mesh":{"brick":{"lx":1,"ly":0.1,"lz":0.05,"nx":10,"ny":2,"nz":1}},
		"materials":{"s":{"E":%g,"nu":0.3}},"supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"nodes":"right","fz":%g}],
		"analysis":{"type":"static","geometry":"nonlinear"}}`, p["E"]*1e9, -p["P"]/6)
}

// A cantilever that bends a lot, with its load and its modulus: the fields and their interpolation against the analysis.
func TestReducedNonlinear(t *testing.T) {
	var params []map[string]float64
	for _, e := range []float64{2, 2.5, 3.2, 4} {
		for _, p := range []float64{0, 100, 200, 300, 400} {
			params = append(params, map[string]float64{"E": e, "P": p})
		}
	}
	f, rom := reducedView(t, caseList(params, bigDeflection), `{"reduction":{"tolerance":0.001}}`)
	if rom.Error > 1e-3 || len(rom.States) < 3 || len(rom.States) > 8 {
		t.Errorf("%d states, error %g", len(rom.States), rom.Error)
	}
	if rom.LeaveOneOut == nil || *rom.LeaveOneOut < 1e-4 || *rom.LeaveOneOut > 0.1 {
		t.Errorf("leave one out %v", *rom.LeaveOneOut)
	}
	if n := len(f.Results.Metadata.Combinations); n != 16 { // those without load are nothing to show
		t.Errorf("%d combinations", n)
	}
	at := map[string]float64{"E": 2.8, "P": 330}
	off := f.against(t, rom, at, bigDeflection(at), `{"animation":false}`)
	t.Logf("%d states, error %g, left out %g, %v", len(rom.States), rom.Error, *rom.LeaveOneOut, off)
	for name, most := range map[string]float64{"Disp_Z": 0.01, "Disp_X": 0.03, "Stress_Sx": 0.03} {
		if v, ok := off[name]; !ok || v > most {
			t.Errorf("%s differs %g", name, v)
		}
	}
}

// The von Mises stress of a shell does not add, but it is reduced as one more result.
func TestReducedShell(t *testing.T) {
	model := func(p map[string]float64) string {
		return fmt.Sprintf(`{"problem":"structural","mesh":{"rect":{"elemType":"SHELL3D","lx":2,"ly":1,"nx":8,"ny":4}},
			"materials":{"s":{"E":2.1e11,"nu":0.3}},"sections":{"s":{"t":%g}},"supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"elements":"all","qz":-1000}]}`, p["t"])
	}
	var params []map[string]float64
	for _, v := range []float64{0.01, 0.012, 0.014, 0.017, 0.02} {
		params = append(params, map[string]float64{"t": v})
	}
	f, rom := reducedView(t, caseList(params, model), `{}`)
	off := f.against(t, rom, map[string]float64{"t": 0.013}, model(map[string]float64{"t": 0.013}), `{}`)
	if v, ok := off["Shell_Top_Von_Mises"]; !ok || v > 0.01 {
		t.Errorf("Shell_Top_Von_Mises differs %g (%v)", v, off)
	}
	if _, ok := rom.Fields["Shell_Top_Von_Mises"]; !ok {
		t.Errorf("errors of the results %v", rom.Fields)
	}
}

func TestReducedThermal(t *testing.T) {
	model := func(p map[string]float64) string {
		return fmt.Sprintf(`{"problem":"thermal","mesh":{"rect":{"lx":1,"ly":1,"nx":4,"ny":4}},"materials":{"m":{"k":10}},"sections":{"s":{"t":1}},
			"temperatures":[{"nodes":"left","T":20},{"nodes":"right","T":%g}]}`, p["T"])
	}
	f, rom := reducedView(t, caseList([]map[string]float64{{"T": 20}, {"T": 60}, {"T": 100}}, model), `{}`)
	off := f.against(t, rom, map[string]float64{"T": 75}, model(map[string]float64{"T": 75}), `{}`)
	if v, ok := off["Temperature"]; !ok || v > 1e-5 || len(rom.States) != 2 {
		t.Errorf("%d states, %v", len(rom.States), off)
	}
}

func TestReducedErrors(t *testing.T) {
	beam := func(more string, l float64) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[%g,0]],"elements":[[0,1]],"materials":{"s":{"E":2e11,"rho":7850}},
			"sections":{"s":{"A":0.01,"Iz":1e-4}},"supports":[{"nodes":[0],"fix":"fixed"}],"loads":[{"nodes":[1],"fy":-1000}]%s}`, l, more)
	}
	one := func(p, model string) string { return `{"parameters":` + p + `,"model":` + model + `}` }
	ok := beam("", 2)
	for _, c := range []struct{ cases, options, want string }{
		{"[" + one(`{"P":1}`, ok) + "]", `{}`, "must be a list of 2"},
		{"[" + one(`{"P":1}`, ok) + "," + one(`{"P":2}`, beam("", 3)) + "]", `{}`, "nodes and elements of the first case"},
		{"[" + one(`{"P":1}`, ok) + "," + one(`{"Q":2}`, ok) + "]", `{}`, "the same names"},
		{"[" + one(`{"P":1}`, ok) + "," + one(`{"P":1}`, ok) + "]", `{}`, "the same in all the cases"},
		{"[" + one(`{"P":1}`, ok) + "," + one(`{"P":1}`, ok) + "," + one(`{"P":2}`, ok) + "]", `{}`, "have the same parameters"},
		{"[" + one(`{"P":1,"Q":1}`, ok) + "," + one(`{"P":2,"Q":2}`, ok) + "," + one(`{"P":3,"Q":3}`, ok) + "]", `{}`, "change together"},
		{"[" + one(`{"P":1}`, beam(`,"analysis":{"type":"modal","modes":1}`, 2)) + "," + one(`{"P":2}`, ok) + "]", `{}`, "is not reduced"},
		{"[" + one(`{"P":1}`, ok) + "," + one(`{"P":2}`, ok) + "]", `{"reduction":{"show":"case_7"}}`, "no case"},
		{"[" + one(`{"P":1}`, ok) + "," + one(`{"P":2}`, ok) + "]", `{"animation":true}`, "not used in a reduced model"},
	} {
		if _, err := exportReduced(t, c.cases, c.options); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, not %q", err, c.want)
		}
	}
	_, rom := reducedView(t, "["+one(`{"P":1}`, ok)+","+one(`{"P":2}`, ok)+"]", `{}`)
	for want, p := range map[string]map[string]float64{"outside the cases": {"P": 3}, "is required": {}, "not a parameter": {"P": 1, "Q": 1}} {
		if _, err := ReducedCoefficients(rom, p); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%v, not %q", err, want)
		}
	}
}
