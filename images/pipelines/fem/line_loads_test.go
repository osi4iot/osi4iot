package fem

import (
	"fmt"
	"math"
	"strings"
	"testing"
)

func TestLineLoads(t *testing.T) {
	for _, c := range []struct{ model, lines, want string }{
		// the bars of a beam are one stretch, whatever the order of their nodes; a gap is not filled
		{`"elemType":"FRAME2D","nodes":[[1,2],[3,2],[5,2],[7,2]],"elements":[[0,1],[2,1],[2,3]],"loads":[{"elements":"all","qy":-1}]`, `[[[0,0],[6,0]]]`, "[[[1 2] [7 2]]]"},
		{`"elemType":"FRAME2D","nodes":[[1,2],[3,2],[5,2],[7,2]],"elements":[[0,1],[2,1],[2,3]],"loads":[{"elements":[0,2],"qy":-1}]`, `[[[0,0],[2,0]],[[4,0],[6,0]]]`, "[[[1 2] [3 2]] [[5 2] [7 2]]]"},
		// a part of a bar, from its first node; two loads in the same place are one stretch; those of nothing do not count
		{`"mesh":{"beam":{"L":4,"n":1}},"loads":[{"elements":0,"qy":[0,-3],"span":[0.25,0.5]},{"elements":0,"qx":2,"spanDistance":[1,1.5]},{"elements":0,"qy":0}]`, `[[1,0],[2,0]]`, "[[[1 0] [2 0]]]"},
		{`"elemType":"FRAME3D","nodes":[[0,0,0],[0,3,4]],"elements":[[0,1]],"loads":[{"elements":0,"qz":-1}]`, `[[[0,3,4],[0,0,0]]]`, "[[[0 0 0] [0 3 4]]]"},
		// parallel lines are not one
		{`"mesh":{"frame":{"x":[4],"y":[5],"z":[3]}},"loads":[{"elements":"beamsX","qz":-1}]`, `[[[0,0,3],[4,0,3]],[[0,5,3],[4,5,3]]]`, "[[[0 0 3] [4 0 3]] [[0 5 3] [4 5 3]]]"},
		{`"mesh":{"beam":{"L":4,"n":1}},"loads":[{"elements":0,"at":0.5,"fy":-1}]`, `[]`, "[]"},
	} {
		m, err := ParseJSON([]byte(`{` + frameRest + `,"supports":[{"nodes":0,"fix":"fixed"}],` + c.model + `}`))
		if err != nil {
			t.Fatal(err)
		}
		if got := fmt.Sprint(m.Structure().LineLoads); got != c.want {
			t.Errorf("%s: %s", c.model, got)
		}
		check := func(lines string) string {
			x, err := ReadExpected(decoded(t, `{"lines":`+lines+`}`))
			if err != nil {
				t.Fatal(err)
			}
			var list []string
			for _, e := range m.Check(x, nil) {
				list = append(list, e.Message)
			}
			return strings.Join(list, "\n")
		}
		if got := check(c.lines); got != "" {
			t.Errorf("%s: %s", c.model, got)
		}
		if c.lines != "[]" {
			if got := check("[]"); !strings.Contains(got, "has none") {
				t.Errorf("%s: %s", c.model, got)
			}
		}
		// with a gap in the middle
		if got := check(`[[[0,0],[2,0]],[[4,0],[6,0]]]`); strings.HasPrefix(c.want, "[[[1 2] [7 2]]]") && !strings.Contains(got, "or only in a part") {
			t.Errorf("%s: %s", c.model, got)
		}
		// one that is not there
		if got := check(`[[[0,9],[1,9]]]`); !strings.Contains(got, "no distributed load along all of [[0,9") {
			t.Errorf("%s: %s", c.model, got)
		}
		if got := check(`[[[1,1],[1,1]]]`); !strings.Contains(got, "has no length") {
			t.Error(got)
		}
	}
	for _, text := range []string{`7`, `[7]`, `[[[0,0]]]`, `[[[0,0],[1]],[[0],"a"]]`, `[[[],[]]]`} {
		if _, err := ReadExpected(decoded(t, `{"lines":`+text+`}`)); err == nil {
			t.Error(text, "accepted")
		}
	}
}

