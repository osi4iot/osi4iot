package fem

import (
	"context"
	"errors"
	"fmt"
	"math"
	"testing"
)

// Crisfield's bar under 5, past its limit load of 2.745 (EA·h³/(3√3·L³)): load steps stop at the limit; the arc
// length follows the path over it, down to the limit of the other side (−2.745) and up again, and ends snapped
// through, below the support. Every point of the path is on the curve EA·(z² − h²)·z/(2·L³) = −λ·P.
func TestArcLengthTrussSnap(t *testing.T) {
	const a, h, ea, P = 2.0, 0.5, 1e3, 5.0
	L := math.Hypot(a, h)
	limit := ea * h * h * h / (3 * math.Sqrt(3) * L * L * L)
	model := func(analysis string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[2,0.5]],"elements":[[0,1]],"materials":{"m":{"E":1e3}},
		"sections":{"s":{"A":1}},"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux"]}],"loads":[{"nodes":1,"fy":%g}],
		"analysis":{"type":"static","geometry":"nonlinear",%s}}`, -P, analysis)
	}
	r := solve(t, model(`"control":"arcLength","increments":10,"monitor":{"node":1,"dof":"uy"}`))
	if !r.Convergence.Converged || r.Convergence.Load != 1 || r.Solver != "arc-length" {
		t.Fatalf("%+v %s %v", r.Convergence, r.Solver, r.Warnings)
	}
	z := root(func(z float64) float64 { return ea*(z*z-h*h)/(2*L*L*L)*z + P }, -3*h, -h/math.Sqrt(3))
	near(t, "snapped uy", r.Nodes["uy"][1], z-h, 1e-8)
	near(t, "reaction", r.Reactions["fy"]["0"], P, 1e-6)
	// the limit: the most load before the path first falls; the least, the other limit
	most, least, falling := 0.0, 0.0, false
	for i, pt := range r.Path {
		z := h + pt.Value
		near(t, fmt.Sprintf("path at %g", pt.Load), ea*(z*z-h*h)/(2*L*L*L)*z, -pt.Load*P, 1e-6)
		if i > 0 && pt.Load < r.Path[i-1].Load {
			falling = true
		}
		if !falling {
			most = math.Max(most, pt.Load)
		}
		least = math.Min(least, pt.Load)
	}
	t.Logf("%d points, %+v", len(r.Path), r.Convergence)
	if most*P < 0.95*limit || most*P > limit || least*P > -0.95*limit || least*P < -limit {
		t.Errorf("the path went from %g to %g, the limits are ±%g", least*P, most*P, limit)
	}
	// with load steps it stops at the limit
	r = solve(t, model(`"increments":10`))
	if r.Convergence.Converged || r.Convergence.Load*P > limit || len(r.Path) == 0 {
		t.Errorf("load steps: %+v, %d points", r.Convergence, len(r.Path))
	}
}

// A shallow arch of two clamped bars with a load at its crown, past its limit load: it snaps through and ends below
// its supports. FRAME2D (co-rotational, additive rotations) and FRAME3D (EICR, rotation matrices) in the same plane
// give the same path.
func TestArcLengthArch(t *testing.T) {
	model := func(typ string) string {
		nodes, load, fix := `[[0,0],[1,0.1],[2,0]]`, `"fy":-200`, `"fixed"`
		if typ == "FRAME3D" {
			nodes, load = `[[0,0,0],[1,0,0.1],[2,0,0]]`, `"fz":-200`
		}
		dof := map[string]string{"FRAME2D": "uy", "FRAME3D": "uz"}[typ]
		return fmt.Sprintf(`{"problem":"structural","elemType":"%s","nodes":%s,"elements":[[0,1],[1,2]],
		"materials":{"m":{"E":2e5,"nu":0.3}},"sections":{"s":{"A":1,"Iz":1e-5,"Iy":1e-5,"J":2e-5,"hy":0.01,"hz":0.01}},
		"supports":[{"nodes":[0,2],"fix":%s}],"loads":[{"nodes":1,%s}],
		"analysis":{"type":"static","geometry":"nonlinear","control":"arcLength","increments":10,"frameDivisions":8,"monitor":{"node":1,"dof":"%s"}}}`,
			typ, nodes, fix, load, dof)
	}
	var crown [2]float64
	var peak [2]float64
	for i, typ := range []string{"FRAME2D", "FRAME3D"} {
		r := solve(t, model(typ))
		if !r.Convergence.Converged {
			t.Fatalf("%s: %+v %v", typ, r.Convergence, r.Warnings)
		}
		peak[i] = limitOf(r.Path)
		crown[i] = r.Path[len(r.Path)-1].Value
		t.Logf("%s: %d points, peak %g, crown %g, %+v", typ, len(r.Path), peak[i], crown[i], r.Convergence)
		if crown[i] > -0.2 || peak[i] >= 1 {
			t.Errorf("%s: did not snap through (crown %g, peak load %g)", typ, crown[i], peak[i])
		}
	}
	near(t, "FRAME3D crown", crown[1], crown[0], 1e-6)
	near(t, "FRAME3D peak", peak[1], peak[0], 1e-6)
}

func TestArcLengthErrors(t *testing.T) {
	for name, c := range map[string]struct{ model, path string }{
		"maxSteps": {beam(clamped, `[]`, `,"analysis":{"geometry":"nonlinear","maxSteps":3}`), "analysis.maxSteps"},
		"control":  {beam(clamped, `[]`, `,"analysis":{"control":"arcLength"}`), "analysis.control"},
		"node":     {beam(clamped, `[]`, `,"analysis":{"geometry":"nonlinear","monitor":{"node":9,"dof":"uy"}}`), "analysis.monitor.node"},
		"dof":      {beam(clamped, `[]`, `,"analysis":{"geometry":"nonlinear","monitor":{"node":1,"dof":"up"}}`), "analysis.monitor.dof"},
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
	// a path cut short by maxSteps says how far it went
	r, err := SolveJSON(context.Background(), []byte(`{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[2,0.5]],"elements":[[0,1]],
		"materials":{"m":{"E":1e3}},"sections":{"s":{"A":1}},"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux"]}],
		"loads":[{"nodes":1,"fy":-20}],"analysis":{"type":"static","geometry":"nonlinear","control":"arcLength","increments":20,"maxSteps":3}}`), Options{})
	if err != nil {
		t.Fatal(err)
	}
	if r.Convergence.Converged || len(r.Warnings) == 0 || len(r.Path) != 3 {
		t.Errorf("a short path: %+v %v %d", r.Convergence, r.Warnings, len(r.Path))
	}
}

// limitOf is the most load of a path before it first falls (1 if it never does).
func limitOf(path []PathPoint) float64 {
	most := 0.0
	for i, pt := range path {
		if i > 0 && pt.Load < path[i-1].Load {
			return most
		}
		most = math.Max(most, pt.Load)
	}
	return most
}
