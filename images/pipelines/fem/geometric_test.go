package fem

import (
	"context"
	"errors"
	"fmt"
	"math"
	"testing"
)

const nonlinear = `"analysis":{"type":"static","geometry":"nonlinear"%s}`

// cantilever is a FRAME2D along x, of length 1, EI = 1, EA = 1e6 (nearly inextensible), in one bar of 40 divisions.
func cantilever(loads, analysis string) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[1,0]],"elements":[[0,1]],
	"materials":{"m":{"E":1e4,"alpha":1e-5}},"sections":{"s":{"A":100,"Iz":1e-4,"hy":0.05}},
	"supports":[{"nodes":0,"fix":"fixed"}],"loads":%s,%s}`, loads, fmt.Sprintf(nonlinear, `,"frameDivisions":40`+analysis))
}

// Crisfield's bar (§3.2): pinned at the origin, the other end at (a, h) moving only vertically under P. Total
// Lagrangian: EA·(z² − h²)/(2·L²)·z/L = −P, z the height of that end, L² = a² + h².
func TestGeometricTrussBar(t *testing.T) {
	const a, h, ea, P = 2.0, 0.5, 1e3, 2.0 // the limit load is 2.75
	L := math.Hypot(a, h)
	z := root(func(z float64) float64 { return ea*(z*z-h*h)/(2*L*L)*z/L + P }, h/math.Sqrt(3), h) // before the limit point
	for _, typ := range []string{"TRUSS2D", "TRUSS3D"} {
		nodes, fix := `[[0,0],[2,0.5]]`, `[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux"]}]`
		if typ == "TRUSS3D" {
			nodes, fix = `[[0,0,0],[2,0.5,0]]`, `[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux","uz"]}]`
		}
		r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"%s","nodes":%s,"elements":[[0,1]],"materials":{"m":{"E":1e3}},
			"sections":{"s":{"A":1}},"supports":%s,"loads":[{"nodes":1,"fy":-2}],%s}`, typ, nodes, fix, fmt.Sprintf(nonlinear, `,"increments":4`)))
		near(t, typ+" uy", r.Nodes["uy"][1], z-h, 1e-8)
		near(t, typ+" reaction", r.Reactions["fy"]["0"], P, 1e-8)
		l := math.Hypot(a, z)
		near(t, typ+" N", r.Elements.N[0][0], ea*(z*z-h*h)/(2*L*L)*l/L, 1e-8)
		if r.Convergence == nil || !r.Convergence.Converged || r.Solver != "Newton-Raphson" {
			t.Errorf("%s: %+v", typ, r.Convergence)
		}
	}
	// pulled by a prescribed displacement along it, and heated
	r := solve(t, `{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[2,0]],"elements":[[0,1]],"materials":{"m":{"E":1e3,"alpha":1e-3}},
		"sections":{"s":{"A":1}},"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":{"ux":0.4,"uy":0}}],"loads":[{"elements":0,"dT":50}],`+fmt.Sprintf(nonlinear, "")+`}`)
	eps := (2.4*2.4 - 4) / 8
	near(t, "pulled N", r.Elements.N[0][0], 1e3*(eps-0.05)*2.4/2, 1e-8)
}

// A cantilever bent by a moment at its end becomes an arc of radius EI/M: the end turns M·L/EI exactly, and with
// M = 2π·EI/L it closes a circle.
func TestGeometricRollUp(t *testing.T) {
	for _, turns := range []float64{0.5, 1} {
		M := 2 * math.Pi * 1e-4 * 1e4 * turns // EI = 1
		r := solve(t, cantilever(fmt.Sprintf(`[{"nodes":1,"mz":%g}]`, M), `,"increments":20`))
		near(t, "rotation", r.Nodes["rz"][1], 2*math.Pi*turns, 1e-8)
		R := 1 / M
		// the end at (R·sin θ, R·(1 − cos θ)), the chords a little shorter than the arcs
		th := 2 * math.Pi * turns
		ex, ey := R*math.Sin(th), R*(1-math.Cos(th))
		if d := math.Hypot(1+r.Nodes["ux"][1]-ex, r.Nodes["uy"][1]-ey); d > 2e-3 {
			t.Errorf("%g turns: the end is %g from the arc's", turns, d)
		}
		// a constant moment and no axial force along it
		for _, v := range r.Elements.Mz[0] {
			near(t, "Mz", v, M, 1e-6)
		}
		near(t, "reaction", r.Reactions["mz"]["0"], -M, 1e-8)
	}
}

// The elastica of a cantilever under a load at its end that keeps its direction (Mattiasson, 1981): the end's
// deflection v and shortening u for k = P·L²/EI.
func TestGeometricElastica(t *testing.T) {
	for _, c := range []struct{ k, u, v float64 }{{1, 0.05643, 0.30172}, {2, 0.16064, 0.49346}, {10, 0.55500, 0.81061}} {
		r := solve(t, cantilever(fmt.Sprintf(`[{"nodes":1,"fy":%g}]`, -c.k), `,"increments":5`))
		near(t, fmt.Sprintf("k = %g v", c.k), -r.Nodes["uy"][1], c.v, 1e-3)
		near(t, fmt.Sprintf("k = %g u", c.k), -r.Nodes["ux"][1], c.u, 2e-3)
		// the moment at the clamp is the load times its arm now
		near(t, fmt.Sprintf("k = %g M", c.k), r.Reactions["mz"]["0"], c.k*(1-c.u), 2e-3)
		near(t, fmt.Sprintf("k = %g Mz", c.k), r.Elements.Mz[0][0], -c.k*(1-c.u), 2e-3)
	}
}

// Under small loads it is the linear analysis; with a distributed load and a point load in the span too.
func TestGeometricSmall(t *testing.T) {
	loads := `[{"elements":0,"qy":-1e-4},{"elements":0,"atDistance":0.5,"fy":-1e-4},{"nodes":1,"fx":1e-4}]`
	lin := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[1,0]],"elements":[[0,1]],
	"materials":{"m":{"E":1e4}},"sections":{"s":{"A":100,"Iz":1e-4}},"supports":[{"nodes":0,"fix":"fixed"}],"loads":%s,"analysis":{"frameDivisions":40}}`, loads))
	nl := solve(t, cantilever(loads, ""))
	near(t, "uy", nl.Nodes["uy"][1], lin.Nodes["uy"][1], 1e-4)
	// (not ux: the shortening of the bent bar, ~uy²/L, is as large as its stretching here)
	near(t, "N root", nl.Elements.N[0][0], lin.Elements.N[0][0], 1e-3)
	near(t, "Mz root", nl.Elements.Mz[0][0], lin.Elements.Mz[0][0], 1e-4)
	near(t, "Vy root", nl.Elements.Vy[0][0], lin.Elements.Vy[0][0], 1e-4)
	mid := len(lin.Elements.Mz[0]) / 2
	near(t, "Mz mid", nl.Elements.Mz[0][mid], lin.Elements.Mz[0][mid], 1e-3)
	near(t, "uy along", nl.Elements.Uy[0][mid], lin.Elements.Uy[0][mid], 1e-3)
	// a clamped bar heated below its buckling load: N = −EA·α·ΔT, straight
	r := solve(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[1,0]],"elements":[[0,1]],
	"materials":{"m":{"E":1e4,"alpha":1e-5}},"sections":{"s":{"A":1,"Iz":1e-4,"hy":0.05}},"supports":[{"nodes":"all","fix":"fixed"}],
	"loads":[{"elements":0,"dT":10}],`+fmt.Sprintf(nonlinear, "")+`}`)
	near(t, "thermal N", r.Elements.N[0][0], -1e4*1e-5*10, 1e-8)
}

func TestGeometricErrors(t *testing.T) {
	for name, c := range map[string]struct{ model, path string }{
		"modal":     {beam(clamped, `[]`, `,"analysis":{"type":"modal","geometry":"nonlinear"}`), "analysis.geometry"},
		"frame3D":   {`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[1,0,0]],"elements":[[0,1]],"materials":{"m":{"E":1,"G":1}},"sections":{"s":{"A":1,"Iz":1,"Iy":1,"J":1}},"supports":[{"nodes":0,"fix":"fixed"}],"analysis":{"geometry":"nonlinear"}}`, "elements[0]"},
		"no geo":    {beam(clamped, `[]`, `,"analysis":{"increments":3}`), "analysis.increments"},
		"tolerance": {beam(clamped, `[]`, `,"analysis":{"geometry":"nonlinear","tolerance":2}`), "analysis.tolerance"},
	} {
		_, err := ParseJSON([]byte(c.model))
		var v *ValidationError
		if !errors.As(err, &v) {
			t.Errorf("%s: no validation error (%v)", name, err)
			continue
		}
		found := false
		for _, f := range v.Errors {
			found = found || f.Path == c.path
		}
		if !found {
			t.Errorf("%s: no error at %s: %v", name, c.path, err)
		}
	}
	// past the limit load of the bar it stops, with what it reached
	r, err := SolveJSON(context.Background(), []byte(`{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[2,0.5]],"elements":[[0,1]],
		"materials":{"m":{"E":1e3}},"sections":{"s":{"A":1}},"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux"]}],
		"loads":[{"nodes":1,"fy":-20}],`+fmt.Sprintf(nonlinear, "")+`}`), Options{})
	if err != nil {
		t.Fatal(err)
	}
	if r.Convergence.Converged || r.Convergence.Load >= 1 || len(r.Warnings) == 0 {
		t.Errorf("past the limit: %+v %v", r.Convergence, r.Warnings)
	}
}

// The displacements along the bar, at its stations (what the viewer draws), put it on its arc between the nodes too;
// and the viewer takes the analysis.
func TestGeometricViewer(t *testing.T) {
	M := math.Pi // half a turn: an arc of radius 1/π
	f := view(t, cantilever(fmt.Sprintf(`[{"nodes":1,"mz":%g}]`, M), `,"increments":10`), `{"diagrams":["Mz"]}`)
	R := 1 / M
	e := f.Result.Elements
	if len(e.X[0]) < 20 {
		t.Fatalf("%d stations", len(e.X[0]))
	}
	for i, x := range e.X[0] {
		px, py := x+e.Ux[0][i], e.Uy[0][i]
		if d := math.Hypot(px, py-R); math.Abs(d-R) > 2e-3 {
			t.Fatalf("station %g at (%g, %g): %g from the centre of the arc, not %g", x, px, py, d, R)
		}
	}
}
