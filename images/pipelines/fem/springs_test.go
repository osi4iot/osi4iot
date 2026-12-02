package fem

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"testing"
)

const springRest = `"problem":"structural","materials":{"m":{"E":2e11,"nu":0.3,"rho":7850}},"sections":{"s":{"A":0.01,"Iy":2e-5,"Iz":4e-5,"J":5e-5,"hy":0.3,"hz":0.15}}`

func TestSpringAtNode(t *testing.T) {
	// A cantilever whose tip rests on a spring: δ = P / (k + 3EI/L³).
	const L, P, k, EI = 3.0, 10000.0, 2e6, 2e11 * 4e-5
	_, r := solved(t, `{`+springRest+`,"elemType":"FRAME2D","nodes":[[0,0],[3,0]],"elements":[[0,1]],
"properties":[{"elements":"all","material":"m","section":"s"}],"supports":[{"nodes":0,"fix":"fixed"}],
"springs":[{"nodes":1,"k":{"uy":2e6}}],"loads":[{"nodes":1,"fy":-10000}]}`)
	want := -P / (k + 3*EI/(L*L*L))
	near(t, "uy", r.Nodes["uy"][1], want, 1e-9)
	near(t, "spring", r.SpringReactions["fy"]["1"], -k*want, 1e-9)
	near(t, "spring total", r.Summary.Springs["fy"], -k*want, 1e-9)
	near(t, "reactions", r.Summary.Reactions["fy"], P, 1e-9)
	if st := r.Summary.Structure; st.SpringNodes != 1 || st.FoundationElements != 0 {
		t.Errorf("%+v", st)
	}
	if r.Summary.Equilibrium > 1e-9 {
		t.Error("equilibrium", r.Summary.Equilibrium)
	}
	// a rotational spring at a pin: M = kθ
	_, r = solved(t, `{`+springRest+`,"elemType":"FRAME2D","nodes":[[0,0],[3,0]],"elements":[[0,1]],
"properties":[{"elements":"all","material":"m","section":"s"}],"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["uy"]}],
"springs":[{"nodes":0,"k":{"rz":1e6}}],"loads":[{"nodes":1,"mz":1000}]}`)
	near(t, "moment of the spring", r.SpringReactions["mz"]["0"], -1e6*r.Nodes["rz"][0], 1e-9)
	if m := r.Elements.Mz[0][0]; math.Abs(m-r.SpringReactions["mz"]["0"]) > 1e-6*1000 && math.Abs(m+r.SpringReactions["mz"]["0"]) > 1e-6*1000 {
		t.Errorf("the moment at the spring is %g, its reaction %g", m, r.SpringReactions["mz"]["0"])
	}
}

// A long beam on elastic ground with a load in the middle (Hetényi): w = Pλ/2k,
// M = P/4λ under the load, λ = (k/4EI)^¼.
func TestFoundationBeam(t *testing.T) {
	const P, k, EI = 100000.0, 5e7, 2e11 * 4e-5
	lambda := math.Pow(k/(4*EI), 0.25)
	for _, c := range []struct{ name, nodes, k string }{
		{"horizontal", `[[0,0],[20,0],[40,0]]`, `{"uy":5e7}`},
		{"local axes", `[[0,0],[20,0],[40,0]]`, `{"uy":5e7},"axes":"local"`},
	} {
		_, r := solved(t, `{`+springRest+`,"elemType":"FRAME2D","nodes":`+c.nodes+`,"elements":[[0,1],[1,2]],
"properties":[{"elements":"all","material":"m","section":"s"}],"supports":[{"nodes":1,"fix":["ux"]}],
"springs":[{"elements":"all","k":`+c.k+`}],"loads":[{"nodes":1,"fy":-100000}]}`)
		near(t, c.name+" w", r.Nodes["uy"][1], -P*lambda/(2*k), 2e-3)
		mz := r.Elements.Mz[0]
		near(t, c.name+" M", mz[len(mz)-1], P/(4*lambda), 5e-3)
		near(t, c.name+" ground", r.Summary.Springs["fy"], P, 1e-6)
		if r.Summary.Equilibrium > 1e-8 || len(r.SpringReactions) != 0 {
			t.Error(c.name, r.Summary.Equilibrium, r.SpringReactions)
		}
	}
	// The same beam inclined, with the ground in its local axes, bends the same.
	c, s := math.Cos(0.5), math.Sin(0.5)
	nodes := fmt.Sprintf(`[[0,0],[%g,%g],[%g,%g]]`, 20*c, 20*s, 40*c, 40*s)
	_, r := solved(t, `{`+springRest+`,"elemType":"FRAME2D","nodes":`+nodes+`,"elements":[[0,1],[1,2]],
"properties":[{"elements":"all","material":"m","section":"s"}],
"springs":[{"elements":"all","k":{"ux":0,"uy":5e7},"axes":"local"},{"elements":"all","k":{"ux":1e9},"axes":"local"}],
"loads":[{"nodes":1,"fx":`+fmt.Sprint(P*s)+`,"fy":`+fmt.Sprint(-P*c)+`}]}`)
	mz := r.Elements.Mz[0]
	near(t, "inclined M", mz[len(mz)-1], P/(4*lambda), 5e-3)
	near(t, "inclined w", r.Nodes["ux"][1]*s-r.Nodes["uy"][1]*c, P*lambda/(2*k), 2e-3)
}

