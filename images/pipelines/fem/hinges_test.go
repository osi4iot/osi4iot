package fem

import (
	"context"
	"fmt"
	"math"
	"strings"
	"testing"
)

const hingeBeam = `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[6,0]],"elements":[[0,1]],
	"materials":{"m":{"E":2e8,"rho":7.85}},"sections":{"s":{"A":0.01,"Iz":1e-4}},%s
	"loads":[{"elements":0,"qy":-10},{"nodes":1,"fx":3}],"analysis":{"type":"static"}}`

// A beam clamped at both ends and released at both is simply supported.
func TestHingeReleasedEnds(t *testing.T) {
	released := solve(t, strings.Replace(hingeBeam, "%s", `"supports":[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":["uy","rz"]}],
		"properties":[{"elements":0,"releases":{"start":["rz"],"end":["rz"]}}],`, 1))
	simple := solve(t, strings.Replace(hingeBeam, "%s", `"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["uy"]}],`, 1))
	mid := func(r *Result) float64 { e := r.Elements.Mz[0]; return e[len(e)/2] }
	near(t, "Mz at midspan", mid(released), mid(simple), 1e-9)
	near(t, "Mz at midspan", mid(simple), 10*36/8.0, 1e-9)
	near(t, "ux", released.Nodes["ux"][1], simple.Nodes["ux"][1], 1e-9)
	near(t, "reaction", released.Reactions["fy"]["0"], 30, 1e-9)
	if m := released.Reactions["mz"]["0"]; math.Abs(m) > 1e-9 {
		t.Errorf("a released end takes a moment: %g", m)
	}
}