func TestUsualMaterials(t *testing.T) {
	for name, want := range map[string]string{
		"steel": "steel", " Acero ": "steel", "S275": "steel", "Hormigón": "concrete C25", "HA-30": "concrete C30", "C30/37": "concrete C30", "ha25": "concrete C25",
		"Acero  inoxidable": "stainless steel", "aluminum": "aluminium", "madera": "timber", "C24": "timber", "C99": "", "": "", "unobtanium": "", "c": "", "ha": "",
	} {
		if got, _, _ := usualMaterial(name); got != want {
			t.Errorf("%q: %q", name, got)
		}
	}
	for to := range materialAlias {
		if _, _, ok := usualMaterial(to); !ok {
			t.Error(to)
		}
	}
	const rest = `"problem":"structural","mesh":{"beam":{"L":4,"n":1}},"sections":{"s":{"shape":{"rect":[0.1,0.2]}}},"supports":[{"nodes":"start","fix":"fixed"}],"loads":[{"nodes":"end","fy":-1000},{"gravity":[0,-9.81]}]`
	_, a := solved(t, `{`+rest+`,"materials":{"m":"acero"}}`)
	_, b := solved(t, `{`+rest+`,"materials":{"m":{"E":210e9,"nu":0.3,"rho":7850}}}`)
	near(t, "uy", a.Nodes["uy"][1], b.Nodes["uy"][1], 1e-12)
	if u := a.Summary.Structure.UsualMaterials["m"]; u.Usual != "steel" || u.E != 210e9 || u.Rho != 7850 || b.Summary.Structure.UsualMaterials != nil {
		t.Error(u)
	}
	if _, err := ParseJSON([]byte(`{` + rest + `,"materials":{"m":"unobtanium"}}`)); err == nil || !strings.Contains(err.Error(), `materials.m: there is no usual material "unobtanium"`) {
		t.Error(err)
	}
	// several, named and described
	m, _ := solved(t, `{"problem":"structural","mesh":{"frame":{"x":[4],"z":[3]}},"materials":{"c":"C30/37","v":{"E":7}},"sections":{"s":{"A":1,"Iz":1}},
"properties":[{"elements":"columns","section":"s","material":"c"},{"elements":"beams","section":"s","material":"v"}],"supports":[{"nodes":"base","fix":"fixed"}]}`)
	if m.elems[0].mat.E != 33e9 || m.elems[2].mat.E != 7 || math.Abs(m.elems[0].mat.G-33e9/2.4) > 1 {
		t.Error(*m.elems[0].mat)
	}
	// in heat problems and in both
	for _, text := range []string{
		`{"problem":"thermal","mesh":{"beam":{"L":4,"n":2}},"materials":{"m":"copper"},"sections":{"s":{"A":1}},"temperatures":[{"nodes":"start","T":0},{"nodes":"end","T":1}]}`,
		`{"problem":"thermomechanical","mesh":{"beam":{"L":2,"n":2}},"materials":{"m":"steel"},"sections":{"s":{"A":1,"Iz":1}},"analysis":{"type":"thermomechanical","dt":1,"steps":2,"T0":0,"Tref":0},"supports":[{"nodes":"start","fix":"fixed"}],"temperatures":[{"nodes":"end","T":1}]}`,
	} {
		if _, r := solved(t, text); r.Summary.Structure.UsualMaterials["m"].K == 0 {
			t.Error(text)
		}
	}
	// what it has not is still missing
	if _, err := ParseJSON([]byte(`{"problem":"electrical","mesh":{"beam":{"L":4,"n":2,"elemType":"BAR02"}},"materials":{"m":"copper"},"sections":{"s":{"A":1}},"voltages":[{"nodes":"start","V":0}]}`)); err == nil {
		t.Error("sigma")
	}
}
