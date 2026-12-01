package nodes

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"

	"pipelines/common"
	"pipelines/fem"
)

// The finite element tools of an AI agent (package fem), in this process:
//   - fem_solver__solve analyses a model and gives a summary, never the whole
//     results; it keeps the model, so that the next call only sends what changes;
//   - fem_solver__chart draws something of a model, shown with the answer.
//
// They cost context in every request, so only the nodes that choose them
// ("fem_solver" in the "mcpServers" setting) have them: a node without the setting,
// which has all the servers, does not. The format of the models is in the built-in
// skill fem-modelling (admin_api's skill/builtinSkills.ts) and in fem/FORMAT.md.

const (
	femSolverServer   = "fem_solver"
	femToolPrefix     = femSolverServer + "__"
	femToolTimeout    = 60 * time.Second
	femToolMemoryMB   = 1024
	femMaxModelBytes  = 1 << 20
	femMaxModels      = 8
	femMaxListed      = 30
	femMaxResultBytes = 24 << 10
	femMaxChartLines  = 6000
)

// femTools are the tools of an agent, with its latest models.
type femTools struct {
	draw func(common.XYChart) (string, error)

	mu     sync.Mutex
	models map[string]map[string]any
	order  []string
}

func newFemTools(draw func(common.XYChart) (string, error)) *femTools {
	return &femTools{draw: draw, models: map[string]map[string]any{}}
}

func (f *femTools) tools() []interfaces.Tool {
	model := interfaces.ParameterSpec{Type: "string", Description: "The model, as JSON text."}
	id := interfaces.ParameterSpec{Type: "string", Description: "Instead of model: the model_id that an earlier call returned."}
	return []interfaces.Tool{
		&femTool{name: "solve", run: f.solve, params: map[string]interfaces.ParameterSpec{
			"model": model, "model_id": id,
			"changes":       {Type: "string", Description: "With model_id: JSON merge patch with only what changes (null removes a key; arrays are replaced whole)."},
			"expected_size": {Type: "array", Items: &interfaces.ParameterSpec{Type: "number"}, Description: "Overall size [x, y, z] of the structure that the USER described, worked out from the request and not from the model: 4 columns of 4 m in a square of 5 m: [5, 5, 4]; a beam of 6 m: [6, 0]. A model of another size is an error. Give it always with model."},
			"nodes":         {Type: "string", Description: `Nodes whose values are wanted, as a JSON selection: 3, [0,4], {"x":0}, "end".`},
			"elements":      {Type: "string", Description: "Elements whose values are wanted, as a JSON selection."},
		}, description: "Finite element analysis of a model you write: trusses, beams, frames, shells, plane stress or strain, heat conduction; " +
			"static, modal, harmonic, transient, thermal and thermomechanical. Returns summary.structure (what was analysed: compare it with the request), maxima, reactions, modes or peaks, and a model_id. " +
			"If you do not know the format of the models, load the skill fem-modelling first. Errors name the wrong field: correct it and call again. " +
			"Use consistent units (SI). For results already computed for the digital twin use fem_results instead."},
		&femTool{name: "chart", run: f.chart, params: map[string]interfaces.ParameterSpec{
			"model_id": {Type: "string", Description: "The model_id that fem_solver__solve returned.", Required: true},
			"kind": {Type: "string", Required: true, Enum: []interface{}{"deformed", "mode", "diagram", "history", "frequency_response"},
				Description: "deformed shape; vibration mode; diagram of an internal force along the bars; history of a transient; frequency response of a harmonic."},
			"field":    {Type: "string", Description: "diagram: N, Vy, Vz, T, My, Mz (default), ux, uy, uz."},
			"elements": {Type: "string", Description: "diagram: the bars, as a JSON selection (all by default)."},
			"mode":     {Type: "integer", Description: "mode: its number, from 1."},
			"title":    {Type: "string", Description: "Title of the chart, in the user's language."},
		}, description: "Draws a chart of a model already solved, shown to the user with your answer."},
	}
}

type femTool struct {
	name, description string
	params            map[string]interfaces.ParameterSpec
	run               func(ctx context.Context, args map[string]any) (any, error)
}

func (t *femTool) Name() string                                    { return femToolPrefix + t.name }
func (t *femTool) DisplayName() string                             { return t.Name() }
func (t *femTool) Internal() bool                                  { return false }
func (t *femTool) Description() string                             { return t.description }
func (t *femTool) Parameters() map[string]interfaces.ParameterSpec { return t.params }
func (t *femTool) Run(ctx context.Context, input string) (string, error) {
	return t.Execute(ctx, input)
}

