package fem

import (
	"encoding/json"
	"math"
	"testing"
)

// twoBlocks2D is a block of 1 × 0.5 on another (different meshes): the model with the contact given and its loads,
// supports and analysis.
func twoBlocks2D(t *testing.T, typ string, contact map[string]any, extra map[string]any) (map[string]any, int) {
	t.Helper()
	nodes, elems, start := twoBodies(t, "rect",
		map[string]any{"lx": 1, "ly": 0.5, "nx": 4, "ny": 2, "elemType": typ},
		map[string]any{"lx": 1, "ly": 0.5, "nx": 3, "ny": 2, "elemType": typ, "origin": []any{0, 0.5}})
	nLower := 0
	for i := range elems {
		for _, k := range elems[i].([]any) {
			if toInt(k) < start {
				nLower = i + 1
			}
		}
	}
	c := map[string]any{"slave": map[string]any{"elements": "upper", "boundary": map[string]any{"y": 0.5}},
		"master": map[string]any{"elements": "lower", "boundary": map[string]any{"y": 0.5}}}
	for k, v := range contact {
		c[k] = v
	}
	model := map[string]any{"problem": "structural", "elemType": typ, "planeType": "planeStress",
		"nodes": nodes, "elements": elems, "materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0.3}},
		"sections":    map[string]any{"s": map[string]any{"t": 1}},
		"elementSets": map[string]any{"lower": indexRange(0, nLower), "upper": indexRange(nLower, len(elems))},
		"contacts":    []any{c}, "analysis": map[string]any{"type": "static"}}
	for k, v := range extra {
		model[k] = v
	}
	return model, start
}

// The patch test by the penalty, with friction: the pressure goes through uniform and the force is the load.
func TestContactPenaltyPatch(t *testing.T) {
	const q = 1e6
	for _, typ := range []string{"QU04", "TR03", "QU08", "TR06"} {
		t.Run(typ, func(t *testing.T) {
			model, _ := twoBlocks2D(t, typ, map[string]any{"friction": 0.3}, map[string]any{
				"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"uy"}}, map[string]any{"nodes": 0, "fix": []any{"ux"}},
					map[string]any{"nodes": map[string]any{"near": []any{0, 1}}, "fix": []any{"ux"}}},
				"loads": []any{map[string]any{"boundary": map[string]any{"y": 1}, "p": q}}})
			r := solveModel(t, model)
			if !r.Convergence.Converged {
				t.Fatalf("%+v", r.Convergence)
			}
			c := r.Contact.Pairs[0]
			if c.Active != c.Nodes || c.Nodes == 0 {
				t.Fatalf("%+v", c)
			}
			near(t, "force", c.Force[1], q, 1e-6)
			worst := 0.0
			for _, p := range c.Points {
				worst = math.Max(worst, math.Abs(p.Pressure/q-1))
			}
			if worst > 1e-6 {
				t.Errorf("pressure %g from the load", worst)
			}
			// the penetration of the penalty: p·h/(100·E), h the lesser mean size of the facets
			near(t, "gap", c.Points[0].Gap, -q*0.25/(100*1e9), 1e-3)
			near(t, "equilibrium", r.Summary.Reactions["fy"], q, 1e-6)
		})
	}
}

// A block pressed on another and dragged by its top: it sticks while the force is below μ·N, then slides with the
// force μ·N.
func TestContactFrictionSlide(t *testing.T) {
	const q, mu = 1e6, 0.3
	for _, slide := range []float64{1e-4, 1e-2} {
		model, _ := twoBlocks2D(t, "QU04", map[string]any{"friction": mu}, map[string]any{
			"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"ux", "uy"}},
				map[string]any{"nodes": map[string]any{"y": 1}, "fix": map[string]any{"ux": slide}}},
			"loads":    []any{map[string]any{"boundary": map[string]any{"y": 1}, "p": q}},
			"analysis": map[string]any{"type": "static", "increments": 4}})
		r := solveModel(t, model)
		if !r.Convergence.Converged {
			t.Fatalf("%+v", r.Convergence)
		}
		c := r.Contact.Pairs[0]
		slips := 0
		for _, p := range c.Points {
			if p.Slip {
				slips++
			}
		}
		t.Logf("slide %g: force %v, slipping %d of %d", slide, c.Force, slips, len(c.Points))
		if slide > 1e-3 {
			near(t, "friction", -c.Force[0], mu*q, 1e-6)
			if slips < len(c.Points)-1 { // one may be at the limit, sticking
				t.Errorf("%d of %d slip", slips, len(c.Points))
			}
		} else if math.Abs(c.Force[0]) > 0.9*mu*q || slips == len(c.Points) {
			t.Errorf("it should stick: %v, %d slip", c.Force, slips)
		}
	}
}

