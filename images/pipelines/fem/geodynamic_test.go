package fem

import (
	"errors"
	"fmt"
	"math"
	"testing"
)

// halfPeriod is the instant of the extreme of a history (its first minimum after the start), by a parabola through
// the three steps around it.
func halfPeriod(t *testing.T, r *Result, series int) float64 {
	t.Helper()
	v := r.History[series].Values
	for i := 2; i+1 < len(v); i++ {
		a, b, c := v[i-1][0], v[i][0], v[i+1][0]
		if b <= a && b <= c && r.Time[i] > 0.1 {
			dt := r.Time[i] - r.Time[i-1]
			return r.Time[i] + dt*(a-c)/(2*(a-2*b+c))
		}
	}
	t.Fatal("the history has no minimum")
	return 0
}

// Released from the horizontal, a pendulum swings to the other side in 2·√(L/g)·K(sin 45°): a stiff truss with a mass
// at its end, and a stiff bar of FRAME2D and of FRAME3D (a rod pivoted at its end: 2·√(2L/3g)·K), whose axial
// stiffness is a million times what its mass resists in a step. The energy is kept to the tolerance of Newton.
func TestGeoDynamicPendulum(t *testing.T) {
	const g, kk = 9.81, 1.8540746773013719 // K(1/√2)
	truss := solve(t, `{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[1,0]],"elements":[[0,1]],"materials":{"m":{"E":1e10}},
	"sections":{"s":{"A":1e-2}},"supports":[{"nodes":0,"fix":"pinned"}],"masses":[{"nodes":1,"m":1}],"loads":[{"nodes":1,"fy":-9.81}],
	"analysis":{"type":"transient","geometry":"nonlinear","dt":0.002,"steps":700},"output":{"history":[{"nodes":1,"fields":["ux"]}]}}`)
	near(t, "truss", halfPeriod(t, truss, 0), 2*math.Sqrt(1/g)*kk, 1e-3)
	rod := func(typ string) *Result {
		nodes, load, dof, fix := `[[0,0],[0.25,0],[0.5,0],[0.75,0],[1,0]]`, `{"gravity":[0,-9.81]}`, "uy", `"pinned"`
		if typ == "FRAME3D" {
			nodes, load, fix = `[[0,0,0],[0.25,0,0],[0.5,0,0],[0.75,0,0],[1,0,0]]`, `{"gravity":[0,0,-9.81]}`, `["ux","uy","uz","rx","rz"]`
		}
		return solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"%s","nodes":%s,"elements":[[0,1],[1,2],[2,3],[3,4]],
		"materials":{"m":{"E":1e12,"nu":0.3,"rho":1000}},"sections":{"s":{"A":1e-2,"Iz":1e-7,"Iy":1e-7,"J":2e-7}},
		"supports":[{"nodes":0,"fix":%s}],"loads":[%s],
		"analysis":{"type":"transient","geometry":"nonlinear","dt":0.002,"steps":600},"output":{"history":[{"nodes":4,"fields":["ux","%s"]}]}}`,
			typ, nodes, fix, load, dof))
	}
	for _, typ := range []string{"FRAME2D", "FRAME3D"} {
		r := rod(typ)
		near(t, typ, halfPeriod(t, r, 0), 2*math.Sqrt(2/(3*g))*kk, 1e-3)
		if r.Energy.Balance > 1e-7 {
			t.Errorf("%s: energy balance %g", typ, r.Energy.Balance)
		}
	}
	if truss.Energy.Balance > 1e-7 {
		t.Errorf("truss: energy balance %g", truss.Energy.Balance)
	}
}

// Under small loads the scheme is the trapezoidal rule of the linear transient (Newmark with γ = ½, β = ¼), with
// Rayleigh's damping too: the histories are those of the linear analysis.
func TestGeoDynamicLinear(t *testing.T) {
	models := map[string]string{
		"FRAME2D": `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[2,0]],"elements":[[0,1]],"materials":{"m":{"E":2e8,"rho":7800}},
		"sections":{"s":{"A":0.01,"Iz":1e-5}},"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fy":-0.01,"function":"f"}],
		"output":{"history":[{"nodes":1,"fields":["uy"]}]},%s}`,
		"FRAME3D": `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[2,0,0]],"elements":[[0,1]],"materials":{"m":{"E":2e8,"nu":0.3,"rho":7800}},
		"sections":{"s":{"A":0.01,"Iz":1e-5,"Iy":2e-5,"J":1e-5}},"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fy":-1,"fz":0.5,"mx":0.2,"function":"f"}],
		"output":{"history":[{"nodes":1,"fields":["uy","uz","rx"]}]},%s}`,
		"SHELL3D": `{"problem":"structural","elemType":"SHELL3D","nodes":[[0,0,0],[0.5,0,0],[1,0,0],[0,0.5,0],[0.5,0.5,0],[1,0.5,0],[0,1,0],[0.5,1,0],[1,1,0]],
		"elements":[[0,1,4],[0,4,3],[1,2,5],[1,5,4],[3,4,7],[3,7,6],[4,5,8],[4,8,7]],"sets":{"left":[0,3,6],"right":[2,5,8]},
		"materials":{"m":{"E":2e8,"nu":0.3,"rho":7800}},"sections":{"s":{"t":0.01}},"supports":[{"nodes":"left","fix":"fixed"}],
		"loads":[{"nodes":"right","fz":-0.1,"function":"f"}],"output":{"history":[{"nodes":"right","fields":["uz"]}]},%s}`,
		"QU08": `{"problem":"structural","mesh":{"rect":{"lx":2,"ly":0.2,"nx":4,"ny":1,"elemType":"QU08"}},"materials":{"m":{"E":2e8,"nu":0.3,"rho":7800}},
		"sections":{"s":{"t":0.1}},"supports":[{"nodes":"left","fix":"pinned"}],"loads":[{"nodes":"tr","fy":-0.01,"function":"f"}],
		"output":{"history":[{"nodes":"tr","fields":["uy"]}]},%s}`,
		"TETRA4": `{"problem":"structural","elemType":"TETRA4","nodes":%s,"elements":%s,"materials":{"m":{"E":2e8,"nu":0.3,"rho":7800}},
		"supports":[{"nodes":%s,"fix":"pinned"}],"loads":[{"nodes":%d,"fy":-0.01,"function":"f"}],"output":{"history":[{"nodes":%d,"fields":["uy"]}]},%%s}`,
		"TRUSS2D": `{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[1,0],[0,1]],"elements":[[0,1],[1,2]],"materials":{"m":{"E":2e8,"rho":7800}},
		"sections":{"s":{"A":0.01}},"supports":[{"nodes":[0,2],"fix":"pinned"}],"loads":[{"nodes":1,"fx":0.01,"fy":-0.02,"function":"f"}],
		"output":{"history":[{"nodes":1,"fields":["ux","uy"]}]},%s}`,
	}
	nodes, elems, at := tetraBox(2, 0.4, 0.4, 4, 1, 1)
	var left []int
	for k := 0; k <= 1; k++ {
		for j := 0; j <= 1; j++ {
			left = append(left, at(0, j, k))
		}
	}
	models["TETRA4"] = fmt.Sprintf(models["TETRA4"], coords3(nodes), js(elems), js(left), at(4, 1, 1), at(4, 1, 1))
	tol := map[string]float64{"FRAME3D": 1e-4, "SHELL3D": 1e-4}
	for name, text := range models {
		an := `"functions":{"f":{"type":"step"}},"analysis":{"type":"transient","dt":0.001,"steps":200,"damping":{"rayleigh":{"alpha":0.5,"beta":1e-4}}%s}`
		lin := solve(t, fmt.Sprintf(text, fmt.Sprintf(an, "")))
		nl := solve(t, fmt.Sprintf(text, fmt.Sprintf(an, `,"geometry":"nonlinear","tolerance":1e-10`)))
		if !nl.Convergence.Converged || nl.Solver != "energy-conserving" {
			t.Fatalf("%s: %+v %s %v", name, nl.Convergence, nl.Solver, nl.Warnings)
		}
		worst, big := 0.0, 0.0
		for k, h := range lin.History {
			for i, row := range h.Values {
				for j, v := range row {
					worst = math.Max(worst, math.Abs(nl.History[k].Values[i][j]-v))
					big = math.Max(big, math.Abs(v))
				}
			}
		}
		limit := tol[name]
		if limit == 0 {
			limit = 1e-6
		}
		if worst > limit*big {
			t.Errorf("%s: the histories differ by %g of %g", name, worst, big)
		}
		e := nl.Energy
		if last := len(e.Dissipated) - 1; e.Dissipated[last] <= 0 || e.Balance > 1e-6 {
			t.Errorf("%s: dissipated %g, balance %g", name, e.Dissipated[last], e.Balance)
		}
	}
}

// Large motions, without damping: an L of FRAME3D whose end is thrown out of its plane, a strip of SHELL3D flapping,
// a strip of QU04 and a bar of TETRA4: the energy stays as it began.
func TestGeoDynamicEnergy(t *testing.T) {
	nodes, elems, at := tetraBox(1, 0.1, 0.1, 6, 1, 1)
	var left, right []int
	for k := 0; k <= 1; k++ {
		for j := 0; j <= 1; j++ {
			left, right = append(left, at(0, j, k)), append(right, at(6, j, k))
		}
	}
	models := map[string]string{
		"FRAME3D": `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[1,0,0],[1,1,0]],"elements":[[0,1],[1,2]],"materials":{"m":{"E":2e6,"nu":0.3,"rho":100}},
		"sections":{"s":{"A":0.01,"Iz":1e-5,"Iy":2e-5,"J":1e-5}},"supports":[{"nodes":0,"fix":"fixed"}],"initial":[{"nodes":2,"v":{"uz":5,"ux":3}}],
		"output":{"history":[{"nodes":2,"fields":["uz"]}]},"analysis":{"type":"transient","geometry":"nonlinear","dt":0.005,"steps":300,"frameDivisions":4}}`,
		"SHELL3D": `{"problem":"structural","elemType":"SHELL3D","nodes":[[0,0,0],[0.5,0,0],[1,0,0],[0,0.2,0],[0.5,0.2,0],[1,0.2,0]],
		"elements":[[0,1,4],[0,4,3],[1,2,5],[1,5,4]],"materials":{"m":{"E":2e6,"nu":0.3,"rho":100}},
		"sections":{"s":{"t":0.01}},"supports":[{"nodes":[0,3],"fix":"fixed"}],"initial":[{"nodes":[2,5],"v":{"uz":3}}],
		"output":{"history":[{"nodes":[2],"fields":["uz"]}]},"analysis":{"type":"transient","geometry":"nonlinear","dt":0.002,"steps":300}}`,
		"QU04": `{"problem":"structural","mesh":{"rect":{"lx":1,"ly":0.05,"nx":10,"ny":1,"elemType":"QU04"}},"materials":{"m":{"E":2e5,"nu":0.3,"rho":100}},
		"sections":{"s":{"t":0.1}},"supports":[{"nodes":"left","fix":"pinned"}],"initial":[{"nodes":"right","v":{"uy":4}}],
		"output":{"history":[{"nodes":"tr","fields":["uy"]}]},"analysis":{"type":"transient","geometry":"nonlinear","dt":0.002,"steps":300}}`,
		"TETRA4": fmt.Sprintf(`{"problem":"structural","elemType":"TETRA4","nodes":%s,"elements":%s,"materials":{"m":{"E":2e5,"nu":0.3,"rho":100}},
		"supports":[{"nodes":%s,"fix":"pinned"}],"initial":[{"nodes":%s,"v":{"uz":6}}],"output":{"history":[{"nodes":%d,"fields":["uz"]}]},
		"analysis":{"type":"transient","geometry":"nonlinear","dt":0.002,"steps":200}}`, coords3(nodes), js(elems), js(left), js(right), right[0]),
	}
	for name, text := range models {
		r := solve(t, text)
		big := 0.0
		for _, row := range r.History[0].Values {
			big = math.Max(big, math.Abs(row[0]))
		}
		t.Logf("%s: %+v, balance %g, largest %g", name, r.Convergence, r.Energy.Balance, big)
		if !r.Convergence.Converged || r.Energy.Balance > 1e-7 {
			t.Errorf("%s: %+v, balance %g", name, r.Convergence, r.Energy.Balance)
		}
		if big < 0.1 {
			t.Errorf("%s: it hardly moved (%g)", name, big)
		}
	}
}

// The fields at some instants (with velocities and accelerations), the animation of the viewer, and the start from
// the static equilibrium: a cantilever left at rest under its load stays there.
func TestGeoDynamicOutputs(t *testing.T) {
	model := func(initial string) string {
		return `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[2,0]],"elements":[[0,1]],"materials":{"m":{"E":2e5,"rho":100}},
		"sections":{"s":{"A":0.01,"Iz":1e-5,"hy":0.1}},"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fy":-1}],
		"output":{"history":[{"nodes":1,"fields":["uy","vy"]},{"elements":0,"fields":["Mz"]}],"fields":[0.1,0.2]},
		"analysis":{"type":"transient","geometry":"nonlinear","dt":0.01,"steps":20,"frameDivisions":4` + initial + `}}`
	}
	r := solve(t, model(`,"initial":"static"`))
	for _, row := range r.History[0].Values {
		near(t, "uy at rest", row[0], r.History[0].Values[0][0], 1e-7)
	}
	if r.History[0].Values[0][0] > -0.1 {
		t.Errorf("the static deflection is %g", r.History[0].Values[0][0])
	}
	near(t, "Mz at the support", r.History[2].Values[5][0], -1*(2+r.Snapshots[0].Nodes["ux"][1]), 1e-6)
	if len(r.Snapshots) != 2 || r.Snapshots[1].Nodes["vy"] == nil {
		t.Fatalf("snapshots: %d", len(r.Snapshots))
	}
	near(t, "reaction", r.Snapshots[1].Reactions["fy"]["0"], 1, 1e-6)
	f := view(t, model(""), `{"animation":{"frames":5}}`)
	if a := f.Results.Metadata.Animation; a == nil || len(a.Frames) != 5 {
		t.Errorf("animation: %+v", a)
	}
}

func TestGeoDynamicErrors(t *testing.T) {
	base := func(extra, loads, supports string) string {
		return `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[2,0]],"elements":[[0,1]],"materials":{"m":{"E":2e5,"rho":100,"alpha":1e-5}},
		"sections":{"s":{"A":0.01,"Iz":1e-5,"hy":0.1}},"supports":` + supports + `,"loads":` + loads + `,
		"analysis":{"type":"transient","geometry":"nonlinear","dt":0.01,"steps":20` + extra + `}}`
	}
	fixed := `[{"nodes":0,"fix":"fixed"}]`
	for name, c := range map[string]struct{ model, path string }{
		"modal":      {base(`,"method":"modal","modes":2`, `[]`, fixed), "analysis.method"},
		"newmark":    {base(`,"newmark":{"gamma":0.6,"beta":0.3}`, `[]`, fixed), "analysis.newmark"},
		"control":    {base(`,"control":"arcLength"`, `[]`, fixed), "analysis.control"},
		"dT":         {base(``, `[{"elements":0,"dT":10}]`, fixed), "loads"},
		"prescribed": {base(``, `[]`, `[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":{"uy":0.1}}]`), "supports"},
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
}
