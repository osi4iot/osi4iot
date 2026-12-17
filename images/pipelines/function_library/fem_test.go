package function_library

import (
	"context"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/dop251/goja"

	"github.com/osi4iot/fem_go_lib/fem"
	"pipelines/common"
)

type femNode struct {
	common.Node
	ctx context.Context
}

func (n femNode) GetNodeContext() context.Context { return n.ctx }

func femVM(t *testing.T) (*goja.Runtime, *Fem) {
	t.Helper()
	vm := goja.New()
	f := NewFem(femNode{}, nil)
	if err := vm.Set("fem", f); err != nil {
		t.Fatal(err)
	}
	return vm, f
}

const femCantilever = `
const beam = fem.Beam({L: 4, n: 2});
const model = {...beam, problem: "structural", materials: {m: {E: 1000, rho: 3}}, sections: {s: {A: 100, Iz: 2}},
	supports: [{nodes: "start", fix: "fixed"}], loads: [{nodes: "end", fy: -10}]};
`

func TestFemScript(t *testing.T) {
	vm, _ := femVM(t)
	v, err := vm.RunString(femCantilever + `
	const r = fem.Solve(model);
	const modal = fem.Solve({...model, analysis: {type: "modal", modes: 2}});
	// The result is plain data: it can be read, spread and written.
	const copy = JSON.parse(JSON.stringify(r));
	const msg = {payload: {...r.summary, uy: r.nodes.uy}};
	[r.nodes.uy[2], copy.elements.Mz[0][0], modal.modes.length, r.nodes.uy.map(x => 2*x)[2], msg.payload.uy.length, undefined === r.modes];`)
	if err != nil {
		t.Fatal(err)
	}
	got := v.Export().([]any)
	want := -10 * 64 / 6000.0
	if math.Abs(got[0].(float64)-want) > 1e-9 || math.Abs(got[3].(float64)-2*want) > 1e-9 {
		t.Errorf("uy: %v, want %g", got, want)
	}
	if math.Abs(toF(got[1])+40) > 1e-9 || toF(got[2]) != 2 || toF(got[4]) != 3 || got[5] != true {
		t.Errorf("got %v", got)
	}
}

func toF(v any) float64 {
	switch x := v.(type) {
	case int64:
		return float64(x)
	case float64:
		return x
	}
	return math.NaN()
}

func TestFemErrors(t *testing.T) {
	vm, _ := femVM(t)
	v, err := vm.RunString(femCantilever + `
	const out = [];
	try { fem.Solve({...model, suports: []}); } catch (e) { out.push(e.errors[0].path, e.message, e instanceof Error); }
	try { fem.Solve({...model, supports: []}); } catch (e) { out.push(e.errors.length, e.message); }
	out.push(fem.Validate({...model, loads: [{nodes: 9, fy: 1}]})[0].path, fem.Validate(model).length);
	const loop = {}; loop.self = loop;
	for (const bad of [undefined, null, 3, "x", [], loop, {problem: () => 1}, {...model, loads: [{nodes: 2, fy: NaN}]}]) {
		try { fem.Solve(bad); out.push("solved"); } catch (e) { out.push("error"); }
	}
	out;`)
	if err != nil {
		t.Fatal(err)
	}
	got := v.Export().([]any)
	if got[0] != "suports" || !strings.Contains(got[1].(string), "suports") || got[2] != true {
		t.Errorf("validation error: %v", got[:3])
	}
	if toF(got[3]) != 0 || !strings.Contains(got[4].(string), "free") {
		t.Errorf("solve error: %v", got[3:5])
	}
	if got[5] != "loads[0].nodes" || toF(got[6]) != 0 {
		t.Errorf("validate: %v", got[5:7])
	}
	for i, x := range got[7:] {
		if x != "error" {
			t.Errorf("bad model %d: %v", i, x)
		}
	}
	// Without catching it, the script fails with the message.
	if _, err := vm.RunString(`fem.Solve({})`); err == nil || !strings.Contains(err.Error(), "problem") {
		t.Errorf("uncaught: %v", err)
	}
}

