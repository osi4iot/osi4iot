package fem

import (
	"context"
	"encoding/json"
	"math"
	"math/rand/v2"
	"strings"
	"testing"
	"time"
)

// The forces of an elastoplastic shell without its tangent (the explicit method) are those with it, elastic and
// yielding, thin and thick, from states that have yielded before.
func TestShellJ2ForcesAlone(t *testing.T) {
	for _, extra := range []string{"", `,"shearDeformation":true`} {
		m := shellJ2Model(t, extra)
		el := m.elems[0]
		a, b := m.newShellJ2(el), m.newShellJ2(el)
		rng := rand.New(rand.NewPCG(3, 5))
		ul := make([]float64, 18)
		for step := range 12 {
			for i := range ul {
				ul[i] += 4e-4 * (rng.Float64() - 0.3) * float64(1+step%3)
			}
			kt := make([]float64, 18*18)
			fa := a.evalLocal(ul, 1, kt)
			fb := b.evalLocal(ul, 1, nil)
			big := 0.0
			for _, x := range fa {
				big = math.Max(big, math.Abs(x))
			}
			for i := range 18 {
				if math.Abs(fa[i]-fb[i]) > 1e-9*big {
					t.Fatalf("%s step %d: f[%d] = %g alone, %g with the tangent", extra, step, i, fb[i], fa[i])
				}
			}
			for p := range 3 {
				for q := range a.trial[p] {
					if a.yielded[p][q] != b.yielded[p][q] || math.Abs(a.trial[p][q].alpha-b.trial[p][q].alpha) > 1e-12 {
						t.Fatalf("%s step %d: the state of point %d/%d differs", extra, step, p, q)
					}
				}
			}
			a.commit()
			b.commit()
		}
		yielded := false
		for p := range 3 {
			for _, y := range a.ever[p] {
				yielded = yielded || y
			}
		}
		if !yielded {
			t.Errorf("%s: no point yielded", extra)
		}
	}
}

// solveExplicit parses and solves a model given as a map.
func solveExplicit(t *testing.T, model map[string]any, opt Options) (*Model, *Result) {
	t.Helper()
	data, _ := json.Marshal(model)
	m, err := ParseJSON(data)
	if err != nil {
		t.Fatal(err)
	}
	r, err := Solve(t.Context(), m, opt)
	if err != nil {
		t.Fatal(err)
	}
	return m, r
}

// stripModel is a cantilever strip of SHELL3D, 0.6 × 0.06 m in z = 0, clamped at x = 0, with 10 N down on each of its
// free corners.
func stripModel(method string, dt float64, steps int) map[string]any {
	nodes, elems := stripGrid(8, 1, 0.6, 0.06)
	var ns [][]float64
	var es [][]int
	_ = json.Unmarshal([]byte(nodes), &ns)
	_ = json.Unmarshal([]byte(elems), &es)
	analysis := map[string]any{"type": "transient", "geometry": "nonlinear", "dt": dt, "steps": steps}
	if method != "" {
		analysis["method"] = method
	}
	return map[string]any{"problem": "structural", "elemType": "SHELL3D", "nodes": ns, "elements": es,
		"materials": map[string]any{"steel": map[string]any{"E": 2e11, "nu": 0.3, "rho": 7850}},
		"sections":  map[string]any{"s": map[string]any{"t": 0.004}},
		"supports":  []any{map[string]any{"nodes": map[string]any{"x": 0}, "fix": "fixed"}},
		"loads":     []any{map[string]any{"nodes": map[string]any{"x": 0.6}, "fz": -10}},
		"analysis":  analysis,
		"output":    map[string]any{"history": []any{map[string]any{"nodes": 8, "fields": []string{"uz"}}}},
	}
}

