package fem

import (
	"encoding/json"
	"math"
	"math/rand"
	"slices"
	"sort"
	"strings"
	"testing"
)

// twoBodies is a mesh of two generated meshes, the second after the first: its nodes, elements and the index of the
// first node of the second.
func twoBodies(t *testing.T, kind string, a, b map[string]any) (nodes, elems []any, start int) {
	t.Helper()
	ga, err := Generate(kind, a)
	if err != nil {
		t.Fatal(err)
	}
	gb, err := Generate(kind, b)
	if err != nil {
		t.Fatal(err)
	}
	nodes = append(nodes, ga["nodes"].([]any)...)
	elems = append(elems, ga["elements"].([]any)...)
	start = len(nodes)
	nodes = append(nodes, gb["nodes"].([]any)...)
	for _, e := range gb["elements"].([]any) {
		var out []any
		for _, k := range e.([]any) {
			out = append(out, toInt(k)+start)
		}
		elems = append(elems, out)
	}
	return nodes, elems, start
}

func toInt(v any) int {
	switch x := v.(type) {
	case int:
		return x
	case float64:
		return int(x)
	}
	panic("not a number")
}

// solveMap solves a model given as a map.
func solveModel(t *testing.T, model map[string]any) *Result {
	t.Helper()
	b, err := json.Marshal(model)
	if err != nil {
		t.Fatal(err)
	}
	return solve(t, string(b))
}

// range of indices
func indexRange(a, b int) []int {
	var out []int
	for i := a; i < b; i++ {
		out = append(out, i)
	}
	return out
}

// The patch test of contact: two blocks of different meshes, one on the other, pressed by a uniform pressure, the
// lower one on rollers. The pressure goes through the contact uniform, exactly (the dual mortar; the quadratic sides
// with their own dual functions), the displacements are those of one block, and the force of the contact is the load.
func TestContactPatch2D(t *testing.T) {
	const q, E = 1e6, 1e9
	for _, typ := range []string{"QU04", "TR03", "QU08", "TR06"} {
		t.Run(typ, func(t *testing.T) {
			nodes, elems, start := twoBodies(t, "rect",
				map[string]any{"lx": 1, "ly": 0.5, "nx": 4, "ny": 2, "elemType": typ},
				map[string]any{"lx": 1, "ly": 0.5, "nx": 3, "ny": 2, "elemType": typ, "origin": []any{0, 0.5}})
			lower := indexRange(0, len(elems)/2)
			_ = lower
			nLower := 0
			for i := range elems {
				for _, k := range elems[i].([]any) {
					if toInt(k) < start {
						nLower = i + 1
					}
				}
			}
			r := solveModel(t, map[string]any{"problem": "structural", "elemType": typ, "planeType": "planeStress",
				"nodes": nodes, "elements": elems, "materials": map[string]any{"m": map[string]any{"E": E, "nu": 0.3}},
				"sections":    map[string]any{"s": map[string]any{"t": 1}},
				"elementSets": map[string]any{"lower": indexRange(0, nLower), "upper": indexRange(nLower, len(elems))},
				"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"uy"}}, map[string]any{"nodes": 0, "fix": []any{"ux"}},
					map[string]any{"nodes": map[string]any{"near": []any{0, 1}}, "fix": []any{"ux"}}},
				"loads": []any{map[string]any{"boundary": map[string]any{"y": 1}, "p": q}},
				"contacts": []any{map[string]any{"slave": map[string]any{"elements": "upper", "boundary": map[string]any{"y": 0.5}},
					"master": map[string]any{"elements": "lower", "boundary": map[string]any{"y": 0.5}}}},
				"analysis": map[string]any{"type": "static"}})
			c := r.Contact.Pairs[0]
			if c.Active != c.Nodes || c.Nodes == 0 || c.OutOfReach != 0 {
				t.Fatalf("%+v", c)
			}
			near(t, "force", c.Force[1], q, 1e-9)
			worst := 0.0
			for _, p := range c.Points {
				worst = math.Max(worst, math.Abs(p.Pressure/q-1))
			}
			if worst > 1e-9 {
				t.Errorf("pressure %g from the load", worst)
			}
			// the top moves down as one block's
			for i, y := range r.Nodes["uy"] {
				_ = i
				if math.IsNaN(y) {
					t.Fatal("NaN")
				}
			}
			top := r.Nodes["uy"][len(r.Nodes["uy"])-1]
			near(t, "top", top, -q*1/E, 0.01)
			near(t, "equilibrium", r.Summary.Reactions["fy"], q, 1e-9)
		})
	}
}

