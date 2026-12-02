package fem

import (
	"math"
	"testing"
)

const jointSection = `"materials":{"m":{"E":3e10,"nu":0.2,"rho":2500}},"sections":{"s":{"A":0.09,"Iy":6.75e-4,"Iz":6.75e-4,"J":1.1e-3,"hy":0.3,"hz":0.3}}`

// groups gives the vertices of a mesh by their place before the deformation.
func groups(f *fakeViewer, mesh int) map[[3]int64][]int {
	out := map[[3]int64][]int{}
	for v := range f.pos[mesh] {
		was, _ := f.deformed(mesh, v, nil)
		key := [3]int64{}
		for c := range key {
			key[c] = int64(math.Round(was[c] * 1e6))
		}
		out[key] = append(out[key], v)
	}
	return out
}

func hasPoint(f *fakeViewer, mesh int, p vec3) bool {
	for v := range f.pos[mesh] {
		if was, _ := f.deformed(mesh, v, nil); was.sub(p).norm() < 1e-6 {
			return true
		}
	}
	return false
}

func TestViewerJointMitre(t *testing.T) {
	// A portal frame that sways: its corners are cut as mitres. Its stations are
	// closer than the cuts, which take them.
	model := `{"problem":"structural","output":{"stations":100},"elemType":"FRAME2D","nodes":[[0,0],[0,3],[4,3],[4,0]],"elements":[[0,1],[1,2],[2,3]],` +
		jointSection + `,"properties":[{"elements":"all","material":"m","section":"s"}],
		"supports":[{"nodes":[0,3],"fix":"fixed"}],"loads":[{"nodes":1,"fx":10000},{"elements":1,"qy":-20000}]}`
	f := view(t, model, `{"name":"p"}`)
	// The outer corner is there, and nothing goes beyond it.
	for _, p := range []vec3{{-0.15, 0.15, 3.15}, {-0.15, -0.15, 3.15}, {4.15, 0.15, 3.15}} {
		if !hasPoint(f, 0, p) {
			t.Errorf("no point at the corner %v", p)
		}
	}
	top := 0.0
	for v := range f.pos[0] {
		was, _ := f.deformed(0, v, nil)
		if was[0] < -0.15-1e-6 || was[0] > 4.15+1e-6 || was[2] > 3.15+1e-6 {
			t.Errorf("a point beyond the corner: %v", was)
		}
		_, is := f.deformed(0, v, nil)
		top = math.Max(top, is.sub(was).norm())
		// the inner faces end at the inner corner
		if inner := math.Abs(was[0]-0.15) < 1e-6 && was[2] > 2.85+1e-6 && was[2] < 3.15-1e-6 ||
			math.Abs(was[2]-2.85) < 1e-6 && was[0] > -0.15+1e-6 && was[0] < 0.15-1e-6; inner {
			t.Errorf("a point beyond the inner corner: %v", was)
		}
	}
	if top < 1e-6 {
		t.Fatal("the frame does not move")
	}
	// The cut faces of the column and the beam stay together when the corner turns:
	// at the outer corner exactly; inside, where the stations taken by a cut move
	// as rigid bodies and the bars bend, nearly.
	joined := 0
	for _, vs := range groups(f, 0) {
		was, is := f.deformed(0, vs[0], nil)
		if math.Abs(was[2]-3) > 0.2 {
			continue
		}
		for _, v := range vs[1:] {
			_, other := f.deformed(0, v, nil)
			if d := other.sub(is).norm(); d > 5e-2*top || was[2] > 3.1 && d > 1e-5*top {
				t.Fatalf("the corner opens at %v: %g", was, d)
			}
			joined++
		}
	}
	if joined == 0 {
		t.Error("the column and the beam share no point")
	}
}

