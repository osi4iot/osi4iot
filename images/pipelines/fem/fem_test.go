package fem

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/rand"
	"strings"
	"testing"

	"gonum.org/v1/gonum/mat"
)

func solve(t *testing.T, model string) *Result {
	t.Helper()
	r, err := SolveJSON(context.Background(), []byte(model), Options{})
	if err != nil {
		t.Fatal(err)
	}
	if r.Summary.Equilibrium > 1e-6 {
		t.Errorf("equilibrium error %g", r.Summary.Equilibrium)
	}
	if _, err := json.Marshal(r); err != nil {
		t.Error(err)
	}
	return r
}

func near(t *testing.T, what string, got, want, rel float64) {
	t.Helper()
	if !(math.Abs(got-want) <= rel*math.Abs(want)+1e-11) {
		t.Errorf("%s = %.8g, want %.8g", what, got, want)
	}
}

// beam is a FRAME2D of one bar of length 4, EI = 2000, EA = 1e5.
func beam(supports, loads, extra string) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[4,0]],"elements":[[0,1]],
	"materials":{"m":{"E":1000,"alpha":1e-5,"rho":3}},"sections":{"s":{"A":100,"Iz":2,"hy":0.5}},
	"supports":%s,"loads":%s%s}`, supports, loads, extra)
}

const simple = `[{"nodes":0,"fix":"pinned"},{"nodes":1,"fix":"rollerX"}]`
const clamped = `[{"nodes":0,"fix":"fixed"}]`
const both = `[{"nodes":"all","fix":"fixed"}]`

func TestSkylineAgainstDense(t *testing.T) {
	rnd := rand.New(rand.NewSource(1))
	for n := 1; n < 40; n += 3 {
		first := make([]int, n)
		for j := range first {
			first[j] = rnd.Intn(j + 1)
		}
		a := newSkyline[float64](first)
		c := newSkyline[complex128](first)
		d := mat.NewSymDense(n, nil)
		for j := range first {
			for i := first[j]; i <= j; i++ {
				v := rnd.NormFloat64()
				if i == j {
					v = float64(2*n) * float64(1-2*rnd.Intn(2)) // indefinite
				}
				a.add(i, j, v)
				c.add(j, i, complex(v, v/3))
				d.SetSym(i, j, v)
			}
		}
		x := make([]float64, n)
		z := make([]complex128, n)
		for i := range x {
			x[i], z[i] = rnd.NormFloat64(), complex(rnd.NormFloat64(), rnd.NormFloat64())
		}
		b, w := a.mul(x), c.mul(z)
		neg, err := a.factorise(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if _, err := c.factorise(context.Background()); err != nil {
			t.Fatal(err)
		}
		a.solve(b)
		c.solve(w)
		for i := range x {
			near(t, "x", b[i], x[i], 1e-8)
			if modulus(w[i]-z[i]) > 1e-9 {
				t.Errorf("complex: %v, want %v", w[i], z[i])
			}
		}
		var eig mat.EigenSym
		eig.Factorize(d, false)
		want := 0
		for _, v := range eig.Values(nil) {
			if v < 0 {
				want++
			}
		}
		if neg != want {
			t.Errorf("Sturm: %d negative pivots, want %d", neg, want)
		}
	}
}

func TestRCM(t *testing.T) {
	adj := make([][]int, 60)
	perm := rand.New(rand.NewSource(2)).Perm(60)
	for i := 0; i+1 < 60; i++ {
		if i == 29 {
			continue // two separate chains
		}
		a, b := perm[i], perm[i+1]
		adj[a], adj[b] = append(adj[a], b), append(adj[b], a)
	}
	order := rcm(adj)
	pos := make([]int, 60)
	seen := map[int]bool{}
	for k, v := range order {
		pos[v] = k
		seen[v] = true
	}
	if len(seen) != 60 {
		t.Fatal("not a permutation")
	}
	for a := range adj {
		for _, b := range adj[a] {
			if d := pos[a] - pos[b]; d > 1 || d < -1 {
				t.Fatalf("a chain must have bandwidth 1, got %d", d)
			}
		}
	}
}

func TestBeams(t *testing.T) {
	for _, div := range []int{1, 4, 7} {
		extra := fmt.Sprintf(`,"analysis":{"frameDivisions":%d}`, div)
		// Uniform load: qL²/8, 5qL⁴/384EI, wL/2.
		r := solve(t, beam(simple, `[{"elements":0,"qy":-10}]`, extra))
		e := r.Elements.Extremes[0]
		near(t, "M", e["Mz"].Max, 20, 1e-9)
		near(t, "xM", e["Mz"].XMax, 2, 1e-6)
		near(t, "v", e["uy"].Min, -5*10*256/(384*2000.0), 1e-9)
		near(t, "V", e["Vy"].Max, 20, 1e-9)
		near(t, "R", r.Reactions["fy"]["0"], 20, 1e-9)

		// Point load in the span: Pab/L; the deflection under it Pa²b²/3EIL.
		r = solve(t, beam(simple, `[{"elements":0,"at":0.3,"fy":-10}]`, extra))
		e = r.Elements.Extremes[0]
		near(t, "M point", e["Mz"].Max, 10*1.2*2.8/4, 1e-9)
		near(t, "xM point", e["Mz"].XMax, 1.2, 1e-9)
		x, v := r.Elements.X[0], r.Elements.Vy[0]
		jump := 0
		for i := 1; i < len(x); i++ {
			if x[i] == x[i-1] {
				jump++
				near(t, "x jump", x[i], 1.2, 1e-9)
				near(t, "jump", v[i]-v[i-1], -10, 1e-9)
				near(t, "v", r.Elements.Uy[0][i], -10*1.44*7.84/(3*2000*4), 1e-9)
			}
		}
		if jump != 1 {
			t.Errorf("%d jumps", jump)
		}
		// Point moment M0 at the centre: jumps by M0, ends at ±M0/2.
		r = solve(t, beam(simple, `[{"elements":0,"atDistance":2,"mz":8}]`, extra))
		e = r.Elements.Extremes[0]
		near(t, "M+", e["Mz"].Max, 4, 1e-9)
		near(t, "M-", e["Mz"].Min, -4, 1e-9)

		// Triangular load on a clamped-clamped beam: qL²/30 and qL²/20.
		r = solve(t, beam(both, `[{"elements":0,"qy":[0,-10]}]`, extra))
		near(t, "Ma", r.Reactions["mz"]["0"], 10*16/30.0, 1e-9)
		near(t, "Mb", r.Reactions["mz"]["1"], -10*16/20.0, 1e-9)

		// Partial load on a cantilever, with its statics.
		r = solve(t, beam(clamped, `[{"elements":0,"qy":-10,"spanDistance":[1,3]}]`, extra))
		near(t, "M", r.Elements.Extremes[0]["Mz"].Min, -40, 1e-9)
		near(t, "Mend", r.Elements.Mz[0][len(r.Elements.Mz[0])-1]+1, 1, 1e-9)

		// Distributed moment m on a cantilever: M(x) = m(L-x), v = mL³/3EI.
		r = solve(t, beam(clamped, `[{"elements":0,"mz":5}]`, extra))
		near(t, "M0", r.Elements.Mz[0][0], 20, 1e-9)
		near(t, "v", r.Nodes["uy"][1], 5*64/(3*2000.0), 1e-9)
	}
}

func TestPrescribedAndThermalBeam(t *testing.T) {
	// Settlement of a clamped end: M = 6EIδ/L².
	r := solve(t, beam(`[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":{"ux":0,"uy":-0.1,"rz":0}}]`, `[]`, ""))
	near(t, "M", r.Reactions["mz"]["0"], 6*2000*0.1/16, 1e-9)
	// A free expansion has no forces; hotter above, the cantilever bends down.
	r = solve(t, beam(clamped, `[{"elements":0,"dT":30,"dTy":20}]`, ""))
	near(t, "u", r.Nodes["ux"][1], 1e-5*30*4, 1e-9)
	near(t, "v", r.Nodes["uy"][1], -1e-5*20/0.5*16/2, 1e-9)
	near(t, "M", 1+r.Elements.Extremes[0]["Mz"].Max, 1, 1e-9)
	// Clamped: N = -EAαΔT, M = EIα·dTy/h, tension below... on the colder side.
	r = solve(t, beam(both, `[{"elements":0,"dT":30,"dTy":20}]`, ""))
	near(t, "N", r.Elements.N[0][0], -1e5*1e-5*30, 1e-9)
	near(t, "M", r.Elements.Mz[0][3], 2000*1e-5*20/0.5, 1e-9)
	// Gravity.
	r = solve(t, beam(clamped, `[{"gravity":[0,-10]}]`, `,"masses":[{"nodes":1,"m":2},{"elements":0,"at":0.5,"m":3}]`))
	near(t, "R", r.Reactions["fy"]["0"], 3*100*4*10+20+30, 1e-9)
	near(t, "M", r.Reactions["mz"]["0"], 12000*2+20*4+30*2, 1e-9)
}

