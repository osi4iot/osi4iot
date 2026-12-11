package fem

import (
	"fmt"
	"math"
	"strings"
	"testing"

	"gonum.org/v1/gonum/mat"
)

// The stiffness that the paper prints for "cloning tests" (eqs. 50 to 52).
func TestMembraneClone(t *testing.T) {
	m := newMembrane([3]float64{0, 4.08, 3.4}, [3]float64{0, -3.44, 1.14})
	kb, kh := m.stiffness(membraneA(120, 0.25, 0.125))
	wantB := [9][9]float64{
		{10.350, 0.95258, 7.7327, -2.1309, 1.7629, 2.1745, -8.2194, -2.7155, -9.9073},
		{0.95258, 4.0758, 8.1695, 2.7629, 0.17327, -5.7458, -3.7155, -4.2491, -2.4237},
		{7.7327, 8.1695, 19.723, 3.9414, 1.3377, -9.4943, -11.674, -9.5072, -10.229},
		{-2.1309, 2.7629, 3.9414, 2.7575, -1.1855, -4.1179, -0.62660, -1.5774, 0.17657},
		{1.7629, 0.17327, 1.3377, -1.1855, 5.8957, -4.6390, -0.57737, -6.0690, 3.3013},
		{2.1745, -5.7458, -9.4943, -4.1179, -4.6390, 13.777, 1.9434, 10.385, -4.2825},
		{-8.2194, -3.7155, -11.674, -0.62660, -0.57737, 1.9434, 8.8460, 4.2928, 9.7307},
		{-2.7155, -4.2491, -9.5072, -1.5774, -6.0690, 10.385, 4.2928, 10.318, -0.87754},
		{-9.9073, -2.4237, -10.229, 0.17657, 3.3013, -4.2825, 9.7307, -0.87754, 14.512},
	}
	wantH := [9][9]float64{
		{0.041538, -0.27977, -0.63728, 0.20769, 0.069638, -0.52781, -0.24923, 0.21014, -0.83208},
		{-0.27977, 1.8844, 4.2923, -1.3989, -0.46903, 3.5549, 1.6786, -1.4153, 5.6043},
		{-0.63728, 4.2923, 12.833, -3.1864, -1.0684, 7.7151, 3.8237, -3.2239, 10.092},
		{0.20769, -1.3989, -3.1864, 1.0385, 0.34819, -2.6390, -1.2462, 1.0507, -4.1604},
		{0.069638, -0.46903, -1.0684, 0.34819, 0.11675, -0.88485, -0.41783, 0.35229, -1.3950},
		{-0.52781, 3.5549, 7.7151, -2.6390, -0.88485, 7.9515, 3.1668, -2.6701, 9.7104},
		{-0.24923, 1.6786, 3.8237, -1.2462, -0.41783, 3.1668, 1.4954, -1.2608, 4.9925},
		{0.21014, -1.4153, -3.2239, 1.0507, 0.35229, -2.6701, -1.2608, 1.0630, -4.2093},
		{-0.83208, 5.6043, 10.092, -4.1604, -1.3950, 9.7104, 4.9925, -4.2093, 20.204},
	}
	sum := mat.NewSymDense(9, nil)
	for i := range kb {
		for j := range kb {
			near(t, fmt.Sprintf("Kb[%d][%d]", i, j), kb[i][j], wantB[i][j], 6e-5)
			near(t, fmt.Sprintf("Kh[%d][%d]", i, j), kh[i][j], wantH[i][j], 6e-5)
			if i <= j {
				sum.SetSym(i, j, kb[i][j]+kh[i][j])
			}
		}
	}
	var eig mat.EigenSym
	eig.Factorize(sum, false)
	for i, want := range []float64{0, 0, 0, 0.64900, 1.8722, 11.181, 26.434, 43.834, 52.913} {
		near(t, "eigenvalue", eig.Values(nil)[i]+1, want+1, 5e-5)
	}
}

type shellMesh struct {
	nodes []vec3
	elems [][]int
}

// grid maps an nx×ny grid of the unit square with f. Each cell has two triangles:
// with its diagonal from (0,0) to (1,1), or the other one.
func grid(nx, ny int, other bool, f func(u, v float64) vec3) *shellMesh {
	g := &shellMesh{}
	for j := 0; j <= ny; j++ {
		for i := 0; i <= nx; i++ {
			g.nodes = append(g.nodes, f(float64(i)/float64(nx), float64(j)/float64(ny)))
		}
	}
	for j := range ny {
		for i := range nx {
			a := j*(nx+1) + i
			b, c, d := a+1, a+nx+2, a+nx+1
			if other {
				g.elems = append(g.elems, []int{a, b, d}, []int{b, c, d})
			} else {
				g.elems = append(g.elems, []int{a, b, c}, []int{a, c, d})
			}
		}
	}
	return g
}