// The tangent of the contact by the penalty against differences of its forces, sticking and slipping.
func TestContactPenaltyTangent(t *testing.T) {
	model, _ := twoBlocks2D(t, "QU04", map[string]any{"friction": 0.3}, map[string]any{
		"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"ux", "uy"}}}})
	b, _ := json.Marshal(model)
	m, err := ParseJSON(b)
	if err != nil {
		t.Fatal(err)
	}
	nd := 6 * len(m.Nodes)
	c := newContactRun(m, nd)
	rng := uint64(7)
	rnd := func() float64 {
		rng = rng*6364136223846793005 + 1442695040888963407
		return float64(rng>>11)/float64(1<<53) - 0.5
	}
	for _, tang := range []float64{1e-8, 1e-5} { // stick, slip
		u := make([]float64, nd)
		for k := range m.Nodes {
			if m.Nodes[k][1] > 0.25 {
				u[6*k] = tang * (1 + 0.1*rnd())
				u[6*k+1] = -1e-6 * (1 + 0.1*rnd())
			}
		}
		c.evaluate(u)
		f0 := make([]float64, len(u))
		c.forces(f0)
		kf := map[[2]int]float64{}
		c.each(func(dofs []int, k []float64) {
			n := len(dofs)
			for i := range n {
				for j := range n {
					kf[[2]int{dofs[i], dofs[j]}] += k[i*n+j]
				}
			}
		})
		slips := 0
		for _, it := range c.items {
			if it.slip {
				slips++
			}
		}
		worst, big := 0.0, 0.0
		for d := range u {
			if d%6 > 1 {
				continue
			}
			h := 1e-10
			u2 := append([]float64(nil), u...)
			u2[d] += h
			c.evaluate(u2)
			f := make([]float64, len(u))
			c.forces(f)
			for e := range u {
				if e%6 > 1 {
					continue
				}
				fd := (f[e] - f0[e]) / h
				big = math.Max(big, math.Abs(fd))
				worst = math.Max(worst, math.Abs(fd-kf[[2]int{e, d}]))
			}
		}
		t.Logf("tangential %g: %d of %d slip, worst %g of %g", tang, slips, len(c.items), worst, big)
		if worst > 1e-4*big {
			t.Errorf("tangential %g: the tangent is off by %g of %g", tang, worst, big)
		}
	}
}

// Large sliding: a block of 1 × 0.5 dragged by its top a whole length of its own over a block three times as long,
// pressed by a dead pressure, geometry nonlinear: the contact found again as it goes, its normal force the load and
// its friction μ·N all the way; without friction it slides freely, and in the middle of the long block its pressure is
// symmetric (a punch: more at its edges).
func TestContactLargeSliding(t *testing.T) {
	const q, mu = 1e6, 0.3
	for _, f := range []float64{0, mu} {
		nodes, elems, start := twoBodies(t, "rect",
			map[string]any{"lx": 3, "ly": 0.5, "nx": 12, "ny": 2},
			map[string]any{"lx": 1, "ly": 0.5, "nx": 3, "ny": 2, "origin": []any{0, 0.5}})
		nLower := 24
		_ = start
		contact := map[string]any{"slave": map[string]any{"elements": "upper", "boundary": map[string]any{"y": 0.5}},
			"master": map[string]any{"elements": "lower", "boundary": map[string]any{"y": 0.5}}}
		if f > 0 {
			contact["friction"] = f
		}
		model := map[string]any{"problem": "structural", "elemType": "QU04", "planeType": "planeStress",
			"nodes": nodes, "elements": elems, "materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0.3}},
			"sections":    map[string]any{"s": map[string]any{"t": 1}},
			"elementSets": map[string]any{"lower": indexRange(0, nLower), "upper": indexRange(nLower, len(elems))},
			"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"ux", "uy"}},
				map[string]any{"nodes": map[string]any{"y": 1}, "fix": map[string]any{"ux": 1}}},
			"loads":    []any{map[string]any{"boundary": map[string]any{"y": 1}, "p": q}},
			"contacts": []any{contact},
			"analysis": map[string]any{"type": "static", "geometry": "nonlinear", "increments": 10}}
		r := solveModel(t, model)
		if !r.Convergence.Converged {
			t.Fatalf("friction %g: %+v", f, r.Convergence)
		}
		c := r.Contact.Pairs[0]
		t.Logf("friction %g: %d in contact of %d, force %v, %d slip, steps %d, iterations %d", f, c.Active, c.Nodes, c.Force, c.Slipping, len(r.Path), r.Convergence.Iterations)
		near(t, "normal", c.Force[1], q, 1e-3)
		if d := math.Abs(-c.Force[0]/q - f); d > 1e-3*mu {
			t.Errorf("friction %g, want %g", -c.Force[0]/q, f)
		}
		if c.Active != 4 {
			t.Errorf("%+v", c)
		}
		// the upper block moved by a length
		near(t, "moved", r.Nodes["ux"][start], 1, 0.05)
		if f == 0 {
			ps := c.Points
			near(t, "symmetric edges", ps[0].Pressure, ps[3].Pressure, 1e-3)
			near(t, "symmetric middle", ps[1].Pressure, ps[2].Pressure, 1e-3)
			if ps[0].Pressure < ps[1].Pressure {
				t.Errorf("a punch presses more at its edges: %+v", ps)
			}
		}
	}
}

// A block thrown along another with v0, under its weight, geometry nonlinear and the energy-conserving dynamics: the
// friction stops it at μ·g, after v0²/(2·μ·g); without friction it keeps its speed, the energy kept.
func TestContactDynamics(t *testing.T) {
	for _, method := range []string{"penalty", "dual"} {
		t.Run(method, func(t *testing.T) { contactDynamics(t, method) })
	}
}

func contactDynamics(t *testing.T, method string) {
	const v0, g, mu = 2.0, 9.81, 0.3
	for _, f := range []float64{0, mu} {
		nodes, elems, start := twoBodies(t, "rect",
			map[string]any{"lx": 3, "ly": 0.5, "nx": 12, "ny": 2},
			map[string]any{"lx": 1, "ly": 0.5, "nx": 3, "ny": 2, "origin": []any{0, 0.5}})
		contact := map[string]any{"slave": map[string]any{"elements": "upper", "boundary": map[string]any{"y": 0.5}},
			"master": map[string]any{"elements": "lower", "boundary": map[string]any{"y": 0.5}}, "method": method}
		if f > 0 {
			contact["friction"] = f
		}
		var upper []int
		for k := start; k < len(nodes); k++ {
			upper = append(upper, k)
		}
		model := map[string]any{"problem": "structural", "elemType": "QU04", "planeType": "planeStress",
			"nodes": nodes, "elements": elems, "materials": map[string]any{"m": map[string]any{"E": 1e8, "nu": 0.3, "rho": 1000}},
			"sections":    map[string]any{"s": map[string]any{"t": 1}},
			"elementSets": map[string]any{"lower": indexRange(0, 24), "upper": indexRange(24, len(elems))},
			"supports":    []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"ux", "uy"}}},
			"loads":       []any{map[string]any{"gravity": []any{0, -g}}},
			"initial":     []any{map[string]any{"nodes": upper, "v": map[string]any{"ux": v0}}},
			"contacts":    []any{contact},
			"analysis":    map[string]any{"type": "transient", "geometry": "nonlinear", "dt": 0.01, "steps": 100},
			"output":      map[string]any{"history": []any{map[string]any{"nodes": start, "fields": []any{"ux"}}}}}
		if f > 0 { // the friction excites the blocks' own vibrations, which the stiffness damping takes away
			model["analysis"].(map[string]any)["damping"] = map[string]any{"rayleigh": map[string]any{"alpha": 0, "beta": 1e-3}}
		}
		r := solveModel(t, model)
		if !r.Convergence.Converged {
			t.Fatalf("friction %g: %+v", f, r.Convergence)
		}
		v := r.History[0].Values
		end := v[len(v)-1][0]
		e := r.Energy
		t.Logf("friction %g: moved %g in 1 s, iterations %d", f, end, r.Convergence.Iterations)
		if f == 0 {
			near(t, "free", end, v0, 0.01)
		} else {
			near(t, "stopped at", end, v0*v0/(2*mu*g), 0.005)
			// the friction took the kinetic energy, ½·m·v0² of the upper block (and the damping a little)
			near(t, "dissipated", e.Dissipated[len(e.Dissipated)-1], 0.5*500*v0*v0, 0.02)
		}
		if e.Balance > 1e-6 {
			t.Errorf("energy balance %g", e.Balance)
		}
	}
}

