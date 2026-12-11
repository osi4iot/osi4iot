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

// skewSet are the nodes whose equations are those of their local components, of a numbering of the equations.
type skewSet []skewNode

// skewNode is a node whose equations are those of its local components.
type skewNode struct {
	node   int
	r      mat3
	blocks [2][3]int // the equations of the translations and of the rotations, −1 where there is none
	held   []int     // the equations of the components held
	others [][]int   // the equations coupled with each block, outside it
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

// setSkew finds the skew nodes of the system, once its equations are numbered.
func (s *system) setSkew() {
	m := s.m
	s.skew, s.skewOf = nil, nil
	if s.per != 6 || len(m.axes) == 0 {
		return
	}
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
		for d := range m.fixed[n] {
			if e := s.eq[6*n+d]; e >= 0 {
				sk.held = append(sk.held, e)
			}
		}
		s.skew = append(s.skew, sk)
	}
	if len(s.skew) == 0 {
		return
	}
	s.skew.link(s.k.first)
	s.skewOf = map[int]int{}
	for i, sk := range s.skew {
		s.skewOf[sk.node] = i
	}
}

// link finds the equations coupled with each block, outside it, from the profile of the matrices.
func (sk skewSet) link(first []int) {
	blockOf := map[int][2]int{}
	for i, nd := range sk {
		for b := range 2 {
			for _, e := range nd.blocks[b] {
				if e >= 0 {
					blockOf[e] = [2]int{i, b}
				}
			}
		}
	}
	seen := map[[2]int]map[int]bool{}
	note := func(at [2]int, other int) {
		if bl, ok := blockOf[other]; ok && bl == at {
			return
		}
		if seen[at] == nil {
			seen[at] = map[int]bool{}
		}
		seen[at][other] = true
	}
	for j := range first {
		bj, inJ := blockOf[j]
		for i := first[j]; i < j; i++ {
			if bi, ok := blockOf[i]; ok {
				note(bi, j)
			}
			if inJ {
				note(bj, i)
			}
		}
	}
	for i := range sk {
		sk[i].others = make([][]int, 2)
		for b := range 2 {
			sk[i].others[b] = sortedKeys(seen[[2]int{i, b}])
		}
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

// localMatrix turns a matrix on the equations (assembled in the global axes) to the local ones of the skew nodes and
// takes out the components held: their rows and columns zero, the diagonal kept (a stiffness) or zero.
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
	for _, sk := range sk {
		for b := range 2 {
			e := sk.blocks[b]
			if e[0] < 0 && e[1] < 0 && e[2] < 0 {
				continue
			}
			mix := func(get func(c int) *T) {
				var v, w [3]T
				for c := range 3 {
					if p := get(c); p != nil {
						v[c] = *p
					}
				}
				for l := range 3 {
					for c := range 3 {
						w[l] += fromReal[T](sk.r[l][c]) * v[c]
					}
				}
				for c := range 3 {
					if p := get(c); p != nil {
						*p = w[c]
					}
				}
			}
			for _, o := range sk.others[b] {
				mix(func(c int) *T {
					if e[c] < 0 {
						return nil
					}
					return at(o, e[c])
				})
			}
			// the block itself: R·B·Rᵀ
			var blk, out [3][3]T
			for i := range 3 {
				for j := range 3 {
					if e[i] >= 0 && e[j] >= 0 {
						blk[i][j] = *at(e[i], e[j])
					}
				}
			}
			for i := range 3 {
				for j := range 3 {
					var x T
					for p := range 3 {
						for q := range 3 {
							x += fromReal[T](sk.r[i][p]*sk.r[j][q]) * blk[p][q]
						}
					}
					out[i][j] = x
				}
			}
			for i := range 3 {
				for j := i; j < 3; j++ {
					if e[i] >= 0 && e[j] >= 0 {
						*at(e[i], e[j]) = out[i][j]
					}
				}
			}
		}
		for _, h := range sk.held {
			b := 0
			if h == sk.blocks[1][0] || h == sk.blocks[1][1] || h == sk.blocks[1][2] {
				b = 1
			}
			for _, o := range sk.others[b] {
				if p := at(o, h); p != nil {
					*p = 0
				}
			}
			for _, e := range sk.blocks[b] {
				if e >= 0 && e != h {
					*at(e, h) = 0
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
	for _, sk := range sk {
		for b := range 2 {
			e := sk.blocks[b]
			if e[0] < 0 && e[1] < 0 && e[2] < 0 {
				continue
			}
			mix := func(get func(c int) *float64) {
				var v, w [3]float64
				for c := range 3 {
					if p := get(c); p != nil {
						v[c] = *p
					}
				}
				for l := range 3 {
					for c := range 3 {
						w[l] += sk.r[l][c] * v[c]
					}
				}
				for c := range 3 {
					if p := get(c); p != nil {
						*p = w[c]
					}
				}
			}
			for _, o := range sk.others[b] {
				mix(func(c int) *float64 { // the rows of the block
					if e[c] < 0 {
						return nil
					}
					return at(e[c], o)
				})
				mix(func(c int) *float64 { // its columns
					if e[c] < 0 {
						return nil
					}
					return at(o, e[c])
				})
			}
			var blk, out [3][3]float64
			for i := range 3 {
				for j := range 3 {
					if e[i] >= 0 && e[j] >= 0 {
						blk[i][j] = *at(e[i], e[j])
					}
				}
			}
			for i := range 3 {
				for j := range 3 {
					for p := range 3 {
						for q := range 3 {
							out[i][j] += sk.r[i][p] * blk[p][q] * sk.r[j][q]
						}
					}
				}
			}
			for i := range 3 {
				for j := range 3 {
					if e[i] >= 0 && e[j] >= 0 {
						*at(e[i], e[j]) = out[i][j]
					}
				}
			}
		}
		for _, h := range sk.held {
			b := 0
			if h == sk.blocks[1][0] || h == sk.blocks[1][1] || h == sk.blocks[1][2] {
				b = 1
			}
			for _, o := range sk.others[b] {
				for _, p := range []*float64{at(o, h), at(h, o)} {
					if p != nil {
						*p = 0
					}
				}
			}
			for _, e := range sk.blocks[b] {
				if e >= 0 && e != h {
					*at(e, h), *at(h, e) = 0, 0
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

// localVector turns a vector on the equations to the local axes of the skew nodes, and zeroes the components held.
func localVector[T scalar](sk skewSet, v []T) {
	turnVector(sk, v, false)
	for _, sk := range sk {
		for _, h := range sk.held {
			v[h] = 0
		}
	}
}

// globalVector turns a vector on the equations from the local axes of the skew nodes to the global ones.
func globalVector[T scalar](sk skewSet, v []T) { turnVector(sk, v, true) }

func turnVector[T scalar](sk skewSet, v []T, back bool) {
	for _, sk := range sk {
		for b := range 2 {
			e := sk.blocks[b]
			var x, y [3]T
			for c := range 3 {
				if e[c] >= 0 {
					x[c] = v[e[c]]
				}
			}
			for l := range 3 {
				for c := range 3 {
					if back {
						y[l] += fromReal[T](sk.r[c][l]) * x[c]
					} else {
						y[l] += fromReal[T](sk.r[l][c]) * x[c]
					}
				}
			}
			for c := range 3 {
				if e[c] >= 0 {
					v[e[c]] = y[c]
				}
			}
		}
	}
}

// globalCopy is a vector on the equations in the global axes, v left as it is.
func globalCopy[T scalar](sk skewSet, v []T) []T {
	if len(sk) == 0 {
		return v
	}
	out := append([]T(nil), v...)
	globalVector(sk, out)
	return out
}

// localCopy is a vector on the equations in the local axes, v left as it is.
func localCopy[T scalar](sk skewSet, v []T) []T {
	if len(sk) == 0 {
		return v
	}
	out := append([]T(nil), v...)
	localVector(sk, out)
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
