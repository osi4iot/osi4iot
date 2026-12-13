package fem

import (
	"fmt"
	"math"
	"strings"
	"testing"
)

// the consistent tangent of the law is its derivative, in 3D, plane strain and plane stress
func TestJ2Tangent(t *testing.T) {
	l := &j2Law{K: 2e11 / (3 * 0.4), G: 2e11 / 2.6, fy: 250e6, H: 1e9, Hk: 5e8}
	st := j2State{ep: [6]float64{1e-4, -5e-5, -5e-5, 2e-5, 0, 1e-5}, alpha: 1e-4, beta: [6]float64{1e6, -5e5, -5e5, 2e5, 0, 0}}
	eps := [6]float64{3e-3, -1e-3, -0.5e-3, 1.5e-3, 0.4e-3, -0.7e-3}
	_, c, _, yielded := l.radial(eps, st)
	if !yielded {
		t.Fatal("the point does not yield")
	}
	for j := range 6 {
		h := 1e-9
		ep, em := eps, eps
		ep[j] += h
		em[j] -= h
		sp, _, _, _ := l.radial(ep, st)
		sm, _, _, _ := l.radial(em, st)
		for i := range 6 {
			near(t, fmt.Sprintf("C[%d][%d]", i, j), c[i][j], (sp[i]-sm[i])/(2*h), 1e-5*(1+2e11/math.Abs(c[i][j]+1)))
		}
	}
	for _, ps := range []bool{true, false} {
		e2 := [3]float64{3e-3, -1e-3, 1.5e-3}
		_, c2, _, _, y := l.plane(e2, 0, ps, st)
		if !y {
			t.Fatal("the plane point does not yield")
		}
		for j := range 3 {
			h := 1e-9
			ep, em := e2, e2
			ep[j] += h
			em[j] -= h
			sp, _, _, _, _ := l.plane(ep, 0, ps, st)
			sm, _, _, _, _ := l.plane(em, 0, ps, st)
			for i := range 3 {
				d := (sp[i] - sm[i]) / (2 * h)
				if math.Abs(c2[i][j]-d) > 1e-5*2e11 {
					t.Errorf("plane strain %v: C[%d][%d] = %g, by differences %g", ps, i, j, c2[i][j], d)
				}
			}
		}
	}
}

// a strip pulled past its yield: σ = 1.2·fy, the plastic strain 0.2·fy/H, the lateral one half of it (no change of
// volume), in plane stress, plane strain (its σzz) and in TETRA4, with geometry linear and nonlinear
const j2Strip = `{"problem":"structural","planeType":"%s","mesh":{"rect":{"lx":1,"ly":0.1,"nx":4,"ny":1,"elemType":"%s"}},
	"materials":{"m":{"E":2e11,"nu":0.3}},"sections":{"s":{"t":0.01}},
	"properties":[{"elements":"all","plasticity":{"fy":250e6,"hardening":2e9%s}}],
	"supports":[{"nodes":"left","fix":["ux"]},{"nodes":0,"fix":["uy"]}],
	"loads":[{"boundary":"right","qx":3e6}],"analysis":{"type":"static"%s}}`

func TestJ2Strip(t *testing.T) {
	E, nu, fy, H := 2e11, 0.3, 250e6, 2e9
	for _, typ := range []string{"QU04", "TR03", "QU08"} {
		for _, geo := range []string{"", `,"geometry":"nonlinear"`} {
			r := solve(t, fmt.Sprintf(j2Strip, "planeStress", typ, "", geo))
			sig, ep, tol := 1.2*fy, 0.2*fy/H, 1e-6
			strain := sig/E + ep
			if geo != "" {
				// the law on the logarithmic strain and its stress T = P·λ/A: ln λ = T/E + εₚ
				st := 1.0
				for range 100 {
					T := sig * st
					ep = (T - fy) / H
					st = math.Exp(T/E + ep)
				}
				strain, sig, tol = st-1, sig*st, 1e-4
			}
			ux := 0.0
			for _, v := range r.Nodes["ux"] {
				ux = math.Max(ux, v)
			}
			near(t, typ+geo+" ux", ux, strain, tol)
			uy := 0.0
			for _, v := range r.Nodes["uy"] {
				uy = math.Min(uy, v)
			}
			if geo == "" {
				near(t, typ+" uy", -uy, 0.1*(nu*sig/E+ep/2), tol)
			}
			near(t, typ+geo+" plastic strain", r.Plastic.MaxPlasticStrain, ep, tol)
			if r.Plastic.YieldingPoints != r.Plastic.Points || r.Plastic.Mechanism || !r.Convergence.Converged {
				t.Errorf("%s%s: %+v %v", typ, geo, *r.Plastic, r.Warnings)
			}
			if geo == "" {
				near(t, typ+" sxx", r.Gauss["sxx"][0][0], sig, 1e-6)
			}
		}
	}
	// perfectly plastic: the strip carries fy·A and no more (1.2 times it collapses at 1/1.2)
	r := solve(t, fmt.Sprintf(strings.Replace(j2Strip, `,"hardening":2e9`, "", 1), "planeStress", "QU04", "", ""))
	near(t, "perfectly plastic collapse", r.Plastic.Peak, 1/1.2, 2e-3)
	if !r.Plastic.Mechanism {
		t.Errorf("no collapse: %+v", *r.Plastic)
	}
	// kinematic hardening gives the same in a monotonic pull
	r = solve(t, fmt.Sprintf(j2Strip, "planeStress", "QU04", `,"kinematic":1`, ""))
	near(t, "kinematic", r.Plastic.MaxPlasticStrain, 0.2*fy/H, 1e-6)
}

