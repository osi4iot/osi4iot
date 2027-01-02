package function_library

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/osi4iot/fem_go_lib/fem"
	"pipelines/common"
)

// What an AI agent with fem_solver does with each model it solves (nodes/aiAgentFem.go): it puts it in the 3D Model
// panel of the slide the user sees, with all its results, by itself (no flow of the pipeline).

const (
	// the FEM model of the agent beside the slide's own, when another one saved that (a Function node, a simulator)
	AgentFemModel = "chat"
	// the FEM model of the cross sections the user asked to see (each one, <name>--<section>)
	agentSectionsModel = "sections"
)

// AgentShown is what ShowSolved did.
type AgentShown struct {
	Slide string
	// the FEM model of the slide: common.DefaultFemModel, or AgentFemModel beside the slide's own
	Fem string
	// it was already there (the same model); TooSoon: too many saved in a row, it was not saved
	Unchanged, TooSoon bool
	// the results the viewer can show
	Results []string
	// the FEM model of the sections drawn ("" none), or why they could not be drawn
	Sections, SectionsError string
}

// ShowSolved puts a model solved in the slide (or the frame of its canvas): as the slide's FEM model, unless another
// one that an AI agent did not save is there (a simulator's, one loaded by hand): then beside it, as AgentFemModel.
// Its sections are drawn when given, else those of an earlier model are removed. A modal or transient analysis is
// animated (the bar over the 3D panel plays it).
//
// When the user who asked (user, the login) is an Editor or an administrator of the group, it is saved also in a 3D
// Model panel that does not take the models of the pipeline (its option "The pipeline can replace this 3D model").
func ShowSolved(ctx context.Context, node common.Node, fm common.Manager, slide, user string, raw map[string]any, sections []any) (*AgentShown, error) {
	editor := false
	if user != "" && fm != nil && node != nil {
		editor, _ = fm.CanOperateGroup(ctx, node.GetGroupId(), node.GetDigitalTwinId(), user)
	}
	if editor {
		ctx = common.ByEditor(ctx)
	}
	shown, err := NewFem(node, fm).showSolved(ctx, slide, raw, sections)
	if err != nil && !editor && strings.Contains(err.Error(), "does not accept models from the pipeline") {
		err = fmt.Errorf("the 3D Model panel of the slide %s does not take models from the pipeline, and the user is not an Editor of the group: an Editor can show it there, or allow it in the panel's settings (The pipeline can replace this 3D model)", slide)
	}
	return shown, err
}

