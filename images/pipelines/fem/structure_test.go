package fem

import (
	"context"
	"fmt"
	"math"
	"reflect"
	"strings"
	"testing"
)

const frameRest = `"problem":"structural","materials":{"m":{"E":1e9,"nu":0.2}},"sections":{"s":{"shape":{"rect":[0.2,0.2]}}}`

func solved(t *testing.T, text string) (*Model, *Result) {
	t.Helper()
	m, err := ParseJSON([]byte(text))
	if err != nil {
		t.Fatal(err)
	}
	r, err := Solve(context.Background(), m, Options{})
	if err != nil {
		t.Fatal(err)
	}
	return m, r
}

func TestStructure(t *testing.T) {
	m, r := solved(t, `{`+frameRest+`,"mesh":{"frame":{"x":4,"y":[5],"z":[3]}},"supports":[{"nodes":"base","fix":"fixed"}],
"loads":[{"elements":"beamsX","qz":-1},{"elements":"beamsY","qz":0},{"nodes":"top","fx":2}]}`)
	h := 3.0
	want := &Structure{Elements: map[string]int{"FRAME3D": 8}, Size: []float64{4, 5, 3}, SupportedNodes: 4, LoadedNodes: 4,
		Bars: []BarGroup{{4, "z", 3, nil}, {2, "x", 4, nil}, {2, "y", 5, nil}}, LoadedBars: []BarGroup{{2, "x", 4, &h}}, members: 8}
	want.PointLoads = r.Summary.Structure.PointLoads
	if len(want.PointLoads) != 4 || want.PointLoads[1].On != "node" || !reflect.DeepEqual(want.PointLoads[1].At, []float64{4, 0, 3}) || !reflect.DeepEqual(want.PointLoads[1].F, map[string]float64{"fx": 2}) {
		t.Errorf("%+v", want.PointLoads)
	}
	want.LineLoads = [][2][]float64{{{0, 0, 3}, {4, 0, 3}}, {{0, 5, 3}, {4, 5, 3}}}
	want.Supports = r.Summary.Structure.Supports
	if len(want.Supports) != 4 {
		t.Errorf("supports %+v", want.Supports)
	}
	for _, s := range want.Supports {
		if s.Kind != "fixed" || s.At[2] != 0 || s.Fixed != nil {
			t.Errorf("support %+v", s)
		}
	}
	if !reflect.DeepEqual(r.Summary.Structure, want) {
		t.Errorf("%+v", r.Summary.Structure)
	}
	for text, wrong := range map[string]string{
		`{"size":[4,5,3],"bars":8,"load":[8,0,-8]}`: "", `{"size":[3,4,5]}`: "", `{"size":[4.01,5,3]}`: "", `{}`: "",
		`{"size":[4]}`: "size", `{"size":[4,5]}`: "size", `{"size":[4,5,3.2]}`: "size", `{"size":[0]}`: "size", `{"bars":12}`: "bars", `{"bars":0}`: "bars",
		`{"load":[8,0,-80]}`: "load", `{"load":[0,0,-8]}`: "load", `{"size":[1],"bars":1}`: "size bars",
	} {
		x, err := ReadExpected(decoded(t, text))
		if err != nil {
			t.Fatal(text, err)
		}
		var got []string
		for _, e := range m.Check(x, r) {
			got = append(got, e.Path)
		}
		if strings.Join(got, " ") != wrong {
			t.Errorf("%s: %v", text, got)
		}
	}
	for _, text := range []string{`{"size":3}`, `{"size":[]}`, `{"bars":1.5}`, `{"bars":-1}`, `{"other":1}`, `{"load":["a"]}`} {
		if _, err := ReadExpected(decoded(t, text)); err == nil {
			t.Error(text, "accepted")
		}
	}
}

// Bars that follow one another are one for who describes the structure.
func TestBars(t *testing.T) {
	m, _ := solved(t, `{`+frameRest+`,"mesh":{"beam":{"L":4,"n":8}},"supports":[{"nodes":"start","fix":"fixed"}]}`)
	if m.Bars() != 1 || len(m.Check(Expected{Bars: new(int)}, nil)) != 1 {
		t.Error(m.Bars())
	}
	for _, n := range []int{1, 8} {
		if list := m.Check(Expected{Bars: &n}, nil); len(list) != 0 {
			t.Error(list)
		}
	}
}

