package fem

import (
	"fmt"
	"math"
	"strings"
	"testing"
)

// a beam clamped at both ends, 6 m, Mp = 100 kN·m, under 60 kN/m: it collapses at w = 16·Mp/L² (hinges at the ends
// at 12·Mp/L², then at midspan)
const plasticBeam = `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[6,0]],"elements":[[0,1]],
	"materials":{"m":{"E":2e8}},"sections":{"s":{"A":0.01,"Iz":1e-4}},
	"properties":[{"elements":0,"divisions":12,"plasticHinges":{"at":[0,0.5,1],"Mp":100%s}}],
	"supports":[{"nodes":[0,1],"fix":"fixed"}],
	"loads":[{"elements":0,"qy":-60}],"analysis":{"type":"static"%s}}`

func TestPlasticBeamCollapse(t *testing.T) {
	r := solve(t, strings.NewReplacer("%s", "").Replace(plasticBeam))
	ps := r.Plastic
	if ps == nil {
		t.Fatal("no plastic summary")
	}
	near(t, "collapse factor", ps.Peak, 16*100/36.0/60, 1e-3)
	if !ps.Mechanism || ps.Yielded != 3 {
		t.Errorf("mechanism %v, yielded %d", ps.Mechanism, ps.Yielded)
	}
	near(t, "ends yield", ps.Sequence[0].Load, 12*100/36.0/60, 1e-3)
	near(t, "deflection when the ends yield", ps.Sequence[0].Value, 1200*36/(384*2e4), 1e-3)
	near(t, "deflection when midspan yields", ps.Sequence[2].Value, 0.015, 1e-3)
	// without an analysis object the steps take their defaults
	r = solve(t, strings.Replace(fill(plasticBeam, "", ""), `,"analysis":{"type":"static"}`, "", 1))
	near(t, "collapse factor without analysis", r.Plastic.Peak, 16*100/36.0/60, 1e-3)
}

// a portal clamped at its feet, columns 4 m, beam 6 m, Mp = 100 everywhere, H = 40 at the top of the left column and
// V = 60 at midspan: the beam mechanism at 2.222, the sway at 2.5, the combined at 600/340 = 1.765
const plasticPortal = `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,4],[6,4],[6,0]],"elements":[[0,1],[1,2],[2,3]],
	"materials":{"m":{"E":2e8,"rho":7.85}},"sections":{"s":{"A":0.01,"Iz":1e-4}},
	"properties":[{"elements":"all","plasticHinges":{"Mp":100}},{"elements":1,"plasticHinges":{"at":[0,0.5,1],"Mp":100}}],
	"supports":[{"nodes":[0,3],"fix":"fixed"}],
	"loads":[%s],"analysis":{"type":"static"%s}}`

func TestPlasticPortal(t *testing.T) {
	r := solve(t, fill(plasticPortal, `{"nodes":1,"fx":40},{"elements":1,"fy":-60,"at":0.5}`, `,"collapse":true`))
	if r.Summary.CriticalFactor == nil || *r.Summary.CriticalFactor != r.Plastic.Peak {
		t.Errorf("critical factor %v", r.Summary.CriticalFactor)
	}
	ps := r.Plastic
	near(t, "collapse factor", ps.Peak, 600/340.0, 2e-3)
	if !ps.Mechanism || r.Convergence.Converged {
		t.Errorf("mechanism %v, converged %v", ps.Mechanism, r.Convergence.Converged)
	}
	// the combined mechanism: the left foot, the beam at midspan, the right column's top and foot
	got := map[string]bool{}
	for _, e := range ps.Sequence {
		got[fmt.Sprintf("%d/%s", e.Element, e.End)] = true
	}
	for _, w := range []string{"0/start", "1/inside", "2/end"} {
		if !got[w] {
			t.Errorf("no hinge %s in %v", w, ps.Sequence)
		}
	}
	// the moments at the hinges that yielded are the plastic moment
	for _, h := range r.Hinges {
		if h.Plastic != nil && h.Plastic.Yielded {
			near(t, "M at a yielded hinge", math.Abs(h.Moment["rz"]), 100, 1e-3)
		}
	}
}

