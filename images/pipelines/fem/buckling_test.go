package fem

import (
	"context"
	"fmt"
	"math"
	"strings"
	"testing"
)

// column is a FRAME2D column along y, of length 1, EI = 1, under a load P at its top (compression positive).
func column(fix, extra string) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,1]],"elements":[[0,1]],
	"materials":{"m":{"E":1e4,"alpha":1e-5}},"sections":{"s":{"A":1,"Iz":1e-4,"hy":0.1}},
	"supports":%s,"loads":[{"nodes":1,"fy":-1}%s],"analysis":{"type":"buckling","modes":3,"frameDivisions":8}}`, fix, extra)
}

// Euler's loads of a column with each pair of ends: π²·EI/(K·L)², K = 2, 1, 0.6992, 0.5.
func TestBucklingEuler(t *testing.T) {
	cases := []struct {
		name, fix string
		k         float64
	}{
		{"cantilever", `[{"nodes":0,"fix":"fixed"}]`, 2},
		{"pinned", `[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux"]}]`, 1},
		{"fixed-pinned", `[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":["ux"]}]`, 0.69915566},
		{"fixed-fixed", `[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":["ux","rz"]}]`, 0.5},
	}
	for _, c := range cases {
		r := solve(t, column(c.fix, ""))
		want := math.Pi * math.Pi / (c.k * c.k)
		t.Logf("%s: %.6g (%.6g), %v", c.name, r.Buckling[0].Factor, want, r.Warnings)
		near(t, c.name, r.Buckling[0].Factor, want, 1e-3) // eight divisions
		near(t, c.name+" summary", *r.Summary.CriticalFactor, r.Buckling[0].Factor, 1e-12)
		if len(r.Buckling) != 3 || r.Buckling[1].Factor <= r.Buckling[0].Factor {
			t.Errorf("%s: %d factors %v", c.name, len(r.Buckling), r.Buckling)
		}
	}
	// the pinned one: its second load is four times the first, and its first shape a half sine
	r := solve(t, column(cases[1].fix, ""))
	near(t, "second", r.Buckling[1].Factor, 4*math.Pi*math.Pi, 1e-3)
	shape := r.Buckling[0].Shape["ux"]
	if big := math.Abs(shape[1]); big > 1e-9 {
		t.Errorf("the top moves %g", big)
	}
	// FRAME3D, about its weaker axis
	r3 := solve(t, `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,1]],"elements":[[0,1]],
	"materials":{"m":{"E":1e4,"nu":0.3}},"sections":{"s":{"A":1,"Iy":1e-4,"Iz":3e-4,"J":1e-3}},
	"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fz":-1}],"analysis":{"type":"buckling","modes":2,"frameDivisions":8}}`)
	t.Logf("3D: %v", []float64{r3.Buckling[0].Factor, r3.Buckling[1].Factor})
	near(t, "3D weak", r3.Buckling[0].Factor, math.Pi*math.Pi/4, 1e-4)
	near(t, "3D strong", r3.Buckling[1].Factor, 3*math.Pi*math.Pi/4, 1e-4)
}

// A bar clamped at both ends and heated buckles at ΔT = 4π²·EI/(EA·α·L²); fixed loads are not multiplied: with half
// of Euler's load fixed, the factor of the rest is the other half.
func TestBucklingThermalAndFixed(t *testing.T) {
	r := solve(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[1,0]],"elements":[[0,1]],
	"materials":{"m":{"E":1e4,"alpha":1e-5}},"sections":{"s":{"A":1,"Iz":1e-4,"hy":0.1}},
	"supports":[{"nodes":"all","fix":"fixed"}],"loads":[{"elements":0,"dT":10}],"analysis":{"type":"buckling","frameDivisions":8}}`)
	near(t, "thermal", r.Buckling[0].Factor*10, 4*math.Pi*math.Pi*1e-4/1e-5, 1e-3)
	pinned := `[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux"]}]`
	half := math.Pi * math.Pi / 2
	r = solve(t, column(pinned, fmt.Sprintf(`,{"nodes":1,"fy":%g,"fixed":true}`, -half)))
	near(t, "fixed", r.Buckling[0].Factor, half, 1e-4)
	// the weight fixed under a load at the top of a cantilever: P + 0.3·q·L ≈ π²·EI/(4L²) (Timoshenko and Gere, §2.13)
	weight := strings.Replace(column(`[{"nodes":0,"fix":"fixed"}]`, `,{"gravity":[0,-1],"fixed":true}`), `"alpha":1e-5`, `"alpha":1e-5,"rho":1`, 1)
	r = solve(t, weight)
	near(t, "weight", r.Buckling[0].Factor, math.Pi*math.Pi/4-0.3, 5e-3)
}

