package nodes

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"

	"github.com/osi4iot/fem_go_lib/fem"
	"pipelines/common"
	"pipelines/function_library"
)

// The finite element tools of an AI agent (package fem), in this process:
//   - fem_solver__solve analyses a model and gives a summary, never the whole
//     results; it keeps the model, so that the next call only sends what changes;
//   - fem_solver__chart draws something of a model, shown with the answer.
//
// They cost context in every request, so only the nodes that choose them
// ("fem_solver" in the "mcpServers" setting) have them: a node without the setting,
// which has all the servers, does not. The format of the models is in the built-in
// skill fem-modelling (admin_api's skill/builtinSkills.ts) and in fem/FORMAT.md of fem_go_lib.

const (
	femSolverServer   = "fem_solver"
	femToolPrefix     = femSolverServer + "__"
	femToolTimeout    = 60 * time.Second
	femLongTimeout    = 5 * time.Minute  // of a transient by the explicit method, which takes thousands of small steps
	femShowTimeout    = 60 * time.Second // to show a model solved, apart from what it took
	femToolMemoryMB   = 1024
	femMaxModelBytes  = 1 << 20
	femMaxModels      = 8 // of each user
	femMaxAllModels   = 200
	femMaxListed      = 30
	femMaxResultBytes = 24 << 10
	femMaxChartLines  = 6000
)

// femTools are the tools of an agent, with its latest models.
type femTools struct {
	draw func(common.XYChart) (string, error)

	user func() string // who asked the prompt being answered
	// show puts a model just solved in the 3D viewer, with a flow of the pipeline, and the cross sections whose
	// stresses are drawn (fem.SectionStresses; none: empty); nil: the node has none. taken: the flow takes them
	show   func(ctx context.Context, model map[string]any, sections []any) (*function_library.AgentShown, error)
	asText bool // the models are given as text: the LLM does not take free objects
	// scene reads the glb of the 3D scene the user sees (fem_solver__from_scene); nil: the tool is not offered
	scene func(ctx context.Context) (file string, glb []byte, err error)

	// attached reads the model of a JSON file that the user attached to the chat (aiAgentFemFile.go); nil: none
	attached func(ctx context.Context, user, file string) (map[string]any, error)
	// jobs sends models to fem_runner (aiAgentFemJobs.go); nil: fem_solver__submit and fem_solver__job are not offered
	jobs femJobAccess

	mu     sync.Mutex
	models map[string]femKept
	order  []string
	last   map[string]string // the last model solved of each user
	// the model of the 3D viewer of each user, sent with the prompt (fem.ShownModel): model_id "shown"
	shown map[string]map[string]any
	// the cross sections whose stresses each user asked for: computed with each model solved, until other ones are
	// asked for or a new model is written whole; drawn in the 3D viewer only for the users in drawn (draw_sections)
	sections map[string][]any
	drawn    map[string]bool
}

// femKept is a model of a user: nobody else can use it.
type femKept struct {
	user  string
	model map[string]any
	about string
	// it is (or comes from) the model the viewer shows: it is not put in the viewer again
	shown bool
}

const (
	femLast  = "last"  // as model_id: the last model solved
	femShown = "shown" // as model_id: the model the user's 3D viewer shows
)

func (f *femTools) currentUser() string {
	if f.user == nil {
		return ""
	}
	return f.user()
}

func newFemTools(draw func(common.XYChart) (string, error)) *femTools {
	return &femTools{draw: draw, models: map[string]femKept{}, last: map[string]string{}, shown: map[string]map[string]any{}, sections: map[string][]any{}, drawn: map[string]bool{}}
}

