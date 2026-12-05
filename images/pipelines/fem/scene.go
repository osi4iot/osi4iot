package fem

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
)

// FromScene idealises the solids of a 3D scene (a glb, as Blender exports it) as a structure (FORMAT.md §13):
//
//   - a slender solid, k times longer than its section (k = SceneOptions.Slenderness, 10 by default), is a FRAME3D
//     bar on its axis, with a rect, circle or tube section;
//   - a thin one, k times wider than thick, is a SHELL3D plate on its mid-plane, meshed with a grid of triangles;
//   - any other one is a rigid block: a node at its centre, with its mass, joined rigidly to what it touches.
//
// Solids that touch give joined elements: a bar that ends at another bar or at a plate is taken to its axis or its
// mid-plane (centre-line model); one that touches another laterally is joined to it with a rigid offset; a plate
// that reaches another is extended to their common line, where both meshes share their nodes; a block joins with
// rigid offsets (bars) or very stiff arms (plates). The model has no supports, loads or analysis: who asks adds them.
//
// The first version (MVP) takes straight prisms and flat plates; a plate that is not a rectangle keeps the cells of
// its grid that fall inside it, and joints that are not parallel to the edges of a plate are joined at points.

// SceneOptions are the choices of FromScene.
type SceneOptions struct {
	// Slenderness is k: a bar is k times longer than the largest size of its section, a plate k times wider than
	// thick (10 when 0).
	Slenderness float64 `json:"slenderness,omitempty"`
	// ShellSize is the side of the cells of the plates (m); 0: a sixth of the shorter side of each plate.
	ShellSize float64 `json:"shellSize,omitempty"`
	// Tolerance is the gap between two solids that still joins them (m); 0: a tenth of the thinner of the two.
	Tolerance float64 `json:"tolerance,omitempty"`
	// Roles gives the role of some objects, by name: frame, shell, rigid or ignore (also the custom property fem_role
	// of the object, in the glTF extras).
	Roles map[string]string `json:"roles,omitempty"`
	// Materials gives the material of the model for a material of the scene or an object, by name: a name of the
	// table of materials (S275, HA-25, C24…) or an object {E, nu, rho…}.
	Materials map[string]any `json:"materials,omitempty"`
}

// SceneModel is the structure of a scene: a model (FORMAT.md §2) without supports or loads, and what was done.
type SceneModel struct {
	Model  map[string]any `json:"model"`
	Report SceneReport    `json:"report"`
}

// SceneReport tells how each object was taken and what is missing.
type SceneReport struct {
	Objects []SceneObject `json:"objects"`
	Joints  []SceneJoint  `json:"joints"`
	// Materials: each material of the model and what it is ("" when it is not known: the model cannot be solved
	// until it is given).
	Materials map[string]string `json:"materials"`
	// Missing are the materials and thicknesses still to give.
	Missing  []string `json:"missing,omitempty"`
	Warnings []string `json:"warnings,omitempty"`
	Nodes    int      `json:"nodes"`
	Elements int      `json:"elements"`
}

// SceneObject is an object of the scene in the model.
type SceneObject struct {
	Name     string     `json:"name"`
	Role     string     `json:"role"` // frame, shell, rigid, ignored
	Size     [3]float64 `json:"size"` // of its box, from the largest
	Section  any        `json:"section,omitempty"`
	Material string     `json:"material,omitempty"` // of the model
	Elements int        `json:"elements,omitempty"`
	Joined   []string   `json:"joined,omitempty"`
	Note     string     `json:"note,omitempty"`
}

// SceneJoint is a joint between two objects.
type SceneJoint struct {
	A    string     `json:"a"`
	B    string     `json:"b"`
	Kind string     `json:"kind"` // e.g. frame-shell
	At   [3]float64 `json:"at"`
}

const (
	sceneMaxObjects   = 400
	sceneMaxNodes     = 30000
	sceneRigidFactor  = 1000.0 // stiffness of the rigid arms, over that of the stiffest material
	sceneMaxIteration = 40
)

// FromScene reads a glb and idealises its solids as a structure.
func FromScene(glb []byte, opts SceneOptions) (*SceneModel, error) {
	meshes, err := readGLB(glb)
	if err != nil {
		return nil, err
	}
	if opts.Slenderness == 0 {
		opts.Slenderness = 10
	}
	if opts.Slenderness < 1 || opts.ShellSize < 0 || opts.Tolerance < 0 {
		return nil, errors.New("slenderness must be at least 1, and shellSize and tolerance not negative")
	}
	b := &sceneBuilder{opts: opts, reg: map[[3]int64][]int{}}
	return b.build(meshes)
}

// sobj is an object of the scene, as it is idealised.
type sobj struct {
	name   string
	mesh   *sceneMesh
	role   string // frame, shell, rigid, ignore
	c      vec3
	ax     [3]vec3    // its box: ax[0] along the largest size
	half   [3]float64 // half sizes along ax
	vol    float64    // of the mesh; NaN when it is not closed
	notes  []string
	joined map[string]bool
	mat    string // material of the model
	elems  []int
	nodes  map[int]bool

	// frame: its axis from a to b, and the points where it is joined
	a, b    vec3
	sec     map[string]any
	secHalf float64 // the largest half size of the section
	chain   []chainPoint

	// shell: the rectangle [lo, hi] of its mid-plane, in the axes ax[0], ax[1] from c
	lo, hi   [2]float64
	rect     [2][2]float64 // the rectangle before it was extended
	t        float64
	foot     [][3][2]float64 // where the plate is, when it is not its rectangle
	h        float64
	forced   [2][]float64    // coordinates of lines that must be there (along ax[0]: lines u = const)
	suppress [2][][2]float64 // spans where the uniform lines give way to the stations of a joint
	lines    [2][]float64
	grid     map[[2]int]int // node of each point of the grid in use

	// rigid: its node
	master int
}

func (o *sobj) length() float64 { return o.b.sub(o.a).norm() }
func (o *sobj) dir() vec3 {
	d := o.b.sub(o.a)
	return d.scale(1 / d.norm())
}
func (o *sobj) at(s float64) vec3 { return o.a.add(o.dir().scale(s)) }
func (o *sobj) size() [3]float64 {
	return [3]float64{2 * o.half[0], 2 * o.half[1], 2 * o.half[2]}
}

// plane coordinates of a point, and back (shells)
func (o *sobj) uv(p vec3) [2]float64 {
	d := p.sub(o.c)
	return [2]float64{d.dot(o.ax[0]), d.dot(o.ax[1])}
}
func (o *sobj) point(u, v float64) vec3 { return o.c.add(o.ax[0].scale(u)).add(o.ax[1].scale(v)) }

// chainPoint is a point of a bar: a node, at s from a; nil jp: an end of its own.
type chainPoint struct {
	s    float64
	jp   int // -1: none
	node int // -1: from the joint point
}

// jpoint is a point where objects are joined: their elements share a node, or reach it with rigid offsets or arms.
type jpoint struct {
	frames []frameAt
	shells []shellAt
	block  *sobj
	node   int
}

type frameAt struct {
	o *sobj
	s float64
}

type shellAt struct {
	o    *sobj
	u, v float64
}

// lineJoint is a line shared by two plates: from O along e, between l1 and l2.
type lineJoint struct {
	A, B   *sobj
	O, e   vec3
	l1, l2 float64
}

