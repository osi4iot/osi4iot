package fem

import (
	"fmt"
	"math"
	"strings"
	"testing"
)

// plateStrip is a strip of plate along x, simply supported at x = 0 and x = 2a, of width b, cut into nx × ny
// rectangles (two triangles each); a line hinge at x = a when hinge is set. Its nodes are numbered by columns.
func plateStrip(nx, ny int, a, b float64, extra string) string {
	var nodes, elems []string
	for i := 0; i <= nx; i++ {
		for j := 0; j <= ny; j++ {
			nodes = append(nodes, fmt.Sprintf("[%g,%g,0]", 2*a*float64(i)/float64(nx), b*float64(j)/float64(ny)))
		}
	}
	id := func(i, j int) int { return i*(ny+1) + j }
	for i := 0; i < nx; i++ {
		for j := 0; j < ny; j++ {
			elems = append(elems, fmt.Sprintf("[%d,%d,%d]", id(i, j), id(i+1, j), id(i+1, j+1)), fmt.Sprintf("[%d,%d,%d]", id(i, j), id(i+1, j+1), id(i, j+1)))
		}
	}
	return `{"problem":"structural","elemType":"SHELL3D","nodes":[` + strings.Join(nodes, ",") + `],"elements":[` + strings.Join(elems, ",") + `],
	"materials":{"m":{"E":2e8,"nu":0,"rho":2.5}},"sections":{"s":{"t":0.2}},` + extra + `"analysis":{"type":"static"}}`
}

// stripColumn gives the nodes of plateStrip at column i, as a JSON list.
func stripColumn(i, ny int) string {
	var ids []string
	for j := 0; j <= ny; j++ {
		ids = append(ids, fmt.Sprint(i*(ny+1)+j))
	}
	return "[" + strings.Join(ids, ",") + "]"
}

// A strip clamped at x = 0, hinged along x = a and on a line support at x = 2a, under a uniform load (ν = 0:
// cylindrical bending, a Gerber beam): its reactions are those of the statics.
func TestLineHingeStrip(t *testing.T) {
	nx, ny, a, b, q := 8, 2, 2.0, 1.0, 10.0
	model := plateStrip(nx, ny, a, b, `"lineHinges":[{"nodes":`+stripColumn(nx/2, ny)+`}],
		"supports":[{"nodes":`+stripColumn(0, ny)+`,"fix":"fixed"},{"nodes":`+stripColumn(nx, ny)+`,"fix":["uz"]}],
		"loads":[{"elements":"all","qz":-10}],`)
	r := solve(t, model)
	var roller, clamp float64
	for j := 0; j <= ny; j++ {
		roller += r.Reactions["fz"][fmt.Sprint(nx*(ny+1)+j)]
		clamp += r.Reactions["my"][fmt.Sprint(j)]
	}
	near(t, "line support", roller, q*b*a/2, 1e-9)
	near(t, "clamp moment", math.Abs(clamp), q*b*a*a, 1e-9)
	D := 2e8 * 0.008 / 12
	near(t, "deflection at the hinge", -r.Nodes["uz"][nx/2*(ny+1)], 7*q*math.Pow(a, 4)/(24*D), 0.02)
	if len(r.Hinges) != ny+1 || r.Hinges[0].End != "line" || *r.Hinges[0].Line != 0 {
		t.Fatalf("hinges %+v", r.Hinges[0])
	}
	// the moment across the line is 0: the moments of the shells beside it are small against the clamp's
	for _, h := range r.Hinges {
		if math.Abs(h.Rotation["rx"]) < 1e-5 {
			t.Errorf("node %d: rotation %g", h.Node, h.Rotation["rx"])
		}
	}
}

