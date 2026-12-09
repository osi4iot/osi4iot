package fem

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"testing"

	"gonum.org/v1/gonum/mat"
)

// solveDyn does not check the static equilibrium.
func solveDyn(t *testing.T, model string) *Result {
	t.Helper()
	r, err := SolveJSON(context.Background(), []byte(model), Options{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := json.Marshal(r); err != nil {
		t.Error(err)
	}
	for _, s := range r.Snapshots {
		if s.Equilibrium != nil && *s.Equilibrium > 1e-6 {
			t.Errorf("equilibrium error %g at t = %g", *s.Equilibrium, s.Time)
		}
	}
	return r
}

func dynBeam(supports, loads, analysis, extra string) string {
	return beam(supports, loads, `,"analysis":`+analysis+extra)
}

func TestModalBeams(t *testing.T) {
	// EI = 2000, ρA = 300, L = 4. The axial modes are mixed with these.
	unit := math.Sqrt(2000/300.0) / 16
	closest := func(r *Result, w float64) float64 {
		best := math.Inf(1)
		for _, m := range r.Modes {
			if math.Abs(m.Omega-w) < math.Abs(best-w) {
				best = m.Omega
			}
		}
		return best
	}
	for name, c := range map[string]struct {
		sup string
		bl  []float64
	}{
		"simple":  {simple, []float64{math.Pi, 2 * math.Pi, 3 * math.Pi}},
		"clamped": {clamped, []float64{1.8751040687, 4.6940911330, 7.8547574382}},
		"both":    {both, []float64{4.7300407449, 7.8532046241, 10.9956078380}},
	} {
		model := dynBeam(c.sup, `[]`, `{"type":"modal","modes":12,"frameDivisions":40%s}`, "")
		r := solveDyn(t, fmt.Sprintf(model, ""))
		lumped := solveDyn(t, fmt.Sprintf(model, `,"mass":"lumped"`))
		for _, b := range c.bl {
			near(t, name, closest(r, b*b*unit), b*b*unit, 1e-5)
			near(t, name+" lumped", closest(lumped, b*b*unit), b*b*unit, 5e-3)
		}
	}
	// All the modes carry all the mass (that of the supports excepted).
	r := solveDyn(t, dynBeam(clamped, `[]`, `{"type":"modal","modes":120,"frameDivisions":40}`, ""))
	near(t, "total mass", r.TotalMass["y"], 1200, 1e-9)
	last := r.Summary.Modes[len(r.Summary.Modes)-1].Cumulative
	if last["x"] < 0.97 || last["x"] > 1+1e-9 || last["y"] < 0.97 || last["y"] > 1+1e-9 {
		t.Errorf("effective mass %v", last)
	}
	near(t, "first mode", r.Modes[0].Ratio["y"], 0.6131, 1e-3)
}

func TestModalFree(t *testing.T) {
	r := solveDyn(t, dynBeam(`[]`, `[]`, `{"type":"modal","modes":2,"frameDivisions":30}`, ""))
	if r.RigidBodyModes != 3 || len(r.Modes) != 5 {
		t.Fatalf("%d rigid modes of %d", r.RigidBodyModes, len(r.Modes))
	}
	near(t, "free", r.Modes[3].Omega, sq(4.7300407449)*math.Sqrt(2000/300.0)/16, 1e-4)
	near(t, "free 2", r.Modes[4].Omega, sq(7.8532046241)*math.Sqrt(2000/300.0)/16, 1e-4)
	total := 0.0
	for _, m := range r.Modes[:3] {
		total += m.Ratio["y"]
	}
	near(t, "rigid mass", total, 1, 1e-6)
	r = solveDyn(t, strings.Replace(frame3D(`[[0,0,0],[4,0,0]]`, `{"elements":"all"}`, `[]`, `[]`),
		`"alpha":1e-5}}`, `"alpha":1e-5,"rho":3}},"analysis":{"type":"modal","modes":3,"frameDivisions":12}`, 1))
	if r.RigidBodyModes != 6 {
		t.Errorf("%d rigid modes in 3D", r.RigidBodyModes)
	}
	// A pinned beam keeps one.
	r = solveDyn(t, dynBeam(`[{"nodes":0,"fix":"pinned"}]`, `[]`, `{"type":"modal","modes":1}`, ""))
	if r.RigidBodyModes != 1 {
		t.Errorf("%d rigid modes with a pin", r.RigidBodyModes)
	}
	// A long and soft cantilever has none, however many divisions.
	r = solveDyn(t, dynBeam(clamped, `[]`, `{"type":"modal","modes":2,"frameDivisions":200}`, ""))
	if r.RigidBodyModes != 0 {
		t.Error("a cantilever is not rigid")
	}
	near(t, "long", r.Modes[0].Omega, sq(1.8751040687)*math.Sqrt(2000/300.0)/16, 1e-4)
}

func TestTorsionAndPointMass(t *testing.T) {
	// Torsion of a bar clamped at one end: ω = π/2L·√(GJ/ρIp).
	r := solveDyn(t, `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[4,0,0]],"elements":[[0,1]],
	"materials":{"m":{"E":1e9,"G":400,"rho":3}},"sections":{"s":{"A":100,"Iz":2,"Iy":5,"J":3}},
	"supports":[{"nodes":0,"fix":"fixed"}],"analysis":{"type":"modal","modes":1,"frameDivisions":40}}`)
	near(t, "torsion", r.Modes[0].Omega, math.Pi/8*math.Sqrt(400*3/(3*7.0)), 1e-3)
	// A mass at the middle of a massless simple beam: ω² = 48EI/mL³.
	r = solveDyn(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[4,0]],"elements":[[0,1]],
	"materials":{"m":{"E":1000}},"sections":{"s":{"A":100,"Iz":2}},"supports":`+simple+`,
	"masses":[{"elements":0,"at":0.5,"m":7}],"analysis":{"type":"modal","modes":1}}`)
	near(t, "point mass", r.Modes[0].Omega, math.Sqrt(48*2000/(7*64.0)), 1e-9)
	// Rotational inertia at the end of a massless cantilever: ω² = EI/(J·L).
	r = solveDyn(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[4,0]],"elements":[[0,1]],
	"materials":{"m":{"E":1000}},"sections":{"s":{"A":100,"Iz":2}},"supports":`+clamped+`,
	"masses":[{"nodes":1,"J":[0,0,2]}],"analysis":{"type":"modal","modes":1}}`)
	near(t, "inertia", r.Modes[0].Omega, math.Sqrt(2000/(2*4.0)), 1e-9)
}

