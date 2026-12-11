package fem

import (
	"fmt"
	"math"
)

// Supports and springs in local axes (axes or angle on a support or on the springs of nodes): the components of the
// node's displacements and rotations along axes of its own, R the rotation whose rows are those axes in the global
// ones (local = R·global). A support that holds some of them and not others (a roller on an inclined plane) is exact:
// the node's equations are those of its local components, the stiffness, the masses and every matrix of the analysis
// are turned there by blocks, Rᵀ·A·R, and the components held are taken out of the equations (their row and column
// zero, the stiffness keeping its diagonal); the loads go there by R and the solutions come back by Rᵀ. Nothing else
// changes: the elements, the loads and the results stay in the global axes, and the reactions of such a node are given
// in both. A support that holds all three translations (or rotations), or none, is the same in any axes and is taken
// as a global one. A spring in local axes is a block Rᵀ·diag(k)·R on the global degrees of freedom.

// readAxes reads the local axes of a support or a spring: angle (degrees, about z from the global x) or axes {x, y}
// (in 3D both, y made perpendicular to x; in 2D x). ok is false when it has neither.
func (m *Model) readAxes(c *object) (r mat3, ok bool) {
	hasAngle, hasAxes := c.has("angle"), c.has("axes")
	if hasAxes {
		if _, isString := c.get("axes").(string); isString {
			return identity3, false // the springs' axes "global" (or "local" of foundations): not these
		}
	}
	switch {
	case hasAngle && hasAxes:
		c.fail("angle", "give angle or axes, not both")
		return identity3, false
	case hasAngle:
		a, _ := c.num("angle")
		a *= math.Pi / 180
		ca, sa := math.Cos(a), math.Sin(a)
		return mat3{{ca, sa, 0}, {-sa, ca, 0}, {0, 0, 1}}, true
	case !hasAxes:
		return identity3, false
	}
	o := newObject(c.at("axes"), c.get("axes"), c.e)
	if o.m == nil {
		return identity3, false
	}
	x := o.vector("x", m.Dim)
	y := o.vector("y", m.Dim)
	o.done()
	vec := func(v []float64) vec3 {
		var out vec3
		copy(out[:], v)
		return out
	}
	if x == nil {
		c.fail("axes", "needs x, the direction of the local x (and in 3D y)")
		return identity3, false
	}
	ex := vec(x)
	if ex.norm() == 0 {
		c.fail("axes", "x must not be zero")
		return identity3, false
	}
	ex = ex.scale(1 / ex.norm())
	var ey vec3
	if m.Dim == 2 {
		if y != nil {
			c.fail("axes", "in 2D give x only: y is x turned a quarter of a turn")
		}
		ey = vec3{-ex[1], ex[0], 0}
	} else {
		if y == nil {
			c.fail("axes", "in 3D needs y too (made perpendicular to x)")
			return identity3, false
		}
		ey = vec(y)
		ey = ey.sub(ex.scale(ey.dot(ex)))
		if ey.norm() < 1e-9*vec(y).norm() || ey.norm() == 0 {
			c.fail("axes", "y must not be parallel to x")
			return identity3, false
		}
		ey = ey.scale(1 / ey.norm())
	}
	return mat3{ex, ey, ex.cross(ey)}, true
}

// setAxes gives node n its local axes, which must agree with any it had.
func (m *Model) setAxes(c *object, n int, r mat3) {
	if m.axes == nil {
		m.axes = map[int]mat3{}
	}
	if old, ok := m.axes[n]; ok {
		for i := range 3 {
			if vec3(old[i]).sub(vec3(r[i])).norm() > 1e-9 {
				c.fail("axes", "node %d has other local axes in another support or spring", n)
				return
			}
		}
	}
	m.axes[n] = r
}

