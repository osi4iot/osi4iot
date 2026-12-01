package fem

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"testing"
)

// barMesh is n elements of length L/n; the structural ones are along x.
func heatBar(typ string, n int, rest string) string {
	var nodes, elems [][]float64
	three := strings.HasSuffix(typ, "3D")
	p := func(x float64) []float64 {
		if three {
			return []float64{x, 0, 0}
		}
		return []float64{x, 0}
	}
	for i := 0; i <= n; i++ {
		nodes = append(nodes, p(float64(i)/float64(n)))
	}
	for i := 0; i < n; i++ {
		e := []float64{float64(i), float64(i + 1)}
		if typ == "BAR03" {
			nodes = append(nodes, p((float64(i)+0.5)/float64(n)))
			e = append(e, float64(n+1+i))
		}
		elems = append(elems, e)
	}
	return fmt.Sprintf(`{"problem":"thermal","elemType":"%s","nodes":%s,"elements":%s,"materials":{"m":{"k":2,"rho":4,"c":0.5}},"sections":{"s":{"A":0.3,"P":2}},%s}`, typ, js(nodes), js(elems), rest)
}

// A wall at 1 with both faces at 0: Σ 4/nπ·sin(nπx)·exp(−n²π²at), a = k/ρc = 1.
func cooling(x, t float64) float64 {
	s := 0.0
	for n := 1.0; n < 200; n += 2 {
		s += 4 / (n * math.Pi) * math.Sin(n*math.Pi*x) * math.Exp(-n*n*math.Pi*math.Pi*t)
	}
	return s
}

func TestThermalCooling(t *testing.T) {
	const at = `"temperatures":[{"nodes":{"x":0},"T":0},{"nodes":{"x":1},"T":0}],"analysis":{"type":"thermalTransient","dt":%g,"steps":%d,"theta":%g,"T0":1,"mass":"%s"},
	"output":{"history":[{"nodes":{"near":[0.5,0]},"fields":["T"]}]}`
	for _, typ := range []string{"BAR02", "BAR03", "TRUSS2D", "FRAME2D"} {
		for _, mass := range []string{"consistent", "lumped"} {
			r := solveDyn(t, heatBar(typ, 40, fmt.Sprintf(at, 0.001, 100, 0.5, mass)))
			near(t, typ+" "+mass, r.History[0].Values[100][0], cooling(0.5, 0.1), 1.5e-3)
		}
	}
	// The order of the method: 1 with θ = 1 and 2 with θ = 1/2 (mesh converged).
	for theta, order := range map[float64]float64{1: 1, 0.5: 2} {
		e := func(n int) float64 {
			r := solveDyn(t, heatBar("BAR03", 60, fmt.Sprintf(strings.Replace(at, `"T0":1`, `"T0":0`, 1), 0.2/float64(n), n, theta, "consistent")+
				`,"loads":[{"elements":"all","qv":2}]`))
			// The exact response to a heat generation: integrated from that of a step.
			s := 0.0
			for k := 1.0; k < 200; k += 2 {
				l := k * k * math.Pi * math.Pi
				s += 4 / (k * math.Pi) * math.Sin(k*math.Pi/2) * (1 - math.Exp(-l*0.2)) / l
			}
			return math.Abs(r.History[0].Values[n][0] - s)
		}
		if o := math.Log2(e(40) / e(80)); math.Abs(o-order) > 0.25 {
			t.Errorf("θ = %g: order %.2f", theta, o)
		}
	}
	// In two dimensions, with every element, and in a shell.
	for _, typ := range []string{"TR03", "TR06", "QU04", "QU08", "QU09", "SHELL3D"} {
		mesh, err := Generate("rect", map[string]any{"lx": 1.0, "ly": 0.1, "nx": 40.0, "ny": 1.0, "elemType": typ})
		if err != nil {
			t.Fatal(err)
		}
		text := fmt.Sprintf(at, 0.001, 100, 0.5, "consistent")
		if typ == "SHELL3D" {
			text = strings.Replace(text, "[0.5,0]", "[0.5,0,0]", 1)
		}
		head := js(mesh)
		r := solveDyn(t, head[:len(head)-1]+`,"problem":"thermal","materials":{"m":{"k":2,"rho":4,"c":0.5}},"sections":{"s":{"t":0.2}},`+text+`}`)
		near(t, typ, r.History[0].Values[100][0], cooling(0.5, 0.1), 2e-3)
	}
}

