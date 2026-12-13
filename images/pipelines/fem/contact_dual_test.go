package fem

import (
	"context"
	"encoding/json"
	"math"
	"slices"
	"strings"
	"testing"
)

// dualModel is a body on another, of meshes that do not match: in 2D squares of a type of element, in 3D blocks, or a
// plate of shells on a block ("SHELL3D").
func dualModel(t *testing.T, typ string, friction float64, extra map[string]any) (model map[string]any, start int) {
	t.Helper()
	contact := map[string]any{"method": "dual"}
	if friction > 0 {
		contact["friction"] = friction
	}
	switch typ {
	case "QU04", "TR03", "QU08", "TR06":
		return twoBlocks2D(t, typ, contact, extra)
	case "SHELL3D":
		const h, n = 0.02, 3
		g, err := Generate("brick", map[string]any{"lx": 1, "ly": 1, "lz": 0.5, "nx": 2, "ny": 2, "nz": 1})
		if err != nil {
			t.Fatal(err)
		}
		nodes, elems := g["nodes"].([]any), g["elements"].([]any)
		start, block := len(nodes), len(elems)
		for j := 0; j <= n; j++ {
			for i := 0; i <= n; i++ {
				nodes = append(nodes, []any{float64(i) / n, float64(j) / n, 0.5 + h/2})
				if a := start + j*(n+1) + i; i < n && j < n {
					elems = append(elems, []any{a, a + 1, a + n + 2}, []any{a, a + n + 2, a + n + 1})
				}
			}
		}
		contact["slave"] = map[string]any{"elements": indexRange(block, len(elems))}
		contact["master"] = map[string]any{"boundary": map[string]any{"z": 0.5}}
		model = map[string]any{"elemType": "HEXA8", "nodes": nodes, "elements": elems,
			"sections": map[string]any{"plate": map[string]any{"t": h}},
			"properties": []any{map[string]any{"elements": indexRange(0, block), "elemType": "HEXA8"},
				map[string]any{"elements": indexRange(block, len(elems)), "elemType": "SHELL3D", "section": "plate"}}}
		model["contacts"] = []any{contact}
		return dualRest(model, extra), start
	}
	na, nb := 2, 3
	if typ == "TETRA10" {
		na, nb = 1, 2
	}
	nodes, elems, start := twoBodies(t, "brick",
		map[string]any{"lx": 1, "ly": 1, "lz": 0.5, "nx": na, "ny": na, "nz": 1, "elemType": typ},
		map[string]any{"lx": 1, "ly": 1, "lz": 0.5, "nx": nb, "ny": nb, "nz": 1, "elemType": typ, "origin": []any{0, 0, 0.5}})
	lower := 0
	for i := range elems {
		if toInt(elems[i].([]any)[0]) < start {
			lower = i + 1
		}
	}
	contact["slave"] = map[string]any{"elements": "upper", "boundary": map[string]any{"z": 0.5}}
	contact["master"] = map[string]any{"elements": "lower", "boundary": map[string]any{"z": 0.5}}
	model = map[string]any{"elemType": typ, "nodes": nodes, "elements": elems, "contacts": []any{contact},
		"elementSets": map[string]any{"lower": indexRange(0, lower), "upper": indexRange(lower, len(elems))}}
	return dualRest(model, extra), start
}

func dualRest(model, extra map[string]any) map[string]any {
	model["problem"] = "structural"
	model["materials"] = map[string]any{"m": map[string]any{"E": 1e9, "nu": 0.3}}
	for k, v := range extra {
		model[k] = v
	}
	return model
}

// The exact tangent of the contact by dual multipliers against differences of its equations, with the nodes open,
// sticking and slipping, over sides and faces partly covered and bent surfaces.
func TestContactDualTangent(t *testing.T) {
	for _, typ := range []string{"QU04", "QU08", "TR06", "HEXA8", "TETRA4", "TETRA10", "WEDGE6", "PYRA5", "SHELL3D"} {
		t.Run(typ, func(t *testing.T) { dualTangent(t, typ, "planeStress") })
	}
	t.Run("axisymmetric", func(t *testing.T) { dualTangent(t, "QU08", "axisymmetric") })
}