func TestBetweenSupports(t *testing.T) {
	const nodes = `"elemType":"FRAME2D","nodes":[[0,0],[4,0],[0,3],[4,3]],"supports":[{"nodes":{"y":0},"fix":"%s"}]`
	for text, want := range map[string]bool{
		`"elements":[[0,1],[0,2],[2,3],[1,3]],` + fmt.Sprintf(nodes, "fixed"):                                       true,
		`"elements":[[0,1],[0,2],[2,3],[1,3]],` + fmt.Sprintf(nodes, "pinned"):                                      false, // its ends turn
		`"elements":[[0,2],[2,3],[1,3]],` + fmt.Sprintf(nodes, "fixed"):                                             false,
		`"mesh":{"beam":{"L":4,"n":1}},"supports":[{"nodes":"all","fix":"fixed"}],"loads":[{"elements":0,"qy":-1}]`: false, // a fixed beam
		`"mesh":{"beam":{"L":4,"n":2}},"supports":[{"nodes":["start"],"fix":"fixed"}]`:                              false,
	} {
		text = strings.Replace(text, `["start"]`, `"start"`, 1)
		m, r := solved(t, `{`+frameRest+`,`+text+`}`)
		if got := len(m.Check(Expected{}, r)) > 0; got != want || (len(r.Warnings) > 0) != want {
			t.Errorf("%s: %v %v", text, got, r.Warnings)
		}
	}
}

func TestFrameMesh(t *testing.T) {
	m, r := solved(t, `{`+frameRest+`,"mesh":{"frame":{"x":[4,5],"y":[6],"z":[3.5,3],"origin":[1,2,3]}},"supports":[{"nodes":"base","fix":"fixed"}],
"elementSets":{"own":[0]},"sets":{"mine":0},"loads":[{"elements":"beams1","qz":-1},{"elements":"beams2","qz":-10}]}`)
	// per storey: 6 columns, 4 beams along x, 3 along y, 36 m of beams
	if s := r.Summary.Structure; !reflect.DeepEqual(s.Size, []float64{9, 6, 6.5}) || s.Elements["FRAME3D"] != 26 || s.SupportedNodes != 6 {
		t.Errorf("%+v", s)
	}
	near(t, "fz", r.Summary.Applied["fz"], -36*11, 1e-9)
	for name, n := range map[string]int{"columns": 12, "columns1": 6, "columns2": 6, "beams": 14, "beams1": 7, "beams2": 7, "beamsX": 8, "beamsY": 6, "own": 1} {
		list, err := m.SelectElements(name)
		if err != nil || len(list) != n {
			t.Errorf("%s: %v %v", name, list, err)
		}
		for _, k := range list {
			a, b := m.Nodes[m.ElementNodes(k)[0]], m.Nodes[m.ElementNodes(k)[1]]
			if strings.HasPrefix(name, "beams") && (a[2] != b[2] || a[2] == 3) {
				t.Errorf("%s: %v %v", name, a, b)
			}
			if strings.HasPrefix(name, "columns") && (a[0] != b[0] || a[1] != b[1] || a[2] >= b[2]) {
				t.Errorf("%s: %v %v", name, a, b)
			}
		}
	}
	for name, z := range map[string]float64{"base": 3, "level1": 6.5, "level2": 9.5, "top": 9.5} {
		list, err := m.SelectNodes(name)
		if err != nil || len(list) != 6 {
			t.Errorf("%s: %v %v", name, list, err)
		}
		for _, n := range list {
			near(t, name, m.Nodes[n][2], z, 1e-12)
		}
	}
	// without y, a plane frame: y is vertical
	_, r = solved(t, `{`+frameRest+`,"mesh":{"frame":{"x":5,"z":[3]}},"supports":[{"nodes":"base","fix":"fixed"}],"loads":[{"elements":"beams","qy":-2}]}`)
	if s := r.Summary.Structure; s.Elements["FRAME2D"] != 3 || !reflect.DeepEqual(s.Size, []float64{5, 3}) {
		t.Errorf("%+v", s)
	}
	near(t, "fy", r.Summary.Applied["fy"], -10, 1e-9)
	for _, text := range []string{`{"x":[3]}`, `{"z":[3]}`, `{"x":[],"z":[3]}`, `{"x":[0],"z":[3]}`, `{"x":[-1],"z":3}`, `{"x":"a","z":3}`, `{"x":3,"z":3,"floors":2}`,
		`{"x":3,"z":3,"elemType":"FRAME3D"}`, `{"x":3,"z":3,"elemType":"TRUSS2D"}`} {
		if _, err := Generate("frame", decoded(t, text)); err == nil {
			t.Error(text, "accepted")
		}
	}
}

