package fem

import (
	"math"
	"strings"
	"testing"
)

// impactBar is an elastic bar that hits a stiff wall with a velocity along x, in planeStress without Poisson's ratio
// (the waves of a bar).
func impactBar(method, typ string, n int, dt float64, steps int) map[string]any {
	const L, h, E, rho, V = 1.0, 0.1, 1e9, 1000.0, 1.0
	wall, _ := Generate("rect", map[string]any{"lx": 0.1, "ly": 0.2, "nx": 1, "ny": 2, "origin": []any{-0.1, -0.05}, "elemType": typ})
	bar, _ := Generate("rect", map[string]any{"lx": L, "ly": h, "nx": n, "ny": 1, "elemType": typ})
	nodes := append([]any{}, wall["nodes"].([]any)...)
	start := len(nodes)
	nodes = append(nodes, bar["nodes"].([]any)...)
	elems := append([]any{}, wall["elements"].([]any)...)
	nw := len(elems)
	for _, e := range bar["elements"].([]any) {
		var x []any
		for _, k := range e.([]any) {
			x = append(x, toInt(k)+start)
		}
		elems = append(elems, x)
	}
	moving := indexRange(start, len(nodes))
	return map[string]any{"problem": "structural", "elemType": typ, "planeType": "planeStress", "nodes": nodes, "elements": elems,
		"materials":   map[string]any{"m": map[string]any{"E": E, "nu": 0, "rho": rho}},
		"sections":    map[string]any{"s": map[string]any{"t": 1}},
		"elementSets": map[string]any{"wall": indexRange(0, nw), "bar": indexRange(nw, len(elems))},
		"supports":    []any{map[string]any{"nodes": indexRange(0, start), "fix": []any{"ux", "uy"}}},
		"initial":     []any{map[string]any{"nodes": moving, "v": map[string]any{"ux": -V}}},
		"contacts": []any{map[string]any{"method": method, "slave": map[string]any{"elements": "bar", "boundary": map[string]any{"x": 0}},
			"master": map[string]any{"elements": "wall", "boundary": map[string]any{"x": 0}}}},
		"analysis": map[string]any{"type": "transient", "geometry": "nonlinear", "dt": dt, "steps": steps},
		"output":   map[string]any{"history": []any{map[string]any{"nodes": start, "fields": []any{"ux"}}}, "fields": []any{float64(steps) / 3 * dt, float64(steps) * dt}}}
}

// The bar stays against the wall while the wave goes to its free end and comes back, T = 2·L/c, with the pressure
// ρ·c·V, and leaves with the velocity it came with. With the dual multipliers it does not go through the wall at all; what
// the energy loses is that of the mass of the nodes of its end, which halves with the elements, and it is never gained.
func TestContactDualImpact(t *testing.T) {
	const T = 2e-3
	lost := map[int]float64{}
	for _, c := range []struct {
		typ string
		n   int
	}{{"QU04", 10}, {"QU04", 20}, {"QU04", 40}, {"QU08", 20}, {"TR03", 20}} {
		steps := 6 * c.n
		r := solveModel(t, impactBar("dual", c.typ, c.n, 1.5*T/float64(steps), steps))
		if !r.Convergence.Converged {
			t.Fatalf("%v: %+v", c, r.Convergence)
		}
		e := r.Energy
		last := len(e.Kinetic) - 1
		for i, x := range r.History[0].Values {
			if x[0] < -1e-12 {
				t.Fatalf("%v: through the wall by %g at %d", c, -x[0], i)
			}
			if i > 0 && i < len(e.Dissipated) && e.Dissipated[i] < e.Dissipated[i-1]-1e-9*e.Kinetic[0] {
				t.Errorf("%v: the contact gives energy at %d: %g, %g", c, i, e.Dissipated[i-1], e.Dissipated[i])
			}
		}
		loss := e.Dissipated[last] / e.Kinetic[0]
		p := 0.0
		for _, x := range r.Snapshots[0].Nodes["contactPressure"] {
			p = math.Max(p, x)
		}
		t.Logf("%v: iterations %d, lost %.4f, pressure %.4g, kinetic %.4f", c, r.Convergence.Iterations, loss, p, e.Kinetic[last]/e.Kinetic[0])
		near(t, "pressure", p, 1e6, 0.1)
		if e.Balance > 1e-8 || loss > 0.35/float64(c.n) || e.Kinetic[last] < 0.9*e.Kinetic[0] {
			t.Errorf("%v: balance %g, lost %g, kinetic %g", c, e.Balance, loss, e.Kinetic[last]/e.Kinetic[0])
		}
		if c.typ == "QU04" {
			lost[c.n] = loss
		}
	}
	near(t, "order of the loss", lost[10]/lost[40], 4, 0.1)
}

