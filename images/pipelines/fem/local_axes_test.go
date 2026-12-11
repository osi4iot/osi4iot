package fem

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"math/cmplx"
	"strings"
	"testing"
)

// turnedModel gives a model turned by r as a whole (nodes, nodal forces and moments, gravity, the orientations of the
// bars, the initial velocities and displacements), its supports given in the turned axes: the same structure, held in
// the same way, whose displacements must be those of the model turned by r.
func turnedModel(t *testing.T, model string, r mat3) string {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(model), &m); err != nil {
		t.Fatal(err)
	}
	dim := 3
	if strings.Contains(model, `"FRAME2D"`) || strings.Contains(model, `"TRUSS2D"`) || strings.Contains(model, `"planeType"`) ||
		strings.Contains(model, `"QU0`) || strings.Contains(model, `"TR0`) {
		dim = 2
	}
	turn := func(v []any) []any {
		var x vec3
		for i := range v {
			x[i] = v[i].(float64)
		}
		y := vec3{}
		for i := range 3 {
			for j := range 3 {
				y[j] += r[i][j] * x[i] // rᵀ·x: r's rows are the turned axes
			}
		}
		out := make([]any, len(v))
		for i := range v {
			out[i] = y[i]
		}
		return out
	}
	nodes := m["nodes"].([]any)
	for i, n := range nodes {
		nodes[i] = turn(n.([]any))
	}
	triple := func(o map[string]any, keys [3]string) {
		var v []any
		any := false
		for _, k := range keys[:dim] {
			x, _ := o[k].(float64)
			any = any || o[k] != nil
			v = append(v, x)
		}
		if !any {
			return
		}
		w := turn(v)
		for i, k := range keys[:dim] {
			o[k] = w[i]
		}
	}
	loads, _ := m["loads"].([]any)
	for _, l := range loads {
		o := l.(map[string]any)
		if g, ok := o["gravity"].([]any); ok {
			o["gravity"] = turn(g)
			continue
		}
		if o["elements"] != nil || o["boundary"] != nil {
			if o["axes"] != "local" {
				triple(o, [3]string{"qx", "qy", "qz"})
			}
			continue
		}
		triple(o, [3]string{"fx", "fy", "fz"})
		if dim == 3 {
			triple(o, [3]string{"mx", "my", "mz"})
		}
	}
	if ps, ok := m["properties"].([]any); ok {
		for _, p := range ps {
			o := p.(map[string]any)
			if v, ok := o["orientation"].([]any); ok {
				o["orientation"] = turn(v)
			}
		}
	}
	for _, s := range m["supports"].([]any) {
		o := s.(map[string]any)
		if dim == 2 {
			o["angle"] = math.Atan2(r[0][1], r[0][0]) * 180 / math.Pi
		} else {
			o["axes"] = map[string]any{"x": []any{r[0][0], r[0][1], r[0][2]}, "y": []any{r[1][0], r[1][1], r[1][2]}}
		}
	}
	springs, _ := m["springs"].([]any)
	for _, sp := range springs {
		o := sp.(map[string]any)
		if o["nodes"] == nil {
			continue
		}
		if dim == 2 {
			o["angle"] = math.Atan2(r[0][1], r[0][0]) * 180 / math.Pi
		} else {
			o["axes"] = map[string]any{"x": []any{r[0][0], r[0][1], r[0][2]}, "y": []any{r[1][0], r[1][1], r[1][2]}}
		}
	}
	out, _ := json.Marshal(m)
	return string(out)
}

