package nodes

import (
	"context"
	"encoding/json"
	"errors"
	"math"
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

// The sizes the user asks for reach the mesh (mesh: {sizes, refine}); a wrong one is refused.
func TestFemFromSceneMesh(t *testing.T) {
	glb, err := os.ReadFile("../fem/testdata/scene_tank_surfaces.glb")
	if err != nil {
		t.Fatal(err)
	}
	f, _, call := femTest(t)
	f.scene = func(context.Context) (string, []byte, error) { return "tank.glb", glb, nil }
	th := map[string]any{"Paredes": 0.1, "Base": 0.1, "Cubierta": 0.2}
	plain, err := call("from_scene", map[string]any{"thicknesses": th})
	if err != nil {
		t.Fatal(err)
	}
	fine, err := call("from_scene", map[string]any{"thicknesses": th, "mesh": map[string]any{
		"sizes":  map[string]any{"Cubierta": 0.1},
		"refine": []any{map[string]any{"z": []any{0, 0.3}, "size": 0.05, "objects": []any{"Paredes"}}}}})
	if err != nil {
		t.Fatal(err)
	}
	if fine["elements"].(float64) <= plain["elements"].(float64) {
		t.Errorf("%v elements, %v without the sizes", fine["elements"], plain["elements"])
	}
	for _, bad := range []map[string]any{
		{"refine": []any{map[string]any{"z": []any{0, 0.3}}}},
		{"refine": []any{map[string]any{"zz": []any{0, 0.3}, "size": 0.05}}},
		{"sizes": map[string]any{"Paredes": "fine"}},
	} {
		if _, err := call("from_scene", map[string]any{"thicknesses": th, "mesh": bad}); err == nil {
			t.Errorf("%v is taken", bad)
		}
	}
}

// "Refina la malla de la cubierta a 5 cm" after the tank was solved: like "last" keeps its thicknesses, supports and
// loads, and the model is solved again as it was, only finer.
func TestFemFromSceneLike(t *testing.T) {
	glb, err := os.ReadFile("../fem/testdata/scene_tank_surfaces.glb")
	if err != nil {
		t.Fatal(err)
	}
	f, _, call := femTest(t)
	f.scene = func(context.Context) (string, []byte, error) { return "tank.glb", glb, nil }
	built, err := call("from_scene", map[string]any{"thicknesses": map[string]any{"Paredes": 0.1, "Base": 0.1, "Cubierta": 0.2}})
	if err != nil {
		t.Fatal(err)
	}
	solved, err := call("solve", map[string]any{"model_id": built["model_id"], "changes": map[string]any{
		"supports": []any{map[string]any{"nodes": "base", "fix": "fixed"}},
		"loads":    []any{map[string]any{"gravity": []any{0, 0, -9.81}}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := call("from_scene", map[string]any{"like": "model_nothing", "mesh": map[string]any{"sizes": map[string]any{"Cubierta": 0.05}}}); err == nil {
		t.Error("a model that is not there is taken")
	}
	fine, err := call("from_scene", map[string]any{"like": "last", "mesh": map[string]any{"sizes": map[string]any{"Cubierta": 0.05}}})
	if err != nil {
		t.Fatal(err)
	}
	if fine["missing"] != nil || fine["elements"].(float64) <= built["elements"].(float64) || !strings.Contains(fine["next"].(string), "kept") {
		t.Fatalf("missing %v, %v elements (%v before), next %v", fine["missing"], fine["elements"], built["elements"], fine["next"])
	}
	again, err := call("solve", map[string]any{"model_id": fine["model_id"]})
	if err != nil {
		t.Fatal(err)
	}
	fz := func(r map[string]any) float64 {
		return r["summary"].(map[string]any)["reactions"].(map[string]any)["fz"].(float64)
	}
	if a, b := fz(solved), fz(again); b == 0 || math.Abs(a-b) > 0.02*math.Abs(a) {
		t.Errorf("weight %v N, %v N before", b, a)
	}
}