// Self contact: the two blocks of TestContactLargeSliding as one surface (all their free sides), the upper one pressed
// and dragged a whole length of its own with friction, geometry nonlinear; and pressed only, geometry linear. Each
// side of the contact is slave and master in turn: both are pressed, the load goes through to the ground, and the
// nodes that slip have the shear μ·p.
func TestContactSelf(t *testing.T) {
	const q, mu = 1e6, 0.3
	for _, geo := range []string{"linear", "nonlinear"} {
		nodes, elems, start := twoBodies(t, "rect",
			map[string]any{"lx": 3, "ly": 0.5, "nx": 12, "ny": 2},
			map[string]any{"lx": 1, "ly": 0.5, "nx": 3, "ny": 2, "origin": []any{0, 0.5}})
		slide := 1.0
		if geo == "linear" {
			slide = 0
		}
		r := solveModel(t, map[string]any{"problem": "structural", "elemType": "QU04", "planeType": "planeStress",
			"nodes": nodes, "elements": elems, "materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0.3}},
			"sections": map[string]any{"s": map[string]any{"t": 1}},
			"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"ux", "uy"}},
				map[string]any{"nodes": map[string]any{"y": 1}, "fix": map[string]any{"ux": slide}}},
			"loads":    []any{map[string]any{"boundary": map[string]any{"y": 1}, "p": q}},
			"contacts": []any{map[string]any{"self": map[string]any{"elements": indexRange(0, len(elems))}, "friction": mu}},
			"analysis": map[string]any{"type": "static", "geometry": geo, "increments": 10}})
		if !r.Convergence.Converged {
			t.Fatalf("%s: %+v", geo, r.Convergence)
		}
		c := r.Contact.Pairs[0]
		var upper, lower float64
		slips := 0
		pressed := 0
		for _, p := range c.Points {
			if p.Pressure == 0 {
				continue
			}
			pressed++
			if p.Slip {
				slips++
				near(t, "friction", p.Shear, mu*p.Pressure, 1e-6)
			}
			if p.Node >= start {
				upper += p.Pressure
			} else {
				lower += p.Pressure
			}
		}
		t.Logf("%s: %d pressed, resultant %v, reaction %g, iterations %d", geo, pressed, c.Force, r.Summary.Reactions["fx"], r.Convergence.Iterations)
		if upper == 0 || lower == 0 {
			t.Errorf("%s: both sides are pressed: %g, %g", geo, upper, lower)
		}
		// the load goes through: the vertical reactions of the ground are the load
		near(t, geo+" fy", r.Summary.Reactions["fy"], q, 1e-3)
		if geo == "nonlinear" && slips < pressed/2 {
			t.Errorf("%d of %d slip", slips, pressed)
		}
	}
}