// FRAME3D gives FRAME2D's collapse; a cantilever bent about both axes yields on the ellipse
func TestPlastic3D(t *testing.T) {
	beam3 := strings.NewReplacer(`"FRAME2D"`, `"FRAME3D"`, `[[0,0],[6,0]]`, `[[0,0,0],[6,0,0]]`, `"Iz":1e-4`, `"Iz":1e-4,"Iy":2e-4,"J":1e-4`).Replace(plasticBeam)
	r := solve(t, strings.ReplaceAll(strings.ReplaceAll(beam3, `,"%s`, ""), "%s", ""))
	near(t, "3D collapse factor", r.Plastic.Peak, 16*100/36.0/60, 1e-3)
	L, c, s := 2.0, math.Cos(0.6), math.Sin(0.6)
	mpz, mpy := 275e3*0.1*0.04/4, 275e3*0.2*0.01/4
	r = solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[2,0,0]],"elements":[[0,1]],
		"materials":{"m":{"E":2e8,"nu":0.3,"fy":275e3}},"sections":{"s":{"shape":{"rect":[0.1,0.2]}}},
		"properties":[{"elements":0,"plasticHinges":{"at":[0]}}],"supports":[{"nodes":0,"fix":"fixed"}],
		"loads":[{"nodes":1,"fy":%g,"fz":%g}],"analysis":{"type":"static","collapse":true}}`, -50*c, -50*s))
	// the bar's local y is the global z (its default orientation): fz bends it about local z, fy about local y
	near(t, "biaxial collapse", r.Plastic.Peak, 1/(50*L*math.Hypot(c/mpy, s/mpz)), 2e-3)
	h := r.Hinges[0]
	near(t, "on the ellipse", math.Hypot(h.Moment["ry"]/mpy, h.Moment["rz"]/mpz), 1, 2e-3)
	near(t, "ratio", h.Plastic.Ratio, 1, 1e-6)
}

// with geometry nonlinear a cantilever collapses at Mp/L too (small rotations at the hinge's yield), in 2D and 3D
func TestPlasticNonlinear(t *testing.T) {
	for _, typ := range []string{"FRAME2D", "FRAME3D"} {
		nodes, extra := `[[0,0],[2,0]]`, ""
		if typ == "FRAME3D" {
			nodes, extra = `[[0,0,0],[2,0,0]]`, `,"Iy":1e-4,"J":1e-4`
		}
		for _, geo := range []string{"", `,"geometry":"nonlinear"`} {
			r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"%s","nodes":%s,"elements":[[0,1]],
				"materials":{"m":{"E":2e8,"nu":0.3}},"sections":{"s":{"A":0.01,"Iz":1e-4%s}},
				"properties":[{"elements":0,"divisions":4,"plasticHinges":{"at":[0],"Mp":100}}],"supports":[{"nodes":0,"fix":"fixed"}],
				"loads":[{"nodes":1,"fy":-100}],"analysis":{"type":"static"%s}}`, typ, nodes, extra, geo))
			near(t, typ+geo+" collapse", r.Plastic.Peak, 0.5, 1e-2)
			if !r.Plastic.Mechanism || r.Plastic.Yielded != 1 {
				t.Errorf("%s%s: %+v %v", typ, geo, *r.Plastic, r.Warnings)
			}
		}
	}
}

// a pushover of the portal under its weight (fixed) and a lateral load: the sway mechanism at 10 times it
func TestPlasticPushover(t *testing.T) {
	for _, geo := range []string{"", `,"geometry":"nonlinear"`} {
		r := solve(t, fill(plasticPortal, `{"nodes":1,"fx":10},{"elements":1,"fy":-60,"at":0.5,"fixed":true}`,
			`,"pushover":{"node":1,"dof":"ux","target":0.15}`+geo))
		ps := r.Plastic
		if ps.Pushover == nil || !ps.Pushover.Reached || !r.Convergence.Converged || ps.Mechanism {
			t.Fatalf("%s: %+v %+v %v", geo, *ps, ps.Pushover, r.Warnings)
		}
		if geo == "" {
			near(t, "sway collapse", ps.Peak, 10, 2e-3)
			near(t, "base shear", ps.Pushover.BaseShear, 100, 2e-3)
		} else if ps.Peak > 10 || ps.Peak < 9 { // P-Δ lowers it
			t.Errorf("nonlinear peak %g", ps.Peak)
		}
		last := r.Path[len(r.Path)-1]
		if last.Value < 0.15 || r.Nodes["ux"][1] < 0.15 {
			t.Errorf("%s: the path ends at %g", geo, last.Value)
		}
		for i := 1; i < len(r.Path); i++ {
			if r.Path[i].Value < r.Path[i-1].Value {
				t.Errorf("%s: the path goes back at %d", geo, i)
			}
		}
		if ps.Yielded < 4 {
			t.Errorf("%s: %d hinges yielded", geo, ps.Yielded)
		}
	}
}

