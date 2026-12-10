package fem

import (
	"context"
	"errors"
	"math"
	"strings"
	"testing"
)

// root finds the zero of an increasing function in [lo, hi] by bisection.
func root(f func(float64) float64, lo, hi float64) float64 {
	for range 200 {
		mid := (lo + hi) / 2
		if f(mid) > 0 {
			hi = mid
		} else {
			lo = mid
		}
	}
	return (lo + hi) / 2
}

// A wall held at T0 on one side radiates from the other: k·(T0 − T1)/L = ε·σ·(T1⁴ − Tsur⁴), the temperature linear
// across it, so the elements give it exactly; per unit area, so the same for a bar's end and a strip's edge.
func TestRadiationWall(t *testing.T) {
	const eps, k = 0.8, 2.0
	wall := func(t0, tsur, zero float64) float64 {
		return root(func(t1 float64) float64 {
			a, s := t1-zero, tsur-zero
			return eps*stefanBoltzmannSI*(a*a*a*a-s*s*s*s) - k*(t0-t1)
		}, tsur, t0)
	}
	t1 := wall(400, 300, 0)
	if t1 > 360 || t1 < 310 { // far from the linear answer: the radiation matters
		t.Fatalf("exact T1 = %g", t1)
	}
	r := solve(t, heatBar("BAR02", 10, `"temperatures":[{"nodes":0,"T":400}],"loads":[{"nodes":10,"emissivity":0.8,"Tsur":300}]`))
	near(t, "bar end", r.Nodes["T"][10], t1, 1e-9)
	near(t, "bar middle", r.Nodes["T"][5], (400+t1)/2, 1e-9)
	near(t, "heat in", r.Reactions["Q"]["0"], k*0.3*(400-t1), 1e-7)
	if r.Convergence == nil || !r.Convergence.Converged || r.Solver != "Newton-Raphson" {
		t.Errorf("convergence %+v, solver %s", r.Convergence, r.Solver)
	}
	// in °C
	r = solve(t, heatBar("BAR02", 10, `"temperatures":[{"nodes":0,"T":126.85}],"loads":[{"nodes":10,"emissivity":0.8,"Tsur":26.85}],"analysis":{"absoluteZero":-273.15}`))
	near(t, "°C", r.Nodes["T"][10], t1-273.15, 1e-9)
	// Tsur taken from the convection of the same load: both act
	tc := root(func(t1 float64) float64 {
		return eps*stefanBoltzmannSI*(t1*t1*t1*t1-300*300*300*300) + 5*(t1-300) - k*(400-t1)
	}, 300, 400)
	r = solve(t, heatBar("BAR02", 4, `"temperatures":[{"nodes":0,"T":400}],"loads":[{"nodes":4,"emissivity":0.8,"h":5,"Tinf":300}]`))
	near(t, "with convection", r.Nodes["T"][4], tc, 1e-9)
	// the edge of a strip, of linear and quadratic elements
	for _, typ := range []string{"QU04", "QU08", "TR06"} {
		mesh, err := Generate("rect", map[string]any{"lx": 1.0, "ly": 0.5, "nx": 4.0, "ny": 2.0, "elemType": typ})
		if err != nil {
			t.Fatal(err)
		}
		head := js(mesh)
		r := solve(t, head[:len(head)-1]+`,"problem":"thermal","materials":{"m":{"k":2}},"sections":{"s":{"t":0.2}},
			"temperatures":[{"nodes":{"x":0},"T":400}],"loads":[{"boundary":{"x":1},"emissivity":0.8,"Tsur":300}]}`)
		for i, x := range mesh["nodes"].([]any) {
			near(t, typ, r.Nodes["T"][i], 400+(t1-400)*x.([]any)[0].(float64), 1e-8)
		}
	}
	// the faces of tetrahedra: the wall 2 thick, its conductance k/L = 2
	r = solve(t, tetModel("thermal", [3]int{4, 2, 2}, vec3{2, 1, 1}, `"materials":{"m":{"k":4}},"temperatures":[{"nodes":{"x":0},"T":400}],
		"loads":[{"boundary":{"x":2},"emissivity":0.8,"Tsur":300}]`))
	t2 := root(func(t1 float64) float64 { return eps*stefanBoltzmannSI*(t1*t1*t1*t1-300*300*300*300) - 2*(400-t1) }, 300, 400)
	for i, q := range r.Nodes["qx"] {
		near(t, "tetrahedra qx", q, 2*(400-t2), 1e-8)
		near(t, "tetrahedra qy", r.Nodes["qy"][i]+1, 1, 1e-8)
	}
}

// A body of uniform temperature (a large conductivity) radiates the heat generated in it: qv·V = ε·σ·A·(T⁴ − Tsur⁴),
// A the lateral surface of bars and both faces of a shell (one with face top).
func TestRadiationSurfaces(t *testing.T) {
	uniform := func(qvV, epsA float64) float64 {
		return root(func(T float64) float64 { return epsA*stefanBoltzmannSI*(T*T*T*T-math.Pow(300, 4)) - qvV }, 300, 3000)
	}
	r := solve(t, strings.Replace(heatBar("BAR03", 4, `"loads":[{"elements":"all","qv":5000},{"elements":"all","emissivity":0.5,"Tsur":300}]`), `"k":2`, `"k":1e6`, 1))
	near(t, "bar", r.Nodes["T"][2], uniform(5000*0.3, 0.5*2), 1e-5)
	mesh, _ := Generate("rect", map[string]any{"lx": 1.0, "ly": 0.5, "nx": 2.0, "ny": 2.0, "elemType": "SHELL3D"})
	head := js(mesh)
	head = head[:len(head)-1] + `,"problem":"thermal","materials":{"m":{"k":1e6}},"sections":{"s":{"t":0.01}},`
	for face, sides := range map[string]float64{"both": 2, "top": 1} {
		r := solve(t, head+`"loads":[{"elements":"all","qv":1e5},{"elements":"all","emissivity":0.9,"Tsur":300,"face":"`+face+`"}]}`)
		near(t, "shell "+face, r.Nodes["T"][0], uniform(1e5*0.01, 0.9*sides), 1e-5)
	}
}

