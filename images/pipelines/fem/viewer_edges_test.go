package fem

import (
	"fmt"
	"math"
	"strings"
	"testing"
)

// edgeLengths counts the lines of the mesh of an export (each edge once) by their length, and the triangles.
func edgeLengths(f *fakeViewer, mesh int) (lines map[float64]int) {
	m := f.Results.MeshResults[mesh]
	seen := map[[2]int]bool{}
	lines = map[float64]int{}
	for t := 0; t < len(m.ElemConnectivities.Array)/3; t++ {
		mask := byte('7')
		if m.Edges != "" {
			mask = m.Edges[t%len(m.Edges)]
		}
		for k := range 3 {
			if (mask-'0')>>k&1 == 0 {
				continue
			}
			i, j := 3*t+k, 3*t+(k+1)%3
			a, b := m.ElemConnectivities.Array[i], m.ElemConnectivities.Array[j]
			if key := [2]int{min(a, b), max(a, b)}; !seen[key] {
				seen[key] = true
				p, q := f.pos[mesh][i], f.pos[mesh][j]
				lines[math.Round(1e4*math.Sqrt(math.Pow(p[0]-q[0], 2)+math.Pow(p[1]-q[1], 2)+math.Pow(p[2]-q[2], 2)))/1e4]++
			}
		}
	}
	return lines
}