// sameTurned checks that the displacements (and rotations) of b are those of a turned by r, and its local reactions
// a's global ones.
func sameTurned(t *testing.T, what string, a, b map[string][]float64, ra, rb map[string]map[string]float64, r mat3, tol float64) {
	t.Helper()
	big := 0.0
	for _, v := range a {
		for _, x := range v {
			big = math.Max(big, math.Abs(x))
		}
	}
	for _, keys := range [][3]string{{"ux", "uy", "uz"}, {"rx", "ry", "rz"}} {
		if a[keys[0]] == nil && a[keys[2]] == nil {
			continue
		}
		n := max(len(a[keys[0]]), len(a[keys[2]]))
		for i := range n {
			var x, y vec3
			for c, k := range keys {
				if a[k] != nil {
					x[c] = a[k][i]
				}
				if b[k] != nil {
					y[c] = b[k][i]
				}
			}
			for j := range 3 {
				want := 0.0
				for c := range 3 {
					want += r[c][j] * x[c]
				}
				if math.Abs(y[j]-want) > tol*big {
					t.Errorf("%s: node %d %s = %g, want %g", what, i, keys[j], y[j], want)
				}
			}
		}
	}
	scale := 0.0
	for _, m := range ra {
		for _, x := range m {
			scale = math.Max(scale, math.Abs(x))
		}
	}
	for k, m := range ra {
		for n, x := range m {
			if y := rb[k][n]; math.Abs(y-x) > tol*scale+1e-12 {
				t.Errorf("%s: local reaction %s of node %s = %g, want %g", what, k, n, y, x)
			}
		}
	}
}

func turnAbout(axis vec3, angle float64) mat3 {
	w := axis.scale(angle / axis.norm())
	return expRot(w).t() // rows: the turned axes
}

var portal2D = `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,3],[4,3],[4,0]],"elements":[[0,1],[1,2],[2,3]],
	"materials":{"m":{"E":2e8,"rho":7.85}},"sections":{"s":{"A":0.01,"Iz":1e-4}},
	"supports":[{"nodes":0,"fix":"pinned"},{"nodes":3,"fix":["uy"]}],
	"loads":[{"nodes":1,"fx":10,"fy":-5},{"nodes":2,"fy":-20,"mz":3},{"elements":1,"qy":-4}],"analysis":{"type":"static"}}`

var space3D = `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,3],[4,0,3],[4,2,3],[4,2,0]],
	"elements":[[0,1],[1,2],[2,3],[3,4]],"materials":{"m":{"E":2e8,"nu":0.3,"rho":7.85}},
	"sections":{"s":{"A":0.01,"Iy":1e-4,"Iz":2e-4,"J":1e-4}},
	"properties":[{"elements":[0,3],"orientation":[1,0,0]},{"elements":[1,2],"orientation":[0,0,1]}],
	"supports":[{"nodes":0,"fix":"fixed"},{"nodes":4,"fix":["uz","ux","rx"]}],
	"loads":[{"nodes":1,"fx":10,"fy":5},{"nodes":2,"fz":-20,"my":3},{"nodes":3,"fy":-4,"mx":1}],"analysis":{"type":"static"}}`

// a curved shell panel held by rollers along its sides, and a truss tower and a 2D continuum strip on inclined
// supports, for the other elements
func shellPanel(analysis string) string {
	g := grid(4, 4, false, func(u, v float64) vec3 { return vec3{2 * u, 2 * v, 0.3 * math.Sin(math.Pi*u)} })
	var sides, corner []int
	for i, q := range g.nodes {
		if q[1] < 1e-9 || q[1] > 2-1e-9 {
			sides = append(sides, i)
		}
		if q[0] < 1e-9 && q[1] < 1e-9 {
			corner = append(corner, i)
		}
	}
	return g.model(2e8, 0.3, 0.01, fmt.Sprintf(`"supports":[{"nodes":%s,"fix":["uz","uy"]},{"nodes":%s,"fix":["ux","rx"]}],
		"loads":[{"nodes":12,"fz":-3,"fx":1},{"nodes":7,"fy":2,"mx":0.2}],"analysis":%s`, js(sides), js(corner), analysis))
}

var tower3D = `{"problem":"structural","elemType":"TRUSS3D","nodes":[[0,0,0],[2,0,0],[1,1.7,0],[1,0.6,3]],
	"elements":[[0,3],[1,3],[2,3],[0,1],[1,2],[2,0]],"materials":{"m":{"E":2e8,"rho":7.85}},"sections":{"s":{"A":0.001}},
	"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["uy","uz"]},{"nodes":2,"fix":["uz"]}],
	"loads":[{"nodes":3,"fx":10,"fy":-4,"fz":-30}],"analysis":{"type":"static"}}`

