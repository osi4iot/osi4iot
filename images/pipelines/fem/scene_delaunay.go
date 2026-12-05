package fem

import (
	"math"
	"sort"
)

// The Delaunay triangulation of points of a plane (Bowyer–Watson), with which the plates of a scene are meshed
// (scene_plate.go). The points must be distinct.

type dtri struct {
	v [3]int // counter-clockwise
	n [3]int // the triangle across the side opposite v[k]; -1 none
}

func orient2(a, b, c [2]float64) float64 {
	return (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0])
}

// incircle > 0: d is inside the circle through a, b, c (counter-clockwise).
func incircle(a, b, c, d [2]float64) float64 {
	ax, ay := a[0]-d[0], a[1]-d[1]
	bx, by := b[0]-d[0], b[1]-d[1]
	cx, cy := c[0]-d[0], c[1]-d[1]
	return (ax*ax+ay*ay)*(bx*cy-cx*by) - (bx*bx+by*by)*(ax*cy-cx*ay) + (cx*cx+cy*cy)*(ax*by-bx*ay)
}

// delaunay gives the triangles of the points, counter-clockwise.
func delaunay(pts [][2]float64) [][3]int {
	n := len(pts)
	if n < 3 {
		return nil
	}
	lo, hi := [2]float64{math.Inf(1), math.Inf(1)}, [2]float64{math.Inf(-1), math.Inf(-1)}
	for _, p := range pts {
		for k := 0; k < 2; k++ {
			lo[k], hi[k] = math.Min(lo[k], p[k]), math.Max(hi[k], p[k])
		}
	}
	c := [2]float64{(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2}
	s := math.Max(hi[0]-lo[0], hi[1]-lo[1])
	if s == 0 {
		return nil
	}
	// in a square of side 1 about the origin, and a triangle that holds them all
	P := make([][2]float64, n+3)
	for i, p := range pts {
		P[i] = [2]float64{(p[0] - c[0]) / s, (p[1] - c[1]) / s}
	}
	P[n], P[n+1], P[n+2] = [2]float64{-1e5, -1e5}, [2]float64{1e5, -1e5}, [2]float64{0, 1e5}
	tris := []dtri{{v: [3]int{n, n + 1, n + 2}, n: [3]int{-1, -1, -1}}}
	alive := []bool{true}
	mark := []int{0}
	stamp := 0

	// in rows, the rows back and forth: each point near the one before, where the search starts
	cells := int(math.Max(1, math.Sqrt(float64(n))/2))
	order := make([]int, n)
	key := make([]int, n)
	for i := range order {
		order[i] = i
		row := min(cells-1, int((P[i][1]+0.5)*float64(cells)))
		col := min(cells-1, int((P[i][0]+0.5)*float64(cells)))
		if row%2 == 1 {
			col = cells - 1 - col
		}
		key[i] = row*cells + col
	}
	sort.SliceStable(order, func(a, b int) bool { return key[order[a]] < key[order[b]] })

	locate := func(start int, p [2]float64) int {
		t := start
		for steps := 0; steps < len(tris); steps++ {
			moved := false
			for k := 0; k < 3; k++ {
				a, b := tris[t].v[(k+1)%3], tris[t].v[(k+2)%3]
				if orient2(P[a], P[b], p) < 0 && tris[t].n[k] >= 0 {
					t, moved = tris[t].n[k], true
					break
				}
			}
			if !moved {
				return t
			}
		}
		// (a walk that went round in circles) the triangle that holds it, the least outside
		best, worst := -1, math.Inf(-1)
		for i, tr := range tris {
			if !alive[i] {
				continue
			}
			m := math.Inf(1)
			for k := 0; k < 3; k++ {
				m = math.Min(m, orient2(P[tr.v[(k+1)%3]], P[tr.v[(k+2)%3]], p))
			}
			if m > worst {
				best, worst = i, m
			}
		}
		return best
	}

	type edge struct{ a, b, outer, from int }
	last := 0
	for _, i := range order {
		p := P[i]
		t := locate(last, p)
		stamp++
		bad := []int{t}
		mark[t] = stamp
		for q := 0; q < len(bad); q++ {
			for _, nb := range tris[bad[q]].n {
				if nb >= 0 && mark[nb] != stamp {
					v := tris[nb].v
					if incircle(P[v[0]], P[v[1]], P[v[2]], p) > 0 {
						mark[nb] = stamp
						bad = append(bad, nb)
					}
				}
			}
		}
		// the cavity must be seen whole from the point: with the rounding, take in what is not
		var border []edge
		for {
			border = border[:0]
			grew := false
			for _, u := range bad {
				for k := 0; k < 3; k++ {
					nb := tris[u].n[k]
					if nb >= 0 && mark[nb] == stamp {
						continue
					}
					a, b := tris[u].v[(k+1)%3], tris[u].v[(k+2)%3]
					if orient2(P[a], P[b], p) <= 0 && nb >= 0 {
						mark[nb] = stamp
						bad = append(bad, nb)
						grew = true
						continue
					}
					border = append(border, edge{a, b, nb, u})
				}
			}
			if !grew {
				break
			}
		}
		startAt, endAt := map[int]int{}, map[int]int{}
		var made []int
		for _, e := range border {
			tris = append(tris, dtri{v: [3]int{e.a, e.b, i}, n: [3]int{-1, -1, e.outer}})
			alive = append(alive, true)
			mark = append(mark, 0)
			T := len(tris) - 1
			made = append(made, T)
			startAt[e.a], endAt[e.b] = T, T
			if e.outer >= 0 {
				for k := 0; k < 3; k++ {
					if tris[e.outer].n[k] == e.from {
						tris[e.outer].n[k] = T
					}
				}
			}
		}
		for _, T := range made {
			a, b := tris[T].v[0], tris[T].v[1]
			if x, ok := startAt[b]; ok {
				tris[T].n[0] = x
			}
			if x, ok := endAt[a]; ok {
				tris[T].n[1] = x
			}
		}
		for _, u := range bad {
			alive[u] = false
		}
		last = made[0]
	}
	var out [][3]int
	for i, tr := range tris {
		if alive[i] && tr.v[0] < n && tr.v[1] < n && tr.v[2] < n {
			out = append(out, tr.v)
		}
	}
	return out
}