// The patch test in 3D by the penalty, with friction: hexahedra, tetrahedra of 4 and of 10 nodes (the faces of 6 nodes
// by the standard functions: their corners carry nothing, as the consistent forces of a uniform pressure), geometry
// linear and nonlinear (then the true pressure, a little less on the area grown by Poisson).
func TestContactPenaltyPatch3D(t *testing.T) {
	const q, E = 1e6, 1e9
	for _, c := range []struct {
		typ, geo string
		na, nb   int
	}{{"HEXA8", "linear", 2, 3}, {"TETRA4", "linear", 2, 3}, {"TETRA10", "linear", 1, 2}, {"WEDGE6", "linear", 2, 3}, {"PYRA5", "linear", 2, 3}, {"HEXA8", "nonlinear", 2, 3}} {
		t.Run(c.typ+" "+c.geo, func(t *testing.T) {
			nodes, elems, start := twoBodies(t, "brick",
				map[string]any{"lx": 1, "ly": 1, "lz": 0.5, "nx": c.na, "ny": c.na, "nz": 1, "elemType": c.typ},
				map[string]any{"lx": 1, "ly": 1, "lz": 0.5, "nx": c.nb, "ny": c.nb, "nz": 1, "elemType": c.typ, "origin": []any{0, 0, 0.5}})
			nLower := 0
			for i := range elems {
				if toInt(elems[i].([]any)[0]) < start {
					nLower = i + 1
				}
			}
			r := solveModel(t, map[string]any{"problem": "structural", "elemType": c.typ, "nodes": nodes, "elements": elems,
				"materials":   map[string]any{"m": map[string]any{"E": E, "nu": 0.3}},
				"elementSets": map[string]any{"lower": indexRange(0, nLower), "upper": indexRange(nLower, len(elems))},
				"supports": []any{map[string]any{"nodes": map[string]any{"z": 0}, "fix": []any{"uz"}},
					map[string]any{"nodes": 0, "fix": []any{"ux", "uy"}}, map[string]any{"nodes": map[string]any{"near": []any{1, 0, 0}}, "fix": []any{"uy"}},
					map[string]any{"nodes": map[string]any{"near": []any{0, 0, 1}}, "fix": []any{"ux", "uy"}},
					map[string]any{"nodes": map[string]any{"near": []any{1, 0, 1}}, "fix": []any{"uy"}}},
				"loads": []any{map[string]any{"boundary": map[string]any{"z": 1}, "p": q}},
				"contacts": []any{map[string]any{"slave": map[string]any{"elements": "upper", "boundary": map[string]any{"z": 0.5}},
					"master": map[string]any{"elements": "lower", "boundary": map[string]any{"z": 0.5}}, "friction": 0.2}},
				"analysis": map[string]any{"type": "static", "geometry": c.geo}})
			if !r.Convergence.Converged {
				t.Fatalf("%+v", r.Convergence)
			}
			p := r.Contact.Pairs[0]
			tol := 1e-6
			if c.geo == "nonlinear" {
				tol = 1e-3
			}
			near(t, "force", p.Force[2], q, tol)
			worst := 0.0
			for _, x := range p.Points {
				worst = math.Max(worst, math.Abs(x.Pressure/q-1))
			}
			if worst > tol {
				t.Errorf("pressure %g from the load", worst)
			}
		})
	}
}