// A body of uniform temperature, cooled by convection: e^(−hA/ρcV·t), by each way
// of giving it, with the ambient temperature as a function too.
func TestThermalConvection(t *testing.T) {
	an := `"analysis":{"type":"thermalTransient","dt":0.01,"steps":200,"theta":0.5,"T0":100},"output":{"fields":"last","history":[{"nodes":0,"fields":["T"]}]}`
	check := func(name, model string, rate float64) {
		t.Helper()
		model = strings.Replace(model, `"k":2`, `"k":1e6`, 1)
		r := solveDyn(t, model)
		near(t, name, r.History[0].Values[200][0], 20+80*math.Exp(-2*rate), 2e-4)
		// The ambient follows a ramp: T = 20·t − 20/rate·(1 − e^(−rate·t)) + 100·e^(−rate·t).
		ramp := strings.Replace(strings.Replace(model, `"Tinf":20`, `"Tinf":20,"function":"f"`, -1), `"analysis"`, `"functions":{"f":{"type":"table","t":[0,10],"v":[0,10]}},"analysis"`, 1)
		r = solveDyn(t, ramp)
		near(t, name+" ramp", r.History[0].Values[200][0], 40-20/rate*(1-math.Exp(-2*rate))+100*math.Exp(-2*rate), 2e-4)
	}
	// ρc = 2: bars hP/(ρcA), an end hA/(ρcAL), shells h/(ρct) per face, edges h/(ρcL).
	check("lateral", heatBar("BAR02", 4, `"loads":[{"elements":"all","h":0.3,"Tinf":20}],`+an), 0.3*2/(2*0.3))
	check("end", heatBar("TRUSS3D", 4, `"loads":[{"nodes":4,"h":1.5,"Tinf":20}],`+an), 1.5/2)
	for typ, coord := range map[string]string{"QU08": `{"x":1}`, "SHELL3D": `{"x":1}`} {
		mesh, _ := Generate("rect", map[string]any{"lx": 1.0, "ly": 0.5, "nx": 2.0, "ny": 1.0, "elemType": typ})
		head := js(mesh)
		head = head[:len(head)-1] + `,"problem":"thermal","materials":{"m":{"k":2,"rho":4,"c":0.5}},"sections":{"s":{"t":0.2}},`
		check(typ+" edge", head+`"loads":[{"boundary":`+coord+`,"h":1.5,"Tinf":20}],`+an+`}`, 1.5/2)
		if typ == "SHELL3D" {
			check("faces", head+`"loads":[{"elements":"all","h":0.1,"Tinf":20}],`+an+`}`, 2*0.1/(2*0.2))
		}
	}
}