func (f *femTools) tools() []interfaces.Tool {
	object, kind := "object", ""
	if f.asText {
		object, kind = "string", ", as JSON text"
	}
	model := interfaces.ParameterSpec{Type: object, Description: "The model" + kind + ": a whole one (problem, mesh, materials, sections, supports, loads…), never empty."}
	id := interfaces.ParameterSpec{Type: "string", Description: "Instead of model: an earlier model_id, \"last\" (the last solved, also before) or \"shown\" (the one in the 3D viewer), or \"attached:…\" (a JSON file)."}
	tools := []interfaces.Tool{
		&femTool{name: "solve", run: f.solve, limit: femLongTimeout + femShowTimeout, params: map[string]interfaces.ParameterSpec{
			"model": model, "model_id": id,
			"changes":         {Type: object, Description: "With model_id: JSON merge patch" + kind + " with only what changes (null removes a key; arrays are replaced whole)."},
			"expected_size":   {Type: "array", Items: &interfaces.ParameterSpec{Type: "number"}, Description: "Required with model. Overall size [x, y, z] that the USER described, not that of the model: 4 columns of 4 m in a square of 5 m: [5, 5, 4]; a beam of 6 m: [6, 0]."},
			"expected_bars":   {Type: "integer", Description: "Required with model if it has several bars: how many (columns, beams, braces…) the USER described. A column counts once for each storey and a beam once for each bay."},
			"expected_points": {Type: "string", Description: "Required with model if it has concentrated loads. Where the USER said, from the lower left corner, as JSON text: in the middle of the beam of a portal of 5 m x 2.5 m: [[2.5, 2.5]]."},
			"expected_lines":  {Type: "string", Description: "The same for distributed loads on bars, as stretches: all the beam of that portal: [[[0, 2.5], [5, 2.5]]]."},
			"expected_load":   {Type: "array", Items: &interfaces.ParameterSpec{Type: "number"}, Description: "Static analyses: total of the loads [fx, fy, fz], from the request: 50 kN/m on 4 beams of 3 m: [0, 0, -600000]."},
			"nodes":           {Type: "string", Description: `Nodes whose values are wanted, as a JSON selection: 3, [0,4], {"x":0}, "end".`},
			"elements":        {Type: "string", Description: "Elements whose values are wanted, as a JSON selection."},
			"sections":        {Type: "string", Description: `Static: cross sections for their stresses, JSON [{"point":[x,y]}]; kept, "[]" removes.`},
			"draw_sections":   {Type: "boolean", Description: "true: draw the sections in 3D, only if the user asks."},
		}, description: "Finite element analysis of a model you write: trusses, beams, frames, shells, plane problems, heat conduction; " +
			"static, modal, harmonic, transient, thermal and thermomechanical. Returns summary.structure (compare it with the request), maxima, reactions, modes or peaks, and a model_id. " +
			"For the format of the models, load the skill fem-modelling first. Errors name the wrong field. " +
			"Use consistent units (SI). For other results of the digital twin use fem_results."},
		&femTool{name: "chart", run: f.chart, params: map[string]interfaces.ParameterSpec{
			"model_id": {Type: "string", Description: "The model_id that fem_solver__solve returned, or \"last\".", Required: true},
			"kind": {Type: "string", Required: true, Enum: []any{"deformed", "mode", "diagram", "history", "frequency_response"},
				Description: "deformed shape; vibration mode; diagram of an internal force along the bars; history of a transient; frequency response of a harmonic."},
			"field":    {Type: "string", Description: "diagram: N, Vy, Vz, T, My, Mz (default), ux, uy, uz."},
			"elements": {Type: "string", Description: "diagram: the bars, as a JSON selection (all by default)."},
			"mode":     {Type: "integer", Description: "mode: its number, from 1."},
			"title":    {Type: "string", Description: "Title of the chart, in the user's language."},
		}, description: "Draws a chart of a model already solved, shown to the user with your answer."},
	}
	if f.scene != nil {
		tools = append(tools, f.fromSceneTool())
	}
	if f.jobs != nil {
		tools = append(tools, f.jobTools()...)
	}
	return tools
}

type femTool struct {
	name, description string
	prefix            string // of the name: "" femToolPrefix
	params            map[string]interfaces.ParameterSpec
	limit             time.Duration // 0: femToolTimeout
	run               func(ctx context.Context, args map[string]any) (any, error)
}

func (t *femTool) Name() string                                    { return cmp.Or(t.prefix, femToolPrefix) + t.name }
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
			return "", fmt.Errorf("invalid arguments for %s: %v", t.Name(), explainJSON(text, err))
		}
	}
	for k := range args {
		if _, ok := t.params[k]; !ok {
			return "", fmt.Errorf("%s has no parameter %q", t.Name(), k)
		}
	}
	limit := t.limit
	if limit == 0 {
		limit = femToolTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, limit)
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
		return nil, fmt.Errorf("%s is not valid JSON: %v", key, explainJSON(text, err))
	}
	return v, nil
}