// The patch test in 3D: hexahedra on hexahedra, tetrahedra of 10 nodes on tetrahedra (the faces of 6 nodes by their
// linear parts), and a shell on a block (the half thickness of the shell is its gap).
func TestContactPatch3D(t *testing.T) {
	const q, E = 1e6, 1e9
	for _, c := range []struct {
		typ    string
		na, nb int
	}{{"HEXA8", 2, 3}, {"TETRA4", 2, 3}, {"TETRA10", 1, 2}, {"WEDGE6", 2, 3}, {"PYRA5", 2, 3}} {
		t.Run(c.typ, func(t *testing.T) {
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
					"master": map[string]any{"elements": "lower", "boundary": map[string]any{"z": 0.5}}}},
				"analysis": map[string]any{"type": "static"}})
			p := r.Contact.Pairs[0]
			if p.Active != p.Nodes || p.Nodes == 0 {
				t.Fatalf("%+v", p)
			}
			near(t, "force", p.Force[2], q, 1e-9)
			worst := 0.0
			for _, x := range p.Points {
				worst = math.Max(worst, math.Abs(x.Pressure/q-1))
			}
			if worst > 1e-9 {
				t.Errorf("pressure %g from the load", worst)
			}
			near(t, "top", slices.Min(r.Nodes["uz"]), -q*1/E, 0.01)
		})
	}
	t.Run("shell", func(t *testing.T) {
		const h = 0.02
		g, err := Generate("brick", map[string]any{"lx": 1, "ly": 1, "lz": 0.5, "nx": 2, "ny": 2, "nz": 1})
		if err != nil {
			t.Fatal(err)
		}
		nodes, elems := g["nodes"].([]any), g["elements"].([]any)
		start, nBlock := len(nodes), len(elems)
		const n = 3
		for j := 0; j <= n; j++ {
			for i := 0; i <= n; i++ {
				nodes = append(nodes, []any{float64(i) / n, float64(j) / n, 0.5 + h/2})
			}
		}
		for j := range n {
			for i := range n {
				a := start + j*(n+1) + i
				elems = append(elems, []any{a, a + 1, a + n + 2}, []any{a, a + n + 2, a + n + 1})
			}
		}
		r := solveModel(t, map[string]any{"problem": "structural", "elemType": "HEXA8", "nodes": nodes, "elements": elems,
			"materials": map[string]any{"m": map[string]any{"E": E, "nu": 0.3}}, "sections": map[string]any{"plate": map[string]any{"t": h}},
			"properties": []any{map[string]any{"elements": indexRange(0, nBlock), "elemType": "HEXA8"},
				map[string]any{"elements": indexRange(nBlock, len(elems)), "elemType": "SHELL3D", "section": "plate"}},
			"supports": []any{map[string]any{"nodes": map[string]any{"z": 0}, "fix": []any{"uz"}},
				map[string]any{"nodes": 0, "fix": []any{"ux", "uy"}}, map[string]any{"nodes": map[string]any{"near": []any{1, 0, 0}}, "fix": []any{"uy"}},
				map[string]any{"nodes": indexRange(start, len(nodes)), "fix": []any{"rz"}},
				map[string]any{"nodes": start, "fix": []any{"ux", "uy"}}, map[string]any{"nodes": start + n, "fix": []any{"uy"}}},
			"loads": []any{map[string]any{"elements": indexRange(nBlock, len(elems)), "p": -q}},
			"contacts": []any{map[string]any{"slave": map[string]any{"elements": indexRange(nBlock, len(elems))},
				"master": map[string]any{"boundary": map[string]any{"z": 0.5}}}},
			"analysis": map[string]any{"type": "static"}})
		p := r.Contact.Pairs[0]
		if p.Active != p.Nodes || p.Nodes != (n+1)*(n+1) {
			t.Fatalf("%+v", p)
		}
		near(t, "force", p.Force[2], q, 1e-9)
		worst := 0.0
		for _, x := range p.Points {
			worst = math.Max(worst, math.Abs(x.Pressure/q-1))
		}
		if worst > 1e-9 {
			t.Errorf("pressure %g from the load", worst)
		}
		near(t, "plate", r.Nodes["uz"][start+5], -q*0.5/E, 0.02)
	})
	t.Run("shell penalty", func(t *testing.T) { // the same by the penalty, with friction
		const h = 0.02
		g, err := Generate("brick", map[string]any{"lx": 1, "ly": 1, "lz": 0.5, "nx": 2, "ny": 2, "nz": 1})
		if err != nil {
			t.Fatal(err)
		}
		nodes, elems := g["nodes"].([]any), g["elements"].([]any)
		start, nBlock := len(nodes), len(elems)
		const n = 3
		for j := 0; j <= n; j++ {
			for i := 0; i <= n; i++ {
				nodes = append(nodes, []any{float64(i) / n, float64(j) / n, 0.5 + h/2})
			}
		}
		for j := range n {
			for i := range n {
				a := start + j*(n+1) + i
				elems = append(elems, []any{a, a + 1, a + n + 2}, []any{a, a + n + 2, a + n + 1})
			}
		}
		r := solveModel(t, map[string]any{"problem": "structural", "elemType": "HEXA8", "nodes": nodes, "elements": elems,
			"materials": map[string]any{"m": map[string]any{"E": E, "nu": 0.3}}, "sections": map[string]any{"plate": map[string]any{"t": h}},
			"properties": []any{map[string]any{"elements": indexRange(0, nBlock), "elemType": "HEXA8"},
				map[string]any{"elements": indexRange(nBlock, len(elems)), "elemType": "SHELL3D", "section": "plate"}},
			"supports": []any{map[string]any{"nodes": map[string]any{"z": 0}, "fix": []any{"uz"}},
				map[string]any{"nodes": 0, "fix": []any{"ux", "uy"}}, map[string]any{"nodes": map[string]any{"near": []any{1, 0, 0}}, "fix": []any{"uy"}},
				map[string]any{"nodes": indexRange(start, len(nodes)), "fix": []any{"rz"}},
				map[string]any{"nodes": start, "fix": []any{"ux", "uy"}}, map[string]any{"nodes": start + n, "fix": []any{"uy"}}},
			"loads": []any{map[string]any{"elements": indexRange(nBlock, len(elems)), "p": -q}},
			"contacts": []any{map[string]any{"slave": map[string]any{"elements": indexRange(nBlock, len(elems))},
				"master": map[string]any{"boundary": map[string]any{"z": 0.5}}, "friction": 0.2}},
			"analysis": map[string]any{"type": "static"}})
		p := r.Contact.Pairs[0]
		if p.Active != p.Nodes || p.Nodes != (n+1)*(n+1) {
			t.Fatalf("%+v", p)
		}
		near(t, "force", p.Force[2], q, 1e-6)
		worst := 0.0
		for _, x := range p.Points {
			worst = math.Max(worst, math.Abs(x.Pressure/q-1))
		}
		if worst > 1e-5 { // the penalty: the plate bends a little over its stiff penetration
			t.Errorf("pressure %g from the load", worst)
		}
		near(t, "plate", r.Nodes["uz"][start+5], -q*0.5/E, 0.02)
	})
}

