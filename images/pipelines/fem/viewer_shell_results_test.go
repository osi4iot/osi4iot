package fem

import (
	"context"
	"math"
	"strings"
	"testing"
)

const shellResultsPlate = `{"problem":"structural","mesh":{"rect":{"lx":1,"ly":1,"nx":4,"ny":4,"elemType":"SHELL3D"}},
"materials":{"m":{"E":210e9,"nu":0.3}},"sections":{"s":{"t":0.01}},"supports":[{"nodes":"left","fix":"fixed"}],`

// The shells have the same results whatever the analysis: their principal forces and moments, which the viewer
// calculates, and the von Mises stress of both faces, also with load cases that are added up.
func TestViewerShellResults(t *testing.T) {
	ctx := context.Background()
	m := parsed(t, shellResultsPlate+`"loads":[{"elements":"all","p":-1000},{"nodes":"right","fy":500,"fx":300}]}`)
	x, err := ExportViewer(ctx, m, Options{}, map[string]any{"symbols": false})
	if err != nil {
		t.Fatal(err)
	}
	field := func(x *ViewerExport, name string) *ViewerField {
		for i, f := range x.Results.Metadata.ResultFields {
			if f.ResultName == name {
				return &x.Results.Metadata.ResultFields[i]
			}
		}
		return nil
	}
	values := x.Results.MeshResults[0].ResultFields
	for name, rule := range map[string]string{"Shell_N1": "planeMax", "Shell_N2": "planeMin", "Shell_M1": "planeMax", "Shell_M2": "planeMin"} {
		f := field(x, name)
		if f == nil || f.Derived == nil || f.Derived.Rule != rule || f.Vector == nil || f.Vector.Of["xy"] == "" || f.Hidden {
			t.Fatalf("%s: %+v", name, f)
		}
		// its range is that of its values
		lo, hi := math.Inf(1), math.Inf(-1)
		list := func(c string) []float64 { return values[f.Derived.Of[c]].ModalValues[f.Derived.Of[c]+"__1"].Array }
		for i := range list("xx") {
			v := f.Derived.value(map[string]float64{"xx": list("xx")[i], "yy": list("yy")[i], "xy": list("xy")[i]})
			lo, hi = math.Min(lo, v), math.Max(hi, v)
		}
		near(t, name+" min", f.MinValue, lo, 1e-9*(1+math.Abs(lo)))
		near(t, name+" max", f.MaxValue, hi, 1e-9*(1+math.Abs(hi)))
	}
	for _, name := range []string{"Shell_Top_Von_Mises", "Shell_Bottom_Von_Mises"} {
		if field(x, name) == nil || len(values[name].ModalValues) != 1 {
			t.Errorf("no values of %s", name)
		}
	}
	if field(x, "Shell_Mid_Von_Mises") != nil || field(x, "Shell_Top_Sx'") != nil {
		t.Error("a result that nobody asked for")
	}

	// only one, by its name of before: its components go with it, hidden
	only, err := ExportViewer(ctx, m, Options{}, map[string]any{"symbols": false, "fields": []any{"Shell_M1", "Shell_Von_Mises", "Shell_Nx"}, "surface": "bottom", "range": map[string]any{"Shell_Nx": []any{0.0, 5.0}}})
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, f := range only.Results.Metadata.ResultFields {
		if !f.Hidden && !isDisplacement(f.ResultName) {
			names = append(names, f.ResultName)
		}
	}
	if got := strings.Join(names, " "); got != "Shell_Nx' Shell_Bottom_Von_Mises Shell_M1" {
		t.Errorf("the results asked for: %s", got)
	}
	if f := field(only, "Shell_Mxy'"); f == nil || !f.Hidden {
		t.Error("the components of Shell_M1 are not there, or are offered")
	}
	if f := field(only, "Shell_Nx'"); f.MaxValue != 5 {
		t.Errorf("its range: %g", f.MaxValue)
	}

	// the message has the principal ones, without values
	u, err := UpdateViewer(ctx, m, Options{}, map[string]any{"symbols": false})
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for i, f := range u.Fields {
		if f.ResultName == "Shell_M1" {
			found = f.Derived != nil && len(u.Meshes[0].Values[i]) == 0
		}
	}
	if !found {
		t.Error("the message does not have Shell_M1")
	}
}

