package nodes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"sort"
	"strings"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"
	"pipelines/fem"
)

// fem_solver__from_scene: the structure of the 3D scene the user sees (fem.FromScene): its slender solids as bars,
// its thin ones as plates and the others as rigid blocks, joined where they touch. It gives a model_id without
// supports, loads or analysis, which fem_solver__solve completes with changes.

const (
	femSceneMaxBytes   = 64 << 20
	femSceneMaxObjects = 60 // listed in the answer; the rest are counted
	femSceneMaxJoints  = 40
)

func (f *femTools) fromSceneTool() interfaces.Tool {
	object, kind := "object", ""
	if f.asText {
		object, kind = "string", ", as JSON text"
	}
	return &femTool{name: "from_scene", run: f.fromScene, params: map[string]interfaces.ParameterSpec{
		"slenderness": {Type: "number", Description: "Bar if k times longer than its section, plate if k times wider than thick (10)."},
		"shell_size":  {Type: "number", Description: "Shell cell side (m); omit it."},
		"tolerance":   {Type: "number", Description: "Largest gap joined (m)."},
		"solids":      {Type: "boolean", Description: "true: blocks as TETRA4 solids (stresses; larger model)."},
		"roles":       {Type: object, Description: `Role by object name` + kind + `: {"Lamp": "ignore"}; frame, shell, rigid, solid (TETRA4), ignore.`},
		"thicknesses": {Type: object, Description: `Shell thickness (m) by name or part` + kind + `: {"Tank": 0.005, "Tank.top": 0.2}: the missing ones (they size the mesh), others.`},
		"materials":   {Type: object, Description: `By scene material or object name` + kind + `: {"Nogal": "C24", "Pilar": {"E": 3e10, "nu": 0.2, "rho": 2500}}: a name (S275, HA-25…) or properties.`},
		"mesh":        {Type: object, Description: `Only sizes asked (m)` + kind + `: {"sizes": {"Wall": 0.05, "Tank.bottom": 0.03}, "refine": [{"z": [0, 0.3], "size": 0.02, "objects": ["Wall"]}, {"at": [x, y, z], "radius": 0.2, "size": 0.02}]}`},
	}, description: "Builds the structural model of the 3D scene the user sees (3D Model panel): " +
		"slender solids become FRAME3D bars on their axis, thin ones SHELL3D on their mid-surface, others rigid blocks or TETRA4 solids; touching ones are joined. " +
		"Returns a model_id WITHOUT supports, loads or analysis, how objects were taken, what is missing. " +
		"Then fem_solver__solve with model_id and changes (supports, loads, analysis)."}
}