func frame3D(nodes, props, supports, loads string) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"FRAME3D","nodes":%s,"elements":[[0,1]],
	"materials":{"m":{"E":1000,"G":400,"alpha":1e-5}},"sections":{"s":{"A":100,"Iz":2,"Iy":5,"J":3,"hy":0.5,"hz":0.4}},
	"properties":[%s],"supports":%s,"loads":%s}`, nodes, props, supports, loads)
}

func TestFrame3D(t *testing.T) {
	props := `{"elements":"all"}`
	// Horizontal: vertical bending uses Iz, horizontal Iy; torsion GJ.
	r := solve(t, frame3D(`[[0,0,0],[4,0,0]]`, props, clamped, `[{"nodes":1,"fz":-10,"fy":6,"mx":7}]`))
	near(t, "uz", r.Nodes["uz"][1], -10*64/(3*2000.0), 1e-9)
	near(t, "uy", r.Nodes["uy"][1], 6*64/(3*5000.0), 1e-9)
	near(t, "rx", r.Nodes["rx"][1], 7*4/1200.0, 1e-9)
	near(t, "Mz", r.Elements.Mz[0][0], -40, 1e-9)
	near(t, "T", r.Elements.T[0][0], 7, 1e-9)
	// local z = x × y = X × Z = -Y: the load is -6 along it, the tip moves to -z
	// and the fibre at +z (My > 0) is in tension.
	near(t, "My", r.Elements.My[0][0], 24, 1e-9)
	near(t, "uz local", r.Elements.Uz[0][len(r.Elements.Uz[0])-1], -6*64/(3*5000.0), 1e-9)
	// Thermal gradient along z, free: hotter at +z bends towards -z.
	r = solve(t, frame3D(`[[0,0,0],[4,0,0]]`, props, clamped, `[{"elements":0,"dTz":20}]`))
	near(t, "uy T", r.Nodes["uy"][1], 1e-5*20/0.4*16/2, 1e-9)
	// Distributed loads and moments on both planes, in local axes.
	r = solve(t, frame3D(`[[0,0,0],[4,0,0]]`, props, clamped, `[{"elements":0,"qz":3,"my":5,"mx":2,"axes":"local"}]`))
	near(t, "uz q", r.Elements.Uz[0][len(r.Elements.Uz[0])-1], 3*256/(8*5000.0)-5*64/(3*5000.0), 1e-9)
	near(t, "T q", r.Elements.T[0][0], 8, 1e-9)
	// Rotating the whole problem rotates the solution: a bar in any direction.
	d := vec3{1, 2, 2}.scale(4.0 / 3)
	y := vec3{-2, -1, 2}.scale(1.0 / 3)
	f := y.scale(10)
	r = solve(t, frame3D(fmt.Sprintf(`[[1,1,1],[%g,%g,%g]]`, 1+d[0], 1+d[1], 1+d[2]),
		fmt.Sprintf(`{"elements":0,"orientation":[%g,%g,%g]}`, y[0]+d[0], y[1]+d[1], y[2]+d[2]), clamped,
		fmt.Sprintf(`[{"nodes":1,"fx":%g,"fy":%g,"fz":%g}]`, f[0], f[1], f[2])))
	u := vec3{r.Nodes["ux"][1], r.Nodes["uy"][1], r.Nodes["uz"][1]}
	near(t, "u rotated", u.dot(y), 10*64/(3*2000.0), 1e-5)
	// A vertical bar takes global X as local y.
	r = solve(t, frame3D(`[[0,0,0],[0,0,4]]`, props, clamped, `[{"nodes":1,"fx":10}]`))
	near(t, "column", r.Nodes["ux"][1], 10*64/(3*2000.0), 1e-9)
}

func TestOffset(t *testing.T) {
	// An axial force on the nodes, at a distance e of the axis, bends the bar.
	r := solve(t, beam(clamped, `[{"nodes":1,"fx":100}]`, `,"properties":[{"elements":"all","offset":[0,-0.25]}]`))
	near(t, "N", r.Elements.N[0][0], 100, 1e-9)
	near(t, "M", r.Elements.Mz[0][0], -25, 1e-9)
	near(t, "rz", r.Nodes["rz"][1], -25*4/2000.0, 1e-9)
	// The node is 0.25 above the axis: u = NL/EA - rz·0.25.
	near(t, "ux", r.Nodes["ux"][1], 100*4/1e5+0.25*25*4/2000.0, 1e-9)
	near(t, "reaction", r.Reactions["mz"]["0"], 0, 1e-9)
	// The same in 3D and local axes, against an explicit, very stiff arm.
	load := `[{"nodes":1,"fx":100,"fy":20,"fz":-30},{"elements":0,"at":0.4,"fz":-15}]`
	r = solve(t, frame3D(`[[0,0,0],[4,0,0]]`, `{"elements":0,"offset":{"start":[0,-0.3,0.1],"end":[0.2,-0.2,0]},"offsetAxes":"local"}`, clamped, load))
	// local y = Z, local z = -Y
	stiff := solve(t, `{"problem":"structural","elemType":"FRAME3D",
	"nodes":[[0,0,0],[4,0,0],[0,-0.1,-0.3],[4.2,0,-0.2]],"elements":[[2,3],[0,2],[3,1]],
	"materials":{"m":{"E":1000,"G":400},"rigid":{"E":1e7,"G":1e7}},"sections":{"s":{"A":100,"Iz":2,"Iy":5,"J":3}},
	"properties":[{"elements":[0],"material":"m"},{"elements":[1,2],"material":"rigid"}],
	"supports":[{"nodes":0,"fix":"fixed"}],"loads":`+load+`}`)
	for _, d := range dofNames {
		near(t, d, r.Nodes[d][1], stiff.Nodes[d][1], 1e-3)
	}
	near(t, "Mz", r.Elements.Mz[0][0], stiff.Elements.Mz[0][0], 1e-3)
}

func TestSopyExamples(t *testing.T) {
	// structural_FRAME02
	r := solve(t, `{"problem":"structural","elemType":"FRAME02","nodes":[[0,0],[0,3],[3,3],[3,0]],"elements":[[0,1],[1,2],[2,3]],
	"materials":{"m":{"E":2.1e11}},"sections":{"s":{"A":0.00335,"I":2.14e-5}},"supports":[{"nodes":[0,3],"fix":"fixed"}],
	"loads":[{"nodes":1,"fx":10000},{"elements":1,"qy":-100000}]}`)
	near(t, "ux1", r.Nodes["ux"][1], 3.6557e-3, 1e-4)
	near(t, "uy2", r.Nodes["uy"][2], -6.5789e-4, 1e-4)
	near(t, "rz1", r.Nodes["rz"][1], -9.0914e-3, 1e-4)
	near(t, "Mz0", r.Reactions["mz"]["0"], -1.6285e4, 1e-4)
	near(t, "Rx3", r.Reactions["fx"]["3"], -2.9936e4, 1e-4)
	// structural_TRUSS02
	r = solve(t, `{"problem":"structural","elemType":"TRUSS02","nodes":[[0,0],[1,1],[1,0]],"elements":[[0,1],[1,2]],
	"materials":{"m":{"E":20000}},"sections":{"s":{"A":0.01}},"supports":[{"nodes":[0,2],"fix":"pinned"}],"loads":[{"nodes":1,"fx":10}]}`)
	near(t, "ux", r.Nodes["ux"][1], 0.19142, 1e-4)
	near(t, "N0", r.Elements.N[0][0], 14.142, 1e-4)
	near(t, "N1", r.Elements.N[1][1], -10, 1e-4)
	// mechanics_BR02: sopy_fem gives the mean force of each element.
	bar := `{"problem":"structural","elemType":"BAR02","nodes":[[0,0],[2,0],[4,0],[6,0]],"elements":[[0,1],[2,1],[2,3]],
	"materials":{"m":{"E":4e9}},"sections":{"s":{"A":0.02}},"supports":[{"nodes":0,"fix":"fixed"}],
	"loads":[{"nodes":3,"fx":300000},{"elements":"all","qx":200000}]}`
	r = solve(t, bar)
	for i, want := range []float64{0, 0.0325, 0.055, 0.0675} {
		near(t, "u", r.Nodes["ux"][i], want, 1e-9)
	}
	for i, want := range []float64{1.3e6, 9e5, 5e5} {
		near(t, "N", (r.Elements.N[i][0]+r.Elements.N[i][1])/2, want, 1e-9)
	}
	near(t, "N start", r.Elements.N[0][0], 1.5e6, 1e-9)
	// mechanics_TR03 and mechanics_QU04
	r = solve(t, `{"problem":"structural","elemType":"TR03","nodes":[[0,0],[0,3],[4,0.75],[4,3],[8,1.5],[8,3]],
	"elements":[[0,3,1],[0,2,3],[2,5,3],[2,4,5]],"materials":{"m":{"E":3e10,"nu":0.2}},"sections":{"s":{"t":0.5}},
	"supports":[{"nodes":[0,1],"fix":"fixed"}],"loads":[{"nodes":5,"fy":-2e8}]}`)
	near(t, "uy4", r.Nodes["uy"][4], -0.31387, 1e-4)
	near(t, "ux5", r.Nodes["ux"][5], 0.050784, 1e-4)
	near(t, "sxx5", r.Nodes["sxx"][4], -1.6401e8, 1e-4)
	r = solve(t, `{"problem":"structural","elemType":"QU04","nodes":[[0,0],[1,0],[0,1],[1,1],[0,2],[1,2]],
	"elements":[[0,1,3,2],[2,3,5,4]],"materials":{"m":{"E":20000,"nu":0.2}},
	"supports":[{"nodes":0,"fix":"fixed"},{"nodes":1,"fix":["uy"]}],
	"loads":[{"boundary":{"y":2},"qy":-10},{"elements":"all","by":-5}]}`)
	near(t, "uy2", r.Nodes["uy"][2], -8.7336e-4, 1e-4)
	// sopy_fem gives each node the value of its Gauss point, without extrapolating.
	near(t, "syy0", r.Gauss["syy"][0][0], -17.460, 1e-4)
	near(t, "sxy0", r.Gauss["sxy"][0][0], 8.0937e-2, 1e-4)
	// thermal_BR02 and electrical_BR02
	r = solve(t, `{"problem":"thermal","elemType":"BAR02","nodes":[[0,0],[1,0],[2,0],[3,0]],"elements":[[0,1],[1,2],[2,3]],
	"materials":{"m":{"k":5}},"sections":{"s":{"A":1}},"temperatures":[{"nodes":0,"T":10},{"nodes":3,"T":30}]}`)
	near(t, "T1", r.Nodes["T"][1], 16.667, 1e-4)
	near(t, "q", *r.Elements.Q[1], -33.333, 1e-4)
	near(t, "Q0", r.Reactions["Q"]["0"], -33.333, 1e-4)
	r = solve(t, `{"problem":"electrical","elemType":"BAR02","nodes":[[0,0],[1,0],[1,1],[0,1]],"elements":[[0,1],[1,2],[2,3]],
	"materials":{"m":{"sigma":0.03}},"sections":{"s":{"A":0.0008}},"voltages":[{"nodes":0,"V":0},{"nodes":3,"V":50}]}`)
	near(t, "V2", r.Nodes["V"][2], 33.333, 1e-4)
	near(t, "I3", r.Reactions["I"]["3"], 4e-4, 1e-4)
}

func TestBar03(t *testing.T) {
	r := solve(t, `{"problem":"structural","elemType":"BAR03","nodes":[[4,0],[0,0],[2,0]],"elements":[[1,0,2]],
	"materials":{"m":{"E":1000,"alpha":1e-5}},"sections":{"s":{"A":2}},"supports":[{"nodes":1,"fix":"fixed"}],
	"loads":[{"elements":0,"qx":10},{"elements":0,"dT":50}]}`)
	near(t, "u end", r.Nodes["ux"][0], 10*16/(2*2000.0)+1e-5*50*4, 1e-9)
	near(t, "u mid", r.Nodes["ux"][2], (10*4*2-10*4/2)/2000.0+1e-5*50*2, 1e-9)
	near(t, "N", r.Elements.N[0][0], 40, 1e-9)
}

// distorted returns a mesh of 2×2 distorted cells on a unit square.
func distorted(typ string) (nodes []vec3, elems [][]int, outer []int) {
	et := elemTypes[typ]
	corner := map[[2]int]vec3{}
	for i := 0; i < 3; i++ {
		for j := 0; j < 3; j++ {
			corner[[2]int{i, j}] = vec3{float64(i) / 2, float64(j) / 2}
		}
	}
	corner[[2]int{1, 1}] = vec3{0.6, 0.45}
	index := map[[2]int64]int{}
	get := func(p vec3) int {
		key := [2]int64{int64(math.Round(p[0] * 1e9)), int64(math.Round(p[1] * 1e9))}
		if i, ok := index[key]; ok {
			return i
		}
		index[key] = len(nodes)
		if p[0] < 1e-9 || p[0] > 1-1e-9 || p[1] < 1e-9 || p[1] > 1-1e-9 {
			outer = append(outer, len(nodes))
		}
		nodes = append(nodes, p)
		return index[key]
	}
	add := func(c []vec3) {
		var el []int
		for _, p := range c {
			el = append(el, get(p))
		}
		if et.nodes > et.corners {
			for i := range c {
				el = append(el, get(c[i].add(c[(i+1)%len(c)]).scale(0.5)))
			}
		}
		if typ == "QU09" {
			el = append(el, get(c[0].add(c[1]).add(c[2]).add(c[3]).scale(0.25)))
		}
		elems = append(elems, el)
	}
	for i := 0; i < 2; i++ {
		for j := 0; j < 2; j++ {
			a, b := corner[[2]int{i, j}], corner[[2]int{i + 1, j}]
			c, d := corner[[2]int{i + 1, j + 1}], corner[[2]int{i, j + 1}]
			if et.corners == 3 {
				add([]vec3{a, b, c})
				add([]vec3{a, c, d})
			} else {
				add([]vec3{a, b, c, d})
			}
		}
	}
	return nodes, elems, outer
}

func js(v any) string { b, _ := json.Marshal(v); return string(b) }

func meshJSON(nodes []vec3, elems [][]int) string {
	xy := [][]float64{}
	for _, p := range nodes {
		xy = append(xy, []float64{p[0], p[1]})
	}
	return `"nodes":` + js(xy) + `,"elements":` + js(elems)
}

func TestPatch2D(t *testing.T) {
	for _, typ := range []string{"TR03", "TR06", "QU04", "QU08", "QU09"} {
		for _, plane := range []string{"planeStress", "planeStrain"} {
			nodes, elems, outer := distorted(typ)
			var sup []string
			field := func(p vec3) (float64, float64) {
				return 1e-3 * (1 + 2*p[0] + p[1]), 1e-3 * (p[0] - 3*p[1])
			}
			for _, n := range outer {
				u, v := field(nodes[n])
				sup = append(sup, fmt.Sprintf(`{"nodes":%d,"fix":{"ux":%g,"uy":%g}}`, n, u, v))
			}
			head := fmt.Sprintf(`{"problem":"structural","planeType":"%s","elemType":"%s",%s,
			"materials":{"m":{"E":1000,"nu":0.3,"alpha":1e-4}},"sections":{"s":{"t":0.2}}`, plane, typ, meshJSON(nodes, elems))
			r := solve(t, head+`,"supports":[`+strings.Join(sup, ",")+`]}`)
			for i, p := range nodes {
				u, v := field(p)
				near(t, typ+" ux", r.Nodes["ux"][i], u, 1e-8)
				near(t, typ+" uy", r.Nodes["uy"][i], v, 1e-8)
			}
			ex, ey, g := 2e-3, -3e-3, 2e-3
			sx := 1000 / 0.91 * (ex + 0.3*ey)
			if plane == "planeStrain" {
				sx = 1000 / (1.3 * 0.4) * (0.7*ex + 0.3*ey)
			}
			for i := range nodes {
				near(t, typ+" sxx", r.Nodes["sxx"][i], sx, 1e-8)
				near(t, typ+" sxy", r.Nodes["sxy"][i], 1000/2.6*g, 1e-8)
			}
			// Uniform traction and free expansion, with isostatic supports.
			iso := `,"supports":[{"nodes":{"near":[0,0]},"fix":"fixed"},{"nodes":{"near":[1,0]},"fix":["uy"]}],"loads":`
			r = solve(t, head+iso+`[{"boundary":{"x":1},"qx":7},{"boundary":{"x":0},"p":-35}]}`)
			for i := range nodes {
				near(t, typ+" traction", r.Nodes["sxx"][i], 35, 1e-8)
			}
			r = solve(t, head+iso+`[{"nodes":"all","dT":10}]}`)
			th := 1e-3
			if plane == "planeStrain" {
				th *= 1.3
			}
			for i, p := range nodes {
				near(t, typ+" dT ux", r.Nodes["ux"][i], th*p[0], 1e-7)
				if math.Abs(r.Nodes["sxx"][i]) > 1e-9 {
					t.Errorf("%s: stress %g in a free expansion", typ, r.Nodes["sxx"][i])
				}
				if plane == "planeStrain" {
					near(t, typ+" szz", r.Nodes["szz"][i], -1000*1e-3, 1e-7)
				}
			}
		}
		// Heat: a linear field, flux on one side and temperature on the opposite.
		nodes, elems, _ := distorted(typ)
		head := fmt.Sprintf(`{"problem":"thermal","elemType":"%s",%s,"materials":{"m":{"k":5}},"sections":{"s":{"t":0.2}},`, typ, meshJSON(nodes, elems))
		r := solve(t, head+`"temperatures":[{"nodes":{"x":0},"T":20}],"loads":[{"boundary":{"x":1},"q":10}]}`)
		for i, p := range nodes {
			near(t, typ+" T", r.Nodes["T"][i], 20+2*p[0], 1e-8)
			near(t, typ+" qx", r.Nodes["qx"][i], -10, 1e-8)
		}
		// Convection on both sides: the wall in series 1/h + L/k + 1/h.
		r = solve(t, head+`"loads":[{"boundary":{"x":0},"h":4,"Tinf":100},{"boundary":{"x":1},"h":2,"Tinf":0}]}`)
		flux := 100 / (1/4.0 + 1/5.0 + 1/2.0)
		near(t, typ+" wall", r.Nodes["qx"][0], flux, 1e-8)
	}
}

func TestFin(t *testing.T) {
	// Fin with insulated tip: T = cosh(m(L-x))/cosh(mL), m² = hP/kA.
	var nodes [][]float64
	var elems [][]int
	for i := 0; i <= 100; i++ {
		nodes = append(nodes, []float64{float64(i) / 100, 0})
		if i > 0 {
			elems = append(elems, []int{i - 1, i})
		}
	}
	r := solve(t, fmt.Sprintf(`{"problem":"thermal","elemType":"TRUSS2D","nodes":%s,"elements":%s,"materials":{"m":{"k":10}},
	"sections":{"s":{"A":0.1,"P":1}},"temperatures":[{"nodes":0,"T":100}],"loads":[{"elements":"all","h":4,"Tinf":0}]}`, js(nodes), js(elems)))
	near(t, "tip", r.Nodes["T"][100], 100/math.Cosh(2), 1e-4)
	near(t, "Q", r.Reactions["Q"]["0"], math.Sqrt(4*1*10*0.1)*100*math.Tanh(2), 1e-4)
}

func TestMixedMeshes(t *testing.T) {
	// A cantilever held by a tie: the node with only a truss has no rotation.
	r := solve(t, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[4,0],[4,3]],"elements":[[0,1],[1,2]],
	"materials":{"m":{"E":1000}},"sections":{"beam":{"A":100,"Iz":2},"tie":{"A":0.5}},
	"properties":[{"elements":0,"section":"beam"},{"elements":1,"section":"tie","elemType":"TRUSS2D"}],
	"supports":[{"nodes":0,"fix":"fixed"},{"nodes":2,"fix":"fixed"}],"loads":[{"nodes":1,"fy":-100}]}`)
	kb, kt := 3*2000/64.0, 500/3.0
	near(t, "uy", r.Nodes["uy"][1], -100/(kb+kt), 1e-9)
	near(t, "tie", r.Elements.N[1][0], 100*kt/(kb+kt), 1e-9)
	if r.Elements.Mz[1] != nil {
		t.Error("a truss has no moment")
	}
	// TR03 + QU04
	solve(t, `{"problem":"structural","elemType":"QU04","nodes":[[0,0],[1,0],[1,1],[0,1],[2,0]],"elements":[[0,1,2,3],[1,4,2]],
	"materials":{"m":{"E":1000}},"properties":[{"elements":1,"elemType":"TR03"}],
	"supports":[{"nodes":{"x":0},"fix":"fixed"}],"loads":[{"nodes":4,"fy":-1}]}`)
	// A tie in 3D, in a mesh of frames.
	r = solve(t, `{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[4,0,0],[4,0,3]],"elements":[[0,1],[1,2]],
	"materials":{"m":{"E":1000}},"sections":{"s":{"A":0.5,"Iz":2,"Iy":2,"J":1}},"properties":[{"elements":1,"elemType":"TRUSS3D"}],
	"supports":[{"nodes":[0,2],"fix":"fixed"}],"loads":[{"nodes":1,"fz":-100}]}`)
	near(t, "uz", r.Nodes["uz"][1], -100/(kb+kt), 1e-9)
}

