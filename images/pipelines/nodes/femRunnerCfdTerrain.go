package nodes

// The ground and the scenes of the type cfd_wind (docs/cfd_viento.md §15):
//   - cfdScenes: the 3D scenes of some slides, each with the longitude, latitude and bearing of its origin, and the
//     elevation of its origin (z) or none: each object stands on the terrain under it, as high over it as over the
//     ground of its scene. They are the buildings with the source scene, and are added to those of OSM or a GeoJSON
//     with the others (those of OSM whose centre they cover are left out). Objects marked cfd = ground are ground.
//   - cfdTerrainSet: a geo set of the node's slide with the elevation (a Raster node saves one): the job carries it
//     in the UTM zone of the area as cases.terrain; the buildings stand on it (their base, the lowest elevation under
//     them). The ground objects of the scenes are laid over it (or over a plain at 0 without it).
// Without a terrain nor ground objects the ground is flat, as before.

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
)

const (
	cfdMaxScenes = 20
	// the cells of the terrain of a job, and the margin around the area it covers (also 15 times the tallest)
	cfdMaxTerrainCells = 250_000
	cfdTerrainMargin   = 150.0
)

// cfdScene is a scene of a slide placed on the map
type cfdScene struct {
	Slide             string
	Lon, Lat, Bearing float64
	Z                 *float64 // the elevation of its origin (none: on the terrain)
}

// parseCfdScenes reads cfdScenes: a list (or its JSON) of {slide, lon, lat, bearing?, z?}
func parseCfdScenes(v any) ([]cfdScene, error) {
	if s, ok := v.(string); ok {
		if strings.TrimSpace(s) == "" {
			return nil, nil
		}
		if err := json.Unmarshal([]byte(s), &v); err != nil {
			return nil, fmt.Errorf("the scenes are a JSON list of {slide, lon, lat, bearing, z}: %w", err)
		}
	}
	if v == nil {
		return nil, nil
	}
	list, ok := v.([]any)
	if !ok {
		return nil, errors.New("the scenes are a list of {slide, lon, lat, bearing, z}")
	}
	if len(list) > cfdMaxScenes {
		return nil, fmt.Errorf("at most %d scenes", cfdMaxScenes)
	}
	var out []cfdScene
	for k, item := range list {
		m, ok := item.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("the scene %d is {slide, lon, lat, bearing, z}", k+1)
		}
		for key := range m {
			if key != "slide" && key != "lon" && key != "lat" && key != "bearing" && key != "z" {
				return nil, fmt.Errorf("the scene %d: %s is not known (slide, lon, lat, bearing, z)", k+1, key)
			}
		}
		s := cfdScene{}
		s.Slide, _ = m["slide"].(string)
		lon, okLon := number(m["lon"])
		lat, okLat := number(m["lat"])
		if strings.TrimSpace(s.Slide) == "" || !okLon || !okLat {
			return nil, fmt.Errorf("the scene %d needs its slide, lon and lat", k+1)
		}
		s.Lon, s.Lat = lon, lat
		if b, ok := m["bearing"]; ok && b != nil {
			if s.Bearing, ok = number(b); !ok {
				return nil, fmt.Errorf("the bearing of the scene %d is a number of degrees", k+1)
			}
		}
		if z, ok := m["z"]; ok && z != nil {
			n, ok := number(z)
			if !ok {
				return nil, fmt.Errorf("the z of the scene %d is the elevation of its origin, m", k+1)
			}
			s.Z = &n
		}
		out = append(out, s)
	}
	return out, nil
}

func (s cfdScene) check(k int) error {
	switch {
	case !(s.Lon >= -180 && s.Lon <= 180 && s.Lat >= -85 && s.Lat <= 85) || !finite(s.Bearing):
		return fmt.Errorf("the origin of the scene %d is a longitude and a latitude, and its bearing a number of degrees", k+1)
	case s.Z != nil && !(finite(*s.Z) && *s.Z >= -1000 && *s.Z <= 10_000):
		return fmt.Errorf("the elevation of the origin of the scene %d is from −1000 to 10 000 m", k+1)
	}
	return nil
}

// isGround says whether an object of a scene is marked as ground (extras cfd = ground)
func isGround(o sceneObject) bool {
	role, _ := o.Extras["cfd"].(string)
	return strings.EqualFold(role, "ground")
}

// cfdTerrainGrid is the terrain of a job: square cells in the metres of its UTM zone, the elevation of each
type cfdTerrainGrid struct {
	X0, Y0, Dx float64
	Nx, Ny     int
	Z          []float64
	covered    []bool // the cells under a ground object
}

