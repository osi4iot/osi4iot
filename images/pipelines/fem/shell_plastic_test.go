package fem

import (
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"strings"
	"testing"
)

// stripGrid is an L × b strip of SHELL3D in z = 0, nx × ny cells; node (i, j) is j·(nx+1) + i.
func stripGrid(nx, ny int, L, b float64) (nodes, elems string) {
	var ns [][]float64
	var es [][]int
	for j := 0; j <= ny; j++ {
		for i := 0; i <= nx; i++ {
			ns = append(ns, []float64{L * float64(i) / float64(nx), b * float64(j) / float64(ny), 0})
		}
	}
	for j := range ny {
		for i := range nx {
			p := j*(nx+1) + i
			if (i+j)%2 == 0 {
				es = append(es, []int{p, p + 1, p + nx + 2}, []int{p, p + nx + 2, p + nx + 1})
			} else {
				es = append(es, []int{p, p + 1, p + nx + 1}, []int{p + 1, p + nx + 2, p + nx + 1})
			}
		}
	}
	x, _ := json.Marshal(ns)
	y, _ := json.Marshal(es)
	return string(x), string(y)
}

// shellModel is a model of a distorted pair of shells, for the element alone.
func shellJ2Model(t *testing.T, extra string) *Model {
	t.Helper()
	m, err := ParseJSON([]byte(`{"problem":"structural","elemType":"SHELL3D","nodes":[[0,0,0],[0.9,0.1,0.05],[0.2,0.8,-0.03],[1.1,1,0.1]],
		"elements":[[0,1,2],[1,3,2]],"materials":{"m":{"E":2e11,"nu":0.3,"alpha":1.2e-5}},"sections":{"s":{"t":0.02}},
		"properties":[{"elements":"all","plasticity":{"fy":250e6,"hardening":1e9,"kinematic":0.5}}],
		"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"elements":"all","dT":30,"dTz":20}],"analysis":{"type":"static"` + extra + `}}`))
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// Elastic, the layered shell is the shell: its tangent is the stiffness of the OPT membrane and the DKT (DKMT) plate,
// and its forces under the change of temperature those of its thermal loads.
func TestShellJ2Elastic(t *testing.T) {
	for _, extra := range []string{"", `,"shearDeformation":true`} {
		m := shellJ2Model(t, extra)
		el := m.elems[0]
		k, _, fth := m.shellMatrices(el)
		e := m.newShellJ2(el)
		kt := make([]float64, 18*18)
		f := e.evalLocal(make([]float64, 18), 1, kt)
		big := 0.0
		for i := range 18 {
			for j := range 18 {
				big = math.Max(big, math.Abs(k[i][j]))
			}
		}
		for i := range 18 {
			for j := range 18 {
				if math.Abs(kt[i*18+j]-k[i][j]) > 1e-9*big {
					t.Fatalf("%s K[%d][%d] = %g, want %g", extra, i, j, kt[i*18+j], k[i][j])
				}
			}
			// with no displacement the forces are those that hold the thermal strain: −f_th
			if math.Abs(f[i]+fth[i]) > 1e-9*(math.Abs(fth[i])+big*1e-9) {
				t.Errorf("%s f[%d] = %g, want %g", extra, i, f[i], -fth[i])
			}
		}
	}
}

// The tangent of the yielding shell is the derivative of its forces.
func TestShellJ2Tangent(t *testing.T) {
	m := shellJ2Model(t, "")
	e := m.newShellJ2(m.elems[0])
	rng := rand.New(rand.NewPCG(3, 7))
	u := make([]float64, 18)
	for i := range u {
		u[i] = 0.01 * (rng.Float64() - 0.5)
		if i%6 > 2 {
			u[i] *= 3
		}
	}
	k := make([]float64, 18*18)
	e.evalLocal(u, 1, k)
	yielded := 0
	for p := range 3 {
		for q := range 7 {
			if e.yielded[p][q] {
				yielded++
			}
		}
	}
	if yielded < 5 {
		t.Fatalf("only %d points yield", yielded)
	}
	for j := range 18 {
		h := 1e-7
		up, um := append([]float64(nil), u...), append([]float64(nil), u...)
		up[j] += h
		um[j] -= h
		fp, fm := e.evalLocal(up, 1, nil), e.evalLocal(um, 1, nil)
		for i := range 18 {
			d := (fp[i] - fm[i]) / (2 * h)
			if math.Abs(d-k[i*18+j]) > 1e-5*math.Abs(k[i*18+i])+1e-4*math.Abs(d) {
				t.Errorf("K[%d][%d] = %g, differences %g", i, j, k[i*18+j], d)
			}
		}
	}
}

// A cantilever strip held in plane strain (εy = κy = 0) collapses at the plastic moment of plane strain at its root,
// 2/√3·fy·t²/4 per width, times the 0.96 that the seven points through the thickness take of it; geometry nonlinear
// its root carries the same moment (the load grows as the arm shortens); the strip free across its width lies between
// the beam's Mp and that (its clamped root restrains the plastic Poisson's effect); a strip in tension yields at fy·t;
// an elastic one is as without plasticity.
func TestShellJ2Collapse(t *testing.T) {
	const L, b, h, fy, q = 1.0, 0.2, 0.05, 250e6, 1e4
	nodes, elems := stripGrid(16, 2, L, b)
	model := func(plasticity, supports, analysis string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,
			"materials":{"m":{"E":2e11,"nu":0}},"sections":{"s":{"t":%g}},"properties":[{"elements":"all","plasticity":%s}],
			"supports":[%s{"nodes":{"x":0},"fix":"fixed"}],"loads":[{"boundary":{"x":%g},"qz":%g}],"analysis":%s}`,
			nodes, elems, h, plasticity, supports, L, -q, analysis)
	}
	plastic := fmt.Sprintf(`{"fy":%g}`, fy)
	plane := `{"nodes":"all","fix":["uy","rx"]},`
	mp := fy * b * h * h / 4
	lobatto := 0.0
	for _, p := range lobatto7 {
		lobatto += p[1] * math.Abs(p[0])
	}
	limit := lobatto * 2 / math.Sqrt(3) * mp // 1.108·Mp
	r := solve(t, model(plastic, plane, `{"type":"static","collapse":true}`))
	ratio := r.Plastic.Peak * q * b * L / limit
	if ratio < 1 || ratio > 1.04 || !r.Plastic.Mechanism {
		t.Errorf("plane strain: collapse at %.4f of the limit; %+v %v", ratio, *r.Plastic, r.Warnings)
	}
	if r.Summary.Max["plasticStrain"].Value <= 0 || r.Plastic.YieldedPoints == 0 {
		t.Errorf("no plastic strain")
	}
	nl := solve(t, model(plastic, plane, `{"type":"static","collapse":true,"geometry":"nonlinear","control":"arcLength"}`))
	root := 0.0
	for _, v := range nl.Reactions["my"] {
		root -= v
	}
	if root < limit || root > 1.04*limit {
		t.Errorf("geometry nonlinear: the root carries %.4f of the limit", root/limit)
	}
	free := solve(t, model(plastic, "", `{"type":"static","collapse":true}`))
	if f := free.Plastic.Peak * q * b * L / mp; f < lobatto || f > 1.04*limit/mp {
		t.Errorf("free across: collapse at %.4f of Mp", f)
	}
	// elastic: as without plasticity
	el := solve(t, model(`{"fy":1e12}`, "", `{"type":"static"}`))
	plain := solve(t, strings.Replace(model(`true`, "", `{"type":"static"}`), `,"properties":[{"elements":"all","plasticity":true}]`, "", 1))
	tip := 16
	near(t, "elastic", el.Nodes["uz"][tip], plain.Nodes["uz"][tip], 1e-6)
	near(t, "elastic Mx", el.Shells.Mx[0][3], plain.Shells.Mx[0][3], 1e-5)
	// tension: the drilling rotations held (a uniform stress, §4.4)
	tension := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,
		"materials":{"m":{"E":2e11,"nu":0.3}},"sections":{"s":{"t":%g}},"properties":[{"elements":"all","plasticity":{"fy":%g}}],
		"supports":[{"nodes":"all","fix":["uz","rx","ry","rz"]},{"nodes":0,"fix":["uy"]},{"nodes":{"x":0},"fix":["ux"]}],
		"loads":[{"boundary":{"x":%g},"qx":%g}],"analysis":{"type":"static","collapse":true}}`, nodes, elems, h, fy, L, 1e6))
	near(t, "tension", tension.Plastic.Peak*1e6, fy*h, 0.01)
	// the stresses of the faces are those of the points: at the root, fy on top and bottom
	if s := tension.Shells.Top.Sxx[0][3]; math.Abs(s-fy) > 0.02*fy {
		t.Errorf("σxx top %g", s)
	}
	// the viewer shows the plastic strain of the shells
	mv, err := ParseJSON([]byte(model(plastic, plane, `{"type":"static","collapse":true}`)))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(t.Context(), mv, Options{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, v := range x.Results.MeshResults {
		if _, ok := v.ResultFields["Plastic_Strain"]; ok {
			found = true
		}
	}
	if !found {
		t.Error("the viewer has no Plastic_Strain")
	}
}

func TestShellJ2Errors(t *testing.T) {
	nodes, elems := plateGrid(1, 1, 1)
	for _, c := range []struct{ mats, sec, plast, want string }{
		{`"m":{"E":1e9}`, `{"t":0.01}`, `true`, "needs fy"},
		{`"m":{"E":1e9,"fy":1e6},"n":{"E":1e9}`, `{"layers":[{"material":"m","t":0.01},{"material":"n","t":0.01}]}`, `true`, "material of layer 1"},
		{cfrp, `{"t":0.01}`, `{"fy":1e9,"kinematic":0.5,"hardening":1e9}`, "no kinematic"},
		{`"m":{"E":1e9,"fy2":1e6}`, `{"t":0.01}`, `true`, "fy2"},
	} {
		_, err := ParseJSON([]byte(fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{%s},
			"sections":{"s":%s},"properties":[{"elements":"all","plasticity":%s}],"supports":[{"nodes":"all","fix":"fixed"}],"loads":[]}`, nodes, elems, c.mats, c.sec, c.plast)))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
}

// layeredJ2Model is a pair of distorted shells of an unsymmetric laminate of carbon fibre and steel, thick.
func layeredJ2Model(t *testing.T) *Model {
	t.Helper()
	m, err := ParseJSON([]byte(`{"problem":"structural","elemType":"SHELL3D","nodes":[[0,0,0],[0.9,0.1,0.05],[0.2,0.8,-0.03],[1.1,1,0.1]],
		"elements":[[0,1,2],[1,3,2]],"materials":{` + cfrp + `,"st":{"E":2e11,"nu":0.3,"alpha":1.2e-5,"fy":250e6}},
		"sections":{"s":{"layers":[{"material":"cfrp","t":0.004,"angle":30},{"material":"st","t":0.006},{"material":"cfrp","t":0.003,"angle":-60}]}},
		"properties":[{"elements":"all","plasticity":{"fy":600e6,"hardening":1e9}}],
		"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"elements":"all","dT":30,"dTz":20}],"analysis":{"type":"static","shearDeformation":true}}`))
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// Elastic, a layered, orthotropic, unsymmetric and thick shell integrated through its plies is the shell of its
// laminate: tangent and thermal forces; yielding (Hill in the fibre plies, von Mises with the transverse shears in the
// steel one), its tangent is the derivative of its forces.
func TestShellJ2Layered(t *testing.T) {
	m := layeredJ2Model(t)
	el := m.elems[0]
	k, _, fth := m.shellMatrices(el)
	e := m.newShellJ2(el)
	kt := make([]float64, 18*18)
	f := e.evalLocal(make([]float64, 18), 1, kt)
	big := 0.0
	for i := range 18 {
		for j := range 18 {
			big = math.Max(big, math.Abs(k[i][j]))
		}
	}
	for i := range 18 {
		for j := range 18 {
			if math.Abs(kt[i*18+j]-k[i][j]) > 1e-9*big {
				t.Fatalf("K[%d][%d] = %g, want %g", i, j, kt[i*18+j], k[i][j])
			}
		}
		if math.Abs(f[i]+fth[i]) > 1e-9*math.Abs(fth[i])+1e-12*big {
			t.Errorf("f[%d] = %g, want %g", i, f[i], -fth[i])
		}
	}
	rng := rand.New(rand.NewPCG(5, 11))
	u := make([]float64, 18)
	for i := range u {
		u[i] = 0.02 * (rng.Float64() - 0.5)
		if i%6 > 2 {
			u[i] *= 2
		}
	}
	kk := make([]float64, 18*18)
	e.evalLocal(u, 1, kk)
	plies := map[int]bool{}
	for p := range 3 {
		for q, y := range e.yielded[p] {
			if y {
				plies[e.pts[q].ply] = true
			}
		}
	}
	if len(plies) < 3 {
		t.Fatalf("the plies that yield: %v", plies)
	}
	for j := range 18 {
		h := 1e-8
		up, um := append([]float64(nil), u...), append([]float64(nil), u...)
		up[j] += h
		um[j] -= h
		fp, fm := e.evalLocal(up, 1, nil), e.evalLocal(um, 1, nil)
		for i := range 18 {
			d := (fp[i] - fm[i]) / (2 * h)
			if math.Abs(d-kk[i*18+j]) > 1e-5*math.Abs(kk[i*18+i])+1e-4*math.Abs(d) {
				t.Errorf("K[%d][%d] = %g, differences %g", i, j, kk[i*18+j], d)
			}
		}
	}
}

// The laws of a point: von Mises yields in a transverse shear at fy/√3; Hill along 1 at X, along 2 at Y, in shear (in
// the plane and across it) at S, and a ply turned 45° pulled along x where σᵀ·p·σ = X².
func TestShellPointLaws(t *testing.T) {
	const fy = 250e6
	iso := shellJ2Iso{&j2Law{K: 2e11 / (3 * 0.4), G: 2e11 / 2.6, fy: fy}}
	yieldAt := func(law shellPointLaw, dir [5]float64) float64 {
		// the stress along dir when it first yields, by bisection on the strain
		lo, hi := 0.0, 0.1
		for range 80 {
			mid := (lo + hi) / 2
			var e [5]float64
			for i := range 5 {
				e[i] = mid * dir[i]
			}
			if _, _, _, y := law.point(e, [3]float64{}, j2State{}); y {
				hi = mid
			} else {
				lo = mid
			}
		}
		var e [5]float64
		for i := range 5 {
			e[i] = lo * dir[i]
		}
		s, _, _, _ := law.point(e, [3]float64{}, j2State{})
		n := 0.0
		for i := range 5 {
			n += s[i] * dir[i]
		}
		return n / math.Sqrt(dir[0]*dir[0]+dir[1]*dir[1]+dir[2]*dir[2]+dir[3]*dir[3]+dir[4]*dir[4])
	}
	near(t, "von Mises τxz", yieldAt(iso, [5]float64{0, 0, 0, 1, 0}), fy/math.Sqrt(3), 1e-6)
	near(t, "von Mises τyz", yieldAt(iso, [5]float64{0, 0, 0, 0, 1}), fy/math.Sqrt(3), 1e-6)
	mat := &Material{E: 140e9, E2: 10e9, Nu: 0.3, G: 5e9, G13: 5e9, G23: 3.5e9, Fy2: 60e6, Fs12: 40e6}
	const X = 1000e6
	hill := func(angle float64) *shellHill { return newHill(&ply{mat: mat, angle: angle}, X, 0) }
	// along a material axis the strain is not only along it (Poisson's): give the stress's direction through C⁻¹
	stressDir := func(w *shellHill, s [5]float64) (e [5]float64) {
		ci := invert5(w.c)
		for i := range 5 {
			for j := range 5 {
				e[i] += ci[i][j] * s[j]
			}
		}
		return e
	}
	along := func(w *shellHill, s [5]float64) float64 {
		e := stressDir(w, s)
		lo, hi := 0.0, 1e10
		for range 80 {
			mid := (lo + hi) / 2
			var x [5]float64
			for i := range 5 {
				x[i] = mid * e[i]
			}
			if _, _, _, y := w.point(x, [3]float64{}, j2State{}); y {
				hi = mid
			} else {
				lo = mid
			}
		}
		var x [5]float64
		for i := range 5 {
			x[i] = lo * e[i]
		}
		r, _, _, _ := w.point(x, [3]float64{}, j2State{})
		return math.Sqrt(r[0]*r[0] + r[1]*r[1] + r[2]*r[2] + r[3]*r[3] + r[4]*r[4])
	}
	h0 := hill(0)
	near(t, "Hill X", along(h0, [5]float64{1, 0, 0, 0, 0}), X, 1e-6)
	near(t, "Hill Y", along(h0, [5]float64{0, 1, 0, 0, 0}), 60e6, 1e-6)
	near(t, "Hill S12", along(h0, [5]float64{0, 0, 1, 0, 0}), 40e6, 1e-6)
	near(t, "Hill S13", along(h0, [5]float64{0, 0, 0, 1, 0}), 40e6, 1e-6)
	// turned 45°: σx gives σ1 = σ2 = τ12 = σx/2 (τ12 = −σx/2): σx²/4·(1 − 1 + (X/Y)² + (X/S)²) = X²
	want := 2 * X / math.Sqrt((X/60e6)*(X/60e6)+(X/40e6)*(X/40e6))
	near(t, "Hill at 45°", along(hill(45), [5]float64{1, 0, 0, 0, 0}), want, 1e-6)
	// once yielded, the state stays on the surface with hardening
	w := newHill(&ply{mat: mat}, X, 2e9)
	e := stressDir(w, [5]float64{0, 3 * 60e6, 0, 0, 0})
	s, _, st, y := w.point(e, [3]float64{}, j2State{})
	if !y || st.alpha <= 0 {
		t.Fatal("no yield")
	}
	phi := 0.0
	for i := range 5 {
		for j := range 5 {
			phi += s[i] * w.p[i][j] * s[j]
		}
	}
	near(t, "on the surface", math.Sqrt(phi), X+2e9*st.alpha, 1e-9)
}

// A plate of four layers, steel outside and aluminium inside, symmetric, held in plane strain and clamped, collapses
// at the plastic moment of plane strain of its layers, 2/√3·Σ fyₖ·∫|z| dz (the points of each layer take it exactly:
// no layer crosses the middle).
func TestShellJ2LayeredCollapse(t *testing.T) {
	const L, b, q = 1.0, 0.2, 1e4
	nodes, elems := stripGrid(16, 2, L, b)
	r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,
		"materials":{"st":{"E":2e11,"nu":0,"fy":355e6},"al":{"E":7e10,"nu":0,"fy":150e6}},
		"sections":{"s":{"layers":[{"material":"st","t":0.01},{"material":"al","t":0.02},{"material":"al","t":0.02},{"material":"st","t":0.01}]}},
		"properties":[{"elements":"all","plasticity":true}],
		"supports":[{"nodes":"all","fix":["uy","rx"]},{"nodes":{"x":0},"fix":"fixed"}],"loads":[{"boundary":{"x":%g},"qz":%g}],
		"analysis":{"type":"static","collapse":true}}`, nodes, elems, L, -q))
	// ∫|z| over a layer from a to b (a, b ≥ 0) is (b² − a²)/2, both halves
	mp := 2 * (355e6*(0.03*0.03-0.02*0.02)/2 + 150e6*(0.02*0.02)/2) * 2 / math.Sqrt(3) * b
	ratio := r.Plastic.Peak * q * b * L / mp
	if ratio < 1 || ratio > 1.04 || !r.Plastic.Mechanism {
		t.Errorf("collapse at %.4f of the plastic moment; %+v %v", ratio, *r.Plastic, r.Warnings)
	}
	if r.Shells.Plies == nil || len(r.Shells.Plies[0]) != 4 {
		t.Fatal("no plies")
	}
	// at the root the outer steel is at its yield (plane strain: σx = 2/√3·fy with σy = σx/2)
	if s := r.Shells.Plies[0][3].Top[0]; math.Abs(s-355e6*2/math.Sqrt(3)) > 0.05*355e6 {
		t.Errorf("σ1 of the top steel at the root: %g; %+v %v", s, r.Shells.Plies[0], r.Shells.Top.Sxx[0])
	}
}