// The explicit method follows the vibration of a cantilever strip under a sudden load as the energy-conserving
// implicit scheme does with a small step: the same tip motion over its first period, about twice the static
// deflection at its peak; it takes substeps below the stable step and keeps the balance of energy.
func TestExplicitStrip(t *testing.T) {
	const T1 = 0.105 // about the period of the first mode (3.516/2π·√(EI/(m·L⁴)) = 9.5 Hz)
	steps := 60
	_, ri := solveExplicit(t, stripModel("", T1/float64(steps), steps), Options{})
	_, re := solveExplicit(t, stripModel("explicit", T1/float64(steps), steps), Options{})
	if re.Explicit == nil || re.Explicit.Dt > re.Explicit.Stable || re.Explicit.Substeps < 2 {
		t.Fatalf("explicit %+v", re.Explicit)
	}
	wi, we := ri.History[0].Values, re.History[0].Values
	peak := 0.0
	for _, v := range wi {
		peak = math.Max(peak, math.Abs(v[0]))
	}
	worst := 0.0
	for i := range wi {
		worst = math.Max(worst, math.Abs(we[i][0]-wi[i][0]))
	}
	if worst > 0.03*peak {
		t.Errorf("the tip of the explicit strip departs by %.3g from the implicit one (peak %.3g)", worst, peak)
	}
	// the static deflection of the strip: F·L³/(3EI), F = 20 N (its two corners)
	static := 20 * math.Pow(0.6, 3) / (3 * 2e11 * 0.06 * math.Pow(0.004, 3) / 12 / (1 - 0.09))
	if peak < 1.8*static || peak > 2.15*static {
		t.Errorf("the peak %.4g is not about twice the static deflection %.4g", peak, static)
	}
	if b := re.Energy.Balance; b > 0.01 {
		t.Errorf("balance of energy %.3g", b)
	}
}

// Two plates of shells meet: the moving one stops on the fixed one at the sum of their half thicknesses (no
// penetration but that of the penalty) and bounces back, slower (the damping of the contact).
func TestExplicitPlatesMeet(t *testing.T) {
	const th, gap, v0 = 0.002, 0.004, 2.0
	nodes, elems := stripGrid(4, 4, 0.1, 0.1)
	var ns [][]float64
	var es [][]int
	_ = json.Unmarshal([]byte(nodes), &ns)
	_ = json.Unmarshal([]byte(elems), &es)
	n := len(ns)
	var all [][]float64
	for _, p := range ns {
		all = append(all, []float64{p[0], p[1], 0})
	}
	for _, p := range ns {
		all = append(all, []float64{p[0], p[1], gap})
	}
	var els [][]int
	var lower, upper []int
	for k, e := range es {
		els = append(els, e)
		lower = append(lower, k)
	}
	for k, e := range es {
		els = append(els, []int{e[0] + n, e[1] + n, e[2] + n})
		upper = append(upper, len(es)+k)
	}
	var fixed, moving []int
	for i := range n {
		fixed = append(fixed, i)
		moving = append(moving, n+i)
	}
	T := 0.004
	model := map[string]any{"problem": "structural", "elemType": "SHELL3D", "nodes": all, "elements": els,
		"materials":   map[string]any{"steel": map[string]any{"E": 2e11, "nu": 0.3, "rho": 7850}},
		"sections":    map[string]any{"s": map[string]any{"t": th}},
		"elementSets": map[string]any{"lower": lower, "upper": upper},
		"supports":    []any{map[string]any{"nodes": fixed, "fix": "fixed"}},
		"contacts":    []any{map[string]any{"slave": map[string]any{"elements": "upper"}, "master": map[string]any{"elements": "lower"}}},
		"initial":     []any{map[string]any{"nodes": moving, "v": map[string]any{"uz": -v0}}},
		"analysis":    map[string]any{"type": "transient", "geometry": "nonlinear", "method": "explicit", "dt": T / 80, "steps": 80},
		"output":      map[string]any{"history": []any{map[string]any{"nodes": n + 12, "fields": []string{"uz", "vz"}}}},
	}
	_, r := solveExplicit(t, model, Options{})
	lowest, last := math.Inf(1), 0.0
	for _, v := range r.History[0].Values {
		lowest = math.Min(lowest, gap+v[0])
	}
	last = r.History[1].Values[len(r.History[1].Values)-1][0]
	if lowest < 0.97*th || lowest > 1.05*th {
		t.Errorf("the plates came to %.4g apart, their half thicknesses add to %g", lowest, th)
	}
	if last <= 0.3*v0 || last >= v0 {
		t.Errorf("the plate bounces back at %.3g m/s (it came at %g)", last, v0)
	}
	if b := r.Energy.Balance; b > 0.01 {
		t.Errorf("balance of energy %.3g", b)
	}
}

