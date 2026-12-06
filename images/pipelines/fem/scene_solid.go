package fem

import (
	"fmt"
	"math"
	"sort"
)

// Solid blocks of a scene (fem/FORMAT.md §13): a block taken as a solid (role solid, or the option solids) is meshed
// with TETRA4. A lattice of cubes in its box, each cut into 6 tetrahedra about its diagonal; the cubes whose centre is
// inside the solid are kept, and the nodes of their outside are moved to its surface. Its nodes have no rotations:
// bars, plates and rigid blocks reach it with rigid arms to its three nearest nodes; two solids are one where their
// nodes meet, else they are tied by stiff bars to four of the other one's, not in a plane.

const solidMinCells = 2 // across its smallest size

// solidMesh is the mesh of a solid block.
type solidMesh struct {
	h       float64 // its size
	nodes   []int   // its nodes (of the builder), in the order of points
	points  []vec3
	tets    [][4]int // into points
	outside []bool   // the points on its outside
	// its surface, to measure the distance to it
	sPts  []vec3
	sTris [][3]int
	grid  *triGrid
}

// meshSolid meshes a block as a solid; false (with a note) when it cannot be, and it stays rigid.
func (b *sceneBuilder) meshSolid(o *sobj) bool {
	if math.IsNaN(o.vol) || o.vol <= 0 {
		o.notes = append(o.notes, "not a closed mesh: it stays a rigid block")
		return false
	}
	d := o.size()
	h := math.Max(d[2]/4, d[0]/20)
	if b.opts.SolidSize > 0 {
		h = b.opts.SolidSize
	}
	if s := b.meshSize(o.name); s > 0 {
		h = s
	}
	h = math.Min(h, d[2]/solidMinCells)
	var n [3]int
	var s [3]float64
	cells := 1
	for k := 0; k < 3; k++ {
		n[k] = max(1, int(math.Ceil(2*o.half[k]/h-1e-9)))
		s[k] = 2 * o.half[k] / float64(n[k])
		cells *= n[k]
	}
	if cells*6 > 4*sceneMaxNodes {
		o.notes = append(o.notes, fmt.Sprintf("%d cubes of %.3g m are too many: give a larger solidSize; it stays a rigid block", cells, h))
		return false
	}
	pts, tris := weldMesh(o.mesh, b.merge)
	local := func(p vec3) vec3 {
		q := p.sub(o.c)
		return vec3{q.dot(o.ax[0]) + o.half[0], q.dot(o.ax[1]) + o.half[1], q.dot(o.ax[2]) + o.half[2]}
	}
	global := func(q vec3) vec3 {
		return o.c.add(o.ax[0].scale(q[0] - o.half[0])).add(o.ax[1].scale(q[1] - o.half[1])).add(o.ax[2].scale(q[2] - o.half[2]))
	}
	// the cubes inside: along each column of cubes (x, y), where its axis crosses the surface
	inside := make([]bool, cells)
	at := func(i, j, k int) int { return i + n[0]*(j+n[1]*k) }
	if fillOf(o) > 0.999 {
		for c := range inside {
			inside[c] = true
		}
	} else {
		lp := make([]vec3, len(pts))
		for i, p := range pts {
			lp[i] = local(p)
		}
		column := map[[2]int][]int{}
		for t, tr := range tris {
			lo, hi := [2]float64{math.Inf(1), math.Inf(1)}, [2]float64{math.Inf(-1), math.Inf(-1)}
			for _, v := range tr {
				for k := 0; k < 2; k++ {
					lo[k], hi[k] = math.Min(lo[k], lp[v][k]), math.Max(hi[k], lp[v][k])
				}
			}
			i0, i1 := max(0, int(math.Floor(lo[0]/s[0]-0.5))), min(n[0]-1, int(math.Ceil(hi[0]/s[0]-0.5)))
			j0, j1 := max(0, int(math.Floor(lo[1]/s[1]-0.5))), min(n[1]-1, int(math.Ceil(hi[1]/s[1]-0.5)))
			for i := i0; i <= i1; i++ {
				for j := j0; j <= j1; j++ {
					column[[2]int{i, j}] = append(column[[2]int{i, j}], t)
				}
			}
		}
		for i := 0; i < n[0]; i++ {
			for j := 0; j < n[1]; j++ {
				// (a little off the centre: not through an edge of the surface)
				x, y := (float64(i)+0.5+1.3e-7)*s[0], (float64(j)+0.5+0.7e-7)*s[1]
				var zs []float64
				for _, t := range column[[2]int{i, j}] {
					a, bb, c := lp[tris[t][0]], lp[tris[t][1]], lp[tris[t][2]]
					den := (bb[1]-c[1])*(a[0]-c[0]) + (c[0]-bb[0])*(a[1]-c[1])
					if den == 0 {
						continue
					}
					l1 := ((bb[1]-c[1])*(x-c[0]) + (c[0]-bb[0])*(y-c[1])) / den
					l2 := ((c[1]-a[1])*(x-c[0]) + (a[0]-c[0])*(y-c[1])) / den
					if l1 < 0 || l2 < 0 || l1+l2 > 1 {
						continue
					}
					zs = append(zs, l1*a[2]+l2*bb[2]+(1-l1-l2)*c[2])
				}
				sort.Float64s(zs)
				for k := 0; k < n[2]; k++ {
					z := (float64(k) + 0.5) * s[2]
					below := sort.SearchFloat64s(zs, z)
					inside[at(i, j, k)] = below%2 == 1
				}
			}
		}
	}
	// the tetrahedra of the cubes inside
	sm := &solidMesh{h: h}
	index := map[[3]int]int{}
	point := func(c [3]int) int {
		if p, ok := index[c]; ok {
			return p
		}
		index[c] = len(sm.points)
		sm.points = append(sm.points, global(vec3{float64(c[0]) * s[0], float64(c[1]) * s[1], float64(c[2]) * s[2]}))
		return index[c]
	}
	paths := [][3]int{{0, 1, 2}, {0, 2, 1}, {1, 0, 2}, {1, 2, 0}, {2, 0, 1}, {2, 1, 0}}
	for k := 0; k < n[2]; k++ {
		for j := 0; j < n[1]; j++ {
			for i := 0; i < n[0]; i++ {
				if !inside[at(i, j, k)] {
					continue
				}
				for _, p := range paths {
					c := [3]int{i, j, k}
					var t [4]int
					t[0] = point(c)
					for m, ax := range p {
						c[ax]++
						t[m+1] = point(c)
					}
					if tetVolume(sm.points, t) < 0 {
						t[1], t[2] = t[2], t[1]
					}
					sm.tets = append(sm.tets, t)
				}
			}
		}
	}
	if len(sm.tets) == 0 {
		o.notes = append(o.notes, fmt.Sprintf("no cube of %.3g m is inside it: give a smaller solidSize; it stays a rigid block", h))
		return false
	}
	// its outside: the faces of one tetrahedron only
	sm.outside = make([]bool, len(sm.points))
	faces := map[[3]int]int{}
	for _, t := range sm.tets {
		for _, f := range tetFaces {
			faces[sortedFace(t[f[0]], t[f[1]], t[f[2]])]++
		}
	}
	for f, c := range faces {
		if c == 1 {
			sm.outside[f[0]], sm.outside[f[1]], sm.outside[f[2]] = true, true, true
		}
	}
	// the nodes of the outside to the surface, while no tetrahedron of theirs gets too flat
	sm.sPts, sm.sTris = pts, tris
	sm.grid = newTriGrid(pts, tris, h)
	of := make([][]int, len(sm.points))
	for e, t := range sm.tets {
		for _, p := range t {
			of[p] = append(of[p], e)
		}
	}
	full := s[0] * s[1] * s[2] / 6
	for p, out := range sm.outside {
		if !out {
			continue
		}
		q, dist := sm.nearest(sm.points[p], h)
		if dist == 0 || dist > 0.75*h {
			continue
		}
		from := sm.points[p]
		for try := 0; try < 4; try++ {
			sm.points[p] = q
			ok := true
			for _, e := range of[p] {
				if tetVolume(sm.points, sm.tets[e]) < 0.1*full {
					ok = false
					break
				}
			}
			if ok {
				break
			}
			q = from.add(q.sub(from).scale(0.5))
			sm.points[p] = from
		}
	}
	vol := 0.0
	for _, t := range sm.tets {
		vol += tetVolume(sm.points, t)
	}
	// its nodes: its own (a bar or a plate at the same point is not one of them: it is reached by arms)
	sm.nodes = make([]int, len(sm.points))
	for i, p := range sm.points {
		b.nodes = append(b.nodes, p)
		sm.nodes[i] = len(b.nodes) - 1
	}
	o.solidMesh = sm
	o.notes = append(o.notes, fmt.Sprintf("solid: %d tetrahedra of %.3g m (%.1f %% of its volume)", len(sm.tets), round4(h), 100*vol/o.vol))
	return true
}

