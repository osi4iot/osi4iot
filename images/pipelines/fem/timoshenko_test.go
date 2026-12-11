package fem

import (
	"fmt"
	"math"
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

// Without shear the matrices are those of Euler–Bernoulli: N/(30L)·[36, 3L, 4L², −L²] and ρAL/420·[156, 22L, 4L², …].
func TestTimoshenkoMatricesEuler(t *testing.T) {
	L := 1.7
	g, mw, _ := timoMatrices(L, 0)
	e := beamGeometric(1, L, 0)
	want := [4][4]float64{{156, 22 * L, 54, -13 * L}, {22 * L, 4 * L * L, 13 * L, -3 * L * L}, {54, 13 * L, 156, -22 * L}, {-13 * L, -3 * L * L, -22 * L, 4 * L * L}}
	for i := range 4 {
		for j := range 4 {
			near(t, "geometric", g[i][j], e[i][j], 1e-12)
			near(t, "mass", mw[i][j], want[i][j]*L/420, 1e-12)
		}
	}
}

// A deep simply supported beam vibrates at the frequencies of Timoshenko's equation (shear and rotary inertia), and
// a deep pinned column buckles at Engesser's load Pe/(1 + Pe/(κGA)); FRAME3D in both planes as FRAME2D.
func TestTimoshenkoDynamicsBuckling(t *testing.T) {
	const L, b, h, E, nu, rho = 3.0, 0.3, 0.6, 2e11, 0.3, 7850.0
	G := E / (2 * (1 + nu))
	A, I, kGA := b*h, b*h*h*h/12, 5.0/6*G*b*h
	model := func(analysis string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[%g,0]],"elements":[[0,1]],
			"materials":{"m":{"E":%g,"nu":%g,"rho":%g}},"sections":{"s":{"shape":{"rect":[%g,%g]}}},
			"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["uy"]}],"loads":[{"nodes":1,"fx":-1}],
			"properties":[{"elements":0,"divisions":24}],"analysis":%s}`, L, E, nu, rho, b, h, analysis)
	}
	r := solve(t, model(`{"type":"modal","modes":4,"shearDeformation":true}`))
	var bending []float64
	for _, md := range r.Modes { // the bending modes: those without axial participation
		if md.EffectiveMass["x"] < 1e-6*rho*A*L {
			bending = append(bending, md.Omega)
		}
	}
	for n := 1; n <= 2; n++ {
		k := float64(n) * math.Pi / L
		// (ρ²I/κG)·λ² − (ρA + ρI·k²·(1 + E/κG))·λ + EI·k⁴ = 0, with κG = kGA/A
		kg := kGA / A
		a2, a1, a0 := rho*rho*I/kg, rho*A+rho*I*k*k*(1+E/kg), E*I*k*k*k*k
		lam := (a1 - math.Sqrt(a1*a1-4*a2*a0)) / (2 * a2)
		near(t, fmt.Sprintf("mode %d", n), bending[n-1], math.Sqrt(lam), 2e-3)
	}
	euler := solve(t, model(`{"type":"modal","modes":1}`))
	if !(euler.Modes[0].Omega > bending[0]*1.05) {
		t.Errorf("Euler %g, Timoshenko %g", euler.Modes[0].Omega, bending[0])
	}
	Pe := math.Pi * math.Pi * E * I / (L * L)
	bk := solve(t, model(`{"type":"buckling","modes":1,"shearDeformation":true}`))
	near(t, "Engesser", bk.Buckling[0].Factor, Pe/(1+Pe/kGA), 1e-3)
	// FRAME3D: the weak plane xz (rect [0.3, 0.6]: Iy the smaller) and xy (rect [0.6, 0.3])
	d3 := func(bz, hy float64) float64 {
		return solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[%g,0,0]],"elements":[[0,1]],
			"materials":{"m":{"E":%g,"nu":%g,"rho":%g}},"sections":{"s":{"shape":{"rect":[%g,%g]}}},
			"supports":[{"nodes":0,"fix":["ux","uy","uz","rx"]},{"nodes":1,"fix":["uy","uz"]}],"loads":[{"nodes":1,"fx":-1}],
			"properties":[{"elements":0,"divisions":24}],"analysis":{"type":"buckling","modes":1,"shearDeformation":true}}`,
			L, E, nu, rho, bz, hy)).Buckling[0].Factor
	}
	near(t, "3D, plane xz", d3(b, h), Pe*b*b/(h*h)/(1+Pe*b*b/(h*h)/kGA), 1e-3)
	near(t, "3D, plane xy", d3(h, b), Pe*b*b/(h*h)/(1+Pe*b*b/(h*h)/kGA), 1e-3)
}