// Bodies of every type thrown at each other, free, with friction: without loads the linear momentum is kept (the mass
// by the velocity of the centre), the energy is not gained, and they do not go through each other.
func TestContactDualCollision(t *testing.T) {
	for _, typ := range []string{"QU04", "TR06", "HEXA8", "TETRA4", "TETRA10", "SHELL3D", "QU04 self", "HEXA8 self"} {
		typ, self := strings.CutSuffix(typ, " self") // both bodies as one surface in self contact
		for _, mu := range []float64{0, 0.3} {
			model, start := dualModel(t, typ, mu, map[string]any{
				"materials": map[string]any{"m": map[string]any{"E": 1e7, "nu": 0.3, "rho": 1000}},
				"analysis":  map[string]any{"type": "transient", "geometry": "nonlinear", "dt": 2e-3, "steps": 30},
				"output":    map[string]any{"fields": []any{0, 0.02, 0.06}}})
			if self {
				model["contacts"] = []any{map[string]any{"self": map[string]any{"elements": indexRange(0, len(model["elements"].([]any)))}, "friction": mu, "method": "dual"}}
			}
			nodes := model["nodes"].([]any)
			v := map[string]any{"ux": 0.5, "uy": -1.0}
			if elemTypes[typ].dim == 3 {
				v = map[string]any{"ux": 0.5, "uy": 0.2, "uz": -1.0}
			}
			model["initial"] = []any{map[string]any{"nodes": indexRange(start, len(nodes)), "v": v}}
			r := solveModel(t, model)
			e := r.Energy
			last := len(e.Kinetic) - 1
			loss, kept := 0.0, 0.0
			for i := range e.Dissipated {
				loss = math.Max(loss, e.Dissipated[i]/e.Kinetic[0])
				kept = math.Min(kept, e.Dissipated[i]/e.Kinetic[0])
			}
			t.Logf("%s μ %g: iterations %d, lost %.4f (%.2g), kinetic %.4f, balance %.2g", typ, mu, r.Convergence.Iterations, loss, kept,
				e.Kinetic[last]/e.Kinetic[0], e.Balance)
			most := 0.15
			if typ == "SHELL3D" { // all the mass of a plate is that of its surface: its impact is inelastic
				most = 0.9
			}
			if typ == "HEXA8" { // the momentum: of each body, its elements are the same
				var p [2]vec3
				for i, snap := range r.Snapshots[:2] {
					elems := model["elements"].([]any)
					lower := len(model["elementSets"].(map[string]any)["lower"].([]int))
					for k, el := range elems {
						of := lower
						if k >= lower {
							of = len(elems) - lower
						}
						for _, n := range el.([]any) {
							for c, name := range []string{"vx", "vy", "vz"} {
								p[i][c] += 500 / float64(8*of) * snap.Nodes[name][toInt(n)]
							}
						}
					}
				}
				if d := p[1].sub(p[0]).norm(); d > 1e-6*p[0].norm() || p[0].norm() < 100 {
					t.Errorf("μ %g: the momentum goes from %v to %v", mu, p[0], p[1])
				}
			}
			if !r.Convergence.Converged || e.Balance > 1e-6 || kept < -1e-3 || loss > most {
				t.Errorf("%s μ %g: %+v balance %g lost %g %g", typ, mu, r.Convergence, e.Balance, loss, kept)
			}
		}
	}
}

// A block at rest on another by its weight, from the static equilibrium, stays so, with friction on a slope too.
func TestContactDualAtRest(t *testing.T) {
	for _, g := range [][]any{{0, -9.81}, {2, -9.81}} {
		model, _ := dualModel(t, "QU04", 0.4, map[string]any{
			"materials": map[string]any{"m": map[string]any{"E": 1e7, "nu": 0.3, "rho": 1000}},
			"loads":     []any{map[string]any{"gravity": g}},
			"supports":  []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"ux", "uy"}}},
			"analysis":  map[string]any{"type": "transient", "geometry": "nonlinear", "dt": 0.01, "steps": 20, "initial": "static"}})
		r := solveModel(t, model)
		e := r.Energy
		big := 0.0
		for _, k := range e.Kinetic {
			big = math.Max(big, k)
		}
		t.Logf("%v: kinetic %g of %g, iterations %d", g, big, e.Strain[0], r.Convergence.Iterations)
		if big > 1e-6*e.Strain[0] {
			t.Errorf("%v: it moves: kinetic %g, strain %g", g, big, e.Strain[0])
		}
	}
}