func tetVolume(p []vec3, t [4]int) float64 {
	a, b, c := p[t[1]].sub(p[t[0]]), p[t[2]].sub(p[t[0]]), p[t[3]].sub(p[t[0]])
	return a.dot(b.cross(c)) / 6
}

func sortedFace(a, b, c int) [3]int {
	f := []int{a, b, c}
	sort.Ints(f)
	return [3]int{f[0], f[1], f[2]}
}

// nearest is the point of its surface nearest to p within reach (else p and +Inf).
func (sm *solidMesh) nearest(p vec3, reach float64) (vec3, float64) {
	best, bd := p, math.Inf(1)
	if sm.grid == nil {
		return best, bd
	}
	seen := map[int]int{}
	lo, hi := p.sub(vec3{reach, reach, reach}), p.add(vec3{reach, reach, reach})
	for _, t := range sm.grid.near(lo, hi, seen, 1) {
		tr := sm.sTris[t]
		q := closestOnTriangle(p, sm.sPts[tr[0]], sm.sPts[tr[1]], sm.sPts[tr[2]])
		if d := q.sub(p).norm(); d < bd {
			best, bd = q, d
		}
	}
	return best, bd
}

// closest are its nodes nearest to p, nearest first (at most k, those farther than skip).
func (sm *solidMesh) closest(b *sceneBuilder, p vec3, k int, skip float64) []int {
	type nd struct {
		i int
		d float64
	}
	var all []nd
	for i, q := range sm.points {
		if d := q.sub(p).norm(); d > skip {
			all = append(all, nd{i, d})
		}
	}
	sort.Slice(all, func(a, c int) bool { return all[a].d < all[c].d || all[a].d == all[c].d && all[a].i < all[c].i })
	var out []int
	for _, x := range all {
		if len(out) == k {
			break
		}
		out = append(out, x.i)
	}
	return out
}

