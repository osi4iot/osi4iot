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
	for _, c := range []struct{ mats, sec, want string }{
		{cfrp, `{"t":0.01}`, "one isotropic material"},
		{`"m":{"E":1e9,"fy":1e6}`, `{"layers":[{"material":"m","t":0.01},{"material":"m","t":0.01}]}`, "one isotropic material"},
		{`"m":{"E":1e9}`, `{"t":0.01}`, "needs fy"},
	} {
		_, err := ParseJSON([]byte(fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{%s},
			"sections":{"s":%s},"properties":[{"elements":"all","plasticity":true}],"supports":[{"nodes":"all","fix":"fixed"}],"loads":[]}`, nodes, elems, c.mats, c.sec)))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
}
