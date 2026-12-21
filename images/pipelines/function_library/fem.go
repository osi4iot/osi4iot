package function_library

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"strings"
	"time"

	"github.com/dop251/goja"

	"github.com/osi4iot/fem_go_lib/fem"
	"pipelines/common"
)

// Fem is go.fem of the Function nodes' scripts: the package fem of fem_go_lib
// (its models and results are described in its fem/FORMAT.md). Its
// errors are exceptions, with the list of mistakes of the model in "errors".
type Fem struct {
	node    common.Node
	fm      common.Manager
	timeout time.Duration

	// what SaveToSlide (fem_slide.go) does out of here
	slideState  func(ctx context.Context, t slideTarget, change func(*slideModelState) bool) error
	putSlide    func(ctx context.Context, t slideTarget, files common.SlideFemFiles) (bool, error)
	removeSlide func(ctx context.Context, t slideTarget) (bool, error)
	// version "": the FEM model was removed (RemoveFromSlide)
	notifySlide func(t slideTarget, version string, update map[string]any) error
	listSlide   func(ctx context.Context, scope string) ([]string, error)
	// the scene of a slide, for FromScene: its file ("" none) and data
	sceneOf func(ctx context.Context, slide string) (string, []byte, error)
}

const (
	femTimeout     = 10 * time.Second
	femMaxMemoryMB = 512
	// a live update with its model (ViewerUpdate) at most
	femUpdateWithModelBytes = 850_000
)

// femBudget is shared by all the nodes and agents of this replica.
var femBudget = fem.SharedBudget

func NewFem(node common.Node, fm common.Manager) *Fem {
	f := &Fem{node: node, fm: fm, timeout: femTimeout}
	f.slideState, f.putSlide, f.removeSlide, f.notifySlide = f.modifySlideState, f.putSlideModel, f.removeSlideModel, f.notifySlideModel
	f.listSlide = f.slideFemModels
	f.sceneOf = f.slideScene
	// The script is interrupted at the timeout of the functions: a calculation
	// that goes on after it would be lost.
	if fm != nil {
		if t := time.Duration(fm.GetFunctionsTimeout()) * time.Millisecond; t > 0 && t < f.timeout {
			f.timeout = t
		}
	}
	return f
}

// SetFemTimeout changes the time limit of each call of f (tools that run a long analysis once, outside the
// pipelines). A function, not a method: the scripts see the methods of Fem, and must not raise their own limit.
func SetFemTimeout(f *Fem, d time.Duration) { f.timeout = d }

func throwFem(vm *goja.Runtime, err error) {
	e := vm.NewGoError(err)
	_ = e.Set("name", "FemError")
	_ = e.Set("message", err.Error())
	var v *fem.ValidationError
	list := []any{}
	if errors.As(err, &v) {
		for _, x := range v.Errors {
			list = append(list, map[string]any{"path": x.Path, "message": x.Message})
		}
	}
	_ = e.Set("errors", vm.ToValue(list))
	panic(e)
}

// argument reads the data of a script as decoded JSON.
func argument(call goja.FunctionCall, vm *goja.Runtime, i int) any {
	v, err := fem.Plain(call.Argument(i).Export())
	if err != nil {
		throwFem(vm, err)
	}
	return v
}

// plainValue gives a result to the script as plain objects and arrays.
func plainValue(vm *goja.Runtime, result any) goja.Value {
	data, err := json.Marshal(result)
	if err != nil {
		throwFem(vm, err)
	}
	var v any
	if err := json.Unmarshal(data, &v); err != nil {
		throwFem(vm, err)
	}
	return vm.ToValue(v)
}

// context ends at the time limit, and when the node stops.
func (f *Fem) context() (context.Context, context.CancelFunc) {
	parent := context.Background()
	if f.node != nil {
		if c := f.node.GetNodeContext(); c != nil {
			parent = c
		}
	}
	return context.WithTimeout(parent, f.timeout)
}

