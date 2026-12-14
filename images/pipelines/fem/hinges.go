package fem

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// Hinges and semi-rigid connections of frames (releases on the ends of a bar). A released end of a bar is joined to a
// node of its own (hidden) at the position of the node of the model: its displacements are those of the node, and its
// rotations those of the node in the components that are not released (in the local axes of the bar); the released
// ones are free, or held to the node's by a rotational spring (a semi-rigid connection, k in N·m/rad).
//
// In the linear analyses, and in all of FRAME2D, where the rotation is a number, the tie is exact: the equations of the
// pair are changed, u_H = u_N + δ, θ_H = θ_N + Rᵀ·β (R the local axes of the bar), and δ and the components of β that
// are not released are taken out of the equations (local_axes.go does it with every turn of the equations). With
// geometry nonlinear in 3D the rotations do not add: the components not released are held by a stiff spring on the
// relative rotation of the pair, log(Λ_Nᵀ·Λ_H) in the axes of the bar, which turn with the node (a penalty: the
// rotation that it lets through is about 10⁻⁶ of what the bar would turn freely).

// endRelease are the releases of an end of a frame: the rotations about its local axes that are released, and the
// stiffness that holds each (0: a hinge).
type endRelease struct {
	set      bool
	released [3]bool
	k        [3]float64
}

// tied tells whether the end transmits the rotation about the local axis c to its node, rigidly.
func (r endRelease) tied(c int) bool { return !r.released[c] }

var releaseNames = []string{"rx", "ry", "rz"}

// readReleases reads the releases of a property: {"start": ["rz"], "end": {"rz": 2e6}}.
func (m *Model) readReleases(c *object) (out [2]endRelease, has bool) {
	if !c.has("releases") {
		c.used["releases"] = true
		return out, false
	}
	o := newObject(c.at("releases"), c.get("releases"), c.e)
	if o.m == nil {
		return out, false
	}
	for end, key := range []string{"start", "end"} {
		if !o.has(key) {
			o.used[key] = true
			continue
		}
		r := &out[end]
		allowed := releaseNames
		if m.Dim == 2 {
			allowed = []string{"rz"}
		}
		take := func(name string, k float64) {
			i := -1
			for j, a := range releaseNames {
				if a == name {
					i = j
				}
			}
			ok := false
			for _, a := range allowed {
				ok = ok || a == name
			}
			if i < 0 || !ok {
				o.fail(key, "%q: the rotations a frame end may release are %s (about the local axes of the bar)", name, strings.Join(allowed, ", "))
				return
			}
			if k < 0 || math.IsNaN(k) || math.IsInf(k, 0) {
				o.fail(key, "the stiffness of %s must be a number ≥ 0 (0: a hinge)", name)
				return
			}
			r.set, r.released[i], r.k[i] = true, true, k
		}
		switch v := o.get(key).(type) {
		case string:
			take(v, 0)
		case []any:
			for _, x := range v {
				name, _ := x.(string)
				take(name, 0)
			}
		case map[string]any:
			names := make([]string, 0, len(v))
			for name := range v {
				names = append(names, name)
			}
			sort.Strings(names)
			for _, name := range names {
				k, ok := toNumber(v[name])
				if !ok {
					o.fail(key, "%s: the stiffness of the connection, a number ≥ 0 (0: a hinge)", name)
					continue
				}
				take(name, k)
			}
		default:
			o.fail(key, `the rotations released: ["rz"], or {"rz": k} for a semi-rigid connection (N·m/rad)`)
		}
	}
	o.done()
	return out, true
}