// skewSet are the turns of the equations of a system: the nodes held in local axes, whose equations are those of
// their local components, and the hinges of frames, whose hidden node is tied to its node (hinges.go). Each turn
// combines some equations by a matrix A: the matrices become A·K·Aᵀ, the forces A·f, the displacements solved come
// back by Aᵀ; then the equations it holds are taken out. The turns apply one after the other, in order.
type skewSet []skewNode

// skewNode is a turn: a node held in local axes (node ≥ 0, A the rotation R on its translations and its rotations),
// or the pair of a hinge (node −1).
type skewNode struct {
	node   int
	r      mat3
	blocks [2][3]int   // a node: the equations of its translations and of its rotations, −1 where there is none
	eqs    []int       // the equations it combines, −1 where there is none
	a, ai  [][]float64 // A and A⁻¹
	held   []int       // the equations it takes out
	others []int       // the equations coupled with those, outside them
}

// skewed tells whether a node needs its own equations: local axes, and a support that holds part of its translations
// or of its rotations.
func (m *Model) skewed(n int, dofs [][6]bool) bool {
	r, ok := m.axes[n]
	if !ok || len(m.fixed[n]) == 0 {
		return false
	}
	has := dofs[n]
	for b := range 2 {
		held, free := 0, 0
		for c := range 3 {
			d := 3*b + c
			if !has[d] {
				continue
			}
			// a component that the rotation does not mix with the others (rz in 2D) is as a global one
			if r[c][c] == 1 {
				continue
			}
			if _, ok := m.fixed[n][d]; ok {
				held++
			} else {
				free++
			}
		}
		if held > 0 && free > 0 {
			return true
		}
	}
	return false
}

// setSkew finds the turns of the system, once its equations are numbered: the skew nodes and the hinges.
func (s *system) setSkew() {
	m := s.m
	s.skew, s.skewOf = nil, nil
	if s.per != 6 {
		return
	}
	if len(m.axes) > 0 {
		dofs := m.nodeDOFs()
		for _, n := range sortedKeys(m.axes) {
			if !m.skewed(n, dofs) {
				continue
			}
			sk := skewNode{node: n, r: m.axes[n]}
			for b := range 2 {
				for c := range 3 {
					sk.blocks[b][c] = s.eq[6*n+3*b+c]
					if sk.blocks[b][c] < 0 {
						sk.blocks[b][c] = -1
					}
				}
			}
			sk.eqs = append(append([]int{}, sk.blocks[0][:]...), sk.blocks[1][:]...)
			sk.a, sk.ai = blockMatrix(sk.r, false), blockMatrix(sk.r, true)
			for d := range m.fixed[n] {
				if e := s.eq[6*n+d]; e >= 0 {
					sk.held = append(sk.held, e)
				}
			}
			s.skew = append(s.skew, sk)
		}
	}
	skewAxes := map[int]mat3{}
	for _, sk := range s.skew {
		skewAxes[sk.node] = sk.r
	}
	s.skew = append(s.skew, s.hingeTurns(skewAxes)...)
	if len(s.skew) == 0 {
		return
	}
	s.skew.link(s.k.first)
	s.skewOf = map[int]int{}
	for i, sk := range s.skew {
		if sk.node >= 0 {
			s.skewOf[sk.node] = i
		}
	}
}

// blockMatrix is diag(R, R), or its inverse diag(Rᵀ, Rᵀ).
func blockMatrix(r mat3, inverse bool) [][]float64 {
	a := make([][]float64, 6)
	for i := range a {
		a[i] = make([]float64, 6)
	}
	for b := range 2 {
		for i := range 3 {
			for j := range 3 {
				if inverse {
					a[3*b+i][3*b+j] = r[j][i]
				} else {
					a[3*b+i][3*b+j] = r[i][j]
				}
			}
		}
	}
	return a
}