func TestRadiationErrors(t *testing.T) {
	for name, c := range map[string]struct{ model, path string }{
		"emissivity": {heatBar("BAR02", 2, `"loads":[{"nodes":2,"emissivity":1.5,"Tsur":300}]`), "loads[0].emissivity"},
		"no Tsur":    {heatBar("BAR02", 2, `"loads":[{"nodes":2,"emissivity":0.5}]`), "loads[0].Tsur"},
		"no eps":     {heatBar("BAR02", 2, `"loads":[{"nodes":2,"Tsur":300}]`), "loads[0].emissivity"},
		"structural": {beam(`[{"nodes":0,"fix":"fixed"}]`, `[]`, `,"analysis":{"absoluteZero":-273.15}`), "analysis.absoluteZero"},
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
	// °C without absoluteZero: the surroundings below absolute zero
	_, err := SolveJSON(context.Background(), []byte(heatBar("BAR02", 2, `"temperatures":[{"nodes":0,"T":100}],"loads":[{"nodes":2,"emissivity":0.5,"Tsur":-20}]`)), Options{})
	if _, ok := errors.AsType[*SolveError](err); !ok || !strings.Contains(err.Error(), "absoluteZero") {
		t.Errorf("Tsur below absolute zero: %v", err)
	}
}

// A body of uniform temperature cools by radiation: ρc·V·dT/dt = −ε·σ·A·(T⁴ − Tsur⁴), whose time to reach T is
// (F(T0) − F(T))/κ, F(T) = (ln((T − Ts)/(T + Ts)) − 2·atan(T/Ts))/(4·Ts³), κ = ε·σ·A/(ρc·V).
func TestRadiationCooling(t *testing.T) {
	const ts, t0 = 300.0, 1000.0
	// a slow cooling: σ a thousandth of the real one (stefanBoltzmann), the lateral surface of the bars, P/(ρc·A), ε = 1
	kappa := stefanBoltzmannSI / 1000 * 2 / (2 * 0.3)
	F := func(T float64) float64 { return (math.Log((T-ts)/(T+ts)) - 2*math.Atan(T/ts)) / (4 * ts * ts * ts) }
	exact := root(func(T float64) float64 { return 10 - (F(t0)-F(T))/kappa }, ts+1e-9, t0)
	an := `"analysis":{"type":"thermalTransient","dt":0.01,"steps":1000,"theta":0.5,"T0":1000,"stefanBoltzmann":5.670374419e-11},"output":{"fields":"last","history":[{"nodes":2,"fields":["T"]}]}`
	model := strings.Replace(heatBar("BAR02", 4, `"loads":[{"elements":"all","emissivity":1,"Tsur":300}],`+an), `"k":2`, `"k":1e6`, 1)
	r := solveDyn(t, model)
	if exact > 700 || exact < 400 {
		t.Fatalf("exact T(10) = %g", exact)
	}
	near(t, "T(10)", r.History[0].Values[1000][0], exact, 1e-5)
	// backward Euler, first order: further, but close
	r = solveDyn(t, strings.Replace(model, `"theta":0.5`, `"theta":1`, 1))
	near(t, "T(10) θ = 1", r.History[0].Values[1000][0], exact, 2e-3)
	// the steady state is that of the static analysis, reactions included
	rest := `"temperatures":[{"nodes":0,"T":800}],"loads":[{"elements":"all","qv":300},{"nodes":10,"emissivity":0.7,"Tsur":300},{"elements":"all","emissivity":0.2,"Tsur":350}]`
	a := solveDyn(t, heatBar("BAR02", 10, rest+`,"analysis":{"type":"thermalTransient","dt":1,"steps":400,"T0":300},"output":{"fields":[400],"history":[{"nodes":10,"fields":["T"]}]}`))
	b := solve(t, heatBar("BAR02", 10, rest))
	for i, v := range b.Nodes["T"] {
		near(t, "steady", a.Snapshots[0].Nodes["T"][i], v, 1e-8)
	}
	near(t, "Q steady", a.Snapshots[0].Reactions["Q"]["0"], b.Reactions["Q"]["0"], 1e-6)
}

// Heated by hot surroundings, in °C, a bar expands as its temperature tells.
func TestRadiationThermomechanical(t *testing.T) {
	hot := `{"elements":"all","emissivity":0.9,"Tsur":500}`
	out := `"output":{"fields":"last","history":[{"nodes":2,"fields":["T"]},{"elements":1,"at":0.5,"fields":["N"]}]}`
	model := thermo(`"elemType":"BAR02",`+line2D, "", bar, `"supports":[{"nodes":[0,2],"fix":"fixed"}],"loads":[`+hot+`],`+out, `,"absoluteZero":-273.15`)
	model = strings.Replace(model, `"steps":40`, `"steps":400`, 1)
	r := solveDyn(t, model)
	for _, i := range []int{0, 100, 400} {
		temp := r.History[1].Values[i][0]
		near(t, "N", r.History[0].Values[i][0], -1000*0.3*1e-4*(temp-20), 1e-6)
	}
	if v := r.History[1].Values[400][0]; v < 100 || v > 500 {
		t.Errorf("T = %g", v)
	}
}
