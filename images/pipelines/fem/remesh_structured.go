package fem

import (
	"math"
	"sort"
)

// Structured meshes on the parts of a surface that are a grid of quadrilaterals (the rows and columns of the
// cylinders, cones, tori, vaults and bevels of Blender): rows of nearly equilateral triangles, each row a band of the
// grid, lower near what asks for a smaller size; the number of triangles of a row doubles or halves from one to the
// next (a row of transition between them). On a thin curved wall a regular mesh keeps the membrane state that an
// irregular one, of flat facets each turned its own way, breaks with bending.

const (
	quadMaxSkew = 40.0 // degrees a corner of a quadrilateral of two triangles may be away from a right angle
	quadMaxFold = 20.0 // degrees between its two triangles
	rowMaxCells = 4096
)

// pairQuads joins the triangles two by two into the quadrilaterals they were (glTF splits each in two): the pairs
// most like a rectangle first. Each quadrilateral: its four points in the order of its triangles, and them.
func pairQuads(pts []vec3, tris [][3]int) (quads [][4]int, of [][2]int) {
	type cand struct {
		a, b int
		q    [4]int
		skew float64
	}
	faces := map[[2]int][]int{}
	for i, t := range tris {
		for k := 0; k < 3; k++ {
			key := ekey(t[k], t[(k+1)%3])
			faces[key] = append(faces[key], i)
		}
	}
	cosFold := math.Cos(quadMaxFold * math.Pi / 180)
	var cands []cand
	for key, fs := range faces {
		if len(fs) != 2 {
			continue
		}
		A, B := tris[fs[0]], tris[fs[1]]
		// A = (u, v, a) and B = (v, u, c): the quadrilateral u c v a
		var u, v, a, c int
		found := false
		for k := 0; k < 3; k++ {
			if (A[k] == key[0] || A[k] == key[1]) && (A[(k+1)%3] == key[0] || A[(k+1)%3] == key[1]) {
				u, v, a = A[k], A[(k+1)%3], A[(k+2)%3]
				found = true
			}
		}
		if !found {
			continue
		}
		found = false
		for k := 0; k < 3; k++ {
			if B[k] == v && B[(k+1)%3] == u {
				c, found = B[(k+2)%3], true
			}
		}
		if !found || a == c {
			continue
		}
		na, nb := unit(triNormal(pts[A[0]], pts[A[1]], pts[A[2]])), unit(triNormal(pts[B[0]], pts[B[1]], pts[B[2]]))
		if na.dot(nb) < cosFold {
			continue
		}
		q := [4]int{u, c, v, a}
		skew := 0.0
		for k := 0; k < 4; k++ {
			p, x, n := pts[q[(k+3)%4]], pts[q[k]], pts[q[(k+1)%4]]
			e1, e2 := unit(p.sub(x)), unit(n.sub(x))
			ang := math.Acos(math.Max(-1, math.Min(1, e1.dot(e2)))) * 180 / math.Pi
			skew = math.Max(skew, math.Abs(ang-90))
		}
		if skew <= quadMaxSkew {
			cands = append(cands, cand{fs[0], fs[1], q, skew})
		}
	}
	sort.Slice(cands, func(i, j int) bool {
		if cands[i].skew != cands[j].skew {
			return cands[i].skew < cands[j].skew
		}
		return cands[i].a < cands[j].a || cands[i].a == cands[j].a && cands[i].b < cands[j].b
	})
	used := make([]bool, len(tris))
	for _, c := range cands {
		if used[c.a] || used[c.b] {
			continue
		}
		used[c.a], used[c.b] = true, true
		quads = append(quads, c.q)
		of = append(of, [2]int{c.a, c.b})
	}
	return quads, of
}

// gridBlock is a block of quadrilaterals in rows and columns: v[j][i] the point of row j and column i, cells[j][i] the
// quadrilateral between rows j and j+1 from column i; periodic, the columns close on themselves (the last cell of each
// row goes from column len-1 to column 0).
type gridBlock struct {
	v        [][]int
	periodic bool
	cells    [][]int
}

