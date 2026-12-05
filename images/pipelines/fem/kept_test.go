package fem

import (
	"context"
	"encoding/json"
	"testing"
)

// The solution of a model solved with KeepForViewer goes to the exports of the same model, also when the model comes
// back as text (the flow that shows the models of an AI agent): the same viewer as solving it again, each time.
func TestKeptForViewer(t *testing.T) {
	for _, c := range []struct{ name, model, options string }{
		{"static", dynBeam(clamped, `[{"elements":0,"at":0.5,"fy":-30}]`, `{"type":"static"}`, ""), `{"diagrams":["Mz"]}`},
		{"modal", dynBeam(clamped, `[]`, `{"type":"modal","modes":3,"frameDivisions":8}`, ""), `{}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			parse := func() *Model {
				// as the flow gets it: JSON text, read again
				v, err := decodeJSON([]byte(c.model))
				if err != nil {
					t.Fatal(err)
				}
				text, _ := json.Marshal(v)
				m, err := ParseJSON(text)
				if err != nil {
					t.Fatal(err)
				}
				return m
			}
			var options any
			_ = json.Unmarshal([]byte(c.options), &options)
			fresh, err := ExportViewer(context.Background(), parse(), Options{}, options)
			if err != nil {
				t.Fatal(err)
			}
			solved, err := Solve(context.Background(), parse(), Options{KeepForViewer: true})
			if err != nil {
				t.Fatal(err)
			}
			// another model is not given it
			other, _ := ParseJSON([]byte(dynBeam(clamped, `[{"elements":0,"at":0.5,"fy":-31}]`, `{"type":"static"}`, "")))
			if x, err := ExportViewer(context.Background(), other, Options{}, options); err != nil || x.Result == solved {
				t.Fatalf("another model took it: %v", err)
			}
			x, err := ExportViewer(context.Background(), parse(), Options{}, options)
			if err != nil {
				t.Fatal(err)
			}
			if x.Result != solved {
				t.Error("solved again")
			}
			a, _ := json.Marshal(fresh.Results)
			b, _ := json.Marshal(x.Results)
			if string(a) != string(b) || fresh.GLB != x.GLB {
				t.Error("the viewer of the solution kept is not that of a new one")
			}
			// again (a script that exports it twice), the same
			y, err := ExportViewer(context.Background(), parse(), Options{}, options)
			if err != nil || y.Result != solved {
				t.Fatalf("not taken again: %v", err)
			}
			c, _ := json.Marshal(y.Results)
			if string(c) != string(a) || y.GLB != fresh.GLB {
				t.Error("the second export differs")
			}
			if _, err := UpdateViewer(context.Background(), parse(), Options{}, options); err != nil {
				t.Fatal(err)
			}
		})
	}
	// without KeepForViewer nothing is kept
	m, _ := ParseJSON([]byte(dynBeam(clamped, `[]`, `{"type":"static"}`, "")))
	r, _ := Solve(context.Background(), m, Options{})
	m2, _ := ParseJSON([]byte(dynBeam(clamped, `[]`, `{"type":"static"}`, "")))
	if x, err := ExportViewer(context.Background(), m2, Options{}, nil); err != nil || x.Result == r {
		t.Errorf("kept without asking: %v", err)
	}
}
