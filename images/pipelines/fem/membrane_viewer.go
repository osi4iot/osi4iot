package fem

import (
	"context"
	"encoding/base64"
	"math"
)

// The viewer of a membrane analysis: the fabric as one mesh, with the displacements at its nodes and its forces per
// width and its state on each triangle, and the cables as thin square prisms with their tension. The geometry is the
// one given (the cut fabric): the viewer adds the displacements, inflation included.

// membraneViewerFields are the fields of a membrane analysis, after those of fieldOrder.
var membraneViewerFields = []ViewerField{
	{ResultName: "Membrane_N1", Units: "N/m", Description: "larger principal force per width of the fabric"},
	{ResultName: "Membrane_N2", Units: "N/m", Description: "smaller principal force per width of the fabric (about 0 where it wrinkles)"},
	{ResultName: "Membrane_State", Units: "", Description: "0 taut, 1 wrinkled, 2 slack"},
	{ResultName: "Cable_Tension", Units: "N"},
}

func exportMembraneViewer(ctx context.Context, m *Model, opt Options, options any) (*ViewerExport, error) {
	p, err := readViewerOptions(options)
	if err != nil {
		return nil, err
	}
	switch {
	case p.animation != nil:
		return nil, &ValidationError{[]FieldError{{"options.animation", "a membrane analysis has one state: there is nothing to animate"}}}
	case p.hasTime:
		return nil, &ValidationError{[]FieldError{{"options.time", "only applies to a direct or thermal transient"}}}
	}
	r := takeMembrane(m) // solved just now by the script
	if r == nil {
		if r, err = Solve(ctx, m, opt); err != nil {
			return nil, err
		}
	}
	mm := m.mem
	x := &viewerExporter{m: m, s: &system{m: m, per: 3}, p: p, plain: true, states: []viewerState{{r: r}},
		scales: []float64{1}, coefs: []float64{1}, combos: [][]float64{{1}}}
	disp := func(n int) vec3 { return vec3{r.Nodes["ux"][n], r.Nodes["uy"][n], r.Nodes["uz"][n]} }
	value := func(list []*float64, k int) float64 {
		if k < len(list) && list[k] != nil {
			return *list[k]
		}
		return 0
	}
	// the fabric: a point per node
	var fabric *viewerMesh
	pointOf := map[int]int{}
	for k := range mm.el {
		e := &mm.el[k]
		if e.cable {
			continue
		}
		if fabric == nil {
			fabric = x.mesh("_membranes")
		}
		var q [3]int
		for a, n := range e.n {
			i, ok := pointOf[n]
			if !ok {
				i = fabric.point(m.Nodes[n])
				pointOf[n] = i
				fabric.displace(0, disp(n))
			}
			q[a] = i
		}
		fabric.triangle(q[0], q[1], q[2])
		for range 3 {
			fabric.push(fabric.onVertex, "Membrane_N1", 0, value(r.Membranes.N1, k))
			fabric.push(fabric.onVertex, "Membrane_N2", 0, value(r.Membranes.N2, k))
			fabric.push(fabric.onVertex, "Membrane_State", 0, value(r.Membranes.State, k))
		}
	}
	// the cables: square prisms, of the radius asked for or 1/500 of the size of the structure
	radius := p.radius
	if radius <= 0 {
		lo, hi := m.bounds()
		radius = hi.sub(lo).norm() / 500
	}
	var cables *viewerMesh
	for k := range mm.el {
		e := &mm.el[k]
		if !e.cable {
			continue
		}
		if cables == nil {
			cables = x.mesh("_cables")
		}
		a, b := m.Nodes[e.n[0]], m.Nodes[e.n[1]]
		d := b.sub(a)
		L := d.norm()
		if L == 0 {
			continue
		}
		d = d.scale(1 / L)
		up := vec3{0, 0, 1}
		if math.Abs(d[2]) > 0.9 {
			up = vec3{1, 0, 0}
		}
		s1 := d.cross(up)
		s1 = s1.scale(radius / s1.norm())
		s2 := d.cross(s1)
		corners := [4]vec3{s1, s2, s1.scale(-1), s2.scale(-1)}
		var at [2][4]int
		for end, n := range []int{e.n[0], e.n[1]} {
			for c, off := range corners {
				at[end][c] = cables.point(m.Nodes[n].add(off))
				cables.displace(0, disp(n))
			}
		}
		T := 0.0
		if k < len(r.Elements.N) && len(r.Elements.N[k]) > 0 {
			T = r.Elements.N[k][0]
		}
		for c := range 4 {
			c2 := (c + 1) % 4
			cables.triangle(at[0][c], at[0][c2], at[1][c2])
			cables.triangle(at[0][c], at[1][c2], at[1][c])
			for range 6 {
				cables.push(cables.onVertex, "Cable_Tension", 0, T)
			}
		}
	}
	// fields every mesh has (the viewer needs them all in each one): zeros where they do not apply
	for _, v := range x.meshes {
		for _, f := range membraneViewerFields {
			if v.onVertex[f.ResultName] == nil {
				v.onVertex[f.ResultName] = [][]float64{make([]float64, len(v.vertices))}
			}
		}
	}
	res, err := x.write()
	if err != nil {
		return nil, err
	}
	glb, err := x.glb()
	if err != nil {
		return nil, err
	}
	return &ViewerExport{GLB: base64.StdEncoding.EncodeToString(glb), Results: res, Result: r,
		Layout: ViewerLayout{Meshes: len(x.meshes), Fields: len(res.Metadata.ResultFields), ModeScales: x.scales}}, nil
}
