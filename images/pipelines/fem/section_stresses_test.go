package fem

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"strings"
	"testing"
)

// sections exports the sections of a model and reads them as the viewer does.
func sections(t *testing.T, model string, sections, options any) (*SectionExport, *fakeViewer) {
	t.Helper()
	m, err := ParseJSON([]byte(model))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportSectionStresses(context.Background(), m, Options{}, sections, options)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeViewer{ViewerExport: &ViewerExport{GLB: x.GLB, Results: x.Results, Layout: x.Layout}}
	f.readGLB(t)
	f.check(t)
	return x, f
}

func closeTo(got, want, rel float64) bool {
	return math.Abs(got-want) <= rel*math.Max(math.Abs(want), 1e-9)
}

// The stresses of every shape add up to the forces: N, the moments, the shear forces (on the other face) and the
// torsion.
func TestSectionStressesAddUpToTheForces(t *testing.T) {
	f := sectionForces{N: 1e5, Vy: 2e4, Vz: -3e4, T: 5e3, My: 4e4, Mz: -6e4}
	for _, sec := range []*Section{
		{shape: "rect", dims: []float64{0.3, 0.5}},
		{shape: "rect", dims: []float64{0.5, 0.3}},
		{shape: "rect", dims: []float64{0.2, 0.2}},
		{shape: "circle", dims: []float64{0.4}},
		{shape: "tube", dims: []float64{0.4, 0.05}},
	} {
		sh, ok := newSectionShape(sec)
		if !ok {
			t.Fatal(sec.shape)
		}
		pts, tris := sh.mesh(80)
		var area, n, my, mz, vy, vz, tq float64
		for _, tr := range tris {
			a, b, c := pts[tr[0]], pts[tr[1]], pts[tr[2]]
			da := math.Abs((b[0]-a[0])*(c[1]-a[1])-(c[0]-a[0])*(b[1]-a[1])) / 2
			// the centroid of the triangle, and the midpoints of its sides (exact for quadratics)
			for _, q := range [][2]float64{{(a[0] + b[0]) / 2, (a[1] + b[1]) / 2}, {(b[0] + c[0]) / 2, (b[1] + c[1]) / 2}, {(c[0] + a[0]) / 2, (c[1] + a[1]) / 2}} {
				y, z := q[0], q[1]
				s, ty, tz := sh.stresses(f, y, z)
				w := da / 3
				n += s * w
				mz -= s * y * w
				my += s * z * w
				vy -= ty * w
				vz -= tz * w
				tq += (y*tz - z*ty) * w
			}
			area += da
		}
		name := fmt.Sprint(sec.shape, sec.dims)
		tol := 0.01
		if !closeTo(area, sh.A, tol) || !closeTo(n, f.N, tol) || !closeTo(mz, f.Mz, tol) || !closeTo(my, f.My, tol) ||
			!closeTo(vy, f.Vy, tol) || !closeTo(vz, f.Vz, tol) || !closeTo(tq, f.T, 0.02) {
			t.Errorf("%s: A %g/%g, N %g, Mz %g, My %g, Vy %g, Vz %g, T %g", name, area, sh.A, n, mz, my, vy, vz, tq)
		}
	}
}

// The torsion of a square: τmax = T/(0.208·a³), at the middle of its sides, and none at the centre and the corners.
func TestSectionStressesTorsionOfASquare(t *testing.T) {
	sh, _ := newSectionShape(&Section{shape: "rect", dims: []float64{1, 1}})
	f := sectionForces{T: 1}
	_, ty, tz := sh.stresses(f, 0, 0.5)
	if !closeTo(math.Hypot(ty, tz), 1/0.2081, 0.003) || math.Abs(tz) > 1e-3 {
		t.Errorf("middle of a side: %g, %g", ty, tz)
	}
	for _, p := range [][2]float64{{0, 0}, {0.5, 0.5}} {
		if _, ty, tz := sh.stresses(f, p[0], p[1]); math.Hypot(ty, tz) > 0.005/0.2081 { // 0.5 % of τmax: the series is cut
			t.Errorf("at %v: %g, %g", p, ty, tz)
		}
	}
	// a thin rectangle: τmax → 3T/(a·c²) on its long sides
	thin, _ := newSectionShape(&Section{shape: "rect", dims: []float64{0.01, 1}})
	if _, ty, tz := thin.stresses(f, 0, 0.005); !closeTo(math.Hypot(ty, tz), 3/(1*0.01*0.01), 0.01) {
		t.Errorf("thin rectangle: %g", math.Hypot(ty, tz))
	}
}