// A portal pinned at its feet with a hinge between the beam and the right column: the right column only takes an
// axial force.
func TestHingePortal(t *testing.T) {
	h, L, q, H := 3.0, 4.0, 5.0, 2.0
	r := solve(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,3],[4,3],[4,0]],"elements":[[0,1],[1,2],[2,3]],
		"materials":{"m":{"E":2e8}},"sections":{"s":{"A":0.01,"Iz":1e-4}},
		"properties":[{"elements":1,"releases":{"end":["rz"]}}],
		"supports":[{"nodes":[0,3],"fix":"pinned"}],
		"loads":[{"elements":1,"qy":-5},{"nodes":1,"fx":2}],"analysis":{"type":"static"}}`)
	ry3 := q*L/2 + H*h/L
	near(t, "Ry at 3", r.Reactions["fy"]["3"], ry3, 1e-9)
	near(t, "Ry at 0", r.Reactions["fy"]["0"], q*L-ry3, 1e-9)
	near(t, "Rx at 0", r.Reactions["fx"]["0"], -H, 1e-9)
	if x := r.Reactions["fx"]["3"]; math.Abs(x) > 1e-9 {
		t.Errorf("Rx at 3 = %g", x)
	}
	m := r.Elements.Mz[1]
	if math.Abs(m[len(m)-1]) > 1e-9 {
		t.Errorf("the hinge carries a moment: %g", m[len(m)-1])
	}
	// the hinge's rotation is the column's top less the beam's end
	if len(r.Hinges) != 1 || r.Hinges[0].Moment != nil {
		t.Fatalf("hinges %+v", r.Hinges)
	}
	if math.Abs(r.Hinges[0].Rotation["rz"]) < 1e-6 {
		t.Errorf("hinge rotation %g", r.Hinges[0].Rotation["rz"])
	}
	// the same portal in 3D in the plane xz (z for y: about y the opposite of about z)
	r3 := solve(t, portal3DHinge)
	near(t, "3D hinge rotation", r3.Hinges[0].Rotation["ry"], -r.Hinges[0].Rotation["rz"], 1e-9)
}

// Semi-rigid ends: M = qL²/12 / (1 + 2EI/(kL)).
func TestHingeSemiRigid(t *testing.T) {
	EI, L, q, k := 2e8*1e-4, 6.0, 10.0, 5e3
	r := solve(t, strings.Replace(hingeBeam, "%s", `"supports":[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":"fixed"}],
		"properties":[{"elements":0,"releases":{"start":{"rz":5e3},"end":{"rz":5e3}}}],`, 1))
	want := q * L * L / 12 / (1 + 2*EI/(k*L))
	near(t, "end moment", -r.Elements.Mz[0][0], want, 1e-9)
	near(t, "reaction moment", r.Reactions["mz"]["0"], want, 1e-9)
	if len(r.Hinges) != 2 || r.Hinges[0].End != "start" || r.Hinges[1].Node != 1 {
		t.Fatalf("hinges %+v", r.Hinges)
	}
	near(t, "hinge moment", r.Hinges[0].Moment["rz"], -r.Reactions["mz"]["0"], 1e-9) // what the bar does on its node
	near(t, "hinge rotation", r.Hinges[1].Rotation["rz"], -r.Hinges[0].Rotation["rz"], 1e-9)
}

// The portal of TestHingePortal in 3D, in the plane xz, its bars with local y along global y (in-plane bending about
// ry), held in its plane.
const portal3DHinge = `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,3],[4,0,3],[4,0,0]],"elements":[[0,1],[1,2],[2,3]],
	"materials":{"m":{"E":2e8,"nu":0.3,"rho":7.85}},"sections":{"s":{"A":0.01,"Iy":1e-4,"Iz":3e-4,"J":2e-4}},
	"properties":[{"elements":"all","orientation":[0,1,0]},{"elements":1,"releases":{"end":["ry"]}}],
	"supports":[{"nodes":[0,3],"fix":["ux","uy","uz","rx","rz"]},{"nodes":[1,2],"fix":["uy"]}],
	"loads":[{"elements":1,"qz":-5},{"nodes":1,"fx":2}],"analysis":{"type":"static"}}`

func TestHingePortal3D(t *testing.T) {
	r := solve(t, portal3DHinge)
	h, L, q, H := 3.0, 4.0, 5.0, 2.0
	ry3 := q*L/2 + H*h/L
	near(t, "Rz at 3", r.Reactions["fz"]["3"], ry3, 1e-9)
	near(t, "Rx at 0", r.Reactions["fx"]["0"], -H, 1e-9)
	m := r.Elements.My[1]
	if math.Abs(m[len(m)-1]) > 1e-9 || math.Abs(m[0]) < 1 {
		t.Errorf("My of the beam at its ends: %g, %g", m[0], m[len(m)-1])
	}
}

// A space frame with hinges at free nodes (partial releases about the bars' axes) and clamped feet, turned as a
// whole: every analysis gives the same structure turned.
const spaceHinges = `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,3],[4,0,3],[4,2,3],[4,2,0],[0,2,3]],
	"elements":[[0,1],[1,2],[2,3],[3,4],[1,5],[5,3]],"materials":{"m":{"E":2e8,"nu":0.3,"rho":7.85}},
	"sections":{"s":{"A":0.01,"Iy":1e-4,"Iz":2e-4,"J":1e-4}},
	"properties":[{"elements":[0,3],"orientation":[1,0,0]},{"elements":[1,2,4,5],"orientation":[0,0,1]},
		{"elements":1,"releases":{"end":["ry","rz"]}},{"elements":5,"releases":{"start":{"rz":800},"end":["ry"]}},
		{"elements":2,"releases":{"start":["rz"]}}],
	"supports":[{"nodes":[0,4],"fix":"fixed"}],
	"loads":[{"nodes":1,"fx":10,"fy":5},{"nodes":2,"fz":-20,"my":3},{"nodes":3,"fy":-4,"mx":1},{"elements":4,"qz":-3}],
	"analysis":{"type":"static"}}`

func TestHingeTurned3D(t *testing.T) {
	r := turnAbout(vec3{1, 2, 3}, 0.7)
	for _, an := range []string{`{"type":"static"}`, `{"type":"modal","modes":4}`, `{"type":"buckling","modes":2}`,
		`{"type":"transient","dt":0.002,"steps":30},"output":{"fields":"last"}`} {
		model := withAnalysis(spaceHinges, an)
		a, b := solve(t, model), solve(t, turnedModel(t, model, r))
		switch {
		case a.Modes != nil:
			for i := range a.Modes {
				near(t, "frequency", b.Modes[i].F, a.Modes[i].F, 1e-8)
				sameShape(t, "mode", a.Modes[i].Shape, b.Modes[i].Shape, r, 1e-6)
			}
		case a.Buckling != nil:
			for i := range a.Buckling {
				near(t, "buckling factor", b.Buckling[i].Factor, a.Buckling[i].Factor, 1e-8)
			}
		case a.Snapshots != nil:
			sameTurned(t, "transient", a.Snapshots[0].Nodes, b.Snapshots[0].Nodes, nil, nil, r, 1e-7)
		default:
			sameTurned(t, "static", a.Nodes, b.Nodes, nil, nil, r, 1e-9)
			// the forces along the bars, in their local axes, are the same
			for k := range a.Elements.My {
				for i := range a.Elements.My[k] {
					if math.Abs(a.Elements.My[k][i]-b.Elements.My[k][i]) > 1e-7 || math.Abs(a.Elements.Mz[k][i]-b.Elements.Mz[k][i]) > 1e-7 {
						t.Fatalf("element %d station %d: My %g %g, Mz %g %g", k, i, a.Elements.My[k][i], b.Elements.My[k][i], a.Elements.Mz[k][i], b.Elements.Mz[k][i])
					}
				}
			}
			// a hinge carries no moment about its axis
			if m := a.Elements.My[1]; math.Abs(m[len(m)-1]) > 1e-8 || math.Abs(a.Elements.Mz[1][len(m)-1]) > 1e-8 {
				t.Errorf("element 1 at its hinge: My %g, Mz %g", m[len(m)-1], a.Elements.Mz[1][len(m)-1])
			}
		}
	}
}

// A 3D beam clamped at both ends with ry and rz released at both is simply supported (its twist held).
func TestHingeClamped3D(t *testing.T) {
	beam := `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[5,0,0]],"elements":[[0,1]],
		"materials":{"m":{"E":2e8,"nu":0.3,"rho":7.85}},"sections":{"s":{"A":0.01,"Iy":1e-4,"Iz":2e-4,"J":1e-4}},
		%s"loads":[{"elements":0,"qz":-10,"qy":4},{"nodes":1,"fx":-50}],"analysis":{"type":"static"}}`
	for _, an := range []string{`{"type":"static"}`, `{"type":"modal","modes":4}`, `{"type":"buckling","modes":2}`} {
		a := solve(t, withAnalysis(strings.Replace(beam, "%s", `"supports":[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":"fixed"}],
			"properties":[{"elements":0,"releases":{"start":["ry","rz"],"end":["ry","rz"]}}],`, 1), an))
		b := solve(t, withAnalysis(strings.Replace(beam, "%s", `"supports":[{"nodes":0,"fix":["ux","uy","uz","rx"]},{"nodes":1,"fix":["ux","uy","uz","rx"]}],`, 1), an))
		switch {
		case a.Modes != nil:
			for i := range a.Modes {
				near(t, "frequency", a.Modes[i].F, b.Modes[i].F, 1e-9)
			}
		case a.Buckling != nil:
			near(t, "buckling", a.Buckling[0].Factor, b.Buckling[0].Factor, 1e-9)
		default:
			for k, v := range b.Reactions {
				for n, x := range v {
					if math.Abs(a.Reactions[k][n]-x) > 1e-9*(1+math.Abs(x)) {
						t.Errorf("reaction %s %s: %g, want %g", k, n, a.Reactions[k][n], x)
					}
				}
			}
			near(t, "mid My", a.Elements.My[0][5], b.Elements.My[0][5], 1e-9)
		}
	}
}

// The joint's forces are the derivatives of its energy, and its tangent those of its forces (by differences).
func TestHingeJointDerivatives(t *testing.T) {
	ax := turnAbout(vec3{1, 1, 0}, 0.3)
	g := &geoJoint{j: frameJoint{node: 0, hidden: 1}, k: [3]float64{1e3, 7, 2e3}, e0: ax}
	p := &geoProblem{rot: []mat3{expRot(vec3{0.3, -0.5, 0.8}), expRot(vec3{1.1, 0.2, 0.4})}}
	energy := func() float64 {
		psi, _, _, _, _ := p.jointState(g)
		l := g.e0.vec(psi)
		return (g.k[0]*l[0]*l[0] + g.k[1]*l[1]*l[1] + g.k[2]*l[2]*l[2]) / 2
	}
	force := func() []float64 {
		_, _, _, fH, _ := p.jointState(g)
		return []float64{-fH[0], -fH[1], -fH[2], fH[0], fH[1], fH[2]}
	}
	turn := func(i int, e float64) {
		var w vec3
		w[i%3] = e
		p.rot[i/3] = expRot(w).mul(p.rot[i/3])
	}
	const h = 1e-6
	f0 := force()
	_, _, gm, _, _ := p.jointState(g)
	kt := p.jointTangent(g, gm, true)
	for i := range 6 {
		save := append([]mat3(nil), p.rot...)
		turn(i, h)
		wp, fp := energy(), force()
		copy(p.rot, save)
		turn(i, -h)
		wm, fm := energy(), force()
		copy(p.rot, save)
		if d := (wp - wm) / (2 * h); math.Abs(d-f0[i]) > 1e-5*(1+math.Abs(d)) {
			t.Errorf("force %d: %g, by differences %g", i, f0[i], d)
		}
		for j := range 6 {
			if d := (fp[j] - fm[j]) / (2 * h); math.Abs(d-kt[j*6+i]) > 1e-4*(1+math.Abs(d)) {
				t.Errorf("tangent (%d, %d): %g, by differences %g", j, i, kt[j*6+i], d)
			}
		}
	}
}

// With geometry nonlinear: the portal in FRAME2D (tied exactly) and in FRAME3D (by the penalty) give the same large
// displacements, with a hinge and with a semi-rigid connection.
func TestHingeNonlinear2D3D(t *testing.T) {
	for _, rel := range [][2]string{{`["rz"]`, `["ry"]`}, {`{"rz":300}`, `{"ry":300}`}} {
		p2 := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,3],[4,3],[4,0]],"elements":[[0,1],[1,2],[2,3]],
		"materials":{"m":{"E":2e6}},"sections":{"s":{"A":0.01,"Iz":1e-4}},
		"properties":[{"elements":"all","divisions":4},{"elements":1,"releases":{"end":` + rel[0] + `}}],
		"supports":[{"nodes":[0,3],"fix":"pinned"}],
		"loads":[{"elements":1,"qy":-5},{"nodes":1,"fx":2}],"analysis":{"type":"static","geometry":"nonlinear","increments":4}}`
		p3 := strings.Replace(strings.Replace(portal3DHinge, `"E":2e8`, `"E":2e6`, 1), `{"elements":1,"releases":{"end":["ry"]}}`,
			`{"elements":"all","divisions":4},{"elements":1,"releases":{"end":`+rel[1]+`}}`, 1)
		p3 = withAnalysis(p3, `{"type":"static","geometry":"nonlinear","increments":4}`)
		a, b := solve(t, p2), solve(t, p3)
		if a.Nodes["ux"][1] < 0.1 {
			t.Fatalf("not large: %g", a.Nodes["ux"][1])
		}
		for i := range 4 {
			near(t, "ux "+rel[0], b.Nodes["ux"][i]+1, a.Nodes["ux"][i]+1, 1e-8)
			near(t, "uz "+rel[0], b.Nodes["uz"][i]+1, a.Nodes["uy"][i]+1, 1e-8)
		}
	}
}