func chain(typ string, n int) string {
	var nodes, elems [][]float64
	for i := 0; i <= n; i++ {
		nodes = append(nodes, []float64{float64(i) / float64(n), 0})
		if i > 0 {
			elems = append(elems, []float64{float64(i - 1), float64(i)})
		}
	}
	return fmt.Sprintf(`"problem":"structural","elemType":"%s","nodes":%s,"elements":%s,"materials":{"m":{"E":100,"rho":4}},"sections":{"s":{"A":2}}`, typ, js(nodes), js(elems))
}

func TestModalOthers(t *testing.T) {
	// Axial modes of a clamped-free bar: π/2·√(E/ρ)/L.
	r := solveDyn(t, `{`+chain("BAR02", 60)+`,"supports":[{"nodes":0,"fix":"fixed"}],"analysis":{"type":"modal","modes":2}}`)
	near(t, "bar", r.Modes[0].Omega, math.Pi/2*5, 1e-4)
	near(t, "bar 2", r.Modes[1].Omega, 3*math.Pi/2*5, 1e-3)
	r = solveDyn(t, `{"problem":"structural","elemType":"BAR03","nodes":[[0,0],[1,0],[0.5,0]],"elements":[[0,1,2]],"materials":{"m":{"E":100,"rho":4}},
	"sections":{"s":{"A":2}},"supports":[{"nodes":0,"fix":"fixed"}],"analysis":{"type":"modal","modes":1}}`)
	near(t, "bar03", r.Modes[0].Omega, math.Pi/2*5, 5e-3)
	// Solids: a uniform motion has all the mass, consistent or lumped.
	for _, typ := range []string{"TR03", "TR06", "QU04", "QU08", "QU09"} {
		nodes, elems, _ := distorted(typ)
		for _, mass := range []string{"consistent", "lumped"} {
			r := solveDyn(t, fmt.Sprintf(`{"problem":"structural","elemType":"%s",%s,"materials":{"m":{"E":1000,"rho":5}},
			"sections":{"s":{"t":0.2}},"analysis":{"type":"modal","modes":2,"mass":"%s"}}`, typ, meshJSON(nodes, elems), mass))
			near(t, typ+" mass", r.TotalMass["x"], 1, 1e-9)
			near(t, typ+" mass y", r.TotalMass["y"], 1, 1e-9)
			if r.RigidBodyModes != 3 {
				t.Errorf("%s %s: %d rigid modes", typ, mass, r.RigidBodyModes)
			}
		}
	}
	// A cantilever of QU08 bends like a beam (slender: L/h = 20).
	var nodes []vec3
	var elems [][]int
	index := map[[2]int]int{}
	get := func(i, j int) int {
		k, ok := index[[2]int{i, j}]
		if !ok {
			k = len(nodes)
			index[[2]int{i, j}] = k
			nodes = append(nodes, vec3{float64(i) / 2, float64(j) / 2})
		}
		return k
	}
	for e := range 20 {
		i := 2 * e
		elems = append(elems, []int{get(i, 0), get(i+2, 0), get(i+2, 2), get(i, 2), get(i+1, 0), get(i+2, 1), get(i+1, 2), get(i, 1)})
	}
	r = solveDyn(t, `{"problem":"structural","elemType":"QU08",`+meshJSON(nodes, elems)+`,"materials":{"m":{"E":1200,"nu":0,"rho":1}},
	"supports":[{"nodes":{"x":0},"fix":"fixed"}],"analysis":{"type":"modal","modes":1}}`)
	near(t, "qu08", r.Modes[0].Omega, sq(1.8751040687)*math.Sqrt(100)/400, 1e-2)
}

// Every mode, against the dense solution, in a structure with repeated
// frequencies (a symmetric 3D column).
func TestModalAgainstDense(t *testing.T) {
	model := `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,4],[3,0,4]],"elements":[[0,1],[1,2]],
	"materials":{"m":{"E":1000,"rho":2}},"sections":{"s":{"shape":{"circle":0.5}}},"properties":[{"elements":1,"offset":[0,0.1,0.2]}],
	"supports":[{"nodes":0,"fix":"fixed"}],"analysis":{"type":"modal","modes":%d,"frameDivisions":6}}`
	model2 := `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,4]],"elements":[[0,1]],
	"materials":{"m":{"E":1000,"rho":2}},"sections":{"s":{"shape":{"circle":0.5}}},
	"supports":[{"nodes":0,"fix":"fixed"}],"analysis":{"type":"modal","modes":%d,"frameDivisions":16}}`
	for _, text := range []string{model, model2} {
		m, err := ParseJSON(fmt.Appendf(nil, text, 12))
		if err != nil {
			t.Fatal(err)
		}
		s := newSystem(m)
		if err := s.number(context.Background(), Options{}); err != nil {
			t.Fatal(err)
		}
		k, mass := s.matrices()
		dense := func(a *skyline[float64]) *mat.SymDense {
			d := mat.NewSymDense(a.n, nil)
			for j := 0; j < a.n; j++ {
				for i, v := range a.column(j) {
					d.SetSym(a.first[j]+i, j, v)
				}
			}
			return d
		}
		var ch mat.Cholesky
		ch.Factorize(dense(mass))
		var l mat.TriDense
		ch.LTo(&l)
		var li, a, b mat.Dense
		li.Inverse(&l)
		a.Mul(&li, dense(k))
		b.Mul(&a, li.T())
		sym := mat.NewSymDense(k.n, nil)
		for i := 0; i < k.n; i++ {
			for j := i; j < k.n; j++ {
				sym.SetSym(i, j, (b.At(i, j)+b.At(j, i))/2)
			}
		}
		var eig mat.EigenSym
		eig.Factorize(sym, false)
		want := eig.Values(nil)
		for _, n := range []int{1, 2, 3, 5, 12} {
			pairs, err := s.eigen(context.Background(), k, mass, n)
			if err != nil {
				t.Fatal(err)
			}
			for i, p := range pairs {
				near(t, fmt.Sprintf("λ%d of %d", i, n), p.lambda, want[i], 1e-7)
				for j, q := range pairs {
					w := 0.0
					if i == j {
						w = 1
					}
					if g := dot(p.phi, mass.mul(q.phi)); math.Abs(g-w) > 1e-6 {
						t.Errorf("φ%d·M·φ%d = %g", i, j, g)
					}
				}
			}
		}
	}
}