// The shells of a curved sheet turn all towards the master, also those whose normal line does not meet it, whichever
// way each one is numbered; and a sheet that does not see it at all.
func TestContactSheetSide(t *testing.T) {
	for _, c := range []struct {
		search float64
		turned bool
	}{{0, false}, {0, true}, {1e-3, false}, {1e-3, true}} {
		model := ironing3("SHELL3D", 0, 0, 0, 1)
		elems := model["elements"].([]any)
		for i, e := range elems {
			if n := e.([]any); len(n) == 3 && c.turned && i%3 == 0 {
				elems[i] = []any{n[0], n[2], n[1]}
			}
		}
		contact := model["contacts"].([]any)[0].(map[string]any)
		contact["method"] = "penalty"
		b, _ := json.Marshal(model)
		m, err := ParseJSON(b)
		if err != nil {
			t.Fatal(err)
		}
		pair := m.contacts[0]
		if c.search > 0 { // again, with nothing in reach
			for i := range pair.slave {
				pair.slave[i].sign = 1
			}
			pair.sided, pair.search = false, c.search
			m.contactSearch(pair)
		}
		for i := range pair.slave {
			_, x, n := m.facetAt(&pair.slave[i], 1.0/3, 1.0/3)
			if out := x.sub(vec3{0.45, x[1], 0.61}); n.dot(out) < 0 { // (from the axis of the ring)
				t.Errorf("%+v: the facet %d looks away from the block", c, i)
			}
		}
	}
}

