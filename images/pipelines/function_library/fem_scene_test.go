package function_library

import (
	"context"
	"encoding/base64"
	"os"
	"strings"
	"testing"
)

// fem.FromScene with the table that Blender exported (fem/testdata/scene_table.glb), given in each way.
func TestFemFromScene(t *testing.T) {
	glb, err := os.ReadFile("../fem/testdata/scene_table.glb")
	if err != nil {
		t.Fatal(err)
	}
	vm, f := femVM(t)
	f.sceneOf = func(_ context.Context, slide string) (string, []byte, error) {
		switch slide {
		case "mesa":
			return "slides/mesa/blender_1.glb", glb, nil
		case "vacia":
			return "", nil, nil
		}
		return "slides/x/model.gltf", []byte("{}"), nil
	}
	if err := vm.Set("glb64", base64.StdEncoding.EncodeToString(glb)); err != nil {
		t.Fatal(err)
	}
	if err := vm.Set("bytes", vm.NewArrayBuffer(glb)); err != nil {
		t.Fatal(err)
	}
	v, err := vm.RunString(`
	const s = fem.FromScene({slide: "mesa"}, {roles: {Peana: "ignore"}});
	const r = fem.Solve({...s.model, supports: [{nodes: "base", fix: "fixed"}], loads: [{elements: "Tablero", p: -1000}]});
	const roles = Object.fromEntries(s.report.objects.map(o => [o.name, o.role]));
	const fromText = fem.FromScene(glb64).report.nodes;
	const fromBuffer = fem.FromScene(bytes).report.nodes;
	const fromArray = fem.FromScene(new Uint8Array(bytes)).report.nodes;
	// the three forms of a glb give the same structure; the one without the base, one node less (its centre)
	[r.summary.reactions.fz, roles.Tablero, roles.Peana, fromText === fromBuffer && fromBuffer === fromArray, fromText - s.report.nodes];`)
	if err != nil {
		t.Fatal(err)
	}
	got := v.Export().([]any)
	if fz := toF(got[0]); fz < 1440*0.999 || fz > 1440*1.001 || got[1] != "shell" || got[2] != "ignored" || got[3] != true || toF(got[4]) != 1 {
		t.Errorf("got %v", got)
	}
	for script, want := range map[string]string{
		`fem.FromScene({slide: "vacia"})`:          "has no 3D scene",
		`fem.FromScene({slide: "otra"})`:           "is not a .glb",
		`fem.FromScene({slide: "a b"})`:            "the id of a slide",
		`fem.FromScene(42)`:                        "needs a scene",
		`fem.FromScene(glb64, {slendernes: 5})`:    "unknown field",
		`fem.FromScene("no es base64!")`:           "base64",
		`fem.FromScene(glb64, {slenderness: 0.5})`: "slenderness",
	} {
		if _, err := vm.RunString(script); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v, want %q", script, err, want)
		}
	}
	// a node without a digital twin
	g := NewFem(femNode{}, nil)
	if _, _, err := g.sceneOf(context.Background(), "mesa"); err == nil {
		t.Error("a node without a digital twin read a slide")
	}
}