// The von Mises stress of the faces of a combination, from the stresses of each case, is that of its analysis.
func TestViewerShellCombinations(t *testing.T) {
	ctx := context.Background()
	m := parsed(t, shellResultsPlate+`"loads":[{"elements":"all","p":-1000,"case":"A"},{"nodes":"right","fy":500,"fx":3000,"case":"B"}]}`)
	x, err := ExportViewer(ctx, m, Options{}, map[string]any{"symbols": false, "superposition": map[string]any{"combinations": []any{map[string]any{"name": "c", "factors": map[string]any{"A": 1.5, "B": -2.0}}}}})
	if err != nil {
		t.Fatal(err)
	}
	direct, err := ExportViewer(ctx, parsed(t, shellResultsPlate+`"loads":[{"elements":"all","p":-1500},{"nodes":"right","fy":-1000,"fx":-6000}]}`), Options{}, map[string]any{"symbols": false})
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Shell_Top_Von_Mises", "Shell_Bottom_Von_Mises"} {
		var f *ViewerField
		for i, o := range x.Results.Metadata.ResultFields {
			if o.ResultName == name {
				f = &x.Results.Metadata.ResultFields[i]
			}
			if strings.Contains(o.ResultName, "_S") && strings.HasSuffix(o.ResultName, "'") && strings.Contains(o.ResultName, "Top") && !o.Hidden {
				t.Errorf("%s is offered", o.ResultName)
			}
		}
		if f == nil || f.Derived == nil {
			t.Fatalf("no %s", name)
		}
		want := direct.Results.MeshResults[0].ResultFields[name].ModalValues[name+"__1"].Array
		q := map[string]float64{}
		for i, w := range want {
			for c, of := range f.Derived.Of {
				sum := 0.0
				for s, k := range map[int]float64{1: 1.5, 2: -2} {
					sum += k * x.Results.MeshResults[0].ResultFields[of].ModalValues[of+"__"+string(rune('0'+s))].Array[i]
				}
				q[c] = sum
			}
			near(t, name, f.Derived.value(q), w, 1e-6*(1+w))
		}
	}
}

// The arrow of the reaction of a pinned support touches its base, and the line over a distributed load bends with the bar.
func TestViewerArrowsAtTheirPlace(t *testing.T) {
	m := parsed(t, `{"problem":"structural","mesh":{"beam":{"L":10,"n":1,"elemType":"FRAME3D"}},"materials":{"m":{"E":2e11,"nu":0.3}},
"sections":{"s":{"A":0.01,"Iy":2e-5,"Iz":4e-5,"J":5e-5,"hy":0.3,"hz":0.15}},
"supports":[{"nodes":"start","fix":["ux","uy","uz","rx"]},{"nodes":"end","fix":["uy","uz"]}],"loads":[{"elements":"all","qz":-5000}]}`)
	err := buildViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}}, func(x *viewerExporter, _ *Result) error {
		bottom, tip := math.Inf(1), math.Inf(-1)
		deepest := 0.0
		for _, v := range x.meshes {
			for i, p := range v.points {
				switch {
				case v.symbols == "supports" && p[0] < 1:
					bottom = math.Min(bottom, p[2])
				case v.symbols == "reactions" && p[0] < 1:
					tip = math.Max(tip, p[2])
				case v.symbols == "loads" && p[2] > 0.5: // the line and the tails
					deepest = math.Min(deepest, v.onPoints["Disp_Z"][0][i])
				}
			}
		}
		near(t, "the tip of the arrow", tip, bottom, 1e-9)
		// 5qL⁴/384EI
		near(t, "the line at midspan", deepest, -5*5000*1e4/(384*2e11*4e-5), 1e-3)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