func (g *shellMesh) model(e, nu, t float64, rest string) string {
	return fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,
	"materials":{"m":{"E":%g,"nu":%g,"rho":1,"alpha":1e-5}},"sections":{"s":{"t":%g}},%s}`, js(g.nodes), js(g.elems), e, nu, t, rest)
}

func flat(a, b float64) func(u, v float64) vec3 {
	return func(u, v float64) vec3 { return vec3{a * u, b * v, 0} }
}

// Patch tests of the membrane and of the plate on a distorted mesh, in a plane
// with any inclination: constant strains and curvatures are exact.
func TestShellPatch(t *testing.T) {
	nodes, elems, outer := distorted("TR03")
	ax := [3]vec3{vec3{2, 1, 2}.scale(1.0 / 3), vec3{-2, 2, 1}.scale(1.0 / 3), vec3{-1, -2, 2}.scale(1.0 / 3)}
	g := &shellMesh{elems: elems}
	for _, p := range nodes {
		g.nodes = append(g.nodes, ax[0].scale(p[0]).add(ax[1].scale(p[1])))
	}
	global := func(v vec3) vec3 { return ax[0].scale(v[0]).add(ax[1].scale(v[1])).add(ax[2].scale(v[2])) }
	// u = 2x+y, v = 3x−y, w = x²/2 + 2xy − y²: θz = (3−1)/2 = 1.
	field := func(p vec3) (d, r vec3) {
		x, y := p[0], p[1]
		return vec3{2*x + y, 3*x - y, x*x/2 + 2*x*y - y*y}.scale(1e-3), vec3{2*x - 2*y, -(x + 2*y), 1}.scale(1e-3)
	}
	var sup []string
	for _, n := range outer {
		d, r := field(nodes[n])
		d, r = global(d), global(r)
		sup = append(sup, fmt.Sprintf(`{"nodes":%d,"fix":{"ux":%.15g,"uy":%.15g,"uz":%.15g,"rx":%.15g,"ry":%.15g,"rz":%.15g}}`, n, d[0], d[1], d[2], r[0], r[1], r[2]))
	}
	const e, nu, th = 1000.0, 0.3, 0.2
	r := solve(t, g.model(e, nu, th, fmt.Sprintf(`"properties":[{"elements":"all","orientation":[%g,%g,%g]}],"supports":[%s]`,
		ax[0][0], ax[0][1], ax[0][2], strings.Join(sup, ","))))
	for i, p := range nodes {
		d, rot := field(p)
		d, rot = global(d), global(rot)
		for c, name := range dofNames[:3] {
			near(t, name, r.Nodes[name][i], d[c], 1e-5)
			near(t, "r"+name, r.Nodes[dofNames[3+c]][i], rot[c], 1e-5)
		}
	}
	c := e * th / (1 - nu*nu) * 1e-3
	d := c * th * th / 12
	s := r.Shells
	// κ = −w'': Mx = −D(w,xx + ν·w,yy)…
	for k := range elems {
		for p := range 4 {
			near(t, "Nx", s.Nx[k][p], c*(2-nu), 1e-5)
			near(t, "Ny", s.Ny[k][p], c*(-1+2*nu), 1e-5)
			near(t, "Nxy", s.Nxy[k][p], c*(1-nu)/2*4, 1e-5)
			near(t, "Mx", s.Mx[k][p], -d*(1-2*nu), 1e-4)
			near(t, "My", s.My[k][p], -d*(-2+nu), 1e-4)
			near(t, "Mxy", s.Mxy[k][p], -d*(1-nu)*2, 1e-4)
			near(t, "top", s.Top.Sxx[k][p], c*(2-nu)/th+6*s.Mx[k][p]/(th*th), 1e-4)
			near(t, "bottom", s.Bottom.Sxx[k][p], c*(2-nu)/th-6*s.Mx[k][p]/(th*th), 1e-4)
		}
		near(t, "Qx", *s.Qx[k], 0, 1)
		near(t, "smoothed", s.Mid.Smoothed[k][0], s.Mid.VonMises[k][0], 1e-4)
		near(t, "smoothed top", s.Top.Smoothed[k][1], s.Top.VonMises[k][1], 1e-4)
		near(t, "smoothed bottom", s.Bottom.Smoothed[k][2], s.Bottom.VonMises[k][2], 1e-4)
	}
}

// Only the six rigid motions have no energy, with the mesh coplanar.
func TestShellRank(t *testing.T) {
	g := grid(2, 2, false, func(u, v float64) vec3 { return vec3{u + 0.2*v*u, v, 0} })
	for _, mass := range []string{"consistent", "lumped"} {
		r := solveDyn(t, g.model(1000, 0.3, 0.1, `"analysis":{"type":"modal","modes":2,"mass":"`+mass+`"}`))
		if r.RigidBodyModes != 6 {
			t.Errorf("%d rigid modes", r.RigidBodyModes)
		}
		near(t, "mass", r.TotalMass["z"], 0.1*(1+0.1), 1e-9)
	}
}

const onlyMembrane = `{"nodes":"all","fix":["uz","rx","ry"]}`

// Cook's problem, with the OPT results of Table 6, to all their digits. The
// paper leaves the drilling rotation of the clamped side free.
func TestShellCook(t *testing.T) {
	for n, want := range map[int]float64{2: 20.56, 4: 22.45, 8: 23.43, 16: 23.80, 32: 23.91, 64: 23.95} {
		g := grid(n, n, true, func(u, v float64) vec3 {
			lo, hi := 44*u, 44+16*u
			return vec3{48 * u, lo + (hi-lo)*v, 0}
		})
		r := solve(t, g.model(1, 1.0/3, 1, `"supports":[`+onlyMembrane+`,{"nodes":{"x":0},"fix":["ux","uy"]}],
		"loads":[{"boundary":{"x":48},"qy":0.0625}]`))
		c := (n/2)*(n+1) + n
		t.Logf("Cook %d: %.3f (paper %.2f)", n, r.Nodes["uy"][c], want)
		near(t, fmt.Sprintf("Cook %d", n), r.Nodes["uy"][c], want, 0.0051/want)
	}
}

// Table 4: a slender cantilever with an end moment, of elements with aspect
// ratios up to 16, in units of four overlaid triangles of half the thickness.
func TestShellSlenderCantilever(t *testing.T) {
	for _, nx := range []int{32, 16, 8, 4, 2} {
		a, b := grid(nx, 2, false, flat(32, 2)), grid(nx, 2, true, flat(32, 2))
		a.elems = append(a.elems, b.elems...)
		c := nx
		r := solve(t, a.model(768, 0.25, 0.5, fmt.Sprintf(`"supports":[%s,{"nodes":{"x":0},"fix":["ux","rz"]},{"nodes":%d,"fix":["uy"]}],
		"loads":[{"nodes":%d,"fx":37.5},{"nodes":%d,"fx":-37.5},{"nodes":[%d,%d],"mz":6.25},{"nodes":%d,"mz":12.5}]`,
			onlyMembrane, nx+1, c, 2*(nx+1)+c, c, 2*(nx+1)+c, nx+1+c)))
		v := math.Abs(r.Nodes["uy"][nx+1+c])
		t.Logf("%d×2: %.2f", nx, v)
		near(t, "tip", v, 100, 0.01)
	}
}

// Square plates, with the thin plate solutions of Timoshenko.
func TestShellPlates(t *testing.T) {
	const e, nu, th = 1e6, 0.3, 0.01
	d := e * th * th * th / (12 * (1 - nu*nu))
	simple := `{"nodes":"all","fix":["ux","uy","rz"]},{"nodes":{"union":[{"x":0},{"x":1}]},"fix":["uz","rx"]},{"nodes":{"union":[{"y":0},{"y":1}]},"fix":["uz","ry"]}`
	clamped := `{"nodes":"all","fix":["ux","uy","rz"]},{"nodes":{"union":[{"union":[{"x":0},{"x":1}]},{"union":[{"y":0},{"y":1}]}]},"fix":"fixed"}`
	for _, c := range []struct {
		name, sup, load string
		want            float64
	}{
		{"simple uniform", simple, `{"elements":"all","p":1}`, 0.0040624},
		{"simple point", simple, `{"nodes":{"near":[0.5,0.5,0]},"fz":1}`, 0.011600},
		{"clamped uniform", clamped, `{"elements":"all","qz":1}`, 0.0012653},
		{"clamped point", clamped, `{"nodes":{"near":[0.5,0.5,0]},"fz":1}`, 0.0056121},
	} {
		g := grid(24, 24, false, flat(1, 1))
		r := solve(t, g.model(e, nu, th, `"supports":[`+c.sup+`],"loads":[`+c.load+`]`))
		w := r.Nodes["uz"][12*25+12] * d
		t.Logf("%s: %.6f (exact %.6f)", c.name, w, c.want)
		near(t, c.name, w, c.want, 0.012)
		if c.name == "simple uniform" {
			// The centre bends with tension on top under a pressure along +z.
			k := 2 * (12*24 + 12)
			near(t, "Mx", r.Shells.Mx[k][0], 0.0479, 0.02)
			if r.Shells.Top.Sxx[k][0] <= 0 {
				t.Error("the top face must be in tension")
			}
		}
		if c.name == "clamped uniform" {
			near(t, "total reaction", r.Summary.Reactions["fz"], -1, 1e-6)
		}
	}
	// Modes of the simply supported plate: π²(m²+n²)·√(D/ρt); (1,2) is double.
	g := grid(20, 20, false, flat(1, 1))
	r := solveDyn(t, g.model(e, nu, th, `"supports":[`+simple+`],"analysis":{"type":"modal","modes":4}`))
	for i, mn := range []float64{2, 5, 5, 8} {
		t.Logf("mode %d: %.4f (exact %.4f)", i, r.Modes[i].Omega, math.Pi*math.Pi*mn*math.Sqrt(d/th))
		near(t, "plate mode", r.Modes[i].Omega, math.Pi*math.Pi*mn*math.Sqrt(d/th), 0.012)
	}
}

func TestScordelisLo(t *testing.T) {
	// A quarter of the roof: R = 25, half length 25, half angle 40°.
	for _, c := range []struct {
		n   int
		tol float64
	}{{8, 0.05}, {16, 0.02}, {32, 0.01}} {
		g := grid(c.n, c.n, false, func(u, v float64) vec3 {
			a := 40 * math.Pi / 180 * u
			return vec3{25 * math.Sin(a), 25 * v, 25 * math.Cos(a)}
		})
		r := solve(t, g.model(4.32e8, 0, 0.25, `"supports":[{"nodes":{"y":0},"fix":["ux","uz"]},{"nodes":{"y":25},"fix":["uy","rx","rz"]},
		{"nodes":{"x":0},"fix":["ux","ry","rz"]}],"loads":[{"elements":"all","qz":-90}]`))
		w := r.Nodes["uz"][c.n*(c.n+1)+c.n]
		t.Logf("Scordelis-Lo %d: %.4f (reference -0.3024)", c.n, w)
		near(t, "Scordelis-Lo", w, -0.3024, c.tol)
	}
}

func TestPinchedCylinder(t *testing.T) {
	// An eighth: R = 300, half length 300, rigid diaphragms.
	for _, c := range []struct {
		n   int
		tol float64
	}{{16, 0.08}, {32, 0.03}} {
		g := grid(c.n, c.n, false, func(u, v float64) vec3 {
			a := math.Pi / 2 * u
			return vec3{300 * math.Sin(a), 300 * v, 300 * math.Cos(a)}
		})
		r := solve(t, g.model(3e6, 0.3, 3, `"supports":[{"nodes":{"y":300},"fix":["ux","uz"]},{"nodes":{"y":0},"fix":["uy","rx","rz"]},
		{"nodes":{"x":0,"tol":1e-6},"fix":["ux","ry","rz"]},{"nodes":{"z":0,"tol":1e-6},"fix":["uz","rx","ry"]}],"loads":[{"nodes":0,"fz":-0.25}]`))
		t.Logf("pinched cylinder %d: %.4g (reference -1.8248e-5)", c.n, r.Nodes["uz"][0])
		near(t, "pinched cylinder", r.Nodes["uz"][0], -1.8248e-5, c.tol)
	}
}

func TestHemisphere(t *testing.T) {
	// A quarter of a hemisphere with an 18° hole, two pairs of opposite forces.
	// The usual reference is 0.0940; without shear strains it converges to 0.0935.
	for _, c := range []struct {
		n   int
		tol float64
	}{{16, 0.08}, {32, 0.007}} {
		g := grid(c.n, c.n, false, func(u, v float64) vec3 {
			a, b := math.Pi/2*u, 72*math.Pi/180*v
			return vec3{10 * math.Cos(b) * math.Cos(a), 10 * math.Cos(b) * math.Sin(a), 10 * math.Sin(b)}
		})
		r := solve(t, g.model(6.825e7, 0.3, 0.04, fmt.Sprintf(`"supports":[{"nodes":{"y":0,"tol":1e-6},"fix":["uy","rx","rz"]},
		{"nodes":{"x":0,"tol":1e-6},"fix":["ux","ry","rz"]},{"nodes":%d,"fix":["uz"]}],"loads":[{"nodes":0,"fx":1},{"nodes":%d,"fy":-1}]`, c.n/2, c.n)))
		t.Logf("hemisphere %d: %.5f %.5f (reference 0.0940)", c.n, r.Nodes["ux"][0], -r.Nodes["uy"][c.n])
		near(t, "hemisphere", r.Nodes["ux"][0], 0.0935, c.tol)
		near(t, "hemisphere y", -r.Nodes["uy"][c.n], 0.0935, c.tol)
	}
}

// A slab with an eccentric beam below, without Poisson's ratio: the composite
// section of beam theory. The axial strain of the beam is constant, so it is too
// flexible, with an error that falls as the square of the size.
func TestStiffenedPlate(t *testing.T) {
	const L, b, th, e, bw, h = 10.0, 1.0, 0.1, 1e6, 0.2, 0.5
	off := -(th + h) / 2
	a1, a2 := b*th, bw*h
	yc := a2 * off / (a1 + a2)
	inertia := b*th*th*th/12 + a1*yc*yc + bw*h*h*h/12 + a2*sq(off-yc)
	exact := -100 * L * L * L / (3 * e * inertia)
	last := 1.0
	for _, n := range []int{4, 8, 16} {
		g := grid(n, 2, false, flat(L, b))
		var bars []string
		first := len(g.elems)
		elems := g.elems
		for i := range n {
			elems = append(elems, []int{n + 1 + i, n + 2 + i})
			bars = append(bars, fmt.Sprint(first+i))
		}
		r := solve(t, fmt.Sprintf(`{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,
		"materials":{"m":{"E":%g,"nu":0}},"sections":{"slab":{"t":%g},"beam":{"shape":{"rect":[%g,%g]}}},
		"properties":[{"elements":"all","section":"slab"},{"elements":[%s],"elemType":"FRAME3D","section":"beam","offset":[0,0,%g]}],
		"supports":[{"nodes":{"x":0},"fix":"fixed"}],
		"loads":[{"nodes":%d,"fz":-25},{"nodes":%d,"fz":-25},{"nodes":%d,"fz":-50}]}`,
			js(g.nodes), js(elems), e, th, bw, h, strings.Join(bars, ","), off, n, 3*(n+1)-1, 2*(n+1)-1))
		w := r.Nodes["uz"][2*(n+1)-1]
		err := math.Abs(w/exact - 1)
		t.Logf("stiffened plate %d: %.5f (beam theory %.5f), error %.2f%%", n, w, exact, 100*err)
		if n > 4 && err > last/2.5 {
			t.Errorf("%d: the error grows", n)
		}
		last = err
		if len(r.Elements.X[first]) != 11 {
			t.Errorf("a bar on a shell must not be divided: %d stations", len(r.Elements.X[first]))
		}
		if n == 16 {
			near(t, "composite", w, exact, 0.005)
			// Sections: the moment of the composite is N·e plus those of the parts.
			k := first + 8
			nb, mb := r.Elements.N[k][5], r.Elements.Mz[k][5]
			if nb > 0 || mb > 0 {
				t.Errorf("the beam is compressed by a load downwards at the tip: N %g, M %g", nb, mb)
			}
		}
	}
}

func TestShellThermal(t *testing.T) {
	// Free: dT expands, a hotter top curves the plate down at its edges.
	g := grid(4, 4, false, flat(1, 1))
	iso := `"supports":[{"nodes":{"near":[0,0,0]},"fix":"fixed"}],`
	r := solve(t, g.model(1000, 0.3, 0.1, iso+`"loads":[{"elements":"all","dT":20,"dTz":5}]`))
	for i, p := range g.nodes {
		near(t, "ux", r.Nodes["ux"][i], 2e-4*p[0], 1e-6)
		near(t, "uz", r.Nodes["uz"][i], -5e-4*(p[0]*p[0]+p[1]*p[1])/2, 1e-5)
	}
	near(t, "Nx", r.Shells.Nx[3][3], 0, 1)
	near(t, "Mx", r.Shells.Mx[3][3], 0, 1)
	// Clamped: N = −Etα·ΔT/(1−ν), and compression on the hot face.
	r = solve(t, g.model(1000, 0.3, 0.1, `"supports":[{"nodes":"all","fix":"fixed"}],"loads":[{"elements":"all","dT":20,"dTz":5}]`))
	near(t, "Nx", r.Shells.Nx[0][0], -1000*0.1*2e-4/0.7, 1e-9)
	near(t, "Mx", r.Shells.Mx[0][0], -1000*0.01/12*5e-5/0.7, 1e-9)
	// Conduction around a fold, flux at an edge, convection on both faces.
	fold := grid(8, 2, false, func(u, v float64) vec3 {
		if u <= 0.5 {
			return vec3{2 * u, v, 0}
		}
		return vec3{1, v, 2*u - 1}
	})
	thermal := func(rest string) string {
		return fmt.Sprintf(`{"problem":"thermal","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{"m":{"k":5}},"sections":{"s":{"t":0.1}},%s}`, js(fold.nodes), js(fold.elems), rest)
	}
	r = solve(t, thermal(`"temperatures":[{"nodes":{"x":0},"T":10}],"loads":[{"boundary":{"z":1},"q":15}]`))
	near(t, "T", r.Nodes["T"][8], 10+15.0/5*2, 1e-9)
	near(t, "q", *r.Shells.Fx[0], -15, 1e-9)
	r = solve(t, thermal(`"loads":[{"elements":"all","h":2,"Tinf":30,"face":"both"},{"elements":"all","qv":8}]`))
	near(t, "balance", r.Nodes["T"][5], 30+8*0.1/4, 1e-9)
	r = solve(t, thermal(`"loads":[{"elements":"all","h":2,"Tinf":30,"face":"top"},{"elements":"all","qv":8}]`))
	near(t, "one face", r.Nodes["T"][5], 30+8*0.1/2, 1e-9)
}