// A block above another with a gap, held by springs: a load the springs carry within the gap leaves the contact open;
// a larger one closes it, the springs carrying their stiffness times the gap and the lower block the rest.
func TestContactGap(t *testing.T) {
	const E, g, k = 1e9, 1e-3, 1e8
	nodes, elems, start := twoBodies(t, "rect",
		map[string]any{"lx": 1, "ly": 0.5, "nx": 2, "ny": 1},
		map[string]any{"lx": 1, "ly": 0.5, "nx": 3, "ny": 1, "origin": []any{0, 0.5 + g}})
	top := []int{}
	for i := start; i < len(nodes); i++ {
		if math.Abs(nodes[i].([]any)[1].(float64)-(1+g)) < 1e-12 {
			top = append(top, i)
		}
	}
	sort.Slice(top, func(i, j int) bool { return nodes[top[i]].([]any)[0].(float64) < nodes[top[j]].([]any)[0].(float64) })
	model := func(q float64) map[string]any {
		return map[string]any{"problem": "structural", "elemType": "QU04", "nodes": nodes, "elements": elems,
			"materials": map[string]any{"m": map[string]any{"E": E, "nu": 0}}, "sections": map[string]any{"s": map[string]any{"t": 1}},
			"elementSets": map[string]any{"lower": []int{0, 1}, "upper": []int{2, 3, 4}},
			"supports":    []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": []any{"uy"}}, map[string]any{"nodes": 0, "fix": []any{"ux"}}, map[string]any{"nodes": top[0], "fix": []any{"ux"}}},
			"springs": []any{map[string]any{"nodes": []int{top[0], top[3]}, "k": map[string]any{"uy": k / 6}},
				map[string]any{"nodes": []int{top[1], top[2]}, "k": map[string]any{"uy": k / 3}}},
			"loads": []any{map[string]any{"boundary": map[string]any{"y": 1 + g}, "p": q}},
			"contacts": []any{map[string]any{"slave": map[string]any{"elements": "upper", "boundary": map[string]any{"y": 0.5 + g}},
				"master": map[string]any{"elements": "lower", "boundary": map[string]any{"y": 0.5}}}},
			"analysis": map[string]any{"type": "static"}}
	}
	// open: q·1 = 0.5·k·g
	r := solveModel(t, model(0.5*k*g))
	if p := r.Contact.Pairs[0]; p.Active != 0 || p.Points[0].Gap <= 0 {
		t.Fatalf("open: %+v %v %v", p, r.Nodes["uy"], r.SpringReactions)
	}
	near(t, "open", r.Nodes["uy"][top[0]], -0.5*g, 1e-6) // the load and the springs on the same face: the block unstrained
	// closed: the springs take k·(g + the shortening of the upper block under them)
	q := 3 * k * g
	r = solveModel(t, model(q))
	p := r.Contact.Pairs[0]
	if p.Active != p.Nodes {
		t.Fatalf("closed: %+v", p)
	}
	// |u| at the top: the springs carry k·|u|, the contact C = q − k·|u| through both blocks: |u| = g + C·(0.5 + 0.5)/E
	u := (g + q/E) / (1 + k/E)
	near(t, "closed", -r.Nodes["uy"][top[0]], u, 1e-3)
	near(t, "force", p.Force[1], q-k*u, 1e-3)
}

