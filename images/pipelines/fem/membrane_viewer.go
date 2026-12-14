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
	{ResultName: "Membrane_Stretch", Units: "", Description: "the largest principal stretch of a rubber (neo-Hookean): its length now over its length as cut"},
}

func exportMembraneViewer(ctx context.Context, m *Model, opt Options, options any) (*ViewerExport, error) {
	x, r, err := buildMembraneViewer(ctx, m, opt, options, autoStateFrames)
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
// for the file of the viewer or for a message (UpdateViewer). Results with steps are animated unless animation is
// false: without being asked, with at most `most` frames (none if less than 3).
func buildMembraneViewer(ctx context.Context, m *Model, opt Options, options any, most int) (*viewerExporter, *Result, error) {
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
	if p.animation == nil && !p.still && (len(r.frames) > 1 || len(r.inflation) > 1) && most >= 3 {
		p.animation, p.auto = &viewerAnimationOptions{loop: true, frames: most}, true
	}
	switch {
	case p.animation != nil && r.frames != nil:
		states, times = r.frames, r.frameTimes
		if p.auto && len(states) > most {
			states, times = nil, nil
			for i := range most {
				k := int(math.Round(float64(i) * float64(len(r.frames)-1) / float64(most-1)))
				states, times = append(states, r.frames[k]), append(times, r.frameTimes[k])
			}
		}
	case p.animation != nil:
		states = []*Result{nil}
		if len(r.inflation) > 0 { // the steps of analysis.increments
			steps := append([]*Result{nil}, r.inflation...)
			n := len(steps)
			if f := p.animation.frames; f > 0 {
				n = min(n, f)
			}
			states = states[:0]
			for i := range n {
				states = append(states, steps[int(math.Round(float64(i)*float64(len(steps)-1)/float64(max(1, n-1))))])
			}
			if r.loaded {
				states = append(states, r)
			}
			break
		}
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
	stretch := func(r *Result) []*float64 { return r.Membranes.Stretch }
	// the model and, with options.mirror, its images in its planes of symmetry: a sign per axis, the signs of the
	// displacements too
	images := []vec3{{1, 1, 1}}
	for d, on := range p.mirror {
		if !on {
			continue
		}
		if err := mirrored(m, d); err != nil {
			return nil, nil, err
		}
		for _, im := range images {
			im[d] = -1
			images = append(images, im)
		}
	}
	reflect := func(im, v vec3) vec3 { return vec3{im[0] * v[0], im[1] * v[1], im[2] * v[2]} }
	// the fabric: a point per node (a node held on a plane of symmetry is the same in its image)
	var fabric *viewerMesh
	type pointKey struct {
		node  int
		image vec3
	}
	pointOf := map[pointKey]int{}
	for kk := range len(images) * len(mm.el) {
		im, k := images[kk/len(mm.el)], kk%len(mm.el)
		e := &mm.el[k]
		if e.cable {
			continue
		}
		if fabric == nil {
			fabric = x.mesh("_membranes")
		}
		var q [3]int
		for a, n := range e.n {
			key := pointKey{n, im}
			for d := range 3 {
				if mm.fixed[n][d] && m.Nodes[n][d] == 0 {
					key.image[d] = 1
				}
			}
			i, ok := pointOf[key]
			if !ok {
				i = fabric.point(reflect(im, m.Nodes[n]))
				pointOf[key] = i
				for s, st := range states {
					fabric.displace(s, reflect(im, disp(st, n)))
				}
			}
			q[a] = i
		}
		if im[0]*im[1]*im[2] < 0 { // an image turns the other way round
			q[1], q[2] = q[2], q[1]
		}
		fabric.triangle(q[0], q[1], q[2])
		for range 3 {
			for s, st := range states {
				fabric.push(fabric.onVertex, "Membrane_N1", s, value(st, n1, k))
				fabric.push(fabric.onVertex, "Membrane_N2", s, value(st, n2, k))
				fabric.push(fabric.onVertex, "Membrane_State", s, value(st, state, k))
				if mm.rubber {
					l := 1.0 // as cut
					if st != nil {
						l = value(st, stretch, k)
					}
					fabric.push(fabric.onVertex, "Membrane_Stretch", s, l)
				}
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
	for kk := range len(images) * len(mm.el) {
		im, k := images[kk/len(mm.el)], kk%len(mm.el)
		e := &mm.el[k]
		if !e.cable {
			continue
		}
		if cables == nil {
			cables = x.mesh("_cables")
		}
		a, b := reflect(im, m.Nodes[e.n[0]]), reflect(im, m.Nodes[e.n[1]])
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
				at[end][c] = cables.point(reflect(im, m.Nodes[n]).add(off))
				for s, st := range states {
					cables.displace(s, reflect(im, disp(st, n)))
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
			cables.part(at[0][c], at[0][c2], at[1][c2], 1|2)
			cables.part(at[0][c], at[1][c2], at[1][c], 2|4)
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
			if f.ResultName == "Membrane_Stretch" && !mm.rubber {
				continue
			}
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
		x.animation, x.shots = anim, true
	}
	return x, r, nil
}

// mirrored checks that the plane x, y or z = 0 (d) is one of symmetry of the model: all of it on one side.
func mirrored(m *Model, d int) error {
	lo, hi := m.bounds()
	tol := 1e-9 * hi.sub(lo).norm()
	if lo[d] < -tol && hi[d] > tol {
		return &ValidationError{[]FieldError{{"options.mirror", "the model is on both sides of " + string("xyz"[d]) + " = 0: it is not half of a symmetric one"}}}
	}
	return nil
}