// A cantilever of FRAME3D along x with its tip pushed down (local y is the global z): at the root the top is in
// tension and the face of the root is pulled down by the rest of the bar.
func TestSectionStressesCantilever(t *testing.T) {
	model := `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[2,0,0]],"elements":[[0,1]],
		"materials":{"m":{"E":2e11,"nu":0.3}},"sections":{"s":{"shape":{"rect":[0.1,0.2]}}},
		"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fz":-1000}]}`
	x, f := sections(t, model, map[string]any{"element": 0.0, "at": 0.0}, nil)
	s := x.Sections[0]
	iz := 0.1 * 0.008 / 12
	if !closeTo(s.Mz, -2000, 1e-9) || !closeTo(s.Vy, 1000, 1e-9) || !closeTo(s.SigmaMax, 2000*0.1/iz, 1e-9) || !closeTo(s.SigmaMin, -2000*0.1/iz, 1e-9) {
		t.Errorf("%+v", s)
	}
	if !closeTo(s.TauMax, 1.5*1000/0.02, 1e-9) {
		t.Errorf("τmax %g", s.TauMax)
	}
	top, bottom, centre := -1, -1, -1
	for v := range f.pos[0] {
		p, _ := f.deformed(0, v, nil)
		if math.Abs(p[0]) > 1e-6 {
			t.Fatalf("a point out of the root: %v", p)
		}
		if top < 0 || p[2] > mustPos(f, top)[2]+1e-9 {
			top = v
		}
		if bottom < 0 || p[2] < mustPos(f, bottom)[2]-1e-9 {
			bottom = v
		}
		if math.Hypot(p[1], p[2]) < 1e-9 {
			centre = v
		}
	}
	if f.field(0, top, "Normal_Stress", nil) <= 0 || f.field(0, bottom, "Normal_Stress", nil) >= 0 {
		t.Error("the top must be in tension and the bottom in compression")
	}
	if centre < 0 || !closeTo(f.field(0, centre, "Shear_Stress_Y", nil), -1.5*1000/0.02, 1e-6) {
		t.Errorf("τxy at the centre")
	}
	if names := fieldNames(x.Results); strings.Join(names, ",") != "Normal_Stress,Shear_Stress,Shear_Stress_Y,Shear_Stress_Z,Von_Mises" {
		t.Errorf("fields %v", names)
	}
	if len(x.Results.Metadata.DeformationFields) != 0 {
		t.Error("a section does not move")
	}
}

func mustPos(f *fakeViewer, v int) vec3 {
	p, _ := f.deformed(0, v, nil)
	return p
}

func fieldNames(r *ViewerResults) []string {
	var out []string
	for _, f := range r.Metadata.ResultFields {
		out = append(out, f.ResultName)
	}
	return out
}