// Solve analyses a model: fem.Solve(model, {results?, timeLimit?}). results
// lists the parts of the result the script reads ("nodes.uz", "reactions"…):
// handing the whole result over costs about as much as solving a small model.
// timeLimit (seconds) lowers the time limit of this call, so that a script can
// share its time between several (a membrane analysis then gives the last load
// it reached; the others fail).
func (f *Fem) Solve(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	paths, picked, limit := solveResults(vm, call.Argument(1))
	ctx, cancel := f.context()
	defer cancel()
	if limit > 0 {
		var cancelLimit context.CancelFunc
		ctx, cancelLimit = context.WithTimeout(ctx, limit)
		defer cancelLimit()
	}
	m, err := fem.Parse(argument(call, vm, 0))
	if err != nil {
		throwFem(vm, err)
	}
	// kept for the export of the same model that usually follows (fem.ViewerUpdate, fem.ToViewer): it is not solved again
	r, err := fem.Solve(ctx, m, fem.Options{MaxMemoryMB: femMaxMemoryMB, Budget: femBudget, KeepForViewer: true})
	if err != nil {
		throwFem(vm, err)
	}
	if !picked {
		return plainValue(vm, r)
	}
	p, err := fem.PickResult(r, paths)
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, p)
}

// solveResults reads the options of fem.Solve: picked is false without
// results, when the whole result is given; limit 0 without timeLimit.
func solveResults(vm *goja.Runtime, options goja.Value) (paths []string, picked bool, limit time.Duration) {
	if goja.IsUndefined(options) || goja.IsNull(options) {
		return nil, false, 0
	}
	plain, err := fem.Plain(options.Export())
	if err != nil {
		throwFem(vm, err)
	}
	mistake := func(path, message string) {
		throwFem(vm, &fem.ValidationError{Errors: []fem.FieldError{{Path: path, Message: message}}})
	}
	o, ok := plain.(map[string]any)
	if !ok {
		mistake("options", "the options of fem.Solve are an object: {results: [\"nodes.uz\", …]}")
	}
	for k := range o {
		if k != "results" && k != "timeLimit" {
			mistake("options."+k, "fem.Solve has the options results and timeLimit")
		}
	}
	if v, has := o["timeLimit"]; has {
		t, ok := v.(float64)
		if !ok || !(t > 0) {
			mistake("options.timeLimit", "seconds (> 0); it can only lower the time limit of the call")
		}
		limit = time.Duration(t * float64(time.Second))
	}
	list, ok := o["results"]
	if !ok {
		return nil, false, limit
	}
	items, ok := list.([]any)
	if !ok {
		mistake("options.results", "a list of keys of the result, such as [\"nodes.uz\", \"reactions\"]")
	}
	for i, x := range items {
		s, ok := x.(string)
		if !ok {
			mistake(fmt.Sprintf("options.results[%d]", i), "a key of the result, such as \"nodes.uz\"")
		}
		paths = append(paths, s)
	}
	return paths, true, limit
}

// Check tells in what a model is not the structure that was asked for: fem.Check(model,
// {size, bars, load}) returns [{path, message}], empty when it is.
func (f *Fem) Check(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	ctx, cancel := f.context()
	defer cancel()
	m, err := fem.Parse(argument(call, vm, 0))
	if err != nil {
		throwFem(vm, err)
	}
	expected, err := fem.ReadExpected(argument(call, vm, 1))
	if err != nil {
		throwFem(vm, err)
	}
	wrong := m.Check(expected, nil)
	if len(wrong) == 0 && expected.Load != nil {
		r, err := fem.Solve(ctx, m, fem.Options{MaxMemoryMB: femMaxMemoryMB, Budget: femBudget})
		if err != nil {
			throwFem(vm, err)
		}
		wrong = m.Check(expected, r)
	}
	return plainValue(vm, wrong)
}

// ToViewer analyses a model and writes its files for the 3D viewer: fem.ToViewer(model,
// options) returns {glb (base64), results, layout, result}.
func (f *Fem) ToViewer(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	ctx, cancel := f.context()
	defer cancel()
	raw := argument(call, vm, 0)
	m, err := fem.Parse(raw)
	if err != nil {
		throwFem(vm, err)
	}
	x, err := fem.ExportViewer(ctx, m, fem.Options{MaxMemoryMB: femMaxMemoryMB, Budget: femBudget}, argument(call, vm, 1))
	if err != nil {
		throwFem(vm, err)
	}
	// the AI agent answers about the model the viewer shows (nodes/aiAgentFem.go, model_id "shown")
	x.Results.Metadata.Model = fem.ShownModel(raw)
	return plainValue(vm, x)
}