// at is the elevation at a point: bilinear, that of the nearest edge outside
func (t *cfdTerrainGrid) at(x, y float64) float64 {
	fi := math.Min(math.Max((x-t.X0)/t.Dx, 0), float64(t.Nx-1))
	fj := math.Min(math.Max((y-t.Y0)/t.Dx, 0), float64(t.Ny-1))
	i0, j0 := min(int(fi), t.Nx-2), min(int(fj), t.Ny-2)
	ti, tj := fi-float64(i0), fj-float64(j0)
	z := func(i, j int) float64 { return t.Z[j*t.Nx+i] }
	return (1-tj)*((1-ti)*z(i0, j0)+ti*z(i0+1, j0)) + tj*((1-ti)*z(i0, j0+1)+ti*z(i0+1, j0+1))
}

// lowest is the lowest elevation under some points (all of them, or some 2000 spread over them)
func (t *cfdTerrainGrid) lowest(points [][2]float64) float64 {
	step := max(1, len(points)/2000)
	lo := math.Inf(1)
	for k := 0; k < len(points); k += step {
		lo = math.Min(lo, t.at(points[k][0], points[k][1]))
	}
	return lo
}

// newTerrainGrid is the terrain over a box of the zone: the elevation of the geo set (nil: a plain at 0), with the
// cells it has none filled from those around
func newTerrainGrid(lo, hi [2]float64, dx float64, set *floodTerrain, fromUTM func(x, y float64) (float64, float64)) (*cfdTerrainGrid, error) {
	if area := (hi[0] - lo[0]) * (hi[1] - lo[1]); area/(dx*dx) > cfdMaxTerrainCells {
		dx = math.Sqrt(area / cfdMaxTerrainCells)
	}
	dx = math.Ceil(dx*100) / 100
	t := &cfdTerrainGrid{X0: math.Round(lo[0]*100) / 100, Y0: math.Round(lo[1]*100) / 100, Dx: dx,
		Nx: max(2, int(math.Ceil((hi[0]-lo[0])/dx))+1), Ny: max(2, int(math.Ceil((hi[1]-lo[1])/dx))+1)}
	t.Z = make([]float64, t.Nx*t.Ny)
	if set == nil {
		return t, nil
	}
	g := set.Manifest.Grid
	some := false
	for j := range t.Ny {
		for i := range t.Nx {
			lon, lat := fromUTM(t.X0+float64(i)*dx, t.Y0+float64(j)*dx)
			fi, fj, _ := g.Index(lon, lat)
			z := g.Bilinear(set.Elevation, fi, fj)
			t.Z[j*t.Nx+i] = z
			some = some || !math.IsNaN(z)
		}
	}
	if !some {
		return nil, errors.New("the terrain has no elevation in the area of the wind")
	}
	// the holes: the mean of the neighbours that have one, again until none is left
	for missing := true; missing; {
		missing = false
		next := append([]float64(nil), t.Z...)
		for j := range t.Ny {
			for i := range t.Nx {
				if !math.IsNaN(t.Z[j*t.Nx+i]) {
					continue
				}
				sum, n := 0.0, 0
				for _, d := range [][2]int{{-1, 0}, {1, 0}, {0, -1}, {0, 1}} {
					a, b := i+d[0], j+d[1]
					if a >= 0 && b >= 0 && a < t.Nx && b < t.Ny && !math.IsNaN(t.Z[b*t.Nx+a]) {
						sum, n = sum+t.Z[b*t.Nx+a], n+1
					}
				}
				if n > 0 {
					next[j*t.Nx+i] = sum / float64(n)
				} else {
					missing = true
				}
			}
		}
		t.Z = next
	}
	return t, nil
}

