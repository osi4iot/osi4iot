package fem

import (
	"context"
	"fmt"
	"math"
	"strings"
	"testing"
)

// A shallow two-bar truss (von Mises) snaps through: its total Lagrangian bars give P = EA·z·(h² − z²)/L³ (z the
// height of the apex now), whose maximum, at z = h/√3, is 2·EA·h³/(3√3·L³) and its minimum the same reversed.
func TestStabilityLimitPoints(t *testing.T) {
	const ea, a, h = 1e4, 1.0, 0.1
	L := math.Hypot(a, h)
	plim := 2 * ea * h * h * h / (3 * math.Sqrt(3) * L * L * L)
	r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"TRUSS2D","nodes":[[%g,0],[%g,0],[0,%g]],"elements":[[0,2],[1,2]],
	"materials":{"m":{"E":%g}},"sections":{"s":{"A":1}},"supports":[{"nodes":[0,1],"fix":"pinned"},{"nodes":2,"fix":["ux"]}],
	"loads":[{"nodes":2,"fy":%g}],"analysis":{"type":"static","geometry":"nonlinear","control":"arcLength","increments":10,
	"monitor":{"node":2,"dof":"uy"}}}`, -a, a, h, ea, -2*plim))
	if len(r.Critical) != 2 {
		t.Fatalf("critical points %+v", r.Critical)
	}
	for i, want := range []float64{0.5, -0.5} {
		c := r.Critical[i]
		t.Logf("%s at %.8f, uy %.6f, unstable %d", c.Kind, c.Load, c.Value, c.Unstable)
		near(t, "limit load", c.Load, want, 1e-6)
		near(t, "where", c.Value, -h*(1+float64(2*i-1)/math.Sqrt(3)), 1e-5)
		if c.Kind != "limit" {
			t.Errorf("kind %s", c.Kind)
		}
	}
	near(t, "summary", *r.Summary.CriticalFactor, 0.5, 1e-6)
	unstable := 0
	for _, pt := range r.Path {
		unstable = max(unstable, pt.Unstable)
	}
	if unstable != 1 || r.Path[len(r.Path)-1].Unstable != 0 {
		t.Errorf("unstable %d, at the end %d", unstable, r.Path[len(r.Path)-1].Unstable)
	}
}

var columnArea = 1.0

// pinnedColumn is a FRAME2D column along y, L = 1, EI = 1, EA = 1e4 (columnArea 1), pinned at its foot and held sideways at its top,
// two elements (a node at mid-height), under P = load·π² at the top; analysis adds to the analysis.
func pinnedColumn(load float64, analysis string) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,0.5],[0,1]],"elements":[[0,1],[1,2]],
	"materials":{"m":{"E":1e4}},"sections":{"s":{"A":%g,"Iz":1e-4}},
	"supports":[{"nodes":0,"fix":"pinned"},{"nodes":2,"fix":["ux"]}],"loads":[{"nodes":2,"fy":%g}],
	"analysis":{"type":"static","geometry":"nonlinear","frameDivisions":8%s}}`, columnArea, -load*math.Pi*math.Pi, analysis)
}

// The perfect column stays straight past Euler's load: the path finds the bifurcation there, its shape the half sine.
func TestStabilityBifurcation(t *testing.T) {
	columnArea = 1e3 // nearly inextensible: the shortening before buckling raises the load by about P/EA
	defer func() { columnArea = 1 }()
	lin := solve(t, strings.Replace(pinnedColumn(1, ""), `"type":"static","geometry":"nonlinear"`, `"type":"buckling"`, 1))
	for _, control := range []string{`,"increments":4`, `,"increments":4,"control":"arcLength"`} {
		r := solve(t, pinnedColumn(1.5, control))
		if len(r.Critical) != 1 {
			t.Fatalf("%s: critical points %+v", control, r.Critical)
		}
		c := r.Critical[0]
		t.Logf("%s: %s at %.6f (linear %.6f), %v", control, c.Kind, c.Load*1.5, lin.Buckling[0].Factor, r.Warnings)
		// the co-rotational beams' tangent is that of the chord: above the consistent one by about (π/n)²/12, n
		// sub-elements in the half wave (16 here: 0.32 %)
		near(t, "bifurcation", c.Load*1.5, lin.Buckling[0].Factor*(1+math.Pow(math.Pi/16, 2)/12), 2e-4)
		if c.Kind != "bifurcation" || c.Unstable != 1 || math.Abs(math.Abs(c.Shape["ux"][1])-1) > 1e-6 {
			t.Errorf("%+v", c)
		}
		if !strings.Contains(strings.Join(r.Warnings, " "), "went through a bifurcation") {
			t.Errorf("warnings %v", r.Warnings)
		}
		if last := r.Path[len(r.Path)-1]; last.Unstable != 1 || math.Abs(r.Nodes["ux"][1]) > 1e-9 {
			t.Errorf("the end: %+v, ux %g", last, r.Nodes["ux"][1])
		}
	}
}