// Loads on the edges and the surface, against their resultants.
func TestShellLoads(t *testing.T) {
	g := grid(3, 2, false, flat(3, 2))
	sup := `"supports":[{"nodes":{"x":0},"fix":"fixed"}],`
	r := solve(t, g.model(1000, 0.3, 0.1, sup+`"loads":[{"boundary":{"x":3},"p":4,"qz":5},{"elements":"all","qx":2,"qy":-1},{"gravity":[0,0,-10]}]`))
	near(t, "fx", r.Summary.Applied["fx"], -4*0.1*2+2*6, 1e-9)
	near(t, "fy", r.Summary.Applied["fy"], -6, 1e-9)
	near(t, "fz", r.Summary.Applied["fz"], 5*2-10*0.1*6, 1e-9)
	// Dynamics: the history of a shell, and its snapshot.
	r = solveDyn(t, g.model(1000, 0.3, 0.1, sup+`"loads":[{"elements":"all","p":1,"function":"f"}],"functions":{"f":{"type":"table","dt":1,"v":[2,2]}},
	"analysis":{"type":"transient","dt":0.1,"steps":5,"initial":"static"},"output":{"fields":"last","history":[{"elements":0,"fields":["Mx","vonMisesTop"]}]}`))
	s := solve(t, g.model(1000, 0.3, 0.1, sup+`"loads":[{"elements":"all","p":2}]`))
	near(t, "Mx", r.History[0].Values[5][0], s.Shells.Mx[0][3], 1e-5)
	near(t, "vonMises", r.History[1].Values[5][0], s.Shells.Top.VonMises[0][3], 1e-5)
	near(t, "snapshot", r.Snapshots[0].Shells.Mx[0][3], s.Shells.Mx[0][3], 1e-5)
}

