package fem

import (
	"context"
	"fmt"
	"math"
	"slices"
	"strings"
	"testing"
)

// the tests of the other meshes count them without the symbols
func init() { symbolsByDefault = false }

// The loads (arrows) and the supports (pyramids, cubes and springs) are two meshes of their own, with their own
// materials, which move with the nodes.
func TestViewerSymbols(t *testing.T) {
	m := parsed(t, `{"problem":"structural","mesh":{"beam":{"L":10,"n":4,"elemType":"FRAME3D"}},"materials":{"m":{"E":2e11,"nu":0.3}},
"sections":{"s":{"A":0.01,"Iy":2e-5,"Iz":4e-5,"J":5e-5,"hy":0.3,"hz":0.15}},
"supports":[{"nodes":"start","fix":["ux","uy","uz","rx"]},{"nodes":"end","fix":"fixed"}],
"springs":[{"nodes":{"x":5},"k":{"uz":1e7}}],
"loads":[{"nodes":{"x":2.5},"fz":-15000},{"elements":"all","qz":-5000}]}`)
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, mesh := range x.Results.MeshResults {
		names = append(names, mesh.Name+":"+mesh.Symbols)
	}
	if len(names) != 5 || names[1] != "fem_mesh_loads:loads" || names[2] != "fem_mesh_supports:supports" || names[3] != "fem_mesh_reactions:reactions" || names[4] != "fem_mesh_reaction_moments:reaction_moments" {
		t.Fatalf("meshes %v", names)
	}
	loads, supports, reactions, moments := x.Results.MeshResults[1], x.Results.MeshResults[2], x.Results.MeshResults[3], x.Results.MeshResults[4]
	// the reactions: Rz at both ends and the spring's at the middle (the beam carries 65 kN); the moments by themselves
	rs := strings.Join(reactions.Labels, " | ")
	if len(reactions.Labels) != 3 || !strings.Contains(rs, "Rz = ") || strings.Contains(rs, "My") || !strings.Contains(rs, "(node 4)") || !strings.Contains(rs, "(node 2)") {
		t.Errorf("reactions %q", rs)
	}
	// three arrows: 14 points each
	if len(reactions.LabelOf) != 3*14 {
		t.Errorf("%d points of reactions", len(reactions.LabelOf))
	}
	// the moment of the fixed end: a tube of 40 pieces that share their rings of 6 points, and an arrowhead
	if ms := strings.Join(moments.Labels, " | "); len(moments.Labels) != 1 || !strings.HasPrefix(ms, "My = ") || !strings.HasSuffix(ms, "(node 4)") || len(moments.LabelOf) != 41*6+8 {
		t.Errorf("moments %q, %d points", ms, len(moments.LabelOf))
	}
	if n := len(moments.ElemConnectivities.Array) / 3; n != 4+40*12+12 {
		t.Errorf("%d triangles of the moment", n)
	}
	// the symbols are not coloured: no size of the displacement, which only the beam has
	if _, ok := moments.ResultFields["Disp_Magnitude"]; !ok {
		t.Error("every mesh has every field")
	} else if vals := moments.ResultFields["Disp_Magnitude"].ModalValues["Disp_Magnitude__1"].Array; slices.Max(vals) != 0 {
		t.Error("a symbol has the size of its displacement")
	}
	if beam := x.Results.MeshResults[0].ResultFields["Disp_Magnitude"].ModalValues["Disp_Magnitude__1"].Array; slices.Max(beam) == 0 {
		t.Error("the beam has no size of its displacement")
	}
	// a point load, and on each of the 4 bars 7 arrows joined by a line of 24 pieces (an arrow: 8 + 12 triangles; a piece 8)
	if n := len(loads.ElemConnectivities.Array) / 3; n != (1+4*7)*(8+12)+4*24*8 {
		t.Errorf("%d triangles of arrows", n)
	}
	// what each is, for the pointer: a label for each point
	labels := strings.Join(loads.Labels, " | ")
	if !strings.Contains(labels, "Fz = −15.0 kN") || !strings.Contains(labels, "qz = −5.00 kN/m") || len(loads.LabelOf) != len(loads.ResultFields["Disp_Z"].ModalValues["Disp_Z__1"].Array) {
		t.Errorf("labels %q, %d points", labels, len(loads.LabelOf))
	}
	if s := strings.Join(supports.Labels, " | "); !strings.Contains(s, "Fixed (node 4)") || !strings.Contains(s, "Support (node 0): ux, uy, uz, rx") || !strings.Contains(s, "Spring kz = 10.0 MN/m") {
		t.Errorf("supports %q", s)
	}
	if len(supports.ElemConnectivities.Array) == 0 {
		t.Error("no supports")
	}
	// the arrows move with the nodes: they have the displacements
	moved := false
	for _, v := range loads.ResultFields["Disp_Z"].ModalValues["Disp_Z__1"].Array {
		moved = moved || v != 0
	}
	if !moved {
		t.Error("the arrows do not move with the beam")
	}
	// without symbols, and in the live update with the same meshes
	x, _ = ExportViewer(context.Background(), m, Options{}, map[string]any{"symbols": false, "diagrams": []any{}})
	if len(x.Results.MeshResults) != 1 {
		t.Errorf("%d meshes without symbols", len(x.Results.MeshResults))
	}
	u, err := UpdateViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}})
	if err != nil || len(u.Meshes) != 5 || u.Meshes[1].Symbols != "loads" || u.Meshes[3].Symbols != "reactions" || u.Meshes[4].Symbols != "reaction_moments" {
		t.Fatal(err)
	}
	// a model without loads in some step still has both meshes (a triangle without area)
	free := parsed(t, `{"problem":"structural","mesh":{"beam":{"L":2,"n":1,"elemType":"FRAME3D"}},"materials":{"m":{"E":2e11,"nu":0.3,"rho":7850}},
"sections":{"s":{"A":0.01,"Iy":2e-5,"Iz":4e-5,"J":5e-5}},"supports":[{"nodes":"start","fix":"fixed"}],"loads":[{"nodes":"end","fz":0}],
"analysis":{"type":"modal","modes":1}}`)
	if x, err := ExportViewer(context.Background(), free, Options{}, map[string]any{"symbols": true, "diagrams": []any{}}); err != nil || len(x.Results.MeshResults) != 5 {
		t.Errorf("%v", err)
	}
}

