package fem

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
)

// The exact tangent of the contact by dual multipliers against differences of its equations, with the nodes open,
// sticking and slipping, over sides partly covered and a bent surface.
func TestContactDualTangent(t *testing.T) {
	model, _ := twoBlocks2D(t, "QU04", map[string]any{"friction": 0.3, "method": "dual"}, map[string]any{
		"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"ux", "uy"}}},
		"analysis": map[string]any{"type": "static", "geometry": "nonlinear"}})
	b, _ := json.Marshal(model)
	m, err := ParseJSON(b)
	if err != nil {
		t.Fatal(err)
	}
	nd := 6 * len(m.Nodes)
	eq := make([]int, nd)
	for i := range eq {
		eq[i] = i
	}
	rng := uint64(7)
	rnd := func() float64 {
		rng = rng*6364136223846793005 + 1442695040888963407
		return float64(rng>>11)/float64(1<<53) - 0.5
	}
	seen := map[int8]int{}
	for try := range 6 {
		dc := newDualContact(m, nd)
		u, uc := make([]float64, nd), make([]float64, nd)
		for k := range m.Nodes {
			u[6*k], u[6*k+1] = 0.02*rnd(), 0.02*rnd()
			if m.Nodes[k][1] > 0.5 || m.Nodes[k][1] == 0.5 && k > 14 {
				u[6*k] += 0.13 * float64(try)
			}
			uc[6*k], uc[6*k+1] = u[6*k]+1e-3*rnd(), u[6*k+1]+1e-3*rnd()
		}
		for _, dn := range dc.nodes {
			dn.lam = [2]float64{4e6 * rnd(), 2e7 * (rnd() + 0.2)}
		}
		get := func() []float64 {
			dc.evaluate(u, uc, false)
			f := make([]float64, nd)
			dc.forces(f)
			for _, v := range dc.f {
				f = append(f, -v)
			}
			return f
		}
		n := nd + 2*len(dc.nodes)
		dc.evaluate(u, uc, true)
		for _, c := range dc.states() {
			seen[c]++
		}
		k := make([]float64, n*n)
		dc.each(eq, func(i, j int, x float64) { k[i*n+j] += x })
		for j := range n {
			var v *float64
			h := 1e-7
			if j < nd {
				if j%6 > 1 {
					continue
				}
				v = &u[j]
			} else {
				v, h = &dc.nodes[(j-nd)/2].lam[(j-nd)%2], 10
			}
			x := *v
			*v = x + h
			hi := get()
			*v = x - h
			lo := get()
			*v = x
			big, worst := 0.0, 0.0
			for i := range n {
				fd := (hi[i] - lo[i]) / (2 * h)
				big, worst = math.Max(big, math.Abs(fd)), math.Max(worst, math.Abs(fd-k[i*n+j]))
			}
			if worst > 1e-5*big+1 && j < nd || worst > 1e-7 && j >= nd {
				t.Errorf("try %d, unknown %d: off by %g of %g", try, j, worst, big)
			}
		}
	}
	t.Log(seen)
	if seen[0] == 0 || seen[4] == 0 || seen[1]+seen[3] == 0 {
		t.Errorf("cases not tried: %v", seen)
	}
}

// The patch test: the pressure goes through uniform between meshes that do not match, the upper block held by the
// contact alone along y, and with friction a shear below μ·p goes through too, without any slip.
func TestContactDualPatch(t *testing.T) {
	const q, mu = 1e6, 0.3
	for _, typ := range []string{"QU04", "TR03"} {
		for _, shear := range []float64{0, 0.2e6} {
			lower := map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"uy"}}
			contact := map[string]any{"method": "dual"}
			supports := []any{lower, map[string]any{"nodes": 0, "fix": []any{"ux"}}}
			loads := []any{map[string]any{"boundary": map[string]any{"y": 1}, "p": q}}
			if shear == 0 {
				supports = append(supports, map[string]any{"nodes": map[string]any{"near": []any{0, 1}}, "fix": []any{"ux"}})
			} else { // a uniform state of shear: the same traction on every side
				contact["friction"] = mu
				loads = append(loads, map[string]any{"boundary": map[string]any{"y": 1}, "qx": shear},
					map[string]any{"boundary": map[string]any{"x": 1}, "qy": shear}, map[string]any{"boundary": map[string]any{"x": 0}, "qy": -shear})
				lower["fix"] = []any{"ux", "uy"}
			}
			model, _ := twoBlocks2D(t, typ, contact, map[string]any{"supports": supports, "loads": loads,
				"analysis": map[string]any{"type": "static", "geometry": "nonlinear", "increments": 2}})
			r := solveModel(t, model)
			if !r.Convergence.Converged {
				t.Fatalf("%s: %+v", typ, r.Convergence)
			}
			c := r.Contact.Pairs[0]
			if c.Active != 4 || c.Slipping != 0 {
				t.Fatalf("%s: %+v", typ, c)
			}
			near(t, typ+" force", c.Force[1], q, 1e-3)
			if math.Abs(c.Force[0]+shear) > 1e-3*q {
				t.Errorf("%s: tangential force %g, want %g", typ, c.Force[0], -shear)
			}
			for _, p := range c.Points {
				if math.Abs(p.Gap) > 1e-12 {
					t.Errorf("%s: node %d has a gap of %g", typ, p.Node, p.Gap)
				}
				if shear == 0 {
					near(t, typ+" pressure", p.Pressure, q, 2e-3) // (the width grows with the pressure)
				}
			}
		}
	}
}