// (not a method that the scripts see as fem.ShowSolved)
func (f *Fem) showSolved(ctx context.Context, slide string, raw map[string]any, sections []any) (*AgentShown, error) {
	if !slideScope.MatchString(slide) {
		return nil, fmt.Errorf("the slide %q is not valid", slide)
	}
	m, err := fem.Parse(raw)
	if err != nil {
		return nil, err
	}
	opt := fem.Options{MaxMemoryMB: femMaxMemoryMB, Budget: femBudget}
	options := agentViewerOptions(raw)
	x, err := fem.ExportViewer(ctx, m, opt, options)
	if err != nil && options != nil {
		options = nil // too large with all its instants, say: without animation
		x, err = fem.ExportViewer(ctx, m, opt, nil)
	}
	if err != nil {
		return nil, err
	}
	x.Results.Metadata.Model = fem.ShownModel(raw)
	target, err := f.agentTarget(ctx, slide)
	if err != nil {
		return nil, err
	}
	// the viewers that show a model like it change without loading it (only the slide's own FEM model takes it)
	var update map[string]any
	if target.Fem == common.DefaultFemModel {
		if u, err := fem.UpdateViewer(ctx, m, opt, options); err == nil {
			if model := fem.ShownModel(raw); model != nil {
				if whole, err := json.Marshal(u); err == nil && len(whole)+len(model) <= femUpdateWithModelBytes {
					u.Model = model
				}
			}
			update = asMap(u)
		}
	}
	data, err := json.Marshal(x.Results)
	if err != nil {
		return nil, err
	}
	_, reason, err := f.saveModel(ctx, target, x.GLB, data, update, true)
	if err != nil {
		return nil, err
	}
	out := &AgentShown{Slide: slide, Fem: target.Fem, Unchanged: reason == "unchanged", TooSoon: reason == "too soon"}
	for _, r := range x.Results.Metadata.ResultFields {
		out.Results = append(out.Results, r.ResultName)
	}
	// the sections: a failure is told apart, the model is already shown
	base := agentSectionsModel
	if target.Fem != common.DefaultFemModel {
		base = target.Fem + "-" + agentSectionsModel
	}
	if len(sections) == 0 {
		if _, err := f.removeWithSections(ctx, map[string]any{"slide": slide, "fem": base}); err != nil {
			out.SectionsError = err.Error()
		}
		return out, nil
	}
	sx, err := fem.ExportSectionStresses(ctx, m, opt, sections, map[string]any{"name": base, "scale": 2})
	if err != nil {
		out.SectionsError = err.Error()
		return out, nil
	}
	var parts []any
	for _, p := range sx.Parts {
		parts = append(parts, asMap(p))
	}
	saved, err := f.saveParts(ctx, parts, map[string]any{"slide": slide, "fem": base})
	if err != nil {
		out.SectionsError = err.Error()
		return out, nil
	}
	if models, _ := saved["models"].([]any); len(models) > 0 {
		for _, item := range models {
			if r, _ := item.(map[string]any)["reason"].(string); r == "too soon" {
				out.SectionsError = "too many models saved in a row: wait a minute"
			}
		}
	}
	if out.SectionsError == "" {
		out.Sections = base
	}
	return out, nil
}

// agentTarget is where the agent saves in a slide: its FEM model, if it has none or an agent saved it; else beside it
// (another node of the pipeline saved it, or it was loaded by hand).
// AgentTarget is the FEM model of a slide where an AI agent's model goes (see ShowSolved): the slide's own, or
// AgentFemModel beside one that an agent did not save. For the FEM jobs that an agent sends to fem_runner.
func AgentTarget(ctx context.Context, node common.Node, fm common.Manager, slide string) (string, error) {
	if !slideScope.MatchString(slide) {
		return "", fmt.Errorf("the slide %q is not valid", slide)
	}
	t, err := NewFem(node, fm).agentTarget(ctx, slide)
	return t.Fem, err
}

func (f *Fem) agentTarget(ctx context.Context, slide string) (slideTarget, error) {
	main := slideTarget{Scope: slide, Fem: common.DefaultFemModel}
	// what this digital twin's pipeline saved there last (also a model it saved as the scene, before FEM models)
	var last slideModelState
	if err := f.slideState(ctx, main, func(s *slideModelState) bool {
		last = *s
		return false
	}); err != nil {
		return main, err
	}
	if last.Version != "" {
		if last.Agent {
			return main, nil
		}
		return slideTarget{Scope: slide, Fem: AgentFemModel}, nil
	}
	names, err := f.listSlide(ctx, slide)
	if err != nil {
		return main, err
	}
	if !slices.Contains(names, common.DefaultFemModel) {
		return main, nil
	}
	return slideTarget{Scope: slide, Fem: AgentFemModel}, nil
}

// agentViewerOptions animates a modal or buckling analysis: those with steps are animated by go.fem itself.
func agentViewerOptions(raw map[string]any) any {
	a, _ := raw["analysis"].(map[string]any)
	kind, _ := a["type"].(string)
	if kind == "modal" || kind == "buckling" {
		return map[string]any{"animation": true}
	}
	return nil
}

func asMap(v any) map[string]any {
	data, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	var m map[string]any
	if json.Unmarshal(data, &m) != nil {
		return nil
	}
	return m
}