// SectionStresses analyses a static model and writes the stresses in some cross sections of its frames and trusses
// for the 3D viewer: fem.SectionStresses(model, sections, options), with sections {element, at, name} or a list of
// them, returns {glb (base64), results, layout, sections}, which SaveToSlide takes as a FEM model of its own.
func (f *Fem) SectionStresses(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	ctx, cancel := f.context()
	defer cancel()
	m, err := fem.Parse(argument(call, vm, 0))
	if err != nil {
		throwFem(vm, err)
	}
	if goja.IsUndefined(call.Argument(1)) || goja.IsNull(call.Argument(1)) {
		throwFem(vm, errors.New("fem.SectionStresses needs the sections: {element, at, name} or a list of them"))
	}
	x, err := fem.ExportSectionStresses(ctx, m, fem.Options{MaxMemoryMB: femMaxMemoryMB, Budget: femBudget}, argument(call, vm, 1), argument(call, vm, 2))
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, x)
}

// ViewerUpdate analyses a model and returns the message that shows it in the 3D viewer, in
// the place of the model saved in the slide: fem.ViewerUpdate(model, options), with the
// options of ToViewer. It goes in the payload of dtm2sim, as femModelUpdate.
func (f *Fem) ViewerUpdate(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	ctx, cancel := f.context()
	defer cancel()
	raw := argument(call, vm, 0)
	m, err := fem.Parse(raw)
	if err != nil {
		throwFem(vm, err)
	}
	u, err := fem.UpdateViewer(ctx, m, fem.Options{MaxMemoryMB: femMaxMemoryMB, Budget: femBudget}, argument(call, vm, 1))
	if err != nil {
		throwFem(vm, err)
	}
	// with its model, if the message still fits in NATS (1 MB, with the rest of the script's message)
	if model := fem.ShownModel(raw); model != nil {
		if whole, err := json.Marshal(u); err == nil && len(whole)+len(model) <= femUpdateWithModelBytes {
			u.Model = model
		}
	}
	return plainValue(vm, u)
}

// ReducedModel analyses a model for several values of its parameters and writes, for the 3D viewer, the few fields that
// give all those results and the ones between: fem.ReducedModel(cases, options), with cases [{parameters, model}],
// returns {glb (base64), results, layout, rom}. SaveToSlide takes it as what ToViewer returns.
func (f *Fem) ReducedModel(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	ctx, cancel := f.context()
	defer cancel()
	x, err := fem.ExportReduced(ctx, argument(call, vm, 0), fem.Options{MaxMemoryMB: femMaxMemoryMB, Budget: femBudget}, argument(call, vm, 1))
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, x)
}

// Points gives the points of a study, each once, with the value of every parameter: fem.Points(study), with study
// {parameters: [{name, units, default}], families: [{name, grid: {p_int: [200, 300]}}]} (fem_go_lib FORMAT.md §11.0c).
func (f *Fem) Points(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	points, err := fem.Points(argument(call, vm, 0))
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, points)
}

// ParametricModel analyses a model for each point of some variables and writes, for the 3D viewer, each result whole:
// fem.ParametricModel(study, points, options), with points [{parameters, model}] (those of fem.Points), returns {glb
// (base64), results, layout, points}. SaveToSlide takes it as what ToViewer returns; then femResultsParameters chooses
// the point, and the viewer interpolates between those calculated.
func (f *Fem) ParametricModel(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	ctx, cancel := f.context()
	defer cancel()
	x, err := fem.ExportParametric(ctx, argument(call, vm, 0), argument(call, vm, 1), fem.Options{MaxMemoryMB: femMaxMemoryMB, Budget: femBudget}, argument(call, vm, 2))
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, x)
}