// The lines of the mesh are the edges of the elements: not the diagonals of their quadrilaterals, nor the lines from the
// middle of the elements of eight nodes.
func TestViewerElementEdges(t *testing.T) {
	const rest = `"materials":{"s":{"E":2e11,"nu":0.3}},"sections":{"t":{"t":0.1}},"supports":[{"nodes":[0,1],"fix":"fixed"}],"loads":[{"nodes":2,"fy":1}]}`
	for _, c := range []struct {
		name, model string
		want        map[float64]int
	}{
		{"a quadrilateral", `{"problem":"structural","elemType":"QU04","nodes":[[0,0],[1,0],[1,1],[0,1]],"elements":[[0,1,2,3]],` + rest, map[float64]int{1: 4}},
		{"of eight nodes", `{"problem":"structural","elemType":"QU08","nodes":[[0,0],[1,0],[1,1],[0,1],[0.5,0],[1,0.5],[0.5,1],[0,0.5]],"elements":[[0,1,2,3,4,5,6,7]],` + rest, map[float64]int{0.5: 8}},
		{"a triangle of six", `{"problem":"structural","elemType":"TR06","nodes":[[0,0],[1,0],[0,1],[0.5,0],[0.5,0.5],[0,0.5]],"elements":[[0,1,2,3,4,5]],` + rest,
			map[float64]int{0.5: 4, 0.7071: 2}},
		{"a brick", `{"problem":"structural","elemType":"HEXA8","nodes":[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]],"elements":[[0,1,2,3,4,5,6,7]],` +
			`"materials":{"s":{"E":2e11,"nu":0.3}},"supports":[{"nodes":[0,1,2,3],"fix":"fixed"}],"loads":[{"nodes":5,"fy":1}]}`, map[float64]int{1: 12}},
		{"a pyramid", `{"problem":"structural","elemType":"PYRA5","nodes":[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0.5,0.5,1]],"elements":[[0,1,2,3,4]],` +
			`"materials":{"s":{"E":2e11,"nu":0.3}},"supports":[{"nodes":[0,1,2,3],"fix":"fixed"}],"loads":[{"nodes":4,"fy":1}]}`, map[float64]int{1: 4, 1.2247: 4}},
	} {
		f := view(t, c.model, `{}`)
		got := edgeLengths(f, 0)
		if len(got) != len(c.want) {
			t.Errorf("%s: lines %v, want %v", c.name, got, c.want)
		}
		for l, n := range c.want {
			if got[l] != n {
				t.Errorf("%s: lines %v, want %v", c.name, got, c.want)
			}
		}
	}
	// with its thickness: the sides have no line at the nodes in their middle
	f := view(t, `{"problem":"structural","elemType":"QU08","nodes":[[0,0],[1,0],[1,1],[0,1],[0.5,0],[1,0.5],[0.5,1],[0,0.5]],"elements":[[0,1,2,3,4,5,6,7]],`+rest, `{"thickness":true}`)
	if got := edgeLengths(f, 0); got[0.5] != 16 || got[0.1] != 4 || len(got) != 2 {
		t.Errorf("with thickness: lines %v", got)
	}
	// a bar: the rectangles of its ends and its four sides, whatever its stations are
	f = view(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[5.3,0]],"elements":[[0,1]],"materials":{"s":{"E":2e11}},
"sections":{"r":{"shape":{"rect":[0.2,0.4]}}},"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fy":-1e4}]}`, `{"diagrams":[]}`)
	got := edgeLengths(f, 0)
	if got[0.2] != 4 || got[0.4] != 4 {
		t.Errorf("a bar: lines %v", got)
	}
}

// The principal stresses: the viewer calculates them from the components, whose names are those of the axes.
func TestViewerPrincipalStresses(t *testing.T) {
	const model = `{"problem":"structural","elemType":"QU04","nodes":[[0,0],[1,0],[1,1],[0,1]],"elements":[[0,1,2,3]],"materials":{"s":{"E":2e11,"nu":0.3}},
"sections":{"t":{"t":0.1}},"supports":[{"nodes":[0,3],"fix":"fixed"}],"loads":[{"nodes":2,"fy":1000}]}`
	f := view(t, model, `{}`)
	field := func(f *fakeViewer, name string) *ViewerField {
		for i := range f.Results.Metadata.ResultFields {
			if f.Results.Metadata.ResultFields[i].ResultName == name {
				return &f.Results.Metadata.ResultFields[i]
			}
		}
		return nil
	}
	for _, name := range []string{"Stress_Sx", "Stress_Sy", "Stress_Txy", "Stress_S1", "Stress_S2"} {
		if field(f, name) == nil {
			t.Fatalf("no %s", name)
		}
	}
	if s := field(f, "Stress_S1"); s.Units != "Pa" || s.Derived == nil || s.Derived.Rule != "planeMax" || s.Derived.Of["xy"] != "Stress_Txy" || field(f, "Stress_S3") != nil {
		t.Errorf("S1 %+v", s)
	}
	// asked for alone, with the old name of another: its components are in the file, hidden
	f = view(t, model, `{"fields":["Stress_S1","Stress_XX"]}`)
	if sx, sy := field(f, "Stress_Sx"), field(f, "Stress_Sy"); sx == nil || sx.Hidden || sy == nil || !sy.Hidden || field(f, "Stress_S2") != nil {
		t.Errorf("asked: %+v, %+v", sx, sy)
	}
	f = view(t, `{"problem":"structural","elemType":"TETRA4","nodes":[[0,0,0],[1,0,0],[0,1,0],[0,0,1]],"elements":[[0,1,2,3]],"materials":{"s":{"E":2e11,"nu":0.3}},
"supports":[{"nodes":[0,1,2],"fix":"fixed"}],"loads":[{"nodes":3,"fz":1000,"fx":500}]}`, `{}`)
	for i, rule := range []string{"principalMax", "principalMid", "principalMin"} {
		if s := field(f, solidPrincipalNames[i]); s == nil || s.Derived == nil || s.Derived.Rule != rule || len(s.Derived.Of) != 6 {
			t.Errorf("%s: %+v", rule, s)
		}
	}
	// 3, 1, −2 turned: the same, in order
	v := principalValues(2, 2, -2, 1, 0, 0)
	for i, want := range []float64{3, 1, -2} {
		if math.Abs(v[i]-want) > 1e-12 {
			t.Errorf("principal values %v", v)
		}
	}
}

// Under a support that moves in one direction, two cylinders across it; in two directions, four spheres.
func TestViewerRollers(t *testing.T) {
	f := view(t, `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[4,0,0],[8,0,0]],"elements":[[0,1],[1,2]],"materials":{"s":{"E":2e11,"nu":0.3}},
"sections":{"r":{"shape":{"rect":[0.2,0.4]}}},"supports":[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":["uy","uz"]},{"nodes":2,"fix":["uz"]}],"loads":[{"nodes":1,"fx":-1e4}]}`,
		`{"symbols":true,"diagrams":[]}`)
	for i, mesh := range f.Results.MeshResults {
		if mesh.Symbols != "supports" {
			continue
		}
		if mesh.Edges != "0" {
			t.Errorf("a symbol has lines of the mesh: %q", mesh.Edges)
		}
		base := 2 * 0.02 * 8.0 // the height of the pyramids
		var count [3]map[[3]float64]bool
		var low [3]float64
		top := [3]float64{}
		for v, p := range f.pos[i] {
			l := mesh.LabelOf[mesh.ElemConnectivities.Array[v]-1]
			n := 0
			switch {
			case strings.HasPrefix(mesh.Labels[l-1], "Support (node 2)"):
				n = 1
			case strings.HasPrefix(mesh.Labels[l-1], "Support (node 3)"):
				n = 2
			}
			if count[n] == nil {
				count[n] = map[[3]float64]bool{}
			}
			count[n][p] = true
			low[n], top[n] = math.Min(low[n], p[1]), math.Max(top[n], p[2])
		}
		if len(count[1]) != 5+2*2*14 || len(count[2]) != 5+4*(2+5*10) {
			t.Errorf("points of the supports: %d, %d", len(count[1]), len(count[2]))
		}
		// 0.8 of their size under the base
		if want := -0.2 - base - 0.8*0.02*8; math.Abs(low[1]-want) > 0.01 || math.Abs(low[2]-want) > 0.01 {
			t.Errorf("down to %v, want %g", low, want)
		}
		// the cylinders are along y (the −z of the glTF): as wide as the pyramid
		if math.Abs(top[1]-1.2*0.02*8) > 1e-3 {
			t.Errorf("the cylinders reach %g", top[1])
		}
	}
}