// Every node follows a prescribed ramp: the reactions are the heat that it takes.
func TestThermalPrescribed(t *testing.T) {
	r := solveDyn(t, heatBar("BAR02", 4, `"temperatures":[{"nodes":"all","T":10,"function":"f"}],"functions":{"f":{"type":"ramp","t1":1}},
	"analysis":{"type":"thermalTransient","dt":0.1,"steps":5,"T0":0},"output":{"fields":"last","history":[{"nodes":2,"fields":["T"]}]}`))
	near(t, "T", r.History[0].Values[5][0], 5, 1e-9)
	total := 0.0
	for _, v := range r.Snapshots[0].Reactions["Q"] {
		total += v
	}
	near(t, "Q", total, 10*2*0.3, 1e-9)
	// A moving end: the solution lags behind, between its bounds, and follows the
	// exact one of a slow ramp, T = x·t − (x − x³)/6 (a = 1), after the start.
	r = solveDyn(t, heatBar("BAR03", 30, `"temperatures":[{"nodes":0,"T":0},{"nodes":30,"T":1,"function":"f"}],"functions":{"f":{"type":"table","t":[0,10],"v":[0,10]}},
	"analysis":{"type":"thermalTransient","dt":0.01,"steps":200,"theta":0.5,"T0":0},"output":{"every":200,"history":[{"nodes":15,"fields":["T"]}]}`))
	near(t, "moving end", r.History[0].Values[1][0], 0.5*2-(0.5-0.125)/6, 1e-5)
	// The steady state is that of the static analysis.
	rest := `"temperatures":[{"nodes":0,"T":10}],"loads":[{"elements":"all","qv":3},{"nodes":10,"Q":1},{"elements":"all","h":0.2,"Tinf":30}]`
	a := solveDyn(t, heatBar("BAR02", 10, rest+`,"analysis":{"type":"thermalTransient","dt":1,"steps":400,"T0":[{"nodes":"all","T":0},{"nodes":5,"T":50}]},"output":{"fields":[0,400],"history":[{"nodes":10,"fields":["T"]}]}`))
	b := solve(t, heatBar("BAR02", 10, rest))
	for i, v := range b.Nodes["T"] {
		near(t, "steady", a.Snapshots[1].Nodes["T"][i], v, 1e-9)
	}
	near(t, "Q steady", a.Snapshots[1].Reactions["Q"]["0"], b.Reactions["Q"]["0"], 1e-7)
	near(t, "flux", *a.Snapshots[1].Elements.Q[3], *b.Elements.Q[3], 1e-7)
	near(t, "T0", a.Snapshots[0].Nodes["T"][5], 50, 1e-12)
	near(t, "T0 prescribed", a.Snapshots[0].Nodes["T"][0], 10, 1e-12)
	near(t, "highest", a.Summary.Max["T max"].Value, math.Max(50, b.Nodes["T"][10]), 1e-6)
}

// thermo is a model of both problems, heated evenly by convection from 20 to 120.
func thermo(mesh, materials, sections, rest, analysis string) string {
	return fmt.Sprintf(`{"problem":"thermomechanical",%s,"materials":{"m":{"E":1000,"nu":0.3,"k":1e6,"rho":4,"c":0.5,"alpha":1e-4%s}},"sections":{"s":%s},%s,
	"analysis":{"type":"thermomechanical","dt":0.05,"steps":40,"T0":20,"Tref":20%s}}`, mesh, materials, sections, rest, analysis)
}

const line2D = `"nodes":[[0,0],[1,0],[2,0]],"elements":[[0,1],[1,2]]`
const line3D = `"nodes":[[0,0,0],[1,0,0],[2,0,0]],"elements":[[0,1],[1,2]]`
const bar = `{"A":0.3,"P":2,"Iz":0.1,"Iy":0.1,"J":0.1,"hy":0.5,"hz":0.5}`
const heat = `{"elements":"all","h":0.6,"Tinf":120}`