func (t *femTool) Execute(ctx context.Context, text string) (string, error) {
	args := map[string]any{}
	if strings.TrimSpace(text) != "" {
		if err := json.Unmarshal([]byte(text), &args); err != nil {
			return "", fmt.Errorf("invalid arguments for %s: %w", t.Name(), err)
		}
	}
	for k := range args {
		if _, ok := t.params[k]; !ok {
			return "", fmt.Errorf("%s has no parameter %q", t.Name(), k)
		}
	}
	ctx, cancel := context.WithTimeout(ctx, femToolTimeout)
	defer cancel()
	out, err := t.run(ctx, args)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(out)
	if err != nil {
		return "", err
	}
	if len(data) > femMaxResultBytes {
		return "", fmt.Errorf("the answer is too long (%d bytes): ask for fewer nodes, elements or modes", len(data))
	}
	return string(data), nil
}

// femJSON reads an argument that is JSON text; some models send the object itself.
func femJSON(args map[string]any, key string) (any, error) {
	text, ok := args[key].(string)
	if !ok {
		return args[key], nil
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, nil
	}
	if len(text) > femMaxModelBytes {
		return nil, fmt.Errorf("%s is too long (more than %d bytes): use mesh to generate it", key, femMaxModelBytes)
	}
	var v any
	if err := json.Unmarshal([]byte(text), &v); err != nil {
		if key == "nodes" || key == "elements" {
			return text, nil // the name of a set, without quotes
		}
		return nil, fmt.Errorf("%s is not valid JSON: %v", key, err)
	}
	return v, nil
}

// mergePatch applies a JSON merge patch (RFC 7386), without changing its arguments.
func mergePatch(target, patch any) any {
	p, ok := patch.(map[string]any)
	if !ok {
		return patch
	}
	out := map[string]any{}
	if t, ok := target.(map[string]any); ok {
		for k, v := range t {
			out[k] = v
		}
	}
	for k, v := range p {
		if v == nil {
			delete(out, k)
		} else {
			out[k] = mergePatch(out[k], v)
		}
	}
	return out
}

// model reads the model of a call, and keeps it.
func (f *femTools) model(args map[string]any) (*fem.Model, string, error) {
	v, err := femJSON(args, "model")
	if err != nil {
		return nil, "", err
	}
	id, _ := args["model_id"].(string)
	changes, err := femJSON(args, "changes")
	if err != nil {
		return nil, "", err
	}
	raw, _ := v.(map[string]any)
	switch {
	case v != nil && raw == nil:
		return nil, "", errors.New("model must be a JSON object")
	case raw != nil && id != "":
		return nil, "", errors.New("give model or model_id, not both")
	case raw == nil && id == "":
		return nil, "", errors.New("model is required (or model_id)")
	case raw != nil && changes != nil:
		return nil, "", errors.New("changes goes with model_id")
	}
	if raw == nil {
		f.mu.Lock()
		raw = f.models[id]
		f.mu.Unlock()
		if raw == nil {
			return nil, "", fmt.Errorf("there is no model %q any more: send the whole model", id)
		}
		if changes != nil {
			patch, ok := changes.(map[string]any)
			if !ok {
				return nil, "", errors.New("changes must be a JSON object")
			}
			raw, _ = mergePatch(raw, patch).(map[string]any)
			id = ""
		}
	}
	m, err := fem.Parse(raw)
	if err != nil {
		return nil, "", err
	}
	if id == "" {
		if id, err = f.keep(raw); err != nil {
			return nil, "", err
		}
	}
	return m, id, nil
}

func (f *femTools) keep(model map[string]any) (string, error) {
	b := make([]byte, 4)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	id := "model_" + hex.EncodeToString(b)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.models[id] = model
	f.order = append(f.order, id)
	if len(f.order) > femMaxModels {
		delete(f.models, f.order[0])
		f.order = f.order[1:]
	}
	return id, nil
}

// forget drops a model that a call has just kept: one refused cannot be used later.
func (f *femTools) forget(args map[string]any, id string) {
	if args["model_id"] == id {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.models, id)
	f.order = slices.DeleteFunc(f.order, func(x string) bool { return x == id })
}

func femOptions() fem.Options {
	return fem.Options{MaxMemoryMB: femToolMemoryMB, Budget: fem.SharedBudget}
}

// sig rounds to 5 significant digits: the rest are only tokens.
func sig(v float64) float64 {
	if v == 0 || math.IsNaN(v) || math.IsInf(v, 0) {
		return v
	}
	r, err := strconv.ParseFloat(strconv.FormatFloat(v, 'g', 5, 64), 64)
	if err != nil {
		return v
	}
	return r
}