// stiffener is a bar along a plate, joined to its nodes along the line of the plate (along its axis k, at coordinate
// coord of the other one, between from and to).
type stiffener struct {
	F, S     *sobj
	k        int
	coord    float64
	from, to float64
}

type sceneBuilder struct {
	opts    SceneOptions
	objs    []*sobj
	byName  map[string]*sobj
	size    float64 // diagonal of the scene
	merge   float64 // nodes closer than this are one
	nodes   []vec3
	reg     map[[3]int64][]int
	jps     []*jpoint
	parent  []int
	lines   []*lineJoint
	stiff   []*stiffener
	arms    [][2]int // rigid arms between two nodes
	touches [][2]*sobj
	elems   [][]int
	types   []string
	offsets map[int][2]vec3
	report  SceneReport
}

func (b *sceneBuilder) warn(format string, args ...any) {
	b.report.Warnings = append(b.report.Warnings, fmt.Sprintf(format, args...))
}

func (b *sceneBuilder) build(meshes []sceneMesh) (*SceneModel, error) {
	b.byName = map[string]*sobj{}
	lo, hi := vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for i := range meshes {
		m := &meshes[i]
		if t, _ := m.extras["type"].(string); t == "femObject" || t == "sensor" {
			continue // FEM results and sensors of the viewer: not solids
		}
		name := m.name
		for k := 2; b.byName[name] != nil; k++ {
			name = fmt.Sprintf("%s_%d", m.name, k)
		}
		o := &sobj{name: name, mesh: m, joined: map[string]bool{}, nodes: map[int]bool{}, master: -1}
		b.byName[name] = o
		b.objs = append(b.objs, o)
		for _, p := range m.points {
			for k := 0; k < 3; k++ {
				lo[k], hi[k] = math.Min(lo[k], p[k]), math.Max(hi[k], p[k])
			}
		}
	}
	if len(b.objs) == 0 {
		return nil, errors.New("the scene has no solids (objects with a mesh of triangles)")
	}
	if len(b.objs) > sceneMaxObjects {
		return nil, fmt.Errorf("the scene has %d objects: at most %d are idealised", len(b.objs), sceneMaxObjects)
	}
	b.size = hi.sub(lo).norm()
	if b.size == 0 {
		return nil, errors.New("the scene has no size")
	}
	b.merge = 1e-6 * b.size
	for name := range b.opts.Roles {
		if b.byName[name] == nil {
			b.warn("roles: there is no object %q", name)
		}
	}
	for _, o := range b.objs {
		b.classify(o)
	}
	b.orientShells(lo.add(hi).scale(0.5))
	b.findJoints()
	b.mergeAlongFrames()
	if err := b.meshShells(); err != nil {
		return nil, err
	}
	b.resolve()
	b.meshFrames()
	b.blockArms()
	if len(b.nodes) > sceneMaxNodes {
		return nil, fmt.Errorf("the structure has %d nodes: at most %d (give a larger shellSize)", len(b.nodes), sceneMaxNodes)
	}
	return b.model(), nil
}

// classify finds the box of an object and its role.
func (b *sceneBuilder) classify(o *sobj) {
	m := o.mesh
	o.ax, o.c, o.half = bestBox(m)
	o.vol = meshVolume(m, b.merge)
	d := o.size()
	role := b.opts.Roles[o.name]
	if role == "" {
		role, _ = m.extras["fem_role"].(string)
	}
	role = strings.ToLower(strings.TrimSpace(role))
	k := b.opts.Slenderness
	switch role {
	case "frame", "shell", "rigid", "ignore":
	case "":
		switch {
		case d[0] == 0:
			role = "ignore"
			o.notes = append(o.notes, "it has no size")
		case d[0] >= k*d[1]*(1-1e-4): // (the noise of float32 coordinates: a column of 3 × 0.3 m is a bar)
			role = "frame"
		case d[1] >= k*d[2]*(1-1e-4):
			role = "shell"
		default:
			role = "rigid"
		}
	default:
		b.warn("%s: role %q is not frame, shell, rigid or ignore; taken by its sizes", o.name, role)
		role = ""
		b.classify(o)
		return
	}
	o.role = role
	switch role {
	case "frame":
		b.frameSection(o)
	case "shell":
		o.t = round4(d[2])
		o.lo = [2]float64{-o.half[0], -o.half[1]}
		o.hi = [2]float64{o.half[0], o.half[1]}
		o.rect = [2][2]float64{o.lo, o.hi}
		o.foot = footprint(o)
		if o.t == 0 {
			o.notes = append(o.notes, "it has no thickness: give it")
		}
	}
}

// frameSection sets the axis of a bar and its section: round (circle or tube) when the points of its section are
// all around its axis, else a rectangle of its box, with its height along ax[1].
func (b *sceneBuilder) frameSection(o *sobj) {
	o.a, o.b = o.c.sub(o.ax[0].scale(o.half[0])), o.c.add(o.ax[0].scale(o.half[0]))
	d := o.size()
	o.secHalf = o.half[1]
	var rs []float64
	buckets := map[int]bool{}
	rmax := 0.0
	for _, p := range o.mesh.points {
		q := p.sub(o.c)
		y, z := q.dot(o.ax[1]), q.dot(o.ax[2])
		r := math.Hypot(y, z)
		rs = append(rs, r)
		rmax = math.Max(rmax, r)
	}
	for i, p := range o.mesh.points {
		if rs[i] > 0.9*rmax {
			q := p.sub(o.c)
			a := math.Atan2(q.dot(o.ax[2]), q.dot(o.ax[1]))
			buckets[int(math.Floor((a+math.Pi)/(2*math.Pi)*36))%36] = true
		}
	}
	if d[2] > 0.85*d[1] && len(buckets) >= 18 {
		D := d[1]/2 + d[2]/2
		// hollow: by its volume, or (an open mesh) by the points of its inner wall
		t := 0.0
		if A := o.vol / d[0]; !math.IsNaN(A) && A < 0.9*math.Pi*D*D/4 {
			// by its area; the radius of the points of its inner wall is more exact (the area of a polygon is less
			// than that of its circle)
			t = (D - math.Sqrt(math.Max(0, D*D-4*A/math.Pi))) / 2
			rin := 0.0
			for _, r := range rs {
				if r < rmax-t/2 && r > 0.05*rmax {
					rin = math.Max(rin, r)
				}
			}
			if rin > 0 {
				t = rmax - rin
			}
		} else if math.IsNaN(A) {
			rin, inner := 0.0, 0
			for _, r := range rs {
				if r < 0.97*rmax && r > 0.05*rmax {
					rin, inner = math.Max(rin, r), inner+1
				}
			}
			if inner >= 6 {
				t = D/2 - rin
			}
		}
		if t > 0 && t < D/2 {
			o.sec = map[string]any{"shape": map[string]any{"tube": []float64{round4(D), round4(t)}}}
		} else {
			o.sec = map[string]any{"shape": map[string]any{"circle": round4(D)}}
		}
		return
	}
	o.sec = map[string]any{"shape": map[string]any{"rect": []float64{round4(d[2]), round4(d[1])}}}
	if d[2] == 0 {
		o.notes = append(o.notes, "its section has no width: give it")
	}
	if fill := o.vol / (d[0] * d[1] * d[2]); fill < 0.7 {
		o.notes = append(o.notes, fmt.Sprintf("it fills %.0f%% of its box: a hollow or shaped section, taken as a solid rectangle", 100*fill))
	}
}