// In 3D the components not released carry moments: under small loads the penalty gives the linear analysis (to the
// 10⁻⁶ the penalty lets through), and the turned model the same structure turned (also in the dynamics).
func TestHingeNonlinear3D(t *testing.T) {
	small := strings.NewReplacer(`"fx":10,"fy":5`, `"fx":0.001,"fy":0.0005`, `"fz":-20,"my":3`, `"fz":-0.002,"my":0.0003`,
		`"fy":-4,"mx":1`, `"fy":-0.0004,"mx":0.0001`, `"qz":-3`, `"qz":-0.0003`).Replace(spaceHinges)
	lin := solve(t, small)
	nl := solve(t, withAnalysis(small, `{"type":"static","geometry":"nonlinear","increments":1}`))
	sameTurned(t, "small loads", lin.Nodes, nl.Nodes, nil, nil, identity3, 1e-5)
	soft := strings.Replace(spaceHinges, `"E":2e8`, `"E":2e6`, 1)
	r := turnAbout(vec3{1, 2, 3}, 0.7)
	for _, an := range []string{`{"type":"static","geometry":"nonlinear","increments":4}`,
		`{"type":"transient","geometry":"nonlinear","dt":0.005,"steps":20},"output":{"fields":"last"}`} {
		model := withAnalysis(soft, an)
		a, b := solve(t, model), solve(t, turnedModel(t, model, r))
		if a.Snapshots != nil {
			sameTurned(t, "transient", a.Snapshots[0].Nodes, b.Snapshots[0].Nodes, nil, nil, r, 1e-6)
			if a.Energy.Balance > 1e-6 {
				t.Errorf("energy balance %g", a.Energy.Balance)
			}
			continue
		}
		sameTurned(t, "static", a.Nodes, b.Nodes, nil, nil, r, 1e-6)
		// the bar's results are in the axes of its chord, which turn from the hinge's by the bending of its end
		m := a.Elements.My[1]
		if math.Abs(m[len(m)-1]) > 1e-3*math.Abs(a.Elements.My[1][0]) {
			t.Errorf("element 1 at its hinge: My %g (at its start %g)", m[len(m)-1], a.Elements.My[1][0])
		}
	}
}