var strip2D = `{"problem":"structural","elemType":"QU04","planeType":"planeStress","nodes":[[0,0],[1,0],[2,0],[0,0.5],[1,0.5],[2,0.5]],
	"elements":[[0,1,4,3],[1,2,5,4]],"materials":{"m":{"E":2e7,"nu":0.25,"rho":2}},"sections":{"s":{"t":0.1}},
	"supports":[{"nodes":[0,3],"fix":["ux"]},{"nodes":0,"fix":["uy"]},{"nodes":2,"fix":["uy"]}],
	"loads":[{"nodes":5,"fy":-3,"fx":1}],"analysis":{"type":"static"}}`

func TestLocalAxesStatic(t *testing.T) {
	for _, c := range []struct {
		name, model string
		r           mat3
	}{
		{"FRAME2D", portal2D, turnAbout(vec3{0, 0, 1}, 0.4)},
		{"FRAME3D", space3D, turnAbout(vec3{1, 2, 3}, 0.7)},
		{"SHELL3D", shellPanel(`{"type":"static"}`), turnAbout(vec3{-1, 2, 1}, 0.5)},
		{"TRUSS3D", tower3D, turnAbout(vec3{2, -1, 1}, 1.1)},
		{"QU04", strip2D, turnAbout(vec3{0, 0, 1}, -0.8)},
	} {
		a := solve(t, c.model)
		b := solve(t, turnedModel(t, c.model, c.r))
		sameTurned(t, c.name, a.Nodes, b.Nodes, a.Reactions, b.LocalReactions, c.r, 1e-9)
		t.Logf("%s: local reactions %v", c.name, b.LocalReactions)
	}
}