// rounded rounds every number of a result.
func rounded(v any) (any, error) {
	data, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var x any
	if err := json.Unmarshal(data, &x); err != nil {
		return nil, err
	}
	var walk func(any) any
	walk = func(x any) any {
		switch y := x.(type) {
		case float64:
			return sig(y)
		case []any:
			for i := range y {
				y[i] = walk(y[i])
			}
		case map[string]any:
			for k := range y {
				y[k] = walk(y[k])
			}
		}
		return x
	}
	return walk(x), nil
}

func (f *femTools) solve(ctx context.Context, args map[string]any) (any, error) {
	m, id, err := f.model(args)
	if err != nil {
		return nil, err
	}
	var nodes, elems []int
	for key, to := range map[string]*[]int{"nodes": &nodes, "elements": &elems} {
		v, err := femJSON(args, key)
		if err != nil {
			return nil, err
		}
		if v == nil {
			continue
		}
		if key == "nodes" {
			*to, err = m.SelectNodes(v)
		} else {
			*to, err = m.SelectElements(v)
		}
		if err != nil {
			return nil, err
		}
		if len(*to) > femMaxListed {
			return nil, fmt.Errorf("%s selects %d: ask for %d at most", key, len(*to), femMaxListed)
		}
	}
	if v, err := femJSON(args, "expected_size"); err != nil {
		return nil, err
	} else if v != nil {
		list, ok := v.([]any)
		size := make([]float64, len(list))
		for i, x := range list {
			n, isNumber := x.(float64)
			ok = ok && isNumber
			size[i] = n
		}
		if !ok {
			return nil, errors.New("expected_size must be an array of numbers: [x, y, z]")
		}
		if len(size) > 0 {
			if err := m.CheckSize(size); err != nil {
				f.forget(args, id)
				return nil, err
			}
		}
	}
	r, err := fem.Solve(ctx, m, femOptions())
	if err != nil {
		return nil, err
	}
	out := map[string]any{"model_id": id, "nodes": len(m.Nodes), "elements": m.Elements(), "free_dofs": r.FreeDOFs, "summary": r.Summary}
	if len(r.Warnings) > 0 {
		out["warnings"] = r.Warnings
	}
	if r.RigidBodyModes > 0 {
		out["rigid_body_modes"] = r.RigidBodyModes
	}
	if n := len(r.Time); n > 0 {
		out["time_range"] = []float64{r.Time[0], r.Time[n-1]}
	}
	// What is there: the static fields, or those of the last instant asked for.
	at, reactions, elements, gauss, shells := r.Nodes, r.Reactions, r.Elements, r.Gauss, r.Shells
	if n := len(r.Snapshots); n > 0 {
		s := r.Snapshots[n-1]
		at, reactions, elements, gauss, shells = s.Nodes, s.Reactions, s.Elements, s.Gauss, s.Shells
		out["values_at_time"] = s.Time
	}
	short := map[string]map[string]float64{}
	for k, v := range reactions {
		if len(v) <= 12 {
			short[k] = v
		}
	}
	if len(short) > 0 {
		out["reactions"] = short
	}
	if (len(nodes) > 0 || len(elems) > 0) && len(at) == 0 && len(r.Modes) == 0 {
		out["note"] = `The values of nodes and elements need "output": {"fields": "last"} in this analysis; histories are in summary.peaks.`
	}
	if len(nodes) > 0 && (len(at) > 0 || len(r.Modes) > 0) {
		list := map[string]map[string]any{}
		for _, n := range nodes {
			v := map[string]any{}
			for k, x := range at {
				v[k] = x[n]
			}
			for i, mode := range r.Modes {
				if i >= 10 {
					break
				}
				for k, x := range mode.Shape {
					v[fmt.Sprintf("mode%d_%s", i+1, k)] = x[n]
				}
			}
			list[strconv.Itoa(n)] = v
		}
		out["node_values"] = list
	}
	if len(elems) > 0 {
		list := map[string]map[string]any{}
		for _, k := range elems {
			v := map[string]any{}
			if elements != nil {
				if elements.Extremes != nil && elements.Extremes[k] != nil {
					v["extremes"] = elements.Extremes[k]
				} else if elements.N != nil && elements.N[k] != nil {
					v["N"] = elements.N[k]
				}
				for name, x := range map[string][]*float64{"stress": elements.Stress, "q": elements.Q, "I": elements.I} {
					if x != nil && x[k] != nil {
						v[name] = *x[k]
					}
				}
			}
			for name, x := range gauss {
				if x[k] != nil {
					v[name] = x[k]
				}
			}
			if shells != nil {
				for name, x := range map[string][][]float64{"Nx": shells.Nx, "Ny": shells.Ny, "Nxy": shells.Nxy, "Mx": shells.Mx, "My": shells.My, "Mxy": shells.Mxy} {
					if x != nil && x[k] != nil {
						v[name] = x[k]
					}
				}
				if shells.Top != nil && shells.Top.VonMises[k] != nil {
					v["vonMises_top"], v["vonMises_bottom"] = shells.Top.VonMises[k], shells.Bottom.VonMises[k]
				}
			}
			if len(v) > 0 {
				list[strconv.Itoa(k)] = v
			}
		}
		if len(list) > 0 {
			out["element_values"] = list
		}
	}
	return rounded(out)
}

