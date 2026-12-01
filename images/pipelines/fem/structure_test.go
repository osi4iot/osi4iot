package fem

import (
	"context"
	"fmt"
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
