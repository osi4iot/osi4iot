package fem

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
)

// plateGrid is an a × b plate of SHELL3D in the plane z = 0, n × n cells of two triangles each; node (i, j) is
// j·(n+1) + i, at (i·a/n, j·b/n).
func plateGrid(n int, a, b float64) (nodes, elems string) {
	var ns [][]float64
	var es [][]int
	for j := 0; j <= n; j++ {
		for i := 0; i <= n; i++ {
			ns = append(ns, []float64{a * float64(i) / float64(n), b * float64(j) / float64(n), 0})
		}
	}
	for j := range n {
		for i := range n {
			p := j*(n+1) + i
			// alternate the diagonal, so the mesh has no preferred direction
			if (i+j)%2 == 0 {
				es = append(es, []int{p, p + 1, p + n + 2}, []int{p, p + n + 2, p + n + 1})
			} else {
				es = append(es, []int{p, p + 1, p + n + 1}, []int{p + 1, p + n + 2, p + n + 1})
			}
		}
	}
	x, _ := json.Marshal(ns)
	y, _ := json.Marshal(es)
	return string(x), string(y)
}

const cfrp = `"cfrp":{"E":140e9,"E2":10e9,"nu":0.3,"G":5e9,"G13":5e9,"G23":3.5e9,"rho":1600,"alpha":-0.5e-6,"alpha2":30e-6,
	"Xt":1500e6,"Xc":1200e6,"Yt":50e6,"Yc":200e6,"S12":70e6}`

