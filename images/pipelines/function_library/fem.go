package function_library

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/dop251/goja"

	"pipelines/common"
	"pipelines/fem"
)

// Fem is go.fem of the Function nodes' scripts: the finite element package
// pipelines/fem (its models and results are described in fem/FORMAT.md). Its
// errors are exceptions, with the list of mistakes of the model in "errors".
type Fem struct {
	node    common.Node
	fm      common.Manager
	timeout time.Duration

	// what SaveToSlide (fem_slide.go) does out of here
	slideState  func(ctx context.Context, t slideTarget, change func(*slideModelState) bool) error
	putSlide    func(ctx context.Context, t slideTarget, body map[string]any) (bool, error)
	removeSlide func(ctx context.Context, t slideTarget) (bool, error)
	// version "": the FEM model was removed (RemoveFromSlide)
	notifySlide func(t slideTarget, version string, update map[string]any) error
	listSlide   func(ctx context.Context, scope string) ([]string, error)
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
	// The script is interrupted at the timeout of the functions: a calculation
	// that goes on after it would be lost.
	if fm != nil {
		if t := time.Duration(fm.GetFunctionsTimeout()) * time.Millisecond; t > 0 && t < f.timeout {
			f.timeout = t
		}
	}
	return f
}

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

// Solve analyses a model: fem.Solve(model).
func (f *Fem) Solve(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	ctx, cancel := f.context()
	defer cancel()
	m, err := fem.Parse(argument(call, vm, 0))
	if err != nil {
		throwFem(vm, err)
	}
	r, err := fem.Solve(ctx, m, fem.Options{MaxMemoryMB: femMaxMemoryMB, Budget: femBudget})
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, r)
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