// A square plate simply supported on its four sides and pressed on two of them buckles at Nx = 4·π²·D/b².
func TestBucklingPlate(t *testing.T) {
	const n, E, nu, th = 12, 1e4, 0.3, 0.01
	g := grid(n, n, false, func(u, v float64) vec3 { return vec3{u, v, 0} })
	var edges, left, right []int
	for i, q := range g.nodes {
		if q[0] < 1e-9 || q[0] > 1-1e-9 || q[1] < 1e-9 || q[1] > 1-1e-9 {
			edges = append(edges, i)
		}
		if q[0] < 1e-9 {
			left = append(left, i)
		} else if q[0] > 1-1e-9 {
			right = append(right, i)
		}
	}
	r := solve(t, g.model(E, nu, th, fmt.Sprintf(`"supports":[{"nodes":%s,"fix":["uz"]},{"nodes":%s,"fix":["ux"]},{"nodes":%d,"fix":["uy"]}],
		"loads":[{"boundary":%s,"qx":-1}],"analysis":{"type":"buckling","modes":2}`, js(edges), js(left), left[0], js(right))))
	D := E * th * th * th / (12 * (1 - nu*nu))
	want := 4 * math.Pi * math.Pi * D
	t.Logf("plate: %.5g (%.5g), second %.5g", r.Buckling[0].Factor, want, r.Buckling[1].Factor)
	near(t, "plate", r.Buckling[0].Factor, want, 3e-2)
}

// A narrow rectangular cantilever bent by a load at its tip, at the centroid, turns sideways (lateral-torsional
// buckling) at P = 4.013·√(EIz·GJ)/L² (Timoshenko and Gere).
func TestBucklingLateralTorsional(t *testing.T) {
	const E, G, Iy, Iz, J = 1e4, 4e3, 1e-5, 1e-2, 4e-5 // the default orientation: fz bends about z (strong), y is weak
	r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[1,0,0]],"elements":[[0,1]],
	"materials":{"m":{"E":%g,"G":%g}},"sections":{"s":{"A":0.1,"Iy":%g,"Iz":%g,"J":%g}},
	"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fz":-1}],"analysis":{"type":"buckling","modes":1,"frameDivisions":16}}`, E, G, Iy, Iz, J))
	want := 4.013 * math.Sqrt(E*Iy*G*J)
	t.Logf("lateral-torsional: %.5g (%.5g)", r.Buckling[0].Factor, want)
	near(t, "lateral-torsional", r.Buckling[0].Factor, want, 2e-2)
}

// A simply supported beam (forks at its ends) under equal and opposite end moments turns sideways at
// M = π·√(EI·GJ)/L, I the weak inertia: about each axis, and with the moments both ways.
func TestBucklingUniformMoment(t *testing.T) {
	const E, G, J, strong, weak = 1e4, 4e3, 4e-5, 1e-2, 1e-5
	want := math.Pi * math.Sqrt(E*weak*G*J)
	for _, c := range []struct {
		name, key string
		iy, iz, m float64
	}{{"about z", "mz", weak, strong, 1}, {"about y", "my", strong, weak, 1}, {"about z reversed", "mz", weak, strong, -1}} {
		r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[1,0,0]],"elements":[[0,1]],
		"materials":{"m":{"E":%g,"G":%g}},"sections":{"s":{"A":0.1,"Iy":%g,"Iz":%g,"J":%g}},"properties":[{"elements":0,"orientation":[0,1,0]}],
		"supports":[{"nodes":0,"fix":["ux","uy","uz","rx"]},{"nodes":1,"fix":["uy","uz","rx"]}],
		"loads":[{"nodes":0,"%s":%g},{"nodes":1,"%s":%g}],"analysis":{"type":"buckling","modes":1,"frameDivisions":16}}`,
			E, G, c.iy, c.iz, J, c.key, c.m, c.key, -c.m))
		t.Logf("%s: %.5g (%.5g)", c.name, r.Buckling[0].Factor, want)
		near(t, c.name, r.Buckling[0].Factor, want, 1e-2)
	}
}