// Loads by their position.
func TestPointLoadByPosition(t *testing.T) {
	const portal = `"mesh":{"frame":{"x":[5],"z":[3],"origin":[1,2]}},"supports":[{"nodes":"base","fix":"fixed"}]`
	const space = `"mesh":{"frame":{"x":[4],"y":[6],"z":[3]}},"supports":[{"nodes":"base","fix":"fixed"}]`
	for _, c := range []struct{ mesh, point, same string }{
		{portal, `{"point":[3,5],"fy":-9,"fx":2}`, `{"elements":2,"at":0.4,"fy":-9,"fx":2}`},
		{portal, `{"point":[1,3.5],"fx":7,"mz":3}`, `{"elements":0,"at":0.5,"fx":7,"mz":3}`}, // inside a column
		{portal, `{"point":[6,5],"fy":-9}`, `{"nodes":3,"fy":-9}`},                           // a node
		{portal, `{"point":[6.001,4.999],"fy":-9}`, `{"nodes":3,"fy":-9}`},                   // rounded
		{space, `{"point":[4,1.5,3],"fz":-9,"mx":2}`, `{"elements":"beamsY","at":0.25,"fz":-9,"mx":2}`},
		{space, `{"point":[0,0,1],"fy":4}`, `{"elements":0,"atDistance":1,"fy":4}`},
	} {
		same := c.same
		if c.mesh == space {
			same = strings.Replace(same, `"beamsY"`, `7`, 1)
		}
		m, a := solved(t, `{`+frameRest+`,`+c.mesh+`,"loads":[`+c.point+`]}`)
		_, b := solved(t, `{`+frameRest+`,`+c.mesh+`,"loads":[`+same+`]}`)
		for name, v := range a.Summary.Max {
			if x := b.Summary.Max[name]; v.Value-x.Value > 1e-2*(1e-9+abs(x.Value)) || x.Value-v.Value > 1e-2*(1e-9+abs(x.Value)) {
				t.Errorf("%s: %s %v %v", c.point, name, v.Value, x.Value)
			}
		}
		if s := m.Structure(); len(s.PointLoads) != 1 || !reflect.DeepEqual(s.PointLoads[0].F, b.Summary.Structure.PointLoads[0].F) || s.PointLoads[0].On != b.Summary.Structure.PointLoads[0].On {
			t.Errorf("%s: %+v %+v", c.point, s.PointLoads, b.Summary.Structure.PointLoads)
		}
	}
	for text, want := range map[string]string{
		portal + `,"loads":[{"point":[3,4],"fy":-1}]`:  "there is no node or bar",
		portal + `,"loads":[{"point":[3,5]}]`:          "has no force",
		portal + `,"loads":[{"point":[3,5],"fz":1}]`:   "no meaning in 2D",
		portal + `,"loads":[{"point":[3,5,0],"fy":1}]`: "loads[0].point",
		portal + `,"loads":[{"point":[1,5],"fz":1}]`:   "has no uz",
		`"mesh":{"truss":{"nodes":[[0,0],[2,0],[1,1]],"bars":[[0,1],[1,2],[0,2]]}},"supports":[{"nodes":[0,1],"fix":"pinned"}],"loads":[{"point":[1,0],"fy":-1}]`:      "only takes loads at its nodes",
		`"elemType":"FRAME2D","nodes":[[0,0],[2,2],[0,2],[2,0]],"elements":[[0,1],[2,3]],"supports":[{"nodes":[0,2],"fix":"fixed"}],"loads":[{"point":[1,1],"fy":-1}]`: "cross",
	} {
		if _, err := ParseJSON([]byte(`{` + frameRest + `,` + text + `}`)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", text, err)
		}
	}
	// the position is compared from the lower left corner, whatever the origin; gravity is not a concentrated load
	m, r := solved(t, `{`+strings.Replace(frameRest, `"nu"`, `"rho":10,"nu"`, 1)+`,`+portal+`,"masses":[{"nodes":"top","m":3}],"loads":[{"gravity":[0,-9.81]},{"point":[3,5],"fy":-9},{"point":[3,5],"fx":1}]}`)
	if m.PointLoads() != 2 {
		t.Error(m.points)
	}
	// what is missing is told so that it can be copied, in the coordinates of the model (its corner is 1, 2)
	if x, _ := ReadExpected(decoded(t, `{"points":[[2,3],[4,3]]}`)); !strings.Contains(fmt.Sprint(m.Check(x, r)), `{"point": [5,5], …}`) {
		t.Error(m.Check(x, r))
	}
	for text, n := range map[string]int{`{"points":[[2,3]]}`: 0, `{"points":[2,3]}`: 0, `{"points":[[2,3],[5,3]]}`: 1, `{"points":[[3,5]]}`: 2, `{"points":[]}`: 1} {
		x, err := ReadExpected(decoded(t, text))
		if err != nil || len(m.Check(x, r)) != n {
			t.Errorf("%s: %v %v", text, err, m.Check(x, r))
		}
	}
}

