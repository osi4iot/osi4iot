package fem

import "math"

// Geometry of the solids of a scene (scene.go): their box, volume and overlaps.

// bestBox is the box of a mesh of least volume among three candidates: the axes of its object, its principal axes
// of inertia (of its surface) and those of its largest flat face. Its axes are sorted from the largest size.
func bestBox(m *sceneMesh) (axes [3]vec3, centre vec3, half [3]float64) {
	candidates := [][3]vec3{m.axes, principalAxes(m), faceAxes(m)}
	best := math.Inf(1)
	var size float64
	for _, p := range m.points {
		size = math.Max(size, p.norm())
	}
	for _, ax := range candidates {
		c, h := boxAlong(m.points, ax)
		vol := (h[0] + 1e-9*size) * (h[1] + 1e-9*size) * (h[2] + 1e-9*size)
		if vol < best*(1-1e-9) {
			best, axes, centre, half = vol, ax, c, h
		}
	}
	// from the largest size, right-handed
	for i := 0; i < 3; i++ {
		for j := i + 1; j < 3; j++ {
			if half[j] > half[i]*(1+1e-9) {
				half[i], half[j] = half[j], half[i]
				axes[i], axes[j] = axes[j], axes[i]
			}
		}
	}
	axes[2] = axes[0].cross(axes[1])
	return axes, centre, half
}

func boxAlong(points []vec3, ax [3]vec3) (centre vec3, half [3]float64) {
	for k := 0; k < 3; k++ {
		lo, hi := math.Inf(1), math.Inf(-1)
		for _, p := range points {
			d := p.dot(ax[k])
			lo, hi = math.Min(lo, d), math.Max(hi, d)
		}
		half[k] = (hi - lo) / 2
		centre = centre.add(ax[k].scale((hi + lo) / 2))
	}
	return centre, half
}

// principalAxes are the principal axes of the surface of a mesh: of its second moments of area.
func principalAxes(m *sceneMesh) [3]vec3 {
	var area float64
	var mean vec3
	var second [3][3]float64
	for _, t := range m.triangles {
		a, b, c := m.points[t[0]], m.points[t[1]], m.points[t[2]]
		A := triangleArea(a, b, c)
		g := a.add(b).add(c).scale(1.0 / 3)
		area += A
		mean = mean.add(g.scale(A))
		// ∫ x xᵀ dA = A/12 (a aᵀ + b bᵀ + c cᵀ + 9 g gᵀ)
		for i := 0; i < 3; i++ {
			for j := 0; j < 3; j++ {
				second[i][j] += A / 12 * (a[i]*a[j] + b[i]*b[j] + c[i]*c[j] + 9*g[i]*g[j])
			}
		}
	}
	if area == 0 {
		return m.axes
	}
	mean = mean.scale(1 / area)
	var cov [3][3]float64
	for i := 0; i < 3; i++ {
		for j := 0; j < 3; j++ {
			cov[i][j] = second[i][j]/area - mean[i]*mean[j]
		}
	}
	return orthonormal(eigenvectors3(cov))
}

// faceAxes are the axes of the largest flat face of a mesh: its normal and its longest edge.
func faceAxes(m *sceneMesh) [3]vec3 {
	type group struct {
		n    vec3
		area float64
		tris []int
	}
	var groups []*group
	for k, t := range m.triangles {
		a, b, c := m.points[t[0]], m.points[t[1]], m.points[t[2]]
		n := b.sub(a).cross(c.sub(a))
		if n.norm() == 0 {
			continue
		}
		A := n.norm() / 2
		n = n.scale(1 / n.norm())
		var g *group
		for _, h := range groups {
			if math.Abs(h.n.dot(n)) > 0.999 {
				g = h
				break
			}
		}
		if g == nil {
			if len(groups) > 200 {
				continue
			}
			g = &group{n: n}
			groups = append(groups, g)
		}
		g.area += A
		g.tris = append(g.tris, k)
	}
	var best *group
	for _, g := range groups {
		if best == nil || g.area > best.area {
			best = g
		}
	}
	if best == nil {
		return m.axes
	}
	var edge vec3
	for _, k := range best.tris {
		t := m.triangles[k]
		for i := 0; i < 3; i++ {
			e := m.points[t[(i+1)%3]].sub(m.points[t[i]])
			e = e.sub(best.n.scale(e.dot(best.n)))
			if e.norm() > edge.norm() {
				edge = e
			}
		}
	}
	if edge.norm() == 0 {
		return m.axes
	}
	return orthonormal([3]vec3{edge, best.n.cross(edge), best.n})
}

