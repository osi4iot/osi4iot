package fem

import (
	"context"
	"encoding/json"
	"math"
	"strings"
	"testing"
)

func toInts(v any) []int {
	var out []int
	for _, x := range v.([]any) {
		out = append(out, int(x.(float64)))
	}
	return out
}

func TestBoxMesh(t *testing.T) {
	m, err := Generate("box", map[string]any{"lx": 4.0, "ly": 4.0, "lz": 4.0, "cell": 0.5})
	if err != nil {
		t.Fatal(err)
	}
	nodes, elems := m["nodes"].([]any), m["elements"].([]any)
	// 6 faces of 8·8 cells of two triangles; the nodes of the surface of an 8·8·8 grid
	if len(elems) != 6*64*2 || len(nodes) != 6*81-12*9+8 {
		t.Fatalf("%d elements, %d nodes", len(elems), len(nodes))
	}
	at := func(n int) vec3 {
		c := nodes[n].([]any)
		return vec3{c[0].(float64), c[1].(float64), c[2].(float64)}
	}
	centre := vec3{2, 2, 2}
	for k, e := range elems {
		n := toInts(e)
		a, b, c := at(n[0]), at(n[1]), at(n[2])
		normal := b.sub(a).cross(c.sub(a))
		if a.add(b).add(c).scale(1.0/3).sub(centre).dot(normal) <= 0 {
			t.Fatalf("element %d points into the box", k)
		}
	}
	es := m["elementSets"].(map[string]any)
	if len(es["walls"].([]any)) != 4*128 || len(es["bottom"].([]any)) != 128 || len(m["sets"].(map[string]any)["bottom"].([]any)) != 81 {
		t.Error("sets", len(es["walls"].([]any)), len(es["bottom"].([]any)))
	}

	// an opening of 1 × 1 in the top, and no front: the top has 15 m², and lines at its edges
	m, err = Generate("box", map[string]any{"lx": 4.0, "ly": 4.0, "lz": 4.0, "cell": 0.5, "opening": []any{1.0, 1.0}, "faces": []any{"bottom", "top", "back", "left", "right"}})
	if err != nil {
		t.Fatal(err)
	}
	nodes = m["nodes"].([]any)
	area := 0.0
	for _, k := range toInts(m["elementSets"].(map[string]any)["top"]) {
		n := toInts(m["elements"].([]any)[k])
		area += at(n[1]).sub(at(n[0])).cross(at(n[2]).sub(at(n[0]))).norm() / 2
	}
	near(t, "top", area, 15, 1e-9)
	if _, ok := m["elementSets"].(map[string]any)["front"]; ok {
		t.Error("a front that was not asked for")
	}

	for args, want := range map[string]string{
		`{"lx": 4, "ly": 4}`:                                                  "lz",
		`{"lx": 4, "ly": 4, "lz": 4, "faces": ["roof"]}`:                      "not a face",
		`{"lx": 4, "ly": 4, "lz": 4, "opening": [5, 1]}`:                      "smaller",
		`{"lx": 4, "ly": 4, "lz": 4, "faces": ["bottom"], "opening": [1, 1]}`: "top",
		`{"lx": 4, "ly": 4, "lz": 4, "elemType": "FRAME3D"}`:                  "cannot be generated",
	} {
		var v any
		if err := jsonUnmarshal(args, &v); err != nil {
			t.Fatal(err)
		}
		if _, err := Generate("box", v); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", args, err)
		}
	}
}

// A tank of water on the ground: the water weighs γ·h·A on the bottom, the walls are pushed out in equilibrium, and
// the ground (elastic in x, y and z) takes it all.
func TestWaterTank(t *testing.T) {
	text := `{"problem":"structural","mesh":{"box":{"lx":4,"ly":4,"lz":4,"cell":0.5,"opening":[1,1]}},
"materials":{"c":{"E":30e9,"nu":0.2}},"sections":{"s":{"t":0.2}},
"springs":[{"elements":"bottom","k":{"ux":5e7,"uy":5e7,"uz":5e7}}],
"loads":[{"elements":"bottom","hydrostatic":{"level":3.7,"fluid":[2,2,1]}},{"elements":"walls","hydrostatic":{"level":3.7,"fluid":[2,2,1]}}]}`
	var v any
	if err := jsonUnmarshal(text, &v); err != nil {
		t.Fatal(err)
	}
	m, err := Parse(v)
	if err != nil {
		t.Fatal(err)
	}
	r, err := Solve(context.Background(), m, Options{})
	if err != nil {
		t.Fatal(err)
	}
	weight := 9810 * 3.7 * 16
	near(t, "fz", r.Summary.Applied["fz"], -weight, 1e-9)
	near(t, "fx", r.Summary.Applied["fx"], 0, 1e-9)
	near(t, "ground", r.Summary.Reactions["fz"], weight, 1e-6)
	if math.Abs(r.Summary.Equilibrium) > 1e-6 {
		t.Errorf("equilibrium %g", r.Summary.Equilibrium)
	}
	// it settles about weight / (k·A), more under the walls' corners than in the middle
	settle := -r.Summary.Range["uz"].Min.Value
	if settle < 0.5*weight/(5e7*16) || settle > 3*weight/(5e7*16) {
		t.Errorf("settlement %g", settle)
	}
}

func jsonUnmarshal(text string, v any) error { return json.Unmarshal([]byte(text), v) }