// explainJSON tells what is wrong in a JSON text, so that who wrote it can correct it:
// where it ends and what is not closed, or what is around the mistake. It is not
// completed here: what is missing could be more than a brace.
func explainJSON(text string, err error) error {
	text = strings.TrimSpace(text)
	tail := func(s string, n int) string {
		if r := []rune(s); len(r) > n {
			return "…" + string(r[len(r)-n:])
		}
		return s
	}
	var open []byte
	quoted, escaped := false, false
	for i := 0; i < len(text); i++ {
		c := text[i]
		switch {
		case escaped:
			escaped = false
		case quoted && c == '\\':
			escaped = true
		case c == '"':
			quoted = !quoted
		case quoted:
		case c == '{':
			open = append(open, '}')
		case c == '[':
			open = append(open, ']')
		case (c == '}' || c == ']') && len(open) > 0 && open[len(open)-1] == c:
			open = open[:len(open)-1]
		}
	}
	var syntax *json.SyntaxError
	if !errors.As(err, &syntax) {
		return err
	}
	if syntax.Offset >= int64(len(text)) && (len(open) > 0 || quoted) {
		slices.Reverse(open)
		what := "to close, in this order: " + string(open)
		if quoted {
			what = "the text in quotes is not closed; then, " + what
		}
		return fmt.Errorf("it is incomplete. It ends in «%s»; %s. Do not send the same text again: write it whole, and shorter (mesh.frame, mesh.beam, sets)", tail(text, 60), what)
	}
	at := min(int(syntax.Offset), len(text))
	rest := []rune(strings.ToValidUTF8(text[at:], ""))
	return fmt.Errorf("%v, after «%s» and before «%s»", err, tail(strings.ToValidUTF8(text[:at], ""), 60), string(rest[:min(len(rest), 30)]))
}