// A small square tube crushed by its head: plastic, its walls on each other; its animation is that of the run kept
// (not solved again), with the plastic strain and the contact in each frame.
func TestExplicitTubeCrush(t *testing.T) {
	const b, L, th, crush = 0.04, 0.06, 0.001, 0.03
	model, _ := squareTubeX(b, L, th, 6, 9, crush, crush/5, 20)
	model["output"] = map[string]any{"fields": []float64{0, 0.0006, 0.0012, 0.0018, 0.0024, 0.003, 0.0036, 0.0042, 0.0048, 0.0054, 0.006}}
	data, _ := json.Marshal(model)
	m, err := ParseJSON(data)
	if err != nil {
		t.Fatal(err)
	}
	begin := time.Now()
	r, err := Solve(t.Context(), m, Options{KeepForViewer: true})
	if err != nil {
		t.Fatal(err)
	}
	solved := time.Since(begin)
	if !r.Convergence.Converged || r.Energy.Balance > 0.01 {
		t.Errorf("converged %v, balance %.3g", r.Convergence.Converged, r.Energy.Balance)
	}
	if f := r.Explicit.Drive[len(r.Explicit.Drive)-1][2]; f >= 0 {
		t.Errorf("the head pulls: %g", f)
	}
	if r.Plastic.MaxPlasticStrain < 0.05 || r.Contact.Pairs[0].Active == 0 {
		t.Errorf("plastic strain %g, %d points in contact", r.Plastic.MaxPlasticStrain, r.Contact.Pairs[0].Active)
	}
	begin = time.Now()
	u, err := UpdateViewer(t.Context(), m, Options{}, map[string]any{"animation": map[string]any{"frames": 11},
		"fields": []any{"Shell_Top_Von_Mises", "Plastic_Strain", "Contact_Pressure", "Shell_Nx'", "Shell_My'"}})
	if err != nil {
		t.Fatal(err)
	}
	if took := time.Since(begin); took > solved/2 {
		t.Errorf("the export took %v, the solution %v: it solved the model again", took, solved)
	}
	if u.Animation == nil || u.Animation.Kind != "transient" || len(u.Animation.Frames) != 11 {
		t.Fatalf("animation %+v", u.Animation)
	}
	fields := map[string]bool{}
	for _, f := range u.Fields {
		fields[f.ResultName] = true
	}
	for _, name := range []string{"Shell_Top_Von_Mises", "Plastic_Strain", "Contact_Pressure", "Shell_Nx'", "Shell_My'"} {
		if !fields[name] {
			t.Errorf("the frames have no %s", name)
		}
	}
	if fields["Shell_Mx'"] || fields["Von_Mises"] {
		t.Errorf("fields not asked for: %v", fields)
	}
	// without fields, a smaller message: no forces
	if u, err = UpdateViewer(t.Context(), m, Options{}, map[string]any{"animation": map[string]any{"frames": 11}}); err != nil {
		t.Fatal(err)
	}
	for _, f := range u.Fields {
		if f.ResultName == "Shell_Nx'" {
			t.Error("the frames have Shell_Nx without asking for it")
		}
	}
}