// footprint is where a plate is in its mid-plane, when it is not the rectangle: its faces along the plane.
func footprint(o *sobj) [][3][2]float64 {
	var tris [][3][2]float64
	area := 0.0
	n := o.ax[2]
	for _, t := range o.mesh.triangles {
		a, bb, c := o.mesh.points[t[0]], o.mesh.points[t[1]], o.mesh.points[t[2]]
		nn := bb.sub(a).cross(c.sub(a))
		if nn.norm() == 0 || math.Abs(nn.dot(n))/nn.norm() < 0.9 {
			continue
		}
		if o.t > 0 && nn.dot(n) < 0 {
			continue // one of the two faces
		}
		tri := [3][2]float64{o.uv(a), o.uv(bb), o.uv(c)}
		tris = append(tris, tri)
		area += math.Abs(cross2(tri[0], tri[1], tri[2])) / 2
	}
	rect := 4 * o.half[0] * o.half[1]
	if len(tris) == 0 || area > 0.97*rect {
		return nil
	}
	o.notes = append(o.notes, fmt.Sprintf("not a rectangle (%.0f%% of its box): its grid keeps the cells inside it", 100*area/rect))
	return tris
}

// stiffenerPoint is the point of a plate at along on its axis k and coord on the other one.
func stiffenerPoint(S *sobj, k int, along, coord float64) vec3 {
	var uv [2]float64
	uv[k], uv[1-k] = along, coord
	return S.point(uv[0], uv[1])
}

func cross2(a, b, c [2]float64) float64 {
	return (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0])
}

func inTriangle2(p [2]float64, t [3][2]float64) bool {
	d1, d2, d3 := cross2(t[0], t[1], p), cross2(t[1], t[2], p), cross2(t[2], t[0], p)
	eps := 1e-12 * (math.Abs(d1) + math.Abs(d2) + math.Abs(d3) + 1e-300)
	neg := d1 < -eps || d2 < -eps || d3 < -eps
	pos := d1 > eps || d2 > eps || d3 > eps
	return !(neg && pos)
}

// inside tells whether a point of the mid-plane is in the plate; an extension of the plate (to reach another one)
// counts as the edge it comes from.
func (o *sobj) inside(u, v float64) bool {
	if o.foot == nil {
		return true
	}
	u = math.Max(o.rect[0][0], math.Min(o.rect[1][0], u))
	v = math.Max(o.rect[0][1], math.Min(o.rect[1][1], v))
	for _, t := range o.foot {
		if inTriangle2([2]float64{u, v}, t) {
			return true
		}
	}
	return false
}

// orientShells makes the normal of the plates point up, or out of the scene when they are walls: the top and the
// bottom of the plates, and the sign of the pressures, are then the expected ones.
func (b *sceneBuilder) orientShells(centre vec3) {
	for _, o := range b.objs {
		if o.role != "shell" {
			continue
		}
		n := o.ax[2]
		flip := n[2] < -0.5
		if math.Abs(n[2]) <= 0.5 {
			flip = n.dot(o.c.sub(centre)) < 0
		}
		if flip {
			o.ax[1], o.ax[2] = o.ax[1].scale(-1), o.ax[2].scale(-1)
			o.lo[1], o.hi[1] = -o.hi[1], -o.lo[1]
			o.rect = [2][2]float64{o.lo, o.hi}
			for i := range o.foot {
				for k := range o.foot[i] {
					o.foot[i][k][1] = -o.foot[i][k][1]
				}
			}
		}
	}
}

// tolerance is the gap that still joins two objects.
func (b *sceneBuilder) tolerance(p, q *sobj) float64 {
	if b.opts.Tolerance > 0 {
		return b.opts.Tolerance
	}
	thin := math.Min(2*p.half[2], 2*q.half[2])
	return math.Max(0.1*thin, 1e-4*b.size)
}

func (b *sceneBuilder) findJoints() {
	for i, p := range b.objs {
		if p.role == "ignore" {
			continue
		}
		for _, q := range b.objs[i+1:] {
			if q.role == "ignore" {
				continue
			}
			tol := b.tolerance(p, q)
			if !boxesOverlap(p, q, tol) || !b.touch(p, q, tol) {
				continue
			}
			order := map[string]int{"frame": 0, "shell": 1, "rigid": 2}
			A, B := p, q
			if order[A.role] > order[B.role] {
				A, B = B, A
			}
			switch A.role + "-" + B.role {
			case "frame-frame":
				b.frameFrame(A, B, tol)
			case "frame-shell":
				b.frameShell(A, B, tol)
			case "frame-rigid":
				b.frameBlock(A, B, tol)
			case "shell-shell":
				b.shellShell(A, B, tol)
			case "shell-rigid":
				b.shellBlock(A, B)
			case "rigid-rigid":
				b.touches = append(b.touches, [2]*sobj{A, B})
				b.joint(A, B, "rigid-rigid", A.c.add(B.c).scale(0.5))
			}
		}
	}
}

// touch checks, for round solids, that the meshes are near, not only their boxes.
func (b *sceneBuilder) touch(p, q *sobj, tol float64) bool {
	if fillOf(p) > 0.9 && fillOf(q) > 0.9 {
		return true
	}
	return anyInside(p, q, tol) || anyInside(q, p, tol)
}

func fillOf(o *sobj) float64 {
	d := o.size()
	if math.IsNaN(o.vol) || d[2] == 0 {
		return 1
	}
	return o.vol / (d[0] * d[1] * d[2])
}

// anyInside: a point of p (a vertex or the centre of a face) is in the box of q.
func anyInside(p, q *sobj, tol float64) bool {
	in := func(x vec3) bool {
		d := x.sub(q.c)
		for k := 0; k < 3; k++ {
			if math.Abs(d.dot(q.ax[k])) > q.half[k]+tol {
				return false
			}
		}
		return true
	}
	for _, x := range p.mesh.points {
		if in(x) {
			return true
		}
	}
	for _, t := range p.mesh.triangles {
		if in(p.mesh.points[t[0]].add(p.mesh.points[t[1]]).add(p.mesh.points[t[2]]).scale(1.0 / 3)) {
			return true
		}
	}
	return false
}

func (b *sceneBuilder) joint(A, B *sobj, kind string, at vec3) {
	A.joined[B.name], B.joined[A.name] = true, true
	b.report.Joints = append(b.report.Joints, SceneJoint{A: A.name, B: B.name, Kind: kind, At: [3]float64{round6(at[0]), round6(at[1]), round6(at[2])}})
}

func (b *sceneBuilder) newJoint() int {
	b.jps = append(b.jps, &jpoint{node: -1})
	b.parent = append(b.parent, len(b.parent))
	return len(b.jps) - 1
}

func (b *sceneBuilder) root(i int) int {
	for b.parent[i] != i {
		b.parent[i] = b.parent[b.parent[i]]
		i = b.parent[i]
	}
	return i
}