// Large sliding with friction: the force is μ·N exactly, the nodes in contact do not go through the master, and the
// result does not depend on the increments.
func TestContactDualDrag(t *testing.T) {
	const mu = 0.3
	for _, f := range []float64{0, mu} {
		var force []float64
		for _, n := range []int{10, 30} {
			model := ironing(1.5, n)
			c := model["contacts"].([]any)[0].(map[string]any)
			c["method"] = "dual"
			if f > 0 {
				c["friction"] = f
			}
			r := solveModel(t, model)
			if !r.Convergence.Converged {
				t.Fatalf("μ = %g, %d increments: %+v", f, n, r.Convergence)
			}
			if r.Convergence.Iterations > 12*n {
				t.Errorf("μ = %g: %d iterations in %d increments", f, r.Convergence.Iterations, n)
			}
			pr := r.Contact.Pairs[0]
			if last := r.Path[len(r.Path)-1]; len(last.Contact) != 1 || math.Abs(last.Contact[0][1]-pr.Force[1]) > 1e-6*pr.Force[1] {
				t.Errorf("the force of the last step of the path: %v, of the result %v", last.Contact, pr.Force)
			}
			for _, p := range pr.Points {
				if p.Pressure > 0 && math.Abs(p.Gap) > 1e-8 || p.Gap < -1e-8 || f > 0 && p.Shear > f*p.Pressure*(1+1e-6) {
					t.Errorf("μ = %g: %+v", f, p)
				}
			}
			if f > 0 && pr.Slipping != pr.Active {
				t.Errorf("all the nodes in contact should slip: %d of %d", pr.Slipping, pr.Active)
			}
			force = append(force, pr.Force[1])
		}
		near(t, "force", force[0], force[1], 1e-6)
	}
}

// So few increments that Newton meets an equilibrium with the elements turned inside out and the ring through the block
// (no force at all): it is not taken, and the step is cut.
func TestContactDualInsideOut(t *testing.T) {
	var force []float64
	for _, n := range []int{2, 12} {
		model := ironing(1.5, n)
		c := model["contacts"].([]any)[0].(map[string]any)
		c["method"], c["friction"] = "dual", 0.6
		r := solveModel(t, model)
		if !r.Convergence.Converged {
			t.Fatalf("%d increments: %+v", n, r.Convergence)
		}
		force = append(force, r.Contact.Pairs[0].Force[1])
	}
	near(t, "force", force[0], force[1], 1e-6)
}

// A block that slides past the end of another: half of it hangs at the end, and the friction is still μ·N.
func TestContactDualOverhang(t *testing.T) {
	model, _ := twoBlocks2D(t, "QU04", map[string]any{"friction": 0.2, "method": "dual"}, map[string]any{
		"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"ux", "uy"}},
			map[string]any{"nodes": map[string]any{"y": 1}, "fix": map[string]any{"ux": 0.45, "uy": -1e-3}}},
		"analysis": map[string]any{"type": "static", "geometry": "nonlinear", "increments": 20}})
	r := solveModel(t, model)
	if !r.Convergence.Converged {
		t.Fatalf("%+v", r.Convergence)
	}
	c := r.Contact.Pairs[0]
	if c.Force[1] < 1e5 {
		t.Fatalf("no force: %+v", c)
	}
	near(t, "friction", -c.Force[0]/c.Force[1], 0.2, 1e-2)
}

func TestContactDualPlastic(t *testing.T) {
	model := ironing(0.2, 20)
	model["contacts"].([]any)[0].(map[string]any)["method"] = "dual"
	model["properties"].([]any)[0].(map[string]any)["plasticity"] = map[string]any{"fy": 3e4, "hardening": 1e5}
	r := solveModel(t, model)
	if !r.Convergence.Converged || r.Plastic == nil || r.Plastic.YieldedPoints == 0 {
		t.Fatalf("%+v %+v", r.Convergence, r.Plastic)
	}
}

func TestContactDualErrors(t *testing.T) {
	nonlinear := map[string]any{"type": "static", "geometry": "nonlinear"}
	for _, c := range []struct {
		typ      string
		contact  map[string]any
		analysis map[string]any
		want     string
	}{
		{"QU04", map[string]any{"method": "dual", "penalty": 10}, nonlinear, "has no penalty"},
		{"QU08", map[string]any{"method": "dual"}, nonlinear, "straight sides"},
		{"QU04", map[string]any{"method": "dual", "friction": 0.3}, map[string]any{"type": "static"}, "needs geometry nonlinear"},
		{"QU04", map[string]any{"method": "dual"}, map[string]any{"type": "static", "geometry": "nonlinear", "control": "arcLength"}, "load steps"},
		{"QU04", map[string]any{"method": "dual"}, map[string]any{"type": "transient", "geometry": "nonlinear", "dt": 0.1, "steps": 2}, "static analysis"},
		{"QU04", map[string]any{"method": "exact"}, nonlinear, "method"},
	} {
		model, _ := twoBlocks2D(t, c.typ, c.contact, map[string]any{"analysis": c.analysis, "materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0.3, "rho": 1000}},
			"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"ux", "uy"}}}})
		b, _ := json.Marshal(model)
		if _, err := ParseJSON(b); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v: %v (wanted %q)", c.contact, err, c.want)
		}
	}
}
