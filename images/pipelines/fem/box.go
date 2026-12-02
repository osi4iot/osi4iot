package fem

import (
	"math"
	"sort"
)

// boxFaces are the faces of a box, by the side of each: bottom (z = 0), top (z = lz), front (y = 0), back
// (y = ly), left (x = 0) and right (x = lx).
var boxFaces = []string{"bottom", "top", "front", "back", "left", "right"}

// gridLines divides [0, l] into cells of about cell, with lines at the cuts given (the edges of an opening).
func gridLines(l, cell float64, n int, cuts ...float64) []float64 {
	points := []float64{0, l}
	for _, c := range cuts {
		if c > 1e-9*l && c < l*(1-1e-9) {
			points = append(points, c)
		}
	}
	sort.Float64s(points)
	var out []float64
	for i := 0; i+1 < len(points); i++ {
		a, b := points[i], points[i+1]
		parts := n
		if parts == 0 {
			parts = max(1, int(math.Round((b-a)/cell)))
		} else if len(points) > 2 {
			// with cuts, n is spread over the stretches by their length
			parts = max(1, int(math.Round(float64(n)*(b-a)/l)))
		}
		for k := 0; k < parts; k++ {
			out = append(out, a+(b-a)*float64(k)/float64(parts))
		}
	}
	return append(out, l)
}

