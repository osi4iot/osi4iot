package fem

import (
	"context"
	"math"
	"testing"
	"time"
)

func solveMap(t *testing.T, model map[string]any) *Result {
	t.Helper()
	m, err := Parse(roundTrip(t, model))
	if err != nil {
		t.Fatal(err)
	}
	r, err := Solve(context.Background(), m, Options{})
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// roundTrip gives the model as decoded JSON, as Parse receives it.
func roundTrip(t *testing.T, v any) any {
	t.Helper()
	out, err := Plain(v)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// A straight cable of two pieces loaded at the middle sags until 2·T·sin θ = P, with T = EA·(1/cos θ − 1).
func TestMembraneCableSag(t *testing.T) {
	EA, P := 1e5, 1000.0
	r := solveMap(t, map[string]any{
		"problem": "structural", "elemType": "CABLE3D",
		"nodes":     [][]float64{{0, 0, 0}, {1, 0, 0}, {2, 0, 0}},
		"elements":  [][]int{{0, 1}, {1, 2}},
		"materials": map[string]any{"steel": map[string]any{"E": EA}},
		"sections":  map[string]any{"c": map[string]any{"A": 1}},
		"supports":  []any{map[string]any{"nodes": []int{0, 2}, "fix": "pinned"}, map[string]any{"nodes": 1, "fix": "uy"}},
		"loads":     []any{map[string]any{"nodes": 1, "fz": -P}},
		"analysis":  map[string]any{"type": "membrane", "tolerance": 1e-6},
	})
	// θ from 2·EA·(1/cos θ − 1)·sin θ = P, by bisection
	lo, hi := 0.0, 1.5
	for i := 0; i < 200; i++ {
		th := (lo + hi) / 2
		if 2*EA*(1/math.Cos(th)-1)*math.Sin(th) > P {
			hi = th
		} else {
			lo = th
		}
	}
	want := math.Tan(lo)
	got := -r.Nodes["uz"][1]
	if math.Abs(got-want) > 1e-3*want {
		t.Fatalf("sag %.6f, want %.6f (%+v)", got, want, r.Convergence)
	}
	T := EA * (1/math.Cos(lo) - 1)
	if n := r.Elements.N[0][0]; math.Abs(n-T) > 2e-3*T {
		t.Fatalf("tension %.2f, want %.2f", n, T)
	}
	if e := r.Summary.Equilibrium; e > 1e-4 {
		t.Fatalf("equilibrium error %g", e)
	}
}

// icosphere of radius R: its triangles counter-clockwise seen from outside.
func icosphere(R float64, level int) ([][]float64, [][]int) {
	g := (1 + math.Sqrt(5)) / 2
	pts := [][3]float64{{-1, g, 0}, {1, g, 0}, {-1, -g, 0}, {1, -g, 0}, {0, -1, g}, {0, 1, g}, {0, -1, -g}, {0, 1, -g},
		{g, 0, -1}, {g, 0, 1}, {-g, 0, -1}, {-g, 0, 1}}
	tri := [][3]int{{0, 11, 5}, {0, 5, 1}, {0, 1, 7}, {0, 7, 10}, {0, 10, 11}, {1, 5, 9}, {5, 11, 4}, {11, 10, 2}, {10, 7, 6},
		{7, 1, 8}, {3, 9, 4}, {3, 4, 2}, {3, 2, 6}, {3, 6, 8}, {3, 8, 9}, {4, 9, 5}, {2, 4, 11}, {6, 2, 10}, {8, 6, 7}, {9, 8, 1}}
	unit := func(p [3]float64) [3]float64 {
		n := math.Sqrt(p[0]*p[0] + p[1]*p[1] + p[2]*p[2])
		return [3]float64{p[0] / n, p[1] / n, p[2] / n}
	}
	for i := range pts {
		pts[i] = unit(pts[i])
	}
	for l := 0; l < level; l++ {
		mid := map[[2]int]int{}
		half := func(a, b int) int {
			k := [2]int{min(a, b), max(a, b)}
			if i, ok := mid[k]; ok {
				return i
			}
			p := unit([3]float64{(pts[a][0] + pts[b][0]) / 2, (pts[a][1] + pts[b][1]) / 2, (pts[a][2] + pts[b][2]) / 2})
			pts = append(pts, p)
			mid[k] = len(pts) - 1
			return mid[k]
		}
		var next [][3]int
		for _, t := range tri {
			a, b, c := half(t[0], t[1]), half(t[1], t[2]), half(t[2], t[0])
			next = append(next, [3]int{t[0], a, c}, [3]int{t[1], b, a}, [3]int{t[2], c, b}, [3]int{a, b, c})
		}
		tri = next
	}
	nodes := make([][]float64, len(pts))
	for i, p := range pts {
		nodes[i] = []float64{R * p[0], R * p[1], R * p[2]}
	}
	els := make([][]int, len(tri))
	for i, t := range tri {
		els[i] = []int{t[0], t[1], t[2]}
	}
	return nodes, els
}

func nearest(nodes [][]float64, p []float64) int {
	best, bd := 0, math.Inf(1)
	for i, n := range nodes {
		d := math.Hypot(math.Hypot(n[0]-p[0], n[1]-p[1]), n[2]-p[2])
		if d < bd {
			best, bd = i, d
		}
	}
	return best
}

func sphereModel(R, Et, nu, p float64, closed bool, squeeze float64) map[string]any {
	nodes, els := icosphere(R, 3)
	top, bottom := nearest(nodes, []float64{0, 0, R}), nearest(nodes, []float64{0, 0, -R})
	eq := nearest(nodes, []float64{R, 0, 0})
	model := map[string]any{
		"problem": "structural", "elemType": "MEMBRANE3", "nodes": nodes, "elements": els,
		"materials": map[string]any{"fabric": map[string]any{"E": Et, "nu": nu}},
		"sections":  map[string]any{"s": map[string]any{"t": 1}},
		// the sphere grows freely: the poles only along z, a point of the equator only along x
		"supports": []any{map[string]any{"nodes": []int{top, bottom}, "fix": []string{"ux", "uy"}},
			map[string]any{"nodes": eq, "fix": []string{"uy", "uz"}}},
		"chambers": []any{map[string]any{"elements": "all", "p": p, "closed": closed}},
		"analysis": map[string]any{"type": "membrane", "tolerance": 1e-5},
	}
	if squeeze != 0 {
		model["loads"] = []any{map[string]any{"nodes": top, "fz": -squeeze}, map[string]any{"nodes": bottom, "fz": squeeze}}
	}
	return model
}

// A sphere under pressure: N = p·R/2 in every direction, and the radius grows by p·R²·(1 − ν)/(2·E·t).
func TestMembraneSphere(t *testing.T) {
	R, Et, nu, p := 1.0, 1e6, 0.3, 1000.0
	r := solveMap(t, sphereModel(R, Et, nu, p, false, 0))
	want := p * R / 2
	n, sum := 0, 0.0
	for k := range r.Membranes.N1 {
		n1, n2 := *r.Membranes.N1[k], *r.Membranes.N2[k]
		// each flat triangle of an irregular icosphere departs somewhat from the sphere; the mean does not
		if math.Abs(n1-want) > 0.15*want || math.Abs(n2-want) > 0.15*want {
			t.Fatalf("element %d: N1 %.1f, N2 %.1f, want %.1f", k, n1, n2, want)
		}
		sum += n1 + n2
		n += 2
	}
	if mean := sum / float64(n); math.Abs(mean-want) > 0.01*want {
		t.Fatalf("mean N %.2f, want %.2f", mean, want)
	}
	dr := p * R * R * (1 - nu) / (2 * Et)
	if got := r.Nodes["ux"][nearest(sphereNodes(R), []float64{R, 0, 0})]; math.Abs(got-dr) > 0.03*dr {
		t.Fatalf("radius grows %.3g, want %.3g", got, dr)
	}
	if r.Summary.Membrane.WrinkledArea != 0 {
		t.Fatalf("wrinkled %g", r.Summary.Membrane.WrinkledArea)
	}
	t.Logf("%d iterations, %.0f ms", r.Convergence.Iterations, r.TimeMs)
}

func sphereNodes(R float64) [][]float64 { n, _ := icosphere(R, 3); return n }

// The air of a closed sphere squeezed by its poles keeps (p + patm)·V.
func TestMembraneClosedChamber(t *testing.T) {
	R, Et, p := 1.0, 2e5, 2000.0
	r := solveMap(t, sphereModel(R, Et, 0.3, p, true, 400))
	c := r.Chambers[0]
	if c.V >= c.V0 || c.P <= c.P0 {
		t.Fatalf("squeezed: V %.5f (V0 %.5f), p %.2f (p0 %.2f)", c.V, c.V0, c.P, c.P0)
	}
	patm := 101325.0
	if e := math.Abs((c.P+patm)*c.V/((c.P0+patm)*c.V0) - 1); e > 1e-9 {
		t.Fatalf("(p + patm)·V changed by %g", e)
	}
	if r.Convergence.Stages != 2 {
		t.Fatalf("%d stages", r.Convergence.Stages)
	}
}

// tube of radius r and length L along x with hemispherical ends (the shape of an inflated tube: a flat membrane has
// no stiffness across its plane until a pressure has bulged it), its counter-clockwise triangles seen from outside;
// root are the nodes of the ring at x = 0 and tip the apex of the end beyond x = L.
func tube(rad, L float64, nc, nl int) (nodes [][]float64, els [][]int, root []int, tip int) {
	ring := func(x, r float64) int {
		first := len(nodes)
		for i := 0; i < nc; i++ {
			a := 2 * math.Pi * float64(i) / float64(nc)
			nodes = append(nodes, []float64{x, r * math.Cos(a), r * math.Sin(a)})
		}
		return first
	}
	// quad strips between two rings, counter-clockwise seen from outside when the rings go along +x
	strip := func(a, b int) {
		for i := 0; i < nc; i++ {
			p, q, r, t := a+i, a+(i+1)%nc, b+(i+1)%nc, b+i
			els = append(els, []int{p, q, r}, []int{p, r, t})
		}
	}
	nk := nc / 4
	var rings []int
	for k := nk; k >= 1; k-- { // the end behind the root, from its apex to the root ring
		b := math.Pi / 2 * float64(k) / float64(nk)
		rings = append(rings, ring(-rad*math.Sin(b), rad*math.Cos(b)))
	}
	for j := 0; j <= nl; j++ {
		rings = append(rings, ring(L*float64(j)/float64(nl), rad))
		if j == 0 {
			for i := 0; i < nc; i++ {
				root = append(root, rings[len(rings)-1]+i)
			}
		}
	}
	for k := 1; k <= nk; k++ {
		b := math.Pi / 2 * float64(k) / float64(nk)
		rings = append(rings, ring(L+rad*math.Sin(b), rad*math.Cos(b)))
	}
	// the last "ring" of each end has radius ~0: replace it by an apex
	for i := 0; i+1 < len(rings); i++ {
		if i == 0 || i+2 == len(rings) {
			continue
		}
		strip(rings[i], rings[i+1])
	}
	a0 := len(nodes)
	nodes = append(nodes, []float64{-rad, 0, 0})
	a1 := len(nodes)
	nodes = append(nodes, []float64{L + rad, 0, 0})
	first, last := rings[1], rings[len(rings)-2]
	for i := 0; i < nc; i++ {
		els = append(els, []int{a0, first + (i+1)%nc, first + i}, []int{a1, last + i, last + (i+1)%nc})
	}
	return nodes, els, root, a1
}

// An inflated cantilever wrinkles at its root when the bending stress reaches the axial tension of the pressure,
// M = p·π·r³/2 (the criterion of the beam model of the hangar): not below, and it does above.
func TestMembraneInflatedBeamWrinkles(t *testing.T) {
	rad, L, p := 0.1, 1.0, 10000.0
	Mw := p * math.Pi * rad * rad * rad / 2
	for _, c := range []struct {
		factor  float64
		wrinkle bool
	}{{0.6, false}, {1.6, true}} {
		nodes, els, root, tip := tube(rad, L, 24, 30)
		r := solveMap(t, map[string]any{
			"problem": "structural", "elemType": "MEMBRANE3", "nodes": nodes, "elements": els,
			"materials": map[string]any{"fabric": map[string]any{"E": 5e6, "nu": 0.3}},
			"sections":  map[string]any{"s": map[string]any{"t": 1}},
			"supports":  []any{map[string]any{"nodes": root, "fix": "pinned"}},
			"chambers":  []any{map[string]any{"elements": "all", "p": p}},
			"loads":     []any{map[string]any{"nodes": tip, "fz": -c.factor * Mw / (L + rad)}},
			"analysis":  map[string]any{"type": "membrane", "tolerance": 1e-4},
		})
		// the wrinkled elements of the rings near the root, but the first: the support keeps its section from
		// growing with the pressure, and the fabric there wrinkles a little under any load
		wr := 0
		for k := 2 * 24 * (24/4 - 1 + 1); k < 2*24*(24/4-1+4); k++ { // the rings of the tube after the end and the root
			if *r.Membranes.State[k] == 1 {
				wr++
			}
		}
		if (wr > 0) != c.wrinkle {
			t.Fatalf("M = %.1f·Mw: %d wrinkled near the root (%+v)", c.factor, wr, r.Convergence)
		}
		t.Logf("M = %.1f·Mw: %d wrinkled near the root, tip %.4f m, %+v, %.0f ms", c.factor, wr,
			r.Nodes["uz"][tip], *r.Convergence, r.TimeMs)
		if !r.Convergence.Converged {
			t.Fatalf("M = %.1f·Mw: no equilibrium", c.factor)
		}
	}
}

func TestMembraneErrors(t *testing.T) {
	_, err := Parse(roundTrip(t, map[string]any{
		"problem": "structural", "elemType": "MEMBRANE3", "nodes": [][]float64{{0, 0, 0}, {1, 0, 0}, {0, 1, 0}},
		"elements": [][]int{{0, 1, 2}}, "materials": map[string]any{"f": map[string]any{"E": 1e6}},
		"sections": map[string]any{"s": map[string]any{"A": 1}}, "analysis": map[string]any{"type": "membrane"},
	}))
	if err == nil {
		t.Fatal("a membrane without t and a model without supports are errors")
	}
	t.Log(err)
}

// The viewer of a membrane analysis: the fabric and the cables as two meshes, each with every field, the
// displacements at its points and the forces on its vertices.
func TestMembraneViewer(t *testing.T) {
	rad, L, p := 0.1, 1.0, 10000.0
	nodes, els, root, _ := tube(rad, L, 24, 10)
	nm := len(els)
	var all [][]int
	all = append(all, els...)
	for j := 0; j < 10; j++ { // a strap along the top of the tube
		all = append(all, []int{root[6] + 24*j, root[6] + 24*(j+1)})
	}
	m, err := Parse(roundTrip(t, map[string]any{
		"problem": "structural", "elemType": "MEMBRANE3", "nodes": nodes, "elements": all,
		"materials": map[string]any{"fabric": map[string]any{"E": 5e6, "nu": 0.3}, "strap": map[string]any{"E": 1e5}},
		"sections":  map[string]any{"s": map[string]any{"t": 1}, "c": map[string]any{"A": 1}},
		"properties": []any{map[string]any{"elements": map[string]any{"from": 0, "to": nm - 1}, "material": "fabric", "section": "s"},
			map[string]any{"elements": map[string]any{"from": nm, "to": len(all) - 1}, "elemType": "CABLE3D", "material": "strap", "section": "c"}},
		"supports": []any{map[string]any{"nodes": root, "fix": "pinned"}},
		"chambers": []any{map[string]any{"elements": map[string]any{"from": 0, "to": nm - 1}, "p": p}},
		"analysis": map[string]any{"type": "membrane"},
	}))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"name": "tube"})
	if err != nil {
		t.Fatal(err)
	}
	if len(x.Results.MeshResults) != 2 || x.Results.MeshResults[0].Name != "tube_membranes" || x.Results.MeshResults[1].Name != "tube_cables" {
		t.Fatalf("meshes %d", len(x.Results.MeshResults))
	}
	fields := map[string]ViewerField{}
	for _, f := range x.Results.Metadata.ResultFields {
		fields[f.ResultName] = f
	}
	for _, name := range []string{"Disp_X", "Deform_Y", "Disp_Z", "Disp_Magnitude", "Membrane_N1", "Membrane_N2", "Membrane_State", "Cable_Tension"} {
		if _, ok := fields[name]; !ok {
			t.Fatalf("no field %s", name)
		}
	}
	// the hoop force of the tube, p·r, and a strap stretched by the pressure on the ends
	if n1 := fields["Membrane_N1"]; n1.MaxValue < 0.9*p*rad || n1.MaxValue > 2*p*rad {
		t.Fatalf("N1 up to %g, p·r = %g", n1.MaxValue, p*rad)
	}
	if fields["Cable_Tension"].MaxValue <= 0 {
		t.Fatalf("the strap carries nothing")
	}
	for _, mesh := range x.Results.MeshResults {
		n := len(mesh.ElemConnectivities.Array)
		for name, f := range mesh.ResultFields {
			a := f.ModalValues[name+"__1"].Array
			if f.ResultLocation == "OnGaussPoints" && len(a) != n {
				t.Fatalf("%s %s: %d values for %d vertices", mesh.Name, name, len(a), n)
			}
		}
	}
	if x.Layout.Meshes != 2 || len(x.GLB) == 0 {
		t.Fatalf("layout %+v", x.Layout)
	}
	// animated: the fabric as cut, inflated (here the last state too: there are no other loads) and the result
	a, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"name": "tube", "animation": true})
	if err != nil {
		t.Fatal(err)
	}
	anim := a.Results.Metadata.Animation
	if anim == nil || len(anim.Frames) != 3 || len(a.Layout.ModeScales) != 3 {
		t.Fatalf("animation %+v, scales %v", anim, a.Layout.ModeScales)
	}
	for _, mesh := range a.Results.MeshResults {
		f, ok := mesh.ResultFields["Membrane_N1"]
		if !ok {
			continue
		}
		cut, last := f.ModalValues["Membrane_N1__1"].Array, f.ModalValues["Membrane_N1__3"].Array
		if len(cut) == 0 || len(last) != len(cut) {
			t.Fatalf("%s: states of %d and %d values", mesh.Name, len(cut), len(last))
		}
		for i := range cut {
			if cut[i] != 0 {
				t.Fatalf("the fabric as cut carries N1 %g", cut[i])
			}
		}
	}
}