// A plate lying on the ground under a uniform pressure sinks as a whole: w = p/k.
func TestFoundationShell(t *testing.T) {
	model := `{"problem":"structural","mesh":{"rect":{"lx":4,"ly":3,"nx":4,"ny":3,"elemType":"SHELL3D"}},
"materials":{"m":{"E":3e10,"nu":0.2}},"sections":{"s":{"t":0.2}},"properties":[{"elements":"all","material":"m","section":"s"}],
"supports":[{"nodes":0,"fix":["ux","uy","rz"]},{"nodes":1,"fix":["uy"]}],
"springs":[{"elements":"all","k":{"uz":2e7}}],"loads":[{"elements":"all","p":-10000}]}`
	_, r := solved(t, model)
	for i, w := range r.Nodes["uz"] {
		near(t, "w", w, -10000/2e7, 1e-6)
		_ = i
	}
	near(t, "ground", r.Summary.Springs["fz"], 10000*12, 1e-6)
	if st := r.Summary.Structure; st.FoundationElements != 24 || st.SpringNodes != 0 {
		t.Errorf("%+v", st)
	}
	// in local axes (the normal), the same
	_, r = solved(t, strings.Replace(model, `"k":{"uz":2e7}}`, `"k":{"uz":2e7},"axes":"local"}`, 1))
	near(t, "w local", r.Nodes["uz"][7], -10000/2e7, 1e-6)
}

// The springs are in the stiffness of the dynamic analyses too: a free beam on
// the ground vibrates as a whole at ω² = k/ρA.
func TestFoundationModal(t *testing.T) {
	_, r := solved(t, `{`+springRest+`,"elemType":"FRAME2D","nodes":[[0,0],[4,0]],"elements":[[0,1]],
"properties":[{"elements":"all","material":"m","section":"s"}],"supports":[{"nodes":0,"fix":["ux"]}],
"springs":[{"elements":"all","k":{"uy":1e6}}],"analysis":{"type":"modal","modes":2}}`)
	w := math.Sqrt(1e6 / (7850 * 0.01))
	for _, mode := range r.Modes[:2] {
		near(t, "f", mode.F, w/(2*math.Pi), 1e-6)
	}
}

func TestSpringErrors(t *testing.T) {
	base := `{` + springRest + `,"elemType":"%s","nodes":[[0,0],[3,0]],"elements":[[0,1]],"properties":[{"elements":"all","material":"m","section":"s"}],
"supports":[{"nodes":0,"fix":"fixed"}],"springs":[%s]}`
	for spring, want := range map[string]string{
		`{"nodes":1}`:                             "springs[0].k",
		`{"nodes":1,"k":{}}`:                      "springs[0].k",
		`{"nodes":1,"k":{"uy":-1}}`:               "springs[0].k.uy",
		`{"nodes":1,"k":{"uz":1}}`:                "springs[0].k",
		`{"nodes":1,"elements":0,"k":{"uy":1}}`:   "springs[0].nodes",
		`{"elements":0,"k":{"rz":1}}`:             "springs[0].k.rz",
		`{"elements":0,"k":{"uz":1}}`:             "springs[0].k",
		`{"nodes":1,"k":{"uy":1},"axes":"local"}`: "springs[0].axes",
		`{"nodes":1,"k":{"uy":1},"other":1}`:      "springs[0].other",
		`{"nodes":1,"k":{"uy":1,"ux":"a"}}`:       "springs[0].k.ux",
	} {
		_, err := ParseJSON([]byte(fmt.Sprintf(base, "FRAME2D", spring)))
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", spring, err)
		}
	}
	_, err := ParseJSON([]byte(fmt.Sprintf(base, "TRUSS2D", `{"elements":0,"k":{"uy":1}}`)))
	if err == nil || !strings.Contains(err.Error(), "foundation is for frames") {
		t.Error(err)
	}
}

// A stiff spring raises the highest frequency: the stability limit of an
// explicit integration takes it, and stays safe.
func TestSpringStability(t *testing.T) {
	model := func(analysis string) string {
		return `{` + springRest + `,"elemType":"FRAME2D","nodes":[[0,0],[3,0]],"elements":[[0,1]],
"properties":[{"elements":"all","material":"m","section":"s"}],"supports":[{"nodes":0,"fix":"fixed"}],
"springs":[{"nodes":1,"k":{"uy":1e12}}],"loads":[{"nodes":1,"fy":1}],"analysis":` + analysis + `}`
	}
	_, err := SolveJSON(context.Background(), []byte(model(`{"type":"transient","dt":1,"steps":10,"newmark":{"gamma":0.5,"beta":0},"method":"direct"}`)), Options{})
	var s *SolveError
	if !errors.As(err, &s) {
		t.Fatalf("got %v", err)
	}
	var limit float64
	fmt.Sscanf(s.Message[strings.Index(s.Message, "≤ ")+len("≤ "):], "%g", &limit)
	_, r := solved(t, model(`{"type":"modal","modes":12}`))
	if lim := 2 / r.Modes[len(r.Modes)-1].Omega; limit > lim*1.001 || limit < lim/10 {
		t.Errorf("limit %g, with the true ω_max %g", limit, lim)
	}
}