// The check must notice the modes that are left out.
func TestSturm(t *testing.T) {
	m, _ := ParseJSON([]byte(dynBeam(clamped, `[]`, `{"type":"modal","modes":5,"frameDivisions":20}`, "")))
	s := newSystem(m)
	if err := s.number(context.Background(), Options{}); err != nil {
		t.Fatal(err)
	}
	k, mass := s.matrices()
	pairs, err := s.eigen(context.Background(), k, mass, 5)
	if err != nil {
		t.Fatal(err)
	}
	missed, err := s.sturm(context.Background(), k, mass, append(append([]eigenpair{}, pairs[:2]...), pairs[3:]...), 4)
	if err != nil || missed != 1 {
		t.Errorf("missed %d (%v), want 1", missed, err)
	}
}

// oneDOF is a massless cantilever (k = 3EI/L³) with a mass at its end.
func oneDOF(loads, analysis, extra string) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[4,0]],"elements":[[0,1]],
	"materials":{"m":{"E":1000}},"sections":{"s":{"A":100,"Iz":2}},"supports":%s,"masses":[{"nodes":1,"m":2}],
	"loads":%s,"analysis":%s%s}`, clamped, loads, analysis, extra)
}

const kOne = 3 * 2000 / 64.0
const hist = `,"output":{"history":[{"nodes":1,"fields":["uy","vy","ay"]},{"elements":0,"fields":["Mz","Vy"]}]}`

func TestHarmonicOneDOF(t *testing.T) {
	w := math.Sqrt(kOne / 2)
	fn := w / (2 * math.Pi)
	for _, method := range []string{`"method":"modal","modes":2,"damping":{"ratio":0.05}`,
		fmt.Sprintf(`"method":"direct","damping":{"rayleigh":{"alpha":%g}}`, 2*0.05*w)} {
		an := fmt.Sprintf(`{"type":"harmonic","frequencies":[0,%g,%g,%g],%s}`, fn/2, fn, 2*fn, method)
		r := solveDyn(t, oneDOF(`[{"nodes":1,"fy":10}]`, an, hist))
		for i, beta := range []float64{0, 0.5, 1, 2} {
			d, ph := Amplification(beta, 0.05)
			u := 10 / kOne * d
			near(t, method+" u", r.History[0].Amplitude[i][0], u, 1e-5)
			near(t, "phase", r.History[0].Phase[i][0], -ph, 1e-4)
			near(t, "v", r.History[1].Amplitude[i][0], u*beta*w, 1e-5)
			near(t, "a", r.History[2].Amplitude[i][0], u*sq(beta*w), 1e-5)
			// The beam has no mass: the moment is that of k·u at the end.
			near(t, "M", r.History[3].Amplitude[i][0], kOne*u*4, 1e-5)
		}
		p := r.Summary.Peaks[0]
		near(t, "peak", *p.Frequency, fn, 1e-9)
		// Phases of the loads: two in quadrature.
		r = solveDyn(t, oneDOF(`[{"nodes":1,"fy":6},{"nodes":1,"fy":8,"phase":90}]`, an, hist))
		d, ph := Amplification(0.5, 0.05)
		near(t, "quadrature", r.History[0].Amplitude[1][0], 10/kOne*d, 1e-5)
		near(t, "quadrature phase", r.History[0].Phase[1][0], math.Atan2(8, 6)*180/math.Pi-ph, 1e-4)
		// Motion of the base: transmissibility of the absolute acceleration.
		an2 := strings.Replace(an, `"type"`, `"base":{"direction":"y","acceleration":3},"type"`, 1)
		r = solveDyn(t, oneDOF(`[]`, an2, strings.Replace(hist, `{"history"`, `{"absoluteAcceleration":true,"history"`, 1)))
		tr := 3 * math.Sqrt((1+sq(0.1*2))/(sq(1-4)+sq(0.1*2)))
		near(t, "transmissibility", r.History[2].Amplitude[3][0], tr, 1e-4)
		near(t, "relative", r.History[0].Amplitude[1][0], 3/(w*w)*d, 1e-4)
	}
}

func TestHarmonicDirectMatchesModal(t *testing.T) {
	loads := `[{"elements":0,"at":0.4,"fy":-10},{"elements":0,"qy":[1,3],"phase":40}]`
	out := `,"output":{"history":[{"nodes":1,"fields":["uy","rz"]},{"elements":0,"at":0.4,"fields":["uy"]}]}`
	an := `{"type":"harmonic","frequencies":{"from":0.05,"to":1,"steps":10},"frameDivisions":6,"damping":{"rayleigh":{"alpha":0.3,"beta":0.001}},`
	a := solveDyn(t, dynBeam(clamped, loads, an+`"method":"direct"}`, out))
	b := solveDyn(t, dynBeam(clamped, loads, an+`"method":"modal","modes":21}`, out))
	for s := range a.History {
		for i := range a.Frequencies {
			near(t, a.History[s].Field, b.History[s].Amplitude[i][0], a.History[s].Amplitude[i][0], 1e-6)
			near(t, "phase", b.History[s].Phase[i][0], a.History[s].Phase[i][0], 1e-5)
		}
	}
	for _, method := range []string{`"method":"direct"`, `"method":"modal","modes":1`} {
		w := math.Sqrt(kOne/2) / (2 * math.Pi)
		_, err := SolveJSON(context.Background(), []byte(oneDOF(`[{"nodes":1,"fy":1}]`, fmt.Sprintf(`{"type":"harmonic","frequencies":[%.17g],%s}`, w, method), "")), Options{})
		if _, ok := errors.AsType[*SolveError](err); !ok {
			t.Errorf("%s: undamped resonance: %v", method, err)
		}
	}
}

func TestTransientOneDOF(t *testing.T) {
	w := math.Sqrt(kOne / 2)
	xi := 0.05
	wd := w * math.Sqrt(1-xi*xi)
	step := func(x float64) float64 {
		return 10 / kOne * (1 - math.Exp(-xi*w*x)*(math.Cos(wd*x)+xi*w/wd*math.Sin(wd*x)))
	}
	dt := 2 * math.Pi / w / 200
	for name, c := range map[string]struct {
		method string
		tol    float64
	}{
		"direct":        {fmt.Sprintf(`"method":"direct","damping":{"rayleigh":{"alpha":%.12g}}`, 2*xi*w), 1e-2},
		"duhamel":       {`"method":"modal","modes":1,"damping":{"ratio":0.05}`, 1e-8},
		"newmark modal": {`"method":"modal","modes":1,"modalIntegration":"newmark","damping":{"ratio":0.05}`, 1e-2},
	} {
		an := fmt.Sprintf(`{"type":"transient","dt":%.12g,"steps":400,%s}`, dt, c.method)
		r := solveDyn(t, oneDOF(`[{"nodes":1,"fy":10}]`, an, hist))
		for _, i := range []int{50, 100, 333, 400} {
			want := step(r.Time[i])
			if math.Abs(r.History[0].Values[i][0]-want) > c.tol*0.2 {
				t.Errorf("%s: u(%g) = %g, want %g", name, r.Time[i], r.History[0].Values[i][0], want)
			}
			near(t, name+" M", r.History[3].Values[i][0], -(-kOne * r.History[0].Values[i][0] * 4), 1e-6)
		}
		near(t, name+" max", r.History[0].Max[0], step(math.Pi/wd), 1e-2)
		// Free vibration from u0 and v0.
		ini := `,"initial":[{"nodes":1,"u":{"uy":0.1},"v":{"uy":0.3}}]`
		r = solveDyn(t, oneDOF(`[]`, an, hist+ini))
		x := r.Time[300]
		want := math.Exp(-xi*w*x) * (0.1*math.Cos(wd*x) + (0.3+xi*w*0.1)/wd*math.Sin(wd*x))
		if math.Abs(r.History[0].Values[300][0]-want) > 3*c.tol*0.1 {
			t.Errorf("%s: free vibration %g, want %g", name, r.History[0].Values[300][0], want)
		}
		// The motion of the base is a load −m·ag.
		base := strings.Replace(an, `"type"`, `"base":{"direction":"y","function":"g","scale":-5},"type"`, 1)
		fn := `,"functions":{"g":{"type":"step"}}`
		r = solveDyn(t, oneDOF(`[]`, base, fn+strings.Replace(hist, `{"history"`, `{"absoluteAcceleration":true,"history"`, 1)))
		if got := r.History[0].Values[100][0]; math.Abs(got-step(r.Time[100])) > c.tol*0.2 {
			t.Errorf("%s: base %g, want %g", name, got, step(r.Time[100]))
		}
		// Absolute acceleration: starts at 0 (the mass does not feel the support yet).
		if a := r.History[2].Values[0][0]; name != "direct" && math.Abs(a) > 1e-9 {
			t.Errorf("%s: initial absolute acceleration %g", name, a)
		}
	}
}

func TestTransientBeam(t *testing.T) {
	loads := `[{"elements":0,"at":0.4,"fy":-10,"function":"pulse"},{"elements":0,"qy":[1,3],"function":"sine"},{"nodes":1,"fx":5},
	{"elements":0,"dT":10,"dTy":3,"function":"ramp"}]`
	fn := `,"functions":{"pulse":{"type":"table","t":[0,0.5,1],"v":[0,1,0],"after":0},"sine":{"type":"harmonic","frequency":0.3,"phase":20},
	"ramp":{"type":"ramp","t0":0.2,"t1":0.9},"ground":{"type":"table","dt":0.1,"v":[0,1,-1,0.5,0]}}`
	out := `,"output":{"every":5,"fields":[0,0.75,2],"history":[{"nodes":1,"fields":["uy","rz","ux"]},{"elements":0,"at":0.3,"fields":["uy","Mz","N"]}]}`
	an := `{"type":"transient","dt":0.002,"steps":1000,"frameDivisions":5,"base":{"direction":[1,2],"function":"ground","scale":2},
	"damping":{"rayleigh":{"alpha":0.5,"beta":0.002}},`
	a := solveDyn(t, dynBeam(clamped, loads, an+`"method":"direct"}`, fn+out))
	b := solveDyn(t, dynBeam(clamped, loads, an+`"method":"modal","modes":15}`, fn+out))
	if len(a.Time) != 201 || len(a.Snapshots) != 3 {
		t.Fatalf("%d times, %d snapshots", len(a.Time), len(a.Snapshots))
	}
	if len(b.Modes) != 15 || len(b.ModalCoords) != 201 {
		t.Errorf("modal coordinates: %d modes, %d steps", len(b.Modes), len(b.ModalCoords))
	}
	for s, x := range a.History {
		size := math.Max(math.Abs(x.Max[0]), math.Abs(x.Min[0]))
		for i := range a.Time {
			if d := math.Abs(x.Values[i][0] - b.History[s].Values[i][0]); d > 0.02*size {
				t.Errorf("%s at %g: direct %g, modal %g", x.Field, a.Time[i], x.Values[i][0], b.History[s].Values[i][0])
				break
			}
		}
	}
	// The snapshot and the history agree.
	last := a.Snapshots[2]
	near(t, "snapshot", last.Nodes["uy"][1], a.History[0].Values[200][0], 1e-9)
	k := 0
	for i, x := range last.Elements.X[0] {
		if math.Abs(x-1.2) < 1e-9 {
			k = i
		}
	}
	near(t, "Mz", last.Elements.Mz[0][k], a.History[4].Values[200][0], 1e-6)
	// Σ q·φ is the displacement.
	u := 0.0
	for i, q := range b.ModalCoords[200] {
		u += q * b.Modes[i].Shape["uy"][1]
	}
	near(t, "superposition", u, b.History[0].Values[200][0], 1e-9)
}

func TestTransientFree(t *testing.T) {
	// A free beam pushed at its centre: u = F·t²/2m.
	for _, method := range []string{`"method":"direct"`, `"method":"modal","modes":3`} {
		r := solveDyn(t, dynBeam(`[]`, `[{"nodes":"all","fx":60}]`, `{"type":"transient","dt":0.01,"steps":100,`+method+`}`,
			`,"output":{"history":[{"nodes":[0,1],"fields":["ux","vx"]}]}`))
		sum := (r.History[0].Values[100][0] + r.History[0].Values[100][1]) / 2
		near(t, method, sum, 120/1200.0/2, 1e-2)
	}
	// From the static solution nothing moves.
	r := solveDyn(t, dynBeam(clamped, `[{"elements":0,"qy":-10}]`, `{"type":"transient","dt":0.01,"steps":50,"initial":"static"}`, ""))
	h := r.History[0]
	near(t, "still", h.Values[50][0], -10*256/(8*2000.0), 1e-7)
	near(t, "still min", h.Min[0], h.Max[0], 1e-7)
	if len(r.Warnings) != 1 {
		t.Errorf("warnings: %v", r.Warnings)
	}
}

func TestNewmarkStability(t *testing.T) {
	run := func(dt float64, newmark, method string) error {
		_, err := SolveJSON(context.Background(), []byte(dynBeam(clamped, `[{"nodes":1,"fy":1}]`,
			fmt.Sprintf(`{"type":"transient","dt":%.12g,"steps":2000,"newmark":%s,%s}`, dt, newmark, method), "")), Options{})
		return err
	}
	explicit := `{"gamma":0.5,"beta":0}`
	err := run(1, explicit, `"method":"direct"`)
	var s *SolveError
	if !errors.As(err, &s) {
		t.Fatalf("got %v", err)
	}
	var limit float64
	i := strings.Index(s.Message, "≤ ")
	fmt.Sscanf(s.Message[i+len("≤ "):], "%g", &limit)
	if err := run(limit*0.99, explicit, `"method":"direct"`); err != nil {
		t.Error(err)
	}
	if err := run(1, explicit, `"method":"modal","modes":3,"modalIntegration":"newmark"`); err == nil {
		t.Error("modal Newmark out of its limit")
	}
	if err := run(1, `{"gamma":0.6,"beta":0.3025}`, `"method":"direct"`); err != nil {
		t.Error(err)
	}
	var v *ValidationError
	if err := run(1, `{"gamma":0.4,"beta":0.3}`, `"method":"direct"`); !errors.As(err, &v) {
		t.Error("gamma < 1/2 must be rejected")
	}
	// The bound is safe and not far: the true ω_max of the mesh.
	r := solveDyn(t, dynBeam(clamped, `[]`, `{"type":"modal","modes":12}`, ""))
	if lim := 2 / r.Modes[len(r.Modes)-1].Omega; limit > lim*1.001 || limit < lim/2 {
		t.Errorf("limit %g, with the true ω_max %g", limit, lim)
	}
}

func TestSDOF(t *testing.T) {
	w := 5.0
	f := make([]float64, 401)
	for i := range f {
		f[i] = 3 * float64(i) * 0.01 // a ramp: linear, so Duhamel is exact
	}
	s := SDOF{M: 2, K: 50, Xi: 0, Dt: 0.01, F: f}
	r, err := s.Duhamel()
	if err != nil {
		t.Fatal(err)
	}
	n, err := s.Newmark()
	if err != nil {
		t.Fatal(err)
	}
	for _, i := range []int{10, 200, 400} {
		x := r.T[i]
		near(t, "ramp", r.U[i], 3/50.0*(x-math.Sin(w*x)/w), 1e-9)
		near(t, "ramp Newmark", n.U[i], r.U[i], 1e-2)
	}
	// Rigid (K = 0): u = F·t²/2m; overdamped: no oscillation.
	one := []float64{2, 2, 2, 2, 2}
	r, _ = SDOF{M: 2, Dt: 0.5, F: one}.Duhamel()
	near(t, "rigid", r.U[4], 2, 1e-12)
	r, _ = SDOF{M: 1, K: 25, Xi: 1, Dt: 0.5, F: make([]float64, 3), U0: 1}.Duhamel()
	near(t, "critical", r.U[2], math.Exp(-5)*6, 1e-9)
	r, _ = SDOF{M: 1, K: 25, Dt: 0.5, Ag: []float64{-2, -2, -2}}.Duhamel()
	near(t, "ag", r.U[2], 2/25.0*(1-math.Cos(5)), 1e-9)
	for _, bad := range []SDOF{{}, {M: 1, K: 1, Dt: 1}, {M: 1, K: 1, Dt: 1, F: one, Ag: one}} {
		if _, err := bad.Duhamel(); err == nil {
			t.Errorf("%+v must fail", bad)
		}
	}
	if _, err := (SDOF{M: 1, K: 100, Dt: 1, F: one, Gamma: 0.5}).Newmark(); err == nil {
		t.Error("central differences out of their limit")
	}
	d, ph := Amplification(1, 0.05)
	near(t, "D", d, 10, 1e-12)
	near(t, "phase", ph, 90, 1e-12)
}

func TestDynamicValidation(t *testing.T) {
	tr := `{"type":"transient","dt":0.1,"steps":10%s}`
	for name, c := range map[string]struct{ model, path string }{
		"no dt":     {dynBeam(clamped, `[]`, `{"type":"transient","steps":3}`, ""), "analysis.dt"},
		"steps":     {dynBeam(clamped, `[]`, `{"type":"transient","dt":1,"steps":1e6}`, ""), "analysis.steps"},
		"modes":     {dynBeam(clamped, `[]`, `{"type":"harmonic","frequencies":[1]}`, ""), "analysis.modes"},
		"function":  {dynBeam(clamped, `[{"nodes":1,"fy":1,"function":"f"}]`, fmt.Sprintf(tr, ""), ""), "loads[0].function"},
		"phase":     {dynBeam(clamped, `[{"nodes":1,"fy":1,"phase":3}]`, fmt.Sprintf(tr, ""), ""), "loads[0].phase"},
		"base":      {dynBeam(clamped, `[]`, fmt.Sprintf(tr, `,"base":{"direction":"z","function":"f"}`), ""), "analysis.base.direction"},
		"base f":    {dynBeam(clamped, `[]`, fmt.Sprintf(tr, `,"base":{"direction":"x","function":"f"}`), ""), "analysis.base.function"},
		"table":     {dynBeam(clamped, `[]`, fmt.Sprintf(tr, ""), `,"functions":{"f":{"type":"table","t":[0,0],"v":[1,2]}}`), "functions.f.t"},
		"ratios":    {dynBeam(clamped, `[]`, fmt.Sprintf(tr, `,"damping":{"ratios":[0.1]}`), ""), "analysis.damping.ratios"},
		"field":     {dynBeam(clamped, `[]`, fmt.Sprintf(tr, ""), `,"output":{"history":[{"nodes":1,"fields":["uz"]}]}`), "output.history[0].fields"},
		"elem":      {dynBeam(clamped, `[]`, fmt.Sprintf(tr, ""), `,"output":{"history":[{"elements":0,"fields":["My"]}]}`), "output.history[0].fields"},
		"initial":   {dynBeam(clamped, `[]`, fmt.Sprintf(tr, ""), `,"initial":[{"nodes":1,"u":{"uz":1}}]`), "initial[0].u.uz"},
		"unknown":   {dynBeam(clamped, `[]`, fmt.Sprintf(tr, `,"metod":"modal"`), ""), "analysis.metod"},
		"static":    {dynBeam(clamped, `[]`, `{"type":"static","dt":1}`, ""), "analysis.dt"},
		"prescribe": {dynBeam(`[{"nodes":0,"fix":{"ux":1,"uy":0,"rz":0}}]`, `[]`, `{"type":"harmonic","frequencies":[1],"method":"direct"}`, ""), "supports"},
		"thermal":   {dynBeam(clamped, `[]`, `{"type":"thermalTransient"}`, ""), "analysis.type"},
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
	// Without mass there is nothing to analyse.
	_, err := SolveJSON(context.Background(), []byte(strings.Replace(dynBeam(clamped, `[]`, `{"type":"modal"}`, ""), `,"rho":3`, "", 1)), Options{})
	if _, ok := errors.AsType[*SolveError](err); !ok {
		t.Errorf("no mass: %v", err)
	}
}

// dynamics_FRAME02 and dynamics_TRUSS02 of sopy_fem.
func TestSopyDynamics(t *testing.T) {
	x := []float64{0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.85, 0.9, 0.95, 1}
	var nodes, elems [][]float64
	for i, v := range x {
		nodes = append(nodes, []float64{v, 0})
		if i > 0 {
			elems = append(elems, []float64{float64(i - 1), float64(i)})
		}
	}
	model := fmt.Sprintf(`{"problem":"structural","elemType":"FRAME02","nodes":%s,"elements":%s,
	"materials":{"m":{"E":70e9,"rho":2500}},"sections":{"s":{"shape":{"rect":[0.04,0.004]}}},
	"supports":[{"nodes":[0,1],"fix":"fixed"}],"masses":[{"elements":[9,10,11],"mPerLength":1.3}],
	"analysis":{"type":"modal","modes":1,"frameDivisions":1}}`, js(nodes), js(elems))
	// Its data.res.json is of the beam without the masses of data.json; running
	// sopy_fem with them gives 2.558 Hz.
	r := solveDyn(t, model)
	near(t, "f FRAME02", r.Modes[0].F, 2.558, 3e-4)
	r = solveDyn(t, strings.Replace(model, `"mPerLength":1.3`, `"mPerLength":0`, 1))
	near(t, "f FRAME02 without masses", r.Modes[0].F, 4.221, 1.5e-4)
	near(t, "mode FRAME02", r.Modes[0].Shape["uy"][2], 6.8658e-2, 1e-3)
	r = solveDyn(t, `{"problem":"structural","elemType":"TRUSS02","nodes":[[0,0],[1,1],[1,0]],"elements":[[0,1],[1,2]],
	"materials":{"m":{"E":20000,"rho":6000}},"sections":{"s":{"A":0.001}},"supports":[{"nodes":[0,2],"fix":"pinned"}],
	"analysis":{"type":"modal","modes":1}}`)
	near(t, "f TRUSS02", r.Modes[0].F, 0.159, 4e-3)
	near(t, "mode TRUSS02", math.Abs(r.Modes[0].Shape["ux"][1]), 4.3371e-1, 1e-4)
	near(t, "mode TRUSS02 y", math.Abs(r.Modes[0].Shape["uy"][1]), 1.3785e-1, 1e-4)
}

func BenchmarkModal(b *testing.B) {
	m := []byte(strings.Replace(strings.Replace(plate(60), `"E":1000`, `"E":1000,"rho":1`, 1), `"loads"`, `"analysis":{"type":"modal","modes":10},"loads"`, 1))
	for b.Loop() {
		if _, err := SolveJSON(context.Background(), m, Options{}); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkTransient(b *testing.B) {
	for _, method := range []string{`"method":"direct"`, `"method":"modal","modes":6`} {
		b.Run(method, func(b *testing.B) {
			m := []byte(dynBeam(clamped, `[{"nodes":1,"fy":1}]`, `{"type":"transient","dt":0.01,"steps":2000,"frameDivisions":20,`+method+`}`, ""))
			for b.Loop() {
				if _, err := SolveJSON(context.Background(), m, Options{}); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// A model can be solved again: the analysis leaves its loads as they were.
func TestSolveTwice(t *testing.T) {
	m, err := ParseJSON([]byte(dynBeam(clamped, `[{"elements":0,"at":0.4,"fy":-10,"function":"f"},{"elements":0,"dT":10}]`,
		`{"type":"transient","dt":0.01,"steps":20}`, `,"functions":{"f":{"type":"ramp"}},"output":{"fields":"last","history":[{"elements":0,"fields":["Mz","N"]}]}`)))
	if err != nil {
		t.Fatal(err)
	}
	var out [2]string
	for i := range out {
		r, err := Solve(context.Background(), m, Options{})
		if err != nil {
			t.Fatal(err)
		}
		r.TimeMs = 0
		out[i] = js(r)
	}
	if out[0] != out[1] {
		t.Error("the second solution is different")
	}
}

// The two bending planes of a 3D beam, with an orientation of its own.
func TestModalTwoPlanes(t *testing.T) {
	r := solveDyn(t, `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[4,0,0]],"elements":[[0,1]],
	"materials":{"m":{"E":1e6,"rho":3}},"sections":{"s":{"A":100,"Iz":2,"Iy":5,"J":1e4}},
	"supports":[{"nodes":0,"fix":"fixed"}],"analysis":{"type":"modal","modes":2,"frameDivisions":16}}`)
	for i, inertia := range []float64{2, 5} {
		near(t, "plane", r.Modes[i].Omega, sq(1.8751040687)/16*math.Sqrt(1e6*inertia/300), 1e-5)
	}
	if math.Abs(r.Modes[0].Shape["uz"][1]) < 1e-3 || math.Abs(r.Modes[1].Shape["uy"][1]) < 1e-3 {
		t.Error("the weak plane is the vertical one")
	}
}

// Once the vibration is damped, the supports carry all the mass that the base
// accelerates, that of the supported nodes included.
func TestReactionsOfMovingBase(t *testing.T) {
	r := solveDyn(t, dynBeam(clamped, `[]`, `{"type":"transient","dt":0.05,"steps":4000,"frameDivisions":2,
	"base":{"direction":"y","function":"g","scale":3},"damping":{"rayleigh":{"alpha":2}}}`,
		`,"functions":{"g":{"type":"step"}},"masses":[{"nodes":0,"m":50}],"output":{"fields":"last","every":4000,"history":[{"nodes":1,"fields":["uy"]}]}`))
	s := r.Snapshots[0]
	near(t, "R", s.Reactions["fy"]["0"], 3*(1200+50), 1e-5)
	near(t, "M", s.Reactions["mz"]["0"], 3*1200*2, 1e-5)
	near(t, "u", s.Nodes["uy"][1], -3*300*256/(8*2000.0), 1e-5)
}

// A constant factor, from the static solution: the same fields as a static
// analysis with the loads scaled, for every kind of load.
func TestScaledLoads(t *testing.T) {
	loads := `[{"elements":0,"qy":[-10,%[1]g],"function":"k"},{"elements":0,"at":0.4,"fy":7,"mz":2,"function":"k"},{"elements":0,"dT":10,"dTy":3,"function":"k"}]`
	dyn := solveDyn(t, dynBeam(clamped, fmt.Sprintf(loads, 4.0), `{"type":"transient","dt":0.01,"steps":10,"initial":"static"}`,
		`,"functions":{"k":{"type":"table","dt":1,"v":[0.5,0.5]}},"output":{"fields":"last","history":[{"elements":0,"at":0.2,"fields":["Mz","Vy","N","uy"]}]}`))
	st := solve(t, beam(clamped, `[{"elements":0,"qy":[-5,2]},{"elements":0,"at":0.4,"fy":3.5,"mz":1},{"elements":0,"dT":5,"dTy":1.5}]`, ""))
	a, b := dyn.Snapshots[0].Elements, st.Elements
	for i := range b.X[0] {
		near(t, "Mz", a.Mz[0][i], b.Mz[0][i], 1e-6)
		near(t, "Vy", a.Vy[0][i], b.Vy[0][i], 1e-6)
		near(t, "uy", a.Uy[0][i], b.Uy[0][i], 1e-6)
		near(t, "N", a.N[0][i], b.N[0][i], 1e-6)
	}
	k := 2 // the station at 0.2 of the length
	for i, want := range []float64{b.Mz[0][k], b.Vy[0][k], b.N[0][k], b.Uy[0][k]} {
		near(t, "history", dyn.History[i].Values[10][0], want, 1e-6)
	}
}

func TestRayleighFromFrequencies(t *testing.T) {
	r := rayleighFrom(1.5, 0.02, 9, 0.05)
	for f, want := range map[float64]float64{1.5: 0.02, 9: 0.05} {
		w := 2 * math.Pi * f
		near(t, "ξ", r.Alpha/(2*w)+r.Beta*w/2, want, 1e-12)
	}
}

func TestTimeFunctions(t *testing.T) {
	seven := 7.0
	table := &timeFunction{kind: "table", t: []float64{1, 2, 4}, v: []float64{3, 5, 1}, after: &seven}
	even := &timeFunction{kind: "table", dt: 0.1, v: []float64{0, 1, 3}}
	for _, c := range []struct {
		f    *timeFunction
		t, v float64
	}{
		{table, 0.5, 0}, {table, 1, 3}, {table, 1.5, 4}, {table, 2, 5}, {table, 3, 3}, {table, 4, 1}, {table, 4.1, 7},
		{even, 0, 0}, {even, 0.05, 0.5}, {even, 0.1, 1}, {even, 0.15, 2}, {even, 0.2, 3}, {even, 9, 3},
		{&timeFunction{kind: "ramp", t0: 1, t1: 3}, 2, 0.5}, {&timeFunction{kind: "ramp", t0: 1, t1: 3}, 5, 1},
		{&timeFunction{kind: "step", t0: 1}, 0.9, 0}, {&timeFunction{kind: "step", t0: 1}, 1, 1},
		{&timeFunction{kind: "harmonic", freq: 2, phase: 90}, 0.25, -1}, {nil, 3, 1},
	} {
		near(t, "f(t)", c.f.at(c.t), c.v, 1e-12)
	}
}

// A mode that the start vectors cannot reach (two parts that do not touch, and
// vectors on only one of them) is noticed, and found.
func TestMissedMode(t *testing.T) {
	m, err := ParseJSON([]byte(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[4,0],[0,9],[4,9]],"elements":[[0,1],[2,3]],
	"materials":{"a":{"E":1000,"rho":3},"b":{"E":900,"rho":3}},"sections":{"s":{"A":100,"Iz":2}},
	"properties":[{"elements":0,"material":"a"},{"elements":1,"material":"b"}],
	"supports":[{"nodes":[0,2],"fix":"fixed"}],"analysis":{"type":"modal","modes":2,"frameDivisions":12}}`))
	if err != nil {
		t.Fatal(err)
	}
	s := newSystem(m)
	if err := s.number(context.Background(), Options{}); err != nil {
		t.Fatal(err)
	}
	s.denseMax = 0
	k, mass := s.matrices()
	calls := 0
	s.start = func(x [][]float64) {
		if calls++; calls > 1 {
			return
		}
		for _, v := range x {
			for e, d := range s.dofOf {
				if n := d / 6; n == 3 || n >= 4+11 { // the second beam
					v[e] = 0
				}
			}
		}
	}
	pairs, err := s.eigen(context.Background(), k, mass, 2)
	if err != nil {
		t.Fatal(err)
	}
	unit := sq(1.8751040687) / 16
	near(t, "first", pairs[0].omega(), unit*math.Sqrt(1800/300.0), 1e-4)
	near(t, "second", pairs[1].omega(), unit*math.Sqrt(2000/300.0), 1e-4)
	if calls < 2 {
		t.Error("the missed mode was not noticed")
	}
}