func (b *gridBlock) quads() []int {
	var out []int
	for _, row := range b.cells {
		for _, q := range row {
			if q >= 0 {
				out = append(out, q)
			}
		}
	}
	return out
}

// trim takes away the rows (and columns) of quadrilaterals at its sides shared with triangles out of it (shared): the
// border with the rest is then a row away from what kept it from being in rows, and the rest has room for good
// triangles. false: nothing is left.
func (b *gridBlock) trim(shared func(u, v int) bool) bool {
	row := func(j int) bool {
		n := len(b.v[j])
		for i := 0; i < len(b.cells[0]); i++ {
			if shared(b.v[j][i], b.v[j][(i+1)%n]) {
				return true
			}
		}
		return false
	}
	col := func(i int) bool {
		for j := 0; j+1 < len(b.v); j++ {
			if shared(b.v[j][i], b.v[j+1][i]) {
				return true
			}
		}
		return false
	}
	if len(b.v) > 2 && row(0) {
		b.v, b.cells = b.v[1:], b.cells[1:]
	}
	if len(b.v) > 2 && row(len(b.v)-1) {
		b.v, b.cells = b.v[:len(b.v)-1], b.cells[:len(b.cells)-1]
	}
	if !b.periodic {
		if len(b.v[0]) > 2 && col(0) {
			for j := range b.v {
				b.v[j] = b.v[j][1:]
			}
			for j := range b.cells {
				b.cells[j] = b.cells[j][1:]
			}
		}
		if n := len(b.v[0]); n > 2 && col(n-1) {
			for j := range b.v {
				b.v[j] = b.v[j][:n-1]
			}
			for j := range b.cells {
				b.cells[j] = b.cells[j][:n-2]
			}
		}
	}
	return len(b.cells) > 0 && len(b.cells[0]) > 0
}

// gridBlocks finds the blocks of the grids of quadrilaterals: from each quadrilateral not yet reached, its neighbours
// are given rows and columns while they agree (each inner point in four of them); the block is the largest band of
// whole rows (or columns) about it.
func gridBlocks(quads [][4]int) []gridBlock {
	sides := map[[2]int][]int{}
	for i, q := range quads {
		for k := 0; k < 4; k++ {
			key := ekey(q[k], q[(k+1)%4])
			sides[key] = append(sides[key], i)
		}
	}
	reached := make([]bool, len(quads))
	var blocks []gridBlock
	for seed := range quads {
		if reached[seed] {
			continue
		}
		if b, ok := growBlock(quads, sides, seed, reached); ok {
			blocks = append(blocks, b)
		}
	}
	return blocks
}

type gcoord [2]int

