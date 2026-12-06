package nodes

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
)

func TestFemFromScene(t *testing.T) {
	glb, err := os.ReadFile("../fem/testdata/scene_table.glb")
	if err != nil {
		t.Fatal(err)
	}
	f, _, call := femTest(t)
	for _, x := range f.tools() {
		if x.Name() == "fem_solver__from_scene" {
			t.Error("from_scene is offered without a way to read the scene")
		}
	}
	f.scene = func(context.Context) (string, []byte, error) { return "slides/s1/blender_abc.glb", glb, nil }
	out, err := call("from_scene", map[string]any{"roles": map[string]any{"Peana": "ignore"}})
	if err != nil {
		t.Fatal(err)
	}
	id, _ := out["model_id"].(string)
	if id == "" || out["missing"] != nil || out["scene"] != "blender_abc.glb" {
		t.Fatalf("%v", out)
	}
	roles := map[string]string{}
	for _, o := range out["objects"].([]any) {
		o := o.(map[string]any)
		roles[o["name"].(string)] = o["role"].(string)
	}
	if roles["Tablero"] != "shell" || roles["Pata_1"] != "frame" || roles["Peana"] != "ignored" {
		t.Errorf("roles %v", roles)
	}
	// the agent completes it: supports and loads
	res, err := call("solve", map[string]any{"model_id": id, "changes": map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"elements": "Tablero", "p": -1000}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	reactions := res["summary"].(map[string]any)["reactions"].(map[string]any)
	if fz := reactions["fz"].(float64); fz < 1000*1.6*0.9*0.999 || fz > 1000*1.6*0.9*1.001 {
		t.Errorf("reaction %g, want %g", fz, 1000*1.6*0.9)
	}

	// a material that is not recognised is asked for, and given in changes
	f.scene = func(context.Context) (string, []byte, error) { return "s.glb", glb, nil }
	out, err = call("from_scene", map[string]any{"roles": map[string]any{"Caja": "rigid"}})
	if err != nil {
		t.Fatal(err)
	}
	missing, _ := json.Marshal(out["missing"])
	if !strings.Contains(string(missing), "Nogal") || !strings.Contains(out["next"].(string), "Ask the user") {
		t.Errorf("missing %s, next %v", missing, out["next"])
	}
	_, err = call("solve", map[string]any{"model_id": out["model_id"], "changes": map[string]any{
		"materials": map[string]any{"Nogal": map[string]any{"E": 1.1e10, "nu": 0.3, "rho": 650}},
		"supports":  []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":     []any{map[string]any{"gravity": []float64{0, 0, -9.81}}},
	}})
	if err != nil {
		t.Fatal(err)
	}

	f.scene = func(context.Context) (string, []byte, error) { return "", nil, errors.New("the slide has no 3D scene") }
	if _, err := call("from_scene", nil); err == nil || !strings.Contains(err.Error(), "no 3D scene") {
		t.Errorf("%v", err)
	}
	// what it costs in the context of every request
	for _, x := range f.tools() {
		if x.Name() == "fem_solver__from_scene" {
			p, _ := json.Marshal(x.Parameters())
			if size := len(x.Name()) + len(x.Description()) + len(p); size > 2000 {
				t.Errorf("from_scene takes %d characters of context", size)
			}
		}
	}
}

// a surface without thickness: asked for, then given in thicknesses
func TestFemFromSceneThickness(t *testing.T) {
	glb, err := os.ReadFile("../fem/testdata/scene_tank.glb")
	if err != nil {
		t.Fatal(err)
	}
	f, _, call := femTest(t)
	f.scene = func(context.Context) (string, []byte, error) { return "tank.glb", glb, nil }
	out, err := call("from_scene", nil)
	if err != nil {
		t.Fatal(err)
	}
	if missing, _ := json.Marshal(out["missing"]); !strings.Contains(string(missing), "thickness of Cuerpo principal") {
		t.Fatalf("missing %s", missing)
	}
	out, err = call("from_scene", map[string]any{"thicknesses": map[string]any{"Cuerpo principal": 0.006}})
	if err != nil {
		t.Fatal(err)
	}
	if missing, _ := json.Marshal(out["missing"]); strings.Contains(string(missing), "thickness") {
		t.Fatalf("missing %s", missing)
	}
	if _, err := call("from_scene", map[string]any{"thicknesses": map[string]any{"Cuerpo principal": -1}}); err == nil {
		t.Error("a negative thickness is taken")
	}
}