// in a modal analysis the plastic hinges are rigid; with combinations each is followed to its own collapse
func TestPlasticOtherAnalyses(t *testing.T) {
	loads := `{"nodes":1,"fx":40},{"elements":1,"fy":-60,"at":0.5}`
	modal := func(m string) []float64 {
		return solve(t, strings.Replace(strings.Replace(m, "%s", loads, 1), `"type":"static"%s`, `"type":"modal","modes":3`, 1)).Frequencies
	}
	plain := strings.Replace(plasticPortal, `"properties":[{"elements":"all","plasticHinges":{"Mp":100}},{"elements":1,"plasticHinges":{"at":[0,0.5,1],"Mp":100}}],`, "", 1)
	a, b := modal(plasticPortal), modal(plain)
	for i := range a {
		near(t, "frequency", a[i], b[i], 1e-5)
	}
	r := solve(t, fill(strings.Replace(plasticPortal, `"supports"`, `"combinations":[{"name":"C1","factors":{"G":1,"W":1}},{"name":"C2","factors":{"G":1,"W":0}}],"supports"`, 1),
		`{"nodes":1,"fx":40,"case":"W"},{"elements":1,"fy":-60,"at":0.5,"case":"G"}`, `,"collapse":true`))
	if r.Plastic == nil {
		t.Fatal("no plastic summary with combinations")
	}
	near(t, "collapse of C1", r.Plastic.Peak, 600/340.0, 2e-3)
	if len(r.Combinations) != 2 || r.Combinations[1].CriticalFactor == nil {
		t.Fatalf("combinations %+v", r.Combinations)
	}
	near(t, "collapse of C2 (the beam)", *r.Combinations[1].CriticalFactor, 4*100/180.0, 2e-3)
}

func TestPlasticErrors(t *testing.T) {
	for _, c := range []struct{ model, want string }{
		{strings.Replace(plasticBeam, `"Mp":100%s`, `"Mp":100%s,"bad":1`, 1), "bad"},
		{strings.Replace(plasticBeam, `"Mp":100%s`, `"at":[0,0.5,0.5]%s`, 1), "two plastic hinges"},
		{strings.Replace(plasticBeam, `"Mp":100%s`, `"at":[0]%s`, 1), "need Mp"},
		{strings.Replace(plasticBeam, `"divisions":12,`, `"divisions":12,"releases":{"start":["rz"]},`, 1), "releases and a plastic hinge"},
		{strings.Replace(strings.Replace(plasticBeam, `"plasticHinges":{"at":[0,0.5,1],"Mp":100%s}`, `"divisions":2%s`, 1), `"type":"static"%s`, `"type":"static","increments":5%s`, 1), "plastic hinges"},
		{strings.Replace(plasticBeam, `"type":"static"%s`, `"type":"static","control":"load","collapse":true%s`, 1), "arc length"},
		{strings.Replace(plasticBeam, `"type":"static"%s`, `"type":"static","pushover":{"node":1,"dof":"ux"}%s`, 1), "target"},
		{strings.Replace(plasticBeam, `"type":"static"%s`, `"type":"static","branch":"secondary"%s`, 1), "geometry nonlinear only"},
		{strings.Replace(plasticBeam, `"Mp":100%s`, `"Mp":-1%s`, 1), "greater than 0"},
		{strings.Replace(strings.Replace(plasticBeam, `"plasticHinges":{"at":[0,0.5,1],"Mp":100%s}`, `"divisions":2%s`, 1), `"qy":-60}`, `"qy":-60,"fixed":true}`, 1), "plastic hinges (the loads not multiplied"},
		{strings.Replace(plasticBeam, `"type":"static"%s`, `"type":"modal","collapse":true%s`, 1), "geometry nonlinear only"},
	} {
		model := strings.NewReplacer("%s", "").Replace(c.model)
		_, err := SolveJSON(t.Context(), []byte(model), Options{})
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
	// on a truss
	_, err := SolveJSON(t.Context(), []byte(`{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[1,0]],"elements":[[0,1]],
		"materials":{"m":{"E":1}},"sections":{"s":{"A":1}},"properties":[{"elements":0,"plasticHinges":{"Mp":1}}],
		"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["uy"]}],"loads":[{"nodes":1,"fx":1}],"analysis":{"type":"static"}}`), Options{})
	if err == nil || !strings.Contains(err.Error(), "for frames") {
		t.Errorf("truss: %v", err)
	}
}

// fill puts a and b at the two %s of a model.
func fill(model, a, b string) string {
	return strings.Replace(strings.Replace(model, "%s", a, 1), "%s", b, 1)
}

func TestPlasticViewer(t *testing.T) {
	m, err := ParseJSON([]byte(fill(plasticBeam, "", "")))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(t.Context(), m, Options{}, map[string]any{"symbols": true})
	if err != nil {
		t.Fatal(err)
	}
	if x.Result == nil || x.Result.Plastic == nil {
		t.Fatal("no plastic result in the viewer")
	}
	var labels []string
	for _, mesh := range x.Results.MeshResults {
		if mesh.Symbols == "supports" {
			labels = mesh.Labels
		}
	}
	s := strings.Join(labels, " | ")
	for _, want := range []string{"Plastic hinge (element 0, start at node 0): Mpz = 100 N·m; yielded 1st at 0.5556 times the loads",
		"Plastic hinge (element 0, at 0.5 of its length): Mpz = 100 N·m; yielded 3rd at 0.7407 times the loads"} {
		if !strings.Contains(s, want) {
			t.Errorf("labels %q, want %q", s, want)
		}
	}
}