func (b *sceneBuilder) union(i, j int) {
	i, j = b.root(i), b.root(j)
	if i == j {
		return
	}
	b.parent[j] = i
	p, q := b.jps[i], b.jps[j]
	p.frames = append(p.frames, q.frames...)
	p.shells = append(p.shells, q.shells...)
	if p.block == nil {
		p.block = q.block
	} else if q.block != nil && q.block != p.block {
		b.touches = append(b.touches, [2]*sobj{p.block, q.block})
	}
	q.frames, q.shells, q.block = nil, nil, nil
}

// snap moves an end of a bar to the point s of its axis line, when it is that near to it; it returns where the point
// is now on the bar.
func snap(o *sobj, s, reach float64) float64 {
	L := o.length()
	switch {
	case math.Abs(s) <= reach:
		o.a = o.at(s)
		return 0
	case math.Abs(s-L) <= reach:
		o.b = o.at(s)
		return o.length()
	}
	return math.Max(0, math.Min(L, s))
}

// closestOnLines gives the parameters of the closest points of two lines (p + d s, q + e t); ok false: parallel.
func closestOnLines(p, d, q, e vec3) (s, t float64, ok bool) {
	w := p.sub(q)
	a, bb, c := d.dot(d), d.dot(e), e.dot(e)
	dd, ee := d.dot(w), e.dot(w)
	den := a*c - bb*bb
	if den < 1e-9*a*c {
		return 0, 0, false
	}
	return (bb*ee - c*dd) / den, (a*ee - bb*dd) / den, true
}

func (b *sceneBuilder) frameFrame(A, B *sobj, tol float64) {
	s, t, ok := closestOnLines(A.a, A.dir(), B.a, B.dir())
	if ok {
		s = snap(A, s, B.secHalf+tol)
		t = snap(B, t, A.secHalf+tol)
		// with the ends moved, the closest points again
		s = math.Max(0, math.Min(A.length(), A.dir().dot(B.at(t).sub(A.a))))
		t = math.Max(0, math.Min(B.length(), B.dir().dot(A.at(s).sub(B.a))))
		j := b.newJoint()
		b.jps[j].frames = []frameAt{{A, s}, {B, t}}
		b.joint(A, B, "frame-frame", A.at(s))
		return
	}
	// parallel: joined where they overlap, at its ends, or end to end
	d := A.dir()
	t0, t1 := d.dot(B.a.sub(A.a)), d.dot(B.b.sub(A.a))
	from, to := math.Max(0, math.Min(t0, t1)), math.Min(A.length(), math.Max(t0, t1))
	if to-from < 2*math.Max(A.secHalf, B.secHalf) {
		mid := (from + to) / 2
		ss := snap(A, mid, tol)
		tt := B.dir().dot(A.at(ss).sub(B.a))
		tt = snap(B, tt, tol)
		j := b.newJoint()
		b.jps[j].frames = []frameAt{{A, ss}, {B, tt}}
		b.joint(A, B, "frame-frame", A.at(ss))
		return
	}
	for _, s := range []float64{from, to} {
		t := math.Max(0, math.Min(B.length(), B.dir().dot(A.at(s).sub(B.a))))
		j := b.newJoint()
		b.jps[j].frames = []frameAt{{A, s}, {B, t}}
	}
	b.joint(A, B, "frame-frame (side by side)", A.at((from+to)/2))
}

func (b *sceneBuilder) frameShell(F, S *sobj, tol float64) {
	n, d := S.ax[2], F.dir()
	if math.Abs(n.dot(d)) >= 0.2 {
		s := S.c.sub(F.a).dot(n) / d.dot(n)
		x := F.at(s)
		uv := S.uv(x)
		cu := [2]float64{math.Max(S.lo[0], math.Min(S.hi[0], uv[0])), math.Max(S.lo[1], math.Min(S.hi[1], uv[1]))}
		if cu == uv {
			s = snap(F, s, math.Max(S.t/2, F.secHalf)+tol)
		} else {
			// the bar passes beside the plate: joined at the edge, with an offset
			y := S.point(cu[0], cu[1])
			s = math.Max(0, math.Min(F.length(), d.dot(y.sub(F.a))))
			uv = cu
		}
		j := b.newJoint()
		b.jps[j].frames = []frameAt{{F, s}}
		b.jps[j].shells = []shellAt{{S, uv[0], uv[1]}}
		S.forced[0] = append(S.forced[0], uv[0])
		S.forced[1] = append(S.forced[1], uv[1])
		b.joint(F, S, "frame-shell", S.point(uv[0], uv[1]))
		return
	}
	// along the plate: a stiffener, joined to the nodes of the plate along it
	p0, p1 := S.uv(F.a), S.uv(F.b)
	for k := 0; k < 2; k++ {
		o := 1 - k
		if math.Abs(p1[o]-p0[o]) <= 0.02*math.Abs(p1[k]-p0[k]) {
			coord := math.Max(S.lo[o], math.Min(S.hi[o], (p0[o]+p1[o])/2))
			from := math.Max(S.lo[k], math.Min(p0[k], p1[k]))
			to := math.Min(S.hi[k], math.Max(p0[k], p1[k]))
			if to <= from {
				break
			}
			S.forced[o] = append(S.forced[o], coord)
			S.forced[k] = append(S.forced[k], from, to)
			b.stiff = append(b.stiff, &stiffener{F: F, S: S, k: k, coord: coord, from: from, to: to})
			b.joint(F, S, "frame-shell (stiffener)", stiffenerPoint(S, k, (from+to)/2, coord))
			return
		}
	}
	// oblique to the edges of the plate: joined at the ends of what is over it
	for _, s := range []float64{0, F.length()} {
		uv := S.uv(F.at(s))
		uv = [2]float64{math.Max(S.lo[0], math.Min(S.hi[0], uv[0])), math.Max(S.lo[1], math.Min(S.hi[1], uv[1]))}
		j := b.newJoint()
		b.jps[j].frames = []frameAt{{F, s}}
		b.jps[j].shells = []shellAt{{S, uv[0], uv[1]}}
		S.forced[0] = append(S.forced[0], uv[0])
		S.forced[1] = append(S.forced[1], uv[1])
	}
	b.warn("%s lies along %s but not parallel to its edges: joined at its ends only", F.name, S.name)
	b.joint(F, S, "frame-shell (at the ends)", F.at(F.length()/2))
}

func (b *sceneBuilder) frameBlock(F, R *sobj, tol float64) {
	// the part of the axis in the box of the block
	from, to := 0.0, F.length()
	d := F.dir()
	for k := 0; k < 3; k++ {
		den := d.dot(R.ax[k])
		off := F.a.sub(R.c).dot(R.ax[k])
		h := R.half[k] + tol
		if math.Abs(den) < 1e-12 {
			if math.Abs(off) > h {
				from, to = 1, 0
			}
			continue
		}
		t0, t1 := (-h-off)/den, (h-off)/den
		from, to = math.Max(from, math.Min(t0, t1)), math.Min(to, math.Max(t0, t1))
	}
	var s float64
	switch {
	case from > to: // it touches the side: the point nearest to the centre
		s = math.Max(0, math.Min(F.length(), d.dot(R.c.sub(F.a))))
	case from <= 0:
		s = 0
	case to >= F.length():
		s = F.length()
	default:
		s = (from + to) / 2
	}
	j := b.newJoint()
	b.jps[j].frames = []frameAt{{F, s}}
	b.jps[j].block = R
	b.joint(F, R, "frame-rigid", F.at(s))
}