func TestThermomechanicalBars(t *testing.T) {
	for _, c := range []struct{ typ, mesh string }{{"BAR02", line2D}, {"TRUSS2D", line2D}, {"FRAME2D", line2D}, {"TRUSS3D", line3D}, {"FRAME3D", line3D},
		{"BAR03", `"nodes":[[0,0],[1,0],[2,0],[0.5,0],[1.5,0]],"elements":[[0,1,3],[1,2,4]]`}} {
		fix := `{"nodes":[0,2],"fix":"fixed"}`
		if strings.HasPrefix(c.typ, "TRUSS") {
			fix += `,{"nodes":1,"fix":["uy"]}`
			if c.typ == "TRUSS3D" {
				fix += `,{"nodes":1,"fix":["uz"]}`
			}
		}
		free := strings.Replace(fix, "[0,2]", "0", 1)
		if strings.HasPrefix(c.typ, "TRUSS") {
			free = strings.Replace(free, `"nodes":1`, `"nodes":[1,2]`, -1)
		}
		out := `"output":{"fields":"last","history":[{"nodes":2,"fields":["T"]},{"elements":1,"at":0.5,"fields":["N"]}%s]}`
		mesh := `"elemType":"` + c.typ + `",` + c.mesh
		r := solveDyn(t, thermo(mesh, "", bar, `"supports":[`+fix+`],"loads":[`+heat+`],`+fmt.Sprintf(out, ""), ""))
		if len(r.History) != 2 || r.History[1].Field != "T" {
			t.Fatalf("%s: history %v", c.typ, r.History)
		}
		for _, i := range []int{0, 7, 40} {
			temp := r.History[1].Values[i][0]
			near(t, c.typ+" N", r.History[0].Values[i][0], -1000*0.3*1e-4*(temp-20), 1e-6)
		}
		near(t, c.typ+" T", r.History[1].Values[40][0], r.Snapshots[0].Nodes["T"][2], 1e-9)
		if v := r.History[1].Values[40][0]; v < 90 || v > 119 {
			t.Errorf("%s: T = %g", c.typ, v)
		}
		near(t, c.typ+" N snapshot", r.Snapshots[0].Elements.N[0][0], r.History[0].Values[40][0], 1e-6)
		near(t, c.typ+" reaction", r.Snapshots[0].Reactions["fx"]["0"], -r.History[0].Values[40][0], 1e-6)
		// Free: it expands without forces.
		r = solveDyn(t, thermo(mesh, "", bar, `"supports":[`+free+`],"loads":[`+heat+`],`+fmt.Sprintf(out, `,{"nodes":2,"fields":["ux"]}`), ""))
		near(t, c.typ+" free", r.History[1].Values[40][0], 2e-4*(r.History[2].Values[40][0]-20), 1e-6)
		near(t, c.typ+" free N", r.History[0].Values[40][0]+1, 1, 1e-7)
		if r.Problem != "thermomechanical" {
			t.Error(r.Problem)
		}
	}
}