// eigenvectors3 are the eigenvectors of a symmetric 3×3 matrix (Jacobi), as rows.
func eigenvectors3(a [3][3]float64) [3]vec3 {
	v := [3][3]float64{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}
	for sweep := 0; sweep < 50; sweep++ {
		off := a[0][1]*a[0][1] + a[0][2]*a[0][2] + a[1][2]*a[1][2]
		if off < 1e-30*(a[0][0]*a[0][0]+a[1][1]*a[1][1]+a[2][2]*a[2][2]+1e-300) {
			break
		}
		for p := 0; p < 2; p++ {
			for q := p + 1; q < 3; q++ {
				if a[p][q] == 0 {
					continue
				}
				theta := (a[q][q] - a[p][p]) / (2 * a[p][q])
				t := math.Copysign(1, theta) / (math.Abs(theta) + math.Sqrt(theta*theta+1))
				c := 1 / math.Sqrt(t*t+1)
				s := t * c
				for k := 0; k < 3; k++ {
					akp, akq := a[k][p], a[k][q]
					a[k][p], a[k][q] = c*akp-s*akq, s*akp+c*akq
				}
				for k := 0; k < 3; k++ {
					apk, aqk := a[p][k], a[q][k]
					a[p][k], a[q][k] = c*apk-s*aqk, s*apk+c*aqk
				}
				for k := 0; k < 3; k++ {
					vkp, vkq := v[k][p], v[k][q]
					v[k][p], v[k][q] = c*vkp-s*vkq, s*vkp+c*vkq
				}
			}
		}
	}
	return [3]vec3{{v[0][0], v[1][0], v[2][0]}, {v[0][1], v[1][1], v[2][1]}, {v[0][2], v[1][2], v[2][2]}}
}

// meshVolume is the volume a mesh encloses; NaN when it is not closed (an edge not shared by two faces, once the
// vertices at the same point are made one).
func meshVolume(m *sceneMesh, eps float64) float64 {
	if eps <= 0 {
		eps = 1e-9
	}
	id := map[[3]int64]int{}
	weld := make([]int, len(m.points))
	for i, p := range m.points {
		k := [3]int64{int64(math.Round(p[0] / eps)), int64(math.Round(p[1] / eps)), int64(math.Round(p[2] / eps))}
		n, ok := id[k]
		if !ok {
			n = len(id)
			id[k] = n
		}
		weld[i] = n
	}
	edges := map[[2]int]int{}
	vol := 0.0
	for _, t := range m.triangles {
		a, b, c := weld[t[0]], weld[t[1]], weld[t[2]]
		if a == b || b == c || a == c {
			continue
		}
		for _, e := range [][2]int{{a, b}, {b, c}, {c, a}} {
			edges[[2]int{min(e[0], e[1]), max(e[0], e[1])}]++
		}
		vol += m.points[t[0]].dot(m.points[t[1]].cross(m.points[t[2]])) / 6
	}
	for _, n := range edges {
		if n != 2 {
			return math.NaN()
		}
	}
	return math.Abs(vol)
}

// boxesOverlap: the boxes of two objects, grown by tol, overlap (separating axis test).
func boxesOverlap(p, q *sobj, tol float64) bool {
	axes := []vec3{p.ax[0], p.ax[1], p.ax[2], q.ax[0], q.ax[1], q.ax[2]}
	for i := 0; i < 3; i++ {
		for j := 0; j < 3; j++ {
			if c := p.ax[i].cross(q.ax[j]); c.norm() > 1e-6 {
				axes = append(axes, c.scale(1/c.norm()))
			}
		}
	}
	d := q.c.sub(p.c)
	for _, a := range axes {
		rp, rq := 0.0, 0.0
		for k := 0; k < 3; k++ {
			rp += (p.half[k] + tol/2) * math.Abs(p.ax[k].dot(a))
			rq += (q.half[k] + tol/2) * math.Abs(q.ax[k].dot(a))
		}
		if math.Abs(d.dot(a)) > rp+rq {
			return false
		}
	}
	return true
}

// solve3 solves the 3×3 system whose rows are r (Cramer).
func solve3(r [3]vec3, b vec3) vec3 {
	det := r[0].dot(r[1].cross(r[2]))
	if det == 0 {
		return vec3{}
	}
	c0, c1, c2 := r[1].cross(r[2]), r[2].cross(r[0]), r[0].cross(r[1])
	// the inverse has columns c/det: x = (c0 b0 + c1 b1 + c2 b2)/det
	return c0.scale(b[0] / det).add(c1.scale(b[1] / det)).add(c2.scale(b[2] / det))
}