// ReducedCoefficients gives the femResultsModalValues of a message for some parameters of a reduced model:
// fem.ReducedCoefficients(rom, {P: 1200}), with the rom that ReducedModel returns (it is small: it can be kept in
// kvStore).
func (f *Fem) ReducedCoefficients(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	var rom *fem.ReducedModel
	var parameters map[string]float64
	for i, to := range []any{&rom, &parameters} {
		data, err := json.Marshal(argument(call, vm, i))
		if err == nil {
			err = json.Unmarshal(data, to)
		}
		if err != nil {
			throwFem(vm, errors.New("fem.ReducedCoefficients needs the rom of fem.ReducedModel and its parameters: {P: 1200}"))
		}
	}
	q, err := fem.ReducedCoefficients(rom, parameters)
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, q)
}

// ViewerCoordinates turns the modal coordinates of an instant into the
// femResultsModalValues of a message: fem.ViewerCoordinates(q, layout), with the
// layout that ToViewer returns (it is small: it can be kept in kvStore).
func (f *Fem) ViewerCoordinates(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	var layout fem.ViewerLayout
	var q []float64
	for i, to := range []any{&q, &layout} {
		data, err := json.Marshal(argument(call, vm, i))
		if err == nil {
			err = json.Unmarshal(data, to)
		}
		if err != nil {
			throwFem(vm, errors.New("fem.ViewerCoordinates needs the modal coordinates (an array of numbers) and the layout of fem.ToViewer"))
		}
	}
	v, err := fem.ViewerCoordinates(q, layout)
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, v)
}

// FromSopy turns a model of sopy_fem into one of fem.Solve (which also takes it as
// it is): fem.FromSopy(json), with its object or its text.
func (f *Fem) FromSopy(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	v := argument(call, vm, 0)
	if text, ok := v.(string); ok {
		if err := json.Unmarshal([]byte(text), &v); err != nil {
			throwFem(vm, err)
		}
	}
	m, err := fem.FromSopy(v)
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, m)
}

// FromScene idealises the solids of a 3D scene as a structure (fem_go_lib fem/FORMAT.md §13): fem.FromScene(scene, options),
// with the scene of a slide of the digital twin ({slide}) or a glb (base64 text, ArrayBuffer or Uint8Array), and
// options {slenderness, shellSize, tolerance, solids, solidSize, roles, thicknesses, materials}. Returns {model, report}.
func (f *Fem) FromScene(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	ctx, cancel := f.context()
	defer cancel()
	glb, err := f.sceneData(ctx, call.Argument(0).Export())
	if err != nil {
		throwFem(vm, err)
	}
	var opts fem.SceneOptions
	if o := argument(call, vm, 1); o != nil {
		data, err := json.Marshal(o)
		if err != nil {
			throwFem(vm, err)
		}
		dec := json.NewDecoder(bytes.NewReader(data))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&opts); err != nil {
			throwFem(vm, fmt.Errorf("fem.FromScene options (slenderness, shellSize, tolerance, solids, solidSize, roles, thicknesses, materials, meshSizes, refine): %w", err))
		}
	}
	r, err := fem.FromScene(glb, opts)
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, r)
}

// sceneData is the glb that FromScene is given, or that of the slide it names.
func (f *Fem) sceneData(ctx context.Context, v any) ([]byte, error) {
	switch x := v.(type) {
	case []byte:
		return x, nil
	case goja.ArrayBuffer:
		return x.Bytes(), nil
	case string:
		data, err := base64.StdEncoding.DecodeString(strings.TrimSpace(x))
		if err != nil {
			return nil, errors.New("fem.FromScene: the glb as text must be base64")
		}
		return data, nil
	case map[string]any:
		slide, _ := x["slide"].(string)
		if !slideScope.MatchString(slide) || len(x) != 1 {
			return nil, errors.New("fem.FromScene: {slide} needs the id of a slide, and nothing else")
		}
		file, data, err := f.sceneOf(ctx, slide)
		if err != nil {
			return nil, fmt.Errorf("fem.FromScene: the scene of the slide %s: %w", slide, err)
		}
		if file == "" {
			return nil, fmt.Errorf("fem.FromScene: the slide %s has no 3D scene", slide)
		}
		if !strings.EqualFold(path.Ext(file), ".glb") {
			return nil, fmt.Errorf("fem.FromScene: the scene of the slide %s (%s) is not a .glb", slide, path.Base(file))
		}
		return data, nil
	}
	return nil, errors.New("fem.FromScene needs a scene: {slide: id}, or a glb as base64 text, ArrayBuffer or Uint8Array")
}

