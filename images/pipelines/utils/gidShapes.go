package utils

import (
	"math"
	"slices"
	"strings"
)

// The elements of GiD: where their nodes and their Gauss points are, in natural coordinates, and how they are drawn.
// Those of the triangles, tetrahedra and prisms go from 0 to 1, and the others from −1 to 1
// (https://gidsimulation.atlassian.net/wiki/spaces/GCM/pages/2385543547). Their nodes are in hierarchical order: the
// corners, the middles of the edges and the centres.

type gidShape struct {
	family  string
	dim     int // 1 bars, 2 surfaces, 3 volumes
	corners [][3]float64
	edges   [][2]int // in the order of the nodes in their middles
	centres [][]int  // the corners of the faces (and of the element) with a node in the middle
	faces   [][]int  // of the volumes
	per     []int    // how many nodes it may have
}

var gidShapes = map[string]*gidShape{
	"linear":   {family: "linear", dim: 1, corners: [][3]float64{{-1}, {1}}, edges: [][2]int{{0, 1}}, per: []int{2, 3}},
	"triangle": {family: "triangle", dim: 2, corners: [][3]float64{{0, 0}, {1, 0}, {0, 1}}, edges: [][2]int{{0, 1}, {1, 2}, {2, 0}}, per: []int{3, 6}},
	"quadrilateral": {family: "quadrilateral", dim: 2, corners: [][3]float64{{-1, -1}, {1, -1}, {1, 1}, {-1, 1}}, edges: [][2]int{{0, 1}, {1, 2}, {2, 3}, {3, 0}},
		centres: [][]int{{0, 1, 2, 3}}, per: []int{4, 8, 9}},
	"tetrahedra": {family: "tetrahedra", dim: 3, corners: [][3]float64{{0, 0, 0}, {1, 0, 0}, {0, 1, 0}, {0, 0, 1}},
		edges: [][2]int{{0, 1}, {1, 2}, {2, 0}, {0, 3}, {1, 3}, {2, 3}}, faces: [][]int{{0, 1, 2}, {0, 1, 3}, {1, 2, 3}, {2, 0, 3}}, per: []int{4, 10}},
	"hexahedra": {family: "hexahedra", dim: 3,
		corners: [][3]float64{{-1, -1, -1}, {1, -1, -1}, {1, 1, -1}, {-1, 1, -1}, {-1, -1, 1}, {1, -1, 1}, {1, 1, 1}, {-1, 1, 1}},
		edges:   [][2]int{{0, 1}, {1, 2}, {2, 3}, {3, 0}, {0, 4}, {1, 5}, {2, 6}, {3, 7}, {4, 5}, {5, 6}, {6, 7}, {7, 4}},
		centres: [][]int{{0, 1, 2, 3}, {0, 1, 5, 4}, {1, 2, 6, 5}, {2, 3, 7, 6}, {3, 0, 4, 7}, {4, 5, 6, 7}, {0, 1, 2, 3, 4, 5, 6, 7}},
		faces:   [][]int{{0, 1, 2, 3}, {0, 1, 5, 4}, {1, 2, 6, 5}, {2, 3, 7, 6}, {3, 0, 4, 7}, {4, 5, 6, 7}}, per: []int{8, 20, 27}},
	"prism": {family: "prism", dim: 3, corners: [][3]float64{{0, 0, 0}, {1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {1, 0, 1}, {0, 1, 1}},
		edges:   [][2]int{{0, 1}, {1, 2}, {2, 0}, {0, 3}, {1, 4}, {2, 5}, {3, 4}, {4, 5}, {5, 3}},
		centres: [][]int{{0, 1, 4, 3}, {1, 2, 5, 4}, {2, 0, 3, 5}},
		faces:   [][]int{{0, 1, 2}, {3, 4, 5}, {0, 1, 4, 3}, {1, 2, 5, 4}, {2, 0, 3, 5}}, per: []int{6, 15, 18}},
	"pyramid": {family: "pyramid", dim: 3, corners: [][3]float64{{-1, -1, -1}, {1, -1, -1}, {1, 1, -1}, {-1, 1, -1}, {0, 0, 1}},
		edges: [][2]int{{0, 1}, {1, 2}, {2, 3}, {3, 0}, {0, 4}, {1, 4}, {2, 4}, {3, 4}},
		faces: [][]int{{0, 1, 2, 3}, {0, 1, 4}, {1, 2, 4}, {2, 3, 4}, {3, 0, 4}}, per: []int{5, 13}},
}

// gidFamily is the name of a type of element, as it is written in different places
func gidFamily(word string) string {
	word = strings.ToLower(word)
	switch word {
	case "line":
		return "linear"
	case "piramid":
		return "pyramid"
	case "tetrahedron":
		return "tetrahedra"
	case "hexahedron":
		return "hexahedra"
	}
	return word
}

// natural is where a node is
func (s *gidShape) natural(node int) [3]float64 {
	var of []int
	switch n := node - len(s.corners); {
	case n < 0:
		return s.corners[node]
	case n < len(s.edges):
		of = s.edges[n][:]
	default:
		of = s.centres[n-len(s.edges)]
	}
	var out [3]float64
	for _, c := range of {
		for i := range out {
			out[i] += s.corners[c][i] / float64(len(of))
		}
	}
	return out
}

// onFace gives the nodes of a face, in the order of those of a triangle or a quadrilateral: its corners, the middles of
// its edges and its centre, as many as an element of per nodes has.
func (s *gidShape) onFace(corners []int, per int) []int {
	out := slices.Clone(corners)
	if per < len(s.corners)+len(s.edges) {
		return out
	}
	for i, a := range corners {
		b := corners[(i+1)%len(corners)]
		out = append(out, len(s.corners)+slices.IndexFunc(s.edges, func(e [2]int) bool { return e == [2]int{a, b} || e == [2]int{b, a} }))
	}
	if first := len(s.corners) + len(s.edges); per > first && len(corners) == 4 {
		sorted := func(l []int) []int { l = slices.Clone(l); slices.Sort(l); return l }
		if i := slices.IndexFunc(s.centres, func(c []int) bool { return slices.Equal(sorted(c), sorted(corners)) }); i >= 0 {
			out = append(out, first+i)
		}
	}
	return out
}

// gidPart is a triangle that a face is drawn with: which of its nodes, and which of its edges are of the element, as
// MeshResult.Edges says
type gidPart struct {
	nodes [3]int
	edges byte
}

// of the faces with 3, 6, 4, 8 and 9 nodes
var gidParts = map[int][]gidPart{
	3: {{[3]int{0, 1, 2}, 7}},
	6: {{[3]int{0, 3, 5}, 5}, {[3]int{3, 1, 4}, 3}, {[3]int{5, 4, 2}, 6}, {[3]int{3, 4, 5}, 0}},
	4: {{[3]int{0, 1, 2}, 3}, {[3]int{0, 2, 3}, 6}},
	8: {{[3]int{0, 4, 7}, 5}, {[3]int{4, 1, 5}, 3}, {[3]int{5, 2, 6}, 3}, {[3]int{6, 3, 7}, 3}, {[3]int{4, 5, 6}, 0}, {[3]int{4, 6, 7}, 0}},
	9: {{[3]int{0, 4, 7}, 5}, {[3]int{4, 1, 5}, 3}, {[3]int{5, 2, 6}, 3}, {[3]int{6, 3, 7}, 3}, {[3]int{4, 5, 8}, 0}, {[3]int{5, 6, 8}, 0}, {[3]int{6, 7, 8}, 0}, {[3]int{7, 4, 8}, 0}},
}

// The Gauss points that GiD knows by their number ("Natural Coordinates: Internal")
func gidInternal(family string, count int) [][3]float64 {
	if count == 1 {
		return [][3]float64{map[string][3]float64{"triangle": {1.0 / 3, 1.0 / 3}, "tetrahedra": {0.25, 0.25, 0.25}, "prism": {1.0 / 3, 1.0 / 3, 0.5}, "pyramid": {0, 0, -0.5}}[family]}
	}
	scaled := func(a float64, of ...[3]float64) [][3]float64 {
		for i := range of {
			for c := range of[i] {
				of[i][c] *= a
			}
		}
		return of
	}
	third := 1 / math.Sqrt(3)
	fifth := math.Sqrt(0.6)
	switch {
	case family == "triangle" && count == 3:
		return [][3]float64{{0.5, 0}, {0.5, 0.5}, {0, 0.5}}
	case family == "triangle" && count == 6:
		a, b, c, d := 0.09157621, 0.81684757, 0.44594849, 0.10810301
		return [][3]float64{{a, a}, {b, a}, {a, b}, {c, d}, {c, c}, {d, c}}
	case family == "quadrilateral" && count == 4:
		return scaled(third, [3]float64{-1, -1}, [3]float64{1, -1}, [3]float64{1, 1}, [3]float64{-1, 1})
	case family == "quadrilateral" && count == 9:
		return scaled(fifth, [3]float64{-1, -1}, [3]float64{1, -1}, [3]float64{1, 1}, [3]float64{-1, 1},
			[3]float64{0, -1}, [3]float64{1, 0}, [3]float64{0, 1}, [3]float64{-1, 0}, [3]float64{})
	case family == "tetrahedra" && count == 4:
		a, b := (5+3*math.Sqrt(5))/20, (5-math.Sqrt(5))/20
		return [][3]float64{{b, b, b}, {a, b, b}, {b, a, b}, {b, b, a}}
	case family == "tetrahedra" && count == 10:
		a, b, c := 0.108103018168070, 0.445948490915965, 0.816847572980459
		return [][3]float64{{a, a, a}, {c, a, a}, {a, c, a}, {a, a, c}, {b, a, a}, {b, b, a}, {a, b, a}, {a, a, b}, {b, a, b}, {a, b, b}}
	case family == "hexahedra" && count == 8:
		return scaled(third, slices.Clone(gidShapes[family].corners)...)
	case family == "hexahedra" && count == 27:
		return scaled(fifth, [3]float64{-1, -1, -1}, [3]float64{1, -1, -1}, [3]float64{1, 1, -1}, [3]float64{-1, 1, -1},
			[3]float64{-1, -1, 1}, [3]float64{1, -1, 1}, [3]float64{1, 1, 1}, [3]float64{-1, 1, 1},
			[3]float64{0, -1, -1}, [3]float64{1, 0, -1}, [3]float64{0, 1, -1}, [3]float64{-1, 0, -1},
			[3]float64{-1, -1, 0}, [3]float64{1, -1, 0}, [3]float64{1, 1, 0}, [3]float64{-1, 1, 0},
			[3]float64{0, -1, 1}, [3]float64{1, 0, 1}, [3]float64{0, 1, 1}, [3]float64{-1, 0, 1},
			[3]float64{0, 0, -1}, [3]float64{0, -1, 0}, [3]float64{1, 0, 0}, [3]float64{0, 1, 0}, [3]float64{-1, 0, 0}, [3]float64{0, 0, 1}, [3]float64{})
	case family == "prism" && count == 6:
		a, b, c, d := 1.0/6, 4.0/6, 0.5-third/2, 0.5+third/2
		return [][3]float64{{a, a, c}, {b, a, c}, {a, b, c}, {a, a, d}, {b, a, d}, {a, b, d}}
	case family == "pyramid" && count == 5:
		a, b, c := 8*math.Sqrt(2.0/15)/5, -2.0/3, 0.4
		return [][3]float64{{-a, -a, b}, {a, -a, b}, {a, a, b}, {-a, a, b}, {0, 0, c}}
	}
	return nil
}

// gidLine is where the Gauss points of a bar are, equally spaced
func gidLine(count int, ends bool) [][3]float64 {
	out := make([][3]float64, count)
	for i := range out {
		if ends && count > 1 {
			out[i][0] = 2*float64(i)/float64(count-1) - 1
		} else {
			out[i][0] = 2*float64(i+1)/float64(count+1) - 1
		}
	}
	return out
}

// gidExtrapolate says what the value at each place of an element takes of each of its Gauss points: the polynomial of the
// corners of the element through them (by least squares when there are more), a linear one when they do not give for it,
// or else their mean.
func gidExtrapolate(family string, points, to [][3]float64) [][]float64 {
	bases := []func(p [3]float64) []float64{func(p [3]float64) []float64 { return []float64{1} }}
	linear := func(p [3]float64) []float64 {
		switch gidShapes[family].dim {
		case 1:
			return []float64{1, p[0]}
		case 2:
			return []float64{1, p[0], p[1]}
		}
		return []float64{1, p[0], p[1], p[2]}
	}
	bases = append(bases, linear)
	switch family {
	case "quadrilateral":
		bases = append(bases, func(p [3]float64) []float64 { return []float64{1, p[0], p[1], p[0] * p[1]} })
	case "hexahedra":
		bases = append(bases, func(p [3]float64) []float64 {
			return []float64{1, p[0], p[1], p[2], p[0] * p[1], p[1] * p[2], p[0] * p[2], p[0] * p[1] * p[2]}
		})
	case "prism":
		bases = append(bases, func(p [3]float64) []float64 { return []float64{1, p[0], p[1], p[2], p[0] * p[2], p[1] * p[2]} })
	case "pyramid":
		bases = append(bases, func(p [3]float64) []float64 { return []float64{1, p[0], p[1], p[2], p[0] * p[1]} })
	}
	for b := len(bases) - 1; b >= 0; b-- {
		basis := bases[b]
		n := len(basis(to[0]))
		if n > len(points) {
			continue
		}
		// (AᵀA) X = Aᵀ, with the basis at the points in the rows of A
		rows := make([][]float64, n)
		for i := range rows {
			rows[i] = make([]float64, n+len(points))
		}
		for k, p := range points {
			v := basis(p)
			for i := range n {
				for j := range n {
					rows[i][j] += v[i] * v[j]
				}
				rows[i][n+k] = v[i]
			}
		}
		if !gidSolve(rows) {
			continue
		}
		out := make([][]float64, len(to))
		for t, p := range to {
			v := basis(p)
			out[t] = make([]float64, len(points))
			for k := range points {
				for i := range n {
					out[t][k] += v[i] * rows[i][n+k]
				}
			}
		}
		return out
	}
	return nil
}

// gidSolve leaves in the last columns of the rows the solution of the system of the first ones; false: it has none
func gidSolve(rows [][]float64) bool {
	for i := range rows {
		best := i
		for r := i; r < len(rows); r++ {
			if math.Abs(rows[r][i]) > math.Abs(rows[best][i]) {
				best = r
			}
		}
		rows[i], rows[best] = rows[best], rows[i]
		if math.Abs(rows[i][i]) < 1e-9 {
			return false
		}
		for r := range rows {
			if f := rows[r][i] / rows[i][i]; r != i && f != 0 {
				for c := i; c < len(rows[r]); c++ {
					rows[r][c] -= f * rows[i][c]
				}
			}
		}
	}
	for i := range rows {
		for c := len(rows); c < len(rows[i]); c++ {
			rows[i][c] /= rows[i][i]
		}
	}
	return true
}