// A mass inside an element, without a node of its own: m·NᵀN on the cantilever of
// one element, and in 3D, in both planes and with an offset, the limit of many
// divisions is that of a mass on a node.
func TestMassWithoutNode(t *testing.T) {
	r := solveDyn(t, strings.Replace(oneDOF(`[]`, `{"type":"modal","modes":2,"frameDivisions":1}`, ""), `{"nodes":1,"m":2}`, `{"elements":0,"at":0.5,"m":2,"internalNode":false}`, 1))
	// One element: N = (1/2, −L/8) for w and θ at the end; a single finite mode: ω² = 1/(m·N·K⁻¹·Nᵀ).
	flex := 0.25*64/(3*2000.0) - 2*0.5*0.5*16/(2*2000.0) + 0.25*4/2000.0
	found := false
	for _, m := range r.Modes {
		found = found || math.Abs(m.Omega/math.Sqrt(1/(2*flex))-1) < 1e-9
	}
	if !found {
		t.Errorf("modes %v, want %g", r.Modes, math.Sqrt(1/(2*flex)))
	}
	if r.FreeDOFs != 3 {
		t.Errorf("%d equations", r.FreeDOFs)
	}
	model := `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[4,0,0]],"elements":[[0,1]],"materials":{"m":{"E":1e5,"rho":1}},
	"sections":{"s":{"A":1,"Iz":2,"Iy":5,"J":3}},"properties":[{"elements":0,"offset":[0,0.1,0.2]}],"supports":[{"nodes":0,"fix":"fixed"}],
	"masses":[{"elements":0,"at":0.37,"m":20%s}],"analysis":{"type":"modal","modes":5,"frameDivisions":%d}}`
	// On a cut the two are the same; inside an element, almost (the axial force has
	// a jump there, that the element cannot follow).
	var b *Result
	for at, tol := range map[string]float64{"0.5": 1e-9, "0.37": 1e-2} {
		model := strings.Replace(model, "0.37", at, 1)
		a := solveDyn(t, fmt.Sprintf(model, "", 60))
		b = solveDyn(t, fmt.Sprintf(model, `,"internalNode":false`, 60))
		for i := range a.Modes {
			near(t, "mode at "+at, b.Modes[i].Omega, a.Modes[i].Omega, tol)
		}
	}
	near(t, "mass", b.TotalMass["z"], 24, 1e-9)
}