func parsed(t *testing.T, text string) *Model {
	t.Helper()
	m, err := ParseJSON([]byte(text))
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// The local axes of the shells: the local x of each element (a triangle of the mesh each, in order), in the axes of
// the glTF, for the viewer, which draws them (z is the normal of the triangle)
func TestViewerLocalAxes(t *testing.T) {
	m := parsed(t, `{"problem":"structural","mesh":{"box":{"lx":4,"ly":4,"lz":4,"cell":1}},"materials":{"c":{"E":30e9,"nu":0.2}},
"sections":{"s":{"t":0.2}},"springs":[{"elements":"bottom","k":{"ux":5e7,"uy":5e7,"uz":5e7}}],
"loads":[{"elements":"walls","hydrostatic":{"level":3,"fluid":[2,2,1]}}]}`)
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"symbols": true})
	if err != nil {
		t.Fatal(err)
	}
	shells := x.Results.MeshResults[0]
	if len(shells.LocalX) != 3*len(m.elems) {
		t.Fatalf("%d components for %d elements", len(shells.LocalX), len(m.elems))
	}
	for _, mesh := range x.Results.MeshResults[1:] {
		if len(mesh.LocalX) != 0 {
			t.Errorf("%s has local axes", mesh.Name)
		}
	}
	// each is a unit vector in the plane of its triangle (in the glTF)
	for k := range m.elems {
		ax := vec3{shells.LocalX[3*k], shells.LocalX[3*k+1], shells.LocalX[3*k+2]}
		p := func(i int) vec3 {
			q := m.Nodes[m.elems[k].nodes[i]]
			return vec3{q[0], q[2], -q[1]}
		}
		n := p(1).sub(p(0)).cross(p(2).sub(p(0)))
		if math.Abs(ax.norm()-1) > 1e-5 || math.Abs(ax.dot(n))/n.norm() > 1e-5 {
			t.Fatalf("element %d: x %v, normal %v", k, ax, n)
		}
	}
	u, err := UpdateViewer(context.Background(), m, Options{}, map[string]any{"symbols": true})
	if err != nil || u.Meshes[0].LocalX == "" {
		t.Fatal(err)
	}
}