func TestContactErrors(t *testing.T) {
	nodes, elems, _ := twoBodies(t, "rect", map[string]any{"lx": 1, "ly": 0.5}, map[string]any{"lx": 1, "ly": 0.5, "origin": []any{0, 0.5}})
	base := func(extra map[string]any) map[string]any {
		m := map[string]any{"problem": "structural", "elemType": "QU04", "nodes": nodes, "elements": elems,
			"materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0}}, "sections": map[string]any{"s": map[string]any{"t": 1}},
			"supports": []any{map[string]any{"nodes": map[string]any{"y": 0}, "fix": "pinned"}}, "loads": []any{},
			"analysis": map[string]any{"type": "static"}}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}
	pair := []any{map[string]any{"slave": map[string]any{"elements": []int{1}, "boundary": map[string]any{"y": 0.5}}, "master": map[string]any{"elements": []int{0}, "boundary": map[string]any{"y": 0.5}}}}
	for _, c := range []struct {
		extra map[string]any
		want  string
	}{
		{map[string]any{"contacts": pair, "analysis": map[string]any{"type": "modal"}}, "static and transient analyses"},
		{map[string]any{"contacts": pair, "analysis": map[string]any{"type": "transient", "dt": 0.1, "steps": 10}}, "needs geometry nonlinear"},
		{map[string]any{"contacts": []any{map[string]any{"self": map[string]any{"elements": []int{1}}, "master": map[string]any{"elements": []int{0}}}}}, "give self, or slave and master"},
		{map[string]any{"contacts": []any{map[string]any{"slave": map[string]any{"elements": []int{1}, "boundary": map[string]any{"y": 0.5}}, "master": map[string]any{"elements": []int{0}, "boundary": map[string]any{"y": 0.5}}, "friction": -1}}}, "friction"},
		{map[string]any{"contacts": []any{map[string]any{"slave": map[string]any{"elements": []int{1}, "boundary": map[string]any{"y": 0.5}}, "master": map[string]any{"elements": []int{0}, "boundary": map[string]any{"y": 0.5}}, "penalty": 0}}}, "penalty"},
		{map[string]any{"contacts": []any{map[string]any{"slave": map[string]any{"boundary": map[string]any{"y": 0.5}}, "master": map[string]any{"elements": []int{0}, "boundary": map[string]any{"y": 0.5}}}}}, "on a master surface too"},
		{map[string]any{"contacts": []any{map[string]any{"slave": map[string]any{"elements": []int{1}}}}}, "master: is required"},
		{map[string]any{"contacts": []any{map[string]any{"slave": map[string]any{"elements": []int{1}, "boundary": map[string]any{"y": 1}}, "master": map[string]any{"elements": []int{0}, "boundary": map[string]any{"y": 0}}, "search": 0.1}}}, "within reach"},
	} {
		b, _ := json.Marshal(base(c.extra))
		_, err := ParseJSON(b)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
}

// Hertz: a cylinder pressed on a block much stiffer, in plane strain (a quarter: symmetric about x = 0), meshed finer
// towards the point of contact. The contact is found by the active set: its half width a = √(4·P·R/(π·E*)) and the
// greatest pressure p0 = 2·P/(π·a), within the size of the elements there.
func TestContactHertz(t *testing.T) {
	const R, E, nu, Eb, n = 1.0, 1e9, 0.3, 1e12, 40
	estar := 1 / ((1-nu*nu)/E + (1-nu*nu)/Eb)
	const a0 = 0.1
	P := a0 * a0 * math.Pi * estar / (4 * R) // per unit length, the whole cylinder
	var nodes, elems []any
	// the quarter disc x ≥ 0, y ≤ 0 by the elliptical map of the square, finer towards (0, −R)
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
	nDisc, start := len(elems), len(nodes)
	g, err := Generate("rect", map[string]any{"lx": 0.6, "ly": 0.3, "nx": 48, "ny": 12, "origin": []any{0, -R - 0.3}})
	if err != nil {
		t.Fatal(err)
	}
	nodes = append(nodes, g["nodes"].([]any)...)
	for _, e := range g["elements"].([]any) {
		var out []any
		for _, k := range e.([]any) {
			out = append(out, toInt(k)+start)
		}
		elems = append(elems, out)
	}
	r := solveModel(t, map[string]any{"problem": "structural", "elemType": "QU04", "planeType": "planeStrain", "nodes": nodes, "elements": elems,
		"materials": map[string]any{"disc": map[string]any{"E": E, "nu": nu}, "block": map[string]any{"E": Eb, "nu": nu}},
		"sections":  map[string]any{"s": map[string]any{"t": 1}},
		"properties": []any{map[string]any{"elements": indexRange(0, nDisc), "material": "disc"},
			map[string]any{"elements": indexRange(nDisc, len(elems)), "material": "block"}},
		"elementSets": map[string]any{"disc": indexRange(0, nDisc), "block": indexRange(nDisc, len(elems))},
		"supports": []any{map[string]any{"nodes": map[string]any{"x": 0}, "fix": []any{"ux"}},
			map[string]any{"nodes": map[string]any{"y": -R - 0.3}, "fix": []any{"uy"}}},
		"loads": []any{map[string]any{"boundary": map[string]any{"y": 0}, "p": P / 2 / R}},
		"contacts": []any{map[string]any{"slave": map[string]any{"elements": "disc", "boundary": map[string]any{"box": []any{[]any{0, -R}, []any{0.3, -0.9}}}},
			"master": map[string]any{"elements": "block", "boundary": map[string]any{"y": -R}}}},
		"analysis": map[string]any{"type": "static"}})
	pair := r.Contact.Pairs[0]
	near(t, "force", pair.Force[1], P/2, 1e-9)
	var edge, beyond, p0 float64
	beyond = R
	for _, c := range pair.Points {
		x := nodes[c.Node].([]any)[0].(float64)
		if x == 0 {
			p0 = c.Pressure
		}
		if c.Pressure > 0 {
			edge = math.Max(edge, x)
		} else {
			beyond = math.Min(beyond, x)
		}
	}
	if !(edge < a0 && a0 <= beyond*1.02) || beyond-edge > 0.02 {
		t.Errorf("contact to %g, open from %g, want a = %g", edge, beyond, a0)
	}
	near(t, "p0", p0, 2*P/(math.Pi*a0), 0.03)
	if r.Unilateral.Iterations < 2 {
		t.Errorf("the active set took %d solutions", r.Unilateral.Iterations)
	}
}

// A plate on a plate, their middles apart by the sum of their half thicknesses, the lower one held along z at every
// node: the upper one presses it with its pressure, and the reactions are the load (the masters' part of the contact
// is not theirs).
func TestContactShells(t *testing.T) {
	const q, h1, h2 = 1e4, 0.01, 0.02
	var nodes, elems []any
	grid := func(n int, z float64) (start int) {
		start = len(nodes)
		for j := 0; j <= n; j++ {
			for i := 0; i <= n; i++ {
				nodes = append(nodes, []any{float64(i) / float64(n), float64(j) / float64(n), z})
			}
		}
		for j := range n {
			for i := range n {
				a := start + j*(n+1) + i
				elems = append(elems, []any{a, a + 1, a + n + 2}, []any{a, a + n + 2, a + n + 1})
			}
		}
		return start
	}
	grid(3, 0)
	nLower := len(elems)
	upper := grid(4, (h1+h2)/2)
	r := solveModel(t, map[string]any{"problem": "structural", "elemType": "SHELL3D", "nodes": nodes, "elements": elems,
		"materials": map[string]any{"m": map[string]any{"E": 2e11, "nu": 0.3}},
		"sections":  map[string]any{"thin": map[string]any{"t": h1}, "thick": map[string]any{"t": h2}},
		"properties": []any{map[string]any{"elements": indexRange(0, nLower), "section": "thin"},
			map[string]any{"elements": indexRange(nLower, len(elems)), "section": "thick"}},
		"supports": []any{map[string]any{"nodes": indexRange(0, upper), "fix": []any{"uz", "rz"}}, map[string]any{"nodes": 0, "fix": []any{"ux", "uy"}},
			map[string]any{"nodes": 3, "fix": []any{"uy"}}, map[string]any{"nodes": indexRange(upper, len(nodes)), "fix": []any{"rz"}},
			map[string]any{"nodes": upper, "fix": []any{"ux", "uy"}}, map[string]any{"nodes": upper + 4, "fix": []any{"uy"}}},
		"loads": []any{map[string]any{"elements": indexRange(nLower, len(elems)), "p": -q}},
		"contacts": []any{map[string]any{"slave": map[string]any{"elements": indexRange(nLower, len(elems))},
			"master": map[string]any{"elements": indexRange(0, nLower)}}},
		"analysis": map[string]any{"type": "static"}})
	p := r.Contact.Pairs[0]
	if p.Active != 25 {
		t.Fatalf("%+v", p)
	}
	for _, x := range p.Points {
		near(t, "pressure", x.Pressure, q, 1e-9)
	}
	near(t, "reactions", r.Summary.Reactions["fz"], q, 1e-9)
	for _, v := range r.Nodes["uz"][upper:] {
		if math.Abs(v) > 1e-12 {
			t.Fatalf("uz %g", v)
		}
	}
}

// The viewer shows the pressures of contact and of the ground.
func TestContactViewer(t *testing.T) {
	nodes, elems, start := twoBodies(t, "rect", map[string]any{"lx": 1, "ly": 0.5, "nx": 2}, map[string]any{"lx": 1, "ly": 0.5, "nx": 3, "origin": []any{0, 0.5}})
	_ = start
	b, _ := json.Marshal(map[string]any{"problem": "structural", "elemType": "QU04", "nodes": nodes, "elements": elems,
		"materials": map[string]any{"m": map[string]any{"E": 1e9, "nu": 0.3}}, "sections": map[string]any{"s": map[string]any{"t": 1}},
		"supports": []any{map[string]any{"nodes": 0, "fix": []any{"ux"}}, map[string]any{"nodes": map[string]any{"near": []any{0, 1}}, "fix": []any{"ux"}}},
		"springs":  []any{map[string]any{"boundary": map[string]any{"y": 0}, "k": map[string]any{"n": 1e9}, "unilateral": true}},
		"loads":    []any{map[string]any{"boundary": map[string]any{"y": 1}, "p": 1e5}},
		"contacts": []any{map[string]any{"slave": map[string]any{"elements": []int{2, 3, 4}, "boundary": map[string]any{"y": 0.5}},
			"master": map[string]any{"elements": []int{0, 1}, "boundary": map[string]any{"y": 0.5}}}},
		"analysis": map[string]any{"type": "static"}})
	m, err := ParseJSON(b)
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(t.Context(), m, Options{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, mr := range x.Results.MeshResults {
		for name := range mr.ResultFields {
			found[name] = true
		}
	}
	if !found["Contact_Pressure"] || !found["Ground_Pressure"] {
		t.Error(found)
	}
}

// What misses leaves out before the projection is never a face that the line meets.
func TestContactMissesFace(t *testing.T) {
	rng := rand.New(rand.NewSource(3))
	rnd := func(s float64) float64 { return s * (2*rng.Float64() - 1) }
	for _, flat := range [][]vec3{
		{{0, 0, 0}, {1, 0, 0}, {0, 1, 0}},
		{{0, 0, 0}, {1, 0, 0}, {1, 1, 0}, {0, 1, 0}},
		{{0, 0, 0}, {1, 0, 0}, {0, 1, 0}, {0.5, 0, 0}, {0.5, 0.5, 0}, {0, 0.5, 0}},
	} {
		met, left := 0, 0
		for range 5000 {
			m := &Model{Dim: 3}
			f := facet{ft: faceType(len(flat)), sign: 1}
			for k, p := range flat {
				m.Nodes = append(m.Nodes, p.add(vec3{rnd(0.15), rnd(0.15), rnd(0.15)}))
				f.nodes = append(f.nodes, k)
			}
			dir := vec3{rnd(1), rnd(1), rnd(1)}
			dir = dir.scale(1 / dir.norm())
			x := vec3{0.5 + rnd(1), 0.5 + rnd(1), rnd(1)}
			a, b, al, ok := m.project(&f, x, dir)
			if _, p, _ := m.facetAt(&f, a, b); ok && p.sub(x.add(dir.scale(al))).norm() > 1e-6 {
				t.Fatalf("%d nodes: not a point of the line: %v", len(flat), p)
			}
			meets, misses := ok && math.Abs(al) <= 0.8, m.misses(&f, x, dir, 0.8)
			if meets && misses {
				t.Fatalf("%d nodes: left out a face that the line meets at %g", len(flat), al)
			}
			if meets {
				met++
			} else if misses {
				left++
			}
		}
		if met < 200 || left < 2000 {
			t.Errorf("%d nodes: %d met, %d left out", len(flat), met, left)
		}
	}
}