// The portal of the example of the guide: the beam sags in the middle, so its bottom is in tension; the section is
// turned onto the plane of the frame, in front of the beam, beside its point: on the side opposite to the diagram of
// the moment, past the loads drawn on the bar (0.12 of the longest bar).
func TestSectionStressesPortal(t *testing.T) {
	model := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,3],[5,3],[5,0]],"elements":[[0,1],[1,2],[2,3]],
		"materials":{"m":{"E":210e9,"nu":0.3}},"sections":{"s":{"shape":{"rect":[0.3,0.5]}}},
		"supports":[{"nodes":{"y":0},"fix":"fixed"}],"loads":[{"elements":1,"qy":-20000},{"nodes":1,"fx":15000}]}`
	x, f := sections(t, model, []any{
		map[string]any{"element": 0.0, "at": 0.0, "name": "A"},
		map[string]any{"element": 1.0, "name": "B"},
	}, map[string]any{"name": "cuts"})
	if f.names[0] != "cuts_A" || f.names[1] != "cuts_B" || x.Layout.Meshes != 2 {
		t.Fatalf("meshes %v", f.names)
	}
	b := x.Sections[1]
	a, iz := 0.15, 0.3*0.125/12
	if !closeTo(b.SigmaMax, b.N/a+b.Mz*0.25/iz, 1e-9) || b.Mz <= 0 || b.N >= 0 {
		t.Errorf("B: %+v", b)
	}
	lowest := 0
	for v := range f.pos[1] {
		p, _ := f.deformed(1, v, nil)
		// the moment sags the beam: its diagram is below it, and B above, 0.25 + 0.12·5 + 0.25 from its axis
		if p[0] < 2.5-0.15-1e-6 || p[0] > 2.5+0.15+1e-6 || p[2] < 4.1-0.25-1e-6 || p[2] > 4.1+0.25+1e-6 {
			t.Fatalf("B out of its place: %v", p)
		}
		if math.Abs(p[1]+0.15+0.01) > 1e-6 { // in front of the beam: +z of the model is −y here
			t.Fatalf("B is not in front of the beam: %v", p)
		}
		if p[2] < mustPosOf(f, 1, lowest)[2] {
			lowest = v
		}
	}
	if got := f.field(1, lowest, "Normal_Stress", nil); !closeTo(got, b.SigmaMax, 1e-6) {
		t.Errorf("the bottom of B: %g, want %g (tension)", got, b.SigmaMax)
	}
	// A, at the foot of the left column (bar from (0, 0) up: its local y is −x), on the side of the column opposite to
	// its diagram
	sum := 0.0
	for v := range f.pos[0] {
		sum += mustPosOf(f, 0, v)[0]
	}
	if want := -math.Copysign(1.1, x.Sections[0].Mz); !closeTo(sum/float64(len(f.pos[0])), want, 1e-6) {
		t.Errorf("A at x = %g, want %g", sum/float64(len(f.pos[0])), want)
	}
	// each section is also a FEM model of its own, with its legend beside it, along the bar
	if len(x.Parts) != 2 || x.Parts[0].Name != "A" || x.Parts[1].Name != "B" {
		t.Fatalf("parts %+v", x.Parts)
	}
	for i, part := range x.Parts {
		r := part.Results
		if len(r.MeshResults) != 1 || r.MeshResults[0].Name != f.names[i] || part.Layout.Meshes != 1 || part.GLB == "" {
			t.Errorf("part %s: %d meshes", part.Name, len(r.MeshResults))
		}
		if !reflect.DeepEqual(r.MeshResults[0].ResultFields, x.Results.MeshResults[i].ResultFields) {
			t.Errorf("part %s: other values than in the model of all the sections", part.Name)
		}
		if l := r.Metadata.Legend; l == nil || !closeTo(l.Size, 1.25*0.5, 1e-9) {
			t.Errorf("part %s: legend %+v", part.Name, l)
		}
	}
	// the legend never on its section: past the side of it away from its bar, as seen from the front
	if l := x.Parts[1].Results.Metadata.Legend; l.Side != 1 || !closeTo(l.At[0], 2.5+0.15+0.15*0.625, 1e-6) || !closeTo(l.At[1], 4.1, 1e-6) {
		t.Errorf("the legend of B at %v, side %g: right of it", l.At, l.Side)
	}
	ax := -math.Copysign(1.1, x.Sections[0].Mz)
	if l := x.Parts[0].Results.Metadata.Legend; l.Side != -math.Copysign(1, x.Sections[0].Mz) ||
		!closeTo(l.At[0], ax+l.Side*(0.25+0.15*0.625), 1e-6) || !closeTo(l.At[1], 0, 1e-6) {
		t.Errorf("the legend of A at %v, side %g: beyond it, away from the column", l.At, l.Side)
	}
	if x.Results.Metadata.Legend != nil {
		t.Error("the model of all the sections has the legend of the viewer")
	}
	// at its place and size, in the plane of the beam: scale and offset
	_, g := sections(t, model, map[string]any{"element": 1.0}, map[string]any{"scale": 2.0, "offset": []any{0.0, 1.0}, "flat": false})
	for v := range g.pos[0] {
		p, _ := g.deformed(0, v, nil)
		if math.Abs(p[0]-2.5) > 1e-6 || math.Abs(p[1]) > 0.3+1e-6 || p[2] < 4-0.5-1e-6 || p[2] > 4+0.5+1e-6 {
			t.Fatalf("not across the beam: %v", p)
		}
	}
}

func mustPosOf(f *fakeViewer, mesh, v int) vec3 {
	p, _ := f.deformed(mesh, v, nil)
	return p
}

func TestSectionStressesErrors(t *testing.T) {
	frame := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[4,0]],"elements":[[0,1]],
		"materials":{"m":{"E":2e11}},"sections":{"s":{%s}},"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fy":-1}]%s}`
	cases := []struct{ model, sections, want string }{
		{fmt.Sprintf(frame, `"A":0.01,"Iz":1e-5`, ""), `{"element":0}`, "has no shape"},
		{fmt.Sprintf(frame, `"shape":{"rect":[0.1,0.2]}`, ""), `{"element":3}`, "there is no bar 3"},
		{fmt.Sprintf(frame, `"shape":{"rect":[0.1,0.2]}`, ""), `{"element":0,"at":2}`, "between 0 and 1"},
		{fmt.Sprintf(frame, `"shape":{"rect":[0.1,0.2]}`, ""), `{}`, "is required"},
		{fmt.Sprintf(frame, `"shape":{"rect":[0.1,0.2]}`, ""), `[{"element":0,"name":"a"},{"element":0,"name":"a"}]`, "another section"},
		{fmt.Sprintf(frame, `"shape":{"rect":[0.1,0.2]}`, `,"analysis":{"type":"modal","modes":1}`), `{"element":0}`, "static structural"},
	}
	for _, c := range cases {
		m, err := ParseJSON([]byte(strings.Replace(c.model, `"E":2e11}`, `"E":2e11,"rho":7850}`, 1)))
		if err != nil {
			t.Fatal(err)
		}
		s, _ := decodeJSON([]byte(c.sections))
		_, err = ExportSectionStresses(context.Background(), m, Options{}, s, nil)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want %q", c.sections, err, c.want)
		}
	}
}