// FRAME2D with geometry nonlinear: the hinged portal turned, statics and dynamics; and a column clamped at both ends
// and released at both buckles as a pinned one.
func TestHingeNonlinear2D(t *testing.T) {
	portal := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,3],[4,3],[4,0]],"elements":[[0,1],[1,2],[2,3]],
		"materials":{"m":{"E":2e6,"rho":7.85}},"sections":{"s":{"A":0.01,"Iz":1e-4}},
		"properties":[{"elements":1,"releases":{"end":["rz"],"start":{"rz":500}}}],
		"supports":[{"nodes":[0,3],"fix":"pinned"}],
		"loads":[{"elements":1,"qy":-5},{"nodes":1,"fx":2}],"analysis":{"type":"static"}}`
	r := turnAbout(vec3{0, 0, 1}, 0.4)
	for _, an := range []string{`{"type":"static","geometry":"nonlinear","increments":4}`,
		`{"type":"static","geometry":"nonlinear","control":"arcLength","increments":6}`,
		`{"type":"transient","geometry":"nonlinear","dt":0.005,"steps":20},"output":{"fields":"last"}`} {
		model := withAnalysis(portal, an)
		a, b := solve(t, model), solve(t, turnedModel(t, model, r))
		if a.Snapshots != nil {
			sameTurned(t, "transient", a.Snapshots[0].Nodes, b.Snapshots[0].Nodes, nil, nil, r, 1e-7)
			continue
		}
		sameTurned(t, an, a.Nodes, b.Nodes, nil, nil, r, 1e-7)
	}
	column := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,4]],"elements":[[0,1]],
		"materials":{"m":{"E":2e8}},"sections":{"s":{"A":1,"Iz":1e-4}},%s
		"loads":[{"nodes":1,"fy":-20000}],"analysis":{"type":"static","geometry":"nonlinear","control":"arcLength","increments":10,"frameDivisions":8}}`
	a := solve(t, strings.Replace(column, "%s", `"supports":[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":["ux","rz"]}],
		"properties":[{"elements":0,"releases":{"start":["rz"],"end":["rz"]}}],`, 1))
	b := solve(t, strings.Replace(column, "%s", `"supports":[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":["ux"]}],`, 1))
	if len(a.Critical) == 0 || len(b.Critical) == 0 {
		t.Fatalf("critical points: %d, %d", len(a.Critical), len(b.Critical))
	}
	near(t, "critical load", a.Critical[0].Load, b.Critical[0].Load, 1e-6)
}