func TestShapes(t *testing.T) {
	read := func(shape string) *Section {
		v, _ := decodeJSON([]byte(`{"shape":` + shape + `}`))
		e := &errorList{}
		s := readSection(newObject("s", v, e))
		if err := e.err(); err != nil {
			t.Fatal(err)
		}
		return s
	}
	near(t, "J square", read(`{"rect":[1,1]}`).J, 0.140577, 1e-4)
	near(t, "J 2:1", read(`{"rect":[1,2]}`).J, 0.228682*2, 1e-4)
	near(t, "Iz", read(`{"rect":[0.2,0.5]}`).Iz, 0.2*0.125/12, 1e-9)
	near(t, "tube", read(`{"tube":[2,0.5]}`).Iz, math.Pi*(16-1)/64, 1e-9)
}

func TestValidation(t *testing.T) {
	for name, c := range map[string]struct{ model, path string }{
		"unknown key":   {beam(simple, `[]`, `,"suports":[]`), "suports"},
		"empty":         {beam(`[{"nodes":{"x":9},"fix":"fixed"}]`, `[]`, ""), "supports[0].nodes"},
		"bad node":      {beam(simple, `[{"nodes":7,"fy":1}]`, ""), "loads[0].nodes"},
		"bad dof":       {beam(`[{"nodes":0,"fix":["uz"]}]`, `[]`, ""), "supports[0].fix"},
		"no span":       {beam(simple, `[{"elements":0,"at":1,"fy":1}]`, ""), "loads[0].at"},
		"function":      {beam(simple, `[{"nodes":1,"fy":1,"function":"f"}]`, ""), "loads[0].function"},
		"cyclic set":    {beam(`[{"nodes":"a","fix":"fixed"}]`, `[]`, `,"sets":{"a":"b","b":"a"}`), "supports[0].nodes"},
		"bad set":       {beam(`[{"nodes":"left","fix":"fixed"}]`, `[]`, ""), "supports[0].nodes"},
		"type family":   {beam(simple, `[]`, `,"properties":[{"elements":0,"elemType":"TR03"}]`), "properties[0].elemType"},
		"zero length":   {strings.Replace(beam(simple, `[]`, ""), "[4,0]", "[0,0]", 1), "elements[0]"},
		"json":          {`{"problem":`, "model"},
		"not an object": {`[1]`, "model"},
		"null":          {`null`, "model"},
		"clockwise": {`{"problem":"structural","elemType":"TR03","nodes":[[0,0],[0,1],[1,0]],"elements":[[0,1,2]],
			"materials":{"m":{"E":1}}}`, "elements[0]"},
		"truss load": {`{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[1,0]],"elements":[[0,1]],
			"materials":{"m":{"E":1}},"sections":{"s":{"A":1}},"loads":[{"elements":0,"at":0.5,"fy":1}]}`, "loads[0].elements"},
		"loose node": {`{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[1,0],[2,2]],"elements":[[0,1]],
			"materials":{"m":{"E":1}},"sections":{"s":{"A":1}}}`, "nodes[2]"},
		"short element": {`{"problem":"structural","elemType":"TR03","nodes":[[0,0],[1,0],[0,1]],"elements":[[0,1]],
			"materials":{"m":{"E":1}}}`, "elements[0]"},
		"empty element": {`{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0]],"elements":[[]],"materials":{"m":{"E":1}}}`, "elements[0]"},
	} {
		_, err := ParseJSON([]byte(c.model))
		var v *ValidationError
		if !errors.As(err, &v) {
			t.Errorf("%s: no validation error (%v)", name, err)
			continue
		}
		found := false
		for _, f := range v.Errors {
			found = found || f.Path == c.path
		}
		if !found {
			t.Errorf("%s: no error at %s: %v", name, c.path, err)
		}
	}
}