func TestLocalAxesErrors(t *testing.T) {
	for _, c := range []struct{ model, want string }{
		{strings.Replace(portal2D, `{"nodes":3,"fix":["uy"]}`, `{"nodes":3,"fix":{"uy":0.01},"angle":30}`, 1), "no prescribed displacement other than 0"},
		{strings.Replace(portal2D, `{"nodes":3,"fix":["uy"]}`, `{"nodes":3,"fix":["uy"],"angle":30},{"nodes":3,"fix":["rz"]}`, 1), "same axes"},
		{strings.Replace(portal2D, `{"nodes":3,"fix":["uy"]}`, `{"nodes":3,"fix":["uy"],"angle":30,"axes":{"x":[1,0]}}`, 1), "not both"},
		{strings.Replace(space3D, `{"nodes":4,"fix":["uz","ux","rx"]}`, `{"nodes":4,"fix":["uz"],"axes":{"x":[1,0,0]}}`, 1), "needs y too"},
		{strings.Replace(space3D, `{"nodes":4,"fix":["uz","ux","rx"]}`, `{"nodes":4,"fix":["uz"],"axes":{"x":[1,0,0],"y":[2,0,0]}}`, 1), "not be parallel"},
		{strings.Replace(space3D, `{"nodes":4,"fix":["uz","ux","rx"]}`, `{"nodes":4,"fix":["uz"],"axes":"local"}`, 1), "the local axes of a support"},
		{strings.Replace(space3D, `{"nodes":4,"fix":["uz","ux","rx"]}`, `{"nodes":4,"fix":["uz"],"angle":20},{"nodes":4,"fix":["ux"],"angle":30}`, 1), "other local axes"},
		{strings.Replace(portal2D, `"supports"`, `"springs":[{"elements":0,"k":{"uy":100},"angle":30}],"supports"`, 1), "a foundation takes axes"},
		{strings.Replace(portal2D, `"supports"`, `"springs":[{"nodes":2,"k":{"uy":100},"axes":"local"}],"supports"`, 1), "or in axes of their own"},
	} {
		_, err := SolveJSON(context.Background(), []byte(c.model), Options{})
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
}

func withAnalysis(model, analysis string) string {
	return strings.Replace(model, `"analysis":{"type":"static"}`, `"analysis":`+analysis, 1)
}

// sameShape checks that a shape of b is that of a turned by r, up to its scale and sign.
func sameShape(t *testing.T, what string, a, b map[string][]float64, r mat3, tol float64) {
	t.Helper()
	var x, y []float64
	for _, keys := range [][3]string{{"ux", "uy", "uz"}, {"rx", "ry", "rz"}} {
		n := max(len(a[keys[0]]), len(a[keys[2]]))
		for i := range n {
			for j := range 3 {
				want := 0.0
				for c, k := range keys {
					if a[k] != nil {
						want += r[c][j] * a[k][i]
					}
				}
				got := 0.0
				if b[keys[j]] != nil {
					got = b[keys[j]][i]
				}
				x, y = append(x, want), append(y, got)
			}
		}
	}
	alpha := dotf(x, y) / dotf(x, x)
	worst, big := 0.0, 0.0
	for i := range x {
		worst, big = math.Max(worst, math.Abs(y[i]-alpha*x[i])), math.Max(big, math.Abs(y[i]))
	}
	if worst > tol*big || big == 0 {
		t.Errorf("%s: the shape differs by %g of its size", what, worst/big)
	}
}

func TestLocalAxesDynamics(t *testing.T) {
	models := []struct {
		name, model string
		r           mat3
	}{
		{"FRAME2D", portal2D, turnAbout(vec3{0, 0, 1}, 0.4)},
		{"FRAME3D", space3D, turnAbout(vec3{1, 2, 3}, 0.7)},
		{"SHELL3D", shellPanel(`{"type":"static"}`), turnAbout(vec3{-1, 2, 1}, 0.5)},
	}
	for _, c := range models {
		// modes: the same frequencies, the shapes turned
		modal := withAnalysis(c.model, `{"type":"modal","modes":4}`)
		a, b := solve(t, modal), solve(t, turnedModel(t, modal, c.r))
		for i := range a.Modes {
			near(t, c.name+" frequency", b.Modes[i].F, a.Modes[i].F, 1e-8)
			sameShape(t, fmt.Sprintf("%s mode %d", c.name, i), a.Modes[i].Shape, b.Modes[i].Shape, c.r, 1e-6)
		}
		// buckling
		buck := withAnalysis(c.model, `{"type":"buckling","modes":2}`)
		a, b = solve(t, buck), solve(t, turnedModel(t, buck, c.r))
		for i := range a.Buckling {
			near(t, c.name+" buckling factor", b.Buckling[i].Factor, a.Buckling[i].Factor, 1e-8)
			sameShape(t, fmt.Sprintf("%s buckling %d", c.name, i), a.Buckling[i].Shape, b.Buckling[i].Shape, c.r, 1e-6)
		}
		// transient (Newmark and modal superposition): the last fields
		for _, method := range []string{"", `,"method":"modal","modes":6`} {
			tr := withAnalysis(c.model, `{"type":"transient","dt":0.002,"steps":40,"damping":{"ratio":0.02}`+method+`},"output":{"fields":"last"}`)
			a, b = solve(t, tr), solve(t, turnedModel(t, tr, c.r))
			sa, sb := a.Snapshots[len(a.Snapshots)-1], b.Snapshots[len(b.Snapshots)-1]
			sameTurned(t, c.name+" transient"+method, sa.Nodes, sb.Nodes, nil, nil, c.r, 1e-7)
		}
	}
}

// TestLocalAxesHarmonic follows the three translations of a node: their complex amplitudes turn with the model.
func TestLocalAxesHarmonic(t *testing.T) {
	r := turnAbout(vec3{1, 2, 3}, 0.7)
	for _, method := range []string{`,"method":"direct"`, `,"method":"modal","modes":8`} {
		model := withAnalysis(space3D, `{"type":"harmonic","frequencies":[2,7],"damping":{"ratio":0.03}`+method+`},
			"output":{"history":[{"nodes":2,"fields":["ux","uy","uz"]}]}`)
		a, b := solve(t, model), solve(t, turnedModel(t, model, r))
		for f := range 2 {
			var za, zb [3]complex128
			for c := range 3 {
				za[c] = cmplx.Rect(a.History[c].Amplitude[f][0], a.History[c].Phase[f][0]*math.Pi/180)
				zb[c] = cmplx.Rect(b.History[c].Amplitude[f][0], b.History[c].Phase[f][0]*math.Pi/180)
			}
			for j := range 3 {
				var want complex128
				for c := range 3 {
					want += complex(r[c][j], 0) * za[c]
				}
				if cmplx.Abs(zb[j]-want) > 1e-7*cmplx.Abs(za[0]+za[1]+za[2]) {
					t.Errorf("harmonic%s: %d Hz component %d = %v, want %v", method, f, j, zb[j], want)
				}
			}
		}
	}
}

// TestLocalAxesNonlinear: the large displacements of the structures turned, by load steps and arc length, with fixed
// and follower loads, the nonlinear buckling and the energy-conserving dynamics.
func TestLocalAxesNonlinear(t *testing.T) {
	soft2D := strings.Replace(portal2D, `"E":2e8`, `"E":4e6`, 1)
	soft3D := strings.Replace(space3D, `"E":2e8`, `"E":4e6`, 1)
	shell := strings.Replace(shellPanel(`{"type":"static"}`), `"E":2e+08`, `"E":3e5`, 1)
	models := []struct {
		name, model string
		r           mat3
	}{
		{"FRAME2D", soft2D, turnAbout(vec3{0, 0, 1}, 0.4)},
		{"FRAME3D", soft3D, turnAbout(vec3{1, 2, 3}, 0.7)},
		{"SHELL3D", shell, turnAbout(vec3{-1, 2, 1}, 0.5)},
	}
	for _, c := range models {
		for _, an := range []string{
			`{"type":"static","geometry":"nonlinear","increments":4}`,
			`{"type":"static","geometry":"nonlinear","control":"arcLength","increments":6}`,
			`{"type":"transient","geometry":"nonlinear","dt":0.005,"steps":30},"output":{"fields":"last"}`,
		} {
			model := withAnalysis(c.model, an)
			if c.name == "SHELL3D" && strings.Contains(an, "transient") {
				// a shell so soft snaps about under a sudden load, and the halved steps of each model part their motions
				model = strings.Replace(model, `"E":3e5`, `"E":3e6`, 1)
			}
			a, b := solve(t, model), solve(t, turnedModel(t, model, c.r))
			what := c.name + " " + an[:40]
			if a.Snapshots != nil {
				sa, sb := a.Snapshots[len(a.Snapshots)-1], b.Snapshots[len(b.Snapshots)-1]
				sameTurned(t, what, sa.Nodes, sb.Nodes, nil, nil, c.r, 1e-6)
				continue
			}
			big := 0.0
			for _, k := range []string{"ux", "uy", "uz"} {
				for _, v := range a.Nodes[k] {
					big = math.Max(big, math.Abs(v))
				}
			}
			if big < 0.05 {
				t.Errorf("%s: not large displacements (%g)", what, big)
			}
			sameTurned(t, what, a.Nodes, b.Nodes, a.Reactions, b.LocalReactions, c.r, 1e-6)
		}
	}
	// fixed and follower loads, on the frames
	for _, c := range models[:2] {
		for _, loads := range [][2]string{
			{`{"nodes":2,"fy":-20`, `{"nodes":2,"fixed":true,"fy":-20`},
			{`{"nodes":1,"fx":10`, `{"nodes":1,"follower":true,"fx":10`},
		} {
			model := withAnalysis(strings.Replace(c.model, loads[0], loads[1], 1), `{"type":"static","geometry":"nonlinear","increments":4}`)
			a, b := solve(t, model), solve(t, turnedModel(t, model, c.r))
			sameTurned(t, c.name+" "+loads[1], a.Nodes, b.Nodes, a.Reactions, b.LocalReactions, c.r, 1e-6)
		}
	}
}

// TestLocalAxesStability: a column on an inclined roller buckles at the load of the column upright.
func TestLocalAxesStability(t *testing.T) {
	column := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,4]],"elements":[[0,1]],
		"materials":{"m":{"E":2e8}},"sections":{"s":{"A":1,"Iz":1e-4}},
		"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux"]}],
		"loads":[{"nodes":1,"fy":-20000}],"analysis":{"type":"static"}}`
	// the amplitude of an imperfection is that of the largest component of a translation of the shape, which a quarter
	// of a turn keeps
	for _, c := range []struct {
		an string
		r  mat3
	}{
		{`{"type":"buckling","frameDivisions":8}`, turnAbout(vec3{0, 0, 1}, 0.6)},
		{`{"type":"static","geometry":"nonlinear","control":"arcLength","increments":10,"frameDivisions":8}`, turnAbout(vec3{0, 0, 1}, 0.6)},
		{`{"type":"static","geometry":"nonlinear","control":"arcLength","increments":10,"frameDivisions":8,"imperfection":{"mode":1,"amplitude":0.004}}`, turnAbout(vec3{0, 0, 1}, math.Pi/2)},
	} {
		an, r := c.an, c.r
		model := withAnalysis(column, an)
		a, b := solve(t, model), solve(t, turnedModel(t, model, r))
		if a.Buckling != nil {
			near(t, "buckling factor", b.Buckling[0].Factor, a.Buckling[0].Factor, 1e-8)
			sameShape(t, "buckling shape", a.Buckling[0].Shape, b.Buckling[0].Shape, r, 1e-6)
			continue
		}
		if len(a.Critical) == 0 && !strings.Contains(an, "imperfection") {
			t.Errorf("%s: no critical point", an)
		}
		// the perfect column past its bifurcation: rounding
		sameTurned(t, "column", a.Nodes, b.Nodes, a.Reactions, b.LocalReactions, r, 1e-5)
		if len(a.Critical) != len(b.Critical) {
			t.Fatalf("critical points: %d and %d", len(a.Critical), len(b.Critical))
		}
		for i := range a.Critical {
			near(t, "critical load", b.Critical[i].Load, a.Critical[i].Load, 1e-6)
		}
	}
}

// TestLocalAxesMembrane: the sphere of the membrane tests, its poles on rollers and a point of its equator on a line,
// turned: squeezed (static, the air of a closed chamber by Woodbury's formula) and struck (the dynamics).
func TestLocalAxesMembrane(t *testing.T) {
	r := turnAbout(vec3{1, -2, 2}, 0.9)
	squeezed := sphereModel(1, 1e6, 0.3, 1000, true, 300)
	squeezed["analysis"] = map[string]any{"type": "membrane", "tolerance": 1e-10}
	// taut under the blow: where the fabric wrinkles or goes slack, the step at which it does is a matter of rounding
	sph := sphereModel(1, 2e5, 0.3, 20000, true, 0)
	sph["materials"] = map[string]any{"fabric": map[string]any{"E": 2e5, "nu": 0.3, "rho": 1}}
	sn, se := icosphere(1, 2)
	sph["nodes"], sph["elements"] = sn, se
	sph["supports"] = []any{map[string]any{"nodes": []int{nearest(sn, []float64{0, 0, 1}), nearest(sn, []float64{0, 0, -1})}, "fix": []string{"ux", "uy"}},
		map[string]any{"nodes": nearest(sn, []float64{1, 0, 0}), "fix": []string{"uy", "uz"}}}
	var upper []int
	for k, e := range se {
		if sn[e[0]][2]+sn[e[1]][2]+sn[e[2]][2] > 1.5 {
			upper = append(upper, k)
		}
	}
	sph["functions"] = map[string]any{"pulse": map[string]any{"type": "table", "t": []float64{0, 0.01, 0.02}, "v": []float64{0, 1, 0}}}
	sph["loads"] = []any{map[string]any{"elements": upper, "p": -3000, "function": "pulse"}}
	sph["analysis"] = map[string]any{"type": "membrane", "dt": 0.002, "steps": 60}
	sph["output"] = map[string]any{"history": []any{map[string]any{"nodes": 0, "fields": []string{"uz"}}}}
	for name, model := range map[string]map[string]any{"static": squeezed, "dynamics": sph} {
		text, _ := json.Marshal(model)
		run := func(m string) *Result { // the reactions of the dynamics do not balance the loads: the inertia
			x, err := SolveJSON(context.Background(), []byte(m), Options{})
			if err != nil {
				t.Fatal(err)
			}
			return x
		}
		a, b := run(string(text)), run(turnedModel(t, string(text), r))
		ua := map[string][]float64{"ux": a.Nodes["ux"], "uy": a.Nodes["uy"], "uz": a.Nodes["uz"]}
		ub := map[string][]float64{"ux": b.Nodes["ux"], "uy": b.Nodes["uy"], "uz": b.Nodes["uz"]}
		sameTurned(t, "membrane "+name, ua, ub, nil, nil, r, 1e-7)
		// the reactions: in the local axes those of the sphere upright
		for n, x := range a.Reactions {
			for k, v := range x {
				if w := b.LocalReactions[n][k]; math.Abs(w-v) > 1e-4*(math.Abs(v)+1) {
					t.Errorf("membrane %s: local reaction %s of node %s = %g, want %g", name, k, n, w, v)
				}
			}
		}
		if !b.Convergence.Converged {
			t.Errorf("membrane %s: %+v", name, b.Convergence)
		}
	}
}

// TestLocalAxesSprings: elastic supports along local axes, in the static, modal and nonlinear analyses, alone and on a
// node with a support in the same axes.
func TestLocalAxesSprings(t *testing.T) {
	models := []struct {
		name, model string
		r           mat3
	}{
		{"FRAME2D", strings.Replace(portal2D, `"supports":[{"nodes":0,"fix":"pinned"},{"nodes":3,"fix":["uy"]}]`,
			`"supports":[{"nodes":0,"fix":"pinned"},{"nodes":3,"fix":["uy"]}],"springs":[{"nodes":3,"k":{"ux":500,"rz":80}},{"nodes":2,"k":{"uy":300}}]`, 1),
			turnAbout(vec3{0, 0, 1}, 0.4)},
		{"FRAME3D", strings.Replace(space3D, `{"nodes":4,"fix":["uz","ux","rx"]}]`,
			`{"nodes":4,"fix":["uz","ux","rx"]}],"springs":[{"nodes":4,"k":{"uy":400,"ry":50,"rz":20}},{"nodes":2,"k":{"ux":100}}]`, 1),
			turnAbout(vec3{1, 2, 3}, 0.7)},
	}
	for _, c := range models {
		for _, an := range []string{`{"type":"static"}`, `{"type":"modal","modes":3}`, `{"type":"static","geometry":"nonlinear","increments":3}`} {
			model := withAnalysis(c.model, an)
			a, b := solve(t, model), solve(t, turnedModel(t, model, c.r))
			if a.Modes != nil {
				for i := range a.Modes {
					near(t, c.name+" frequency", b.Modes[i].F, a.Modes[i].F, 1e-8)
					sameShape(t, c.name+" mode", a.Modes[i].Shape, b.Modes[i].Shape, c.r, 1e-6)
				}
				continue
			}
			sameTurned(t, c.name+" "+an, a.Nodes, b.Nodes, a.Reactions, b.LocalReactions, c.r, 1e-7)
		}
	}
}

// TestLocalAxesViewer: the symbols tell the supports and springs in local axes.
func TestLocalAxesViewer(t *testing.T) {
	model := strings.Replace(portal2D, `{"nodes":3,"fix":["uy"]}]`, `{"nodes":3,"fix":["uy"],"angle":30}],"springs":[{"nodes":2,"k":{"uy":300},"angle":-20}]`, 1)
	m, err := ParseJSON([]byte(model))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"symbols": true})
	if err != nil {
		t.Fatal(err)
	}
	var labels []string
	for _, mesh := range x.Results.MeshResults {
		if mesh.Symbols == "supports" {
			labels = mesh.Labels
		}
	}
	s := strings.Join(labels, " | ")
	if !strings.Contains(s, "Support (node 3): uy in local axes") || !strings.Contains(s, "Spring ky = 300 N/m in local axes (node 2)") {
		t.Errorf("labels %q", s)
	}
}