func TestViewerJointBlock(t *testing.T) {
	// A corner of three bars: a block, into which the bars end, moving with the node.
	model := `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,3],[4,0,3],[0,4,3]],"elements":[[0,1],[1,2],[1,3]],` +
		jointSection + `,"properties":[{"elements":"all","material":"m","section":"s"}],
		"supports":[{"nodes":[0,2,3],"fix":"fixed"}],"loads":[{"nodes":1,"fx":10000,"fy":-5000,"fz":-20000}]}`
	f := view(t, model, `{"name":"b"}`)
	r := f.Result.Nodes
	corners := 0
	for v := range f.pos[0] {
		was, is := f.deformed(0, v, nil)
		in := math.Abs(was[0]) < 0.15-1e-6 && math.Abs(was[1]) < 0.15-1e-6 && math.Abs(was[2]-3) < 0.15-1e-6
		if in {
			t.Fatalf("a bar goes into the block: %v", was)
		}
		rel := was.sub(vec3{0, 0, 3})
		if math.Abs(math.Abs(rel[0])-0.15) > 1e-6 || math.Abs(math.Abs(rel[1])-0.15) > 1e-6 || math.Abs(math.Abs(rel[2])-0.15) > 1e-6 {
			continue
		}
		corners++
		u := vec3{r["ux"][1], r["uy"][1], r["uz"][1]}
		turn := vec3{r["rx"][1], r["ry"][1], r["rz"][1]}
		want := u.add(turn.cross(rel))
		if d := is.sub(was).sub(want).norm(); d > 1e-6*u.norm() {
			t.Errorf("the corner %v moves %v, not %v", rel, is.sub(was), want)
		}
	}
	if corners == 0 {
		t.Error("there is no block")
	}
}

func TestViewerJointStraight(t *testing.T) {
	// A beam in two bars, and its free ends, are not cut.
	model := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[2,0],[4,0]],"elements":[[0,1],[1,2]],` +
		jointSection + `,"properties":[{"elements":"all","material":"m","section":"s"}],
		"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":2,"fy":-1000}]}`
	f := view(t, model, `{"name":"s"}`)
	for v := range f.pos[0] {
		was, _ := f.deformed(0, v, nil)
		if was[0] < -1e-6 || was[0] > 4+1e-6 {
			t.Errorf("a point beyond the ends: %v", was)
		}
	}
	if !hasPoint(f, 0, vec3{2, 0.15, 0.15}) {
		t.Error("the bars do not meet square")
	}
}

func TestViewerJointDifferentSections(t *testing.T) {
	// A portal whose beam is twice as deep as its columns: a mitre would leave the
	// faces apart, so each corner is a block as deep as the beam and as wide as the
	// column, and the outer faces of both go on into it.
	model := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,3],[4,3],[4,0]],"elements":[[0,1],[1,2],[2,3]],
		"materials":{"m":{"E":3e10,"nu":0.2,"rho":2500}},
		"sections":{"c":{"A":0.09,"Iy":6.75e-4,"Iz":6.75e-4,"J":1.1e-3,"hy":0.3,"hz":0.3},
			"b":{"A":0.18,"Iy":1.35e-3,"Iz":5.4e-3,"J":3e-3,"hy":0.6,"hz":0.3}},
		"properties":[{"elements":[0,2],"material":"m","section":"c"},{"elements":1,"material":"m","section":"b"}],
		"supports":[{"nodes":[0,3],"fix":"fixed"}],"loads":[{"nodes":1,"fx":10000},{"elements":1,"qy":-20000}]}`
	f := view(t, model, `{"name":"d"}`)
	for _, p := range []vec3{{-0.15, 0.15, 3.3}, {-0.15, -0.15, 3.3}, {4.15, 0.15, 3.3}, {-0.15, 0.15, 2.7}, {0.15, 0.15, 2.7}} {
		if !hasPoint(f, 0, p) {
			t.Errorf("no point at the corner %v", p)
		}
	}
	for v := range f.pos[0] {
		was, _ := f.deformed(0, v, nil)
		if was[0] < -0.15-1e-6 || was[0] > 4.15+1e-6 || was[2] > 3.3+1e-6 {
			t.Errorf("a point beyond the corner: %v", was)
		}
		for _, x := range []float64{0, 4} {
			if math.Abs(was[0]-x) < 0.15-1e-6 && math.Abs(was[1]) < 0.15-1e-6 && math.Abs(was[2]-3) < 0.3-1e-6 {
				t.Fatalf("a bar goes into the block: %v", was)
			}
		}
	}
}