// branch secondary leaves the straight path at the bifurcation and follows the buckled one: the elastica of the pinned
// column has 2·K(k)/π = √(P/Pc) and its middle out by δ/L = k/K(k) (k = sin(α/2)), Pc the bifurcation of the
// discrete column (above Euler's load by a fraction of a percent: near it δ grows as √(P/Pc − 1)). At 1.1 the
// bifurcation is in the step that goes past the loads (before, the path did not leave the straight column there); with
// 16 divisions and at 2.5 the state at the bifurcation is singular (before, the path stopped there). Past 2.18 the ends
// of the elastica have crossed (they meet at k = 0.909), and the rigid turn about the pin leaves another bifurcation.
func TestStabilityBranchSwitch(t *testing.T) {
	ellipticK := func(k float64) float64 {
		a, b := 1.0, math.Sqrt(1-k*k)
		for range 40 {
			a, b = (a+b)/2, math.Sqrt(a*b)
		}
		return math.Pi / (2 * a)
	}
	elastica := func(ratio float64) float64 { // k from 2K(k)/π = √ratio, by bisection
		lo, hi := 0.0, 0.999
		for range 100 {
			k := (lo + hi) / 2
			if 2*ellipticK(k)/math.Pi < math.Sqrt(ratio) {
				lo = k
			} else {
				hi = k
			}
		}
		k := (lo + hi) / 2
		return k / ellipticK(k)
	}
	for _, c := range []struct {
		ratio     float64
		divisions int
	}{{1.5, 8}, {1.1, 8}, {1.3, 8}, {1.5, 16}, {2.5, 8}} {
		model := strings.Replace(pinnedColumn(c.ratio, `,"increments":10,"control":"arcLength","branch":"secondary","monitor":{"node":1,"dof":"ux"}`),
			`"frameDivisions":8`, fmt.Sprintf(`"frameDivisions":%d`, c.divisions), 1)
		r := solve(t, model)
		name := fmt.Sprintf("P/Pe %g, %d divisions", c.ratio, c.divisions)
		if !r.Convergence.Converged || len(r.Critical) == 0 || r.Critical[0].Kind != "bifurcation" {
			t.Fatalf("%s: %+v %+v", name, r.Convergence, r.Critical)
		}
		want := elastica(c.ratio / (r.Critical[0].Load * c.ratio))
		t.Logf("%s: δ/L %.5f (elastica %.5f), %d steps, critical %v, %v", name, math.Abs(r.Nodes["ux"][1]), want, len(r.Path), r.Critical, r.Warnings)
		near(t, name+": deflection", math.Abs(r.Nodes["ux"][1]), want, 1e-2)
		last := r.Path[len(r.Path)-1]
		if c.ratio < 2.18 && (last.Unstable != 0 || len(r.Critical) != 1) {
			t.Errorf("%s: the buckled column is stable: %+v %+v", name, last, r.Critical)
		}
		if c.ratio > 2.18 && (len(r.Critical) != 2 || math.Abs(r.Critical[1].Load*c.ratio-2.18) > 0.02 || !strings.Contains(strings.Join(r.Warnings, " "), "further bifurcation")) {
			t.Errorf("%s: %+v %v", name, r.Critical, r.Warnings)
		}
	}
}