// A cantilever strip with a semi-rigid line at x = a and a line load at its tip: the moment across the line is P·a,
// and the rotation there jumps by P·a/k.
func TestLineHingeSemiRigid(t *testing.T) {
	nx, ny, a, P, k := 8, 2, 2.0, 3.0, 400.0
	var tip []string
	for j := 0; j <= ny; j++ {
		f := P / float64(ny)
		if j == 0 || j == ny {
			f /= 2
		}
		tip = append(tip, fmt.Sprintf(`{"nodes":%d,"fz":%g}`, nx*(ny+1)+j, -f))
	}
	r := solve(t, plateStrip(nx, ny, a, 1, fmt.Sprintf(`"lineHinges":[{"nodes":%s,"k":%g}],
		"supports":[{"nodes":%s,"fix":"fixed"}],"loads":[%s],`, stripColumn(nx/2, ny), k, stripColumn(0, ny), strings.Join(tip, ","))))
	// the moment across the whole line is that of the statics; per node, nearly
	total := 0.0
	for j, h := range r.Hinges {
		w := 1.0 / float64(ny)
		if j == 0 || j == ny {
			w /= 2
		}
		total += h.Moment["rx"] * w
		near(t, "moment across the line", math.Abs(h.Moment["rx"]), P*a, 1e-3)
		near(t, "rotation", math.Abs(h.Rotation["rx"]), P*a/k, 1e-3)
	}
	near(t, "total moment", math.Abs(total), P*a, 1e-9)
	D := 2e8 * 0.008 / 12
	L := 2 * a
	near(t, "tip", -r.Nodes["uz"][nx*(ny+1)], P*L*L*L/(3*D)+P*a/k*a, 0.01)
}

// A folded plate (two leaves at an angle, hinged along their fold, a third leaf off the fold held rigidly to one of
// them) turned as a whole: every analysis gives the same structure turned; with geometry nonlinear by the penalty.
func foldModel() string {
	// leaf A in z = 0 (y from 0 to 2), leaf B up from the fold y = 2 at 60°, x from 0 to 3; 3 × 2 cells each
	var nodes []string
	n := 0
	id := map[[2]int]int{}
	for i := 0; i <= 3; i++ {
		for j := 0; j <= 4; j++ {
			var y, z float64
			if j <= 2 {
				y = float64(j)
			} else {
				s := float64(j - 2)
				y, z = 2+s*math.Cos(math.Pi/3), s*math.Sin(math.Pi/3)
			}
			nodes = append(nodes, fmt.Sprintf("[%g,%g,%g]", float64(i), y, z))
			id[[2]int{i, j}] = n
			n++
		}
	}
	var elems []string
	for i := 0; i < 3; i++ {
		for j := 0; j < 4; j++ {
			a, b, c, d := id[[2]int{i, j}], id[[2]int{i + 1, j}], id[[2]int{i + 1, j + 1}], id[[2]int{i, j + 1}]
			elems = append(elems, fmt.Sprintf("[%d,%d,%d]", a, b, c), fmt.Sprintf("[%d,%d,%d]", a, c, d))
		}
	}
	var fold, base, top []string
	for i := 0; i <= 3; i++ {
		fold = append(fold, fmt.Sprint(id[[2]int{i, 2}]))
	}
	for j := 0; j <= 4; j++ {
		base = append(base, fmt.Sprint(id[[2]int{0, j}]))
		top = append(top, fmt.Sprint(id[[2]int{3, j}]))
	}
	return `{"problem":"structural","elemType":"SHELL3D","nodes":[` + strings.Join(nodes, ",") + `],"elements":[` + strings.Join(elems, ",") + `],
	"materials":{"m":{"E":2e7,"nu":0.3,"rho":2.5}},"sections":{"s":{"t":0.05}},
	"lineHinges":[{"nodes":[` + strings.Join(fold, ",") + `],"k":50}],
	"supports":[{"nodes":[` + strings.Join(base, ",") + `],"fix":"fixed"},{"nodes":[` + strings.Join(top, ",") + `],"fix":["uz"]}],
	"loads":[{"elements":"all","qz":-1},{"nodes":` + fmt.Sprint(id[[2]int{2, 4}]) + `,"fx":0.3,"fy":-0.4}],"analysis":{"type":"static"}}`
}