// tetraBar is a bar of TETRA4 along x, n cubes of side a, each in six tetrahedra (Kuhn's)
func tetraBar(n int, a float64) (nodes []vec3, elems [][]int) {
	id := func(i, j, k int) int { return 4*i + 2*j + k }
	for i := 0; i <= n; i++ {
		for j := range 2 {
			for k := range 2 {
				nodes = append(nodes, vec3{float64(i) * a, float64(j) * a, float64(k) * a})
			}
		}
	}
	for i := range n {
		at := func(b [3]int) int { return id(i+b[0], b[1], b[2]) }
		for _, p := range [][3]int{{0, 1, 2}, {0, 2, 1}, {1, 0, 2}, {1, 2, 0}, {2, 0, 1}, {2, 1, 0}} {
			var b [3]int
			tet := []int{at(b)}
			for _, ax := range p {
				b[ax] = 1
				tet = append(tet, at(b))
			}
			x := func(i int) vec3 { return nodes[tet[i]].sub(nodes[tet[0]]) }
			if x(1).cross(x(2)).dot(x(3)) < 0 { // positive volume
				tet[1], tet[2] = tet[2], tet[1]
			}
			elems = append(elems, tet)
		}
	}
	return nodes, elems
}

func TestJ2Tetra(t *testing.T) {
	E, nu, fy, H := 2e11, 0.3, 250e6, 2e9
	nodes, elems := tetraBar(4, 0.1)
	for _, geo := range []string{"", `,"geometry":"nonlinear"`} {
		r := solve(t, `{"problem":"structural","elemType":"TETRA4","nodes":`+js(nodes)+`,"elements":`+js(elems)+`,
			"materials":{"m":{"E":2e11,"nu":0.3}},"properties":[{"elements":"all","plasticity":{"fy":250e6,"hardening":2e9}}],
			"supports":[{"nodes":{"x":0},"fix":["ux"]},{"nodes":0,"fix":["uy","uz"]},{"nodes":2,"fix":["uz"]},{"nodes":1,"fix":["uy"]}],
			"loads":[{"boundary":{"x":0.4},"qx":300e6}],"analysis":{"type":"static"`+geo+`}}`)
		sig, ep := 1.2*fy, 0.2*fy/H
		ux := 0.0
		for _, v := range r.Nodes["ux"] {
			ux = math.Max(ux, v)
		}
		if geo == "" {
			near(t, "TETRA4 ux", ux, 0.4*(sig/E+ep), 1e-6)
			near(t, "TETRA4 uy", r.Nodes["uy"][len(nodes)-2], -0.1*(nu*sig/E+ep/2), 1e-6)
			near(t, "TETRA4 sxx", r.Gauss["sxx"][0][0], sig, 1e-6)
		} else {
			st := 1.0
			for range 100 {
				st = math.Exp(sig*st/E + (sig*st-fy)/H)
			}
			near(t, "TETRA4 nonlinear ux", ux, 0.4*(st-1), 1e-4)
		}
		near(t, "TETRA4 points", float64(r.Plastic.YieldingPoints), float64(len(elems)), 0)
	}
}