// link finds the equations coupled with those of each turn, outside them, from the profile of the matrices.
func (sk skewSet) link(first []int) {
	of := map[int][]int{}
	for i, t := range sk {
		for _, e := range t.eqs {
			if e >= 0 {
				of[e] = append(of[e], i)
			}
		}
	}
	seen := make([]map[int]bool, len(sk))
	for i := range seen {
		seen[i] = map[int]bool{}
	}
	for j := range first {
		in := of[j]
		for i := first[j]; i < j; i++ {
			for _, t := range of[i] {
				seen[t][j] = true
			}
			for _, t := range in {
				seen[t][i] = true
			}
		}
	}
	for i := range sk {
		for _, e := range sk[i].eqs {
			delete(seen[i], e)
		}
		sk[i].others = sortedKeys(seen[i])
	}
}

func fromReal[T scalar](r float64) T {
	var z T
	switch p := any(&z).(type) {
	case *float64:
		*p = r
	case *complex128:
		*p = complex(r, 0)
	}
	return z
}

// localMatrix turns a matrix on the equations (assembled in the global axes) by the turns, A·K·Aᵀ, and takes out the
// equations held: their rows and columns zero, the diagonal kept (a stiffness) or zero.
func localMatrix[T scalar](sk skewSet, a *skyline[T], keepDiag bool) {
	if len(sk) == 0 {
		return
	}
	at := func(i, j int) *T {
		if i > j {
			i, j = j, i
		}
		if i < a.first[j] {
			return nil
		}
		return &a.v[a.start[j]+i-a.first[j]]
	}
	for _, t := range sk {
		n := len(t.eqs)
		v, w := make([]T, n), make([]T, n)
		for _, o := range t.others {
			for c, e := range t.eqs {
				v[c] = 0
				if e >= 0 {
					if p := at(o, e); p != nil {
						v[c] = *p
					}
				}
			}
			mulSmall(t.a, v, w)
			for c, e := range t.eqs {
				if e >= 0 {
					if p := at(o, e); p != nil {
						*p = w[c]
					} else if modulus(w[c]) != 0 {
						panic("fem: a turn of the equations outside the profile")
					}
				}
			}
		}
		blk := make([][]T, n)
		for i := range blk {
			blk[i] = make([]T, n)
			for j := range blk[i] {
				if t.eqs[i] >= 0 && t.eqs[j] >= 0 {
					if p := at(t.eqs[i], t.eqs[j]); p != nil {
						blk[i][j] = *p
					}
				}
			}
		}
		for i := range n {
			if t.eqs[i] < 0 {
				continue
			}
			for j := i; j < n; j++ {
				if t.eqs[j] < 0 {
					continue
				}
				var x T
				for p := range n {
					if t.a[i][p] == 0 {
						continue
					}
					for q := range n {
						if t.a[j][q] != 0 {
							x += fromReal[T](t.a[i][p]*t.a[j][q]) * blk[p][q]
						}
					}
				}
				if p := at(t.eqs[i], t.eqs[j]); p != nil {
					*p = x
				} else if modulus(x) != 0 {
					panic("fem: a turn of the equations outside the profile")
				}
			}
		}
	}
	for _, t := range sk {
		for _, h := range t.held {
			for _, o := range t.others {
				if p := at(o, h); p != nil {
					*p = 0
				}
			}
			for _, e := range t.eqs {
				if e >= 0 && e != h {
					if p := at(e, h); p != nil {
						*p = 0
					}
				}
			}
			if !keepDiag {
				*at(h, h) = 0
			} else if modulus(*at(h, h)) == 0 {
				*at(h, h) = 1
			}
		}
	}
}

// mulSmall is w = A·v.
func mulSmall[T scalar](a [][]float64, v, w []T) {
	for i := range w {
		var x T
		for j, c := range a[i] {
			if c != 0 {
				x += fromReal[T](c) * v[j]
			}
		}
		w[i] = x
	}
}