// Near the time limit of the call the analysis stops and gives the last load it reached, with a warning, instead of
// an error.
func TestMembraneTimeLimit(t *testing.T) {
	rad, L, p := 0.1, 1.0, 10000.0
	nodes, els, root, tip := tube(rad, L, 48, 60)
	m, err := Parse(roundTrip(t, map[string]any{
		"problem": "structural", "elemType": "MEMBRANE3", "nodes": nodes, "elements": els,
		"materials": map[string]any{"fabric": map[string]any{"E": 5e6, "nu": 0.3}},
		"sections":  map[string]any{"s": map[string]any{"t": 1}},
		"supports":  []any{map[string]any{"nodes": root, "fix": "pinned"}},
		"chambers":  []any{map[string]any{"elements": "all", "p": p}},
		"loads":     []any{map[string]any{"nodes": tip, "fz": -1.6 * p * math.Pi * rad * rad * rad / 2 / (L + rad)}},
		"analysis":  map[string]any{"type": "membrane", "tolerance": 1e-8},
	}))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer cancel()
	r, err := Solve(ctx, m, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if !r.Convergence.TimedOut || r.Convergence.Converged || len(r.Warnings) == 0 {
		t.Fatalf("%+v %v", *r.Convergence, r.Warnings)
	}
	t.Logf("%+v %.0f ms: %s", *r.Convergence, r.TimeMs, r.Warnings[len(r.Warnings)-1])
}

// The functions that need a linear system refuse a membrane model with an error; Check does not break on it.
func TestMembraneOtherFunctions(t *testing.T) {
	m, err := Parse(roundTrip(t, map[string]any{
		"problem": "structural", "elemType": "CABLE3D",
		"nodes":     [][]float64{{0, 0, 0}, {1, 0, 0}, {2, 0, 0}},
		"elements":  [][]int{{0, 1}, {1, 2}},
		"materials": map[string]any{"steel": map[string]any{"E": 1e5}},
		"sections":  map[string]any{"c": map[string]any{"A": 1}},
		"supports":  []any{map[string]any{"nodes": []int{0, 2}, "fix": "pinned"}, map[string]any{"nodes": 1, "fix": "uy"}},
		"loads":     []any{map[string]any{"nodes": 1, "fz": -1000}},
		"analysis":  map[string]any{"type": "membrane"},
	}))
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := UpdateViewer(ctx, m, Options{}, nil); err == nil {
		t.Error("UpdateViewer must refuse it")
	}
	if _, err := Draw(ctx, m, Options{}, 0); err == nil {
		t.Error("Draw must refuse it")
	}
	if _, err := ExportSectionStresses(ctx, m, Options{}, []any{map[string]any{"element": 0, "at": 0.5}}, nil); err == nil {
		t.Error("SectionStresses must refuse it")
	}
	r, err := Solve(ctx, m, Options{})
	if err != nil {
		t.Fatal(err)
	}
	_ = m.Check(Expected{}, r)
}