// lay lays the ground objects over the terrain: each cell under one takes its highest point there
func (t *cfdTerrainGrid) lay(grounds []cfdSurface) {
	for _, s := range grounds {
		for _, tr := range s.Triangles {
			a, b, c := s.Points[tr[0]], s.Points[tr[1]], s.Points[tr[2]]
			det := (b[1]-c[1])*(a[0]-c[0]) + (c[0]-b[0])*(a[1]-c[1])
			if math.Abs(det) < 1e-12 {
				continue
			}
			i0 := max(0, int(math.Floor((math.Min(a[0], math.Min(b[0], c[0]))-t.X0)/t.Dx)))
			i1 := min(t.Nx-1, int(math.Ceil((math.Max(a[0], math.Max(b[0], c[0]))-t.X0)/t.Dx)))
			j0 := max(0, int(math.Floor((math.Min(a[1], math.Min(b[1], c[1]))-t.Y0)/t.Dx)))
			j1 := min(t.Ny-1, int(math.Ceil((math.Max(a[1], math.Max(b[1], c[1]))-t.Y0)/t.Dx)))
			for j := j0; j <= j1; j++ {
				for i := i0; i <= i1; i++ {
					x, y := t.X0+float64(i)*t.Dx, t.Y0+float64(j)*t.Dx
					l1 := ((b[1]-c[1])*(x-c[0]) + (c[0]-b[0])*(y-c[1])) / det
					l2 := ((c[1]-a[1])*(x-c[0]) + (a[0]-c[0])*(y-c[1])) / det
					l3 := 1 - l1 - l2
					if l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9 {
						continue
					}
					z := l1*a[2] + l2*b[2] + l3*c[2]
					if k := j*t.Nx + i; !t.laid(k) || z > t.Z[k] {
						t.Z[k] = z
						t.mark(k)
					}
				}
			}
		}
	}
}

func (t *cfdTerrainGrid) laid(k int) bool { return t.covered != nil && t.covered[k] }
func (t *cfdTerrainGrid) mark(k int) {
	if t.covered == nil {
		t.covered = make([]bool, len(t.Z))
	}
	t.covered[k] = true
}

// model is the terrain as fem_go_lib's cases.terrain, elevations in centimetres
func (t *cfdTerrainGrid) model() map[string]any {
	z := make([]float64, len(t.Z))
	for k, v := range t.Z {
		z[k] = math.Round(v*100) / 100
	}
	return map[string]any{"x0": t.X0, "y0": t.Y0, "dx": t.Dx, "nx": t.Nx, "ny": t.Ny, "z": z}
}

// copySurfaces copies the points of some surfaces, which the job places in elevation
func copySurfaces(in []cfdSurface) []cfdSurface {
	out := make([]cfdSurface, len(in))
	for k, s := range in {
		out[k] = s
		out[k].Points = append([][3]float64(nil), s.Points...)
	}
	return out
}

// withoutCovered leaves out the buildings whose centre is inside the box of a surface of the scenes
func withoutCovered(kept []cfdNear, surfaces []cfdSurface) []cfdNear {
	type box struct{ lo, hi [2]float64 }
	boxes := make([]box, len(surfaces))
	for k, s := range surfaces {
		b := box{[2]float64{math.Inf(1), math.Inf(1)}, [2]float64{math.Inf(-1), math.Inf(-1)}}
		for _, p := range s.Points {
			b.lo = [2]float64{math.Min(b.lo[0], p[0]), math.Min(b.lo[1], p[1])}
			b.hi = [2]float64{math.Max(b.hi[0], p[0]), math.Max(b.hi[1], p[1])}
		}
		boxes[k] = b
	}
	var out []cfdNear
	for _, b := range kept {
		sx, sy := 0.0, 0.0
		fp := b.b["footprint"].([][]float64)
		for _, p := range fp {
			sx, sy = sx+p[0], sy+p[1]
		}
		mx, my := sx/float64(len(fp)), sy/float64(len(fp))
		covered := false
		for _, x := range boxes {
			covered = covered || (mx >= x.lo[0] && mx <= x.hi[0] && my >= x.lo[1] && my <= x.hi[1])
		}
		if !covered {
			out = append(out, b)
		}
	}
	return out
}

// standOn places the surfaces of the scenes in elevation: at that of their scene's origin, or each on the terrain
// under it; the ground objects at that of their origin, or at the terrain there
func (t *cfdTerrainGrid) standOn(surfaces []cfdSurface) {
	for k := range surfaces {
		s := &surfaces[k]
		lift := 0.0
		switch {
		case s.Z != nil:
			lift = *s.Z
		default:
			xy := make([][2]float64, len(s.Points))
			for i, p := range s.Points {
				xy[i] = [2]float64{p[0], p[1]}
			}
			lift = t.lowest(xy)
		}
		for i := range s.Points {
			s.Points[i][2] += lift
		}
		s.Z = nil
	}
}

// groundsOn places the ground objects of the scenes: at the elevation of their origin, or that of the terrain there
func (t *cfdTerrainGrid) groundsOn(grounds []cfdSurface) {
	for k := range grounds {
		s := &grounds[k]
		lift := t.at(s.Origin[0], s.Origin[1])
		if s.Z != nil {
			lift = *s.Z
		}
		for i := range s.Points {
			s.Points[i][2] += lift
		}
		s.Z = nil
	}
}
