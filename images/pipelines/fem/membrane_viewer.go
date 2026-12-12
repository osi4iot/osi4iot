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
	x, r, err := buildMembraneViewer(ctx, m, opt, options)
	if err != nil {
		return nil, err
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

// buildMembraneViewer solves a membrane model (or takes the result the script just found) and builds its meshes,
// for the file of the viewer or for a message (UpdateViewer).
func buildMembraneViewer(ctx context.Context, m *Model, opt Options, options any) (*viewerExporter, *Result, error) {
	p, err := readViewerOptions(options)
	if err != nil {
		return nil, nil, err
	}
	if p.hasTime {
		return nil, nil, &ValidationError{[]FieldError{{"options.time", "only applies to a direct or thermal transient"}}}
	}
	r := takeMembrane(m) // solved just now by the script
	if r == nil {
		if r, err = Solve(ctx, m, opt); err != nil {
			return nil, nil, err
		}
	}
	// the states written: the result, or, animated, the fabric as cut (unstressed), inflated and under every load;
	// in the dynamics, the frames it kept, at their times
	states := []*Result{r}
	var times []float64
	switch {
	case p.animation != nil && r.frames != nil:
		states, times = r.frames, r.frameTimes
	case p.animation != nil:
		states = []*Result{nil}
		if r.inflated != nil {
			states = append(states, r.inflated)
		}
		states = append(states, r)
	}
	ns := len(states)
	mm := m.mem
	x := &viewerExporter{m: m, s: &system{m: m, per: 3}, p: p, plain: true, states: make([]viewerState, ns)}
	for i := range x.states {
		x.states[i] = viewerState{r: r}
	}
	disp := func(st *Result, n int) vec3 {
		if st == nil {
			return vec3{}
		}
		return vec3{st.Nodes["ux"][n], st.Nodes["uy"][n], st.Nodes["uz"][n]}
	}
	value := func(st *Result, list func(*Result) []*float64, k int) float64 {
		if st == nil || st.Membranes == nil {
			return 0
		}
		if l := list(st); k < len(l) && l[k] != nil {
			return *l[k]
		}
		return 0
	}
	n1 := func(r *Result) []*float64 { return r.Membranes.N1 }
	n2 := func(r *Result) []*float64 { return r.Membranes.N2 }
	state := func(r *Result) []*float64 { return r.Membranes.State }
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
				for s, st := range states {
					fabric.displace(s, disp(st, n))
				}
			}
			q[a] = i
		}
		fabric.triangle(q[0], q[1], q[2])
		for range 3 {
			for s, st := range states {
				fabric.push(fabric.onVertex, "Membrane_N1", s, value(st, n1, k))
				fabric.push(fabric.onVertex, "Membrane_N2", s, value(st, n2, k))
				fabric.push(fabric.onVertex, "Membrane_State", s, value(st, state, k))
			}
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
				for s, st := range states {
					cables.displace(s, disp(st, n))
				}
			}
		}
		T := make([]float64, ns)
		for s, st := range states {
			if st != nil && st.Elements != nil && k < len(st.Elements.N) && len(st.Elements.N[k]) > 0 {
				T[s] = st.Elements.N[k][0]
			}
		}
		for c := range 4 {
			c2 := (c + 1) % 4
			cables.triangle(at[0][c], at[0][c2], at[1][c2])
			cables.triangle(at[0][c], at[1][c2], at[1][c])
			for range 6 {
				for s := range states {
					cables.push(cables.onVertex, "Cable_Tension", s, T[s])
				}
			}
		}
	}
	// fields every mesh has (the viewer needs them all in each one): zeros where they do not apply
	for _, v := range x.meshes {
		for _, f := range membraneViewerFields {
			if v.onVertex[f.ResultName] == nil {
				z := make([][]float64, ns)
				for s := range z {
					z[s] = make([]float64, len(v.vertices))
				}
				v.onVertex[f.ResultName] = z
			}
		}
	}
	// each state is a "mode" of the file, written at its size; what is shown first is the last, and the colour
	// ranges are those of all of them, so that the frames can be compared
	x.scales, x.coefs = make([]float64, ns), make([]float64, ns)
	for s := range states {
		x.scales[s] = 1
		q := make([]float64, ns)
		q[s] = 1
		x.combos = append(x.combos, q)
	}
	x.coefs[ns-1] = 1
	if a := p.animation; a != nil {
		anim := &ViewerAnimation{Kind: "transient", Loop: a.loop, Duration: a.duration}
		for s := range states {
			f := make([]float64, ns)
			f[s] = 1
			anim.Frames = append(anim.Frames, f)
			if times != nil {
				anim.Times = append(anim.Times, times[s])
			} else {
				anim.Times = append(anim.Times, float64(s))
			}
		}
		if anim.Duration == 0 {
			anim.Duration = 6
		}
		x.animation = anim
	}
	return x, r, nil
}
