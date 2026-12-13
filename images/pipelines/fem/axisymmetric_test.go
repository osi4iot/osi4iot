package fem

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
)

// axisTube is a tube of radii a and b and height h (a = 0: a disc), held vertically at its ends.
func axisTube(t *testing.T, typ string, a, b, h float64, nx, ny int) map[string]any {
	t.Helper()
	g, err := Generate("rect", map[string]any{"lx": b - a, "ly": h, "nx": nx, "ny": ny, "origin": []any{a, 0}, "elemType": typ})
	if err != nil {
		t.Fatal(err)
	}
	return map[string]any{"problem": "structural", "planeType": "axisymmetric", "elemType": typ, "nodes": g["nodes"], "elements": g["elements"],
		"materials":  map[string]any{"m": map[string]any{"E": 2e11, "nu": 0.3, "rho": 7800, "alpha": 1.2e-5, "k": 50, "c": 460}},
		"properties": []any{map[string]any{"elements": "all", "material": "m"}},
		"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"uy"}},
			map[string]any{"nodes": map[string]any{"y": h}, "fix": []any{"uy"}}},
		"analysis": map[string]any{"type": "static"}}
}

func axisNode(t *testing.T, model map[string]any, x, y float64) int {
	t.Helper()
	for i, n := range model["nodes"].([]any) {
		p, _ := toVector(n)
		if math.Hypot(p[0]-x, p[1]-y) < 1e-9 {
			return i
		}
	}
	t.Fatalf("no node at %g, %g", x, y)
	return 0
}

// Lamé's tube under pressure, in plane strain: its displacement, its hoop stress and the reactions, with all the types and in geometry
// nonlinear at a low pressure.
func TestAxisymmetricLame(t *testing.T) {
	const a, b, h, p, E, nu = 0.5, 1.0, 0.2, 1e6, 2e11, 0.3
	A, B := p*a*a/(b*b-a*a), p*a*a*b*b/(b*b-a*a)
	ua := (1 + nu) / E * ((1-2*nu)*A*a + B/a)
	for _, c := range []struct {
		typ string
		n   int
		tol float64
	}{{"TR03", 40, 2e-3}, {"TR06", 10, 1e-4}, {"QU04", 40, 1e-3}, {"QU08", 10, 1e-4}, {"QU09", 10, 1e-4}} {
		for _, geometry := range []string{"linear", "nonlinear"} {
			model := axisTube(t, c.typ, a, b, h, c.n, max(2, c.n/5))
			model["loads"] = []any{map[string]any{"boundary": map[string]any{"x": a}, "p": p}}
			model["analysis"] = map[string]any{"type": "static", "geometry": geometry}
			r := solveModel(t, model)
			name := c.typ + " " + geometry
			near(t, name+" u", r.Nodes["ux"][axisNode(t, model, a, 0)], ua, c.tol+2e-5)
			near(t, name+" hoop", r.Nodes["szz"][axisNode(t, model, b, 0)], 2*A, 20*c.tol)
			// the points of Gauss: σθ + σr = 2A everywhere, σy = ν·2A
			for e := range r.Gauss["szz"] {
				sum, n := 0.0, float64(len(r.Gauss["szz"][e]))
				for q := range r.Gauss["szz"][e] {
					sum += (r.Gauss["szz"][e][q] + r.Gauss["sxx"][e][q]) / n
				}
				near(t, name+" sum", sum, 2*A, 0.06)
			}
			top := 0.0
			for _, v := range r.Reactions["fy"] {
				top += math.Abs(v) / 2
			}
			near(t, name+" axial force", top, nu*2*A*math.Pi*(b*b-a*a), 0.01)
		}
	}
}

// A solid disc that turns, in plane stress (free faces, thin): σ(0) = (3+ν)/8·ρω²b².
func TestAxisymmetricDisc(t *testing.T) {
	const b, h, w, E, nu = 1.0, 0.02, 100.0, 2e11, 0.3
	model := axisTube(t, "QU08", 0, b, h, 40, 2)
	model["supports"] = []any{map[string]any{"nodes": []any{0}, "fix": []any{"uy"}}}
	model["loads"] = []any{map[string]any{"spin": w}}
	r := solveModel(t, model)
	c := axisNode(t, model, 0, h/2)
	near(t, "σr", r.Nodes["sxx"][c], (3+nu)/8*7800*w*w*b*b, 2e-3)
	near(t, "σθ", r.Nodes["szz"][c], (3+nu)/8*7800*w*w*b*b, 2e-3)
	near(t, "u", r.Nodes["ux"][axisNode(t, model, b, h/2)], (1-nu)/(4*E)*7800*w*w*b*b*b, 2e-3)
}