// The arrays that come from Go (those of go.dsp, for example) are read too.
func TestFemGoValues(t *testing.T) {
	vm, _ := femVM(t)
	_ = vm.Set("ag", []float64{0, 1, 2, 1, 0})
	_ = vm.Set("load", map[string]float64{"fy": -10})
	v, err := vm.RunString(femCantilever + `
	const a = fem.SdofDuhamel({m: 1, k: 100, xi: 0.05, dt: 0.01, ag});
	const b = fem.SdofNewmark({m: 1, k: 100, xi: 0.05, dt: 0.01, ag: Array.from(ag)});
	const r = fem.Solve({...model, loads: [{nodes: "end", ...load}], functions: undefined});
	const base = fem.Solve({...model, functions: {g: {type: "table", dt: 0.01, v: ag}},
		analysis: {type: "transient", dt: 0.01, steps: 4, base: {direction: "y", function: "g"}}});
	[a.u.length, Math.abs(a.u[4]/b.u[4] - 1) < 0.2, r.nodes.uy[2] < 0, base.time.length, fem.Amplification(1, 0.05).D];`)
	if err != nil {
		t.Fatal(err)
	}
	got := v.Export().([]any)
	if toF(got[0]) != 5 || got[1] != true || got[2] != true || toF(got[3]) != 5 || math.Abs(toF(got[4])-10) > 1e-9 {
		t.Errorf("got %v", got)
	}
}

func TestFemGenerators(t *testing.T) {
	vm, _ := femVM(t)
	for _, typ := range []string{"TR03", "TR06", "QU04", "QU08", "QU09", "SHELL3D"} {
		_ = vm.Set("typ", typ)
		v, err := vm.RunString(`(() => {
		const r = fem.Solve({...fem.Rect({lx: 2, ly: 1, nx: 4, ny: 2, elemType: typ}), problem: "structural",
			materials: {m: {E: 1000, nu: 0}}, sections: {s: {t: 0.5}}, supports: [{nodes: "left", fix: "fixed"}, {nodes: "all", fix: typ === "SHELL3D" ? ["uz", "rx", "ry", "rz"] : ["uy"]}, {nodes: "all", fix: ["uy"]}],
			loads: [{boundary: "right", qx: 5}]});
		return [r.nodes.ux[r.nodes.ux.length - 1], r.summary.applied.fx]; })()`)
		if err != nil {
			t.Errorf("%s: %v", typ, err)
			continue
		}
		got := v.Export().([]any)
		if math.Abs(toF(got[0])-0.02) > 1e-9 || math.Abs(toF(got[1])-5) > 1e-9 {
			t.Errorf("%s: %v", typ, got)
		}
	}
	v, err := vm.RunString(`(() => {
	const t = fem.Solve({...fem.Truss({nodes: [[0,0],[1,1],[1,0]], bars: [[0,1],[1,2]]}), problem: "structural", materials: {m: {E: 20000}},
		sections: {s: {A: 0.01}}, supports: [{nodes: [0, 2], fix: "pinned"}], loads: [{nodes: 1, fx: 10}]});
	const b = fem.Solve({...fem.Beam({L: 2, n: 3, elemType: "BAR03", direction: [0, 2], origin: [1, 1]}), problem: "structural", materials: {m: {E: 100}},
		sections: {s: {A: 1}}, supports: [{nodes: "start", fix: "fixed"}], loads: [{nodes: "end", fx: 10}]});
	const errors = [];
	for (const f of [() => fem.Beam({}), () => fem.Beam({L: 1, elemType: "QU04"}), () => fem.Rect({lx: 1, ly: 1, nx: 5000, ny: 5000}),
		() => fem.Truss({nodes: [[0,0]], bars: [[0,1]]}), () => fem.Rect({lx: 1, ly: 1, size: 3}), () => fem.Beam(), () => fem.Beam({L: 1, direction: [0, 0]})]) {
		try { f(); errors.push(null); } catch (e) { errors.push(e.errors[0].path); }
	}
	return [t.nodes.ux[1], b.nodes.ux[3], errors.join()]; })()`)
	if err != nil {
		t.Fatal(err)
	}
	got := v.Export().([]any)
	if math.Abs(toF(got[0])-0.19142) > 1e-5 || math.Abs(toF(got[1])-0.2) > 1e-9 {
		t.Errorf("got %v", got)
	}
	if got[2] != "beam.L,beam.elemType,rect.nx,truss.bars[0],rect.size,beam,beam.direction" {
		t.Errorf("errors: %v", got[2])
	}
}