// A slender strip of QU09 in plane stress, clamped at its foot and pressed at its top, buckles at Euler's load of the
// cantilever (shear makes it a little smaller: 1 − 1.2·P/(G·A) ~ 0.04 %).
func TestBucklingContinuum(t *testing.T) {
	const nx, ny, L, h, E = 2, 40, 1.0, 0.05, 1e4
	cols, rows := 2*nx+1, 2*ny+1
	at := func(i, j int) int { return j*cols + i }
	var nodes, elems [][]float64
	for j := range rows {
		for i := range cols {
			nodes = append(nodes, []float64{h * float64(i) / float64(cols-1), L * float64(j) / float64(rows-1)})
		}
	}
	for ej := range ny {
		for ei := range nx {
			i, j := 2*ei, 2*ej
			elems = append(elems, []float64{float64(at(i, j)), float64(at(i+2, j)), float64(at(i+2, j+2)), float64(at(i, j+2)),
				float64(at(i+1, j)), float64(at(i+2, j+1)), float64(at(i+1, j+2)), float64(at(i, j+1)), float64(at(i+1, j+1))})
		}
	}
	var foot, top []int
	for i := range cols {
		foot, top = append(foot, at(i, 0)), append(top, at(i, rows-1))
	}
	r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"QU09","planeType":"planeStress","sections":{"s":{"t":1}},"nodes":%s,"elements":%s,
	"materials":{"m":{"E":%g,"nu":0}},"supports":[{"nodes":%s,"fix":"fixed"}],"loads":[{"nodes":%d,"fy":-1}],
	"analysis":{"type":"buckling","modes":2}}`, js(nodes), js(elems), E, js(foot), top[nx]))
	want := math.Pi * math.Pi * E * h * h * h / 12 / (4 * L * L)
	t.Logf("continuum: %.5g (%.5g)", r.Buckling[0].Factor, want)
	near(t, "continuum", r.Buckling[0].Factor, want, 5e-3)
}

func TestBucklingErrors(t *testing.T) {
	base := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,1]],"elements":[[0,1]],
	"materials":{"m":{"E":1e4}},"sections":{"s":{"A":1,"Iz":1e-4}},"supports":[{"nodes":0,"fix":"fixed"}],%s}`
	for _, c := range []struct{ body, want string }{
		{`"loads":[{"nodes":1,"fy":-1,"fixed":true}],"analysis":{"type":"static"}`, "applies to the buckling analysis"},
		{`"loads":[{"nodes":1,"fy":-1,"fixed":true}],"analysis":{"type":"buckling"}`, "every load is fixed"},
		{`"loads":[{"nodes":1,"fy":-1,"fixed":true},{"nodes":1,"fy":-100}],"analysis":{"type":"buckling"}`, ""},
		{`"loads":[{"nodes":1,"fy":-10,"fixed":true},{"nodes":1,"fy":-1}],"analysis":{"type":"buckling"}`, "fixed loads alone buckle"},
		{`"loads":[{"nodes":1,"fx":1}],"analysis":{"type":"buckling"}`, ""},
		{`"analysis":{"type":"buckling"}`, "stress nothing"},
		{`"loads":[{"nodes":1,"fy":-1}],"analysis":{"type":"buckling","geometry":"nonlinear"}`, "nonlinear applies"},
	} {
		_, err := SolveJSON(context.Background(), fmt.Appendf(nil, base, c.body), Options{})
		switch {
		case c.want == "" && err != nil:
			t.Errorf("%s: %v", c.body, err)
		case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
			t.Errorf("%s: %v, want %q", c.body, err, c.want)
		}
	}
	// pulled: the loads put nothing in compression
	_, err := SolveJSON(context.Background(), fmt.Appendf(nil, base, `"loads":[{"nodes":1,"fy":1}],"analysis":{"type":"buckling"}`), Options{})
	if err == nil || !strings.Contains(err.Error(), "no buckling factor") {
		t.Errorf("pulled: %v", err)
	}
}

// The viewer shows the buckling shapes as it shows the modes, and animates one every two seconds.
func TestBucklingViewer(t *testing.T) {
	model := column(`[{"nodes":0,"fix":"fixed"}]`, "")
	f := view(t, model, `{"animation":{"mode":1,"frames":20}}`)
	a := f.Results.Metadata.Animation
	if a == nil || a.Kind != "mode" || a.Mode != 1 || len(a.Frames) != 21 {
		t.Fatalf("animation %+v", a)
	}
	// it does not vibrate: no frequency, its critical factor, and grows and shrinks every two seconds
	near(t, "frequency", a.Frequency, 0, 0)
	near(t, "factor", a.Factor, f.Result.Buckling[0].Factor, 1e-5*a.Factor)
	near(t, "period", a.Times[20], 2, 1e-12)
	ux := f.Results.MeshResults[0].ResultFields["Disp_X"].DefaultModalValues
	if len(ux) != 3 || ux[0] == 0 || ux[1] != 0 {
		t.Errorf("modal values %v", ux)
	}
	near(t, "quarter", a.Frames[5][0], ux[0], 1e-6)
	if len(f.Result.Buckling) != 3 {
		t.Errorf("%d shapes", len(f.Result.Buckling))
	}
}

// Follower loads are taken as dead, with a warning.
func TestBucklingFollowerAsDead(t *testing.T) {
	fix := `[{"nodes":0,"fix":"fixed"}]`
	dead := solve(t, column(fix, ""))
	r := solve(t, strings.Replace(column(fix, ""), `"fy":-1}`, `"fy":-1,"follower":true}`, 1))
	near(t, "follower", r.Buckling[0].Factor, dead.Buckling[0].Factor, 1e-12)
	if len(r.Warnings) != 1 || !strings.Contains(r.Warnings[0], "as dead") {
		t.Errorf("warnings %v", r.Warnings)
	}
}