func dualTangent(t *testing.T, typ, plane string) {
	fix, dim, tries := map[string]any{"y": 0}, 2, 6
	if elemTypes[typ].dim == 3 {
		fix, dim, tries = map[string]any{"z": 0}, 3, 3
	}
	model, start := dualModel(t, typ, 0.3, map[string]any{"supports": []any{map[string]any{"nodes": fix, "fix": []any{"ux", "uy"}}},
		"analysis": map[string]any{"type": "static", "geometry": "nonlinear"}})
	model["planeType"] = plane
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
	for try := range tries {
		dc := newDualContact(m, nd)
		u, uc := make([]float64, nd), make([]float64, nd)
		for k := range m.Nodes {
			for c := range dim {
				u[6*k+c] = 0.02 * rnd()
			}
			if k >= start {
				u[6*k] += 0.13 * float64(try)
				if dim == 3 {
					u[6*k+1] += 0.08 * float64(try)
				}
			}
			for c := range dim {
				uc[6*k+c] = u[6*k+c] + 1e-3*rnd()
			}
		}
		for _, dn := range dc.nodes {
			dn.lam = vec3{4e6 * rnd()}
			if dim == 3 {
				dn.lam[1] = 4e6 * rnd()
			}
			dn.lam[dim-1] = 2e7 * (rnd() + 0.2)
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
		n := nd + dim*len(dc.nodes)
		dc.evaluate(u, uc, true)
		for _, c := range dc.states() {
			seen[c]++
		}
		k := make([]float64, n*n)
		dc.each(eq, func(i, j int, x float64) { k[i*n+j] += x })
		bad := 0
		for j := range n {
			var v *float64
			h := 1e-7
			if j < nd {
				if j%6 >= dim {
					continue
				}
				v = &u[j]
			} else {
				v, h = &dc.nodes[(j-nd)/dim].lam[(j-nd)%dim], 10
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
				if bad++; bad < 6 {
					t.Errorf("try %d, unknown %d: off by %g of %g", try, j, worst, big)
				}
			}
		}
		if bad > 0 {
			t.Errorf("try %d: %d unknowns off", try, bad)
		}
	}
	t.Log(seen)
	if seen[0] == 0 || seen[4] == 0 || seen[1]+seen[2]+seen[3] == 0 {
		t.Errorf("cases not tried: %v", seen)
	}
}

// The patch test: the pressure goes through uniform between meshes that do not match, the upper block held by the
// contact alone along y, and with friction a shear below μ·p goes through too, without any slip.
func TestContactDualPatch(t *testing.T) {
	const q, mu = 1e6, 0.3
	for typ, nodes := range map[string]int{"QU04": 4, "TR03": 4, "QU08": 7, "QU09": 7, "TR06": 7} {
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
			if c.Active != nodes || c.Slipping != 0 {
				t.Fatalf("%s: %+v", typ, c)
			}
			near(t, typ+" force", c.Force[1], q, 1e-3)
			if math.Abs(c.Force[0]+shear) > 1e-3*q {
				t.Errorf("%s: tangential force %g, want %g", typ, c.Force[0], -shear)
			}
			for _, p := range c.Points {
				if math.Abs(p.Gap) > 1e-10 {
					t.Errorf("%s: node %d has a gap of %g", typ, p.Node, p.Gap)
				}
				if shear == 0 {
					near(t, typ+" pressure", p.Pressure, q, 2e-3) // (the width grows with the pressure)
				}
			}
		}
	}
}