// ironing is a half ring of radius 0.5 pressed 0.06 into a soft block by its inner side, which also moves drag along
// it (prescribed displacements), without friction.
func ironing(drag float64, increments int) map[string]any {
	grid := func(nx, ny, start int, at func(i, j int) []any) (nodes, elems []any) {
		for j := 0; j <= ny; j++ {
			for i := 0; i <= nx; i++ {
				nodes = append(nodes, at(i, j))
				if i < nx && j < ny {
					k := start + j*(nx+1) + i
					elems = append(elems, []any{k, k + 1, k + nx + 2, k + nx + 1})
				}
			}
		}
		return
	}
	nodes, elems := grid(48, 8, 0, func(i, j int) []any { return []any{float64(i) / 12, float64(j) / 10} })
	lower, start := len(elems), len(nodes)
	ring, sides := grid(20, 4, start, func(i, j int) []any {
		s, c := math.Sincos((-75 + 7.5*float64(i)) * math.Pi / 180)
		rad := 0.5 - float64(j)/16
		return []any{1 + rad*s, 1.3 + 1e-6 - rad*c}
	})
	nodes, elems = append(nodes, ring...), append(elems, sides...)
	return map[string]any{"problem": "structural", "elemType": "QU04", "planeType": "planeStrain", "nodes": nodes, "elements": elems,
		"materials": map[string]any{"soft": map[string]any{"E": 1e6, "nu": 0.3}, "hard": map[string]any{"E": 1e7, "nu": 0.3}},
		"sections":  map[string]any{"s": map[string]any{"t": 1}},
		"properties": []any{map[string]any{"elements": "lower", "material": "soft"},
			map[string]any{"elements": "upper", "material": "hard"}},
		"elementSets": map[string]any{"lower": indexRange(0, lower), "upper": indexRange(lower, len(elems))},
		"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"ux", "uy"}},
			map[string]any{"nodes": indexRange(start+4*21, len(nodes)), "fix": map[string]any{"ux": drag, "uy": -0.06}}},
		"contacts": []any{map[string]any{"slave": map[string]any{"elements": "upper", "boundary": indexRange(start, start+21)},
			"master": map[string]any{"elements": "lower", "boundary": map[string]any{"y": 0.8}}}},
		"analysis": map[string]any{"type": "static", "geometry": "nonlinear", "increments": increments, "maxIterations": 60}}
}

// A ring dragged over a soft block by prescribed displacements: without friction the force does not depend on the number
// of increments. Without the predictor of the load steps, 30 of them ended in another equilibrium, 6 % away.
func TestContactPrescribedDrag(t *testing.T) {
	force, iterations := map[int]float64{}, 0
	for _, n := range []int{15, 30} {
		r := solveModel(t, ironing(1.5, n))
		if !r.Convergence.Converged {
			t.Fatalf("%d increments: %+v", n, r.Convergence)
		}
		force[n], iterations = r.Contact.Pairs[0].Force[1], r.Convergence.Iterations
	}
	near(t, "force", force[30], force[15], 1e-6)
	near(t, "force", force[30], 38332, 1e-3)
	if iterations > 400 { // 299 with the predictor, 581 without it
		t.Errorf("%d iterations", iterations)
	}
}