func (f *femTools) chart(ctx context.Context, args map[string]any) (any, error) {
	if f.draw == nil {
		return nil, errors.New("charts are not available")
	}
	if id, _ := args["model_id"].(string); id == "" {
		return nil, errors.New("model_id is required")
	}
	m, id, err := f.model(map[string]any{"model_id": args["model_id"]})
	if err != nil {
		return nil, err
	}
	m.Stations = max(m.Stations, 40) // smooth lines
	title, _ := args["title"].(string)
	kind, _ := args["kind"].(string)
	c := common.XYChart{Title: title}
	info := map[string]any{"model_id": id}
	switch kind {
	case "deformed", "mode":
		err = femShapeChart(ctx, m, kind, args, &c, info)
	case "diagram":
		err = femDiagramChart(ctx, m, args, &c)
	case "history", "frequency_response":
		err = femSeriesChart(ctx, m, kind, &c)
	default:
		err = fmt.Errorf("kind must be deformed, mode, diagram, history or frequency_response, not %q", kind)
	}
	if err != nil {
		return nil, err
	}
	if r := []rune(c.Title); len(r) > 120 {
		c.Title = string(r[:120])
	}
	chart, err := f.draw(c)
	if err != nil {
		return nil, fmt.Errorf("the chart could not be drawn: %w", err)
	}
	info["chart_id"], info["title"] = chart, c.Title
	info["note"] = "The chart is drawn and will be shown with your answer, below its text. Comment on what it shows; do not link it or repeat its values in a table."
	return rounded(info)
}

func femShapeChart(ctx context.Context, m *fem.Model, kind string, args map[string]any, c *common.XYChart, info map[string]any) error {
	number := 1
	if v, ok := args["mode"].(float64); ok {
		number = int(v)
	}
	if kind == "mode" && m.Analysis == "static" {
		return errors.New(`the analysis is static: solve it with "analysis": {"type": "modal", …} first`)
	}
	d, err := fem.Draw(ctx, m, femOptions(), number)
	if err != nil {
		return err
	}
	if kind == "deformed" && d.Modes > 0 {
		return errors.New("this analysis has modes: draw one with kind mode")
	}
	if len(d.Lines) > femMaxChartLines {
		return fmt.Errorf("the model has too many lines to draw (%d; %d at most)", len(d.Lines), femMaxChartLines)
	}
	scale := 0.0
	if d.MaxDisp > 0 {
		scale = 0.1 * d.Size / d.MaxDisp
	}
	// Models in space are seen from a corner.
	project := func(p [3]float64) [2]float64 {
		if m.Dim == 2 {
			return [2]float64{p[0], p[1]}
		}
		const a = math.Pi / 6
		return [2]float64{(p[0] - p[1]) * math.Cos(a), (p[0]+p[1])*math.Sin(a) + p[2]}
	}
	var was, is [][][2]float64
	for _, l := range d.Lines {
		var a, b [][2]float64
		for i, p := range l.Points {
			q := p
			for k := range q {
				q[k] += scale * l.Disp[i][k]
			}
			a, b = append(a, project(p)), append(b, project(q))
		}
		was, is = append(was, a), append(is, b)
	}
	name := fmt.Sprintf("× %.3g", scale)
	if kind == "mode" {
		name = fmt.Sprintf("mode %d: %.4g Hz", number, d.Frequency)
		info["frequency_hz"] = d.Frequency
	} else {
		info["deformation_scale"], info["max_displacement"] = scale, d.MaxDisp
	}
	c.EqualAxes = true
	c.Series = []common.XYSeries{{Name: "undeformed", Lines: was, Muted: true, Dashed: true}, {Name: name, Lines: is}}
	if c.Title == "" {
		c.Title = "Deformed shape"
		if kind == "mode" {
			c.Title = fmt.Sprintf("Mode %d", number)
		}
	}
	return nil
}