// lineIn is a line of the 3D space in a plate: it runs along its axis k at the coordinate coord of the other one, and
// its point O + e·λ has the coordinate base + sign·λ along k. ok false: oblique to the edges.
func lineIn(S *sobj, O, e vec3) (k int, coord, base, sign float64, ok bool) {
	for k = 0; k < 2; k++ {
		if c := e.dot(S.ax[k]); math.Abs(c) > 0.999 {
			uv := S.uv(O)
			return k, uv[1-k], uv[k], math.Copysign(1, c), true
		}
	}
	return 0, 0, 0, 0, false
}

func (b *sceneBuilder) shellShell(A, B *sobj, tol float64) {
	nA, nB := A.ax[2], B.ax[2]
	var O, e vec3
	if math.Abs(nA.dot(nB)) < 0.95 {
		e = nA.cross(nB)
		e = e.scale(1 / e.norm())
		// the point of the line nearest to the centre of A: in both planes and in the plane through A.c normal to e
		dA, dB := nA.dot(A.c), nB.dot(B.c)
		O = solve3([3]vec3{nA, nB, e}, vec3{dA, dB, e.dot(A.c)})
	} else {
		// parallel: only plates of the same plane side by side are joined
		if math.Abs(B.c.sub(A.c).dot(nA)) > tol+(A.t+B.t)/4 {
			b.warn("%s and %s are parallel plates one over the other: they are not joined (make one of them rigid, or one plate)", A.name, B.name)
			return
		}
		ok := false
		for k := 0; k < 2 && !ok; k++ {
			if math.Abs(B.ax[0].dot(A.ax[k])) > 0.999 || math.Abs(B.ax[1].dot(A.ax[k])) > 0.999 {
				ok = true
			}
		}
		if !ok {
			b.warn("%s and %s are side by side in one plane but not aligned: they are not joined", A.name, B.name)
			return
		}
		// B's rectangle in A's coordinates
		lo, hi := [2]float64{math.Inf(1), math.Inf(1)}, [2]float64{math.Inf(-1), math.Inf(-1)}
		for _, u := range []float64{B.lo[0], B.hi[0]} {
			for _, v := range []float64{B.lo[1], B.hi[1]} {
				p := A.uv(B.point(u, v))
				for k := 0; k < 2; k++ {
					lo[k], hi[k] = math.Min(lo[k], p[k]), math.Max(hi[k], p[k])
				}
			}
		}
		var span [2][2]float64
		for k := 0; k < 2; k++ {
			span[k] = [2]float64{math.Max(lo[k], A.lo[k]), math.Min(hi[k], A.hi[k])}
		}
		thin := -1
		for k := 0; k < 2; k++ {
			if span[k][1]-span[k][0] <= 2*tol && span[1-k][1]-span[1-k][0] > 2*tol {
				thin = k
			}
		}
		if thin < 0 {
			b.warn("%s and %s overlap in one plane: they are not joined (make them one plate)", A.name, B.name)
			return
		}
		at := (span[thin][0] + span[thin][1]) / 2
		var uv [2]float64
		uv[thin], uv[1-thin] = at, span[1-thin][0]
		O = A.point(uv[0], uv[1])
		e = A.ax[1-thin]
	}
	// the stretch of the line inside each plate, which may be reached by extending the plate up to half the
	// thickness of the other one
	stretch := func(S, other *sobj) (float64, float64, bool) {
		k, coord, base, sign, ok := lineIn(S, O, e)
		if !ok {
			return 0, 0, false
		}
		reach := other.t/2 + tol
		o := 1 - k
		if coord < S.lo[o]-reach || coord > S.hi[o]+reach {
			return 0, 0, false
		}
		l1, l2 := (S.lo[k]-tol-base)/sign, (S.hi[k]+tol-base)/sign
		return math.Min(l1, l2), math.Max(l1, l2), true
	}
	a1, a2, okA := stretch(A, B)
	b1, b2, okB := stretch(B, A)
	if !okA || !okB {
		if _, _, _, _, ok := lineIn(A, O, e); !ok {
			b.obliqueShells(A, B, O, e, tol)
			return
		}
		if _, _, _, _, ok := lineIn(B, O, e); !ok {
			b.obliqueShells(A, B, O, e, tol)
			return
		}
		return
	}
	l1, l2 := math.Max(a1, b1), math.Min(a2, b2)
	if l2-l1 <= 2*tol {
		return // they touch at a corner
	}
	// back to the plates' own edges, and the plates extended up to the line
	for _, S := range []*sobj{A, B} {
		k, coord, base, sign, _ := lineIn(S, O, e)
		o := 1 - k
		if coord < S.lo[o] {
			S.lo[o] = coord
		}
		if coord > S.hi[o] {
			S.hi[o] = coord
		}
		c1, c2 := base+sign*l1, base+sign*l2
		c1, c2 = math.Max(S.lo[k], math.Min(c1, c2)), math.Min(S.hi[k], math.Max(c1, c2))
		S.forced[o] = append(S.forced[o], coord)
		S.forced[k] = append(S.forced[k], c1, c2)
		S.suppress[k] = append(S.suppress[k], [2]float64{c1, c2})
		l1, l2 = math.Max(l1, math.Min((c1-base)/sign, (c2-base)/sign)), math.Min(l2, math.Max((c1-base)/sign, (c2-base)/sign))
	}
	b.lines = append(b.lines, &lineJoint{A: A, B: B, O: O, e: e, l1: l1, l2: l2})
	b.joint(A, B, "shell-shell", O.add(e.scale((l1+l2)/2)))
}

// obliqueShells joins two plates whose common line is oblique to the edges of one of them: at points along it.
func (b *sceneBuilder) obliqueShells(A, B *sobj, O, e vec3, tol float64) {
	h := math.Min(b.shellSize(A), b.shellSize(B))
	var pts []vec3
	in := func(S *sobj, p vec3, reach float64) bool {
		uv := S.uv(p)
		return uv[0] >= S.lo[0]-reach && uv[0] <= S.hi[0]+reach && uv[1] >= S.lo[1]-reach && uv[1] <= S.hi[1]+reach
	}
	reach := math.Max(A.t, B.t)/2 + tol
	span := A.size()[0] + B.size()[0]
	for l := -span; l <= span; l += h {
		p := O.add(e.scale(l))
		if in(A, p, reach) && in(B, p, reach) {
			pts = append(pts, p)
		}
	}
	if len(pts) == 0 {
		return
	}
	for _, p := range pts {
		j := b.newJoint()
		for _, S := range []*sobj{A, B} {
			uv := S.uv(p)
			uv = [2]float64{math.Max(S.lo[0], math.Min(S.hi[0], uv[0])), math.Max(S.lo[1], math.Min(S.hi[1], uv[1]))}
			b.jps[j].shells = append(b.jps[j].shells, shellAt{S, uv[0], uv[1]})
			S.forced[0] = append(S.forced[0], uv[0])
			S.forced[1] = append(S.forced[1], uv[1])
		}
	}
	b.warn("%s and %s meet along a line oblique to their edges: joined at %d points of it, their meshes do not match between them", A.name, B.name, len(pts))
	b.joint(A, B, "shell-shell (at points)", pts[len(pts)/2])
}