// In a thermomechanical model the springs belong to the structure: a bar heated
// against a spring of its own stiffness takes half the force of a fixed one.
func TestSpringThermomechanical(t *testing.T) {
	out := `"output":{"history":[{"elements":1,"at":0.5,"fields":["N"]},{"nodes":2,"fields":["T"]}]}`
	r := solveDyn(t, thermo(`"elemType":"FRAME2D",`+line2D, "", bar,
		`"supports":[{"nodes":0,"fix":"fixed"},{"nodes":[1,2],"fix":["uy"]}],"springs":[{"nodes":2,"k":{"ux":150}}],"loads":[`+heat+`],`+out, ""))
	for _, i := range []int{7, 40} {
		near(t, "N", r.History[0].Values[i][0], -0.5*1000*0.3*1e-4*(r.History[1].Values[i][0]-20), 1e-3)
	}
}

// A mixed mesh, a slab of shells on four columns and edge beams that share its
// nodes, with the foot of the columns on rotational springs: the moment of the
// springs goes from nothing to that of a fixed foot as they stiffen, and the
// structure is in equilibrium.
func TestSpringSlabOnColumns(t *testing.T) {
	model := func(k float64) map[string]any {
		mesh, err := Generate("rect", map[string]any{"lx": 6.0, "ly": 4.0, "nx": 6.0, "ny": 4.0, "elemType": "SHELL3D", "origin": []any{0.0, 0.0, 3.0}})
		if err != nil {
			t.Fatal(err)
		}
		nodes, elems := mesh["nodes"].([]any), mesh["elements"].([]any)
		sets := mesh["sets"].(map[string]any)
		var slab, beams, columns, feet []any
		for i := range elems {
			slab = append(slab, float64(i))
		}
		for _, side := range []string{"bottom", "top", "left", "right"} {
			edge := sets[side].([]any)
			for i := 0; i+1 < len(edge); i++ {
				beams = append(beams, float64(len(elems)))
				elems = append(elems, []any{edge[i], edge[i+1]})
			}
		}
		for _, corner := range []string{"bl", "br", "tr", "tl"} {
			top := int(sets[corner].(float64))
			p := nodes[top].([]any)
			feet = append(feet, float64(len(nodes)))
			nodes = append(nodes, []any{p[0], p[1], 0.0})
			columns = append(columns, float64(len(elems)))
			elems = append(elems, []any{feet[len(feet)-1], float64(top)})
		}
		supports := []any{map[string]any{"nodes": feet, "fix": "fixed"}}
		var springs []any
		if k > 0 {
			supports = []any{map[string]any{"nodes": feet, "fix": []any{"ux", "uy", "uz", "rz"}}}
			springs = []any{map[string]any{"nodes": feet, "k": map[string]any{"rx": k, "ry": k}}}
		}
		return map[string]any{"problem": "structural", "elemType": "SHELL3D", "nodes": nodes, "elements": elems, "sets": sets,
			"elementSets": map[string]any{"slab": slab, "beams": beams, "columns": columns},
			"materials":   map[string]any{"c": map[string]any{"E": 30e9, "nu": 0.2}},
			"sections": map[string]any{"slab": map[string]any{"t": 0.2}, "beam": map[string]any{"shape": map[string]any{"rect": []any{0.3, 0.5}}},
				"column": map[string]any{"shape": map[string]any{"rect": []any{0.3, 0.3}}}},
			"properties": []any{map[string]any{"elements": "slab", "material": "c", "section": "slab"},
				map[string]any{"elements": "beams", "elemType": "FRAME3D", "material": "c", "section": "beam"},
				map[string]any{"elements": "columns", "elemType": "FRAME3D", "material": "c", "section": "column"}},
			"supports": supports, "springs": springs,
			"loads": []any{map[string]any{"elements": "slab", "p": -5000.0}, map[string]any{"nodes": "left", "fx": 4000.0}},
		}
	}
	solve := func(k float64) *Result {
		m, err := Parse(model(k))
		if err != nil {
			t.Fatal(err)
		}
		r, err := Solve(context.Background(), m, Options{})
		if err != nil {
			t.Fatal(err)
		}
		if r.Summary.Equilibrium > 1e-8 {
			t.Errorf("k %g: equilibrium %g", k, r.Summary.Equilibrium)
		}
		return r
	}
	foot := strconv.Itoa(35) // the first foot: 7·5 nodes of the slab before it
	fixed := solve(0).Reactions["my"][foot]
	soft, stiff := solve(1e3).SpringReactions["my"][foot], solve(1e12).SpringReactions["my"][foot]
	if math.Abs(fixed) < 1 || math.Abs(soft) > 1e-2*math.Abs(fixed) {
		t.Errorf("a soft foot takes %g, a fixed one %g", soft, fixed)
	}
	near(t, "stiff foot", stiff, fixed, 1e-3)
}
