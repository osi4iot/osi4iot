package geo

import (
	"errors"
	"math"
)

// Point is a value at a place (a sensor, a station).
type Point struct {
	Lon, Lat, Value float64
}

// IDW fills the cells of a grid with the values of some points, weighted by the inverse of their distance to the power
// p (2 is usual); radius (metres, 0: all) leaves out the points farther than it, and a cell without any has none (NaN).
// A cell on a point takes its value.
func IDW(g Grid, points []Point, power, radius float64) ([]float32, error) {
	if err := g.Validate(); err != nil {
		return nil, err
	}
	if power <= 0 || power > 10 || !finite(power, radius) || radius < 0 {
		return nil, errors.New("IDW needs a power between 0 and 10 and a radius of 0 or more")
	}
	var valid []Point
	for _, p := range points {
		if finite(p.Lon, p.Lat, p.Value) {
			valid = append(valid, p)
		}
	}
	if len(valid) == 0 {
		return nil, errors.New("IDW needs points with longitude, latitude and value")
	}
	out := make([]float32, g.Cells())
	for j := range g.Ny {
		for i := range g.Nx {
			lon, lat := g.ToLonLat(g.Center(i, j))
			var sum, weights float64
			exact := math.NaN()
			for _, p := range valid {
				d := metres(lon, lat, p.Lon, p.Lat)
				if radius > 0 && d > radius {
					continue
				}
				if d < 1e-3 {
					exact = p.Value
					break
				}
				w := math.Pow(d, -power)
				sum += w * p.Value
				weights += w
			}
			switch {
			case !math.IsNaN(exact):
				out[j*g.Nx+i] = float32(exact)
			case weights > 0:
				out[j*g.Nx+i] = float32(sum / weights)
			default:
				out[j*g.Nx+i] = float32(math.NaN())
			}
		}
	}
	return out, nil
}

// Contours are the isolines of a field of a grid at some levels, by marching squares between the centres of the cells:
// for each level, its segments in longitude and latitude. The cells without a value cut them.
func Contours(g Grid, values []float32, levels []float64) ([][][2][2]float64, error) {
	if len(values) != g.Cells() {
		return nil, errors.New("the field does not have a value for each cell of the grid")
	}
	if len(levels) > 100 {
		return nil, errors.New("at most 100 levels")
	}
	out := make([][][2][2]float64, len(levels))
	at := func(i, j int) float64 { return float64(values[j*g.Nx+i]) }
	point := func(i, j int, di, dj float64) [2]float64 {
		x, y := g.Center(i, j)
		lon, lat := g.ToLonLat(x+di*g.Dx, y+dj*g.Dy)
		return [2]float64{lon, lat}
	}
	for k, level := range levels {
		for j := 0; j+1 < g.Ny; j++ {
			for i := 0; i+1 < g.Nx; i++ {
				// the corners counterclockwise from the south-west, and the crossings of the sides they bound
				v := [4]float64{at(i, j), at(i+1, j), at(i+1, j+1), at(i, j+1)}
				if !finite(v[0], v[1], v[2], v[3]) {
					continue
				}
				corner := [4][2]float64{{0, 0}, {1, 0}, {1, 1}, {0, 1}}
				var cross [][2]float64
				for s := range 4 {
					a, b := v[s], v[(s+1)%4]
					if (a < level) == (b < level) {
						continue
					}
					t := (level - a) / (b - a)
					ca, cb := corner[s], corner[(s+1)%4]
					cross = append(cross, point(i, j, ca[0]+t*(cb[0]-ca[0]), ca[1]+t*(cb[1]-ca[1])))
				}
				switch len(cross) {
				case 2:
					out[k] = append(out[k], [2][2]float64{cross[0], cross[1]})
				case 4:
					// a saddle: when the centre is on the side of the south-west and north-east corners they join, and the
					// lines cut off the other two (south-east: south and east sides; north-west: north and west)
					if (v[0]+v[1]+v[2]+v[3])/4 < level == (v[0] < level) {
						out[k] = append(out[k], [2][2]float64{cross[0], cross[1]}, [2][2]float64{cross[2], cross[3]})
					} else {
						out[k] = append(out[k], [2][2]float64{cross[0], cross[3]}, [2][2]float64{cross[1], cross[2]})
					}
				}
			}
		}
	}
	return out, nil
}
