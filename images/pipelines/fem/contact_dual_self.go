package fem

import (
	"math"
	"slices"
)

// Self contact by dual multipliers (contacts[].self with method "dual"). With the penalty both sides of the contact
// are slave and master in turn, each with half the force. Multipliers on both sides would be the same condition twice
// (the equations would be singular), so each two faces that may meet are slave and master one way only. Which way
// follows from where they are in the geometry given, so it is known before they meet, has no history, and does not change
// as they slide:
//
//   - the surface is cut into its smooth patches, at its sharp edges. Of two patches the slave is the softer one; as soft,
//     the one with the finer mesh; else the one numbered first;
//   - in one patch, which folds over itself, the slave is the one further along the axis where the two are further apart:
//     the two sides of a fold, whole, are on different sides of it.
//
// A node may then be slave of some faces and master of others (a wall between two folds): its multiplier is that of
// the first ones only, and the conditions are still independent.

// foldAngle is the cosine of the angle between two faces from which their edge is sharp: it cuts the surface in patches.
const foldAngle = 0.5

// selfDepth is how deep a point may be in the surface it is of, over the thickness of its wall there: the far side of the
// wall faces the point too, a whole thickness behind it.
const selfDepth = 2.0 / 3

// selfReach is how far behind a point, over the search of the pair, a face it went through since the last state reached
// is still found: an iteration of Newton may go much deeper than the solution.
const selfReach = 3

// selfOrder tells which of two faces of a surface in self contact is the slave.
type selfOrder struct {
	patch []int     // of each face
	rank  []int     // of each patch: of two, the slave is the lower one
	at    []vec3    // the middle of each face
	size  []float64 // of each patch, the mean of its faces
	depth []float64 // of each face: selfDepth times the thickness of the wall behind it, as much as the search
}

// smoothPatches numbers the smooth patches of a surface, in the geometry given: the faces joined by sides (in 2D, the
// sides joined by their ends) that are not sharp edges.
func (m *Model) smoothPatches(faces []facet) (patch []int, at, normals []vec3) {
	patch, at, normals = make([]int, len(faces)), make([]vec3, len(faces)), make([]vec3, len(faces))
	sides := map[[2]int][]int{} // the faces on each side (in 2D, at each end)
	ends := func(f *facet) [][2]int {
		if f.ft == nil {
			return [][2]int{{f.nodes[0], f.nodes[0]}, {f.nodes[1], f.nodes[1]}}
		}
		n := 3
		if len(f.nodes) == 4 {
			n = 4
		}
		out := make([][2]int, n)
		for i := range n {
			a, b := f.nodes[i], f.nodes[(i+1)%n]
			out[i] = [2]int{min(a, b), max(a, b)}
		}
		return out
	}
	for i := range faces {
		f := &faces[i]
		_, x, n := m.facetAt(f, middle(f), middle(f))
		at[i], normals[i] = x, n.scale(1/n.norm())
		for _, e := range ends(f) {
			sides[e] = append(sides[e], i)
		}
		patch[i] = -1
	}
	next := 0
	for i := range faces {
		if patch[i] >= 0 {
			continue
		}
		patch[i] = next
		for all := []int{i}; len(all) > 0; {
			from := all[0]
			all = all[1:]
			for _, e := range ends(&faces[from]) {
				for _, o := range sides[e] {
					if patch[o] < 0 && normals[o].dot(normals[from]) > foldAngle {
						patch[o] = next
						all = append(all, o)
					}
				}
			}
		}
		next++
	}
	return patch, at, normals
}

// newSelfOrder sorts the faces of a surface in the geometry given.
func (m *Model) newSelfOrder(pair *contactPair) *selfOrder {
	faces := pair.slave
	patch, at, normals := m.smoothPatches(faces)
	so := &selfOrder{patch: patch, at: at, size: make([]float64, slices.Max(patch)+1)}
	soft, count := make([]float64, len(so.size)), make([]float64, len(so.size))
	for k := range soft {
		soft[k] = math.Inf(1)
	}
	for i, k := range patch {
		so.size[k] += m.facetSize(&faces[i])
		count[k]++
		if mat := m.elems[faces[i].elem].mat; mat != nil {
			soft[k] = math.Min(soft[k], mat.E)
		}
	}
	for k := range so.size {
		so.size[k] /= count[k]
	}
	// the softer, the finer, the first (but for the rounding of the sizes, which would mix patches that are alike)
	before := func(a, b int) bool {
		switch {
		case math.Abs(soft[a]-soft[b]) > 1e-3*math.Max(soft[a], soft[b]):
			return soft[a] < soft[b]
		case math.Abs(so.size[a]-so.size[b]) > 1e-3*math.Max(so.size[a], so.size[b]):
			return so.size[a] < so.size[b]
		}
		return a < b
	}
	so.depth = m.wallDepths(faces, so.at, normals, pair.search)
	so.rank = make([]int, len(so.size))
	for a := range so.rank {
		for b := range so.rank {
			if a != b && before(b, a) {
				so.rank[a]++
			}
		}
	}
	return so
}

// wallDepths gives selfDepth of the thickness of the wall behind each face, in the geometry given, search at the most.
func (m *Model) wallDepths(faces []facet, at, normals []vec3, search float64) []float64 {
	reach := search / selfDepth
	grid := m.newFacetGrid(faces, reach, reach)
	out := make([]float64, len(faces))
	for i, x := range at {
		out[i] = search
		back := normals[i].scale(-1)
		for _, j := range grid.cells[grid.at(x)] {
			if j == i || normals[j].dot(back) <= 0 || m.misses(&faces[j], x, back, reach) {
				continue
			}
			if _, _, al, ok := m.project(&faces[j], x, back); ok && al > 0 {
				out[i] = math.Min(out[i], selfDepth*al)
			}
		}
	}
	return out
}

// slave tells whether of two faces the first is the slave of the second.
func (so *selfOrder) slave(i, j int) bool {
	if i == j {
		return false
	}
	if a, b := so.patch[i], so.patch[j]; a != b {
		if so.rank[a] != so.rank[b] {
			return so.rank[a] < so.rank[b]
		}
		return a < b
	}
	d, along := so.at[i].sub(so.at[j]), 0
	for c := range 3 {
		if math.Abs(d[c]) > math.Abs(d[along])*(1+1e-9) {
			along = c
		}
	}
	if d[along] != 0 {
		return d[along] > 0
	}
	return i < j
}