// lawOf builds the law of a section of the model given, through the model.
func lawOf(t *testing.T, materials, section string) *shellLaw {
	t.Helper()
	nodes, elems := plateGrid(1, 1, 1)
	m, err := ParseJSON([]byte(fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,
		"materials":{%s},"sections":{"s":%s},"supports":[{"nodes":"all","fix":"fixed"}],"loads":[]}`, nodes, elems, materials, section)))
	if err != nil {
		t.Fatal(err)
	}
	return m.elems[0].law
}

// The law: an isotropic shell is E·t/(1 − ν²) and E·t³/(12(1 − ν²)); a ply turned by 90° swaps E1 and E2; a
// symmetric laminate has no B, an antisymmetric cross ply B11 = −B22 = (Q11 − Q22)·t²/8 (Jones, §4.3).
func TestShellLaw(t *testing.T) {
	iso := lawOf(t, `"m":{"E":2e11,"nu":0.3}`, `{"t":0.01}`)
	near(t, "A11", iso.a[0][0], 2e11*0.01/(1-0.09), 1e-12)
	near(t, "D12", iso.d[0][1], 0.3*2e11*1e-6/(12*(1-0.09)), 1e-12)
	if !iso.plain || iso.b != [3][3]float64{} {
		t.Error("an isotropic shell is plain, without B")
	}
	near(t, "H", iso.h[0][0], 5.0/6*2e11/2.6*0.01, 1e-12)
	turned := lawOf(t, cfrp, `{"t":0.002,"angle":90}`)
	q11, q22 := 140e9/(1-0.3*0.3*10/140), 10e9/(1-0.3*0.3*10/140)
	near(t, "turned A11", turned.a[0][0], q22*0.002, 1e-12)
	near(t, "turned A22", turned.a[1][1], q11*0.002, 1e-12)
	if math.Abs(turned.a[0][2]) > 1e-6*turned.a[0][0] {
		t.Error("a ply at 90° has no A16")
	}
	off := lawOf(t, cfrp, `{"t":0.002,"angle":30}`)
	if !(math.Abs(off.a[0][2]) > 1e-3*off.a[0][0]) {
		t.Error("a ply at 30° has A16")
	}
	sym := lawOf(t, cfrp, `{"layers":[{"material":"cfrp","t":0.001,"angle":0},{"material":"cfrp","t":0.002,"angle":90},{"material":"cfrp","t":0.001,"angle":0}]}`)
	for i := range 3 {
		for j := range 3 {
			if math.Abs(sym.b[i][j]) > 1e-9*sym.a[0][0] {
				t.Errorf("symmetric laminate B%d%d = %g", i+1, j+1, sym.b[i][j])
			}
		}
	}
	anti := lawOf(t, cfrp, `{"layers":[{"material":"cfrp","t":0.001,"angle":0},{"material":"cfrp","t":0.001,"angle":90}]}`)
	near(t, "B11", anti.b[0][0], -(q11-q22)*0.002*0.002/8, 1e-12)
	near(t, "B22", anti.b[1][1], (q11-q22)*0.002*0.002/8, 1e-12)
	near(t, "rotary inertia", anti.rhoI, 1600*0.002*0.002*0.002/12, 1e-12)
}

// A specially orthotropic plate, simply supported, under a uniform pressure: Navier's series (Jones, §5.3).
func TestShellOrthotropicNavier(t *testing.T) {
	const n, a, q, h = 16, 1.0, 1000.0, 0.01
	nodes, elems := plateGrid(n, a, a)
	model := fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{%s},
		"sections":{"s":{"t":%g}},
		"supports":[{"nodes":{"x":0},"fix":["ux","uy","uz"]},{"nodes":{"x":%g},"fix":["ux","uy","uz"]},
			{"nodes":{"y":0},"fix":["ux","uy","uz"]},{"nodes":{"y":%g},"fix":["ux","uy","uz"]}],
		"loads":[{"elements":"all","p":%g}]}`, nodes, elems, cfrp, h, a, a, -q)
	r := solve(t, model)
	law := lawOf(t, cfrp, fmt.Sprintf(`{"t":%g}`, h))
	d11, d12, d22, d66 := law.d[0][0], law.d[0][1], law.d[1][1], law.d[2][2]
	w := 0.0
	for m := 1; m < 80; m += 2 {
		for k := 1; k < 80; k += 2 {
			fm, fk := float64(m), float64(k)
			w += math.Sin(fm*math.Pi/2) * math.Sin(fk*math.Pi/2) / (fm * fk * (d11*math.Pow(fm/a, 4) + 2*(d12+2*d66)*fm*fm*fk*fk/(a*a*a*a) + d22*math.Pow(fk/a, 4)))
		}
	}
	w *= 16 * q / math.Pow(math.Pi, 6)
	centre := (n/2)*(n+1) + n/2
	near(t, "centre", -r.Nodes["uz"][centre], w, 0.02)
	// turned by 90°, the plate is the same turned: its deflection the same at the centre
	r90 := solve(t, strings.Replace(model, fmt.Sprintf(`{"t":%g}`, h), fmt.Sprintf(`{"t":%g,"angle":90}`, h), 1))
	near(t, "turned", r90.Nodes["uz"][centre], r.Nodes["uz"][centre], 0.02)
	if r.Shells.Plies == nil || len(r.Shells.Plies[0]) != 1 {
		t.Fatal("no plies")
	}
}

// An antisymmetric laminate heated freely curls: its strains and curvatures are uniform, those of the law of the
// laminate, and the mesh reproduces them exactly (the membrane and the plate pass the patch test). The ply stresses
// at the centroid are those of the law too.
func TestShellLaminateThermal(t *testing.T) {
	const n, a, dT = 4, 0.2, -100.0
	nodes, elems := plateGrid(n, a, a)
	section := `{"layers":[{"material":"cfrp","t":0.001,"angle":0},{"material":"cfrp","t":0.001,"angle":90}]}`
	r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{%s},
		"sections":{"s":%s},"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"elements":"all","dT":%g}]}`, nodes, elems, cfrp, section, dT))
	law := lawOf(t, cfrp, section)
	e, k := law.strains([6]float64{}, [3]float64{dT, 0, 0})
	if !(math.Abs(k[0]) > 0.1) {
		t.Fatalf("the laminate does not curl: κ = %v", k)
	}
	for j := 0; j <= n; j++ {
		for i := 0; i <= n; i++ {
			x, y := a*float64(i)/n, a*float64(j)/n
			p := j*(n+1) + i
			near(t, "ux", r.Nodes["ux"][p], e[0]*x+e[2]*y/2, 1e-6)
			near(t, "uz", r.Nodes["uz"][p], -(k[0]*x*x+k[1]*y*y+k[2]*x*y)/2, 1e-6)
		}
	}
	// no forces anywhere
	for _, v := range r.Shells.Mx {
		if math.Abs(v[3]) > 1e-6 {
			t.Fatalf("Mx = %g", v[3])
		}
	}
	// the stress at the bottom of the 0° ply: Q̄·(ε − z·κ − α·ΔT)
	p := &law.plies[0]
	s := law.stressAt(p, e, k, [3]float64{dT, 0, 0}, p.z0)
	near(t, "σ1 bottom", r.Shells.Plies[0][0].Bottom[0], s[0], 1e-6)
	near(t, "σ of the face", r.Shells.Bottom.Sxx[0][3], s[0], 1e-6)
}