// localLU does the same with a matrix that is not symmetric.
func localLU(sk skewSet, a *luSkyline, keepDiag bool) {
	if len(sk) == 0 {
		return
	}
	at := func(i, j int) *float64 {
		if i <= j {
			if i < a.first[j] {
				return nil
			}
			return &a.u[a.start[j]+i-a.first[j]]
		}
		if j < a.first[i] {
			return nil
		}
		return &a.l[a.start[i]+j-a.first[i]]
	}
	for _, t := range sk {
		n := len(t.eqs)
		v, w := make([]float64, n), make([]float64, n)
		mix := func(get func(e int) *float64) {
			for c, e := range t.eqs {
				v[c] = 0
				if e >= 0 {
					if p := get(e); p != nil {
						v[c] = *p
					}
				}
			}
			mulSmall(t.a, v, w)
			for c, e := range t.eqs {
				if e >= 0 {
					if p := get(e); p != nil {
						*p = w[c]
					} else if w[c] != 0 {
						panic("fem: a turn of the equations outside the profile")
					}
				}
			}
		}
		for _, o := range t.others {
			mix(func(e int) *float64 { return at(e, o) }) // the rows of the turn
			mix(func(e int) *float64 { return at(o, e) }) // its columns
		}
		blk, out := make([][]float64, n), make([][]float64, n)
		for i := range blk {
			blk[i], out[i] = make([]float64, n), make([]float64, n)
			for j := range blk[i] {
				if t.eqs[i] >= 0 && t.eqs[j] >= 0 {
					if p := at(t.eqs[i], t.eqs[j]); p != nil {
						blk[i][j] = *p
					}
				}
			}
		}
		for i := range n {
			for j := range n {
				for p := range n {
					if t.a[i][p] == 0 {
						continue
					}
					for q := range n {
						out[i][j] += t.a[i][p] * blk[p][q] * t.a[j][q]
					}
				}
			}
		}
		for i := range n {
			for j := range n {
				if t.eqs[i] >= 0 && t.eqs[j] >= 0 {
					if p := at(t.eqs[i], t.eqs[j]); p != nil {
						*p = out[i][j]
					}
				}
			}
		}
	}
	for _, t := range sk {
		for _, h := range t.held {
			for _, o := range t.others {
				for _, p := range []*float64{at(o, h), at(h, o)} {
					if p != nil {
						*p = 0
					}
				}
			}
			for _, e := range t.eqs {
				if e >= 0 && e != h {
					for _, p := range []*float64{at(e, h), at(h, e)} {
						if p != nil {
							*p = 0
						}
					}
				}
			}
			if !keepDiag {
				*at(h, h) = 0
			} else if *at(h, h) == 0 {
				*at(h, h) = 1
			}
		}
	}
}

// The vectors on the equations: forces turn by A (localVector) and back by A⁻¹ (globalForce); displacements turn by
// A⁻ᵀ (localDisp) and back by Aᵀ (globalVector). The local ones lose the components held.

// localVector turns forces on the equations by the turns, and zeroes the equations held.
func localVector[T scalar](sk skewSet, v []T) {
	for i := range sk {
		turnBy(sk[i], v, false, false)
	}
	sk.zeroHeld(v)
}

// localDisp turns displacements on the equations by the turns, and zeroes the equations held.
func localDisp[T scalar](sk skewSet, v []T) {
	for i := range sk {
		turnBy(sk[i], v, true, true)
	}
	sk.zeroHeldDisp(v)
}

// globalVector turns displacements solved on the equations back to the global axes.
func globalVector[T scalar](sk skewSet, v []T) {
	for i := len(sk) - 1; i >= 0; i-- {
		turnBy(sk[i], v, false, true)
	}
}

// globalForce turns forces on the equations back to the global axes (what was held is lost).
func globalForce[T scalar](sk skewSet, v []T) {
	for i := len(sk) - 1; i >= 0; i-- {
		turnBy(sk[i], v, true, false)
	}
}

func (sk skewSet) zeroHeld(v any) {
	for _, t := range sk {
		for _, h := range t.held {
			switch x := v.(type) {
			case []float64:
				x[h] = 0
			case []complex128:
				x[h] = 0
			}
		}
	}
}

func (sk skewSet) zeroHeldDisp(v any) { sk.zeroHeld(v) }