// With a field of temperatures that is not uniform, each instant is the static
// solution with those temperatures and the loads of that instant.
func TestThermomechanicalAgainstStatic(t *testing.T) {
	for _, plane := range []string{"planeStress", "planeStrain"} {
		for _, typ := range []string{"TR03", "QU04", "QU08"} {
			mesh, _ := Generate("rect", map[string]any{"lx": 2.0, "ly": 1.0, "nx": 4.0, "ny": 2.0, "elemType": typ})
			head := js(mesh)
			head = head[:len(head)-1] + `,"planeType":"` + plane + `","materials":{"m":{"E":1000,"nu":0.3,"k":2,"rho":4,"c":0.5,"alpha":1e-4}},"sections":{"s":{"t":0.2}},"supports":[{"nodes":"left","fix":"fixed"}],`
			r := solveDyn(t, head+`"problem":"thermomechanical","temperatures":[{"nodes":"left","T":20}],"loads":[{"boundary":"right","q":40},{"boundary":"top","qy":-3,"function":"f"}],
			"functions":{"f":{"type":"ramp","t1":1}},"analysis":{"type":"thermomechanical","dt":0.05,"steps":10,"T0":20,"Tref":15},"output":{"fields":"last"}}`)
			shot := r.Snapshots[0]
			var loads []string
			for n, v := range shot.Nodes["T"] {
				loads = append(loads, fmt.Sprintf(`{"nodes":%d,"dT":%.15g}`, n, v-15))
			}
			s := solve(t, head+`"problem":"structural","loads":[{"boundary":"top","qy":-1.5},`+strings.Join(loads, ",")+`]}`)
			for _, name := range []string{"ux", "uy", "sxx", "sxy", "vonMises"} {
				for i, v := range s.Nodes[name] {
					near(t, typ+" "+name, shot.Nodes[name][i], v, 1e-6)
				}
			}
			if plane == "planeStrain" {
				near(t, "szz", shot.Nodes["szz"][3], s.Nodes["szz"][3], 1e-6)
			}
			if shot.Nodes["T"][len(mesh["nodes"].([]any))-1] < 25 {
				t.Error("the field is uniform")
			}
		}
	}
	// A folded shell with an offset beam: each element with the mean of its nodes.
	g := grid(4, 2, false, func(u, v float64) vec3 {
		if u <= 0.5 {
			return vec3{2 * u, v, 0}
		}
		return vec3{1, v, 2*u - 1}
	})
	elems := append(append([][]int{}, g.elems...), []int{5, 6}, []int{6, 7}, []int{0, 2})
	model := fmt.Sprintf(`"elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{"m":{"E":1000,"nu":0.3,"k":2,"rho":4,"c":0.5,"alpha":1e-4}},
	"sections":{"s":{"t":0.1},"b":{"shape":{"rect":[0.1,0.2]}}},"properties":[{"elements":"all","section":"s"},{"elements":[16,17],"elemType":"FRAME3D","section":"b","offset":[0,0,-0.15]},{"elements":18,"elemType":"TRUSS3D","section":"b"}],
	"supports":[{"nodes":{"x":0},"fix":"fixed"}],`, js(g.nodes), js(elems))
	r := solveDyn(t, `{"problem":"thermomechanical",`+model+`"temperatures":[{"nodes":{"x":0},"T":20}],"loads":[{"elements":{"from":0,"to":15},"h":0.5,"Tinf":90,"face":"top"},{"elements":{"from":0,"to":15},"dTz":4},{"elements":[16,17],"dTy":6}],
	"analysis":{"type":"thermomechanical","dt":0.05,"steps":10,"T0":20,"Tref":20},"output":{"fields":"last"}}`)
	shot := r.Snapshots[0]
	loads := []string{`{"elements":{"from":0,"to":15},"dTz":4}`, `{"elements":[16,17],"dTy":6}`}
	for k, e := range elems {
		m := 0.0
		for _, n := range e {
			m += shot.Nodes["T"][n] / float64(len(e))
		}
		loads = append(loads, fmt.Sprintf(`{"elements":%d,"dT":%.15g}`, k, m-20))
	}
	s := solve(t, `{"problem":"structural",`+model+`"loads":[`+strings.Join(loads, ",")+`]}`)
	for _, name := range dofNames {
		for i, v := range s.Nodes[name] {
			near(t, name, shot.Nodes[name][i], v, 1e-6)
		}
	}
	near(t, "Nx", shot.Shells.Nx[5][3], s.Shells.Nx[5][3], 1e-5)
	near(t, "Mx", shot.Shells.Mx[5][3], s.Shells.Mx[5][3], 1e-5)
	near(t, "N", shot.Elements.N[16][0], s.Elements.N[16][0], 1e-5)
	near(t, "Mz", shot.Elements.Mz[17][3], s.Elements.Mz[17][3], 1e-5)
	near(t, "truss", shot.Elements.N[18][0], s.Elements.N[18][0], 1e-5)
	if len(shot.Shells.Nx) == 0 || shot.Nodes["T"][2] < 21 {
		t.Error("it is not heated")
	}
}

