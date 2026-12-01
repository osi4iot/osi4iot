package fem

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// The examples of sopy_fem, and others, against its own results in full precision
// (testdata/sopy/*/ref.json, written by running it).
func TestSopyReferences(t *testing.T) {
	dirs, _ := filepath.Glob("testdata/sopy/*")
	if len(dirs) < 15 {
		t.Fatalf("%d examples", len(dirs))
	}
	for _, dir := range dirs {
		name := filepath.Base(dir)
		data, err := os.ReadFile(dir + "/data.json")
		if err != nil {
			t.Fatal(err)
		}
		var ref struct {
			Ndof  int
			U     [][]float64
			R     [][]*float64
			F     []float64
			Steps []int
			Hist  [][][]float64
		}
		text, _ := os.ReadFile(dir + "/ref.json")
		if err := json.Unmarshal(text, &ref); err != nil {
			t.Fatal(name, err)
		}
		v, err := decodeJSON(data)
		if err != nil {
			t.Fatal(err)
		}
		model, err := FromSopy(v)
		if err != nil {
			t.Error(name, err)
			continue
		}
		if model["problem"] == "structural" && ref.F != nil { // every displacement, at every step
			var f []any
			for _, d := range []string{"ux", "uy", "rz"}[:ref.Ndof] {
				f = append(f, d)
			}
			model["output"] = dict{"history": list{dict{"nodes": "all", "fields": f}}}
		}
		m, err := Parse(model)
		if err != nil {
			t.Error(name, err)
			continue
		}
		r, err := Solve(context.Background(), m, Options{})
		if err != nil {
			t.Error(name, err)
			continue
		}
		dof, force := []string{"ux", "uy", "rz"}, []string{"fx", "fy", "mz"}
		if r.Problem == "thermal" {
			dof, force = []string{"T"}, []string{"Q"}
		} else if r.Problem == "electrical" {
			dof, force = []string{"V"}, []string{"I"}
		}
		for i, f := range ref.F {
			near(t, name+" f", r.Modes[i].F, f, 1e-6)
		}
		top := 0.0
		for _, h := range ref.Hist {
			for _, n := range h {
				for _, x := range n {
					top = math.Max(top, math.Abs(x))
				}
			}
		}
		for s, step := range ref.Steps {
			for n, u := range ref.Hist[s] {
				for d, x := range u {
					if g := r.History[d].Values[step][n]; math.Abs(g-x) > 1e-5*top {
						t.Errorf("%s: step %d, %s of node %d = %g, want %g", name, step, dof[d], n, g, x)
					}
				}
			}
		}
		for n, u := range ref.U {
			for d, x := range u {
				near(t, name+" "+dof[d], r.Nodes[dof[d]][n], x, 1e-8)
				if x := ref.R[n][d]; x != nil {
					got := r.Reactions[force[d]][strconv.Itoa(n)]
					if math.Abs(got-*x) > 1e-8*r.Summary.Reactions["x"]+1e-7*math.Max(1e-6, math.Abs(*x))+1e-6*r.scale() {
						t.Errorf("%s: reaction %s of node %d = %g, want %g", name, force[d], n, got, *x)
					}
				}
			}
		}
	}
}

func (r *Result) scale() float64 {
	top := 0.0
	for _, m := range r.Reactions {
		for _, v := range m {
			top = math.Max(top, math.Abs(v))
		}
	}
	return top
}