// A calculation stops at its time limit and when the node stops, and the VM can
// be used again.
func TestFemTimeout(t *testing.T) {
	vm, f := femVM(t)
	if _, err := vm.RunString(femCantilever); err != nil {
		t.Fatal(err)
	}
	big := `fem.Solve({...model, analysis: {type: "transient", dt: 0.001, steps: 20000, frameDivisions: 300}})`
	f.timeout = 100 * time.Millisecond
	begin := time.Now()
	_, err := vm.RunString(big)
	if err == nil {
		t.Fatal("it must stop")
	}
	if d := time.Since(begin); !strings.Contains(err.Error(), "deadline") || d > 2*time.Second {
		t.Errorf("stopped after %v: %v", d, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	f.node, f.timeout = femNode{ctx: ctx}, time.Minute
	if _, err := vm.RunString(big); err == nil {
		t.Error("a stopped node must not calculate")
	}
	f.node = femNode{}
	if _, err := vm.RunString(`fem.Solve(model).nodes.uy[2]`); err != nil {
		t.Error(err)
	}
}

// timeLimit lowers the limit of one call: the big transient fails at it, and is checked.
func TestFemTimeLimit(t *testing.T) {
	vm, _ := femVM(t)
	if _, err := vm.RunString(femCantilever); err != nil {
		t.Fatal(err)
	}
	begin := time.Now()
	_, err := vm.RunString(`fem.Solve({...model, analysis: {type: "transient", dt: 0.001, steps: 20000, frameDivisions: 300}}, {timeLimit: 0.1})`)
	if err == nil || !strings.Contains(err.Error(), "deadline") || time.Since(begin) > 2*time.Second {
		t.Fatalf("stopped after %v: %v", time.Since(begin), err)
	}
	for _, bad := range []string{`{timeLimit: 0}`, `{timeLimit: "1"}`, `{time: 1}`} {
		if _, err := vm.RunString(`fem.Solve(model, ` + bad + `)`); err == nil {
			t.Errorf("%s must be refused", bad)
		}
	}
	v, err := vm.RunString(`fem.Solve(model, {timeLimit: 5, results: ["nodes.uy"]}).nodes.uy[2]`)
	if err != nil || v.ToFloat() == 0 {
		t.Fatal(v, err)
	}
}

func TestFemIsInGo(t *testing.T) {
	if _, ok := (&Golang{node: femNode{}}).All()["fem"].(*Fem); !ok {
		t.Error("go.All() has no fem")
	}
}

func TestFemViewer(t *testing.T) {
	vm, _ := femVM(t)
	v, err := vm.RunString(femCantilever + `
	const x = fem.ToViewer({...model, analysis: {type: "transient", dt: 0.1, steps: 10, method: "modal", modes: 4}}, {diagrams: ["Mz"]});
	const m = fem.ViewerCoordinates(x.result.modalCoordinates[5], JSON.parse(JSON.stringify(x.layout)));
	const errors = [];
	for (const f of [() => fem.ToViewer(model, {diagrams: ["X"]}), () => fem.ViewerCoordinates([1], x.layout), () => fem.ViewerCoordinates("a", 3), () => fem.ToViewer({})]) {
		try { f(); errors.push("none"); } catch (e) { errors.push(e.name); }
	}
	[x.glb.slice(0, 5), x.results.meshResults.length, m.length, m[0].length === x.results.metadata.resultFields.length, m[0][0].length, errors.join(), fem.ToViewer(model).layout.modeScales.length];`)
	if err != nil {
		t.Fatal(err)
	}
	got := v.Export().([]any)
	// the beam, the strip of Mz, the loads, the supports and the reactions
	if got[0] != "Z2xUR" || toF(got[1]) != 6 || toF(got[2]) != 6 || got[3] != true || toF(got[4]) != 4 || got[5] != "FemError,FemError,FemError,FemError" || toF(got[6]) != 1 {
		t.Errorf("got %v", got)
	}
}

func TestFemSopyAndThermal(t *testing.T) {
	vm, _ := femVM(t)
	v, err := vm.RunString(`
	const sopy = {ProblemType: "Structural_Mechanics", AnalysisType: "StaticAnalysis", Mesh: {ElemType: "TRUSS02", Nodes: [{x: 0, y: 0}, {x: 1, y: 1}, {x: 1, y: 0}],
		Elements: [{Connectivities: [1, 2], MaterialId: 1}, {Connectivities: [2, 3], MaterialId: 1}]}, Materials: [{Young: 20000, Density: 7800, Area: 0.01}],
		Constraints: [{Node: 1, Activation: [1, 1], Values: [0, 0]}, {Node: 3, Activation: [1, 1], Values: [0, 0]}], Loads: {Point_Loads: [{Node: 2, Values: [10, 0]}]}};
	const m = fem.FromSopy(sopy);
	const a = fem.Solve(m).nodes.ux[1], b = fem.Solve(sopy).nodes.ux[1], c = fem.Solve(fem.FromSopy(JSON.stringify(sopy))).nodes.ux[1];
	let path = "";
	try { fem.FromSopy({ProblemType: "x", Mesh: {}}); } catch (e) { path = e.errors[0].path; }
	let text = "";
	try { fem.FromSopy("{"); } catch (e) { text = e.name; }
	const th = fem.Solve({...fem.Beam({L: 2, n: 2}), problem: "thermomechanical", materials: {m: {E: 1000, alpha: 1e-4, k: 1, rho: 1, c: 1}}, sections: {s: {A: 1, Iz: 1}},
		supports: [{nodes: ["start"].length ? "start" : 0, fix: "fixed"}], temperatures: [{nodes: "all", T: 50}], analysis: {type: "thermomechanical", dt: 1, steps: 3, T0: 20, Tref: 20},
		output: {history: [{nodes: "end", fields: ["ux", "T"]}]}});
	[a, b, c, path, text, th.history[0].values[3][0], th.history[1].values[3][0]];`)
	if err != nil {
		t.Fatal(err)
	}
	got := v.Export().([]any)
	for i := 0; i < 3; i++ {
		if math.Abs(toF(got[i])-0.19142) > 1e-5 {
			t.Errorf("sopy: %v", got)
		}
	}
	if got[3] != "ProblemType" || got[4] != "FemError" || math.Abs(toF(got[5])-2*30e-4) > 1e-9 || toF(got[6]) != 50 {
		t.Errorf("got %v", got)
	}
}

// The files and the live updates of the viewer carry their model: the viewer sends it to the AI agent.
func TestFemViewerCarriesTheModel(t *testing.T) {
	vm, _ := femVM(t)
	v, err := vm.RunString(femCantilever + `
	const same = (m) => !!m && m.problem === "structural" && m.materials.m.E === 1000 && m.loads[0].fy === -10 && m.nodes.length === model.nodes.length;
	[same(fem.ToViewer(model).results.metadata.model), same(fem.ViewerUpdate(model).model)];`)
	if err != nil {
		t.Fatal(err)
	}
	if got := v.Export().([]any); got[0] != true || got[1] != true {
		t.Errorf("got %v", got)
	}
	// not a model larger than fem.MaxShownModelBytes
	if fem.ShownModel(map[string]any{"x": strings.Repeat("x", fem.MaxShownModelBytes)}) != nil {
		t.Error("a large model goes with the viewer's files")
	}
}

func TestFemSolveResults(t *testing.T) {
	vm, _ := femVM(t)
	v, err := vm.RunString(femCantilever + `
	const all = fem.Solve(model);
	const some = fem.Solve(model, {results: ["nodes.uy", "reactions"]});
	const out = [some.nodes.uy[2] === all.nodes.uy[2], some.nodes.ux === undefined, some.reactions.fy["0"] === all.reactions.fy["0"],
		some.summary === undefined, some.elements === undefined, some.problem, Array.isArray(some.warnings),
		fem.Solve(model, {}).summary !== undefined];
	for (const bad of [{results: ["node.uy"]}, {results: "nodes.uy"}, {result: ["nodes"]}, [1]]) {
		try { fem.Solve(model, bad); out.push("solved"); } catch (e) { out.push(e.errors[0].path); }
	}
	JSON.stringify(out);
	`)
	if err != nil {
		t.Fatal(err)
	}
	want := `[true,true,true,true,true,"structural",true,true,"results[0]","options.results","options.result","options"]`
	if v.String() != want {
		t.Errorf("got %s\nwant %s", v.String(), want)
	}
}

func TestFemEstimate(t *testing.T) {
	vm, _ := femVM(t)
	v, err := vm.RunString(`
	const model = {problem: "structural", mesh: {brick: {lx: 1, ly: 1, lz: 4, nx: 2, ny: 2, nz: 8}},
		materials: {m: {E: 2.1e11, nu: 0.3}}, properties: [{elements: "all", material: "m"}],
		supports: [{nodes: "bottom", fix: "fixed"}], loads: [{nodes: "top", fx: 1000}]};
	const e = fem.Estimate(model);
	[e.equations, e.solver, e.profile > e.equations, e.operations > 0, e.memoryMB > 0];`)
	if err != nil {
		t.Fatal(err)
	}
	// 3 × 3 × 9 nodes, the 9 of the bottom fixed: 3 × 72 equations
	// MUMPS is only in fem_runner: a model that asks for it does not validate in the pipelines
	refused, err := vm.RunString(`fem.Validate({...model, analysis: {type: "static", solver: "mumps"}})[0].path`)
	if err != nil || refused.String() != "analysis.solver" {
		t.Errorf("solver mumps in the pipelines: %v %v", refused, err)
	}
	if got := fmt.Sprint(v.Export()); got != "[216 skyline true true true]" {
		t.Errorf("estimate %s", got)
	}
}