// A section can be given by a point of its bar, as the agents give the loads.
func TestSectionStressesAtAPoint(t *testing.T) {
	portal := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,3],[5,3],[5,0]],"elements":[[0,1],[1,2],[2,3]],
		"materials":{"m":{"E":210e9}},"sections":{"s":{"shape":{"rect":[0.3,0.5]}}},
		"supports":[{"nodes":{"y":0},"fix":"fixed"}],"loads":[{"elements":1,"qy":-20000}]}`
	x, _ := sections(t, portal, []any{map[string]any{"point": []any{2.5, 3.0}}, map[string]any{"point": []any{0.0, 0.0}}}, nil)
	if s := x.Sections; s[0].Element != 1 || s[0].At != 0.5 || s[1].Element != 0 || s[1].At != 0 {
		t.Errorf("%+v", s)
	}
	m, _ := ParseJSON([]byte(portal))
	for point, want := range map[string]string{"[0, 3]": "is a joint of the bars [0 1]", "[1, 1]": "no bar passes", "[1, 1, 1]": "2 coordinates", `[0,3],"at":0.5`: "without element and at"} {
		var p any
		_ = json.Unmarshal([]byte(`{"point":`+point+`}`), &p)
		if _, err := ExportSectionStresses(context.Background(), m, Options{}, p, nil); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", point, err)
		}
	}
	// a beam of four elements: its middle is a node, the end of the second
	beam := `{"problem":"structural","mesh":{"beam":{"L":4,"n":4}},"materials":{"m":{"E":210e9}},"sections":{"s":{"shape":{"circle":0.1}}},
		"supports":[{"nodes":"start","fix":"pinned"},{"nodes":"end","fix":["uy"]}],"loads":[{"elements":"all","qy":-1000}]}`
	x, _ = sections(t, beam, map[string]any{"point": []any{2.0, 0.0}}, nil)
	if s := x.Sections[0]; s.Element != 1 || s.At != 1 || !closeTo(s.Mz, 1000*16/8.0, 1e-9) {
		t.Errorf("%+v", s)
	}
}