// spider reaches the solid from a node of a bar, a plate or a rigid block: rigid arms to its three nearest nodes that
// are not in a line.
func (b *sceneBuilder) spider(from int, S *sobj) {
	sm := S.solidMesh
	p := b.nodes[from]
	near := sm.closest(b, p, 12, b.merge)
	var picked []int
	for _, i := range near {
		q := sm.points[i]
		switch len(picked) {
		case 0:
		case 1:
			if q.sub(sm.points[picked[0]]).norm() <= b.merge {
				continue
			}
		case 2:
			a, c := sm.points[picked[0]], sm.points[picked[1]]
			if c.sub(a).cross(q.sub(a)).norm() <= 1e-3*sm.h*sm.h {
				continue // in their line
			}
		}
		picked = append(picked, i)
		if len(picked) == 3 {
			break
		}
	}
	for _, i := range picked {
		b.arms = append(b.arms, [2]int{from, sm.nodes[i]})
	}
}

// tieSolids makes two solids one: a node of A on B is B's node there, or it is tied to four of B's, not in a plane.
func (b *sceneBuilder) tieSolids(A, B *sobj, tol float64) {
	a, bm := A.solidMesh, B.solidMesh
	same := 0.05 * math.Min(a.h, bm.h)
	for i, p := range a.points {
		if !a.outside[i] {
			continue
		}
		if _, d := bm.nearest(p, tol+same); d > tol+same {
			continue
		}
		near := bm.closest(b, p, 16, -1)
		if len(near) > 0 && bm.points[near[0]].sub(p).norm() <= same {
			b.remap[a.nodes[i]] = bm.nodes[near[0]]
			continue
		}
		var picked []int
		for _, j := range near {
			q := bm.points[j]
			switch len(picked) {
			case 2:
				u, v := bm.points[picked[0]], bm.points[picked[1]]
				if v.sub(u).cross(q.sub(u)).norm() <= 1e-3*bm.h*bm.h {
					continue
				}
			case 3:
				u, v, w := bm.points[picked[0]], bm.points[picked[1]], bm.points[picked[2]]
				nrm := v.sub(u).cross(w.sub(u))
				if math.Abs(nrm.dot(q.sub(u))) <= 0.1*bm.h*nrm.norm() {
					continue
				}
			}
			picked = append(picked, j)
			if len(picked) == 4 {
				break
			}
		}
		for _, j := range picked {
			b.ties = append(b.ties, [2]int{a.nodes[i], bm.nodes[j]})
		}
	}
}

