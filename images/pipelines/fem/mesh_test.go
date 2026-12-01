package fem

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
)

func decoded(t *testing.T, text string) map[string]any {
	t.Helper()
	var v map[string]any
	if err := json.Unmarshal([]byte(text), &v); err != nil {
		t.Fatal(err)
	}
	return v
}

// A model with "mesh" is the same as the one completed with the generator.
func TestMeshOfModel(t *testing.T) {
	const rest = `"materials":{"m":{"E":1000,"nu":0.3,"rho":3,"k":2,"c":1,"alpha":1e-5}},"sections":{"s":{"A":100,"Iz":2,"t":0.1}}`
	for name, c := range map[string][3]string{
		"beam":  {"beam", `{"L":4,"n":2}`, `"problem":"structural","supports":[{"nodes":"start","fix":"fixed"}],"loads":[{"nodes":"tip","fy":-1}],"sets":{"tip":2}`},
		"rect":  {"rect", `{"lx":2,"ly":1,"nx":4,"ny":2}`, `"problem":"structural","supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"nodes":"tr","fy":-1}]`},
		"shell": {"rect", `{"lx":1,"ly":1,"nx":2,"ny":2,"elemType":"SHELL3D"}`, `"problem":"structural","supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"elements":"all","p":1}]`},
		"truss": {"truss", `{"nodes":[[0,0],[1,0],[0,1]],"bars":[[0,1],[1,2],[0,2]]}`, `"problem":"structural","supports":[{"nodes":[0,2],"fix":"pinned"}],"loads":[{"nodes":1,"fy":-1}]`},
		"heat":  {"rect", `{"lx":2,"ly":1,"nx":4}`, `"problem":"thermal","temperatures":[{"nodes":"left","T":0},{"nodes":"right","T":9}]`},
		"both": {"rect", `{"lx":2,"ly":1,"nx":4}`, `"problem":"thermomechanical","supports":[{"nodes":"left","fix":"fixed"}],"temperatures":[{"nodes":"right","T":9}],
			"analysis":{"type":"thermomechanical","dt":1,"steps":3,"T0":0,"Tref":0}`},
	} {
		model := decoded(t, `{"mesh":{"`+c[0]+`":`+c[1]+`},`+c[2]+`,`+rest+`}`)
		before := decoded(t, `{"mesh":{"`+c[0]+`":`+c[1]+`},`+c[2]+`,`+rest+`}`)
		gen, err := Generate(c[0], decoded(t, c[1]))
		if err != nil {
			t.Fatal(name, err)
		}
		whole := decoded(t, `{`+c[2]+`,`+rest+`}`)
		sets, _ := whole["sets"].(map[string]any)
		for k, v := range gen {
			whole[k] = v
		}
		for k, v := range sets {
			whole["sets"].(map[string]any)[k] = v
		}
		var got []*Result
		for _, v := range []map[string]any{model, whole, model} {
			m, err := Parse(v)
			if err != nil {
				t.Fatal(name, err)
			}
			r, err := Solve(context.Background(), m, Options{})
			if err != nil {
				t.Fatal(name, err)
			}
			r.TimeMs = 0
			got = append(got, r)
		}
		if !reflect.DeepEqual(got[0], got[1]) || !reflect.DeepEqual(got[0], got[2]) {
			t.Errorf("%s: the results are not the same", name)
		}
		if !reflect.DeepEqual(model, before) {
			t.Errorf("%s: the model was changed", name)
		}
	}
}

func TestMeshSets(t *testing.T) {
	parse := func(sets, nodes string) error {
		_, err := Parse(decoded(t, `{"problem":"structural","mesh":{"beam":{"L":4,"n":2}},"materials":{"m":{"E":1}},"sections":{"s":{"A":1,"Iz":1}},
			"sets":`+sets+`,"supports":[{"nodes":"`+nodes+`","fix":"fixed"}]}`))
		return err
	}
	for _, c := range [][2]string{{`{}`, "start"}, {`{"mid":1}`, "start"}, {`{"mid":1}`, "mid"}, {`{"start":1}`, "start"}, {`null`, "end"}} {
		if err := parse(c[0], c[1]); err != nil {
			t.Error(c, err)
		}
	}
	for _, c := range [][2]string{{`{"start":null}`, "start"}, {`[1]`, "start"}, {`{"start":99}`, "start"}} {
		if parse(c[0], c[1]) == nil {
			t.Errorf("%v is not an error", c)
		}
	}
	m, err := Parse(decoded(t, `{"problem":"structural","mesh":{"beam":{"L":4,"n":2}},"materials":{"m":{"E":1}},"sections":{"s":{"A":1,"Iz":1}},
		"sets":{"start":1},"supports":[{"nodes":"start","fix":"fixed"}]}`))
	if err != nil || len(m.fixed[1]) == 0 || len(m.fixed[0]) != 0 {
		t.Errorf("the set of the model does not replace that of the mesh: %v", err)
	}
}

func TestMeshErrors(t *testing.T) {
	for mesh, want := range map[string]string{
		`"mesh":3`:                  "mesh: must be",
		`"mesh":{}`:                 "mesh: must be",
		`"mesh":[{"beam":{"L":4}}]`: "mesh: must be",
		`"mesh":{"beam":{"L":4},"rect":{"lx":1,"ly":1}}`:      "mesh: must be",
		`"mesh":{"bean":{"L":4}}`:                             `mesh: there is no generator "bean"`,
		`"mesh":{"beam":{}}`:                                  "mesh.beam.L: is required",
		`"mesh":{"beam":{"L":4,"N":2}}`:                       "mesh.beam.N: unknown key",
		`"mesh":{"beam":{"L":4}},"nodes":[[0,0]]`:             "nodes: comes from mesh",
		`"mesh":{"beam":{"L":4}},"elements":[[0,1]]`:          "elements: comes from mesh",
		`"mesh":{"beam":{"L":4}},"elemType":"FRAME2D"`:        "elemType: comes from mesh",
		`"mesh":{"rect":{"lx":1,"ly":1,"nx":5000,"ny":5000}}`: "too many cells",
		`"mesh":null,"elemType":"FRAME2D"`:                    "nodes",
	} {
		_, err := Parse(decoded(t, `{"problem":"structural",`+mesh+`}`))
		var v *ValidationError
		if !errors.As(err, &v) || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", mesh, err)
		}
	}
}