// Dynamic: a sudden temperature makes a mass go to twice its static displacement.
func TestThermomechanicalDynamic(t *testing.T) {
	model := func(mech string) string {
		return `{"problem":"thermomechanical","elemType":"TRUSS2D","nodes":[[0,0],[1,0]],"elements":[[0,1]],"materials":{"m":{"E":1000,"k":1,"rho":1e-9,"c":1,"alpha":1e-4}},
		"sections":{"s":{"A":0.1}},"supports":[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":["uy"]}],"masses":[{"nodes":1,"m":1}],"temperatures":[{"nodes":"all","T":120}],
		"analysis":{"type":"thermomechanical","dt":0.002,"steps":400,"T0":20,"Tref":20,` + mech + `},"output":{"history":[{"nodes":1,"fields":["ux","vx"]}]}}`
	}
	r := solveDyn(t, model(`"mechanics":"dynamic"`))
	near(t, "max", r.History[0].Max[0], 0.02, 1e-3)
	w := 10.0
	near(t, "u", r.History[0].Values[100][0], 0.01*(1-math.Cos(w*0.2)), 2e-3)
	near(t, "v", r.History[1].Values[100][0], 0.01*w*math.Sin(w*0.2), 2e-3)
	r = solveDyn(t, model(`"mechanics":"dynamic","damping":{"rayleigh":{"alpha":20}},"newmark":{"gamma":0.5,"beta":0.25}`))
	near(t, "damped", r.History[0].Values[400][0], 0.01*(1-math.Exp(-8)*(1+8)), 1e-3)
	r = solveDyn(t, model(`"mechanics":"dynamic","initial":"static"`))
	near(t, "from static", r.History[0].Values[123][0], 0.01, 1e-6)
	r = solveDyn(t, model(`"mechanics":"quasiStatic"`))
	near(t, "quasi-static", r.History[0].Values[0][0], 0.01, 1e-9)
}

func TestThermalViewer(t *testing.T) {
	f := view(t, heatBar("BAR02", 4, `"temperatures":[{"nodes":0,"T":0}],"analysis":{"type":"thermalTransient","dt":0.1,"steps":10,"T0":50},"output":{"history":[{"nodes":4,"fields":["T"]}]}`), `{"time":0.3}`)
	for v := range f.pos[0] {
		if math.Abs(f.pos[0][v][0]-1) < 1e-6 {
			near(t, "T", f.field(0, v, "Temperature", nil), f.Result.History[0].Values[3][0], 1e-6)
		}
	}
	m := thermo(`"elemType":"FRAME2D",`+line2D, "", bar, `"supports":[{"nodes":0,"fix":"fixed"}],"loads":[`+heat+`],"output":{"history":[{"nodes":2,"fields":["ux","T"]}]}`, "")
	f = view(t, m, `{"time":0.5,"diagrams":["N"]}`)
	for v := range f.pos[0] {
		was, is := f.deformed(0, v, nil)
		near(t, "T", f.field(0, v, "Temperature", nil), f.Result.History[1].Values[10][0], 1e-3)
		if was[0] > 1.999 {
			near(t, "ux", is[0]-was[0], f.Result.History[0].Values[10][0], 1e-3)
		}
	}
	// Solved again, the model gives the same: its loads are as they were.
	p, err := ParseJSON([]byte(m))
	if err != nil {
		t.Fatal(err)
	}
	var out [2]string
	b := NewBudget()
	for i := range out {
		r, err := Solve(context.Background(), p, Options{Budget: b})
		if err != nil {
			t.Fatal(err)
		}
		r.TimeMs = 0
		out[i] = js(r)
	}
	if out[0] != out[1] || b.used != 0 {
		t.Errorf("the second solution is different, or the memory was not given back (%g)", b.used)
	}
}