func abs(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

// The supports as the solver takes them: what the agent compares with the drawing.
func TestStructureSupports(t *testing.T) {
	m, r := solved(t, `{`+frameRest+`,"elemType":"FRAME2D","nodes":[[0,0],[0,4],[2,4],[2,0],[1,4]],"elements":[[0,1],[1,4],[4,2],[2,3]],
"supports":[{"nodes":{"y":0},"fix":"fixed"},{"nodes":3,"fix":"pinned"},{"nodes":4,"fix":{"uy":-0.001}}],"loads":[{"nodes":1,"fx":5}]}`)
	want := []Support{{At: []float64{0, 0}, Kind: "fixed"}, {At: []float64{2, 0}, Kind: "fixed"},
		{At: []float64{1, 4}, Kind: "partial", Fixed: []string{"uy"}, Moved: map[string]float64{"uy": -0.001}}}
	if got := r.Summary.Structure.Supports; !reflect.DeepEqual(got, want) {
		t.Errorf("%+v", got)
	}
	if len(m.warnings) != 1 || !strings.Contains(m.warnings[0], "fixed: 3") {
		t.Errorf("%q", m.warnings)
	}
	_, r = solved(t, `{`+frameRest+`,"elemType":"FRAME2D","nodes":[[0,0],[0,4],[2,4],[2,0]],"elements":[[0,1],[1,2],[2,3]],
"supports":[{"nodes":0,"fix":"fixed"},{"nodes":3,"fix":"pinned"}],"loads":[{"nodes":1,"fx":5}]}`)
	if got := r.Summary.Structure.Supports; len(got) != 2 || got[1].Kind != "pinned" || len(r.Warnings) != 0 {
		t.Errorf("%+v %q", got, r.Warnings)
	}
	if mz := r.Reactions["mz"]; mz["3"] != 0 {
		t.Errorf("a moment at the pin: %v", mz)
	}
}

func TestContinuousBeam(t *testing.T) {
	// Two spans of 5 m with 15 kN in the middle of each (3D, z vertical): the middle support takes 2·11P/16 and
	// the moment over it is 3PL/16.
	const P, L = 15000.0, 5.0
	beam := func(middle string) string {
		return `{` + springRest + `,"mesh":{"beam":{"L":10,"n":4,"elemType":"FRAME3D"}},
"properties":[{"elements":"all","material":"m","section":"s"}],
"supports":[{"nodes":"start","fix":["ux","uy","uz","rx"]},{"nodes":"end","fix":["uy","uz"]},{"nodes":{"x":5},"fix":` + middle + `}],
"loads":[{"nodes":{"x":2.5},"fz":-15000},{"nodes":{"x":7.5},"fz":-15000}]}`
	}
	m, r := solved(t, beam(`["uz"]`))
	near(t, "middle", r.Reactions["fz"]["2"], 2*11*P/16, 1e-6)
	near(t, "end", r.Reactions["fz"]["0"], 5*P/16, 1e-6)
	if m.Bars() != 2 {
		t.Errorf("a beam of two spans is %d bars", m.Bars())
	}
	two := 2
	if errs := m.Check(Expected{Size: []float64{10}, Bars: &two}, r); len(errs) != 0 {
		t.Errorf("%v", errs)
	}
	if len(r.Warnings) != 0 {
		t.Errorf("%q", r.Warnings)
	}
	peak := 0.0
	for _, v := range r.Elements.My {
		for _, x := range v {
			peak = math.Max(peak, math.Abs(x))
		}
	}
	for _, v := range r.Elements.Mz {
		for _, x := range v {
			peak = math.Max(peak, math.Abs(x))
		}
	}
	near(t, "moment over the support", peak, 3*P*L/16, 1e-6)
	// the summary has the lowest and the highest moment with their sign: under the loads 5PL/32, over the support
	// −3PL/16 (with the sign of the axis that bends)
	moment := r.Summary.Range["My"]
	if math.Abs(moment.Max.Value)+math.Abs(moment.Min.Value) < 1 {
		moment = r.Summary.Range["Mz"]
	}
	lo, hi := math.Min(math.Abs(moment.Min.Value), math.Abs(moment.Max.Value)), math.Max(math.Abs(moment.Min.Value), math.Abs(moment.Max.Value))
	if moment.Min.Value*moment.Max.Value >= 0 {
		t.Errorf("the moments have both signs: %+v", moment)
	}
	near(t, "moment under a load", lo, 5*P*L/32, 1e-6)
	near(t, "moment over the support", hi, 3*P*L/16, 1e-6)
	// the deflection is largest between two nodes (0.447 L from the end, as a propped cantilever): PL³/(48√5 EI)
	deflection := r.Summary.Range["uz"].Min
	nodal := 0.0
	for _, v := range r.Nodes["uz"] {
		nodal = math.Min(nodal, v)
	}
	if deflection.Element == nil || deflection.Value >= nodal {
		t.Errorf("the deflection between nodes is not in the summary: %+v, nodes %g", deflection, nodal)
	}
	near(t, "largest deflection", -deflection.Value, P*L*L*L/(48*math.Sqrt(5)*2e11*4e-5), 1e-2) // Iz: the bending of this bar
	if r.Summary.Max["uz"].Value != deflection.Value {
		t.Errorf("max %+v, range %+v", r.Summary.Max["uz"], deflection)
	}

	// the middle support fixes uy, which nothing pushes: it is a beam of 10 m, and it is told
	_, r = solved(t, beam(`["uy"]`))
	near(t, "middle", r.Reactions["fz"]["2"], 0, 1e-9)
	if len(r.Warnings) != 1 || !strings.Contains(r.Warnings[0], "nodes 2 take no force") || !strings.Contains(r.Warnings[0], "fixes uy") {
		t.Errorf("%q", r.Warnings)
	}
}

// A building: the frame with a slab of SHELL3D on each storey, joined to the beams (cut at its points).
func TestFrameSlabs(t *testing.T) {
	model := `{"problem":"structural","materials":{"c":"HA-25"},"sections":{"col":{"shape":{"rect":[0.3,0.3]}},"beam":{"shape":{"rect":[0.3,0.5]}}},
"mesh":{"frame":{"x":[4,4],"y":[5],"z":[3,3],"slabs":%s}},"properties":[{"elements":"columns","section":"col"},{"elements":"beams","section":"beam"}],
"supports":[{"nodes":"base","fix":"fixed"}],"loads":[{"elements":"slabs","qz":-10000}]}`
	m, r := solved(t, fmt.Sprintf(model, "true"))
	s := r.Summary.Structure
	// ten cells at least in each direction: 10 × 10 a storey, two triangles each
	if s.Elements["SHELL3D"] != 2*2*10*10 || s.SupportedNodes != 6 {
		t.Errorf("%+v", s)
	}
	near(t, "fz", r.Summary.Applied["fz"], -10000*8*5*2, 1e-9)
	near(t, "reactions", r.Summary.Reactions["fz"], 10000*8*5*2, 1e-6)
	// the beams cut by the slab still count as one a bay (expected_bars of the agents)
	if b := m.Bars(); b != 26 {
		t.Errorf("%d bars", b)
	}
	for name, n := range map[string]int{"slabs": 400, "slabs1": 200, "columns": 12, "level1": 6, "top": 6} {
		var list []int
		var err error
		if strings.HasPrefix(name, "level") || name == "top" {
			list, err = m.SelectNodes(name)
		} else {
			list, err = m.SelectElements(name)
		}
		if err != nil || len(list) != n {
			t.Errorf("%s: %d %v", name, len(list), err)
		}
	}
	// its thickness, given or by default
	for slabs, want := range map[string]float64{"true": FrameSlabThickness, "0.2": 0.2, `{"t":0.3,"cell":2}`: 0.3} {
		m, _ := solved(t, fmt.Sprintf(model, slabs))
		for _, el := range m.elems {
			if el.typ.name == "SHELL3D" && el.sec.T != want {
				t.Fatalf("%s: t %g", slabs, el.sec.T)
			}
		}
	}
	// cells no larger than 1 m in a large building; of the size given
	for text, want := range map[string]int{`"x":[6,6,6],"slabs":true`: 18 * 10, `"x":[4,4],"slabs":{"cell":2}`: 4 * 3} {
		g, err := Generate("frame", decoded(t, `{"y":[5],"z":[3],`+text+`}`))
		if err != nil {
			t.Fatal(err)
		}
		if shells := g["elementSets"].(map[string]any)["slabs"].([]any); len(shells) != 2*want {
			t.Errorf("%s: %d triangles", text, len(shells))
		}
	}
	for _, text := range []string{`{"x":3,"z":3,"slabs":true}`, `{"x":3,"y":3,"z":3,"slabs":-1}`, `{"x":3,"y":3,"z":3,"slabs":{"t":0.2,"h":1}}`} {
		if _, err := Generate("frame", decoded(t, text)); err == nil {
			t.Error(text, "accepted")
		}
	}
}