func femDiagramChart(ctx context.Context, m *fem.Model, args map[string]any, c *common.XYChart) error {
	field, _ := args["field"].(string)
	if field == "" {
		field = "Mz"
	}
	sel, err := femJSON(args, "elements")
	if err != nil {
		return err
	}
	if sel == nil {
		sel = "all"
	}
	list, err := m.SelectElements(sel)
	if err != nil {
		return err
	}
	r, err := fem.Solve(ctx, m, femOptions())
	if err != nil {
		return err
	}
	e := r.Elements
	if n := len(r.Snapshots); n > 0 {
		e = r.Snapshots[n-1].Elements
	}
	if e == nil {
		return errors.New(`there are no forces to draw: diagrams are for bars, trusses and frames (and need "output": {"fields": "last"} in a transient)`)
	}
	values := map[string][][]float64{"N": e.N, "Vy": e.Vy, "Vz": e.Vz, "T": e.T, "My": e.My, "Mz": e.Mz, "ux": e.Ux, "uy": e.Uy, "uz": e.Uz}[field]
	// Bars that follow one another are drawn as one line.
	var lines []common.XYSeries
	x0, last := 0.0, -1
	for _, k := range list {
		if values == nil || values[k] == nil {
			continue
		}
		n := m.ElementNodes(k)
		if len(lines) == 0 || n[0] != last {
			x0 = 0
			lines = append(lines, common.XYSeries{Name: fmt.Sprintf("bar %d", k), Lines: [][][2]float64{nil}})
		} else {
			lines[len(lines)-1].Name = strings.Split(lines[len(lines)-1].Name, "–")[0] + fmt.Sprintf("–%d", k)
		}
		line := &lines[len(lines)-1].Lines[0]
		for i, x := range e.X[k] {
			*line = append(*line, [2]float64{x0 + x, values[k][min(i, len(values[k])-1)]})
		}
		x0 += e.X[k][len(e.X[k])-1]
		last = n[1]
	}
	if len(lines) == 0 {
		return fmt.Errorf("those elements have no %s", field)
	}
	if len(lines) > 6 {
		return fmt.Errorf("there are %d separate bars: choose 6 at most with elements", len(lines))
	}
	c.XLabel, c.YLabel, c.Series = "x", field, lines
	if len(lines) == 1 {
		c.Series[0].Name = ""
	}
	if c.Title == "" {
		c.Title = field
	}
	return nil
}

func femSeriesChart(ctx context.Context, m *fem.Model, kind string, c *common.XYChart) error {
	r, err := fem.Solve(ctx, m, femOptions())
	if err != nil {
		return err
	}
	x, label := r.Time, "t (s)"
	if kind == "frequency_response" {
		x, label = r.Frequencies, "f (Hz)"
		c.LogY = true
	}
	if len(x) == 0 {
		return fmt.Errorf("the analysis is not of that kind: %s needs %s", kind,
			map[string]string{"history": "a transient", "frequency_response": "a harmonic analysis"}[kind])
	}
	for _, h := range r.History {
		values := h.Values
		ids, what := h.Nodes, "node"
		if kind == "frequency_response" {
			values = h.Amplitude
		}
		if len(ids) == 0 {
			ids, what = h.Elements, "element"
		}
		for j, id := range ids {
			if len(c.Series) >= 6 {
				return errors.New("there are too many histories to draw: 6 at most (see output.history)")
			}
			var line [][2]float64
			step := max(1, len(x)/4000)
			for i := 0; i < len(x); i += step {
				line = append(line, [2]float64{x[i], values[i][j]})
			}
			c.Series = append(c.Series, common.XYSeries{Name: fmt.Sprintf("%s, %s %d", h.Field, what, id), Lines: [][][2]float64{line}})
		}
	}
	fields := map[string]bool{}
	for _, h := range r.History {
		fields[h.Field] = true
	}
	names := make([]string, 0, len(fields))
	for k := range fields {
		names = append(names, k)
	}
	sort.Strings(names)
	c.XLabel, c.YLabel = label, strings.Join(names, ", ")
	if c.Title == "" {
		c.Title = "History"
		if kind == "frequency_response" {
			c.Title = "Frequency response"
		}
	}
	return nil
}

// localTools are the tools of this process: the AI Tool nodes of the pipeline and,
// if the node chose them, the finite element ones.
func (n *AiAgentNode) localTools() []interfaces.Tool {
	tools := n.flowTools()
	if n.femTools != nil {
		tools = append(tools, n.femTools.tools()...)
	}
	return tools
}