func (b *sceneBuilder) shellBlock(S, R *sobj) {
	uv := S.uv(R.c)
	uv = [2]float64{math.Max(S.lo[0], math.Min(S.hi[0], uv[0])), math.Max(S.lo[1], math.Min(S.hi[1], uv[1]))}
	j := b.newJoint()
	b.jps[j].shells = []shellAt{{S, uv[0], uv[1]}}
	b.jps[j].block = R
	S.forced[0] = append(S.forced[0], uv[0])
	S.forced[1] = append(S.forced[1], uv[1])
	b.touches = append(b.touches, [2]*sobj{S, R})
	b.joint(S, R, "shell-rigid", S.point(uv[0], uv[1]))
}

// mergeAlongFrames makes one the joints of a bar at about the same point: a column that two beams reach.
func (b *sceneBuilder) mergeAlongFrames() {
	type at struct {
		s float64
		j int
	}
	points := map[*sobj][]at{}
	for j, p := range b.jps {
		for _, f := range p.frames {
			points[f.o] = append(points[f.o], at{f.s, j})
		}
	}
	for o, list := range points {
		sort.Slice(list, func(i, k int) bool { return list[i].s < list[k].s })
		reach := o.secHalf + b.merge
		for i := 1; i < len(list); i++ {
			if list[i].s-list[i-1].s <= reach {
				b.union(list[i-1].j, list[i].j)
			}
		}
	}
}

// shellSize is the side of the cells of a plate.
func (b *sceneBuilder) shellSize(S *sobj) float64 {
	if b.opts.ShellSize > 0 {
		return b.opts.ShellSize
	}
	short, long := S.hi[1]-S.lo[1], S.hi[0]-S.lo[0]
	if short > long {
		short, long = long, short
	}
	return math.Max(short/6, long/30)
}

// gridLines are the lines of a plate along its axis k: those forced, the edges, and a uniform division where no
// joint brings its own.
func (b *sceneBuilder) gridLines(S *sobj, k int) []float64 {
	var forced []float64
	for _, x := range S.forced[k] {
		if x >= S.lo[k]-b.merge && x <= S.hi[k]+b.merge {
			forced = append(forced, math.Max(S.lo[k], math.Min(S.hi[k], x)))
		}
	}
	forced = append(forced, S.lo[k], S.hi[k])
	forced = uniqueSorted(forced, b.merge)
	n := int(math.Ceil((S.hi[k] - S.lo[k]) / S.h))
	out := append([]float64{}, forced...)
	for i := 1; i < n; i++ {
		x := S.lo[k] + float64(i)*(S.hi[k]-S.lo[k])/float64(n)
		skip := false
		for _, sp := range S.suppress[k] {
			if x > sp[0]-b.merge && x < sp[1]+b.merge {
				skip = true
			}
		}
		for _, f := range forced {
			if math.Abs(x-f) < 0.4*S.h {
				skip = true
			}
		}
		if !skip {
			out = append(out, x)
		}
	}
	return uniqueSorted(out, b.merge)
}

func uniqueSorted(a []float64, eps float64) []float64 {
	sort.Float64s(a)
	var out []float64
	for _, x := range a {
		if len(out) == 0 || x-out[len(out)-1] > eps {
			out = append(out, x)
		}
	}
	return out
}

// meshShells meshes the plates so that two plates joined along a line have the same nodes on it.
func (b *sceneBuilder) meshShells() error {
	for _, S := range b.objs {
		if S.role == "shell" {
			S.h = b.shellSize(S)
		}
	}
	for _, J := range b.lines {
		h := math.Min(J.A.h, J.B.h)
		n := int(math.Ceil((J.l2 - J.l1) / h))
		for _, S := range []*sobj{J.A, J.B} {
			k, _, base, sign, _ := lineIn(S, J.O, J.e)
			for i := 0; i <= n; i++ {
				S.forced[k] = append(S.forced[k], base+sign*(J.l1+float64(i)*(J.l2-J.l1)/float64(n)))
			}
		}
	}
	// the stations of each line: those of both plates, until no plate adds any
	for it := 0; ; it++ {
		if it == sceneMaxIteration {
			return errors.New("the meshes of the plates joined along lines did not agree: give a shellSize")
		}
		changed := false
		for _, J := range b.lines {
			var stations []float64
			for _, S := range []*sobj{J.A, J.B} {
				k, _, base, sign, _ := lineIn(S, J.O, J.e)
				for _, x := range b.gridLines(S, k) {
					if l := (x - base) / sign; l >= J.l1-b.merge && l <= J.l2+b.merge {
						stations = append(stations, l)
					}
				}
			}
			stations = uniqueSorted(stations, b.merge)
			for _, S := range []*sobj{J.A, J.B} {
				k, _, base, sign, _ := lineIn(S, J.O, J.e)
				have := b.gridLines(S, k)
				for _, l := range stations {
					x := base + sign*l
					i := sort.SearchFloat64s(have, x-b.merge)
					if i == len(have) || math.Abs(have[i]-x) > b.merge {
						S.forced[k] = append(S.forced[k], x)
						changed = true
					}
				}
			}
		}
		if !changed {
			break
		}
	}
	for _, S := range b.objs {
		if S.role != "shell" {
			continue
		}
		S.lines = [2][]float64{b.gridLines(S, 0), b.gridLines(S, 1)}
		S.grid = map[[2]int]int{}
		U, V := S.lines[0], S.lines[1]
		node := func(i, j int) int {
			if n, ok := S.grid[[2]int{i, j}]; ok {
				return n
			}
			n := b.node(S.point(U[i], V[j]))
			S.grid[[2]int{i, j}] = n
			return n
		}
		for i := 0; i+1 < len(U); i++ {
			for j := 0; j+1 < len(V); j++ {
				if !S.inside((U[i]+U[i+1])/2, (V[j]+V[j+1])/2) {
					continue
				}
				a, bb, c, d := node(i, j), node(i+1, j), node(i+1, j+1), node(i, j+1)
				if (i+j)%2 == 0 {
					b.element(S, "SHELL3D", a, bb, c)
					b.element(S, "SHELL3D", a, c, d)
				} else {
					b.element(S, "SHELL3D", a, bb, d)
					b.element(S, "SHELL3D", bb, c, d)
				}
			}
		}
		if len(S.elems) == 0 {
			b.warn("%s: no cell of its grid is inside it (give a smaller shellSize)", S.name)
		}
	}
	return nil
}

// node is the node at a point: an existing one within b.merge, or a new one.
func (b *sceneBuilder) node(p vec3) int {
	q := b.merge * 4
	key := [3]int64{int64(math.Floor(p[0] / q)), int64(math.Floor(p[1] / q)), int64(math.Floor(p[2] / q))}
	for dx := int64(-1); dx <= 1; dx++ {
		for dy := int64(-1); dy <= 1; dy++ {
			for dz := int64(-1); dz <= 1; dz++ {
				for _, n := range b.reg[[3]int64{key[0] + dx, key[1] + dy, key[2] + dz}] {
					if b.nodes[n].sub(p).norm() <= b.merge {
						return n
					}
				}
			}
		}
	}
	b.nodes = append(b.nodes, p)
	n := len(b.nodes) - 1
	b.reg[key] = append(b.reg[key], n)
	return n
}

