package fem

import (
	"context"
	"fmt"
	"strings"
	"testing"
)

// tetBox meshes the box [0, L] in n cells along each axis, each cut into 6 tetrahedra about its diagonal (conforming,
// and of positive volume).
func tetBox(n [3]int, L vec3) (nodes [][]float64, elems [][]int) {
	id := func(i, j, k int) int { return i + (n[0]+1)*(j+(n[1]+1)*k) }
	for k := 0; k <= n[2]; k++ {
		for j := 0; j <= n[1]; j++ {
			for i := 0; i <= n[0]; i++ {
				nodes = append(nodes, []float64{L[0] * float64(i) / float64(n[0]), L[1] * float64(j) / float64(n[1]), L[2] * float64(k) / float64(n[2])})
			}
		}
	}
	// the paths from corner 0 to corner 7 of the cube, one axis at a time
	paths := [][3]int{{0, 1, 2}, {0, 2, 1}, {1, 0, 2}, {1, 2, 0}, {2, 0, 1}, {2, 1, 0}}
	for k := 0; k < n[2]; k++ {
		for j := 0; j < n[1]; j++ {
			for i := 0; i < n[0]; i++ {
				for _, p := range paths {
					c := [3]int{i, j, k}
					t := []int{id(c[0], c[1], c[2])}
					for _, ax := range p {
						c[ax]++
						t = append(t, id(c[0], c[1], c[2]))
					}
					at := func(q int) vec3 { return vec3{nodes[q][0], nodes[q][1], nodes[q][2]} }
					if at(t[1]).sub(at(t[0])).dot(at(t[2]).sub(at(t[0])).cross(at(t[3]).sub(at(t[0])))) < 0 {
						t[1], t[2] = t[2], t[1]
					}
					elems = append(elems, t)
				}
			}
		}
	}
	return nodes, elems
}

func tetModel(problem string, n [3]int, L vec3, rest string) string {
	nodes, elems := tetBox(n, L)
	return fmt.Sprintf(`{"problem":"%s","elemType":"TETRA4","nodes":%s,"elements":%s,%s}`, problem, js(nodes), js(elems), rest)
}