func TestHingeErrors(t *testing.T) {
	beam := func(props, sup string) string {
		return `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[3,0],[6,0]],"elements":[[0,1],[1,2]],
		"materials":{"m":{"E":2e8}},"sections":{"s":{"A":0.01,"Iz":1e-4}},"properties":[` + props + `],
		"supports":` + sup + `,"loads":[{"nodes":1,"fy":-10}],"analysis":{"type":"static"}}`
	}
	ss := `[{"nodes":0,"fix":"pinned"},{"nodes":2,"fix":["uy"]}]`
	for _, c := range []struct{ model, want string }{
		{beam(`{"elements":0,"releases":{"end":["ry"]}}`, ss), "are rz"},
		{beam(`{"elements":0,"releases":{"end":{"rz":-1}}}`, ss), "rz"},
		{beam(`{"elements":0,"releases":{"middle":["rz"]}}`, ss), "unknown key"},
		{beam(`{"elements":0,"releases":{"end":["rz"]}}`, ss), "released ends"},
		{beam(`{"elements":0,"releases":{"start":["rz"]}}`, `[{"nodes":0,"fix":{"ux":0,"uy":0,"rz":0.01}},{"nodes":2,"fix":["uy"]}]`), "other than 0"},
		{strings.Replace(spaceHinges, `{"elements":1,"releases":{"end":["ry","rz"]}}`, `{"elements":1,"releases":{"end":["rx"],"start":["rx"]}}`, 1), "twist"},
	} {
		_, err := SolveJSON(context.Background(), []byte(c.model), Options{})
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
	// both ends at node 1 released: one of them is kept tied, so it is a single hinge (a mechanism all the same here,
	// but with supports at both ends clamped it holds)
	r := solve(t, beam(`{"elements":0,"releases":{"end":["rz"]}},{"elements":1,"releases":{"start":["rz"]}}`, `[{"nodes":0,"fix":"fixed"},{"nodes":2,"fix":"fixed"}]`))
	if len(r.Hinges) != 1 || r.Hinges[0].Element != 1 {
		t.Fatalf("hinges %+v", r.Hinges)
	}
	near(t, "hinge midspan moment", r.Elements.Mz[0][len(r.Elements.Mz[0])-1], 0, 1e-9)
}

// The released beam is the simply supported one in every analysis.
func TestHingeReleasedAnalyses(t *testing.T) {
	beam := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[3,0],[6,0]],"elements":[[0,1],[1,2]],
	"materials":{"m":{"E":2e8,"rho":7.85}},"sections":{"s":{"A":0.01,"Iz":1e-4}},%s
	"loads":[{"elements":[0,1],"qy":-10},{"nodes":1,"fy":-5},{"nodes":2,"fx":3}],"analysis":{"type":"static"}}`
	released := strings.Replace(beam, "%s", `"supports":[{"nodes":0,"fix":"fixed"},{"nodes":2,"fix":["uy","rz"]}],
		"properties":[{"elements":0,"releases":{"start":["rz"]}},{"elements":1,"releases":{"end":["rz"]}},{"elements":"all","divisions":4}],`, 1)
	simple := strings.Replace(beam, "%s", `"supports":[{"nodes":0,"fix":"pinned"},{"nodes":2,"fix":["uy"]}],
		"properties":[{"elements":"all","divisions":4}],`, 1)
	compress := strings.NewReplacer(`{"nodes":2,"fx":3}`, `{"nodes":2,"fx":-3}`, `{"elements":[0,1],"qy":-10},{"nodes":1,"fy":-5},`, ``)
	for _, an := range []string{`{"type":"static"}`, `{"type":"modal","modes":3}`, `{"type":"buckling","modes":2}`,
		`{"type":"harmonic","method":"direct","frequencies":[5,40],"damping":{"ratio":0.02}},"output":{"history":[{"nodes":1,"fields":["uy","ux"]}]}`,
		`{"type":"transient","dt":0.002,"steps":40},"output":{"fields":"last"}`,
		`{"type":"static","geometry":"nonlinear","increments":3}`} {
		a, b := withAnalysis(released, an), withAnalysis(simple, an)
		if strings.Contains(an, "buckling") {
			a, b = compress.Replace(a), compress.Replace(b)
		}
		x, y := solve(t, a), solve(t, b)
		node1 := func(n map[string][]float64) {
			for _, f := range []string{"ux", "uy", "rz"} {
				near(t, an+" "+f, n[f][1]+1, y.Nodes[f][1]+1, 1e-9)
			}
		}
		switch {
		case x.Modes != nil:
			for i := range y.Modes {
				near(t, "frequency", x.Modes[i].F, y.Modes[i].F, 1e-9)
			}
		case x.Buckling != nil:
			near(t, "buckling", x.Buckling[0].Factor, y.Buckling[0].Factor, 1e-9)
			near(t, "Euler", y.Buckling[0].Factor*3, math.Pi*math.Pi*2e8*1e-4/36, 1e-3)
		case len(x.History) > 0 && len(x.Snapshots) == 0:
			for c := range y.History {
				for f := range 2 {
					near(t, "harmonic amplitude", x.History[c].Amplitude[f][0], y.History[c].Amplitude[f][0], 1e-8)
					near(t, "harmonic phase", x.History[c].Phase[f][0], y.History[c].Phase[f][0], 1e-8)
				}
			}
		case x.Snapshots != nil:
			for _, f := range []string{"ux", "uy", "rz"} {
				near(t, "transient "+f, x.Snapshots[0].Nodes[f][1]+1, y.Snapshots[0].Nodes[f][1]+1, 1e-9)
			}
		default:
			node1(x.Nodes)
			near(t, an+" reaction", x.Reactions["fy"]["0"], y.Reactions["fy"]["0"], 1e-9)
		}
	}
}

func TestHingeViewer(t *testing.T) {
	m, err := ParseJSON([]byte(spaceHinges))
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
	for _, want := range []string{"Hinge (element 1, end at node 2): ry released, rz released",
		"Hinge (element 5, start at node 5): rz semi-rigid, k = 800 N·m/rad"} {
		if !strings.Contains(s, want) {
			t.Errorf("labels %q, want %q", s, want)
		}
	}
}

// A beam between the faces of two clamped columns, on rigid offsets, hinged at the ends of the offsets: a simply
// supported span of the clear length, whose shears reach the nodes as moments through the offsets.
func TestHingeOffset(t *testing.T) {
	q, L, e := 10.0, 6.0, 0.5
	r := solve(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[6,0]],"elements":[[0,1]],
		"materials":{"m":{"E":2e8}},"sections":{"s":{"A":0.01,"Iz":1e-4}},
		"properties":[{"elements":0,"offset":{"start":[0.5,0],"end":[-0.5,0]},"releases":{"start":["rz"],"end":["rz"]}}],
		"supports":[{"nodes":[0,1],"fix":"fixed"}],"loads":[{"elements":0,"qy":-10}],"analysis":{"type":"static"}}`)
	l := L - 2*e
	near(t, "reaction", r.Reactions["fy"]["0"], q*l/2, 1e-9)
	near(t, "moment at the node", r.Reactions["mz"]["0"], q*l/2*e, 1e-9)
	m := r.Elements.Mz[0]
	near(t, "midspan", m[len(m)/2], q*l*l/8, 1e-9)
	if math.Abs(m[0]) > 1e-9 || math.Abs(m[len(m)-1]) > 1e-9 {
		t.Errorf("moments at the hinges: %g, %g", m[0], m[len(m)-1])
	}
	// the end turns, its node does not
	near(t, "hinge rotation", r.Hinges[0].Rotation["rz"], -q*l*l*l/(24*2e8*1e-4), 1e-9)

	// semi-rigid at the end of a vertical offset (a beam below the axis of the columns' node), against the same
	// connection on a short bar a thousand times stiffer in place of the offset
	semi := `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[0,3],[5,3],[5,0]%s],"elements":[[0,1],%s,[2,3]],
		"materials":{"m":{"E":2e8}},"sections":{"s":{"A":0.01,"Iz":1e-4},"stiff":{"A":10,"Iz":0.1}},
		"properties":[{"elements":"all","section":"s"},%s],"supports":[{"nodes":[0,3],"fix":"fixed"}],
		"loads":[{"elements":1,"qy":-8},{"nodes":1,"fx":3}],"analysis":{"type":"static"}}`
	a := solve(t, fmt.Sprintf(semi, "", "[1,2]", `{"elements":1,"offset":[0,-0.4],"releases":{"start":{"rz":4000},"end":["rz"]}}`))
	b := solve(t, fmt.Sprintf(semi, ",[0,2.6],[5,2.6]", "[4,5],[1,4],[2,5]",
		`{"elements":[2,3],"section":"stiff"},{"elements":1,"releases":{"start":{"rz":4000},"end":["rz"]}}`))
	for _, f := range []string{"ux", "uy", "rz"} {
		for n := range 4 {
			near(t, f, a.Nodes[f][n]+1, b.Nodes[f][n]+1, 2e-4)
		}
	}
	near(t, "semi-rigid moment", a.Hinges[0].Moment["rz"], b.Hinges[0].Moment["rz"], 2e-3)
}