// Two bars joined by a hinge: one circle, centred at the node.
func TestViewerHingeAtNode(t *testing.T) {
	f := view(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[4,0],[8,0]],"elements":[[0,1],[1,2]],"materials":{"s":{"E":2e11}},
"sections":{"r":{"shape":{"rect":[0.2,0.4]}}},"properties":[{"elements":1,"releases":{"start":["rz"]}}],
"supports":[{"nodes":[0,2],"fix":"fixed"}],"loads":[{"nodes":1,"fy":-1e4}]}`, `{"symbols":true,"diagrams":[]}`)
	found := false
	for i, mesh := range f.Results.MeshResults {
		if mesh.Symbols != "supports" {
			continue
		}
		for k, label := range mesh.Labels {
			if !strings.HasPrefix(label, "Hinge") {
				continue
			}
			if found = true; label != "Hinge (node 2, element 2): rz released" {
				t.Errorf("label %q", label)
			}
			lo, hi := math.Inf(1), math.Inf(-1)
			for v, p := range f.pos[i] {
				if mesh.LabelOf[mesh.ElemConnectivities.Array[v]-1] == k+1 {
					lo, hi = math.Min(lo, p[0]), math.Max(hi, p[0])
				}
			}
			if math.Abs((lo+hi)/2-4) > 0.01 {
				t.Errorf("the hinge goes from %g to %g", lo, hi)
			}
		}
	}
	if !found {
		t.Error("no hinge")
	}
}

// A body of revolution that turns says about what axis, for the viewer to turn it.
func TestViewerSpin(t *testing.T) {
	const model = `{"problem":"structural","planeType":"axisymmetric","elemType":"QU04","nodes":[[0.1,0],[0.4,0],[0.4,0.02],[0.1,0.02]],"elements":[[0,1,2,3]],
"materials":{"s":{"E":2e11,"nu":0.3,"rho":7850}},"supports":[{"nodes":0,"fix":["uy"]}],"loads":[{"spin":100}]}`
	f := view(t, model, `{"revolve":270}`)
	s := f.Results.Metadata.Spin
	if s == nil || s.Speed != 100 || s.At != [3]float64{} || s.Axis != [3]float64{0, 1, 0} {
		t.Errorf("spin %+v", s)
	}
	for _, name := range []string{"Stress_S1", "Stress_S2", "Stress_S3"} {
		found := false
		for _, r := range f.Results.Metadata.ResultFields {
			found = found || r.ResultName == name && r.Derived.Of["zz"] == "Stress_Sz"
		}
		if !found {
			t.Errorf("no %s with the hoop stress", name)
		}
	}
	m, err := ParseJSON([]byte(model))
	if err != nil {
		t.Fatal(err)
	}
	u, err := UpdateViewer(t.Context(), m, Options{}, map[string]any{"revolve": 270.0})
	if err != nil || u.Spin == nil || u.Meshes[0].Edges == "" {
		t.Errorf("the message: %v, %+v", err, u)
	}
}

// The nodes on the axis of a body of revolution are held there without a support in the model: no symbol is drawn.
func TestAxisHasNoSupportSymbols(t *testing.T) {
	f := view(t, `{"problem":"structural","planeType":"axisymmetric","elemType":"QU04","nodes":[[0,0],[0.4,0],[0.4,0.2],[0,0.2]],"elements":[[0,1,2,3]],
		"materials":{"steel":{"E":2e11,"nu":0.3}},"supports":[{"nodes":[0,1],"fix":["uy"]}],"loads":[{"boundary":{"y":0.2},"qy":1e6}]}`, `{}`)
	for _, m := range f.Results.MeshResults {
		if m.Symbols == "reactions" && strings.Contains(fmt.Sprint(m.Labels), "Rx") {
			t.Errorf("reactions %v", m.Labels)
		}
		if m.Symbols != "supports" {
			continue
		}
		if got := fmt.Sprint(m.Labels); got != "[Support (node 1): uy Support (node 2): uy]" {
			t.Errorf("labels %s", got)
		}
	}
}