func TestExplicitErrors(t *testing.T) {
	strip := stripModel("explicit", 1e-3, 10)
	cases := []struct {
		change func(map[string]any)
		want   string
	}{
		{func(m map[string]any) { m["analysis"].(map[string]any)["geometry"] = "linear" }, "geometry nonlinear"},
		{func(m map[string]any) { m["analysis"].(map[string]any)["motion"] = "nope" }, `no function "nope"`},
		{func(m map[string]any) { m["analysis"].(map[string]any)["type"] = "static" }, "method"},
	}
	for _, c := range cases {
		model := map[string]any{}
		data, _ := json.Marshal(strip)
		_ = json.Unmarshal(data, &model)
		c.change(model)
		data, _ = json.Marshal(model)
		_, err := ParseJSON(data)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("want %q, got %v", c.want, err)
		}
	}
	// what the method does not take of the frames
	_, err := ParseJSON([]byte(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[1,0,0],[2,0,0]],"elements":[[0,1],[1,2]],
		"materials":{"m":{"E":2e11,"nu":0.3,"rho":7850}},"sections":{"s":{"A":1e-3,"Iy":1e-6,"Iz":1e-6,"J":1e-6}},
		"properties":[{"elements":[0],"material":"m","section":"s","plasticHinges":{"Mp":1e3}},{"elements":[1],"material":"m","section":"s"}],
		"supports":[{"nodes":0,"fix":"fixed"},{"nodes":2,"fix":"fixed"}],"analysis":{"type":"transient","geometry":"nonlinear","method":"explicit","dt":1e-3,"steps":5}}`))
	if err == nil || !strings.Contains(err.Error(), "no plastic hinges") {
		t.Errorf("plastic hinges: %v", err)
	}
}

// squareTubeX is a square tube of SHELL3D, b wide, L long and t thick, perSide elements along each side and along
// along it, with a small dent near its head (the trigger), held at its foot; its head goes down by crush in the time T
// (explicit method, steps of the results), smoothly at first.
func squareTubeX(b, L, t float64, perSide, along int, crush, T float64, steps int) (map[string]any, []int) {
	var nodes [][]float64
	around := 4 * perSide
	for j := 0; j <= along; j++ {
		z := L * float64(j) / float64(along)
		for i := 0; i < around; i++ {
			side, s := i/perSide, float64(i%perSide)/float64(perSide)
			var x, y float64
			switch side {
			case 0:
				x, y = -b/2+b*s, -b/2
			case 1:
				x, y = b/2, -b/2+b*s
			case 2:
				x, y = b/2-b*s, b/2
			case 3:
				x, y = -b/2, b/2-b*s
			}
			// a trigger: the faces bulge in and out near the top, alternately
			w := 0.0
			if zz := L - z; zz < 0.3*L {
				w = 0.02 * t * math.Sin(math.Pi*s) * math.Cos(math.Pi*zz/(0.1*L))
				if side%2 == 1 {
					w = -w
				}
			}
			switch side {
			case 0:
				y -= w
			case 1:
				x += w
			case 2:
				y += w
			case 3:
				x -= w
			}
			nodes = append(nodes, []float64{x, y, z})
		}
	}
	var els [][]int
	for j := 0; j < along; j++ {
		for i := 0; i < around; i++ {
			a, c := j*around+i, j*around+(i+1)%around
			if (i+j)%2 == 0 {
				els = append(els, []int{a, c, c + around}, []int{a, c + around, a + around})
			} else {
				els = append(els, []int{a, c, a + around}, []int{c, c + around, a + around})
			}
		}
	}
	var bottom, top []int
	for i := 0; i < around; i++ {
		bottom = append(bottom, i)
		top = append(top, along*around+i)
	}
	return map[string]any{"problem": "structural", "elemType": "SHELL3D", "nodes": nodes, "elements": els,
		"materials":  map[string]any{"al": map[string]any{"E": 70e9, "nu": 0.3, "rho": 2700 * 100}},
		"sections":   map[string]any{"s": map[string]any{"t": t}},
		"properties": []any{map[string]any{"elements": "all", "plasticity": map[string]any{"fy": 200e6, "hardening": 200e6}}},
		"supports": []any{map[string]any{"nodes": bottom, "fix": "fixed"},
			map[string]any{"nodes": top, "fix": map[string]any{"ux": 0, "uy": 0, "uz": -crush, "rx": 0, "ry": 0, "rz": 0}}},
		"contacts":  []any{map[string]any{"self": map[string]any{"elements": "all"}, "friction": 0.2}},
		"functions": map[string]any{"motion": smooth(T)},
		"analysis": map[string]any{"type": "transient", "geometry": "nonlinear", "method": "explicit", "dt": T / float64(steps), "steps": steps, "motion": "motion",
			"damping": map[string]any{"rayleigh": map[string]any{"alpha": 0, "beta": 0}}},
		"output": map[string]any{"fields": []float64{T / 2, T}},
	}, top
}

// smooth is the motion of the head: its speed reached in the first 8 % of the time, then constant.
func smooth(T float64) map[string]any {
	tr := 0.08 * T
	var ts, vs []float64
	for i := 0; i <= 16; i++ {
		t := tr * float64(i) / 16
		ts = append(ts, t)
		vs = append(vs, t*t/(2*tr)/(T-tr/2))
	}
	ts = append(ts, T)
	vs = append(vs, 1)
	return map[string]any{"type": "table", "t": ts, "v": vs}
}

// A run that its time limit stops is shown up to the instant reached: the one kept, not solved again with less time,
// also when nothing but the start had been kept (the viewer failed there).
func TestExplicitStopped(t *testing.T) {
	const b, L, th, crush = 0.05, 0.1, 0.0012, 0.05
	for _, animation := range []any{nil, map[string]any{"animation": false}} {
		model, _ := squareTubeX(b, L, th, 12, 24, crush, crush/5, 400)
		data, _ := json.Marshal(model)
		m, err := ParseJSON(data)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 1500*time.Millisecond)
		r, err := Solve(ctx, m, Options{KeepForViewer: true})
		cancel()
		if err != nil {
			t.Fatal(err)
		}
		if r.Convergence.Converged || !r.Convergence.TimedOut || len(r.Warnings) == 0 {
			t.Fatalf("it should have stopped: %+v %v", r.Convergence, r.Warnings)
		}
		last := r.Snapshots[len(r.Snapshots)-1].Time
		if want := r.Convergence.Load * 400 * m.dyn.dt; math.Abs(last-want) > 1e-9 {
			t.Errorf("the last instant is %g, it reached %g", last, want)
		}
		begin := time.Now()
		x, err := ExportViewer(t.Context(), m, Options{}, animation)
		if err != nil || len(x.GLB) == 0 {
			t.Fatalf("not shown: %v", err)
		}
		if took := time.Since(begin); took > time.Second {
			t.Errorf("the export took %v: it solved the model again", took)
		}
		// and solved by the export itself, stopped too
		kept.Lock()
		kept.runs = nil
		kept.Unlock()
		ctx, cancel = context.WithTimeout(t.Context(), 1500*time.Millisecond)
		_, err = ExportViewer(ctx, m, Options{}, animation)
		cancel()
		if err != nil {
			t.Errorf("solved by the export: %v", err)
		}
	}
}

// The iteration of the strain through the thickness gives no stress there.
func TestPlaneStressZZ(t *testing.T) {
	l := &j2Law{K: 2e11 / (3 * 0.4), G: 2e11 / 2.6, fy: 2e8, H: 1e9, Hk: 5e8}
	st := j2State{ep: [6]float64{1e-3, -4e-4, -6e-4, 2e-4}, beta: [6]float64{1e7, -4e6, -6e6, 2e6}, alpha: 1e-3, ezz: -6e-4}
	for _, e := range [][3]float64{{3e-3, 0, 0}, {0.02, -0.01, 0.004}, {-0.05, -0.05, 0}, {0.3, 0.1, 0.2}} {
		eps := [6]float64{e[0], e[1], 0, e[2], 0, 0}
		eps[2] = l.planeStressZZ(&eps, 0, &st)
		if sig, _, _, _ := l.updateZZ(eps, st); math.Abs(sig[2]) > 1e-10*l.fy {
			t.Errorf("%v: a stress of %g through the thickness", e, sig[2])
		}
	}
}