// With the first shape of linear buckling as imperfection e₀ the column bends from the first load: at P = 0.9·P_E its
// middle goes out by e₀·P/(P_c − P) (the amplification of a bow, small displacements), P_c the critical load of the
// perfect column in the nonlinear analysis, in 2D and 3D.
func TestStabilityImperfection(t *testing.T) {
	const e0 = 1e-3
	imp := fmt.Sprintf(`,"increments":5,"imperfection":{"mode":1,"amplitude":%g}`, e0)
	lin := solve(t, strings.Replace(pinnedColumn(1, ""), `"type":"static","geometry":"nonlinear"`, `"type":"buckling"`, 1))
	pe := lin.Buckling[0].Factor
	r := solve(t, pinnedColumn(0.9*pe, imp))
	perfect := solve(t, pinnedColumn(1.5, `,"increments":4`)) // its critical load, in the units of P_E
	pc := perfect.Critical[0].Load * 1.5 / pe
	want := e0 * 0.9 / (pc - 0.9)
	t.Logf("2D: %.6g (%.6g), %+v", r.Nodes["ux"][1], want, r.Imperfection)
	near(t, "2D", math.Abs(r.Nodes["ux"][1]), want, 3e-3)
	if len(r.Imperfection) != 1 || math.Abs(r.Imperfection[0].Factor*0.9-1) > 1e-9 || len(r.Critical) != 0 {
		t.Errorf("%+v %+v", r.Imperfection, r.Critical)
	}
	// FRAME3D, about the weaker axis
	model := func(analysis string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,0.5],[0,0,1]],"elements":[[0,1],[1,2]],
		"materials":{"m":{"E":1e4,"nu":0.3}},"sections":{"s":{"A":1,"Iy":1e-4,"Iz":3e-4,"J":1e-3}},
		"supports":[{"nodes":0,"fix":["ux","uy","uz","rz"]},{"nodes":2,"fix":["ux","uy"]}],"loads":[{"nodes":2,"fz":%%g}],
		"analysis":{%s,"frameDivisions":8}}`, analysis)
	}
	lin3 := solve(t, fmt.Sprintf(model(`"type":"buckling","modes":1`), -1.0))
	r3 := solve(t, fmt.Sprintf(model(`"type":"static","geometry":"nonlinear"`+imp), -0.9*lin3.Buckling[0].Factor))
	side := math.Hypot(r3.Nodes["ux"][1], r3.Nodes["uy"][1])
	t.Logf("3D: %.6g (%.6g), linear %.5g", side, want, lin3.Buckling[0].Factor)
	near(t, "3D", side, want, 3e-3)
	// no load, no stress: the imperfect geometry is the one without stresses
	r0 := solve(t, pinnedColumn(1e-9, imp))
	if big := math.Abs(r0.Nodes["ux"][1]); big > 1e-12 {
		t.Errorf("without load the column moves %g", big)
	}
}

func TestStabilityErrors(t *testing.T) {
	for _, c := range []struct{ analysis, want string }{
		{`,"branch":"secondary"`, "needs control arcLength"},
		{`,"imperfection":{"mode":1}`, "amplitude"},
		{`,"imperfection":{"mode":100,"amplitude":0.001}`, "not mode 100"},
	} {
		_, err := SolveJSON(context.Background(), []byte(pinnedColumn(0.5, c.analysis)), Options{})
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want %q", c.analysis, err, c.want)
		}
	}
	_, err := SolveJSON(context.Background(), []byte(strings.Replace(pinnedColumn(0.5, ""), `,"geometry":"nonlinear"`, `,"imperfection":{"mode":1,"amplitude":0.01}`, 1)), Options{})
	if err == nil || !strings.Contains(err.Error(), "geometry nonlinear only") {
		t.Errorf("linear: %v", err)
	}
}

// The same critical loads as the linear buckling where the path before them is nearly linear: a plate pressed on two
// sides (co-rotational shells, about a thousand equations), and a narrow cantilever that turns sideways under a load at
// its tip (FRAME3D; its bending in the plane of the load raises the load by 1/√((1 − Iy/Iz)·(1 − GJ/EIz)), 0.13 %).
func TestStabilityAgainstLinear(t *testing.T) {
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
	plate := func(q float64, analysis string) string {
		return g.model(E, nu, th, fmt.Sprintf(`"supports":[{"nodes":%s,"fix":["uz"]},{"nodes":%s,"fix":["ux"]},{"nodes":%d,"fix":["uy"]}],
		"loads":[{"boundary":%s,"qx":%g}],"analysis":{%s}`, js(edges), js(left), left[0], js(right), -q, analysis))
	}
	lin := solve(t, plate(1, `"type":"buckling","modes":1`)).Buckling[0].Factor
	r := solve(t, plate(1.3*lin, `"type":"static","geometry":"nonlinear","increments":3`))
	if len(r.Critical) == 0 {
		t.Fatalf("plate: no critical point, %+v", r.Path)
	}
	t.Logf("plate: %.6g (linear %.6g), %s", r.Critical[0].Load*1.3*lin, lin, r.Critical[0].Kind)
	near(t, "plate", r.Critical[0].Load*1.3*lin, lin, 2e-3)

	const G, Iy, Iz, J = 4e3, 1e-5, 1e-2, 4e-5
	beam := func(p float64, analysis string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[1,0,0]],"elements":[[0,1]],
		"materials":{"m":{"E":%g,"G":%g}},"sections":{"s":{"A":0.1,"Iy":%g,"Iz":%g,"J":%g}},
		"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fz":%g}],"analysis":{%s,"frameDivisions":16}}`, E, G, Iy, Iz, J, -p, analysis)
	}
	linB := solve(t, beam(1, `"type":"buckling","modes":1`)).Buckling[0].Factor
	rb := solve(t, beam(1.3*linB, `"type":"static","geometry":"nonlinear","increments":3`))
	if len(rb.Critical) == 0 {
		t.Fatalf("cantilever: no critical point")
	}
	want := linB / math.Sqrt((1-Iy/Iz)*(1-G*J/(E*Iz)))
	t.Logf("cantilever: %.6g (linear %.6g, raised %.6g), %s", rb.Critical[0].Load*1.3*linB, linB, want, rb.Critical[0].Kind)
	near(t, "cantilever", rb.Critical[0].Load*1.3*linB, want, 5e-3)
}