// An orthotropic strip pulled along x with its fibres at 30°: the strains are A⁻¹·N, a shear strain with them; its
// plies fail at the load that brings Tsai–Wu to 1.
func TestShellOffAxisTension(t *testing.T) {
	const n, a, h = 2, 0.1, 0.002
	nodes, elems := plateGrid(n, a, a)
	model := func(nx float64) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{%s},
			"sections":{"s":{"t":%g,"angle":30}},"supports":[{"nodes":"all","fix":["uz","rx","ry","rz"]},{"nodes":0,"fix":["ux","uy"]}],
			"loads":[{"boundary":{"x":%g},"qx":%g},{"boundary":{"x":0},"qx":%g}]}`, nodes, elems, cfrp, h, a, nx, -nx)
	}
	const nx = 1e5
	r := solve(t, model(nx))
	law := lawOf(t, cfrp, fmt.Sprintf(`{"t":%g,"angle":30}`, h))
	e, _ := law.strains([6]float64{nx, 0, 0, 0, 0, 0}, [3]float64{})
	corner := n*(n+1) + n
	// (with the drilling rotations held: the uniform strain without rotation, u = εx·x + γ·y/2, v = εy·y + γ·x/2)
	near(t, "ux", r.Nodes["ux"][corner], e[0]*a+e[2]*a/2, 1e-6)
	near(t, "uy", r.Nodes["uy"][corner], e[1]*a+e[2]*a/2, 1e-6)
	near(t, "Nx", r.Shells.Nx[0][3], nx, 1e-6)
	idx := *r.Shells.Plies[0][0].Index
	if !(idx > 0) {
		t.Fatalf("Tsai–Wu %g", idx)
	}
	// Tsai–Wu is quadratic: find the load that brings it to 1 and check the warning
	var s [3]float64
	p := &law.plies[0]
	st := law.stressAt(p, e, [3]float64{}, [3]float64{}, 0)
	for i := range 3 {
		for j := range 3 {
			s[i] += p.tsig[i][j] * st[j]
		}
	}
	mat := p.mat
	f1, f2 := 1/mat.Xt-1/mat.Xc, 1/mat.Yt-1/mat.Yc
	f11, f22, f66 := 1/(mat.Xt*mat.Xc), 1/(mat.Yt*mat.Yc), 1/(mat.S12*mat.S12)
	f12 := -0.5 * math.Sqrt(f11*f22)
	qa := f11*s[0]*s[0] + f22*s[1]*s[1] + f66*s[2]*s[2] + 2*f12*s[0]*s[1]
	lb := f1*s[0] + f2*s[1]
	near(t, "index", idx, qa+lb, 1e-6)
	lam := (-lb + math.Sqrt(lb*lb+4*qa)) / (2 * qa)
	over := solve(t, model(nx*lam*1.01))
	if !strings.Contains(strings.Join(over.Warnings, " "), "fail by Tsai–Wu") {
		t.Errorf("no warning at %g: %v", nx*lam*1.01, over.Warnings)
	}
	under := solve(t, model(nx*lam*0.99))
	if strings.Contains(strings.Join(under.Warnings, " "), "Tsai–Wu") {
		t.Errorf("a warning below failure: %v", under.Warnings)
	}
}

// A thick strip with ν = 0 is a Timoshenko beam: the DKMT gives its deflection with the shear (κ = 5/6), the DKT
// without; with shear deformation a thin strip is the DKT's.
func TestShellThick(t *testing.T) {
	const L, b = 1.0, 0.25
	strip := func(h float64, shear bool) (*Result, int) {
		nx, ny := 16, 2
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
				es = append(es, []int{p, p + 1, p + nx + 2}, []int{p, p + nx + 2, p + nx + 1})
			}
		}
		x, _ := json.Marshal(ns)
		y, _ := json.Marshal(es)
		analysis := ""
		if shear {
			analysis = `,"analysis":{"type":"static","shearDeformation":true}`
		}
		return solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,
			"materials":{"m":{"E":1e9,"nu":0}},"sections":{"s":{"t":%g}},"supports":[{"nodes":{"x":0},"fix":"fixed"}],
			"loads":[{"boundary":{"x":%g},"qz":%g}]%s}`, x, y, h, L, 1/b, analysis)), nx
	}
	const E, G = 1e9, 0.5e9
	for _, h := range []float64{0.2, 0.1} {
		r, nx := strip(h, true)
		I, A := b*h*h*h/12, b*h
		want := L*L*L/(3*E*I) + L/(5.0/6*G*A)
		tip := r.Nodes["uz"][nx]
		near(t, fmt.Sprintf("thick h=%g", h), tip, want, 0.02)
		thin, _ := strip(h, false)
		near(t, fmt.Sprintf("Kirchhoff h=%g", h), thin.Nodes["uz"][nx], L*L*L/(3*E*I), 0.01)
	}
	a, nx := strip(0.001, true)
	k, _ := strip(0.001, false)
	near(t, "thin limit", a.Nodes["uz"][nx], k.Nodes["uz"][nx], 1e-5)
}

