package fem

import (
	"fmt"
	"strings"
	"testing"
)

// a deep cantilever of FRAME2D along x, 2 m, E 2e11, G 8e10, A 0.02, Iz 1e-4, Avy 0.015, clamped at 0
func deepBeam(supports, loads, extra string) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[2,0]],"elements":[[0,1]],
		"materials":{"m":{"E":2e11,"G":8e10,"rho":7850}},"sections":{"s":{"A":0.02,"Iz":1e-4,"Avy":0.015}},
		"supports":%s,"loads":%s%s}`, supports, loads, extra)
}

const (
	tE, tG, tI, tAv, tL = 2e11, 8e10, 1e-4, 0.015, 2.0
)

// Exact deflections of the Timoshenko beam: a tip load, a uniform load on a cantilever, a simply supported and a
// clamped beam; the tip rotation is that of the bending alone; a linear load on a clamped beam the same with one
// element as with twenty (its nodal equivalents are its fixed-end forces).
func TestTimoshenkoBeams(t *testing.T) {
	P, q := 1e5, 5e4
	fixed := `[{"nodes":0,"fix":"fixed"}]`
	r := solve(t, deepBeam(fixed, fmt.Sprintf(`[{"nodes":1,"fy":%g}]`, P), ""))
	near(t, "tip load", r.Nodes["uy"][1], P*tL*tL*tL/(3*tE*tI)+P*tL/(tG*tAv), 1e-9)
	near(t, "tip rotation", r.Nodes["rz"][1], P*tL*tL/(2*tE*tI), 1e-9)
	near(t, "along it", r.Elements.Uy[0][len(r.Elements.Uy[0])/2], P*(tL/2)*(tL/2)*(3*tL-tL/2)/(6*tE*tI)+P*tL/2/(tG*tAv), 1e-9)
	r = solve(t, deepBeam(fixed, fmt.Sprintf(`[{"elements":0,"qy":%g}]`, q), ""))
	near(t, "uniform cantilever", r.Nodes["uy"][1], q*tL*tL*tL*tL/(8*tE*tI)+q*tL*tL/(2*tG*tAv), 1e-9)
	middle := func(r *Result) float64 { return r.Elements.Uy[0][len(r.Elements.Uy[0])/2] }
	r = solve(t, deepBeam(`[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["uy"]}]`, fmt.Sprintf(`[{"elements":0,"qy":%g}]`, q), ""))
	near(t, "simply supported", middle(r), 5*q*tL*tL*tL*tL/(384*tE*tI)+q*tL*tL/(8*tG*tAv), 1e-9)
	clamped := `[{"nodes":[0,1],"fix":"fixed"}]`
	r = solve(t, deepBeam(clamped, fmt.Sprintf(`[{"elements":0,"qy":%g}]`, q), ""))
	near(t, "clamped", middle(r), q*tL*tL*tL*tL/(384*tE*tI)+q*tL*tL/(8*tG*tAv), 1e-9)
	near(t, "clamped end moment", -r.Reactions["mz"]["0"], q*tL*tL/12, 1e-9)
	linear := fmt.Sprintf(`[{"elements":0,"qy":[%g,0]}]`, q)
	one := solve(t, deepBeam(clamped, linear, `,"properties":[{"elements":0,"divisions":1}]`))
	many := solve(t, deepBeam(clamped, linear, `,"properties":[{"elements":0,"divisions":20}]`))
	near(t, "linear load, end moment", one.Reactions["mz"]["0"], many.Reactions["mz"]["0"], 1e-9)
	near(t, "linear load, far reaction", one.Reactions["fy"]["1"], many.Reactions["fy"]["1"], 1e-9)
	near(t, "linear load, middle", middle(one), middle(many), 1e-9)
	moment := `[{"elements":0,"mz":[3000,-1000]}]` // a distributed moment, linear along it
	one = solve(t, deepBeam(clamped, moment, `,"properties":[{"elements":0,"divisions":1}]`))
	many = solve(t, deepBeam(clamped, moment, `,"properties":[{"elements":0,"divisions":20}]`))
	near(t, "distributed moment", one.Reactions["mz"]["0"], many.Reactions["mz"]["0"], 1e-9)
	near(t, "distributed moment, middle", middle(one), middle(many), 1e-9)
	// Euler–Bernoulli without Avy: less
	euler := solve(t, strings.Replace(deepBeam(fixed, fmt.Sprintf(`[{"nodes":1,"fy":%g}]`, P), ""), `,"Avy":0.015`, "", 1))
	near(t, "Euler", euler.Nodes["uy"][1], P*tL*tL*tL/(3*tE*tI), 1e-9)
}

// FRAME3D in both planes; the shear areas of a shape with analysis.shearDeformation; geometry nonlinear and the
// energy-conserving dynamics take it; the frequencies come down.
func TestTimoshenko3D(t *testing.T) {
	P := 1e5
	model := func(extra, analysis string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[2,0,0]],"elements":[[0,1]],
			"materials":{"m":{"E":2e11,"G":8e10,"rho":7850}},"sections":{"s":{"shape":{"rect":[0.1,0.3]}%s}},
			"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fy":%g,"fz":%g}],"analysis":%s}`, extra, P, P/2, analysis)
	}
	b, h := 0.1, 0.3
	iz, iy, av := b*h*h*h/12, h*b*b*b/12, 5*b*h/6
	r := solve(t, model("", `{"type":"static","shearDeformation":true}`))
	// (the local y of a bar along x is the global z: global y bends about local y)
	near(t, "uy", r.Nodes["uy"][1], P*tL*tL*tL/(3*tE*iy)+P*tL/(tG*av), 1e-9)
	near(t, "uz", r.Nodes["uz"][1], P/2*tL*tL*tL/(3*tE*iz)+P/2*tL/(tG*av), 1e-9)
	given := solve(t, model(`,"Avy":0.01`, `{"type":"static"}`))
	near(t, "Avy given", given.Nodes["uz"][1], P/2*tL*tL*tL/(3*tE*iz)+P/2*tL/(tG*0.01), 1e-9)
	near(t, "Avz from the shape", given.Nodes["uy"][1], P*tL*tL*tL/(3*tE*iy)+P*tL/(tG*av), 1e-9)
	nl := solve(t, strings.Replace(model("", `{"type":"static","shearDeformation":true,"geometry":"nonlinear"}`), `"fy":100000,"fz":50000`, `"fy":100,"fz":50`, 1))
	near(t, "3D nonlinear", nl.Nodes["uy"][1]*1000, r.Nodes["uy"][1], 1e-4)
	// FRAME2D co-rotational
	small := `[{"nodes":1,"fy":100}]`
	lin := solve(t, deepBeam(`[{"nodes":0,"fix":"fixed"}]`, small, ""))
	nl2 := solve(t, deepBeam(`[{"nodes":0,"fix":"fixed"}]`, small, `,"analysis":{"type":"static","geometry":"nonlinear"}`))
	near(t, "2D nonlinear", nl2.Nodes["uy"][1], lin.Nodes["uy"][1], 1e-5)
	// modes: lower with shear
	fm := func(shear string) float64 {
		return solve(t, model("", `{"type":"modal","modes":1`+shear+`}`)).Modes[0].F
	}
	if a, b := fm(`,"shearDeformation":true`), fm(""); !(a < b) {
		t.Errorf("frequency with shear %g, without %g", a, b)
	}
}

func TestTimoshenkoErrors(t *testing.T) {
	for _, c := range []struct{ model, want string }{
		{strings.Replace(deepBeam(`[{"nodes":0,"fix":"fixed"}]`, `[]`, `,"analysis":{"type":"static","shearDeformation":true}`), `,"Avy":0.015`, "", 1), "needs the shear area Avy"},
		{deepBeam(`[{"nodes":0,"fix":"fixed"}]`, `[]`, `,"analysis":{"type":"static","shearDeformation":1}`), "true or false"},
		{strings.Replace(deepBeam(`[{"nodes":0,"fix":"fixed"}]`, `[]`, ""), `"Avy":0.015`, `"Avy":-1`, 1), "greater than 0"},
	} {
		_, err := ParseJSON([]byte(c.model))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
}