// The heat through a tube: logarithmic, its flow 2π·k·h·ΔT/ln(b/a); and its thermal stress.
func TestAxisymmetricHeat(t *testing.T) {
	const a, b, h, T1, E, nu, al = 0.5, 1.0, 0.2, 100.0, 2e11, 0.3, 1.2e-5
	model := axisTube(t, "QU08", a, b, h, 12, 2)
	nodes := model["nodes"].([]any)
	model["problem"] = "thermal"
	delete(model, "supports")
	model["temperatures"] = []any{map[string]any{"nodes": map[string]any{"x": a}, "T": T1}}
	H, flow := 40.0, 0.0 // a convection outside
	model["loads"] = []any{map[string]any{"boundary": map[string]any{"x": b}, "h": H, "Tinf": 0}}
	r := solveModel(t, model)
	Q := T1 / (math.Log(b/a)/(2*math.Pi*50*h) + 1/(H*2*math.Pi*b*h))
	for _, x := range r.Reactions {
		for _, v := range x {
			flow += v
		}
	}
	near(t, "flow", flow, Q, 1e-5)
	Tb := Q / (H * 2 * math.Pi * b * h)
	near(t, "T outside", r.Nodes["T"][axisNode(t, model, b, 0)], Tb, 1e-5)

	model = axisTube(t, "QU08", a, b, h, 12, 2)
	var loads []any
	for i, n := range nodes {
		p, _ := toVector(n)
		loads = append(loads, map[string]any{"nodes": i, "dT": T1 * math.Log(b/p[0]) / math.Log(b/a)})
	}
	model["loads"] = loads
	r = solveModel(t, model)
	k := E * al * T1 / (2 * (1 - nu) * math.Log(b/a))
	ab := a * a / (b*b - a*a) * math.Log(b/a)
	near(t, "hoop inside", r.Nodes["szz"][axisNode(t, model, a, 0)], k*(1-2*b*b/(a*a)*ab), 5e-3)
	near(t, "hoop outside", r.Nodes["szz"][axisNode(t, model, b, 0)], k*(1-2*ab), 5e-3)
}

// The tangent is the derivative of the forces: elastic and plastic, large displacements, with a follower pressure.
func TestAxisymmetricTangent(t *testing.T) {
	for _, typ := range []string{"TR03", "TR06", "QU04", "QU08", "QU09"} {
		for _, plastic := range []bool{false, true} {
			model := axisTube(t, typ, 0.3, 1, 0.7, 2, 2)
			model["analysis"] = map[string]any{"type": "static", "geometry": "nonlinear"}
			if plastic {
				model["properties"] = []any{map[string]any{"elements": "all", "material": "m", "plasticity": map[string]any{"fy": 2e8, "hardening": 1e10}}}
			}
			data, _ := json.Marshal(model)
			m, err := ParseJSON(data)
			if err != nil {
				t.Fatal(err)
			}
			e := m.newSolid(m.elems[1])
			u := make([]float64, 6*len(m.Nodes))
			for i := range u {
				u[i] = 0.02 * math.Sin(float64(7*i+1))
			}
			n := len(e.dofs)
			k := make([]float64, n*n)
			f := e.eval(u, 1, k, false)
			big := 0.0
			for _, v := range k {
				big = math.Max(big, math.Abs(v))
			}
			for i, v := range e.eval(u, 1, nil, false) {
				if math.Abs(v-f[i]) > 1e-10*big {
					t.Fatalf("%s plastic %v: force %g, %g", typ, plastic, v, f[i])
				}
			}
			for j, d := range e.dofs {
				const h = 1e-6
				u[d] += h
				a := e.eval(u, 1, nil, false)
				u[d] -= 2 * h
				b := e.eval(u, 1, nil, false)
				u[d] += h
				for i := range n {
					if num := (a[i] - b[i]) / (2 * h); math.Abs(num-k[i*n+j]) > 1e-5*big {
						t.Fatalf("%s plastic %v: k[%d][%d] = %g, %g", typ, plastic, i, j, k[i*n+j], num)
					}
				}
			}
		}
	}
}