func growBlock(quads [][4]int, sides map[[2]int][]int, seed int, reached []bool) (gridBlock, bool) {
	coord := map[int]gcoord{} // of each point, as first given
	var period [2]int
	corners := map[int][4]gcoord{} // of each quadrilateral placed (as given to it)
	agree := func(x int, c gcoord) bool {
		e, ok := coord[x]
		if !ok {
			return true
		}
		for k := 0; k < 2; k++ {
			d := c[k] - e[k]
			if period[k] > 0 {
				d %= period[k]
			}
			if d != 0 {
				return false
			}
		}
		return true
	}
	// a point given two places a whole turn apart (the grid closes on itself): the period of that axis
	learn := func(x int, c gcoord) {
		e, ok := coord[x]
		if !ok {
			return
		}
		d := [2]int{c[0] - e[0], c[1] - e[1]}
		for k := 0; k < 2; k++ {
			if period[k] == 0 && d[1-k] == 0 && iabs(d[k]) >= 3 {
				period[k] = iabs(d[k])
			}
		}
	}
	place := func(q int, c [4]gcoord) {
		corners[q] = c
		reached[q] = true
		for k, x := range quads[q] {
			if _, ok := coord[x]; !ok {
				coord[x] = c[k]
			}
		}
	}
	place(seed, [4]gcoord{{0, 0}, {1, 0}, {1, 1}, {0, 1}})
	stack := []int{seed}
	for len(stack) > 0 {
		q := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		qv, qc := quads[q], corners[q]
		for k := 0; k < 4; k++ {
			A, B := qv[k], qv[(k+1)%4]
			cA, cB := qc[k], qc[(k+1)%4]
			prev := qc[(k+3)%4] // the corner next to A, not B
			off := gcoord{cA[0] - prev[0], cA[1] - prev[1]}
			for _, n := range sides[ekey(A, B)] {
				if n == q {
					continue
				}
				if _, done := corners[n]; done {
					continue
				}
				nv := quads[n]
				var c [4]gcoord
				ok := true
				for m := 0; m < 4; m++ {
					switch nv[m] {
					case A:
						c[m] = cA
					case B:
						c[m] = cB
					default:
						// next to A or to B in n
						if nv[(m+1)%4] == A || nv[(m+3)%4] == A {
							c[m] = gcoord{cA[0] + off[0], cA[1] + off[1]}
						} else if nv[(m+1)%4] == B || nv[(m+3)%4] == B {
							c[m] = gcoord{cB[0] + off[0], cB[1] + off[1]}
						} else {
							ok = false
						}
					}
				}
				if !ok {
					continue
				}
				for m, x := range nv {
					learn(x, c[m])
				}
				for m, x := range nv {
					ok = ok && agree(x, c[m])
				}
				if !ok {
					reached[n] = true
					continue
				}
				place(n, c)
				stack = append(stack, n)
			}
		}
	}
	norm := func(c gcoord) gcoord {
		for k := 0; k < 2; k++ {
			if period[k] > 0 {
				c[k] = ((c[k] % period[k]) + period[k]) % period[k]
			}
		}
		return c
	}
	// the cells: each quadrilateral at its lowest corner
	cell := map[gcoord]int{}
	at := map[gcoord]int{}
	placed := make([]int, 0, len(corners))
	for q := range corners {
		placed = append(placed, q)
	}
	sort.Ints(placed)
	for _, q := range placed {
		c := corners[q]
		lo := c[0]
		for _, x := range c[1:] {
			lo = gcoord{min(lo[0], x[0]), min(lo[1], x[1])}
		}
		cell[norm(lo)] = q
		for m, x := range quads[q] {
			at[norm(c[m])] = x
		}
	}
	if period[0] > 0 && period[1] > 0 {
		period[1] = 0 // a torus: its rows (some are left out)
	}
	axis := 0 // the axis of the columns of the rows (that which closes, if one does)
	if period[1] > 0 {
		axis = 1
	}
	get := func(c gcoord) (int, bool) { // a cell by (column, row)
		if axis == 1 {
			c = gcoord{c[1], c[0]}
		}
		q, ok := cell[norm(c)]
		return q, ok
	}
	seedC := corners[seed]
	sc := seedC[0]
	for _, x := range seedC[1:] {
		sc = gcoord{min(sc[0], x[0]), min(sc[1], x[1])}
	}
	if axis == 1 {
		sc = gcoord{sc[1], sc[0]}
	}
	periodic := period[axis] > 0
	best := func(rowsFirst bool) (i0, i1, j0, j1 int) {
		s := sc
		if !rowsFirst {
			s = gcoord{sc[1], sc[0]}
		}
		g := func(i, j int) bool {
			if rowsFirst {
				_, ok := get(gcoord{i, j})
				return ok
			}
			_, ok := get(gcoord{j, i})
			return ok
		}
		if rowsFirst && periodic {
			i0, i1 = 0, period[axis]-1
		} else {
			i0, i1 = s[0], s[0]
			for g(i0-1, s[1]) && i1-i0 < 100000 {
				i0--
			}
			for g(i1+1, s[1]) && i1-i0 < 100000 {
				i1++
			}
		}
		hasPoint := func(i, j int) bool {
			c := gcoord{i, j}
			if !rowsFirst {
				c = gcoord{j, i}
			}
			if axis == 1 {
				c = gcoord{c[1], c[0]}
			}
			_, ok := at[norm(c)]
			return ok
		}
		// a row of cells: whole, or but for a few (a tenth) whose corners are there (a defect of the mesh inside,
		// which the rows cover)
		whole := func(j int) bool {
			missing := 0
			for i := i0; i <= i1; i++ {
				if !g(i, j) {
					if !hasPoint(i, j) || !hasPoint(i+1, j) || !hasPoint(i, j+1) || !hasPoint(i+1, j+1) {
						return false
					}
					missing++
				}
			}
			return missing <= max(1, (i1-i0+1)/10)
		}
		j0, j1 = s[1], s[1]
		if !whole(j0) {
			return 0, -1, 0, -1
		}
		for whole(j0-1) && j1-j0 < 100000 {
			j0--
		}
		for whole(j1+1) && j1-j0 < 100000 {
			j1++
		}
		return
	}
	i0, i1, j0, j1 := best(true)
	rowsFirst := true
	if !periodic {
		a0, a1, b0, b1 := best(false)
		if (a1-a0+1)*(b1-b0+1) > (i1-i0+1)*(j1-j0+1) {
			i0, i1, j0, j1 = a0, a1, b0, b1
			rowsFirst = false
		}
	}
	if i1 < i0 || j1 < j0 || (i1-i0+1)*(j1-j0+1) < 4 {
		return gridBlock{}, false
	}
	b := gridBlock{periodic: periodic && rowsFirst}
	nCols := i1 - i0 + 2
	if b.periodic {
		nCols = period[axis]
	}
	pt := func(i, j int) (int, bool) {
		c := gcoord{i, j}
		if !rowsFirst {
			c = gcoord{j, i}
		}
		if axis == 1 {
			c = gcoord{c[1], c[0]}
		}
		x, ok := at[norm(c)]
		return x, ok
	}
	seen := map[int]bool{}
	for j := j0; j <= j1+1; j++ {
		row := make([]int, nCols)
		for i := range row {
			x, ok := pt(i0+i, j)
			if !ok || seen[x] {
				return gridBlock{}, false
			}
			seen[x] = true
			row[i] = x
		}
		b.v = append(b.v, row)
	}
	for j := j0; j <= j1; j++ {
		var row []int
		for i := i0; i <= i1; i++ {
			c := gcoord{i, j}
			if !rowsFirst {
				c = gcoord{j, i}
			}
			q, ok := get(c)
			if !ok {
				q = -1 // covered by the rows
			}
			row = append(row, q)
		}
		b.cells = append(b.cells, row)
	}
	return b, true
}

