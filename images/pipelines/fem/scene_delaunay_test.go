package fem

import (
	"math"
	"math/rand"
	"testing"
)

// checkDelaunay: the triangles cover the convex hull once (2n − 2 − h of them, by their area) and no point is inside
// the circle of a triangle.
func checkDelaunay(t *testing.T, pts [][2]float64, tris [][3]int, hullArea float64) {
	t.Helper()
	area := 0.0
	for _, tr := range tris {
		a := orient2(pts[tr[0]], pts[tr[1]], pts[tr[2]])
		if a <= 0 {
			t.Fatalf("triangle %v is not counter-clockwise (%g)", tr, a)
		}
		area += a / 2
	}
	if math.Abs(area-hullArea) > 1e-9*hullArea {
		t.Errorf("area %g, want %g", area, hullArea)
	}
	for _, tr := range tris {
		a, b, c := pts[tr[0]], pts[tr[1]], pts[tr[2]]
		scale := orient2(a, b, c)
		for i, p := range pts {
			if i == tr[0] || i == tr[1] || i == tr[2] {
				continue
			}
			if incircle(a, b, c, p) > 1e-9*scale {
				t.Fatalf("point %d inside the circle of %v", i, tr)
			}
		}
	}
}

func TestDelaunay(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	var pts [][2]float64
	for i := 0; i < 600; i++ {
		pts = append(pts, [2]float64{rng.Float64() * 3, rng.Float64()})
	}
	pts = append(pts, [2]float64{0, 0}, [2]float64{3, 0}, [2]float64{3, 1}, [2]float64{0, 1})
	checkDelaunay(t, pts, delaunay(pts), 3)

	// a grid: four points on each circle
	pts = nil
	for i := 0; i <= 20; i++ {
		for j := 0; j <= 10; j++ {
			pts = append(pts, [2]float64{float64(i) * 0.1, float64(j) * 0.1})
		}
	}
	tris := delaunay(pts)
	if len(tris) != 2*20*10 {
		t.Errorf("%d triangles in the grid, want %d", len(tris), 400)
	}
	checkDelaunay(t, pts, tris, 2)

	// points along the sides of a square and a few inside
	pts = nil
	for i := 0; i < 40; i++ {
		x := float64(i) / 40
		pts = append(pts, [2]float64{x, 0}, [2]float64{1, x}, [2]float64{1 - x, 1}, [2]float64{0, 1 - x})
	}
	pts = append(pts, [2]float64{0.5, 0.5}, [2]float64{0.25, 0.75})
	checkDelaunay(t, pts, delaunay(pts), 1)
}