// The collapse of a thick tube without axial strain: p = 2/√3·fy·ln(b/a); just below it stands, plastic through, and
// above it does not.
func TestAxisymmetricCollapse(t *testing.T) {
	const a, b, h, fy = 0.5, 1.0, 0.1, 2e8
	pc := 2 / math.Sqrt(3) * fy * math.Log(b/a)
	run := func(f float64) *Result {
		model := axisTube(t, "QU08", a, b, h, 10, 1)
		model["properties"] = []any{map[string]any{"elements": "all", "material": "m", "plasticity": map[string]any{"fy": fy}}}
		model["loads"] = []any{map[string]any{"boundary": map[string]any{"x": a}, "p": f * pc}}
		model["analysis"] = map[string]any{"type": "static", "increments": 20}
		return solveModel(t, model)
	}
	if r := run(0.99); !r.Convergence.Converged {
		t.Errorf("at 0.99 of the collapse: %+v", r.Convergence)
	}
	if r := run(1.03); r.Convergence.Converged {
		t.Errorf("at 1.03 of the collapse it converged")
	}
}

// The breathing of a thin ring: ω = √(E/ρ)/R.
func TestAxisymmetricRing(t *testing.T) {
	const R, d = 1.0, 0.01
	model := axisTube(t, "QU08", R-d/2, R+d/2, d, 1, 1)
	model["supports"] = []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"uy"}}}
	model["analysis"] = map[string]any{"type": "modal", "modes": 3}
	r := solveModel(t, model)
	near(t, "f", r.Modes[0].F, math.Sqrt(2e11/7800)/R/(2*math.Pi), 1e-3)
}

// Hertz: a ball pressed on a plane, by the linear contact, the nonlinear one by penalty and by dual multipliers: the radius
// of the print a = ∛(3PR/4E*) and the peak pressure 3P/(2πa²).
func TestAxisymmetricHertz(t *testing.T) {
	const R, E, nu, n = 1.0, 1e9, 0.3, 40
	estar := E / (1 - nu*nu)
	const a0 = 0.08
	P := 4 * estar * a0 * a0 * a0 / (3 * R)
	var nodes, elems []any
	for j := 0; j <= n; j++ {
		v := 1 - math.Pow(1-float64(j)/n, 2)
		for i := 0; i <= n; i++ {
			u := math.Pow(float64(i)/n, 2)
			nodes = append(nodes, []any{R * u * math.Sqrt(1-v*v/2), -R * v * math.Sqrt(1-u*u/2)})
		}
	}
	at := func(i, j int) int { return j*(n+1) + i }
	for j := range n {
		for i := range n {
			elems = append(elems, []any{at(i, j+1), at(i+1, j+1), at(i+1, j), at(i, j)})
		}
	}
	ball, start := len(elems), len(nodes)
	nodes = append(nodes, []any{0, -R - 0.1}, []any{0.6, -R - 0.1}, []any{0.6, -R}, []any{0, -R})
	elems = append(elems, []any{start, start + 1, start + 2, start + 3})
	for _, c := range []struct{ geometry, method string }{{"linear", ""}, {"nonlinear", "penalty"}, {"nonlinear", "dual"}} {
		contact := map[string]any{"slave": map[string]any{"elements": "ball", "boundary": map[string]any{"box": []any{[]any{0, -R}, []any{0.3, -0.9}}}},
			"master": map[string]any{"elements": "block", "boundary": map[string]any{"y": -R}}}
		if c.method != "" {
			contact["method"] = c.method
		}
		analysis := map[string]any{"type": "static", "geometry": c.geometry}
		if c.geometry == "nonlinear" {
			analysis["increments"] = 4
		}
		r := solveModel(t, map[string]any{"problem": "structural", "elemType": "QU04", "planeType": "axisymmetric", "nodes": nodes, "elements": elems,
			"materials": map[string]any{"ball": map[string]any{"E": E, "nu": nu}, "block": map[string]any{"E": 1e4 * E, "nu": nu}},
			"properties": []any{map[string]any{"elements": indexRange(0, ball), "material": "ball"},
				map[string]any{"elements": []int{ball}, "material": "block"}},
			"elementSets": map[string]any{"ball": indexRange(0, ball), "block": []int{ball}},
			"supports":    []any{map[string]any{"nodes": indexRange(start, start+4), "fix": []any{"ux", "uy"}}},
			"loads":       []any{map[string]any{"boundary": map[string]any{"y": 0}, "p": P / (math.Pi * R * R)}},
			"contacts":    []any{contact},
			"analysis":    analysis})
		pair := r.Contact.Pairs[0]
		name := c.geometry + " " + c.method
		near(t, name+" force", math.Abs(pair.Force[1]), P, 1e-3)
		t.Logf("%s: peak %g, Hertz %g; active %d", name, pair.MaxPressure, 3*P/(2*math.Pi*a0*a0), pair.Active)
		tol := 0.02
		if c.geometry == "nonlinear" { // the print is 8 % of the radius: not the small one of Hertz
			tol = 0.07
		}
		near(t, name+" peak", pair.MaxPressure, 3*P/(2*math.Pi*a0*a0), tol)
	}
}