func (b *sceneBuilder) element(o *sobj, typ string, nodes ...int) int {
	b.elems = append(b.elems, nodes)
	b.types = append(b.types, typ)
	k := len(b.elems) - 1
	if o != nil {
		o.elems = append(o.elems, k)
		for _, n := range nodes {
			o.nodes[n] = true
		}
	}
	return k
}

// nearestNode is the node of a plate's grid nearest to a point of its plane.
func (S *sobj) nearestNode(u, v float64) int {
	best, bestD := -1, math.Inf(1)
	for ij, n := range S.grid {
		d := math.Hypot(S.lines[0][ij[0]]-u, S.lines[1][ij[1]]-v)
		if d < bestD || d == bestD && n < best {
			best, bestD = n, d
		}
	}
	return best
}

// resolve gives each joint point its node: the block's, a plate's or a new one on the first bar.
func (b *sceneBuilder) resolve() {
	for _, o := range b.objs {
		if o.role == "rigid" && len(o.joined) > 0 {
			o.master = b.node(o.c)
			o.nodes[o.master] = true
		}
	}
	for j, p := range b.jps {
		if b.root(j) != j {
			continue
		}
		switch {
		case p.block != nil:
			p.node = p.block.master
		case len(p.shells) > 0:
			p.node = p.shells[0].o.nearestNode(p.shells[0].u, p.shells[0].v)
		case len(p.frames) > 0:
			p.node = b.node(p.frames[0].o.at(p.frames[0].s))
		}
		for _, s := range p.shells {
			if n := s.o.nearestNode(s.u, s.v); n >= 0 && n != p.node {
				b.arms = append(b.arms, [2]int{p.node, n})
			}
		}
		for _, f := range p.frames {
			f.o.chain = append(f.o.chain, chainPoint{s: f.s, jp: j, node: p.node})
		}
	}
	for _, st := range b.stiff {
		S, F := st.S, st.F
		o := 1 - st.k
		line := sort.SearchFloat64s(S.lines[o], st.coord-b.merge)
		if line == len(S.lines[o]) {
			continue
		}
		for ij, n := range S.grid {
			x := S.lines[st.k][ij[st.k]]
			if ij[o] != line || x < st.from-b.merge || x > st.to+b.merge {
				continue
			}
			s := F.dir().dot(b.nodes[n].sub(F.a))
			F.chain = append(F.chain, chainPoint{s: math.Max(0, math.Min(F.length(), s)), jp: -1, node: n})
		}
	}
}

// meshFrames gives each bar its elements between its points, with offsets where the axis is not at the node.
func (b *sceneBuilder) meshFrames() {
	if b.offsets == nil {
		b.offsets = map[int][2]vec3{}
	}
	for _, F := range b.objs {
		if F.role != "frame" {
			continue
		}
		L := F.length()
		pts := append([]chainPoint{}, F.chain...)
		pts = append(pts, chainPoint{s: 0, jp: -1, node: -1}, chainPoint{s: L, jp: -1, node: -1})
		sort.SliceStable(pts, func(i, k int) bool { return pts[i].s < pts[k].s })
		var chain []chainPoint
		for _, p := range pts {
			if n := len(chain); n > 0 && p.s-chain[n-1].s <= b.merge {
				if chain[n-1].node < 0 {
					chain[n-1] = p
				}
				continue
			}
			chain = append(chain, p)
		}
		for i := range chain {
			if chain[i].node < 0 {
				chain[i].node = b.node(F.at(chain[i].s))
			}
		}
		for i := 0; i+1 < len(chain); i++ {
			p, q := chain[i], chain[i+1]
			if p.node == q.node {
				continue
			}
			k := b.element(F, "FRAME3D", p.node, q.node)
			off := [2]vec3{F.at(p.s).sub(b.nodes[p.node]), F.at(q.s).sub(b.nodes[q.node])}
			if off[0].norm() > b.merge || off[1].norm() > b.merge {
				b.offsets[k] = off
			}
		}
		F.chain = chain
	}
}

// blockArms joins the blocks to the plates they touch, and to each other, with rigid arms.
func (b *sceneBuilder) blockArms() {
	done := map[[2]int]bool{}
	for _, t := range b.touches {
		p, q := t[0], t[1]
		switch {
		case p.role == "shell" && q.role == "rigid":
			tol := b.tolerance(p, q)
			for _, n := range sortedNodes(p.nodes) {
				d := b.nodes[n].sub(q.c)
				in := true
				for k := 0; k < 3; k++ {
					if math.Abs(d.dot(q.ax[k])) > q.half[k]+tol+p.t/2 {
						in = false
					}
				}
				if in {
					b.arms = append(b.arms, [2]int{q.master, n})
				}
			}
		case p.role == "rigid" && q.role == "rigid" && p.master >= 0 && q.master >= 0:
			b.arms = append(b.arms, [2]int{p.master, q.master})
		}
	}
	for _, a := range b.arms {
		key := [2]int{min(a[0], a[1]), max(a[0], a[1])}
		if a[0] == a[1] || done[key] {
			continue
		}
		done[key] = true
		b.element(nil, "ARM", a[0], a[1])
	}
}

func sortedNodes(m map[int]bool) []int {
	var out []int
	for n := range m {
		out = append(out, n)
	}
	sort.Ints(out)
	return out
}

var copySuffix = regexp.MustCompile(`\.\d{3,}$`)

// resolveMaterial finds a material of the scene in the table: by its whole name, without Blender's ".001", or by a
// word of it ("Acero_pintado"); "" when nothing is found.
func resolveMaterial(name string) (*KnownMaterial, string) {
	tries := []string{name, copySuffix.ReplaceAllString(name, "")}
	words := strings.FieldsFunc(copySuffix.ReplaceAllString(name, ""), func(r rune) bool {
		return r == '_' || r == '-' || r == ' ' || r == '.' || r == '/'
	})
	if len(words) > 1 {
		for i := 0; i+1 < len(words); i++ {
			tries = append(tries, words[i]+" "+words[i+1])
		}
		tries = append(tries, words...)
	}
	for _, t := range tries {
		if materialKey(t) == "" {
			continue
		}
		if found := materialNames[materialKey(t)]; len(found) == 1 {
			return found[0], t
		}
	}
	return nil, ""
}