// settleReleases checks the releases, and gives back to a bar the rotations of a node that no other part of the
// model would hold: where every frame at a node releases a rotation, the node itself has nothing that turns it, and
// one of its bars keeps it (n bars hinged at a node are n − 1 releases).
func (m *Model) settleReleases(e *errorList) {
	type end struct{ k, i int }
	ends := map[int][]end{}
	any := false
	for k, el := range m.elems {
		for i := range 2 {
			if !el.releases[i].set {
				continue
			}
			any = true
			path := fmt.Sprintf("elements[%d]", k)
			if el.typ.kind != kindFrame {
				e.add(path, "%s has releases: they are for frames (FRAME2D, FRAME3D)", el.typ.name)
				return
			}
		}
		if el.typ.kind == kindFrame && el.releases[0].released[0] && el.releases[1].released[0] &&
			el.releases[0].k[0] == 0 && el.releases[1].k[0] == 0 {
			e.add(fmt.Sprintf("elements[%d]", k), "releases rx at both ends: nothing holds its twist (a mechanism); keep rx at one end, or give it a stiffness")
		}
	}
	if !any {
		return
	}
	for k, el := range m.elems {
		if el.typ.kind == kindFrame {
			for i := range 2 {
				ends[el.nodes[i]] = append(ends[el.nodes[i]], end{k, i})
			}
		}
	}
	rotational := map[int]bool{} // nodes whose rotations other elements hold
	for _, el := range m.elems {
		if el.typ.kind == kindShell {
			for _, n := range el.nodes {
				rotational[n] = true
			}
		}
	}
	nodes := make([]int, 0, len(ends))
	for n := range ends {
		nodes = append(nodes, n)
	}
	sort.Ints(nodes)
	for _, n := range nodes {
		if rotational[n] {
			continue
		}
		// the directions in which something holds the rotation of the node
		var span []vec3
		full := false
		for _, x := range ends[n] {
			el := m.elems[x.k]
			r := el.releases[x.i]
			if !r.set {
				full = true
				break
			}
			for c := range 3 {
				if r.tied(c) || r.k[c] > 0 {
					span = append(span, el.bar.axes[c])
				}
			}
		}
		if full {
			continue
		}
		axes := identity3
		if a, ok := m.axes[n]; ok {
			axes = a
		}
		for d := 3; d < 6; d++ {
			if _, ok := m.fixed[n][d]; ok {
				span = append(span, vec3(axes[d-3]))
			}
		}
		for _, sp := range m.springs {
			if sp.node == n && sp.dof >= 3 {
				if sp.axes != nil {
					span = append(span, vec3(sp.axes[sp.dof-3]))
				} else {
					var v vec3
					v[sp.dof-3] = 1
					span = append(span, v)
				}
			}
		}
		for _, x := range ends[n] {
			missing := m.freeRotations(span)
			if len(missing) == 0 {
				break
			}
			el := m.elems[x.k]
			r := &el.releases[x.i]
			for c := range 3 {
				if !r.released[c] || r.k[c] > 0 {
					continue
				}
				for _, d := range missing {
					if math.Abs(el.bar.axes[c].dot(d)) > 0.1 {
						r.released[c] = false
						span = append(span, el.bar.axes[c])
						break
					}
				}
			}
			r.set = r.released[0] || r.released[1] || r.released[2]
		}
	}
}

// freeRotations are the directions of rotation (unit, orthogonal) that the vectors of span do not reach: about z in
// 2D, any in 3D.
func (m *Model) freeRotations(span []vec3) []vec3 {
	if m.Dim == 2 {
		for _, v := range span {
			if math.Abs(v[2]) > 0.5 {
				return nil
			}
		}
		return []vec3{{0, 0, 1}}
	}
	// Gram–Schmidt on the span, then the rest of the space
	var basis []vec3
	for _, v := range span {
		for _, b := range basis {
			v = v.sub(b.scale(v.dot(b)))
		}
		if n := v.norm(); n > 0.1 {
			basis = append(basis, v.scale(1/n))
		}
	}
	var out []vec3
	for _, v := range []vec3{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}} {
		for _, b := range append(append([]vec3(nil), basis...), out...) {
			v = v.sub(b.scale(v.dot(b)))
		}
		if n := v.norm(); n > 0.5 && len(basis)+len(out) < 3 {
			out = append(out, v.scale(1/n))
		}
	}
	return out
}

// frameJoint joins a released end of a frame (its hidden node) to the node of the model.
type frameJoint struct {
	elem, end    int // the element (a line hinge: the first shell of the side), its end (a line hinge: −1)
	line         int // the line hinge
	node, hidden int
	axes         mat3 // rows: the local axes of the bar
	rel          endRelease
	kTie         float64       // the stiffness of the penalty that ties the rotations not released (3D, geometry nonlinear)
	size         float64       // the length of the sub-element at the end
	arm          vec3          // the rigid offset from the node to the end of the bar, where the hinge is (§4.6)
	plastic      *plasticHinge // a plastic hinge: its bending rotations held by its law (plastic.go)
	at           float64       // the fraction of the bar's length where it is (end 2: a plastic hinge inside the bar)
}