// solidJoints joins the solids: to each other, and to the bars, plates and rigid blocks that touch them.
func (b *sceneBuilder) solidJoints() {
	for _, t := range b.touches {
		p, q := t[0], t[1]
		if q.solidMesh == nil {
			p, q = q, p
		}
		S := q.solidMesh
		if S == nil {
			continue
		}
		tol := b.tolerance(p, q)
		switch {
		case p.solidMesh != nil:
			b.tieSolids(p, q, tol)
		case p.role == "shell":
			// the nodes of the plate on it
			for _, n := range sortedNodes(p.nodes) {
				if _, d := S.nearest(b.nodes[n], tol+p.t/2+S.h); d <= tol+p.t/2 {
					b.spider(n, q)
				}
			}
		case p.role == "rigid" && p.master >= 0:
			b.spider(p.master, q)
		}
	}
	for j, p := range b.jps {
		if b.root(j) != j || p.block == nil || p.block.solidMesh == nil || p.node < 0 {
			continue
		}
		b.spider(p.node, p.block)
	}
}

// emitSolids writes the tetrahedra of the solids and the ties, with the nodes that are one.
func (b *sceneBuilder) emitSolids() {
	at := func(n int) int {
		for {
			m, ok := b.remap[n]
			if !ok {
				return n
			}
			n = m
		}
	}
	for _, o := range b.objs {
		sm := o.solidMesh
		if sm == nil {
			continue
		}
		for _, t := range sm.tets {
			b.element(o, "TETRA4", at(sm.nodes[t[0]]), at(sm.nodes[t[1]]), at(sm.nodes[t[2]]), at(sm.nodes[t[3]]))
		}
	}
	done := map[[2]int]bool{}
	for _, t := range b.ties {
		x, y := at(t[0]), at(t[1])
		key := [2]int{min(x, y), max(x, y)}
		if x == y || done[key] {
			continue
		}
		done[key] = true
		b.element(nil, "TIE", x, y)
	}
	for i, a := range b.arms {
		b.arms[i] = [2]int{at(a[0]), at(a[1])}
	}
}