func TestSopyIsRecognised(t *testing.T) {
	data, err := os.ReadFile("testdata/sopy/dynamics_FRAME02/data.json")
	if err != nil {
		t.Fatal(err)
	}
	r, err := SolveJSON(context.Background(), data, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if len(r.History) != 1 || r.History[0].Field != "uy" || r.History[0].Nodes[0] != 12 || len(r.Time) != 800 {
		t.Errorf("history %+v", r.History[0].Nodes)
	}
}

// A distributed load on an inclined bar: sopy_fem takes the moments of a
// horizontal one. Here, those of the bar: they are the same as in another axes.
func TestSopyInclinedFrame(t *testing.T) {
	r, err := SolveJSON(context.Background(), []byte(`{"ProblemType":"Structural_Mechanics","AnalysisType":"StaticAnalysis","Mesh":{"ElemType":"FRAME02","Nodes":[{"x":0,"y":0},{"x":0,"y":2}],
	"Elements":[{"Connectivities":[1,2],"MaterialId":1}]},"Materials":[{"Young":1000,"Area":1,"Inertia":1}],"Constraints":[{"Node":1,"Activation":[1,1,1],"Values":[0,0,0]},{"Node":2,"Activation":[true,true,true],"Values":[0,0,0]}],
	"Loads":{"Line_Loads":[{"Node_ini":2,"Node_end":1,"qx":6}]}}`), Options{})
	if err != nil {
		t.Fatal(err)
	}
	near(t, "M", math.Abs(r.Reactions["mz"]["0"]), 6*4/12.0, 1e-9)
}

func TestSopyErrors(t *testing.T) {
	data, _ := os.ReadFile("testdata/sopy/dynamics_FRAME02/data.json")
	for name, c := range map[string][3]string{
		"type":     {`"FRAME02"`, `"QU08"`, "Mesh.ElemType"},
		"node":     {`"Node": 13, "Amplitudes"`, `"Node": 14, "Amplitudes"`, "Dynamics_Loads.Harmonic_Point_Loads[0].Node"},
		"problem":  {`"Structural_Mechanics"`, `"Other"`, "ProblemType"},
		"analysis": {`"DynamicsAnalysis"`, `"Modal"`, "AnalysisType"},
		"key":      {`"Masses"`, `"Mases"`, "Mases"},
		"mass":     {`"Node_end": 11,`, `"Node_end": 12,`, "Masses.Line_Mass[0].Node_ini"},
		"result":   {`"Disp_y"`, `"Theta"`, "Postprocess.Show_dynamics_evolution[0].Result"},
		"young":    {`"Young"`, `"Yung"`, "Materials[0].Yung"},
	} {
		v, _ := decodeJSON(data)
		compact, _ := json.Marshal(v)
		text := strings.NewReplacer(`":`, `": `, `,"`, `, "`).Replace(string(compact))
		old := c[0]
		if name == "node" {
			old = `"Amplitudes"`
		}
		if !strings.Contains(text, old) {
			t.Fatalf("%s: %q is not in the example", name, old)
		}
		if name == "node" {
			text = strings.Replace(text, `, "Node": 13}], `, `, "Node": 14}], `, 1)
			text = strings.Replace(text, `"Load_Frequency(Hz)": 0.159, "Node": 13`, `"Load_Frequency(Hz)": 0.159, "Node": 14`, 1)
		} else {
			text = strings.Replace(text, old, c[1], 1)
		}
		_, err := ParseJSON([]byte(text))
		var e *ValidationError
		if !errors.As(err, &e) {
			t.Errorf("%s: %v", name, err)
			continue
		}
		found := false
		for _, f := range e.Errors {
			found = found || f.Path == c[2]
		}
		if !found {
			t.Errorf("%s: no error at %s: %v", name, c[2], err)
		}
	}
	for _, text := range []string{`{"ProblemType":1,"Mesh":2}`, `{"ProblemType":"Thermal","Mesh":{}}`, `{"ProblemType":"Thermal","Mesh":null}`} {
		if _, err := ParseJSON([]byte(text)); err == nil {
			t.Errorf("%s must fail", text)
		}
	}
}

// The static loads of a model do not act in its dynamic analysis.
func TestSopyDynamicsWithoutStaticLoads(t *testing.T) {
	data, _ := os.ReadFile("testdata/sopy/dynamics_FRAME02/data.json")
	v, _ := decodeJSON(data)
	v.(dict)["Loads"] = dict{"Point_Loads": list{dict{"Node": 13.0, "Values": list{0.0, 1e6, 0.0}}}}
	m, err := FromSopy(v)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(m["loads"].(list)); n != 1 || m["loads"].(list)[0].(dict)["function"] != "f1" {
		t.Errorf("%d loads: %v", n, m["loads"])
	}
}