// A linear displacement field on the outside: exact inside, with constant strains and stresses.
func TestTetraPatch(t *testing.T) {
	nodes, elems := tetBox([3]int{3, 2, 2}, vec3{2, 1, 1})
	field := func(p []float64) vec3 {
		return vec3{1e-3 * (1 + 2*p[0] + p[1] - p[2]), 1e-3 * (p[0] - 3*p[1] + 2*p[2]), 1e-3 * (0.5*p[0] + p[1] + p[2])}
	}
	var sup []string
	for i, p := range nodes {
		if p[0] == 0 || p[0] == 2 || p[1] == 0 || p[1] == 1 || p[2] == 0 || p[2] == 1 {
			u := field(p)
			sup = append(sup, fmt.Sprintf(`{"nodes":%d,"fix":{"ux":%g,"uy":%g,"uz":%g}}`, i, u[0], u[1], u[2]))
		}
	}
	r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"TETRA4","nodes":%s,"elements":%s,
		"materials":{"m":{"E":1000,"nu":0.3}},"supports":[%s]}`, js(nodes), js(elems), strings.Join(sup, ",")))
	for i, p := range nodes {
		u := field(p)
		near(t, "ux", r.Nodes["ux"][i], u[0], 1e-8)
		near(t, "uz", r.Nodes["uz"][i], u[2], 1e-8)
	}
	e := []float64{2e-3, -3e-3, 1e-3, 2e-3, 3e-3, -0.5e-3} // xx yy zz, γxy γyz γxz
	d := elasticity3(1000, 0.3)
	for c, name := range []string{"sxx", "syy", "szz", "sxy", "syz", "sxz"} {
		want := 0.0
		for k := range e {
			want += d[c][k] * e[k]
		}
		for i := range nodes {
			near(t, name, r.Nodes[name][i], want, 1e-8)
		}
	}
	for c, name := range []string{"exx", "eyy", "ezz", "gxy", "gyz", "gxz"} {
		near(t, name, r.Nodes[name][0], e[c], 1e-8)
	}
}

// Traction and pressure on its faces, free expansion, its weight and its mass, with isostatic supports.
func TestTetraLoads(t *testing.T) {
	iso := `"supports":[{"nodes":{"near":[0,0,0]},"fix":"fixed"},{"nodes":{"near":[2,0,0]},"fix":["uy","uz"]},{"nodes":{"near":[0,0,1]},"fix":["uy"]}]`
	mat := `"materials":{"m":{"E":1000,"nu":0.3,"alpha":1e-4,"rho":2}},`
	n, L := [3]int{4, 2, 2}, vec3{2, 1, 1}
	r := solve(t, tetModel("structural", n, L, mat+iso+`,"loads":[{"boundary":{"x":2},"qx":7},{"boundary":{"x":0},"p":-7}]`))
	for i, v := range r.Nodes["sxx"] {
		near(t, "traction sxx", v, 7, 1e-8)
		near(t, "traction syy", r.Nodes["syy"][i], 0, 1e-8)
	}
	near(t, "elongation", r.Summary.Max["ux"].Value, 7*2/1000.0, 1e-8)
	r = solve(t, tetModel("structural", n, L, mat+iso+`,"loads":[{"nodes":"all","dT":10}]`))
	for i, v := range r.Nodes["vonMises"] {
		near(t, "free expansion", v, 0, 1e-8)
		near(t, "free expansion ezz", r.Nodes["ezz"][i], 1e-3, 1e-8)
	}
	r = solve(t, tetModel("structural", n, L, mat+`"supports":[{"nodes":{"z":0},"fix":"fixed"}],"loads":[{"gravity":[0,0,-9.81]}]`))
	near(t, "weight", r.Summary.Reactions["fz"], 2*9.81*2, 1e-9)
	for _, mass := range []string{"consistent", "lumped"} {
		m := solveDyn(t, tetModel("structural", n, L, mat+`"supports":[{"nodes":{"z":0},"fix":"fixed"}],
			"analysis":{"type":"modal","modes":3,"mass":"`+mass+`"}`))
		near(t, mass+" mass", m.TotalMass["x"], 4, 1e-9)
		if len(m.Modes) != 3 || !(m.Modes[0].Omega > 0) {
			t.Errorf("%s modes %v", mass, m.Modes)
		}
	}
}

// A slender cantilever of tetrahedra bends less than the beam: linear tetrahedra are stiff in bending (with 4 across
// its depth, about two thirds of it).
func TestTetraCantilever(t *testing.T) {
	r := solve(t, tetModel("structural", [3]int{20, 4, 4}, vec3{2, 0.2, 0.2}, `"materials":{"m":{"E":2e11,"nu":0}},
		"supports":[{"nodes":{"x":0},"fix":"fixed"}],"loads":[{"boundary":{"x":2},"qz":-25000}]`))
	P, I := 25000*0.04, 0.2*0.2*0.2*0.2/12
	want := P * 8 / (3 * 2e11 * I)
	got := -r.Summary.Max["uz"].Value
	if got > want || got < 0.6*want {
		t.Errorf("tip deflection %g, beam %g", got, want)
	}
}

// Conduction: a linear field through it, convection on a face and generation inside.
func TestTetraThermal(t *testing.T) {
	n, L := [3]int{4, 2, 2}, vec3{2, 1, 1}
	r := solve(t, tetModel("thermal", n, L, `"materials":{"m":{"k":5}},"temperatures":[{"nodes":{"x":0},"T":0},{"nodes":{"x":2},"T":100}]`))
	for i, q := range r.Nodes["qx"] {
		near(t, "qx", q, -250, 1e-8)
		near(t, "qz", r.Nodes["qz"][i], 0, 1e-8)
	}
	// convection at x = 2 to 100 °C with h = 5: q through it = 100/(L/k + 1/h) = 100/0.6
	r = solve(t, tetModel("thermal", n, L, `"materials":{"m":{"k":5}},"temperatures":[{"nodes":{"x":0},"T":0}],
		"loads":[{"boundary":{"x":2},"h":5,"Tinf":100}]`))
	near(t, "qx convection", r.Nodes["qx"][0], -100/0.6, 1e-8)
	// generation: all of it leaves through the fixed face
	r = solve(t, tetModel("thermal", n, L, `"materials":{"m":{"k":5}},"temperatures":[{"nodes":{"x":0},"T":0}],
		"loads":[{"elements":"all","qv":3}]`))
	near(t, "heat", r.Summary.Reactions["Q"], -6, 1e-8)
}

// A column (FRAME3D) on a block of tetrahedra, and a plate (SHELL3D) on top of it: one 3D structure. The column is
// hinged at the node of the block: arms to two next to it (not in line) keep it from turning.
func TestTetraMixed(t *testing.T) {
	nodes, elems := tetBox([3]int{2, 2, 1}, vec3{1, 1, 0.5})
	top := len(nodes)
	var centre, side, back int
	for i, p := range nodes {
		if p[0] == 0.5 && p[1] == 0.5 && p[2] == 0.5 {
			centre = i
		}
		if p[0] == 1 && p[1] == 0.5 && p[2] == 0.5 {
			side = i
		}
		if p[0] == 0.5 && p[1] == 1 && p[2] == 0.5 {
			back = i
		}
	}
	nodes = append(nodes, []float64{0.5, 0.5, 2}, []float64{1.5, 0.5, 2}, []float64{0.5, 1.5, 2})
	elems = append(elems, []int{centre, top}, []int{centre, side}, []int{centre, back}, []int{top, top + 1, top + 2})
	tet := make([]int, len(elems)-4)
	for i := range tet {
		tet[i] = i
	}
	model := fmt.Sprintf(`{"problem":"structural","elemType":"TETRA4","nodes":%s,"elements":%s,
		"materials":{"c":{"E":3e10,"nu":0.2,"rho":2500},"s":{"E":2e11,"nu":0.3,"G":8e10,"rho":7850}},
		"sections":{"col":{"shape":{"rect":[0.1,0.1]}},"p":{"t":0.01}},
		"properties":[{"elements":%s,"material":"c"},{"elements":[%d,%d,%d],"elemType":"FRAME3D","material":"s","section":"col","orientation":[0,1,1]},
			{"elements":%d,"elemType":"SHELL3D","material":"s","section":"p"}],
		"supports":[{"nodes":{"z":0},"fix":"fixed"}],"loads":[{"nodes":%d,"fz":-1000},{"gravity":[0,0,-9.81]}]}`,
		js(nodes), js(elems), js(tet), len(elems)-4, len(elems)-3, len(elems)-2, len(elems)-1, top+1)
	r := solve(t, model)
	w := 9.81 * (2500*0.5 + 7850*(0.01*0.5+0.1*0.1*2.5))
	near(t, "reaction", r.Summary.Reactions["fz"], 1000+w, 1e-6)
	if r.Nodes["vonMises"] == nil || r.Elements == nil || r.Shells == nil {
		t.Error("the results of each kind")
	}
	m, err := ParseJSON([]byte(model))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(context.Background(), m, Options{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var solids *ViewerMesh
	for i, v := range x.Results.MeshResults {
		if strings.HasSuffix(v.Name, "_solids") {
			solids = &x.Results.MeshResults[i]
		}
	}
	if solids == nil {
		t.Fatalf("no mesh of the solids: %v", x.Results.MeshResults)
	}
	for _, f := range []string{"Stress_YZ", "Von_Mises", "Disp_Z"} {
		if _, ok := solids.ResultFields[f]; !ok {
			t.Errorf("no %s in the solids", f)
		}
	}
}

func TestTetraOrder(t *testing.T) {
	_, err := ParseJSON([]byte(`{"problem":"structural","elemType":"TETRA4","nodes":[[0,0,0],[1,0,0],[0,1,0],[0,0,1]],
		"elements":[[0,2,1,3]],"materials":{"m":{"E":1,"nu":0.3}},"supports":[{"nodes":"all","fix":"fixed"}]}`))
	if err == nil || !strings.Contains(err.Error(), "volume is not positive") {
		t.Errorf("a tetrahedron turned inside out: %v", err)
	}
}

// Thermomechanical: heated from a face, it bends as the static solution with the same ΔT at its nodes.
func TestTetraThermomechanical(t *testing.T) {
	nodes, elems := tetBox([3]int{4, 2, 2}, vec3{2, 1, 1})
	head := fmt.Sprintf(`{"elemType":"TETRA4","nodes":%s,"elements":%s,"materials":{"m":{"E":1000,"nu":0.3,"k":2,"rho":4,"c":0.5,"alpha":1e-4}},
		"supports":[{"nodes":{"x":0},"fix":"fixed"}],`, js(nodes), js(elems))
	r := solveDyn(t, head+`"problem":"thermomechanical","temperatures":[{"nodes":{"x":0},"T":20}],"loads":[{"boundary":{"z":1},"q":40},{"boundary":{"x":2},"qz":-3}],
		"analysis":{"type":"thermomechanical","dt":0.05,"steps":10,"T0":20,"Tref":15},"output":{"fields":"last"}}`)
	shot := r.Snapshots[0]
	var loads []string
	for n, v := range shot.Nodes["T"] {
		loads = append(loads, fmt.Sprintf(`{"nodes":%d,"dT":%.15g}`, n, v-15))
	}
	s := solve(t, head+`"problem":"structural","loads":[{"boundary":{"x":2},"qz":-3},`+strings.Join(loads, ",")+`]}`)
	for _, name := range []string{"ux", "uz", "sxx", "syz", "vonMises"} {
		for i, v := range s.Nodes[name] {
			near(t, name, shot.Nodes[name][i], v, 1e-6)
		}
	}
	if shot.Nodes["T"][len(nodes)-1] < 25 {
		t.Error("the field is uniform")
	}
}

// Its capacity: insulated, with heat generated in it, it warms up evenly at qv/(ρc).
func TestTetraCapacity(t *testing.T) {
	for _, mass := range []string{"consistent", "lumped"} {
		r := solveDyn(t, tetModel("thermal", [3]int{2, 2, 2}, vec3{2, 1, 1}, `"materials":{"m":{"k":5,"rho":4,"c":0.5}},
			"loads":[{"elements":"all","qv":3}],"analysis":{"type":"thermalTransient","dt":0.1,"steps":10,"T0":1,"mass":"`+mass+`"},"output":{"fields":"last"}`))
		for _, v := range r.Snapshots[0].Nodes["T"] {
			near(t, mass+" T", v, 1+3*1/(4*0.5), 1e-9)
		}
	}
}