func TestSolveErrors(t *testing.T) {
	for name, m := range map[string]string{
		"free beam":  beam(`[{"nodes":0,"fix":"pinned"}]`, `[{"nodes":1,"fy":1}]`, ""),
		"no support": beam(`[]`, `[]`, ""),
		"mechanism": `{"problem":"structural","elemType":"TRUSS2D","nodes":[[0,0],[1,0],[1,1],[0,1]],"elements":[[0,1],[1,2],[2,3],[3,0]],
			"materials":{"m":{"E":1}},"sections":{"s":{"A":1}},"supports":[{"nodes":[0,1],"fix":"pinned"}]}`,
		"no temperature": `{"problem":"thermal","elemType":"BAR02","nodes":[[0,0],[1,0]],"elements":[[0,1]],
			"materials":{"m":{"k":5}},"sections":{"s":{"A":1}}}`,
	} {
		_, err := SolveJSON(context.Background(), []byte(m), Options{})
		var s *SolveError
		if !errors.As(err, &s) {
			t.Errorf("%s: got %v", name, err)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := SolveJSON(ctx, []byte(beam(simple, `[]`, "")), Options{}); err == nil {
		t.Error("a cancelled call must fail")
	}
	if _, err := SolveJSON(context.Background(), []byte(plate(200)), Options{MaxMemoryMB: 1}); err == nil {
		t.Error("a model over the memory limit must fail")
	}
}

// A long chain is badly conditioned but must be solved.
func TestLongChain(t *testing.T) {
	r := solve(t, beam(clamped, `[{"nodes":1,"fy":-1}]`, `,"analysis":{"frameDivisions":200}`))
	near(t, "uy", r.Nodes["uy"][1], -64/6000.0, 1e-5)
}

func plate(n int) string {
	var nodes []vec3
	var elems [][]int
	for j := 0; j <= n; j++ {
		for i := 0; i <= n; i++ {
			nodes = append(nodes, vec3{float64(i), float64(j)})
			if i < n && j < n {
				k := j*(n+1) + i
				elems = append(elems, []int{k, k + 1, k + n + 2, k + n + 1})
			}
		}
	}
	return `{"problem":"structural","elemType":"QU04",` + meshJSON(nodes, elems) + `,"materials":{"m":{"E":1000}},
	"supports":[{"nodes":{"x":0},"fix":"fixed"}],"loads":[{"boundary":{"y":0},"qy":-1}]}`
}

func BenchmarkPlate100(b *testing.B) {
	m := []byte(plate(100))
	for b.Loop() {
		if _, err := SolveJSON(context.Background(), m, Options{}); err != nil {
			b.Fatal(err)
		}
	}
}
