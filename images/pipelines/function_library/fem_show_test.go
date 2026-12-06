package function_library

import (
	"context"
	"encoding/json"
	"testing"
)

// The models an AI agent solves go to the slide in sight: as its FEM model, unless a Function node saved that one
// (a simulator): then beside it. Their sections are FEM models of their own, removed when none are asked for.
func TestShowSolved(t *testing.T) {
	vm, f, k := slideFem(t)
	model := func(script string) map[string]any {
		var m map[string]any
		if err := json.Unmarshal([]byte(run(t, vm, "JSON.stringify("+script+")")), &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	m := model(`{...model, materials: {m: {E: 2e11, nu: 0.3, rho: 7850}}, sections: {s: {shape: {rect: [0.1, 0.2]}}}}`)
	ctx := context.Background()

	// a new slide: its FEM model, live
	s, err := f.showSolved(ctx, "nueva", m, nil)
	if err != nil || s.Fem != "fem" || s.Unchanged || s.TooSoon || len(s.Results) == 0 || k.update == nil || !k.state("nueva").Agent {
		t.Fatal(s, err, k.update)
	}
	// another model of the agent takes its place
	m2 := model(`{...model, materials: {m: {E: 2e11, nu: 0.3, rho: 7850}}, sections: {s: {shape: {rect: [0.1, 0.3]}}}}`)
	if s, err = f.showSolved(ctx, "nueva", m2, nil); err != nil || s.Fem != "fem" || s.Unchanged {
		t.Fatal(s, err)
	}
	if s, err = f.showSolved(ctx, "nueva", m2, nil); err != nil || !s.Unchanged {
		t.Fatal(s, err)
	}

	// a slide whose model a Function node saved: beside it, without live update
	if got := run(t, vm, `save(x, {slide: "viga"})`); got != "saved" {
		t.Fatal(got)
	}
	k.update = nil
	if s, err = f.showSolved(ctx, "viga", m, nil); err != nil || s.Fem != AgentFemModel || k.update != nil || k.fems[len(k.fems)-1] != AgentFemModel {
		t.Fatal(s, err, k.fems)
	}

	// sections: drawn, then removed
	sections := []any{map[string]any{"element": 0.0, "at": 0.0, "name": "A"}}
	if s, err = f.showSolved(ctx, "nueva", m2, sections); err != nil || s.Sections != "sections" || s.SectionsError != "" || !k.saves["nueva|sections"] {
		t.Fatal(s, err, k.saves)
	}
	if s, err = f.showSolved(ctx, "viga", m, sections); err != nil || s.Sections != "chat-sections" || !k.saves["viga|chat-sections"] {
		t.Fatal(s, err, k.saves)
	}
	if s, err = f.showSolved(ctx, "nueva", m2, nil); err != nil || s.Sections != "" || k.saves["nueva|sections"] {
		t.Fatal(s, err, k.saves)
	}

	// an animated modal analysis
	modal := model(`{...model, analysis: {type: "modal", modes: 2}}`)
	if s, err = f.showSolved(ctx, "nueva", modal, nil); err != nil || s.Fem != "fem" {
		t.Fatal(s, err)
	}
	if _, err = f.showSolved(ctx, "no slide!", m, nil); err == nil {
		t.Error("a slide that is not valid is taken")
	}
}