// nz is v, or 0 where it is not given.
func nz(v float64) float64 {
	if math.IsNaN(v) {
		return 0
	}
	return v
}

// setJoints collects the released ends of the frames of a system, and the springs of the semi-rigid ones (on the
// rotations of the pair; with geometry nonlinear in 3D the joint element has them).
func (s *system) setJoints() {
	m := s.m
	s.joints, s.partner, s.jointK = nil, nil, nil
	keys := make([]int, 0, len(s.frames))
	for k, f := range s.frames {
		if len(f.joints) > 0 {
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 && len(s.lineJoints) == 0 {
		return
	}
	sort.Ints(keys)
	s.partner = map[int]int{}
	s.penalty = m.geo.on && m.Dim == 3
	for _, k := range keys {
		s.joints = append(s.joints, s.frames[k].joints...)
	}
	s.joints = append(s.joints, s.lineJoints...)
	for _, j := range s.joints {
		s.partner[j.hidden] = j.node
	}
	if s.penalty {
		return
	}
	for _, j := range s.joints {
		comps := []int{0, 1, 2}
		if m.Dim == 2 {
			comps = []int{2}
		}
		for c := range 3 {
			k := j.rel.k[c]
			if j.plastic != nil { // rigid (its elastic spring) where the analysis does not follow it
				if k = j.plastic.k0[c]; m.plasticRun() {
					k = 0
				}
			}
			if !j.rel.released[c] || k == 0 {
				continue
			}
			axis := vec3(j.axes[c])
			if m.Dim == 2 {
				axis = vec3{0, 0, 1}
			}
			n := len(comps)
			p := newPiece(2 * n)
			for a, ca := range comps {
				p.dofs[a], p.dofs[n+a] = 6*j.node+3+ca, 6*j.hidden+3+ca
			}
			for a, ca := range comps {
				for b, cb := range comps {
					v := k * axis[ca] * axis[cb]
					p.k[a*p.n+b], p.k[(n+a)*p.n+n+b] = v, v
					p.k[a*p.n+n+b], p.k[(n+a)*p.n+b] = -v, -v
				}
			}
			s.jointK = append(s.jointK, p)
		}
	}
}

// withPartners gives the degrees of freedom of a piece and those of the nodes of the hidden ones among them: the
// equations of a hinge's pair are combined, so that its node's couple with whatever its hidden node's do.
func (s *system) withPartners(dofs []int) []int {
	if len(s.partner) == 0 {
		return dofs
	}
	out := dofs
	for _, d := range dofs {
		if n, ok := s.partner[d/s.per]; ok {
			if len(out) == len(dofs) {
				out = append([]int(nil), dofs...)
			}
			out = append(out, s.per*n+d%s.per)
		}
	}
	return out
}

// tieJoints makes the hidden node of each joint held where its node is: a support of the node holds the bar's end too
// (through the rigid offset, where there is one, by the turn of the joint).
func (s *system) tieJoints() error {
	for _, j := range s.joints {
		for c := range 3 {
			n, h := 6*j.node+c, 6*j.hidden+c
			if s.eq[n] != -1 || s.eq[h] == -2 {
				continue
			}
			if j.arm == (vec3{}) {
				s.eq[h], s.u[h] = -1, s.u[n]
			} else if s.u[n] != 0 {
				return &SolveError{fmt.Sprintf("element %d: a released end with an offset at node %d, whose displacement is prescribed to a value other than 0", j.elem, j.node)}
			}
		}
		if s.penalty {
			continue
		}
		for c := range 3 {
			if s.eq[6*j.node+3+c] == -1 && s.u[6*j.node+3+c] != 0 {
				return &SolveError{fmt.Sprintf("element %d: a released end at node %d, whose rotation is prescribed to a value other than 0", j.elem, j.node)}
			}
		}
	}
	return nil
}

// hingeTurns are the turns of the equations of the joints. Exact ties: the end of the bar H moves with its node N
// through the offset r, u_H = u_N + θ_N × r + δ, θ_H = θ_N + Rᵀ·β (β about the axes of the bar), with δ and the
// components of β not released held; q = C·q', A = Cᵀ. With the penalty (3D, geometry nonlinear; no offsets there)
// only the translations are tied. A node held in local axes has been turned first: its variables are local, q_N =
// diag(Rₛᵀ, Rₛᵀ)·q_N', and T takes that in.
func (s *system) hingeTurns(skew map[int]mat3) skewSet {
	var out skewSet
	eqOr := func(d int) int {
		if e := s.eq[d]; e >= 0 {
			return e
		}
		return -1
	}
	for _, j := range s.joints {
		t := skewNode{node: -1}
		n := 6
		if s.penalty {
			n = 3
		}
		for _, base := range []int{6 * j.node, 6 * j.hidden} {
			for c := range n {
				t.eqs = append(t.eqs, eqOr(base+c)) // N, then H: translations (and rotations)
			}
		}
		for c := range n {
			e := t.eqs[n+c]
			if e >= 0 && (c < 3 || j.rel.tied(c-3)) {
				t.held = append(t.held, e)
			}
		}
		if len(t.held) == 0 {
			continue
		}
		r := j.axes
		if s.m.Dim == 2 {
			r = identity3
		}
		// C = [[I, 0], [T, G]]: T = [[I, −S(r)], [0, I]], G = diag(I, Rᵀ)
		c := make([][]float64, 2*n)
		for i := range c {
			c[i] = make([]float64, 2*n)
			c[i][i] = 1
		}
		if n == 6 {
			sk := spinOf(j.arm)
			for a := range 3 {
				for b := range 3 {
					c[6+a][3+b] = -sk[a][b]
					c[9+a][9+b] = r[b][a]
				}
				c[6+a][a], c[9+a][3+a] = 1, 1
			}
		} else {
			for a := range 3 {
				c[3+a][a] = 1
			}
		}
		if rs, ok := skew[j.node]; ok { // the block of T times diag(Rₛᵀ, Rₛᵀ)
			for row := n; row < 2*n; row++ {
				old := append([]float64(nil), c[row][:n]...)
				for b := 0; b < n; b += 3 {
					for col := range 3 {
						v := 0.0
						for k := range 3 {
							v += old[b+k] * rs[col][k]
						}
						c[row][b+col] = v
					}
				}
			}
		}
		t.a = transposeSmall(c)
		t.ai = transposeSmall(invertSmall(c))
		out = append(out, t)
	}
	return out
}

func transposeSmall(a [][]float64) [][]float64 {
	out := make([][]float64, len(a[0]))
	for i := range out {
		out[i] = make([]float64, len(a))
		for j := range a {
			out[i][j] = a[j][i]
		}
	}
	return out
}

// invertSmall inverts a small square matrix by Gauss–Jordan with partial pivoting.
func invertSmall(a [][]float64) [][]float64 {
	n := len(a)
	w := make([][]float64, n)
	for i := range w {
		w[i] = make([]float64, 2*n)
		copy(w[i], a[i])
		w[i][n+i] = 1
	}
	for col := range n {
		p := col
		for i := col + 1; i < n; i++ {
			if math.Abs(w[i][col]) > math.Abs(w[p][col]) {
				p = i
			}
		}
		w[col], w[p] = w[p], w[col]
		d := w[col][col]
		for k := range w[col] {
			w[col][k] /= d
		}
		for i := range n {
			if i != col && w[i][col] != 0 {
				f := w[i][col]
				for k := range w[i] {
					w[i][k] -= f * w[col][k]
				}
			}
		}
	}
	out := make([][]float64, n)
	for i := range out {
		out[i] = w[i][n:]
	}
	return out
}

// jointReactions gives each node the reactions of the hidden nodes of its joints: where the node is held, its bar's end
// is held through it (and where it is free both are nothing).
func (s *system) jointReactions(react []float64) {
	for _, j := range s.joints {
		var f vec3
		for c := range 3 {
			f[c] = react[6*j.hidden+c]
		}
		mo := j.arm.cross(f) // through the offset, the force at the end is a moment on the node
		for c := range 6 {
			react[6*j.node+c] += react[6*j.hidden+c]
			react[6*j.hidden+c] = 0
		}
		if s.m.Dim == 3 {
			for c := range 3 {
				react[6*j.node+3+c] += mo[c]
			}
		} else {
			react[6*j.node+5] += mo[2]
		}
	}
}

// linearSprings are the springs whose force is K·u in every analysis: the elastic supports, and the semi-rigid joints
// tied exactly.
func (s *system) linearSprings() []*piece {
	if len(s.jointK) == 0 {
		return s.springs
	}
	return append(slices.Clip(s.springs), s.jointK...)
}

// geoJoint is a joint of a frame in 3D with geometry nonlinear: a spring on the relative rotation of the pair,
// Ψ = log(Λ_Nᵀ·Λ_H) (in the axes of the node at the start, which turn with it), W = ½·Σ k_c·ψ_c², ψ = E₀·Ψ in the
// axes of the bar: k_c the penalty where the rotation is tied, the stiffness of the connection where it is released.
type geoJoint struct {
	j  frameJoint
	k  [3]float64
	e0 mat3 // rows: the axes of the bar
}

func (j *geoJoint) dofs() []int {
	n, h := 6*j.j.node+3, 6*j.j.hidden+3
	return []int{n, n + 1, n + 2, h, h + 1, h + 2}
}

// newGeoJoints makes the joints of the penalty, where they hold something.
func (p *geoProblem) newGeoJoints() {
	if !p.s.penalty {
		return
	}
	for _, j := range p.s.joints {
		g := &geoJoint{j: j, e0: j.axes}
		for c := range 3 {
			switch {
			case j.rel.tied(c):
				g.k[c] = j.kTie
			case j.plastic != nil && !p.s.m.plasticRun():
				g.k[c] = j.plastic.k0[c]
			default:
				g.k[c] = j.rel.k[c]
			}
		}
		if g.k != ([3]float64{}) || j.plastic != nil {
			p.joints = append(p.joints, g)
		}
	}
}

// jointState gives Ψ, H(Ψ), the moment g = ∂W/∂Ψ and the force on the hidden node fH (on the node, −fH).
func (p *geoProblem) jointState(g *geoJoint) (psi vec3, h mat3, gm, fH vec3, ln mat3) {
	ln = p.rot[g.j.node]
	psi = logRot(ln.t().mul(p.rot[g.j.hidden]))
	local := g.e0.vec(psi)
	var s vec3
	for c := range 3 {
		s[c] = g.k[c] * local[c]
	}
	if h := g.j.plastic; h != nil && p.s.m.plasticRun() {
		m := h.trial(local)
		for _, c := range h.comps {
			s[c] = m[c]
		}
	}
	gm = g.e0.t().vec(s)
	h = hRot(psi)
	fH = ln.vec(h.t().vec(gm))
	return
}

// jointTangent is ∂f/∂ω of a joint (6 × 6 by rows, on the spins of the node and of the hidden node), with the
// moment g given (the geometric part alone when material is false).
func (p *geoProblem) jointTangent(g *geoJoint, gm vec3, material bool) []float64 {
	ln := p.rot[g.j.node]
	psi := logRot(ln.t().mul(p.rot[g.j.hidden]))
	h := hRot(psi)
	b := h.mul(ln.t()) // δΨ = B·(δω_H − δω_N)
	fH := ln.vec(h.t().vec(gm))
	geo := ln.mul(lRot(psi, gm)).mul(b)
	var hh mat3
	if material {
		var d mat3 // the stiffness in the axes of the bar
		for l := range 3 {
			d[l][l] = g.k[l]
		}
		if h := g.j.plastic; h != nil && p.s.m.plasticRun() {
			for _, a := range h.comps {
				for _, b := range h.comps {
					d[a][b] = h.kt[a][b]
				}
			}
		}
		c := g.e0.t().mul(d).mul(g.e0)
		hh = b.t().mul(c).mul(b)
	}
	hh = hh.add(geo, 1)                          // ∂fH/∂ω_H
	hn := mat3{}.add(hh, -1).add(spinOf(fH), -1) // ∂fH/∂ω_N = −(∂fH/∂ω_H) − Spin(fH)
	out := make([]float64, 36)
	for i := range 3 {
		for j := range 3 {
			out[(3+i)*6+3+j] = hh[i][j]
			out[(3+i)*6+j] = hn[i][j]
			out[i*6+3+j] = -hh[i][j]
			out[i*6+j] = -hn[i][j]
		}
	}
	return out
}

// jointItem is a joint in the energy-conserving dynamics: its measures are ψ.
type jointItem struct {
	p *geoProblem
	g *geoJoint
}

func (it jointItem) dofs() []int   { return it.g.dofs() }
func (it jointItem) linear() bool  { return true }
func (it jointItem) size() float64 { return it.g.j.size }
func (it jointItem) strain() ([]float64, []float64) {
	g := it.g
	ln := it.p.rot[g.j.node]
	psi := logRot(ln.t().mul(it.p.rot[g.j.hidden]))
	d := g.e0.vec(psi)
	b := g.e0.mul(hRot(psi)).mul(ln.t())
	out := make([]float64, 18)
	for i := range 3 {
		for j := range 3 {
			out[i*6+j], out[i*6+3+j] = -b[i][j], b[i][j]
		}
	}
	return d[:], out
}
func (it jointItem) law(d []float64) ([]float64, float64) {
	s := make([]float64, 3)
	w := 0.0
	for c := range 3 {
		s[c] = it.g.k[c] * d[c]
		w += s[c] * d[c] / 2
	}
	return s, w
}
func (it jointItem) stiffness([]float64) []float64 {
	k := it.g.k
	return []float64{k[0], 0, 0, 0, k[1], 0, 0, 0, k[2]}
}
func (it jointItem) geometric(s []float64, add func(i, j int, v float64)) {
	gm := it.g.e0.t().vec(vec3{s[0], s[1], s[2]})
	for i, v := range it.p.jointTangent(it.g, gm, false) {
		if v != 0 {
			add(i/6, i%6, v)
		}
	}
}

// HingeResult is a released end of a frame: the rotation of the bar's end relative to its node about the bar's local
// axes released (rx, ry, rz; in FRAME2D rz), in radians, and the moment the connection takes about them where it is
// semi-rigid.
type HingeResult struct {
	Element  int                `json:"element"`
	End      string             `json:"end"`
	Node     int                `json:"node"`
	Rotation map[string]float64 `json:"rotation"`
	Moment   map[string]float64 `json:"moment,omitempty"`
	Line     *int               `json:"line,omitempty"`
	At       *float64           `json:"at,omitempty"`      // a plastic hinge inside the bar: the fraction of its length
	Plastic  *PlasticState      `json:"plastic,omitempty"` // a plastic hinge: its state (plastic.go)
}

func (s *system) hingeResults() []HingeResult {
	if len(s.joints) == 0 {
		return nil
	}
	var out []HingeResult
	for _, j := range s.joints {
		var rel vec3
		switch {
		case s.m.Dim == 2:
			rel[2] = s.u[6*j.hidden+5] - s.u[6*j.node+5]
		case s.penalty && s.geo != nil && s.geo.rot != nil:
			rel = j.axes.vec(logRot(s.geo.rot[j.node].t().mul(s.geo.rot[j.hidden])))
		default:
			var d vec3
			for c := range 3 {
				d[c] = s.u[6*j.hidden+3+c] - s.u[6*j.node+3+c]
			}
			rel = j.axes.vec(d)
		}
		h := HingeResult{Element: j.elem, Node: j.node, Rotation: map[string]float64{}}
		h.End = j.endName()
		if j.end < 0 {
			line := j.line
			h.Line = &line
		}
		if j.end == 2 {
			at := j.at
			h.At = &at
		}
		if j.plastic != nil {
			h.Plastic = j.plastic.state()
			h.Moment = map[string]float64{}
			for _, c := range j.plastic.comps {
				h.Moment[releaseNames[c]] = j.plastic.m[c]
			}
		}
		for c := range 3 {
			if !j.rel.released[c] {
				continue
			}
			name := releaseNames[c]
			h.Rotation[name] = rel[c]
			if k := j.rel.k[c]; k > 0 {
				if h.Moment == nil {
					h.Moment = map[string]float64{}
				}
				h.Moment[name] = k * rel[c]
				if j.end < 0 { // per unit length of the line
					h.Moment[name] /= j.size
				}
			}
		}
		out = append(out, h)
	}
	return out
}

// hingeSymbols draws the released ends of the bars: a ring at the end, in the plane in which it turns about each
// rotation released, labelled as a hinge or a semi-rigid connection.
func (x *viewerExporter) hingeSymbols(s symbolMesh, size float64) {
	m := x.m
	h := 0.02 * size
	// what the bars do at each node: the ends on it, those released, and how (the same of all, or "")
	type joint struct {
		ends, released int
		what           string
		mixed, drawn   bool
		shortest       float64
		elems          []string
	}
	joints := map[int]*joint{}
	whatOf := func(rel endRelease) string {
		var parts []string
		for comp := range 3 {
			if !rel.released[comp] {
				continue
			}
			if rel.k[comp] > 0 {
				parts = append(parts, fmt.Sprintf("%s semi-rigid, k = %s", releaseNames[comp], siValue(rel.k[comp], "N·m/rad")))
			} else {
				parts = append(parts, releaseNames[comp]+" released")
			}
		}
		return strings.Join(parts, ", ")
	}
	for k, el := range m.elems {
		if el.hidden() {
			continue
		}
		for i, n := range el.nodes {
			j := joints[n]
			if j == nil {
				j = &joint{shortest: math.Inf(1)}
				joints[n] = j
			}
			j.ends++
			if el.bar == nil || i > 1 || !el.releases[i].set {
				continue
			}
			what := whatOf(el.releases[i])
			j.mixed = j.mixed || j.released > 0 && what != j.what
			j.released++
			j.what, j.shortest = what, math.Min(j.shortest, el.bar.L)
			j.elems = append(j.elems, strconv.Itoa(k+1))
		}
	}
	for k, el := range m.elems {
		if el.bar == nil || el.hidden() {
			continue
		}
		g := el.bar
		for i, rel := range el.releases {
			if !rel.set {
				continue
			}
			n := el.nodes[i]
			end, dir := g.a, g.axes[0]
			if i == 1 {
				end, dir = g.b, g.axes[0].scale(-1)
			}
			rad := math.Min(0.8*h, 0.1*g.L)
			c := end.add(dir.scale(1.6 * rad))
			s.v.lift = vec3{}
			// All that meets at the node turns by itself (all the ends but one are released, or all): the hinge is the node.
			// Otherwise each is on its bar, beside the node, as the others are joined there
			j := joints[n]
			held := false
			for d := 3; d < 6; d++ {
				_, fixed := m.fixed[n][d]
				held = held || fixed
			}
			if j.ends > 1 && !j.mixed && (j.released == j.ends || j.released == j.ends-1 && !held) {
				if j.drawn {
					continue
				}
				j.drawn = true
				c, rad = m.Nodes[n], math.Min(0.8*h, 0.1*j.shortest)
				s.label(fmt.Sprintf("Hinge (node %d, element %s): %s", n+1, strings.Join(j.elems, ", "), j.what))
			} else {
				s.label(fmt.Sprintf("Hinge (element %d, %s at node %d): %s", k+1, [2]string{"start", "end"}[i], n+1, whatOf(rel)))
			}
			for comp := range 3 {
				if !rel.released[comp] {
					continue
				}
				axis := g.axes[comp]
				e1 := g.axes[(comp+1)%3]
				e2 := axis.cross(e1)
				if comp == 0 { // about the bar's own axis: a ring around it
					e1, e2 = g.axes[1], g.axes[2]
				}
				const pieces = 16
				at := func(j int) vec3 {
					th := 2 * math.Pi * float64(j) / pieces
					return c.add(e1.scale(rad * math.Cos(th))).add(e2.scale(rad * math.Sin(th)))
				}
				for j := range pieces {
					s.prism(at(j), at(j+1), 0.12*h, []int{n})
				}
			}
		}
	}
}

// jointStiffness is the largest stiffness of the bar to a rotation (EI, or GJ in 3D) of the ties of its joints.
func jointStiffness(el *element) float64 {
	kt := el.mat.E * math.Max(el.sec.Iz, nz(el.sec.Iy))
	if el.typ.dim == 3 {
		kt = math.Max(kt, el.mat.G*nz(el.sec.J))
	}
	return kt
}

// endName is the place of a joint on its bar: start, end, inside (a plastic hinge) or line (a line hinge of shells).
func (j *frameJoint) endName() string {
	switch {
	case j.end < 0:
		return "line"
	case j.end == 2:
		return "inside"
	}
	return [2]string{"start", "end"}[j.end]
}