// withPoints puts the points given (sorted, from 0 to 1 or to the end) among those of a level, taking away those of the
// level nearer to one of them than a third of their spacing; periodic: in a turn from 0 to 1.
func withPoints(xs, given []float64, periodic bool) []float64 {
	if len(xs) < 2 {
		return xs
	}
	span := xs[len(xs)-1] - xs[0]
	if periodic {
		span = 1
	}
	gap := span / float64(len(xs)) / 3
	var out []float64
	for _, x := range xs {
		near := false
		for _, g := range given {
			d := math.Abs(x - g)
			if periodic {
				d = math.Min(d, 1-d)
			}
			if d < gap {
				near = true
				break
			}
		}
		if !near {
			out = append(out, x)
		}
	}
	out = append(out, given...)
	sort.Float64s(out)
	if !periodic {
		// the ends stay, once
		var kept []float64
		for _, x := range out {
			if len(kept) == 0 || x-kept[len(kept)-1] > 1e-12 {
				kept = append(kept, x)
			}
		}
		out = kept
	}
	return out
}

func iabs(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

// transpose turns the rows of a block (not periodic) into its columns.
func (b *gridBlock) transpose() {
	b.v = transposed(b.v)
	b.cells = transposed(b.cells)
}

func transposed(a [][]int) [][]int {
	t := make([][]int, len(a[0]))
	for i := range t {
		t[i] = make([]int, len(a))
		for j := range a {
			t[i][j] = a[j][i]
		}
	}
	return t
}

// blockMap is the surface of a block as a function of (u, v): u from 0 to 1 along the rows (by their length), v the
// distance across them.
type blockMap struct {
	pts      []vec3
	v        [][]int
	periodic bool
	cells    int
	uf       []float64 // u at each column
	vl       []float64 // v at each row
	rowLen   []float64
}

func newBlockMap(pts []vec3, b gridBlock) *blockMap {
	m := &blockMap{pts: pts, v: b.v, periodic: b.periodic}
	nc := len(b.v[0])
	m.cells = nc - 1
	if b.periodic {
		m.cells = nc
	}
	m.uf = make([]float64, m.cells+1)
	m.rowLen = make([]float64, len(b.v))
	for j, row := range b.v {
		cum := make([]float64, m.cells+1)
		for i := 0; i < m.cells; i++ {
			cum[i+1] = cum[i] + pts[row[(i+1)%nc]].sub(pts[row[i]]).norm()
		}
		m.rowLen[j] = cum[m.cells]
		for i := range cum {
			if cum[m.cells] > 0 {
				m.uf[i] += cum[i] / cum[m.cells] / float64(len(b.v))
			}
		}
	}
	m.uf[m.cells] = 1
	m.vl = make([]float64, len(b.v))
	for j := 1; j < len(b.v); j++ {
		d := 0.0
		for i := range b.v[j] {
			d += pts[b.v[j][i]].sub(pts[b.v[j-1][i]]).norm()
		}
		m.vl[j] = m.vl[j-1] + d/float64(len(b.v[j]))
	}
	return m
}

func locate(xs []float64, x float64) (int, float64) {
	k := sort.SearchFloat64s(xs, x) - 1
	k = max(0, min(k, len(xs)-2))
	d := xs[k+1] - xs[k]
	t := 0.0
	if d > 0 {
		t = (x - xs[k]) / d
	}
	return k, math.Max(0, math.Min(1, t))
}

// at is the point (u, v) of the smooth surface through the points of the grid (Catmull-Rom splines along the rows,
// and across them where the rows are about evenly spaced): not on the flat facets of the grid, whose points are a bit
// off the surface between those of the grid, which on a thin curved wall would be dents.
func (m *blockMap) at(u, v float64) vec3 {
	if m.periodic {
		u -= math.Floor(u)
	}
	j, t := locate(m.vl, v)
	i, s := locate(m.uf, u)
	p1, p2 := m.rowAt(j, i, s), m.rowAt(j+1, i, s)
	n := len(m.vl)
	ratio := func(a, b float64) float64 { return math.Max(a, b) / math.Max(math.Min(a, b), 1e-300) }
	d1 := m.vl[j+1] - m.vl[j]
	if (j >= 1 && ratio(m.vl[j]-m.vl[j-1], d1) > 2) || (j+2 < n && ratio(m.vl[j+2]-m.vl[j+1], d1) > 2) {
		return p1.scale(1 - t).add(p2.scale(t))
	}
	p0, p3 := p1.scale(2).sub(p2), p2.scale(2).sub(p1)
	if j >= 1 {
		p0 = m.rowAt(j-1, i, s)
	}
	if j+2 < n {
		p3 = m.rowAt(j+2, i, s)
	}
	return catmullRom(p0, p1, p2, p3, t)
}

// grid is the point of row j and column i; out of the ends of a row that is not periodic, reflected about its end.
func (m *blockMap) grid(j, i int) vec3 {
	nc := len(m.v[0])
	if m.periodic {
		return m.pts[m.v[j][((i%nc)+nc)%nc]]
	}
	switch {
	case i < 0:
		return m.pts[m.v[j][0]].scale(2).sub(m.grid(j, -i))
	case i >= nc:
		return m.pts[m.v[j][nc-1]].scale(2).sub(m.grid(j, 2*(nc-1)-i))
	}
	return m.pts[m.v[j][i]]
}

func (m *blockMap) rowAt(j, i int, s float64) vec3 {
	return catmullRom(m.grid(j, i-1), m.grid(j, i), m.grid(j, i+1), m.grid(j, i+2), s)
}

// catmullRom is the point at t (from 0 to 1) between p1 and p2 of the spline through p0, p1, p2 and p3.
func catmullRom(p0, p1, p2, p3 vec3, t float64) vec3 {
	t2, t3 := t*t, t*t*t
	return p0.scale(-0.5*t3 + t2 - 0.5*t).add(p1.scale(1.5*t3 - 2.5*t2 + 1)).add(p2.scale(-1.5*t3 + 2*t2 + 0.5*t)).add(p3.scale(0.5*t3 - 0.5*t2))
}

func (m *blockMap) length(v float64) float64 {
	j, t := locate(m.vl, v)
	return m.rowLen[j]*(1-t) + m.rowLen[j+1]*t
}

// structured is the mesh of a block: its points, triangles and the points of its border (those another mesh must
// share).
type structured struct {
	pts    []vec3
	tris   [][3]int
	border []vec3
}

// shared tells the sides of a block that another mesh meets: its first and last rows, its first and last columns
// (not periodic). On them the block keeps the points of the grid, which that mesh keeps too.
type shared struct{ first, last, sides bool }

// meshBlock meshes a block in rows of the size asked (the smallest along each row), the triangles turned as those
// of the surface (flip: the other way round from the order of the rows and columns).
func meshBlock(m *blockMap, size func(vec3) float64, flip bool, sh shared) structured {
	samples := max(16, min(m.cells, 256))
	hRow := func(v float64) float64 {
		h := math.Inf(1)
		for k := 0; k <= samples; k++ {
			h = math.Min(h, size(m.at(float64(k)/float64(samples), v)))
		}
		return h
	}
	const rise = 0.8660254037844386 // the height of an equilateral triangle of side 1
	V := m.vl[len(m.vl)-1]
	lev := []float64{0}
	for v := 0.0; v < V*(1-1e-9); {
		a := hRow(v)
		a = math.Min(a, hRow(math.Min(V, v+rise*a)))
		v += rise * a
		lev = append(lev, v)
	}
	if n := len(lev); n > 2 && lev[n-1]-V > 0.5*(lev[n-1]-lev[n-2]) {
		lev = lev[:n-1]
	}
	last := lev[len(lev)-1]
	if len(lev) < 2 || last <= 0 {
		return structured{}
	}
	for k := range lev {
		lev[k] *= V / last
	}
	if sh.sides {
		lev = withPoints(lev, m.vl, false)
	}
	rows := len(lev) - 1
	// the triangles across each row: n0·2^k, k changing by one at most from a row to the next
	a := make([]float64, rows)
	lmax, amax := 0.0, 0.0
	for k := range a {
		a[k] = (lev[k+1] - lev[k]) / rise
		amax = math.Max(amax, a[k])
		lmax = math.Max(lmax, m.length((lev[k]+lev[k+1])/2))
	}
	minN := 1
	if m.periodic {
		minN = 6
	}
	n0 := max(minN, int(math.Round(lmax/amax)))
	pow := make([]int, rows)
	for k := range pow {
		r := m.length((lev[k]+lev[k+1])/2) / (a[k] * float64(n0))
		pow[k] = max(0, int(math.Round(math.Log2(math.Max(r, 1e-9)))))
		for n0<<pow[k] > rowMaxCells && pow[k] > 0 {
			pow[k]--
		}
	}
	for changed := true; changed; {
		changed = false
		for k := range pow {
			for _, x := range []int{k - 1, k + 1} {
				if x >= 0 && x < rows && pow[x]-1 > pow[k] {
					pow[k] = pow[x] - 1
					changed = true
				}
			}
		}
	}
	// the points of each level: count and shift (in cells of its own) so that rows of the same count zigzag and the
	// finer level of a change has the points of the coarser one
	count := make([]int, rows+1)
	shift := make([]float64, rows+1)
	for l := 0; l <= rows; l++ {
		switch {
		case l == 0:
			count[l] = n0 << pow[0]
		case l == rows:
			count[l] = n0 << pow[rows-1]
		default:
			count[l] = n0 << max(pow[l-1], pow[l])
		}
		if l == 0 {
			continue
		}
		switch {
		case count[l] == count[l-1]:
			shift[l] = math.Mod(shift[l-1]+0.5, 1)
		case count[l] > count[l-1]:
			shift[l] = math.Mod(shift[l-1]*float64(count[l]/count[l-1]), 1)
		default:
			shift[l] = shift[l-1] / float64(count[l-1]/count[l])
		}
	}
	var out structured
	levels := make([][]int, rows+1)
	us := make([][]float64, rows+1)
	for l := 0; l <= rows; l++ {
		var u []float64
		n := count[l]
		if !m.periodic {
			u = append(u, 0)
		}
		for k := 0; k < n+1; k++ {
			x := (float64(k) + shift[l]) / float64(n)
			if m.periodic {
				if k < n {
					u = append(u, x)
				}
			} else if x > 1e-9 && x < 1-1e-9 {
				u = append(u, x)
			}
		}
		if !m.periodic {
			u = append(u, 1)
		}
		if l == 0 && sh.first || l == rows && sh.last {
			if m.periodic {
				u = withPoints(u, m.uf[:len(m.uf)-1], true)
			} else {
				u = withPoints(u, m.uf, false)
			}
		}
		us[l] = u
		for k, x := range u {
			p := m.at(x, lev[l])
			levels[l] = append(levels[l], len(out.pts))
			out.pts = append(out.pts, p)
			if l == 0 || l == rows || !m.periodic && (k == 0 || k == len(u)-1) {
				out.border = append(out.border, p)
			}
		}
	}
	tri := func(a, b, c int) {
		if flip {
			b, c = c, b
		}
		out.tris = append(out.tris, [3]int{a, b, c})
	}
	for l := 0; l < rows; l++ {
		B, T := levels[l], levels[l+1]
		uB, uT := us[l], us[l+1]
		nB, nT := len(B), len(T)
		if m.periodic {
			// start the top at its point nearest above the first of the bottom
			j0, bd := 0, math.Inf(1)
			for j, x := range uT {
				d := math.Abs(x - uB[0])
				d = math.Min(d, 1-d)
				if d < bd {
					j0, bd = j, d
				}
			}
			b := func(i int) int { return B[i%nB] }
			t := func(j int) int { return T[(j0+j)%nT] }
			i, j := 0, 0
			for i < nB || j < nT {
				advanceBottom := j == nT
				if i < nB && j < nT {
					advanceBottom = out.pts[b(i+1)].sub(out.pts[t(j)]).norm() < out.pts[b(i)].sub(out.pts[t(j+1)]).norm()
				}
				if advanceBottom {
					tri(b(i), b(i+1), t(j))
					i++
				} else {
					tri(b(i), t(j+1), t(j))
					j++
				}
			}
			continue
		}
		i, j := 0, 0
		for i < nB-1 || j < nT-1 {
			advanceBottom := j == nT-1
			if i < nB-1 && j < nT-1 {
				advanceBottom = out.pts[B[i+1]].sub(out.pts[T[j]]).norm() < out.pts[B[i]].sub(out.pts[T[j+1]]).norm()
			}
			if advanceBottom {
				tri(B[i], B[i+1], T[j])
				i++
			} else {
				tri(B[i], T[j+1], T[j])
				j++
			}
		}
	}
	return out
}