// turnBy applies A (inverse false, transposed false), Aᵀ (false, true), A⁻¹ (true, false) or A⁻ᵀ (true, true).
func turnBy[T scalar](t skewNode, v []T, inverse, transposed bool) {
	m := t.a
	if inverse {
		m = t.ai
	}
	n := len(t.eqs)
	x := make([]T, n)
	for c, e := range t.eqs {
		if e >= 0 {
			x[c] = v[e]
		}
	}
	for i, e := range t.eqs {
		if e < 0 {
			continue
		}
		var y T
		for j := range n {
			c := m[i][j]
			if transposed {
				c = m[j][i]
			}
			if c != 0 {
				y += fromReal[T](c) * x[j]
			}
		}
		v[e] = y
	}
}

// globalCopy is a vector of displacements on the equations in the global axes, v left as it is.
func globalCopy[T scalar](sk skewSet, v []T) []T {
	if len(sk) == 0 {
		return v
	}
	out := append([]T(nil), v...)
	globalVector(sk, out)
	return out
}

// globalForceCopy is a vector of forces on the equations in the global axes, v left as it is.
func globalForceCopy[T scalar](sk skewSet, v []T) []T {
	if len(sk) == 0 {
		return v
	}
	out := append([]T(nil), v...)
	globalForce(sk, out)
	return out
}

// localDispCopy is a vector of displacements on the equations in the local axes, v left as it is.
func localDispCopy[T scalar](sk skewSet, v []T) []T {
	if len(sk) == 0 {
		return v
	}
	out := append([]T(nil), v...)
	localDisp(sk, out)
	return out
}

// holdDiag sets the diagonal of the components held to 1 in a matrix that has none there (a mass), to factorise it.
func (sk skewSet) holdDiag(a *skyline[float64]) {
	for _, nd := range sk {
		for _, h := range nd.held {
			a.v[a.start[h+1]-1] = 1
		}
	}
}

// skewHeld tells whether the global component d of node n carries a reaction of a support in local axes.
func (s *system) skewHeld(n, d int) bool {
	i, ok := s.skewOf[n]
	if !ok || s.eq[6*n+d] == -2 {
		return false
	}
	b := d / 3
	for c := range 3 {
		if _, held := s.m.fixed[n][3*b+c]; held && s.skew[i].r[c][c] != 1 {
			return true
		}
	}
	_, held := s.m.fixed[n][d]
	return held
}

// held tells whether an equation is a component held by a support in local axes.
func (sk skewSet) held(e int) bool {
	for _, sk := range sk {
		for _, h := range sk.held {
			if h == e {
				return true
			}
		}
	}
	return false
}

// localReactions gives the reactions of the nodes with local axes in those axes.
func (s *system) localReactions(react []float64) map[string]map[string]float64 {
	m := s.m
	if len(m.axes) == 0 {
		return nil
	}
	out := map[string]map[string]float64{}
	for _, n := range sortedKeys(m.axes) {
		if len(m.fixed[n]) == 0 {
			continue
		}
		r := m.axes[n]
		for b := range 2 {
			for l := range 3 {
				d := 3*b + l
				if _, ok := m.fixed[n][d]; !ok {
					continue
				}
				x := 0.0
				for c := range 3 {
					x += r[l][c] * react[6*n+3*b+c]
				}
				name := forceKeys[d]
				if out[name] == nil {
					out[name] = map[string]float64{}
				}
				out[name][fmt.Sprint(n)] = x
			}
		}
	}
	return out
}

// each gives every entry of the matrix.
func (a *luSkyline) each(fn func(i, j int, x float64)) {
	for j := range a.n {
		for i := a.first[j]; i <= j; i++ {
			if x := a.u[a.start[j]+i-a.first[j]]; x != 0 {
				fn(i, j, x)
			}
			if i < j {
				if x := a.l[a.start[j]+i-a.first[j]]; x != 0 {
					fn(j, i, x)
				}
			}
		}
	}
}