// The symbols on the bars are on the surface of their solids: the arrows of loads that go down end on the top face,
// the supports are under the bottom face
func TestViewerSymbolsOnTheSurface(t *testing.T) {
	m := parsed(t, `{"problem":"structural","mesh":{"beam":{"L":6,"n":3,"elemType":"FRAME3D"}},"materials":{"m":{"E":3e10,"nu":0.2}},
"sections":{"s":{"A":0.24,"Iy":7.2e-3,"Iz":1.8e-3,"J":5e-3,"hy":0.8,"hz":0.3}},
"supports":[{"nodes":"start","fix":["ux","uy","uz","rx"]},{"nodes":"end","fix":"fixed"}],
"loads":[{"nodes":{"x":2},"fz":-15000},{"elements":"all","qz":-5000}]}`)
	err := buildViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}}, func(x *viewerExporter, _ *Result) error {
		lo, hi := math.Inf(1), math.Inf(-1)
		for _, p := range x.meshes[0].points {
			lo, hi = math.Min(lo, p[2]), math.Max(hi, p[2])
		}
		if hi-lo < 0.79 {
			t.Fatalf("the solid of the beam goes from z = %g to %g", lo, hi)
		}
		for _, v := range x.meshes {
			for _, p := range v.points {
				if v.symbols == "loads" && p[2] < hi-1e-9 || v.symbols == "supports" && p[2] > lo+1e-9 {
					t.Fatalf("a point of the %s at z = %g, the solid from %g to %g", v.symbols, p[2], lo, hi)
				}
			}
			// moved back (the bars as lines), the arrows end on the axis
			if v.symbols == "loads" {
				low := math.Inf(1)
				for i, p := range v.points {
					low = math.Min(low, p[2]-v.lifts[i][2])
				}
				if len(v.lifts) != len(v.points) || math.Abs(low) > 1e-9 {
					t.Errorf("%d lifts of %d points, the arrows back down to z = %g", len(v.lifts), len(v.points), low)
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// in the file and in the live update, in the axes of the glTF
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	loads := x.Results.MeshResults[1]
	if loads.Symbols != "loads" || len(loads.Lifts) != 3*len(loads.LabelOf) || x.Results.MeshResults[0].Lifts != nil {
		t.Errorf("%d lifts for %d points", len(loads.Lifts), len(loads.LabelOf))
	}
	up := 0.0
	for i := 1; i < len(loads.Lifts); i += 3 {
		up = math.Max(up, loads.Lifts[i])
	}
	if math.Abs(up-0.4) > 1e-6 {
		t.Errorf("the arrows lifted %g, not half the depth", up)
	}
	u, err := UpdateViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}})
	if err != nil || u.Meshes[1].Lifts == "" || u.Meshes[0].Lifts != "" {
		t.Fatal("no lifts in the update", err)
	}
}