func TestLineHingeTurned(t *testing.T) {
	r := turnAbout(vec3{1, -2, 2}, 0.9)
	model := foldModel()
	for _, an := range []string{`{"type":"static"}`, `{"type":"modal","modes":3}`, `{"type":"buckling","modes":1}`,
		`{"type":"transient","dt":0.01,"steps":20},"output":{"fields":"last"}`,
		`{"type":"static","geometry":"nonlinear","increments":3}`,
		`{"type":"transient","geometry":"nonlinear","dt":0.01,"steps":10},"output":{"fields":"last"}`} {
		m := withAnalysis(model, an)
		a, b := solve(t, m), solve(t, turnedModel(t, m, r))
		switch {
		case a.Modes != nil:
			for i := range a.Modes {
				near(t, "frequency", b.Modes[i].F, a.Modes[i].F, 1e-8)
			}
		case a.Buckling != nil:
			near(t, "buckling", b.Buckling[0].Factor, a.Buckling[0].Factor, 1e-8)
		case a.Snapshots != nil:
			sameTurned(t, an, a.Snapshots[0].Nodes, b.Snapshots[0].Nodes, nil, nil, r, 1e-6)
			if a.Energy != nil && a.Energy.Balance > 1e-6 {
				t.Errorf("energy balance %g", a.Energy.Balance)
			}
		default:
			sameTurned(t, an, a.Nodes, b.Nodes, nil, nil, r, 1e-7)
			for i := range a.Hinges {
				near(t, "hinge rotation", 1+b.Hinges[i].Rotation["rx"], 1+a.Hinges[i].Rotation["rx"], 1e-6)
			}
		}
	}
	// the penalty against the exact ties, under small loads
	small := strings.NewReplacer(`"qz":-1`, `"qz":-0.0001`, `"fx":0.3,"fy":-0.4`, `"fx":0.00003,"fy":-0.00004`).Replace(model)
	lin := solve(t, small)
	nl := solve(t, withAnalysis(small, `{"type":"static","geometry":"nonlinear","increments":1}`))
	sameTurned(t, "penalty", lin.Nodes, nl.Nodes, nil, nil, identity3, 1e-5)
}

func TestLineHingeErrors(t *testing.T) {
	nx, ny := 4, 2
	base := func(hinge string) string {
		return plateStrip(nx, ny, 1, 1, `"lineHinges":[`+hinge+`],"supports":[{"nodes":`+stripColumn(0, ny)+`,"fix":"fixed"}],"loads":[{"elements":"all","qz":-1}],`)
	}
	for _, c := range []struct{ model, want string }{
		{base(`{"nodes":[0,1,2]}`), "separates nothing"},
		{base(`{"nodes":[3,4,5,7]}`), "branches"},
		{base(`{"nodes":[0,8]}`), "not joined"},
		{base(`{"nodes":[3,4,5],"k":-1}`), "negative"},
		{base(`{"nodes":[3,4,5],"elements":0}`), ""},
	} {
		_, err := SolveJSON(t.Context(), []byte(c.model), Options{})
		if c.want == "" {
			if err != nil {
				t.Errorf("%v", err)
			}
			continue
		}
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
	// a hinge across the strip with nothing beyond it: a mechanism that names the line
	_, err := SolveJSON(t.Context(), []byte(base(`{"nodes":`+stripColumn(2, ny)+`}`)), Options{})
	if err == nil || !strings.Contains(err.Error(), "line hinge 0") {
		t.Errorf("%v", err)
	}
	// a line from the side of the plate that ends inside it: its end separates nothing, its other nodes do
	r := solve(t, plateStrip(nx, 4, 1, 1, `"lineHinges":[{"nodes":[10,11,12]}],"supports":[{"nodes":`+stripColumn(0, 4)+`,"fix":"fixed"},{"nodes":`+stripColumn(nx, 4)+`,"fix":["uz"]}],"loads":[{"elements":"all","qz":-1}],`))
	if len(r.Hinges) != 2 || r.Hinges[0].Node != 10 || r.Hinges[1].Node != 11 {
		t.Errorf("hinges %+v", r.Hinges)
	}
}

func TestLineHingeViewer(t *testing.T) {
	m, err := ParseJSON([]byte(foldModel()))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(t.Context(), m, Options{}, map[string]any{"symbols": true})
	if err != nil {
		t.Fatal(err)
	}
	for _, mesh := range x.Results.MeshResults {
		if mesh.Symbols == "supports" && !strings.Contains(strings.Join(mesh.Labels, "|"), "Line hinge 0: semi-rigid, k = 50.0 N·m/rad/m") {
			t.Errorf("labels %q", mesh.Labels)
		}
	}
}