// mergePatch applies a JSON merge patch (RFC 7386), without changing its arguments.
func mergePatch(target, patch any) any {
	p, ok := patch.(map[string]any)
	if !ok {
		return patch
	}
	out := map[string]any{}
	if t, ok := target.(map[string]any); ok {
		maps.Copy(out, t)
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
func (f *femTools) model(ctx context.Context, args map[string]any) (*fem.Model, string, error) {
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
	// some models send the parameters they do not use, empty
	if patch, ok := changes.(map[string]any); ok && len(patch) == 0 {
		changes = nil
	}
	if raw != nil && len(raw) == 0 {
		if id == "" {
			return nil, "", errors.New("the model is empty: write it whole (problem, mesh, materials, sections, supports, loads), or give model_id")
		}
		v, raw = nil, nil
	}
	fromShown := false
	if raw == nil {
		attached, is, err := f.attachedModel(ctx, id)
		if err != nil {
			return nil, "", err
		}
		if is {
			raw, id = attached, ""
			if changes != nil {
				patch, ok := changes.(map[string]any)
				if !ok {
					return nil, "", errors.New("changes must be a JSON object")
				}
				raw, _ = mergePatch(raw, patch).(map[string]any)
				changes = nil
			}
		}
	}
	if id == femShown && raw == nil {
		shown := f.shownOf(f.currentUser())
		if shown == nil {
			return nil, "", errors.New(`the 3D viewer does not show a model of fem_solver now: for its results use fem_results`)
		}
		raw, id, fromShown = shown, "", true
		if changes != nil {
			patch, ok := changes.(map[string]any)
			if !ok {
				return nil, "", errors.New("changes must be a JSON object")
			}
			raw, _ = mergePatch(raw, patch).(map[string]any)
			changes = nil
		}
	}
	if id == femLast && raw == nil {
		f.mu.Lock()
		id = f.last[f.currentUser()]
		f.mu.Unlock()
		if id == "" {
			return nil, "", errors.New("there is no last model: send the whole model")
		}
	}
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
		fromShown = f.isShown(id)
		if raw = f.modelOf(id); raw == nil {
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
		if id, err = f.keep(raw, fromShown); err != nil {
			return nil, "", err
		}
	}
	return m, id, nil
}

// setShown keeps the model a user's viewer shows, sent with the prompt; nil: it shows none of fem_solver.
func (f *femTools) setShown(user string, v any) {
	if f == nil || user == anonymousChatUser {
		return
	}
	model, _ := v.(map[string]any)
	if model != nil {
		if b, err := json.Marshal(model); err != nil || len(b) > femMaxModelBytes {
			model = nil
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if model == nil {
		delete(f.shown, user)
	} else {
		f.shown[user] = model
	}
}

func (f *femTools) shownOf(user string) map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.shown[user]
}

func (f *femTools) isShown(id string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.models[id].shown
}

func (f *femTools) keep(model map[string]any, shown bool) (string, error) {
	b := make([]byte, 4)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	id := "model_" + hex.EncodeToString(b)
	user := f.currentUser()
	f.mu.Lock()
	defer f.mu.Unlock()
	f.models[id] = femKept{user: user, model: model, shown: shown}
	f.order = append(f.order, id)
	own := 0
	for _, x := range f.order {
		if f.models[x].user == user {
			own++
		}
	}
	if own > femMaxModels {
		f.drop(f.order[slices.IndexFunc(f.order, func(x string) bool { return f.models[x].user == user })])
	}
	if len(f.order) > femMaxAllModels {
		f.drop(f.order[0])
	}
	return id, nil
}

// drop forgets a model. Called with mu held.
func (f *femTools) drop(id string) {
	if user := f.models[id].user; f.last[user] == id {
		delete(f.last, user)
	}
	delete(f.models, id)
	f.order = slices.DeleteFunc(f.order, func(x string) bool { return x == id })
}

// modelOf is a model of who asks; nil if it is not there.
func (f *femTools) modelOf(id string) map[string]any {
	user := f.currentUser()
	f.mu.Lock()
	defer f.mu.Unlock()
	if x, ok := f.models[id]; ok && x.user == user {
		return x.model
	}
	return nil
}

// solved notes the last model that a user has solved, and what it is.
func (f *femTools) solved(id string, m *fem.Model) {
	f.mu.Lock()
	defer f.mu.Unlock()
	x, ok := f.models[id]
	if !ok {
		return
	}
	s := m.Structure()
	about := []string{m.Analysis}
	for t, n := range s.Elements {
		about = append(about, fmt.Sprintf("%d %s", n, t))
	}
	sort.Strings(about[1:])
	x.about = fmt.Sprintf("%s, size %v", strings.Join(about, ", "), s.Size)
	f.models[id] = x
	f.last[x.user] = id
}

// context tells the agent, with a question, the last model of who asks: the conversation
// only keeps the texts, not what the tools returned. simulator: the slide the question comes from has a simulator,
// whose inputs change the model on the screen (they are not changed with fem_solver).
func (f *femTools) context(user string, simulator bool) string {
	if f == nil || user == anonymousChatUser {
		return ""
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	id := f.last[user]
	shown := ""
	if f.shown[user] != nil {
		shown = "[Finite elements: the 3D viewer shows a model of fem_solver: to answer about it (maxima, reactions, values at nodes or elements, what changes if a load changes) call fem_solver__solve with model_id \"shown\" (and changes for a variant, which is not shown); use its results, not fem_results.]\n\n"
	}
	sim := ""
	if simulator {
		sim = "[Finite elements: the slide shown has a simulator (its inputs are in the \"[Viewer: ...]\" note). A request to change one of them (a load, a length, a section… of what the slide shows: \"cambia la longitud a 5 m\", \"aumenta a cincuenta\") is uiOpts digitalTwinSimulatorState, which recomputes the model on the screen: do not call fem_solver__solve for it, neither with \"shown\" nor with the last model solved, which is not the one of the slide.]\n\n"
	}
	if id == "" {
		return sim + shown
	}
	change := "To change"
	sceneNote := ""
	if _, ok := f.models[id].model["scene"]; ok {
		sceneNote = " It was built from the scene: to mesh it again (sizes, zones) or change a thickness, a role or a material of the scene, call fem_solver__from_scene with like \"last\" and only that, then solve the new model_id."
	}
	if simulator {
		change = "Only when the user speaks of that model and not of what the slide shows: to change"
	}
	return sim + shown + fmt.Sprintf("[Finite elements: the last model solved for this user is model_id %q (%s). %s something of it (loads, material, sections, supports, dimensions) call fem_solver__solve with that model_id and changes, without asking for permission: do not write it again. "+
		"To see another result of the model that is already in the 3D viewer, change the viewer (uiOpts) and solve nothing.%s%s]\n\n", id, f.models[id].about, change, sceneNote, f.sectionsNote(user))
}

// sectionsNote tells the agent the sections kept for a user. Called with mu held.
func (f *femTools) sectionsNote(user string) string {
	list := f.sections[user]
	if len(list) == 0 {
		return ""
	}
	b, _ := json.Marshal(list)
	drawn := "not drawn: if the user asks to see them in the 3D model, call fem_solver__solve with model_id \"last\" and draw_sections true (uiOpts cannot show them, and no other result is them)"
	if f.drawn[user] {
		drawn = "drawn in the 3D viewer"
	}
	return fmt.Sprintf(" The stresses of the cross sections %s are computed with each solve, %s; give sections to change them, or \"[]\" to remove them.", b, drawn)
}

// expandModels puts the models in the place of their model_id, in the arguments for a
// flow (AI Tool node): it is the agent who keeps them.
func (f *femTools) expandModels(ctx context.Context, args map[string]any) error {
	if f == nil {
		return nil
	}
	for k, v := range args {
		id, _ := v.(string)
		model, is, err := f.attachedModel(ctx, id)
		if err != nil {
			return fmt.Errorf("%s: %w", k, err)
		}
		if !is {
			if !femModelID.MatchString(strings.TrimSpace(id)) {
				continue
			}
			model = f.modelOf(strings.TrimSpace(id))
		}
		if model == nil {
			return fmt.Errorf("%s: there is no model %q any more: send the whole model", k, id)
		}
		data, err := json.Marshal(model)
		if err != nil {
			return err
		}
		args[k] = string(data)
	}
	return nil
}

var femModelID = regexp.MustCompile(`^model_[0-9a-f]{8}$`)

// femExpected reads what the user described, and checks that the model is of it. The
// agent must say it: a model that is not the one asked for solves as well as any other.
func femExpected(m *fem.Model, args map[string]any) (fem.Expected, error) {
	given := map[string]any{}
	for key, name := range map[string]string{"expected_size": "size", "expected_bars": "bars", "expected_load": "load", "expected_points": "points", "expected_lines": "lines"} {
		v, err := femJSON(args, key)
		if err != nil {
			return fem.Expected{}, err
		}
		if list, isList := v.([]any); v != nil && !(isList && len(list) == 0) {
			given[name] = v
		}
	}
	x, err := fem.ReadExpected(given)
	if err != nil {
		return x, err
	}
	if whole(args["model"]) {
		if x.Size == nil {
			return x, errors.New("expected_size is required with model: the overall size of what the user described")
		}
		if x.Bars == nil && m.Bars() > 1 {
			return x, errors.New("expected_bars is required with a model of several bars: how many the user described")
		}
		if err := femWrong(m.Check(x, nil)); err != nil {
			return x, err
		}
		if n := m.PointLoads(); x.Points == nil && n > 0 && n <= 20 {
			return x, errors.New("expected_points is required with a model that has concentrated loads: where the user said that they are, as [[x, y], …]")
		}
		if n := m.LineLoads(); x.Lines == nil && n > 0 && n <= 20 {
			return x, errors.New("expected_lines is required with a model that has distributed loads on bars: the stretches that the user said, as [[[x, y], [x, y]], …]")
		}
	}
	// in a variant, what it changes
	if changes, _ := femJSON(args, "changes"); changes != nil {
		c, _ := changes.(map[string]any)
		_, loads := c["loads"]
		if n := m.PointLoads(); loads && x.Points == nil && n > 0 && n <= 20 {
			return x, errors.New("expected_points is required when changes has loads and there are concentrated ones: where the user said that they are, as [[x, y], …]")
		}
		if n := m.LineLoads(); loads && x.Lines == nil && n > 0 && n <= 20 {
			return x, errors.New("expected_lines is required when changes has loads and there are distributed ones on bars: the stretches that the user said, as [[[x, y], [x, y]], …]")
		}
		for _, k := range []string{"mesh", "nodes", "elements"} {
			if _, is := c[k]; is && x.Size == nil {
				return x, errors.New("expected_size is required when changes has " + k + ": the overall size of what the user described")
			}
		}
	}
	return x, femWrong(m.Check(x, nil))
}

// whole tells whether a model comes in a call; some models send an empty one.
func whole(v any) bool {
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x) != "" && strings.TrimSpace(x) != "{}"
	case map[string]any:
		return len(x) > 0
	}
	return v != nil
}

func femWrong(list []fem.FieldError) error {
	if len(list) == 0 {
		return nil
	}
	var text []string
	for _, x := range list {
		text = append(text, "- "+x.Message)
	}
	return errors.New("the model was not accepted. Compare it with the request and correct what is wrong, the model or the expected_ values:\n" +
		strings.Join(text, "\n") + "\nFor frames of columns and beams use mesh.frame, with its sets (base, columns, beams…), and for concentrated loads {\"point\": [x, y], \"fy\": …}.")
}

// forget drops a model that a call has just kept: one refused cannot be used later.
func (f *femTools) forget(args map[string]any, id string) {
	if args["model_id"] == id {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.drop(id)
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

// sectionsAsked reads the sections of a call: asked is false when the call does not give them.
func sectionsAsked(args map[string]any) (list []any, asked bool, err error) {
	if _, ok := args["sections"]; !ok {
		return nil, false, nil
	}
	v, err := femJSON(args, "sections")
	if err != nil {
		return nil, false, err
	}
	switch x := v.(type) {
	case nil:
		return nil, true, nil
	case []any:
		return x, true, nil
	case map[string]any:
		return []any{x}, true, nil
	}
	return nil, false, errors.New(`sections must be a JSON list of {"element", "at", "name"}`)
}

// wholeModel tells whether the call brings another model, written whole or attached (not one solved before)
func wholeModel(args map[string]any) bool {
	if id, _ := args["model_id"].(string); strings.HasPrefix(strings.TrimSpace(id), femAttached) {
		return true // another model too: a file of the chat
	}
	v, _ := femJSON(args, "model")
	m, ok := v.(map[string]any)
	return ok && len(m) > 0
}

func (f *femTools) solve(ctx context.Context, args map[string]any) (any, error) {
	asked, hasSections, err := sectionsAsked(args)
	if err != nil {
		return nil, err
	}
	m, id, err := f.model(ctx, args)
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
	expected, err := femExpected(m, args)
	if err != nil {
		f.forget(args, id)
		return nil, err
	}
	opt := femOptions()
	// it is exported again for the viewer: it takes this solution
	opt.KeepForViewer = f.show != nil
	limit := femToolTimeout
	if m.Explicit() {
		limit = femLongTimeout
	}
	solveCtx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	r, err := fem.Solve(solveCtx, m, opt)
	if fem.TooLarge(err) || (err != nil && errors.Is(solveCtx.Err(), context.DeadlineExceeded)) {
		server := ""
		if f.jobs != nil {
			server = fmt.Sprintf(", or, if the user wants this mesh, send it to the calculation server with fem_solver__submit (model_id %q)", id)
		}
		return nil, fmt.Errorf("%w. Make the mesh coarser: a model of fem_solver__from_scene, build it again (like its model_id) "+
			"with larger sizes in mesh, or smaller zones (a fine band all around a tank is costly), or without them%s; tell the user", err, server)
	}
	if err != nil {
		return nil, err
	}
	if err := femWrong(m.Check(expected, r)); err != nil {
		f.forget(args, id)
		return nil, err
	}
	f.solved(id, m)
	user := f.currentUser()
	draw, drawGiven := args["draw_sections"].(bool)
	f.mu.Lock()
	if hasSections || wholeModel(args) {
		// other sections: drawn only if asked again
		f.sections[user], f.drawn[user] = asked, false
	}
	if drawGiven {
		f.drawn[user] = draw
	}
	if len(f.sections[user]) == 0 {
		delete(f.sections, user)
		delete(f.drawn, user)
	}
	sections, drawSections := f.sections[user], f.drawn[user]
	f.mu.Unlock()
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
	// the forces of the springs of the nodes (those of the foundations are in summary.springs)
	if springs := r.SpringReactions; len(springs) > 0 && len(r.Snapshots) == 0 {
		short := map[string]map[string]float64{}
		for k, v := range springs {
			if len(v) <= 12 {
				short[k] = v
			}
		}
		if len(short) > 0 {
			out["spring_reactions"] = short
		}
	}
	// the reactions of the supports in local axes, along those axes
	if local := r.LocalReactions; len(local) > 0 && len(r.Snapshots) == 0 {
		short := map[string]map[string]float64{}
		for k, v := range local {
			if len(v) <= 12 {
				short[k] = v
			}
		}
		if len(short) > 0 {
			out["local_reactions"] = short
		}
	}
	// the released ends of the frames: their relative rotations and the moments of the semi-rigid ones
	if len(r.Hinges) > 0 && len(r.Snapshots) == 0 {
		if len(r.Hinges) <= 24 {
			out["hinges"] = r.Hinges
		} else {
			out["hinges"] = fmt.Sprintf("%d hinges (too many to list)", len(r.Hinges))
		}
	}
	// plastic hinges: the collapse, the sequence of yielding and, in a pushover, the capacity curve (thinned)
	if ps := r.Plastic; ps != nil {
		pl := map[string]any{"hinges": ps.Hinges, "yielded": ps.Yielded, "mechanism": ps.Mechanism, "peak_factor": ps.Peak,
			"load_factor": ps.Load, "displacement": ps.Value}
		if len(ps.Sequence) <= 40 {
			pl["sequence"] = ps.Sequence
		} else {
			pl["sequence"] = ps.Sequence[:40]
			pl["sequence_note"] = fmt.Sprintf("the first 40 of %d hinges that yielded", len(ps.Sequence))
		}
		if len(ps.Beyond) > 0 {
			pl["beyond_capacity"] = ps.Beyond
		}
		if ps.Points > 0 { // the continuum with plasticity
			pl["points"], pl["yielded_points"], pl["yielding_points"], pl["max_plastic_strain"] = ps.Points, ps.YieldedPoints, ps.YieldingPoints, ps.MaxPlasticStrain
		}
		if ps.Pushover != nil {
			pl["pushover"] = ps.Pushover
			curve := make([][2]float64, 0, 41)
			step := max(1, len(r.Path)/40)
			for i := 0; i < len(r.Path); i += step {
				curve = append(curve, [2]float64{r.Path[i].Value, r.Path[i].Load})
			}
			if n := len(r.Path); n > 0 && (n-1)%step != 0 {
				curve = append(curve, [2]float64{r.Path[n-1].Value, r.Path[n-1].Load})
			}
			pl["capacity_curve"] = curve
			pl["capacity_curve_note"] = "[displacement monitored, load factor]; the base shear is the load factor times the sum of the loads along the dof"
		}
		out["plastic"] = pl
	}
	// one-way trusses, supports and springs: which do not work
	if u := r.Unilateral; u != nil {
		one := map[string]any{"iterations": u.Iterations, "slack_trusses": u.Slack, "working_trusses": u.Working,
			"lifted_supports": u.Lifted, "bearing_supports": u.Bearing}
		if len(u.OpenSprings) > 0 {
			one["open_springs"] = u.OpenSprings
		}
		if len(u.Slack) > 50 {
			one["slack_trusses"] = u.Slack[:50]
		}
		if len(u.Lifted) > 50 {
			one["lifted_supports"] = u.Lifted[:50]
		}
		out["unilateral"] = one
	}
	// contact between surfaces: each pair's nodes in contact, the greatest pressure and the force
	if c := r.Contact; c != nil {
		pairs := make([]map[string]any, 0, len(c.Pairs))
		for _, p := range c.Pairs {
			one := map[string]any{"path": p.Path, "slave_nodes_in_reach": p.Nodes, "out_of_reach": p.OutOfReach,
				"in_contact": p.Active, "max_pressure": p.MaxPressure, "force_on_slave": p.Force}
			if p.Slipping > 0 {
				one["slipping"] = p.Slipping
			}
			pairs = append(pairs, one)
		}
		out["contact"] = pairs
	}
	// the ground under surfaces: the points that push, the greatest pressure and the force
	if len(r.SurfaceSupports) > 0 {
		out["ground_supports"] = r.SurfaceSupports
	}
	// the response spectrum: the base shear, the share of the mass and each mode's period, Sa and base shear
	if sp := r.Spectrum; sp != nil {
		rows := sp.Modes
		if len(rows) > 30 {
			rows = rows[:30]
		}
		out["spectrum"] = map[string]any{"base_shear": sp.BaseShear, "mass_ratio": sp.MassRatio, "modal_combination": sp.ModalCombination,
			"direction_combination": sp.DirectionCombination, "damping": sp.Damping, "directions": sp.Directions, "modes": rows,
			"note": "the values of nodes, reactions and forces are peaks combined over the modes and directions: magnitudes without sign"}
	}
	// load combinations: which was analysed, each one and, in the static analysis, the one that governs each field
	if len(r.Combinations) > 0 {
		out["combination_shown"] = *r.Combination
		if len(r.Combinations) <= 40 {
			list := make([]map[string]any, 0, len(r.Combinations))
			for _, c := range r.Combinations {
				e := map[string]any{"name": c.Name, "expression": c.Expression}
				if c.CriticalFactor != nil {
					e["criticalFactor"] = *c.CriticalFactor
				}
				if c.Converged != nil && !*c.Converged {
					e["converged"] = false
				}
				list = append(list, e)
			}
			out["combinations"] = list
		} else {
			out["combinations"] = fmt.Sprintf("%d combinations (too many to list)", len(r.Combinations))
		}
		if r.Envelope != nil {
			gov := map[string]any{}
			for name, g := range r.Envelope.Governing {
				e := map[string]any{"value": g.Value, "combination": r.Combinations[g.Combination].Name}
				if g.Node != nil {
					e["node"] = *g.Node
				}
				if g.Element != nil {
					e["element"] = *g.Element
				}
				gov[name] = e
			}
			out["governing"] = gov
		}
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
				if shells.Plies != nil && shells.Plies[k] != nil {
					v["plies"] = shells.Plies[k] // σ1, σ2, τ12 at the bottom and top of each layer, the Tsai–Wu index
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
	if s := m.Structure(); len(s.Supports) > 0 {
		out["supports"] = "Before answering, check each support of summary.structure.supports (fixed, pinned, partial) against what the user described or drew, and describe the supports as they are there: if one differs, correct the model and solve it again. Elastic supports (springs) are not in that list: springNodes and foundationElements count them."
	}
	if s := m.Structure(); len(s.UsualMaterials) > 0 {
		out["materials"] = "Tell the user which material was taken for each name, its E and its E_range if it has one (summary.structure.usualMaterials), and that they can give other values."
	}
	var drawn []any
	if len(sections) > 0 {
		if x, err := fem.ExportSectionStresses(ctx, m, femOptions(), sections, nil); err != nil {
			out["sections_error"] = "The stresses in the sections could not be computed, and they are not drawn: " + err.Error() + `. Correct them (sections), or remove them with sections "[]".`
		} else if out["sections"] = x.Sections; drawSections {
			drawn = sections
		}
	}
	// the model of the viewer (or a variant of it) is not put in the viewer: it would take the place of the slide's;
	// unless its sections change or are drawn or taken away, over it
	if f.show != nil && (!f.isShown(id) || hasSections || drawGiven) {
		f.showModel(ctx, id, out, drawn)
	}
	return rounded(out)
}

// showModel puts the model in the 3D viewer. It does not depend on the LLM: what is seen is
// always the last model solved, as it was checked, with all its results.
func (f *femTools) showModel(ctx context.Context, id string, out map[string]any, sections []any) {
	shown, err := f.show(ctx, f.modelOf(id), sections)
	if err == nil && shown.TooSoon {
		err = errors.New("too many models saved in a row: wait a minute")
	}
	if err != nil {
		out["viewer"] = "The model is solved, but it could not be shown in the 3D viewer: " + err.Error() + ". Tell the user."
		return
	}
	note := fmt.Sprintf("The model is already in the 3D viewer (slide %s), with all its results: the viewer shows it by itself. "+
		"Do not tell the user to load it or to press anything.", shown.Slide)
	if shown.Fem != common.DefaultFemModel {
		note += fmt.Sprintf(` It is the FEM model %q, beside the slide's own (a simulator's): its result is chosen in Other FEM models, in the FEM settings of the 3D model, not with uiOpts.`, shown.Fem)
	}
	switch {
	case len(sections) > 0 && shown.SectionsError != "":
		note += " But the sections could not be drawn: " + shown.SectionsError + ". Tell the user."
	case len(sections) > 0:
		note += " The sections are drawn there too, each one a FEM model of its own beside its bar, with its small legend next to it, and Normal_Stress, Shear_Stress and Von_Mises (Other FEM models, in the FEM settings of the 3D model, where each one can be moved: Placement in the scene)."
	}
	out["viewer"] = note
}

func (f *femTools) chart(ctx context.Context, args map[string]any) (any, error) {
	if f.draw == nil {
		return nil, errors.New("charts are not available")
	}
	if id, _ := args["model_id"].(string); id == "" {
		return nil, errors.New("model_id is required")
	}
	m, id, err := f.model(ctx, map[string]any{"model_id": args["model_id"]})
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
		err = femDiagramChart(ctx, m, args, &c, info)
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

func femDiagramChart(ctx context.Context, m *fem.Model, args map[string]any, c *common.XYChart, info map[string]any) error {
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
		// those with the largest forces, in their order
		peak := func(x common.XYSeries) (v float64) {
			for _, p := range x.Lines[0] {
				v = max(v, math.Abs(p[1]))
			}
			return v
		}
		order := make([]int, len(lines))
		for i := range order {
			order[i] = i
		}
		sort.SliceStable(order, func(i, j int) bool { return peak(lines[order[i]]) > peak(lines[order[j]])*(1+1e-9) })
		order = order[:6]
		sort.Ints(order)
		info["drawn"] = fmt.Sprintf("only 6 of the %d separate bars, those with the largest values: tell the user. For others, give elements", len(lines))
		var chosen []common.XYSeries
		for _, i := range order {
			chosen = append(chosen, lines[i])
		}
		lines = chosen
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
	if n.mcpChosen(twinServer) {
		tools = append(tools, n.twinTools()...)
	}
	return append(tools, n.blenderTools()...)
}