// The arrows on a bar move with its deformed axis, also in a span of one element between two supports, whose nodes do
// not move
func TestViewerSymbolsFollowTheBar(t *testing.T) {
	m := parsed(t, `{"problem":"structural","mesh":{"beam":{"L":10,"n":2,"elemType":"FRAME3D"}},"materials":{"m":{"E":3e10,"nu":0.2}},
"sections":{"s":{"A":0.24,"Iy":7.2e-3,"Iz":1.8e-3,"J":5e-3,"hy":0.8,"hz":0.3}},
"supports":[{"nodes":[0,1,2],"fix":["ux","uy","uz","rx"]}],"loads":[{"elements":"all","qz":-50000}]}`)
	err := buildViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}}, func(x *viewerExporter, _ *Result) error {
		// the largest deflection of the beam drawn, and of the arrows (their points over the middle of the first span)
		bar, arrows := 0.0, 0.0
		for _, z := range x.meshes[0].onPoints["Disp_Z"][0] {
			bar = math.Min(bar, z)
		}
		v := x.meshes[1]
		for i, p := range v.points {
			if p[0] > 2 && p[0] < 3 {
				arrows = math.Min(arrows, v.onPoints["Disp_Z"][0][i])
			}
		}
		if !(bar < 0) || arrows > 0.5*bar {
			t.Errorf("the beam goes down %g, the arrows in the middle of the span %g", bar, arrows)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// The bars of a frame have their local axes (one section each, at the middle) and, at a corner where they are cut,
// how far the points of their ends were moved from the node.
func TestViewerBarAxes(t *testing.T) {
	m := parsed(t, `{"problem":"structural","materials":{"c":"HA-25"},"sections":{"s":{"shape":{"rect":[0.3,0.3]}}},
"mesh":{"frame":{"x":[4],"z":[3]}},"properties":[{"elements":"all","section":"s"}],
"supports":[{"nodes":"base","fix":"fixed"}],"loads":[{"elements":"beams","qy":-10000}]}`)
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"symbols": false, "diagrams": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	bars := x.Results.MeshResults[0]
	// three bars: two columns and the beam
	if len(bars.BarAxes) != 3*7 {
		t.Fatalf("%d bar axes", len(bars.BarAxes))
	}
	for k := range 3 {
		ax, ay := bars.BarAxes[7*k+1:7*k+4], bars.BarAxes[7*k+4:7*k+7]
		dot := ax[0]*ay[0] + ax[1]*ay[1] + ax[2]*ay[2]
		if math.Abs(dot) > 1e-9 || ax[0]*ax[0]+ax[1]*ax[1]+ax[2]*ax[2] == 0 {
			t.Errorf("bar %d: x %v y %v", k, ax, ay)
		}
		if s := int(bars.BarAxes[7*k]); s < 0 || s > bars.Rings[len(bars.Rings)-1] {
			t.Errorf("bar %d: section %d", k, s)
		}
	}
	// the column and the beam meet at the corners: their ends are cut, never more than the size of the section
	if len(bars.AxisShift) == 0 || len(bars.AxisShift)%4 != 0 {
		t.Fatalf("%d shifts", len(bars.AxisShift))
	}
	for k := 0; 4*k < len(bars.AxisShift); k++ {
		d := bars.AxisShift[4*k+1 : 4*k+4]
		if l := math.Sqrt(d[0]*d[0] + d[1]*d[1] + d[2]*d[2]); l == 0 || l > 0.31 {
			t.Errorf("shift %v", d)
		}
	}
}

// The arrows of the reactions end on the face of the support symbol of their node, outside it, on the axes through
// its centre: also when the viewer moves the symbols back because it draws the bars as lines
func TestViewerReactionsOutsideTheSupport(t *testing.T) {
	m := parsed(t, `{"problem":"structural","mesh":{"beam":{"L":6,"n":3,"elemType":"FRAME3D"}},"materials":{"m":{"E":3e10,"nu":0.2}},
"sections":{"s":{"A":0.24,"Iy":7.2e-3,"Iz":1.8e-3,"J":5e-3,"hy":0.8,"hz":0.3}},
"supports":[{"nodes":"start","fix":"fixed"},{"nodes":"end","fix":"fixed"}],
"loads":[{"nodes":{"x":2},"fx":4000,"fy":300,"fz":-15000}]}`)
	err := buildViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}}, func(x *viewerExporter, _ *Result) error {
		var supports, reactions *viewerMesh
		for _, v := range x.meshes {
			switch v.symbols {
			case "supports":
				supports = v
			case "reactions":
				reactions = v
			}
		}
		if supports == nil || reactions == nil {
			t.Fatal("no supports or reactions")
		}
		node := func(label string) string { return label[strings.LastIndex(label, "(node "):] }
		for _, back := range []bool{false, true} {
			at := func(v *viewerMesh, i int) vec3 {
				if back {
					return v.points[i].sub(v.lifts[i])
				}
				return v.points[i]
			}
			// the cube of each node
			cubes := map[string][2]vec3{}
			for i := range supports.points {
				key := node(supports.labels[supports.labelOf[i]-1])
				p := at(supports, i)
				c, ok := cubes[key]
				if !ok {
					c = [2]vec3{p, p}
				}
				for a := range 3 {
					c[0][a], c[1][a] = math.Min(c[0][a], p[a]), math.Max(c[1][a], p[a])
				}
				cubes[key] = c
			}
			arrows := map[int][2]vec3{}
			for i := range reactions.points {
				k := reactions.labelOf[i]
				c, ok := cubes[node(reactions.labels[k-1])]
				if !ok {
					t.Fatalf("no cube for %q", reactions.labels[k-1])
				}
				p := at(reactions, i)
				inside := true
				for a := range 3 {
					inside = inside && p[a] > c[0][a]+1e-9 && p[a] < c[1][a]-1e-9
				}
				if inside {
					t.Fatalf("back %v: a point of %q inside its support, %v in %v", back, reactions.labels[k-1], p, c)
				}
				b, ok := arrows[k]
				if !ok {
					b = [2]vec3{p, p}
				}
				for a := range 3 {
					b[0][a], b[1][a] = math.Min(b[0][a], p[a]), math.Max(b[1][a], p[a])
				}
				arrows[k] = b
			}
			// each arrow touches its cube, centred on it across its axis
			for k, b := range arrows {
				c := cubes[node(reactions.labels[k-1])]
				touch := false
				for a := range 3 {
					mid, centre := (b[0][a]+b[1][a])/2, (c[0][a]+c[1][a])/2
					if along := strings.Index("xyz", reactions.labels[k-1][1:2]); along == a {
						touch = touch || math.Abs(b[1][a]-c[0][a]) < 1e-9 || math.Abs(b[0][a]-c[1][a]) < 1e-9
					} else if math.Abs(mid-centre) > 1e-9 {
						t.Errorf("back %v: %q off the centre of its support (axis %d)", back, reactions.labels[k-1], a)
					}
				}
				if !touch {
					t.Errorf("back %v: %q does not reach its support: %v, %v", back, reactions.labels[k-1], b, c)
				}
			}
		}
		if len(reactions.labels) < 4 {
			t.Errorf("reactions %v", reactions.labels)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// On a held edge of the 2D continuum the supports are outside it, side by side; the reactions across the edge (Rx)
// are outside, at the height of their nodes, and those along it (Ry) in a row beyond them; a load along an edge is
// drawn beside it, outside
func TestViewerSymbolsOutsideTheContinuum(t *testing.T) {
	m := parsed(t, `{"problem":"structural","mesh":{"rect":{"lx":2,"ly":0.4,"nx":10,"ny":4,"elemType":"TR03"}},
"materials":{"m":{"E":2.1e11,"nu":0.3}},"sections":{"s":{"t":0.02}},
"supports":[{"nodes":"left","fix":"fixed"}],"loads":[{"boundary":"right","qy":-50000}]}`)
	err := buildViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}}, func(x *viewerExporter, _ *Result) error {
		meshes := map[string]*viewerMesh{}
		for _, v := range x.meshes {
			meshes[v.symbols] = v
		}
		// the extent of the points of each label
		boxes := func(v *viewerMesh) map[string][2]vec3 {
			out := map[string][2]vec3{}
			for i, p := range v.points {
				key := v.labels[v.labelOf[i]-1]
				b, ok := out[key]
				if !ok {
					b = [2]vec3{p, p}
				}
				for a := range 3 {
					b[0][a], b[1][a] = math.Min(b[0][a], p[a]), math.Max(b[1][a], p[a])
				}
				out[key] = b
			}
			return out
		}
		// the axis of the points that is the y of the model (the plane of the drawing)
		Y := 0
		for a, v := range x.place(vec3{0, 1, 0}) {
			if v != 0 {
				Y = a
			}
		}
		supports, reactions, loads := boxes(meshes["supports"]), boxes(meshes["reactions"]), boxes(meshes["loads"])
		if len(supports) != 5 || len(loads) != 1 {
			t.Fatalf("%d supports, %d loads", len(supports), len(loads))
		}
		for key, b := range supports {
			if b[1][0] > 1e-9 || b[1][Y]-b[0][Y] > 0.1+1e-9 {
				t.Errorf("%s from %v to %v: not outside, or wider than the distance between the nodes", key, b[0], b[1])
			}
		}
		for key, b := range loads {
			if b[0][0] < 2-1e-9 {
				t.Errorf("%s inside the plate: %v", key, b[0])
			}
		}
		leftmostRx, rightmostRy := 0.0, math.Inf(-1)
		ry := 0
		for key, b := range reactions {
			if b[1][0] > 1e-9 {
				t.Errorf("%s inside the plate: %v", key, b[1])
			}
			var n int
			fmt.Sscanf(key[strings.LastIndex(key, "(node ")+6:], "%d", &n)
			y := x.m.Nodes[n][1]
			switch key[:2] {
			case "Rx":
				leftmostRx = math.Min(leftmostRx, b[0][0])
				if math.Abs((b[0][Y]+b[1][Y])/2-y) > 1e-9 {
					t.Errorf("%s not at the height of its node", key)
				}
			case "Ry":
				ry++
				rightmostRy = math.Max(rightmostRy, b[1][0])
				if b[1][Y]-b[0][Y] > 0.09+1e-9 || b[0][Y] > y+1e-9 || b[1][Y] < y-1e-9 {
					t.Errorf("%s from y = %g to %g, its node at %g", key, b[0][Y], b[1][Y], y)
				}
			}
		}
		if ry == 0 || rightmostRy >= leftmostRx {
			t.Errorf("%d Ry, up to x = %g; the Rx from %g", ry, rightmostRy, leftmostRx)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// At a corner of the continuum a support stands on one of its sides, the nearest to down, not across the corner.
func TestViewerSupportsAtCornersOfTheContinuum(t *testing.T) {
	m := parsed(t, `{"problem":"structural","mesh":{"rect":{"lx":2,"ly":1,"nx":4,"ny":2,"elemType":"TR03"}},
"materials":{"m":{"E":2.1e11,"nu":0.3,"alpha":1.2e-5}},"sections":{"s":{"t":0.1}},
"supports":[{"nodes":"bl","fix":"pinned"},{"nodes":"br","fix":"rollerX"}],"loads":[{"nodes":"all","dT":20}]}`)
	err := buildViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}}, func(x *viewerExporter, _ *Result) error {
		at := func(px, py float64) int {
			for i, p := range x.m.Nodes {
				if math.Abs(p[0]-px) < 1e-9 && math.Abs(p[1]-py) < 1e-9 {
					return i
				}
			}
			t.Fatalf("no node at %g, %g", px, py)
			return -1
		}
		for _, c := range []struct {
			x, y float64
			want vec3
		}{{0, 0, vec3{0, -1, 0}}, {2, 0, vec3{0, -1, 0}}, {1, 0, vec3{0, -1, 0}}, {0, 1, vec3{-1, 0, 0}}, {2, 0.5, vec3{1, 0, 0}}} {
			if got := x.outward[at(c.x, c.y)]; got.sub(c.want).norm() > 1e-9 {
				t.Errorf("outward at (%g, %g): %v, want %v", c.x, c.y, got, c.want)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// A beam on elastic ground has springs spread along it (not only at its nodes), each moving with the beam; a support
// that holds only the horizontal translation stands beside the node, not under it.
func TestViewerGroundSpringsAndRollers(t *testing.T) {
	m := parsed(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[20,0],[40,0]],"elements":[[0,1],[1,2]],
"materials":{"steel":{"E":2e11}},"sections":{"s":{"A":0.01,"Iz":4e-5}},
"springs":[{"elements":"all","k":{"uy":5e7}}],"supports":[{"nodes":1,"fix":["ux"]}],"loads":[{"nodes":1,"fy":-1e5}]}`)
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"symbols": true, "diagrams": []any{}})
	if err != nil {
		t.Fatal(err)
	}
	var supports ViewerMesh
	for _, mesh := range x.Results.MeshResults {
		if mesh.Symbols == "supports" {
			supports = mesh
		}
	}
	ground, roller := 0, -1
	for i, l := range supports.Labels {
		if strings.HasPrefix(l, "Elastic ground: ky = 50.0 MN/m²") {
			ground++
		}
		if l == "Support (node 1): ux" {
			roller = i + 1
		}
	}
	if ground != groundSprings || roller < 0 {
		t.Fatalf("labels %q", supports.Labels)
	}
	// in the glb (y up): the springs reach below the beam along its length, the roller is left of node 1 at its height
	f := view(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[20,0],[40,0]],"elements":[[0,1],[1,2]],
"materials":{"steel":{"E":2e11}},"sections":{"s":{"A":0.01,"Iz":4e-5}},
"springs":[{"elements":"all","k":{"uy":5e7}}],"supports":[{"nodes":1,"fix":["ux"]}],"loads":[{"nodes":1,"fy":-1e5}]}`, `{"symbols":true,"diagrams":[]}`)
	for i, name := range f.names {
		if !strings.HasSuffix(name, "_supports") {
			continue
		}
		mesh := f.Results.MeshResults[i]
		lowest, xs := 0.0, map[float64]bool{}
		for v, p := range f.pos[i] {
			point := mesh.ElemConnectivities.Array[v] - 1
			if mesh.LabelOf[point] == roller {
				if p[0] > 20+1e-9 || math.Abs(p[1]) > 1 {
					t.Errorf("the roller has a point at %v", p)
				}
				continue
			}
			lowest = math.Min(lowest, p[1])
			xs[math.Round(p[0])] = true
		}
		if lowest > -1 || len(xs) < 20 {
			t.Errorf("springs down to %g, at %d places", lowest, len(xs))
		}
	}
}