// a cantilever of the 2D continuum, perfectly plastic: it collapses near fy·t·h²/(4L) (a little lower: the shear)
func TestJ2Cantilever(t *testing.T) {
	for _, c := range []struct {
		typ, plane string
		nx, ny     int
		over       float64
	}{{"QU08", "planeStress", 20, 4, 1.03}, {"QU04", "planeStress", 40, 8, 1.08}, {"QU08", "planeStrain", 20, 4, 1.04}} {
		r := solve(t, fmt.Sprintf(`{"problem":"structural","planeType":"%s","mesh":{"rect":{"lx":1,"ly":0.1,"nx":%d,"ny":%d,"elemType":"%s"}},
			"materials":{"m":{"E":2e11,"nu":0.3}},"sections":{"s":{"t":0.01}},
			"properties":[{"elements":"all","plasticity":{"fy":250e6}}],
			"supports":[{"nodes":"left","fix":["ux"]},{"nodes":{"near":[0,0.05]},"fix":["uy"]}],
			"loads":[{"boundary":"right","qy":-5e4}],"analysis":{"type":"static","collapse":true}}`, c.plane, c.nx, c.ny, c.typ))
		mp := 250e6 * 0.01 * 0.01 / 4
		if c.plane == "planeStrain" {
			mp *= 2 / math.Sqrt(3) // the von Mises plane strain limit, 2/√3·fy
		}
		ratio := r.Plastic.Peak * 5e4 * 0.1 * 1 / mp
		// the elements overestimate it a little (the full plastic section is reached at the points nearest the root)
		if ratio < 0.97 || ratio > c.over || !r.Plastic.Mechanism {
			t.Errorf("%s %s: collapse at %.4f of the plastic moment; %+v %v", c.typ, c.plane, ratio, *r.Plastic, r.Warnings)
		}
		if r.Summary.Max["plasticStrain"].Value <= 0 || r.Plastic.YieldedPoints == 0 {
			t.Errorf("no plastic strain: %+v", r.Summary.Max["plasticStrain"])
		}
	}
}

func TestJ2Errors(t *testing.T) {
	strip := fmt.Sprintf(j2Strip, "planeStress", "QU04", "", "")
	for _, c := range []struct{ model, want string }{
		{strings.Replace(strip, `"fy":250e6,`, "", 1), "needs fy"},
		{strings.Replace(strip, `"hardening":2e9`, `"hardening":2e9,"kinematic":2`, 1), "from 0 to 1"},
		{strings.Replace(strip, `"hardening":2e9`, `"hardening":-1`, 1), "negative"},
		{strings.Replace(strip, `"hardening":2e9`, `"hardening":2e9,"x":1`, 1), "x"},
		{strings.Replace(fill(plasticBeam, "", ""), `"plasticHinges":{"at":[0,0.5,1],"Mp":100}`, `"plasticity":true`, 1), "2D and 3D continuum"},
	} {
		_, err := SolveJSON(t.Context(), []byte(c.model), Options{})
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
	// with the material's fy (S275) and in a modal analysis (elastic)
	r := solve(t, strings.NewReplacer(`"m":{"E":2e11,"nu":0.3}`, `"m":"S275"`, `{"fy":250e6,"hardening":2e9}`, "true").Replace(strip))
	near(t, "S275 collapse", r.Plastic.Peak, 275.0/300, 2e-3)
}

// the viewer shows the plastic strain; a modal analysis takes the material elastic
func TestJ2ViewerModal(t *testing.T) {
	strip := fmt.Sprintf(j2Strip, "planeStress", "QU04", "", "")
	m, err := ParseJSON([]byte(strip))
	if err != nil {
		t.Fatal(err)
	}
	x, err := ExportViewer(t.Context(), m, Options{}, nil)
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
		t.Error("no Plastic_Strain in the viewer")
	}
	modal := func(model string) []float64 {
		model = strings.Replace(strings.Replace(model, `"type":"static"`, `"type":"modal","modes":3`, 1), `"nu":0.3}`, `"nu":0.3,"rho":7850}`, 1)
		return solve(t, model).Frequencies
	}
	a, b := modal(strip), modal(strings.Replace(strip, `"properties":[{"elements":"all","plasticity":{"fy":250e6,"hardening":2e9}}],`, "", 1))
	for i := range a {
		near(t, "frequency", a[i], b[i], 1e-12)
	}
}

// A bar of an elastoplastic material stretched by its end (a prescribed displacement, no loads): σ = fy + Et·(ε − fy/E).
func TestJ2PrescribedStretch(t *testing.T) {
	const E, fy, H, eps = 2e11, 250e6, 2e9, 0.02
	for _, n := range []int{1, 10} {
		r := solve(t, fmt.Sprintf(`{"problem":"structural","planeType":"planeStress","mesh":{"rect":{"lx":1,"ly":0.25,"nx":8,"ny":2,"elemType":"QU04"}},
			"materials":{"m":{"E":2e11,"nu":0.3}},"sections":{"s":{"t":1}},
			"properties":[{"elements":"all","plasticity":{"fy":250e6,"hardening":2e9}}],
			"supports":[{"nodes":{"x":0},"fix":["ux"]},{"nodes":0,"fix":["uy"]},{"nodes":{"x":1},"fix":{"ux":%g}}],
			"analysis":{"type":"static","control":"load","increments":%d}}`, eps, n))
		if !r.Convergence.Converged {
			t.Fatalf("%d increments: %+v", n, r.Convergence)
		}
		near(t, "sxx", r.Gauss["sxx"][0][0], fy+E*H/(E+H)*(eps-fy/E), 1e-6)
	}
}