// Offsets, hinges at their ends and a node held in part of its rotations, in a space frame turned as a whole.
func TestHingeOffsetTurned3D(t *testing.T) {
	model := strings.NewReplacer(`{"nodes":[0,4],"fix":"fixed"}`, `{"nodes":4,"fix":"fixed"},{"nodes":0,"fix":["ux","uy","uz","rx"]}`,
		`{"elements":2,"releases":{"start":["rz"]}}`, `{"elements":2,"releases":{"start":["rz"]},"offset":{"start":[0.1,0.2,-0.15]},"offsetAxes":"local"},{"elements":0,"releases":{"start":["ry"]}}`,
		`{"elements":1,"releases":{"end":["ry","rz"]}}`, `{"elements":1,"releases":{"end":["ry","rz"]},"offset":{"end":[-0.2,0.1,-0.2]},"offsetAxes":"local"}`).Replace(spaceHinges)
	r := turnAbout(vec3{-1, 2, 1}, 1.1)
	for _, an := range []string{`{"type":"static"}`, `{"type":"modal","modes":4}`, `{"type":"transient","dt":0.002,"steps":30},"output":{"fields":"last"}`} {
		m := withAnalysis(model, an)
		a, b := solve(t, m), solve(t, turnedModel(t, m, r))
		switch {
		case a.Modes != nil:
			for i := range a.Modes {
				near(t, "frequency", b.Modes[i].F, a.Modes[i].F, 1e-8)
			}
		case a.Snapshots != nil:
			sameTurned(t, "transient", a.Snapshots[0].Nodes, b.Snapshots[0].Nodes, nil, nil, r, 1e-7)
		default:
			sameTurned(t, "static", a.Nodes, b.Nodes, nil, nil, r, 1e-9)
			for k := range a.Elements.My {
				last := len(a.Elements.My[k]) - 1
				for _, i := range []int{0, last} {
					if math.Abs(a.Elements.My[k][i]-b.Elements.My[k][i]) > 1e-7 || math.Abs(a.Elements.Mz[k][i]-b.Elements.Mz[k][i]) > 1e-7 {
						t.Fatalf("element %d station %d: My %g %g, Mz %g %g", k, i, a.Elements.My[k][i], b.Elements.My[k][i], a.Elements.Mz[k][i], b.Elements.Mz[k][i])
					}
				}
			}
			m1 := a.Elements.My[1]
			if math.Abs(m1[len(m1)-1]) > 1e-8 || math.Abs(a.Elements.Mz[1][len(m1)-1]) > 1e-8 || math.Abs(a.Elements.My[0][0]) > 1e-8 {
				t.Errorf("moments at hinges: %g %g %g", m1[len(m1)-1], a.Elements.Mz[1][len(m1)-1], a.Elements.My[0][0])
			}
			// equilibrium: the summary's balance of forces
			if len(a.Warnings) > 0 {
				t.Logf("warnings %v", a.Warnings)
			}
		}
	}
}