// Fixed loads in geometry nonlinear: applied first, alone, then constant while the load factor multiplies the rest. A
// column carrying half its critical load fixed buckles when the other loads bring the other half; and as the path of
// an elastic structure under dead loads does not matter, a frame with its weight (and a point load in a span) fixed
// ends where it ends with every load multiplied.
func TestStabilityFixedLoads(t *testing.T) {
	columnArea = 1e3
	defer func() { columnArea = 1 }()
	perfect := solve(t, pinnedColumn(1.5, `,"increments":4`))
	pc := perfect.Critical[0].Load * 1.5 // in units of π²
	half := pc / 2 * math.Pi * math.Pi
	r := solve(t, strings.Replace(pinnedColumn(1, `,"increments":4`), `"loads":[`, fmt.Sprintf(`"loads":[{"nodes":2,"fy":%g,"fixed":true},`, -half), 1))
	if len(r.Critical) != 1 {
		t.Fatalf("%+v", r.Critical)
	}
	t.Logf("fixed half: the rest at %.6f of π² (%.6f)", r.Critical[0].Load, pc/2)
	near(t, "fixed half", r.Critical[0].Load, pc/2, 1e-5)
	// with an imperfection: the linear buckling takes the fixed load as fixed
	ri := solve(t, strings.Replace(pinnedColumn(0.3, `,"increments":4,"imperfection":{"mode":1,"amplitude":0.001}`), `"loads":[`,
		fmt.Sprintf(`"loads":[{"nodes":2,"fy":%g,"fixed":true},`, -half), 1))
	near(t, "imperfection factor", ri.Imperfection[0].Factor*0.3, 1-half/(math.Pi*math.Pi)/1.0000021, 2e-3)

	for _, typ := range []string{"FRAME2D", "FRAME3D"} {
		nodes, gravity, fy, q := `[[0,0],[1,0],[2,0]]`, `[0,-9.81]`, "fy", "qy"
		sup := `[{"nodes":0,"fix":"pinned"},{"nodes":2,"fix":["uy"]}]`
		if typ == "FRAME3D" {
			nodes, gravity, fy, q = `[[0,0,0],[1,0,0],[2,0,0]]`, `[0,0,-9.81]`, "fz", "qz"
			sup = `[{"nodes":0,"fix":"pinned"},{"nodes":2,"fix":["uy","uz"]},{"nodes":"all","fix":["rx"]}]`
		}
		model := func(fixed string) string {
			return fmt.Sprintf(`{"problem":"structural","elemType":"%s","nodes":%s,"elements":[[0,1],[1,2]],
			"materials":{"m":{"E":1e4,"rho":20,"nu":0.3}},"sections":{"s":{"A":0.01,"Iy":1e-5,"Iz":1e-5,"J":2e-5}},"supports":%s,
			"loads":[{"gravity":%s%s},{"elements":0,"at":0.3,"%s":-0.5%s},{"nodes":1,"%s":-1},{"elements":1,"%s":-0.4}],
			"analysis":{"type":"static","geometry":"nonlinear","increments":4}}`, typ, nodes, sup, gravity, fixed, fy, fixed, fy, q)
		}
		all := solve(t, model(""))
		fixed := solve(t, model(`,"fixed":true`))
		for _, k := range []string{"ux", "uy", "uz", "rz"} {
			for i := range all.Nodes[k] {
				near(t, typ+" "+k, fixed.Nodes[k][i]+1, all.Nodes[k][i]+1, 1e-8)
			}
		}
		ae, fe := all.Elements, fixed.Elements
		for k, pair := range map[string][2][][]float64{"N": {ae.N, fe.N}, "Mz": {ae.Mz, fe.Mz}, "My": {ae.My, fe.My}, "Vy": {ae.Vy, fe.Vy}} {
			a, f := pair[0], pair[1]
			for e := range a {
				for i := range a[e] {
					near(t, typ+" "+k, f[e][i], a[e][i], 1e-6*(1+math.Abs(a[e][i])))
				}
			}
		}
		for k, v := range all.Summary.Reactions {
			near(t, typ+" reaction "+k, fixed.Summary.Reactions[k]+10, v+10, 1e-9)
		}
	}
}