func TestShellLayersErrors(t *testing.T) {
	nodes, elems := plateGrid(1, 1, 1)
	model := func(materials, section, rest string) string {
		return fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{%s},"sections":{"s":%s},
			"supports":[{"nodes":"all","fix":"fixed"}],"loads":[]%s}`, nodes, elems, materials, section, rest)
	}
	for _, c := range []struct{ model, want string }{
		{model(`"m":{"E":1e9,"E2":1e8,"nu":0.3}`, `{"t":0.01}`, ""), "needs G"},
		{model(`"m":{"E":1e9,"G13":1e8}`, `{"t":0.01}`, ""), "applies to an orthotropic"},
		{model(`"m":{"E":1e9,"E2":1e8,"G":1e8,"nu":4}`, `{"t":0.01}`, ""), "nu² must be smaller"},
		{model(`"m":{"E":1e9}`, `{"t":0.01,"layers":[{"material":"m","t":0.01}]}`, ""), "sum of the layers"},
		{model(`"m":{"E":1e9}`, `{"layers":[{"material":"x","t":0.01}]}`, ""), `no material "x"`},
		{model(`"m":{"E":1e9}`, `{"layers":[{"material":"m"}]}`, ""), "t"},
		{model(`"m":{"E":1e9}`, `{"layers":[{"material":"m","t":0.01}],"angle":10}`, ""), "goes in each layer"},
		{`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[1,0,0]],"elements":[[0,1]],"materials":{"m":{"E":1e9,"E2":1e8,"G":1e8}},
			"sections":{"s":{"A":1,"Iy":1,"Iz":1,"J":1}},"supports":[{"nodes":0,"fix":"fixed"}],"loads":[]}`, "applies to structural shells"},
	} {
		_, err := ParseJSON([]byte(c.model))
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v, want %q", err, c.want)
		}
	}
	// a layered section takes its material from its layers
	solve(t, strings.Replace(model(cfrp, `{"layers":[{"material":"cfrp","t":0.001},{"material":"cfrp","t":0.001,"angle":90}]}`, `,"analysis":{"type":"modal","modes":1}`), `"nodes":"all","fix":"fixed"`, `"nodes":0,"fix":"fixed"`, 1))
}

// A free edge loaded carries the drilling moments of the membrane: a patch of distorted shells with free drilling
// rotations, loaded on its four edges with the tractions of a uniform stress (normal and tangential), is in that
// stress exactly, isotropic and orthotropic at 30°.
func TestShellEdgeDrilling(t *testing.T) {
	const a, nx, ny, nxy = 0.1, 1e5, -4e4, 3e4
	ns := [][]float64{{0, 0, 0}, {0.05, 0, 0}, {0.1, 0, 0}, {0, 0.05, 0}, {0.062, 0.041, 0}, {0.1, 0.05, 0}, {0, 0.1, 0}, {0.05, 0.1, 0}, {0.1, 0.1, 0}}
	nodes, _ := json.Marshal(ns)
	_, elems := plateGrid(2, a, a)
	for _, c := range []struct{ mats, sec string }{{`"m":{"E":2e11,"nu":0.3}`, `{"t":0.002}`}, {cfrp, `{"t":0.002,"angle":30}`}} {
		r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{%s},"sections":{"s":%s},
			"supports":[{"nodes":"all","fix":["uz","rx","ry"]},{"nodes":0,"fix":["ux","uy"]},{"nodes":2,"fix":["uy"]}],
			"loads":[{"boundary":{"x":%g},"qx":%g,"qy":%g},{"boundary":{"x":0},"qx":%g,"qy":%g},
				{"boundary":{"y":%g},"qx":%g,"qy":%g},{"boundary":{"y":0},"qx":%g,"qy":%g}]}`,
			nodes, elems, c.mats, c.sec, a, nx, nxy, -nx, -nxy, a, nxy, ny, -nxy, -ny))
		for k := range r.Shells.Nx {
			for i := range 4 {
				near(t, "Nx", r.Shells.Nx[k][i], nx, 1e-8)
				near(t, "Ny", r.Shells.Ny[k][i], ny, 1e-8)
				near(t, "Nxy", r.Shells.Nxy[k][i], nxy, 1e-8)
			}
		}
		if len(r.Reactions["fx"]) > 0 {
			for n, v := range r.Reactions["fx"] {
				if math.Abs(v) > 1e-6*nx*a {
					t.Errorf("reaction fx at %s: %g", n, v)
				}
			}
		}
	}
}