// model writes the structure as a model of FORMAT.md, and the report.
func (b *sceneBuilder) model() *SceneModel {
	r := &b.report
	materials := map[string]any{}
	sections := map[string]any{}
	r.Materials = map[string]string{}
	var properties []any
	elementSets := map[string]any{}
	sets := map[string]any{}
	var masses []any
	stiffest := 0.0
	known := map[string]*Material{}
	// the material of each object
	for _, o := range b.objs {
		if o.role == "ignore" || len(o.elems) == 0 && o.master < 0 {
			continue
		}
		name := o.mesh.material
		given, ok := b.opts.Materials[o.name]
		if !ok && name != "" {
			given, ok = b.opts.Materials[name]
		}
		if name == "" {
			name = "unnamed"
		}
		if ok {
			if _, isObj := given.(map[string]any); !isObj {
				name = fmt.Sprint(given)
			} else if b.opts.Materials[o.name] != nil {
				name = o.name
			}
		}
		o.mat = name
		if _, done := materials[name]; done {
			continue
		}
		switch {
		case ok:
			materials[name] = given
			if g, isObj := given.(map[string]any); isObj {
				r.Materials[name] = "given"
				if e, _ := g["E"].(float64); e > 0 {
					stiffest = math.Max(stiffest, e)
				}
				if rho, _ := g["rho"].(float64); rho > 0 {
					known[name] = &Material{Rho: rho}
				}
			} else if k, err := usualMaterial(name); err == nil {
				r.Materials[name] = fmt.Sprintf("%s (%s)", k.Name, k.ID)
				stiffest = math.Max(stiffest, k.E)
				known[name] = &k.Material
			} else {
				r.Materials[name] = ""
				r.Missing = append(r.Missing, fmt.Sprintf("material %s: %v", name, err))
			}
		default:
			if k, _ := resolveMaterial(name); k != nil {
				materials[name] = k.ID
				r.Materials[name] = fmt.Sprintf("%s (%s)", k.Name, k.ID)
				stiffest = math.Max(stiffest, k.E)
				known[name] = &k.Material
			} else {
				materials[name] = name
				r.Materials[name] = ""
				r.Missing = append(r.Missing, fmt.Sprintf("material %s: not recognised by its name, ask which one it is", name))
			}
		}
	}
	if stiffest == 0 {
		stiffest = 210e9
	}
	for _, o := range b.objs {
		ro := SceneObject{Name: o.name, Role: o.role, Material: o.mat, Elements: len(o.elems)}
		for k, d := range o.size() {
			ro.Size[k] = round6(d)
		}
		for name := range o.joined {
			ro.Joined = append(ro.Joined, name)
		}
		sort.Strings(ro.Joined)
		switch o.role {
		case "ignore":
			ro.Role, ro.Material = "ignored", ""
		case "frame":
			sec := "sec_" + o.name
			sections[sec] = o.sec
			ro.Section = o.sec["shape"]
			elementSets[o.name] = o.elems
			properties = append(properties, map[string]any{"elements": o.name, "elemType": "FRAME3D", "material": o.mat,
				"section": sec, "orientation": rounded3(o.ax[1])})
			if len(o.chain) > 0 {
				sets[o.name+".start"] = o.chain[0].node
				sets[o.name+".end"] = o.chain[len(o.chain)-1].node
			}
		case "shell":
			sec := "t_" + o.name
			if o.t > 0 {
				sections[sec] = map[string]any{"t": o.t}
			} else {
				sections[sec] = map[string]any{}
				r.Missing = append(r.Missing, fmt.Sprintf("thickness of %s: sections.%s.t", o.name, sec))
			}
			ro.Section = map[string]any{"t": o.t}
			if len(o.elems) > 0 {
				elementSets[o.name] = o.elems
				properties = append(properties, map[string]any{"elements": o.name, "elemType": "SHELL3D", "material": o.mat, "section": sec})
			}
		case "rigid":
			if o.master < 0 {
				ro.Role, ro.Material = "ignored", ""
				ro.Note = "a rigid block that touches nothing"
				break
			}
			sets[o.name] = o.master
			d := o.size()
			v := o.vol
			if math.IsNaN(v) {
				v = d[0] * d[1] * d[2]
			}
			if mat := known[o.mat]; mat != nil && mat.Rho > 0 {
				m := mat.Rho * v
				local := [3]float64{m * (d[1]*d[1] + d[2]*d[2]) / 12, m * (d[0]*d[0] + d[2]*d[2]) / 12, m * (d[0]*d[0] + d[1]*d[1]) / 12}
				var J [3]float64
				for i := 0; i < 3; i++ {
					for k := 0; k < 3; k++ {
						J[i] += local[k] * o.ax[k][i] * o.ax[k][i]
					}
				}
				masses = append(masses, map[string]any{"nodes": o.name, "m": round6(m), "J": []float64{round6(J[0]), round6(J[1]), round6(J[2])}})
			} else {
				r.Missing = append(r.Missing, fmt.Sprintf("mass of the rigid block %s (%.3g m³): its material has no density", o.name, v))
			}
		}
		if o.role == "frame" || o.role == "shell" {
			nodes := sortedNodes(o.nodes)
			if len(nodes) > 0 {
				sets[o.name] = nodes
			}
		}
		if len(o.notes) > 0 {
			ro.Note = strings.Join(o.notes, "; ")
		}
		r.Objects = append(r.Objects, ro)
	}
	var arms []int
	for k, t := range b.types {
		if t == "ARM" {
			arms = append(arms, k)
		}
	}
	if len(arms) > 0 {
		materials["rigid_link"] = map[string]any{"E": sceneRigidFactor * stiffest, "nu": 0.3, "rho": 1e-6}
		side := 0.05 * b.size
		sections["rigid_link"] = map[string]any{"shape": map[string]any{"rect": []float64{round6(side), round6(side)}}}
		elementSets["rigid_links"] = arms
		properties = append(properties, map[string]any{"elements": "rigid_links", "elemType": "FRAME3D", "material": "rigid_link", "section": "rigid_link"})
	}
	var offsetKeys []int
	for k := range b.offsets {
		offsetKeys = append(offsetKeys, k)
	}
	sort.Ints(offsetKeys)
	for _, k := range offsetKeys {
		off := b.offsets[k]
		properties = append(properties, map[string]any{"elements": k, "offset": map[string]any{"start": []float64{off[0][0], off[0][1], off[0][2]}, "end": []float64{off[1][0], off[1][1], off[1][2]}}})
	}
	// the nodes at the bottom of the structure, where it usually stands
	minZ := math.Inf(1)
	for _, p := range b.nodes {
		minZ = math.Min(minZ, p[2])
	}
	var base []int
	for n, p := range b.nodes {
		if p[2] <= minZ+1e-3*b.size {
			base = append(base, n)
		}
	}
	if len(base) > 0 {
		sets["base"] = base
	}
	nodes := make([][]float64, len(b.nodes))
	for i, p := range b.nodes {
		nodes[i] = []float64{p[0], p[1], p[2]}
	}
	elemType := "SHELL3D"
	for _, t := range b.types {
		if t != "SHELL3D" {
			elemType = "FRAME3D"
		}
	}
	model := map[string]any{"problem": "structural", "elemType": elemType, "nodes": nodes, "elements": b.elems,
		"materials": materials, "sections": sections, "properties": properties, "sets": sets, "elementSets": elementSets}
	if len(masses) > 0 {
		model["masses"] = masses
	}
	r.Nodes, r.Elements = len(b.nodes), len(b.elems)
	sort.Strings(r.Missing)
	if len(b.elems) == 0 {
		b.warn("no object became a bar or a plate")
	}
	return &SceneModel{Model: model, Report: *r}
}

// round4 rounds a size to 4 significant digits: the float32 coordinates of a glTF give 0.00999999 for 0.01.
func round4(v float64) float64 {
	if v == 0 || math.IsNaN(v) || math.IsInf(v, 0) {
		return v
	}
	p := math.Pow(10, 3-math.Floor(math.Log10(math.Abs(v))))
	return math.Round(v*p) / p
}

func rounded3(v vec3) []float64 { return []float64{round6(v[0]), round6(v[1]), round6(v[2])} }