func TestStabilityFixedLoadErrors(t *testing.T) {
	// fixed loads that Newton cannot bring to equilibrium (one iteration a step): they are not reached, and the rest is
	// not applied
	const ea, a, h = 1e4, 1.0, 0.1
	L := math.Hypot(a, h)
	plim := 2 * ea * h * h * h / (3 * math.Sqrt(3) * L * L * L)
	truss := func(loads string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"TRUSS2D","nodes":[[%g,0],[%g,0],[0,%g]],"elements":[[0,2],[1,2]],
		"materials":{"m":{"E":%g}},"sections":{"s":{"A":1}},"supports":[{"nodes":[0,1],"fix":"pinned"},{"nodes":2,"fix":["ux"]}],
		"loads":%s,"analysis":{"type":"static","geometry":"nonlinear","increments":4,"maxIterations":1}}`, -a, a, h, ea, loads)
	}
	r := solve(t, truss(fmt.Sprintf(`[{"nodes":2,"fy":%g,"fixed":true},{"nodes":2,"fy":-1}]`, -0.9*plim)))
	if r.Convergence.Converged || !strings.Contains(strings.Join(r.Warnings, " "), "fixed loads alone could not be reached") {
		t.Errorf("%+v %v", r.Convergence, r.Warnings)
	}
	// the fixed load alone past the column's critical load: the straight column is unstable from the start
	columnArea = 1e3
	defer func() { columnArea = 1 }()
	rc := solve(t, strings.Replace(pinnedColumn(0.01, `,"increments":4`), `"loads":[`, fmt.Sprintf(`"loads":[{"nodes":2,"fy":%g,"fixed":true},`,
		-1.2*math.Pi*math.Pi), 1))
	if !strings.Contains(strings.Join(rc.Warnings, " "), "fixed loads alone leave the structure unstable") {
		t.Errorf("%v", rc.Warnings)
	}
	for _, c := range []struct{ model, want string }{
		{strings.Replace(pinnedColumn(1, ""), `"fy":`, `"fixed":true,"follower":true,"fy":`, 1), "a fixed load does not follow"},
		{strings.Replace(strings.Replace(pinnedColumn(1, ""), `"loads":[`, `"loads":[{"elements":0,"dT":10,"fixed":true},`, 1), `"E":1e4`, `"E":1e4,"alpha":1e-5`, 1),
			"change of temperature is not a fixed load"},
		{strings.Replace(pinnedColumn(1, ""), `,"geometry":"nonlinear"`, ``, 1) + "", ""},
		{strings.Replace(strings.Replace(pinnedColumn(1, ""), `,"geometry":"nonlinear"`, ``, 1), `"fy":`, `"fixed":true,"fy":`, 1), "applies to the buckling"},
	} {
		_, err := SolveJSON(context.Background(), []byte(c.model), Options{})
		switch {
		case c.want == "" && err != nil:
			t.Errorf("%v", err)
		case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
			t.Errorf("%v, want %q", err, c.want)
		}
	}
}