// A thick square plate, hard simply supported (w and the rotation along each edge held), buckles under a uniform
// compression at Mindlin's load D·k⁴/(m²π²/a²·(1 + D·k²/H)) (m = n = 1), and bends under a pressure as Mindlin's
// plate (Kirchhoff's deflection plus the Marcus moment over H): the geometric stiffness of the co-rotational element
// (the slopes of w) is that of a thick plate too.
func TestShellThickMindlin(t *testing.T) {
	const a, E, nu, h, n = 1.0, 2e11, 0.3, 0.15, 16
	nodes, elems := plateGrid(n, a, a)
	D := E * h * h * h / (12 * (1 - nu*nu))
	H := 5.0 / 6 * E / (2 * (1 + nu)) * h
	k2 := 2 * math.Pi * math.Pi / (a * a)
	edges := fmt.Sprintf(`{"nodes":{"x":%g},"fix":["uz","rx"]},{"nodes":{"y":0},"fix":["uz","ry"]},{"nodes":{"y":%g},"fix":["uz","ry"]}`, a, a)
	bk := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{"m":{"E":%g,"nu":%g}},
		"sections":{"s":{"t":%g}},"supports":[{"nodes":{"x":0},"fix":["uz","ux","rx"]},%s,{"nodes":0,"fix":["uy"]}],
		"loads":[{"boundary":{"x":%g},"qx":-1}],"analysis":{"type":"buckling","modes":1,"shearDeformation":true}}`, nodes, elems, E, nu, h, edges, a))
	near(t, "buckling", bk.Buckling[0].Factor, D*k2*k2/(math.Pi*math.Pi/(a*a)*(1+D*k2/H)), 0.01)
	st := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{"m":{"E":%g,"nu":%g}},
		"sections":{"s":{"t":%g}},"supports":[{"nodes":"all","fix":["ux","uy"]},{"nodes":{"x":0},"fix":["uz","rx"]},%s],
		"loads":[{"elements":"all","p":-1}],"analysis":{"type":"static","shearDeformation":true}}`, nodes, elems, E, nu, h, edges))
	c := (n/2)*(n+1) + n/2
	near(t, "deflection", -st.Nodes["uz"][c], 0.00406235*a*a*a*a/D+0.0737*a*a/H, 0.01)
}