// The explicit method: a ring under a sudden pressure swings to twice its static displacement, with the balance of energy; also
// by the implicit one.
func TestAxisymmetricExplicit(t *testing.T) {
	const Rm, d, p = 1.0, 0.02, 1e6
	T := 2 * math.Pi * Rm / math.Sqrt(2e11/7800)
	for _, method := range []string{"explicit", ""} {
		model := axisTube(t, "QU04", Rm-d/2, Rm+d/2, d, 2, 2)
		model["supports"] = []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"uy"}}}
		model["loads"] = []any{map[string]any{"boundary": map[string]any{"x": Rm - d/2}, "p": p}}
		analysis := map[string]any{"type": "transient", "geometry": "nonlinear", "dt": T / 100, "steps": 100}
		if method != "" {
			analysis["method"] = method
		}
		model["analysis"] = analysis
		n := axisNode(t, model, Rm, 0)
		model["output"] = map[string]any{"history": []any{map[string]any{"nodes": n, "fields": []string{"ux"}}}}
		_, r := solveExplicit(t, model, Options{})
		peak := 0.0
		for _, v := range r.History[0].Values {
			peak = math.Max(peak, v[0])
		}
		near(t, "peak "+method, peak, 2*p*(Rm-d/2)*Rm/(2e11*d), 0.02)
	}
}

// The drawing of a body of revolution turned: closed, its outside outwards (the volume of its triangles), and its points move
// along their radius.
func TestAxisymmetricViewer(t *testing.T) {
	const a, b, h = 0.5, 1.0, 0.4
	for _, c := range []struct {
		options map[string]any
		turn    float64
	}{{map[string]any{"thickness": true}, 0.75}, {map[string]any{"revolve": 360}, 1}, {map[string]any{"revolve": 90}, 0.25}} {
		model := axisTube(t, "QU08", a, b, h, 2, 2)
		model["loads"] = []any{map[string]any{"boundary": map[string]any{"x": a}, "p": 1e6}}
		data, _ := json.Marshal(model)
		m, err := ParseJSON(data)
		if err != nil {
			t.Fatal(err)
		}
		c.options["symbols"] = false
		if err := buildViewer(t.Context(), m, Options{}, c.options, func(x *viewerExporter, _ *Result) error {
			v := x.meshes[0]
			vol := 0.0
			for i := 0; i+2 < len(v.vertices); i += 3 {
				p, q, r := v.points[v.vertices[i]], v.points[v.vertices[i+1]], v.points[v.vertices[i+2]]
				vol += p.dot(q.cross(r)) / 6
			}
			near(t, "volume", vol, c.turn*math.Pi*(b*b-a*a)*h, 0.004)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
}

// The spin has its symbol among the loads: an arrow about the axis, with its speed.
func TestSpinSymbol(t *testing.T) {
	model := axisTube(t, "QU08", 0.5, 1, 0.4, 2, 2)
	model["materials"] = map[string]any{"m": map[string]any{"E": 2e11, "nu": 0.3, "rho": 7850}}
	model["loads"] = []any{map[string]any{"spin": 100 * math.Pi}}
	data, _ := json.Marshal(model)
	m, err := ParseJSON(data)
	if err != nil {
		t.Fatal(err)
	}
	if err := buildViewer(t.Context(), m, Options{}, map[string]any{"revolve": 360, "symbols": true}, func(x *viewerExporter, _ *Result) error {
		for _, v := range x.meshes {
			if v.symbols == "loads" && (len(v.labels) != 1 || v.labels[0] != "Spin: 3000 rpm (314.2 rad/s)") {
				t.Errorf("labels %q", v.labels)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestAxisymmetricErrors(t *testing.T) {
	for want, change := range map[string]func(map[string]any){
		"must not be negative": func(m map[string]any) { m["nodes"].([]any)[0] = []any{-0.1, 0} },
		"along the axis":       func(m map[string]any) { m["loads"] = []any{map[string]any{"gravity": []any{1, 0}}} },
		"needs planeType": func(m map[string]any) {
			m["planeType"] = "planeStrain"
			m["loads"] = []any{map[string]any{"spin": 10}}
		},
	} {
		model := axisTube(t, "QU04", 0, 1, 1, 2, 2)
		change(model)
		data, _ := json.Marshal(model)
		if _, err := ParseJSON(data); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("want %q, got %v", want, err)
		}
	}
}