func (f *Fem) slideScene(ctx context.Context, slide string) (string, []byte, error) {
	if f.fm == nil || f.node == nil {
		return "", nil, errors.New("only the nodes of a digital twin read its slides")
	}
	return f.fm.SlideScene(ctx, f.node.GetGroupId(), f.node.GetDigitalTwinId(), slide)
}

// Validate lists the mistakes of a model, [{path, message}], without solving it.
func (f *Fem) Validate(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	list := []fem.FieldError{}
	_, err := fem.Parse(argument(call, vm, 0))
	var v *fem.ValidationError
	if errors.As(err, &v) {
		list = v.Errors
	} else if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, list)
}

// Estimate tells the size of a model without solving it: fem.Estimate(model) returns {equations, profile, entries,
// solver, memoryMB, matricesMB, elementsMB, limitMB, operations}, as this replica's go.fem would factorise it (by the
// skyline: MUMPS is only in fem_runner, which takes it from operations of 1e8).
func (f *Fem) Estimate(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	m, err := fem.Parse(argument(call, vm, 0))
	if err != nil {
		throwFem(vm, err)
	}
	e, err := fem.EstimateModel(m, fem.Options{MaxMemoryMB: femMaxMemoryMB})
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, e)
}

func (f *Fem) generate(name string, call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	mesh, err := fem.Generate(name, argument(call, vm, 0))
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, mesh)
}

// Beam generates a line of elements: fem.Beam({L, n, elemType, direction, origin}).
func (f *Fem) Beam(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return f.generate("beam", call, vm)
}

// Frame generates a building frame: fem.Frame({x, y, z, origin}).
func (f *Fem) Frame(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return f.generate("frame", call, vm)
}

// Truss generates a truss or a frame: fem.Truss({nodes, bars, elemType}).
func (f *Fem) Truss(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return f.generate("truss", call, vm)
}

// Rect generates a rectangle: fem.Rect({lx, ly, nx, ny, elemType, origin}).
func (f *Fem) Rect(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return f.generate("rect", call, vm)
}

// Brick generates a block of the 3D continuum: fem.Brick({lx, ly, lz, nx, ny, nz, elemType, origin}).
func (f *Fem) Brick(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return f.generate("brick", call, vm)
}

// Box generates a box of shells: fem.Box({lx, ly, lz, cell, nx, ny, nz, faces, opening, origin}).
func (f *Fem) Box(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return f.generate("box", call, vm)
}

func (f *Fem) sdof(call goja.FunctionCall, vm *goja.Runtime, run func(fem.SDOF) (*fem.SDOFResponse, error)) goja.Value {
	s, err := fem.ParseSDOF(argument(call, vm, 0))
	if err != nil {
		throwFem(vm, err)
	}
	r, err := run(s)
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, r)
}

// SdofDuhamel integrates a system of one degree of freedom, exactly for loads
// linear in each step: fem.SdofDuhamel({m, k, xi, dt, f or ag, u0, v0}).
func (f *Fem) SdofDuhamel(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return f.sdof(call, vm, fem.SDOF.Duhamel)
}

// SdofNewmark integrates it with Newmark (gamma 1/2 and beta 1/4 by default).
func (f *Fem) SdofNewmark(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	return f.sdof(call, vm, fem.SDOF.Newmark)
}

// Amplification is the dynamic factor D and the phase lag, in degrees, of a
// harmonic load: fem.Amplification(beta, xi) returns {D, phase}.
func (f *Fem) Amplification(beta, xi float64) map[string]float64 {
	d, phase := fem.Amplification(beta, xi)
	return map[string]float64{"D": d, "phase": phase}
}
