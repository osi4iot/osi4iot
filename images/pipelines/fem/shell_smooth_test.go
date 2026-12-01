package fem

import (
	"context"
	"math"
	"testing"
)

// The forces of the shells that the viewer draws are continuous in a plane and not across
// a fold, and the average keeps what is exact.
func TestShellsSmoothed(t *testing.T) {
	solve := func(text string) (*Model, *Result, *ViewerExport) {
		t.Helper()
		m, err := ParseJSON([]byte(text))
		if err != nil {
			t.Fatal(err)
		}
		r, err := Solve(context.Background(), m, Options{})
		if err != nil {
			t.Fatal(err)
		}
		x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"thickness": false})
		if err != nil {
			t.Fatal(err)
		}
		return m, r, x
	}
	fields := []string{"Shell_Nx", "Shell_Ny", "Shell_Nxy", "Shell_Mx", "Shell_My", "Shell_Mxy", "Shell_Qx", "Shell_Qy", "Shell_Von_Mises"}
	// the values of a field at each point of the mesh, one for each element
	at := func(x *ViewerExport, field string) map[int][]float64 {
		t.Helper()
		out := map[int][]float64{}
		for _, mesh := range x.Results.MeshResults {
			f, ok := mesh.ResultFields[field]
			if !ok {
				t.Fatal("no " + field)
			}
			for i, v := range f.ModalValues[field+"__1"].Array {
				p := mesh.ElemConnectivities.Array[i]
				out[p] = append(out[p], v)
			}
		}
		return out
	}
	jump := func(values map[int][]float64) (jump float64) {
		biggest := 0.0
		for _, list := range values {
			for _, v := range list {
				jump, biggest = max(jump, math.Abs(v-list[0])), max(biggest, math.Abs(v))
			}
		}
		return jump / biggest
	}
	const plate = `{"problem":"structural","mesh":{"rect":{"lx":1,"ly":1,"nx":8,"ny":8,"elemType":"SHELL3D"}},
"materials":{"m":{"E":210e9,"nu":0.3}},"sections":{"s":{"t":0.01}},"supports":[{"nodes":"all","fix":["rz"]},
{"nodes":{"union":[{"union":["left","right"]},{"union":["bottom","top"]}]},"fix":"pinned"}],"loads":[{"elements":"all","p":-1000},{"nodes":{"near":[0.5,0.25,0]},"fx":500}]}`
	m, r, x := solve(plate)
	for _, f := range fields {
		if j := jump(at(x, f)); j > 1e-9 {
			t.Errorf("%s jumps %g", f, j)
		}
	}
	// the moments of the elements do jump: the result has them as they are
	worst := 0.0
	for k := range r.Shells.Mx {
		worst = max(worst, math.Abs(r.Shells.Mx[k][0]-r.Shells.smooth[3][k][0]))
	}
	if worst < 1 {
		t.Error("there was nothing to smooth")
	}
	// the centre of the plate: 0.0479 p a², better than with any of its elements
	centre, err := m.SelectNodes(map[string]any{"near": []any{0.5, 0.5, 0.0}})
	if err != nil {
		t.Fatal(err)
	}
	for k, el := range m.elems {
		for i, n := range el.nodes {
			if n == centre[0] && math.Abs(math.Abs(r.Shells.smooth[3][k][i])-47.9) > 1.5 {
				t.Errorf("Mx at the centre: %g", r.Shells.smooth[3][k][i])
			}
		}
	}
	// a constant state stays as it is, whatever the axes of each element
	_, r, _ = solve(`{"problem":"structural","mesh":{"rect":{"lx":2,"ly":1,"nx":4,"ny":2,"elemType":"SHELL3D"}},"materials":{"m":{"E":1e9,"nu":0}},
"sections":{"s":{"t":0.1}},"properties":[{"elements":"all","section":"s","material":"m"},{"elements":[0,3,5,8,11],"orientation":[0.6,0.8,0],"section":"s","material":"m"}],
"supports":[{"nodes":"left","fix":["ux"]},{"nodes":"all","fix":["uy","uz","rx","ry","rz"]}],"loads":[{"boundary":"right","qx":7}]}`)
	for c := 0; c < 3; c++ {
		for k, list := range [][][]float64{r.Shells.Nx, r.Shells.Ny, r.Shells.Nxy}[c] {
			for i := 0; i < 3; i++ {
				near(t, shellNames[c], r.Shells.smooth[c][k][i], list[i], 1e-6)
			}
		}
	}
	// an L of two plates: they are not averaged across the fold
	m, r, _ = solve(`{"problem":"structural","elemType":"SHELL3D","nodes":[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[1,0,1],[1,1,1]],
"elements":[[0,1,2],[0,2,3],[1,4,5],[1,5,2]],"materials":{"m":{"E":1e9,"nu":0.3}},"sections":{"s":{"t":0.05}},
"supports":[{"nodes":[0,3],"fix":"fixed"}],"loads":[{"nodes":[4,5],"fz":-100},{"nodes":4,"fx":30}]}`)
	for k, el := range m.elems {
		for i, n := range el.nodes {
			list := []int{}
			for j, other := range m.elems {
				for _, o := range other.nodes {
					if o == n && (j < 2) == (k < 2) {
						list = append(list, j)
					}
				}
			}
			if len(list) == 1 {
				near(t, "alone", r.Shells.smooth[3][k][i], r.Shells.Mx[k][i], 1e-9)
			}
		}
	}
	// and the thickness and the material are also limits
	a, b := m.elems[0], *m.elems[1]
	if !continues(a, &b) || continues(a, m.elems[2]) {
		t.Error("the plane")
	}
	sec, mat := *b.sec, *b.mat
	sec.T = 0.1
	b.sec = &sec
	if continues(a, &b) {
		t.Error("the thickness")
	}
	b.sec, b.mat = a.sec, &mat
	if continues(a, &b) {
		t.Error("the material")
	}
}