func (f *femTools) fromScene(ctx context.Context, args map[string]any) (any, error) {
	if f.scene == nil {
		return nil, errors.New("this agent cannot read the scenes of the Viewer")
	}
	opts := fem.SceneOptions{}
	switch v := args["solids"].(type) {
	case nil:
	case bool:
		opts.Solids = v
	default:
		return nil, errors.New("solids must be true or false")
	}
	for key, to := range map[string]*float64{"slenderness": &opts.Slenderness, "shell_size": &opts.ShellSize, "tolerance": &opts.Tolerance} {
		switch v := args[key].(type) {
		case nil:
		case float64:
			*to = v
		default:
			return nil, fmt.Errorf("%s must be a number", key)
		}
	}
	roles, err := femJSON(args, "roles")
	if err != nil {
		return nil, err
	}
	if roles != nil {
		m, ok := roles.(map[string]any)
		if !ok {
			return nil, errors.New(`roles must be an object {"name": "frame"}`)
		}
		opts.Roles = map[string]string{}
		for name, v := range m {
			s, ok := v.(string)
			if !ok {
				return nil, fmt.Errorf("roles.%s must be frame, shell, rigid, solid or ignore", name)
			}
			opts.Roles[name] = s
		}
	}
	thicknesses, err := femJSON(args, "thicknesses")
	if err != nil {
		return nil, err
	}
	if thicknesses != nil {
		m, ok := thicknesses.(map[string]any)
		if !ok {
			return nil, errors.New(`thicknesses must be an object {"name": 0.006}, in m`)
		}
		opts.Thicknesses = map[string]float64{}
		for name, v := range m {
			t, ok := v.(float64)
			if !ok || t <= 0 {
				return nil, fmt.Errorf("thicknesses.%s must be a thickness in m, greater than 0", name)
			}
			opts.Thicknesses[name] = t
		}
	}
	materials, err := femJSON(args, "materials")
	if err != nil {
		return nil, err
	}
	if materials != nil {
		m, ok := materials.(map[string]any)
		if !ok {
			return nil, errors.New(`materials must be an object {"name": "S275"}`)
		}
		opts.Materials = m
	}
	mesh, err := femJSON(args, "mesh")
	if err != nil {
		return nil, err
	}
	if mesh != nil {
		data, err := json.Marshal(mesh)
		if err != nil {
			return nil, err
		}
		var asked struct {
			Sizes  map[string]float64 `json:"sizes"`
			Refine []fem.SceneRefine  `json:"refine"`
		}
		dec := json.NewDecoder(bytes.NewReader(data))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&asked); err != nil {
			return nil, fmt.Errorf(`mesh must be {"sizes": {"name": 0.05}, "refine": [{"z": [0, 0.3], "size": 0.02, "objects": ["Wall"]}, {"at": [x, y, z], "radius": 0.2, "size": 0.02}]}: %v`, err)
		}
		opts.MeshSizes, opts.Refine = asked.Sizes, asked.Refine
	}
	file, glb, err := f.scene(ctx)
	if err != nil {
		return nil, err
	}
	r, err := fem.FromScene(glb, opts)
	if err != nil {
		return nil, fmt.Errorf("the scene %s: %w", path.Base(file), err)
	}
	// kept as JSON, as the models the agent writes: fem_solver__solve patches and reads it again
	data, err := json.Marshal(r.Model)
	if err != nil {
		return nil, err
	}
	if len(data) > femMaxModelBytes {
		return nil, fmt.Errorf("the structure of the scene is too large (%d KB): give a larger shell_size", len(data)>>10)
	}
	var model map[string]any
	if err := json.Unmarshal(data, &model); err != nil {
		return nil, err
	}
	id, err := f.keep(model, false)
	if err != nil {
		return nil, err
	}
	out := map[string]any{"model_id": id, "scene": path.Base(file), "nodes": r.Report.Nodes, "elements": r.Report.Elements,
		"materials": r.Report.Materials}
	objects := r.Report.Objects
	if len(objects) > femSceneMaxObjects {
		out["objects_not_listed"] = len(objects) - femSceneMaxObjects
		objects = objects[:femSceneMaxObjects]
	}
	out["objects"] = objects
	var joints []string
	for _, j := range r.Report.Joints {
		joints = append(joints, fmt.Sprintf("%s + %s (%s)", j.A, j.B, j.Kind))
	}
	if len(joints) > femSceneMaxJoints {
		out["joints_not_listed"] = len(joints) - femSceneMaxJoints
		joints = joints[:femSceneMaxJoints]
	}
	out["joints"] = joints
	if len(r.Report.Missing) > 0 {
		out["missing"] = r.Report.Missing
	}
	if len(r.Report.Warnings) > 0 {
		out["warnings"] = r.Report.Warnings
	}
	var sets []string
	if s, ok := r.Model["sets"].(map[string]any); ok {
		for name := range s {
			sets = append(sets, name)
		}
	}
	sort.Strings(sets)
	if len(sets) > 3*femSceneMaxObjects {
		sets = sets[:3*femSceneMaxObjects]
	}
	out["node_sets"] = sets
	next := "Tell the user how the objects were taken. Then solve with fem_solver__solve {model_id, changes: {supports, loads, analysis}}; the coordinates are those of the scene, in m, z up: points (a fluid inside a tank, a level from the base) from objects[].box and objects[].centre."
	if len(r.Report.Missing) > 0 {
		next = "Ask the user first for what is missing (" + strings.Join(r.Report.Missing, "; ") + "); then call from_scene again with the thicknesses and materials, or give them in changes (materials, sections). " + next
	}
	out["next"] = next
	return out, nil
}

// femScene reads the scene of the 3D Model panel the user sees; a scene that Blender is editing for that slide in
// this answer is saved first, so that its last changes are read.
func (n *AiAgentNode) femScene(ctx context.Context) (string, []byte, error) {
	slide := n.femModelSlideOf()
	if slide == "" {
		return "", nil, errors.New("the user is not viewing a 3D Model panel of the digital twin's Viewer: ask them to open the slide whose scene is to be modelled")
	}
	if n.blender != nil {
		if t := n.blender.current(); t != nil && t.slide == slide {
			if _, err := n.syncLinkedScene(ctx, t.user, n.blender.run(t)); err != nil {
				return "", nil, fmt.Errorf("the scene open in Blender could not be saved in its slide first: %w", err)
			}
		}
	}
	p := n.Pipeline
	file, data, err := n.Fm.SlideScene(ctx, p.GetGroupId(), p.GetDigitalTwinId(), slide)
	if err != nil {
		return "", nil, fmt.Errorf("the scene of the slide could not be read: %s", strings.TrimSpace(err.Error()))
	}
	switch {
	case file == "":
		return "", nil, errors.New("the slide has no 3D scene")
	case !strings.EqualFold(path.Ext(file), ".glb"):
		return "", nil, fmt.Errorf("the scene of the slide (%s) is not a .glb", path.Base(file))
	case len(data) > femSceneMaxBytes:
		return "", nil, fmt.Errorf("the scene of the slide has %d MB: at most %d MB are read", len(data)>>20, femSceneMaxBytes>>20)
	}
	return file, data, nil
}