func TestShellWarnings(t *testing.T) {
	g := grid(2, 2, false, flat(1, 1))
	g.elems[3] = []int{g.elems[3][0], g.elems[3][2], g.elems[3][1]}
	elems := append(g.elems, []int{0, 2})
	m, err := ParseJSON(fmt.Appendf(nil, `{"problem":"structural","elemType":"SHELL3D","nodes":%s,"elements":%s,"materials":{"m":{"E":1}},
	"sections":{"s":{"t":0.1},"b":{"A":1,"Iz":1,"Iy":1,"J":1}},"properties":[{"elements":"all","section":"s"},{"elements":8,"elemType":"FRAME3D","section":"b"}]}`,
		js(g.nodes), js(elems)))
	if err != nil {
		t.Fatal(err)
	}
	if len(m.warnings) != 2 {
		t.Errorf("warnings: %q", m.warnings)
	}
	for name, c := range map[string][2]string{
		"aligned":   {`"elements":[[0,1,2]]`, "elements[0]"},
		"thickness": {`"elements":[[0,1,3],[1,2,3]],"sections":{"s":{"A":1}}`, "elements[0]"},
		"line load": {`"elements":[[0,1,3],[1,2,3]],"loads":[{"elements":0,"qz":[1,2]}]`, "loads[0]"},
		"gradient":  {`"elements":[[0,1,3],[1,2,3]],"loads":[{"elements":0,"dTy":3}]`, "loads[0].elements"},
		"offset":    {`"elements":[[0,1,3],[1,2,3]],"properties":[{"elements":0,"offset":[0,0,1]}]`, "elements[0]"},
	} {
		nodes := `[[0,0,0],[1,0,0],[1,1,0],[0,1,0]]`
		if name == "aligned" {
			nodes = `[[0,0,0],[1,0,0],[2,0,0]]`
		}
		text := `{"problem":"structural","elemType":"SHELL3D","nodes":` + nodes + `,"materials":{"m":{"E":1,"alpha":1}},"sections":{"s":{"t":1}},` + c[0] + `}`
		if name == "thickness" {
			text = strings.Replace(text, `"sections":{"s":{"t":1}},`, "", 1)
		}
		_, err := ParseJSON([]byte(text))
		v, ok := err.(*ValidationError)
		found := false
		if ok {
			for _, f := range v.Errors {
				found = found || f.Path == c[1]
			}
		}
		if !found {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func BenchmarkShell(b *testing.B) {
	g := grid(60, 60, false, flat(1, 1))
	m := []byte(g.model(1e6, 0.3, 0.01, `"supports":[{"nodes":{"x":0},"fix":"fixed"}],"loads":[{"elements":"all","p":1}]`))
	for b.Loop() {
		if _, err := SolveJSON(b.Context(), m, Options{}); err != nil {
			b.Fatal(err)
		}
	}
}

func TestMembraneMinimum(t *testing.T) {
	// Near ν = 1/2 the higher order part keeps its minimum factor, 0.01.
	m := newMembrane([3]float64{0, 1, 0}, [3]float64{0, 0, 1})
	_, a := m.stiffness(membraneA(1, 0.499, 1))
	_, b := m.stiffness(membraneA(1, 0, 1))
	trace := func(k [9][9]float64) (s float64) {
		for i := range k {
			s += k[i][i]
		}
		return s
	}
	if trace(a) < 0.01*trace(b) {
		t.Errorf("%g against %g", trace(a), trace(b))
	}
}

func TestShellMassRotation(t *testing.T) {
	g := grid(1, 1, false, flat(3, 2))
	for _, mass := range []string{"consistent", "lumped"} {
		m, err := ParseJSON([]byte(g.model(1, 0.3, 0.2, `"analysis":{"type":"modal","mass":"`+mass+`"}`)))
		if err != nil {
			t.Fatal(err)
		}
		p := m.shellMass(m.elems[0])
		for c := range 6 {
			sum := 0.0
			for i := c; i < 18; i += 6 {
				for j := c; j < 18; j += 6 {
					sum += p.k[18*i+j]
				}
			}
			want := 0.2 * 3
			if c > 2 {
				want *= 0.04 / 12
			}
			near(t, mass, sum, want, 1e-12)
		}
	}
}

// The shears of a strip in cylindrical bending, also in rotated axes, where they
// come from Mx, My and Mxy.
func TestShellShear(t *testing.T) {
	g := grid(20, 2, false, flat(10, 1))
	for _, a := range []float64{0, 30, 75} {
		c, s := math.Cos(a*math.Pi/180), math.Sin(a*math.Pi/180)
		r := solve(t, g.model(1e6, 0, 0.1, fmt.Sprintf(`"properties":[{"elements":"all","orientation":[%g,%g,0]}],
		"supports":[{"nodes":{"x":0},"fix":"fixed"}],"loads":[{"boundary":{"x":10},"qz":-4}]`, c, s)))
		for k := 10; k < 30; k++ {
			qx, qy := *r.Shells.Qx[k], *r.Shells.Qy[k]
			near(t, "Q along the strip", c*qx-s*qy, -4, 0.002)
		}
	}
}

// In-plane bending: the recovery gives the linear variation across the depth.
func TestShellInPlaneStress(t *testing.T) {
	g := grid(32, 8, false, flat(32, 8))
	var loads []string
	for j := 0; j <= 8; j++ { // σ = y − 4 at the end
		w := 1.0
		if j == 0 || j == 8 {
			w = 0.5 - 1.0/24
		}
		loads = append(loads, fmt.Sprintf(`{"nodes":%d,"fx":%g}`, 33*j+32, float64(j-4)*w))
	}
	r := solve(t, g.model(1000, 0, 1, `"supports":[`+onlyMembrane+`,{"nodes":{"x":0},"fix":["ux","rz"]},{"nodes":0,"fix":["uy"]}],"loads":[`+strings.Join(loads, ",")+`]`))
	worst, constant := 0.0, 0.0
	for j := range 8 {
		for _, k := range []int{2 * (32*j + 16), 2*(32*j+16) + 1} {
			for c, n := range g.elems[k] {
				want := g.nodes[n][1] - 4
				worst = math.Max(worst, math.Abs(r.Shells.Nx[k][c]-want))
				constant = math.Max(constant, math.Abs(r.Shells.Nx[k][3]-want))
			}
		}
	}
	t.Logf("corner error %.3f, with the mean of the element %.3f (stress range ±4)", worst, constant)
	if worst > 0.6*constant {
		t.Errorf("the corner stresses are not recovered: %g", worst)
	}
}

// The smoothed stresses are averages within a surface, never across a fold or
// a change of thickness.
func TestShellSmoothing(t *testing.T) {
	nodes := `[[0,0,0],[1,0,0],[2,0,0],[0,1,0],[1,1,0]]`
	one := `"sections":{"s":{"t":0.1}}`
	run := func(z string, sections string) *Result {
		n := strings.Replace(nodes, "[2,0,0]", "[2,0,"+z+"]", 1)
		return solve(t, `{"problem":"structural","elemType":"SHELL3D","nodes":`+n+`,"elements":[[0,1,3],[1,2,4]],
		"materials":{"m":{"E":1000,"nu":0}},`+sections+`,"supports":[{"nodes":"all","fix":"fixed"},{"nodes":3,"fix":{"uy":0.01}},{"nodes":4,"fix":{"uy":0.03}}]}`)
	}
	mixes := func(r *Result) bool { // node 1 is corner 1 of the first and 0 of the second
		return math.Abs(r.Shells.Mid.Smoothed[0][1]-r.Shells.Mid.VonMises[0][1]) > 1e-6
	}
	if !mixes(run("0", one)) {
		t.Error("neighbours in a plane are averaged")
	}
	if mixes(run("2", one)) {
		t.Error("averaged across a fold")
	}
	if mixes(run("0", `"sections":{"s":{"t":0.1},"b":{"t":0.2}},"properties":[{"elements":0,"section":"s"},{"elements":1,"section":"b"}]`)) {
		t.Error("averaged across a change of thickness")
	}
}

// Default local axes: x horizontal (global Z × z) on a wall, so neighbours round a tank agree; global X when level.
func TestShellDefaultAxes(t *testing.T) {
	m := &Model{Nodes: []vec3{{1, 0, 0}, {0, 1, 0}, {1, 0, 1}, {0, 0, 0}, {1, 0, 0.0001}}}
	wall := &element{nodes: []int{0, 1, 2}}
	g, why := newShellGeometry(m, wall)
	if g == nil {
		t.Fatal(why)
	}
	z, x, y := g.axes[2], g.axes[0], g.axes[1]
	if math.Abs(x[2]) > 1e-12 || math.Abs(x.dot(vec3{0, 0, 1}.cross(z))-math.Hypot(z[0], z[1])) > 1e-12 || y[2] <= 0 {
		t.Errorf("wall axes x %v y %v z %v", x, y, z)
	}
	level := &element{nodes: []int{3, 0, 1}}
	if g, _ := newShellGeometry(m, level); g == nil || g.axes[0] != (vec3{1, 0, 0}) {
		t.Errorf("level axes %v", g)
	}
}

// membraneA is E·t/(1 − ν²)… of an isotropic membrane.
func membraneA(e, nu, t float64) (a [3][3]float64) {
	d := planeStress(e, nu)
	for i := range d {
		for j := range d {
			a[i][j] = d[i][j] * t
		}
	}
	return a
}