// The patch test in 3D, of solids and of a plate of shells on a block: the pressure goes through uniform, with the upper
// body held along z by the contact alone.
func TestContactDualPatch3D(t *testing.T) {
	const q, E = 1e6, 1e9
	for _, typ := range []string{"HEXA8", "TETRA4", "TETRA10", "WEDGE6", "PYRA5", "SHELL3D"} {
		for _, mu := range []float64{0, 0.3} {
			model, start := dualModel(t, typ, mu, nil)
			near3 := func(x, y, z float64) map[string]any { return map[string]any{"near": []any{x, y, z}} }
			supports := []any{map[string]any{"nodes": map[string]any{"z": 0}, "fix": []any{"uz"}},
				map[string]any{"nodes": 0, "fix": []any{"ux", "uy"}}, map[string]any{"nodes": near3(1, 0, 0), "fix": []any{"uy"}}}
			load := map[string]any{"boundary": map[string]any{"z": 1}, "p": q}
			if typ == "SHELL3D" {
				n := len(model["nodes"].([]any))
				els := model["elements"].([]any)
				first := 0
				for toInt(els[first].([]any)[0]) < start {
					first++
				}
				load = map[string]any{"elements": indexRange(first, len(els)), "p": -q}
				supports = append(supports, map[string]any{"nodes": indexRange(start, n), "fix": []any{"rz"}},
					map[string]any{"nodes": start, "fix": []any{"ux", "uy"}}, map[string]any{"nodes": start + 3, "fix": []any{"uy"}})
			} else {
				supports = append(supports, map[string]any{"nodes": near3(0, 0, 1), "fix": []any{"ux", "uy"}},
					map[string]any{"nodes": near3(1, 0, 1), "fix": []any{"uy"}})
			}
			model["supports"], model["loads"] = supports, []any{load}
			model["analysis"] = map[string]any{"type": "static", "geometry": "nonlinear", "increments": 2}
			r := solveModel(t, model)
			if !r.Convergence.Converged {
				t.Fatalf("%s: %+v", typ, r.Convergence)
			}
			c := r.Contact.Pairs[0]
			t.Logf("%s μ %g: %d iterations, %d of %d nodes, %d slip", typ, mu, r.Convergence.Iterations, c.Active, c.Nodes, c.Slipping)
			if c.Active != c.Nodes || c.Nodes == 0 {
				t.Fatalf("%s: %+v", typ, c)
			}
			near(t, typ+" force", c.Force[2], q, 2e-3)
			for _, p := range c.Points {
				if math.Abs(p.Gap) > 1e-10 {
					t.Errorf("%s: node %d has a gap of %g", typ, p.Node, p.Gap)
				}
				if math.Abs(p.Pressure/q-1) > 4e-3 {
					t.Errorf("%s μ %g: node %d has a pressure of %g", typ, mu, p.Node, p.Pressure)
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

// secondOrder gives the elements of a model nodes in the middle of their sides: QU04 to QU08, TR03 to TR06, TETRA4 to
// TETRA10. mids are their numbers by the ends.
func secondOrder(nodes, elems []any) (out, quad []any, mids map[[2]int]int) {
	ends := map[int][][2]int{3: {{0, 1}, {1, 2}, {2, 0}}, 4: {{0, 1}, {1, 2}, {2, 3}, {3, 0}}}
	tet := [][2]int{{0, 1}, {1, 2}, {2, 0}, {0, 3}, {1, 3}, {2, 3}}
	out, mids = append(out, nodes...), map[[2]int]int{}
	for _, e := range elems {
		el := append([]any{}, e.([]any)...)
		sides := ends[len(el)]
		if len(nodes[0].([]any)) == 3 {
			sides = tet
		}
		for _, s := range sides {
			a, b := toInt(el[s[0]]), toInt(el[s[1]])
			key := [2]int{min(a, b), max(a, b)}
			if _, ok := mids[key]; !ok {
				mids[key] = len(out)
				p, q := nodes[a].([]any), nodes[b].([]any)
				var mid []any
				for c := range p {
					mid = append(mid, (p[c].(float64)+q[c].(float64))/2)
				}
				out = append(out, mid)
			}
			el = append(el, mids[key])
		}
		quad = append(quad, el)
	}
	return out, quad, mids
}

// ironing3 is a half ring (of a type of solid, or of shells) pressed into a soft block by its upper edges and dragged
// over it, askew, by prescribed displacements.
func ironing3(typ string, dx, dy, mu float64, increments int) map[string]any {
	var nodes, elems []any
	node := func(x, y, z float64) int { nodes = append(nodes, []any{x, y, z}); return len(nodes) - 1 }
	solid := func(nx, ny, nz int, at func(i, j, k int) (x, y, z float64)) {
		start := len(nodes)
		id := func(i, j, k int) int { return start + (k*(ny+1)+j)*(nx+1) + i }
		for k := range nz + 1 {
			for j := range ny + 1 {
				for i := range nx + 1 {
					node(at(i, j, k))
				}
			}
		}
		for k := range nz {
			for j := range ny {
				for i := range nx {
					h := [8]int{id(i, j, k), id(i+1, j, k), id(i+1, j+1, k), id(i, j+1, k), id(i, j, k+1), id(i+1, j, k+1), id(i+1, j+1, k+1), id(i, j+1, k+1)}
					if typ == "HEXA8" || typ == "SHELL3D" {
						elems = append(elems, []any{h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]})
						continue
					}
					for _, t := range [6][4]int{{0, 1, 2, 6}, {0, 2, 3, 6}, {0, 3, 7, 6}, {0, 7, 4, 6}, {0, 4, 5, 6}, {0, 5, 1, 6}} {
						elems = append(elems, []any{h[t[0]], h[t[1]], h[t[2]], h[t[3]]})
					}
				}
			}
		}
	}
	nx, ny, nz, na, nw, nr := 14, 5, 3, 10, 3, 2
	if typ == "TETRA10" {
		nx, ny, nz, na, nw, nr = 8, 3, 2, 6, 2, 1
	}
	const lx, ly, lz, rad, thick = 1.6, 0.8, 0.3, 0.3, 0.08
	solid(nx, ny, nz, func(i, j, k int) (float64, float64, float64) {
		return lx * float64(i) / float64(nx), ly * float64(j) / float64(ny), lz * float64(k) / float64(nz)
	})
	lower, start := len(elems), len(nodes)
	ring := func(i, j int, r, off float64) (float64, float64, float64) {
		s, c := math.Sincos((-70 + 140*float64(i)/float64(na)) * math.Pi / 180)
		return 0.45 + r*s, 0.2 + 0.3*float64(j)/float64(nw), lz + off + rad - r*c
	}
	var slave, held []int
	if typ == "SHELL3D" {
		for j := range nw + 1 {
			for i := range na + 1 {
				n := node(ring(i, j, rad, 0.01))
				if i == 0 || i == na {
					held = append(held, n)
				}
				if i < na && j < nw {
					elems = append(elems, []any{n, n + 1, n + na + 2}, []any{n, n + na + 2, n + na + 1})
				}
			}
		}
		slave = indexRange(lower, len(elems))
	} else {
		solid(na, nw, nr, func(i, j, k int) (float64, float64, float64) {
			return ring(i, j, rad-thick*float64(k)/float64(nr), 0)
		})
		slave = indexRange(start, start+(na+1)*(nw+1))
		held = indexRange(start+nr*(na+1)*(nw+1), len(nodes))
	}
	if typ == "TETRA10" {
		out, quad, mids := secondOrder(nodes, elems)
		on := func(list []int) []int {
			has := map[int]bool{}
			for _, n := range list {
				has[n] = true
			}
			more := slices.Clone(list)
			for e, n := range mids {
				if has[e[0]] && has[e[1]] {
					more = append(more, n)
				}
			}
			return more
		}
		slave, held, nodes, elems = on(slave), on(held), out, quad
	}
	contact := map[string]any{"method": "dual", "friction": mu, "slave": map[string]any{"elements": "upper", "boundary": slave},
		"master": map[string]any{"elements": "lower", "boundary": map[string]any{"z": lz}}}
	body, up := "HEXA8", map[string]any{"elements": "upper", "material": "hard"}
	if typ == "SHELL3D" {
		contact["slave"] = map[string]any{"elements": "upper"}
		up["elemType"], up["section"] = "SHELL3D", "sheet"
	} else {
		body, up["elemType"] = typ, typ
	}
	fix := map[string]any{"ux": dx, "uy": dy, "uz": -0.03}
	if typ == "SHELL3D" {
		fix["rx"], fix["ry"], fix["rz"] = 0, 0, 0
	}
	return map[string]any{"problem": "structural", "elemType": body, "nodes": nodes, "elements": elems,
		"materials":   map[string]any{"soft": map[string]any{"E": 1e6, "nu": 0.3}, "hard": map[string]any{"E": 1e7, "nu": 0.3}},
		"sections":    map[string]any{"sheet": map[string]any{"t": 0.02}},
		"properties":  []any{map[string]any{"elements": "lower", "material": "soft", "elemType": body}, up},
		"elementSets": map[string]any{"lower": indexRange(0, lower), "upper": indexRange(lower, len(elems))},
		"supports": []any{map[string]any{"nodes": map[string]any{"z": 0}, "fix": []any{"ux", "uy", "uz"}},
			map[string]any{"nodes": held, "fix": fix}},
		"contacts": []any{contact},
		"analysis": map[string]any{"type": "static", "geometry": "nonlinear", "increments": increments, "maxIterations": 60}}
}

// ironing2 is ironing with elements of 2nd order.
func ironing2(typ string, drag float64, increments int) map[string]any {
	model := ironing(drag, increments)
	nodes, elems := model["nodes"].([]any), model["elements"].([]any)
	lower := len(model["elementSets"].(map[string]any)["lower"].([]int))
	last := len(nodes)
	if typ == "TR06" {
		var cut []any
		for _, e := range elems {
			n := e.([]any)
			cut = append(cut, []any{n[0], n[1], n[2]}, []any{n[0], n[2], n[3]})
		}
		elems, lower = cut, 2*lower
	}
	nodes, elems, mids := secondOrder(nodes, elems)
	upper := model["supports"].([]any)[1].(map[string]any)
	surface := model["contacts"].([]any)[0].(map[string]any)["slave"].(map[string]any)
	held, slave := append([]int(nil), upper["nodes"].([]int)...), append([]int(nil), surface["boundary"].([]int)...)
	for e, n := range mids {
		if e[0] >= last-21 {
			held = append(held, n)
		}
		if e[0] >= slave[0] && e[1] <= slave[0]+20 {
			slave = append(slave, n)
		}
	}
	upper["nodes"], surface["boundary"] = held, slave
	model["nodes"], model["elements"], model["elemType"] = nodes, elems, typ
	model["elementSets"] = map[string]any{"lower": indexRange(0, lower), "upper": indexRange(lower, len(elems))}
	surface["elements"] = "upper"
	return model
}

// The same with sides of 2nd order and in 3D, askew: the nodes in contact do not go through the master, each slips at
// μ·p, the friction goes against the drag and the result does not depend on the increments.
func TestContactDualDragTypes(t *testing.T) {
	const mu = 0.3
	for _, typ := range []string{"QU08", "TR06", "HEXA8", "TETRA4", "TETRA10", "SHELL3D"} {
		t.Run(typ, func(t *testing.T) {
			var force [][3]float64
			for _, n := range []int{10, 20} {
				var model map[string]any
				up := 2
				if elemTypes[typ].dim == 2 {
					model, up = ironing2(typ, 0.8, n), 1
					c := model["contacts"].([]any)[0].(map[string]any)
					c["method"], c["friction"] = "dual", mu
				} else {
					model = ironing3(typ, 0.4, 0.1, mu, n)
				}
				r := solveModel(t, model)
				if !r.Convergence.Converged {
					t.Fatalf("%d increments: %+v", n, r.Convergence)
				}
				pr := r.Contact.Pairs[0]
				t.Logf("%d increments, %d iterations, %d of %d nodes, %d slip, force %.5g", n, r.Convergence.Iterations, pr.Active, pr.Nodes, pr.Slipping, pr.Force)
				if r.Convergence.Iterations > 15*n {
					t.Errorf("%d iterations in %d increments", r.Convergence.Iterations, n)
				}
				if pr.Active == 0 || pr.Slipping != pr.Active {
					t.Errorf("all the nodes in contact should slip: %d of %d", pr.Slipping, pr.Active)
				}
				for _, p := range pr.Points {
					if p.Pressure > 0 && (math.Abs(p.Gap) > 1e-7 || math.Abs(p.Shear-mu*p.Pressure) > 1e-4*p.Pressure) || p.Gap < -1e-7 {
						t.Errorf("%+v", p)
					}
				}
				tangential := math.Hypot(pr.Force[0], pr.Force[1])
				if up == 1 {
					tangential = math.Abs(pr.Force[0])
				}
				near(t, "friction", tangential/pr.Force[up], mu, 0.15) // (the surface is not flat)
				if pr.Force[0] > 0 {
					t.Errorf("the friction pushes along the drag: %v", pr.Force)
				}
				if up == 2 {
					near(t, "direction", pr.Force[1]/pr.Force[0], 0.25, 0.35)
				}
				force = append(force, pr.Force)
			}
			// (askew, the path of each node depends a little on the steps)
			near(t, "force", force[0][len(force[0])-1]+force[0][1], force[1][len(force[1])-1]+force[1][1], 5e-3)
		})
	}
}

// Blocks that slide past the end of others, with sides of 2nd order and faces: those partly covered do no harm.
func TestContactDualOverhangTypes(t *testing.T) {
	for _, typ := range []string{"QU08", "TR06", "HEXA8", "TETRA4", "TETRA10"} {
		axis, low, top := "y", 0.0, 1.0
		move := map[string]any{"ux": 0.45, "uy": -1e-3}
		fix := []any{"ux", "uy"}
		if elemTypes[typ].dim == 3 {
			axis, move, fix = "z", map[string]any{"ux": 0.45, "uy": 0.13, "uz": -1e-3}, []any{"ux", "uy", "uz"}
		}
		model, _ := dualModel(t, typ, 0.2, map[string]any{
			"supports": []any{map[string]any{"nodes": map[string]any{axis: low}, "fix": fix}, map[string]any{"nodes": map[string]any{axis: top}, "fix": move}},
			"analysis": map[string]any{"type": "static", "geometry": "nonlinear", "increments": 20}})
		r := solveModel(t, model)
		if !r.Convergence.Converged {
			t.Fatalf("%s: %+v", typ, r.Convergence)
		}
		c := r.Contact.Pairs[0]
		t.Logf("%s: %d iterations, force %.5g", typ, r.Convergence.Iterations, c.Force)
		n, tangential := c.Force[1], math.Abs(c.Force[0])
		if axis == "z" {
			n, tangential = c.Force[2], math.Hypot(c.Force[0], c.Force[1])
		}
		if n < 1e5 {
			t.Fatalf("%s: no force: %+v", typ, c)
		}
		near(t, typ+" friction", tangential/n, 0.2, 2e-2)
	}
}

// A sheet on another: the gap is between their faces, half the thickness of each from their middle surfaces, whichever
// way each one is numbered.
func TestContactDualSheets(t *testing.T) {
	const q, h1, h2 = 1e4, 0.01, 0.02
	for turned := range 4 {
		var nodes, elems []any
		grid := func(n int, z float64, turn bool) (start int) {
			start = len(nodes)
			for j := 0; j <= n; j++ {
				for i := 0; i <= n; i++ {
					nodes = append(nodes, []any{float64(i) / float64(n), float64(j) / float64(n), z})
				}
			}
			for j := range n {
				for i := range n {
					a, b, c, d := start+j*(n+1)+i, start+j*(n+1)+i+1, start+(j+1)*(n+1)+i+1, start+(j+1)*(n+1)+i
					if turn {
						b, d = d, b
					}
					elems = append(elems, []any{a, b, c}, []any{a, c, d})
				}
			}
			return start
		}
		grid(3, 0, turned&1 != 0)
		lower := len(elems)
		upper := grid(4, (h1+h2)/2, turned&2 != 0)
		load := -q
		if turned&2 != 0 {
			load = q
		}
		r := solveModel(t, map[string]any{"problem": "structural", "elemType": "SHELL3D", "nodes": nodes, "elements": elems,
			"materials": map[string]any{"m": map[string]any{"E": 2e11, "nu": 0.3}},
			"sections":  map[string]any{"thin": map[string]any{"t": h1}, "thick": map[string]any{"t": h2}},
			"properties": []any{map[string]any{"elements": indexRange(0, lower), "section": "thin"},
				map[string]any{"elements": indexRange(lower, len(elems)), "section": "thick"}},
			"supports": []any{map[string]any{"nodes": indexRange(0, upper), "fix": []any{"uz", "rz"}}, map[string]any{"nodes": 0, "fix": []any{"ux", "uy"}},
				map[string]any{"nodes": 3, "fix": []any{"uy"}}, map[string]any{"nodes": indexRange(upper, len(nodes)), "fix": []any{"rz"}},
				map[string]any{"nodes": upper, "fix": []any{"ux", "uy"}}, map[string]any{"nodes": upper + 4, "fix": []any{"uy"}}},
			"loads": []any{map[string]any{"elements": indexRange(lower, len(elems)), "p": load}},
			"contacts": []any{map[string]any{"slave": map[string]any{"elements": indexRange(lower, len(elems))}, "method": "dual", "friction": 0.2,
				"master": map[string]any{"elements": indexRange(0, lower)}}},
			"analysis": map[string]any{"type": "static", "geometry": "nonlinear"}})
		if !r.Convergence.Converged {
			t.Fatalf("%d: %+v", turned, r.Convergence)
		}
		p := r.Contact.Pairs[0]
		if p.Active != 25 {
			t.Fatalf("%d: %+v", turned, p)
		}
		for _, x := range p.Points {
			near(t, "pressure", x.Pressure, q, 1e-5)
		}
		for _, v := range r.Nodes["uz"][upper:] {
			if math.Abs(v) > 1e-10 {
				t.Errorf("%d: uz %g", turned, v)
			}
		}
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
		{"QU04", map[string]any{"method": "dual", "friction": 0.3}, map[string]any{"type": "static"}, "needs geometry nonlinear"},
		{"QU04", map[string]any{"method": "dual"}, map[string]any{"type": "static", "geometry": "nonlinear", "control": "arcLength"}, "load steps"},
		{"QU04", map[string]any{"method": "dual"}, map[string]any{"type": "transient", "geometry": "nonlinear", "dt": 0.1, "steps": 2, "method": "explicit"}, "explicit"},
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

// A ball held by its contact alone, put on a plane by its whole load at once: one node touches at the start and the
// rest come together (nlSolver.harden). The load steps do not change the solution, and Hertz's print comes out.
func TestContactDualBall(t *testing.T) {
	const n, layers, R, L, E, nu, P = 8, 4, 1.0, 0.25, 1e9, 0.3, 1e5 // P on the quarter
	solve := func(increments int) *Result {
		nodes, elements := [][]float64{}, [][]int{}
		at := func(i, j, k int) int { return k*(n+1)*(n+1) + j*(n+1) + i }
		for k := 0; k <= layers; k++ {
			for j := 0; j <= n; j++ {
				for i := 0; i <= n; i++ {
					x, y := L*math.Pow(float64(i)/n, 1.4), L*math.Pow(float64(j)/n, 1.4)
					w := math.Pow(float64(k)/layers, 1.8)
					nodes = append(nodes, []float64{x, y, (R-math.Sqrt(R*R-x*x-y*y))*(1-w) + L*w})
					if i < n && j < n && k < layers {
						e := []int{at(i, j, k), at(i+1, j, k), at(i+1, j+1, k), at(i, j+1, k)}
						for _, a := range e[:4] {
							e = append(e, a+(n+1)*(n+1))
						}
						elements = append(elements, e)
					}
				}
			}
		}
		first, ball := len(nodes), len(elements)
		for _, z := range []float64{-0.05, 0} {
			nodes = append(nodes, []float64{0, 0, z}, []float64{1, 0, z}, []float64{1, 1, z}, []float64{0, 1, z})
		}
		plane, xs, ys, elems, bottom := []int{}, []int{}, []int{}, []int{}, []int{}
		for i := range (n + 1) * (n + 1) {
			bottom = append(bottom, i)
		}
		for i := range 8 {
			plane = append(plane, first+i)
		}
		elements = append(elements, plane)
		for i, x := range nodes[:first] {
			if x[0] == 0 {
				xs = append(xs, i)
			}
			if x[1] == 0 {
				ys = append(ys, i)
			}
		}
		for e := range ball {
			elems = append(elems, e)
		}
		type o = map[string]any
		b, err := json.Marshal(o{
			"problem": "structural", "elemType": "HEXA8", "nodes": nodes, "elements": elements,
			"elementSets": o{"ball": elems, "plane": []int{ball}},
			"materials":   o{"ball": o{"E": E, "nu": nu}, "plane": o{"E": 1e3 * E, "nu": nu}},
			"properties":  []any{o{"elements": "ball", "material": "ball"}, o{"elements": "plane", "material": "plane"}},
			"supports": []any{o{"nodes": plane, "fix": []string{"ux", "uy", "uz"}}, o{"nodes": xs, "fix": []string{"ux"}},
				o{"nodes": ys, "fix": []string{"uy"}}},
			"loads": []any{o{"boundary": o{"z": L}, "p": P / (L * L)}},
			"contacts": []any{o{"slave": o{"elements": "ball", "boundary": bottom},
				"master": o{"elements": "plane", "boundary": o{"z": 0}}, "method": "dual"}},
			"analysis": o{"type": "static", "geometry": "nonlinear", "increments": increments},
		})
		if err != nil {
			t.Fatal(err)
		}
		m, err := ParseJSON(b)
		if err != nil {
			t.Fatal(err)
		}
		r, err := Solve(context.Background(), m, Options{})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	one, four := solve(1), solve(4)
	a, b := one.Contact.Pairs[0], four.Contact.Pairs[0]
	t.Logf("1: %d iterations, %g, %d nodes; 4: %d, %g, %d; force %g", one.Convergence.Iterations, a.MaxPressure, a.Active,
		four.Convergence.Iterations, b.MaxPressure, b.Active, a.Force[2])
	if math.Abs(a.MaxPressure/b.MaxPressure-1) > 1e-4 || a.Active != b.Active {
		t.Error("the solution depends on the load steps")
	}
	if math.Abs(math.Abs(a.Force[2])/P-1) > 1e-3 {
		t.Errorf("force %g, want %g", a.Force[2], P)
	}
	if one.Convergence.Iterations > 60 {
		t.Errorf("%d iterations", one.Convergence.Iterations)
	}
	// the block is no half-space, so only its order
	estar := E / (1 - nu*nu)
	if p0 := math.Cbrt(6*4*P*estar*estar/(R*R)) / math.Pi; math.Abs(a.MaxPressure/p0-1) > 0.1 {
		t.Errorf("peak pressure %g, Hertz %g", a.MaxPressure, p0)
	}
}