// The heat flux of the shells is drawn continuous in a plane, and not across a fold.
func TestShellFluxSmoothed(t *testing.T) {
	const rest = `"problem":"thermal","materials":{"m":{"k":5}},"sections":{"s":{"t":0.1}}`
	m, r := solved(t, `{`+rest+`,"mesh":{"rect":{"lx":1,"ly":1,"nx":6,"ny":6,"elemType":"SHELL3D"}},
"temperatures":[{"nodes":"left","T":0}],"loads":[{"elements":"all","qv":100},{"nodes":{"near":[0.5,0.5,0]},"Q":3}]}`)
	sh := r.Shells
	first := map[int][2]float64{}
	worst := 0.0
	for k, el := range m.elems {
		for i, n := range el.nodes {
			g := el.shell.axes[0].scale(sh.smoothF[0][k][i]).add(el.shell.axes[1].scale(sh.smoothF[1][k][i]))
			if v, ok := first[n]; ok {
				near(t, "qx", g[0], v[0], 1e-9)
				near(t, "qy", g[1], v[1], 1e-9)
			}
			first[n] = [2]float64{g[0], g[1]}
			worst = max(worst, math.Abs(sh.smoothF[0][k][i]-*sh.Fx[k]))
		}
	}
	if worst < 1 {
		t.Error("there was nothing to smooth")
	}
	// it is what the viewer draws
	x, err := ExportViewer(context.Background(), m, Options{}, map[string]any{"thickness": false})
	if err != nil {
		t.Fatal(err)
	}
	for c, name := range []string{"Shell_Flux_X", "Shell_Flux_Y"} {
		v := x.Results.MeshResults[0].ResultFields[name].ModalValues[name+"__1"].Array
		for k := range m.elems {
			for i := 0; i < 3; i++ {
				near(t, name, v[3*k+i], sh.smoothF[c][k][i], 1e-4)
			}
		}
	}
	// a uniform flux stays as it is, also on both sides of a fold, where it changes of direction
	m, r = solved(t, `{`+rest+`,"elemType":"SHELL3D","nodes":[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[1,0,1],[1,1,1]],
"elements":[[0,1,2],[0,2,3],[1,4,5],[1,5,2]],"temperatures":[{"nodes":[0,3],"T":2},{"nodes":[4,5],"T":0}]}`)
	for k := range m.elems {
		for i := 0; i < 3; i++ {
			near(t, "x", r.Shells.smoothF[0][k][i], *r.Shells.Fx[k], 1e-9)
			near(t, "y", r.Shells.smoothF[1][k][i], *r.Shells.Fy[k], 1e-9)
		}
	}
}