// boxMesh is a box of shells: {lx, ly, lz, cell, nx, ny, nz, faces, opening, origin}. The faces share the nodes of
// their edges, their normals point out of the box, and an opening (centred in the top) has grid lines at its edges.
// Sets of nodes and of elements for each face, and "walls" (the four sides).
func boxMesh(o *object) map[string]any {
	t := generatedType(o, "SHELL3D", kindShell)
	lx, ly, lz := required(o, "lx"), required(o, "ly"), required(o, "lz")
	cell := positive(o, "cell")
	nx, ny, nz := o.integer("nx", 0, 1, 2000), o.integer("ny", 0, 1, 2000), o.integer("nz", 0, 1, 2000)
	opening := o.vector("opening", 2)
	origin := o.vector("origin", 3)
	faces := map[string]bool{}
	if list := o.array("faces"); list != nil {
		for _, f := range list {
			name, _ := f.(string)
			known := false
			for _, x := range boxFaces {
				known = known || name == x
			}
			if !known {
				o.fail("faces", "%v is not a face: bottom, top, front, back, left or right", f)
				continue
			}
			faces[name] = true
		}
	} else {
		for _, x := range boxFaces {
			faces[x] = true
		}
	}
	if t == nil || math.IsNaN(lx) || math.IsNaN(ly) || math.IsNaN(lz) {
		return nil
	}
	if len(faces) == 0 {
		o.fail("faces", "the box needs at least one face")
		return nil
	}
	if math.IsNaN(cell) {
		cell = math.Min(lx, math.Min(ly, lz)) / 8
	}
	var cx, cy []float64
	if opening != nil {
		if !faces["top"] {
			o.fail("opening", "is in the top, which the box does not have")
			return nil
		}
		if opening[0] <= 0 || opening[1] <= 0 || opening[0] >= lx || opening[1] >= ly {
			o.fail("opening", "must be smaller than the top: [width along x, width along y]")
			return nil
		}
		cx = []float64{(lx - opening[0]) / 2, (lx + opening[0]) / 2}
		cy = []float64{(ly - opening[1]) / 2, (ly + opening[1]) / 2}
	}
	xs, ys, zs := gridLines(lx, cell, nx, cx...), gridLines(ly, cell, ny, cy...), gridLines(lz, cell, nz)
	if (len(xs)-1)*(len(ys)-1)*2+(len(xs)-1+len(ys)-1)*(len(zs)-1)*2 > maxGenerated/6 {
		o.fail("cell", "there are too many elements: a larger cell, or fewer divisions")
		return nil
	}
	var base vec3
	copy(base[:], origin)

	index := map[[3]int]int{}
	nodes, elems := []any{}, []any{}
	nodeSets, elemSets := map[string][]int{}, map[string][]int{}
	node := func(i, j, k int) int {
		key := [3]int{i, j, k}
		if n, ok := index[key]; ok {
			return n
		}
		index[key] = len(nodes)
		nodes = append(nodes, coords(base.add(vec3{xs[i], ys[j], zs[k]}), 3))
		return index[key]
	}
	// quad adds a cell of four corners (in the order that gives the outward normal) as two triangles
	quad := func(face string, alt bool, p ...[3]int) {
		n := make([]int, 4)
		for c := range p {
			n[c] = node(p[c][0], p[c][1], p[c][2])
		}
		tris := [][3]int{{n[0], n[1], n[2]}, {n[0], n[2], n[3]}}
		if alt {
			tris = [][3]int{{n[0], n[1], n[3]}, {n[1], n[2], n[3]}}
		}
		for _, tri := range tris {
			elemSets[face] = append(elemSets[face], len(elems))
			if face != "bottom" && face != "top" {
				elemSets["walls"] = append(elemSets["walls"], len(elems))
			}
			elems = append(elems, indices(tri[0], tri[1], tri[2]))
		}
	}
	inOpening := func(i, j int) bool {
		if opening == nil {
			return false
		}
		x, y := (xs[i]+xs[i+1])/2, (ys[j]+ys[j+1])/2
		return x > cx[0] && x < cx[1] && y > cy[0] && y < cy[1]
	}
	X, Y, Z := len(xs)-1, len(ys)-1, len(zs)-1
	for i := 0; i < X; i++ {
		for j := 0; j < Y; j++ {
			alt := (i+j)%2 == 1
			if faces["bottom"] {
				quad("bottom", alt, [3]int{i, j, 0}, [3]int{i, j + 1, 0}, [3]int{i + 1, j + 1, 0}, [3]int{i + 1, j, 0})
			}
			if faces["top"] && !inOpening(i, j) {
				quad("top", alt, [3]int{i, j, Z}, [3]int{i + 1, j, Z}, [3]int{i + 1, j + 1, Z}, [3]int{i, j + 1, Z})
			}
		}
	}
	for k := 0; k < Z; k++ {
		for i := 0; i < X; i++ {
			alt := (i+k)%2 == 1
			if faces["front"] {
				quad("front", alt, [3]int{i, 0, k}, [3]int{i + 1, 0, k}, [3]int{i + 1, 0, k + 1}, [3]int{i, 0, k + 1})
			}
			if faces["back"] {
				quad("back", alt, [3]int{i, Y, k}, [3]int{i, Y, k + 1}, [3]int{i + 1, Y, k + 1}, [3]int{i + 1, Y, k})
			}
		}
		for j := 0; j < Y; j++ {
			alt := (j+k)%2 == 1
			if faces["left"] {
				quad("left", alt, [3]int{0, j, k}, [3]int{0, j, k + 1}, [3]int{0, j + 1, k + 1}, [3]int{0, j + 1, k})
			}
			if faces["right"] {
				quad("right", alt, [3]int{X, j, k}, [3]int{X, j + 1, k}, [3]int{X, j + 1, k + 1}, [3]int{X, j, k + 1})
			}
		}
	}
	// the nodes of each face (of the box's planes, if the face is there)
	for key, n := range index {
		i, j, k := key[0], key[1], key[2]
		on := map[string]bool{"bottom": k == 0, "top": k == Z, "front": j == 0, "back": j == Y, "left": i == 0, "right": i == X}
		for face, yes := range on {
			if yes && faces[face] {
				nodeSets[face] = append(nodeSets[face], n)
			}
		}
	}
	sets, elementSets := map[string]any{}, map[string]any{}
	for name, list := range nodeSets {
		sort.Ints(list)
		sets[name] = indices(list...)
	}
	for name, list := range elemSets {
		elementSets[name] = indices(list...)
	}
	return map[string]any{"elemType": t.name, "nodes": nodes, "elements": elems, "sets": sets, "elementSets": elementSets}
}