func TestThermalValidation(t *testing.T) {
	th := func(an string) string { return heatBar("BAR02", 2, `"analysis":`+an) }
	tm := func(rest, an string) string { return thermo(`"elemType":"FRAME2D",`+line2D, "", bar, rest, an) }
	for name, c := range map[string]struct{ model, path string }{
		"theta":       {th(`{"type":"thermalTransient","dt":1,"steps":2,"T0":1,"theta":0.3}`), "analysis.theta"},
		"T0":          {th(`{"type":"thermalTransient","dt":1,"steps":2}`), "analysis.T0"},
		"T0 nodes":    {th(`{"type":"thermalTransient","dt":1,"steps":2,"T0":[{"nodes":0,"T":1}]}`), "analysis.T0"},
		"T0 bad":      {th(`{"type":"thermalTransient","dt":1,"steps":2,"T0":[{"nodes":9,"T":1}]}`), "analysis.T0[0].nodes"},
		"dt":          {th(`{"type":"thermalTransient","steps":2,"T0":1}`), "analysis.dt"},
		"type":        {th(`{"type":"thermomechanical","dt":1,"steps":2,"T0":1,"Tref":1}`), "analysis.type"},
		"modal":       {th(`{"type":"modal"}`), "analysis.type"},
		"history":     {heatBar("BAR02", 2, `"analysis":{"type":"thermalTransient","dt":1,"steps":2,"T0":1},"output":{"history":[{"nodes":0,"fields":["ux"]}]}`), "output.history[0].fields"},
		"function":    {heatBar("BAR02", 2, `"temperatures":[{"nodes":0,"T":1,"function":"g"}],"analysis":{"type":"thermalTransient","dt":1,"steps":2,"T0":1}`), "temperatures[0].function"},
		"static f":    {heatBar("BAR02", 2, `"temperatures":[{"nodes":0,"T":1,"function":"g"}]`), "temperatures[0].function"},
		"c":           {strings.Replace(th(`{"type":"thermalTransient","dt":1,"steps":2,"T0":1}`), `,"c":0.5`, "", 1), "elements[0]"},
		"Tref":        {strings.Replace(tm(`"supports":[]`, ""), `,"Tref":20`, "", 1), "analysis.Tref"},
		"alpha":       {strings.Replace(tm(`"supports":[]`, ""), `,"alpha":1e-4`, "", 1), "elements[0]"},
		"mechanics":   {tm(`"supports":[]`, `,"mechanics":"none"`), "analysis.mechanics"},
		"damping":     {tm(`"supports":[]`, `,"damping":{"ratio":0.1}`), "analysis.damping"},
		"load":        {tm(`"loads":[{"elements":0,"h":1,"Tinf":2},{"nodes":9,"fy":1}]`, ""), "loads[1].nodes"},
		"heat load":   {tm(`"loads":[{"nodes":0,"fy":1},{"elements":7,"h":1,"Tinf":2}]`, ""), "loads[1].elements"},
		"unknown":     {tm(`"suports":[]`, ""), "suports"},
		"temperature": {tm(`"temperatures":[{"nodes":9,"T":1}]`, ""), "temperatures[0].nodes"},
		"support":     {tm(`"supports":[{"nodes":0,"fix":["uz"]}]`, ""), "supports[0].fix"},
		"analysis":    {strings.Replace(tm(`"supports":[]`, ""), `"type":"thermomechanical"`, `"type":"static"`, 1), "analysis.type"},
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
	_, err := SolveJSON(context.Background(), []byte(tm(`"loads":[`+heat+`]`, "")), Options{})
	var s *SolveError
	if !errors.As(err, &s) {
		t.Errorf("a free structure: %v", err)
	}
}

// One step with one unknown, by hand: the prescribed end also enters through C.
func TestThermalOneStep(t *testing.T) {
	for _, theta := range []float64{0.5, 0.75, 1} {
		r := solveDyn(t, fmt.Sprintf(`{"problem":"thermal","elemType":"BAR02","nodes":[[0,0],[1,0]],"elements":[[0,1]],"materials":{"m":{"k":2,"rho":4,"c":0.5}},"sections":{"s":{"A":0.3}},
		"temperatures":[{"nodes":0,"T":10,"function":"f"}],"loads":[{"nodes":1,"Q":3,"function":"f"}],"functions":{"f":{"type":"table","t":[0,1],"v":[1,4]}},
		"analysis":{"type":"thermalTransient","dt":0.2,"steps":1,"theta":%g,"T0":5},"output":{"fields":"last","history":[{"nodes":1,"fields":["T"]}]}}`, theta))
		k, c, dt := 0.6, 0.6, 0.2
		a0, a1 := 10.0, 16.0
		q := (1-theta)*3 + theta*4.8
		// (C11/dt + θK11)·T1 = (C11/dt − (1−θ)K11)·T0 + Q − C10·(a1−a0)/dt − K10·(θ·a1 + (1−θ)·a0)
		want := ((c/3/dt-(1-theta)*k)*5 + q - c/6*(a1-a0)/dt + k*(theta*a1+(1-theta)*a0)) / (c/3/dt + theta*k)
		near(t, "T", r.History[0].Values[1][0], want, 1e-9)
		if theta == 1 && (r.Snapshots[0].Equilibrium == nil) {
			t.Error("no balance")
		}
	}
}

// A quadratic temperature in BAR03: its expansion is that of the mean (Simpson).
func TestThermomechanicalQuadratic(t *testing.T) {
	r := solveDyn(t, thermo(`"elemType":"BAR03","nodes":[[0,0],[2,0],[1,0]],"elements":[[0,1,2]]`, "", bar,
		`"supports":[{"nodes":0,"fix":"fixed"}],"temperatures":[{"nodes":0,"T":20},{"nodes":1,"T":50},{"nodes":2,"T":110}],"output":{"history":[{"nodes":1,"fields":["ux"]}]}`, ""))
	near(t, "u", r.History[0].Values[40][0], 2e-4*((20+50+440)/6.0-20), 1e-9)
}

// Edges with flux and convection: at the end, the balance of the static analysis.
func TestThermalEdgesSteady(t *testing.T) {
	for _, typ := range []string{"QU04", "SHELL3D"} {
		mesh, _ := Generate("rect", map[string]any{"lx": 1.0, "ly": 1.0, "nx": 2.0, "ny": 2.0, "elemType": typ})
		head := js(mesh)
		head = head[:len(head)-1] + `,"problem":"thermal","materials":{"m":{"k":2,"rho":4,"c":0.5}},"sections":{"s":{"t":0.2}},"temperatures":[{"nodes":"left","T":10}],
		"loads":[{"boundary":"left","q":5},{"boundary":"right","h":3,"Tinf":70},{"boundary":"top","q":2%s}]`
		a := solveDyn(t, fmt.Sprintf(head, `,"function":"f"`)+`,"functions":{"f":{"type":"ramp"}},"analysis":{"type":"thermalTransient","dt":1,"steps":100,"T0":0},"output":{"fields":"last"}}`)
		b := solve(t, fmt.Sprintf(head, "")+`}`)
		for n, v := range b.Reactions["Q"] {
			near(t, typ+" Q", a.Snapshots[0].Reactions["Q"][n], v, 1e-6)
		}
		for i, v := range b.Nodes["T"] {
			near(t, typ+" T", a.Snapshots[0].Nodes["T"][i], v, 1e-9)
		}
	}
}

// The viewer shows the forces of the instant asked for, not those of the last.
func TestThermomechanicalViewerForces(t *testing.T) {
	f := view(t, thermo(`"elemType":"FRAME2D",`+line2D, "", bar, `"supports":[{"nodes":[0,2],"fix":"fixed"}],"loads":[`+heat+`],"output":{"history":[{"elements":0,"fields":["N"]}]}`, ""), `{"time":0.5}`)
	near(t, "N", f.field(0, 0, "Axial_Force", nil), f.Result.History[0].Values[10][0], 1e-6)
	if f.Result.History[0].Values[40][0] > 1.2*f.Result.History[0].Values[10][0] {
		t.Error("the force does not change")
	}
}
