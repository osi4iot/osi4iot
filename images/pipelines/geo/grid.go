package geo

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
)

// Grid is a regular grid of cells: Origin is the centre of the cell (0, 0), the south-west one, and the cell (i, j)
// is i columns to the east and j rows to the north, Dx and Dy apart. In CRS units: degrees in EPSG:4326, metres in
// UTM (EPSG:326zz and EPSG:327zz of WGS84, EPSG:258zz of ETRS89).
type Grid struct {
	CRS    string     `json:"crs"`
	Origin [2]float64 `json:"origin"`
	Dx     float64    `json:"dx"`
	Dy     float64    `json:"dy"`
	Nx     int        `json:"nx"`
	Ny     int        `json:"ny"`
}

const (
	// a grid has at most this many cells, and this many on a side
	MaxCells = 1_000_000
	MaxSide  = 4000
	// EPSG:4326
	LonLat = "EPSG:4326"
)

var crsPattern = regexp.MustCompile(`^EPSG:(4326|258(2[89]|3[0-8])|32[67](0[1-9]|[1-5][0-9]|60))$`)

// crs is what a grid's CRS says: geographic, or a UTM zone.
type crs struct {
	utm   bool
	zone  int
	south bool
}

func parseCRS(s string) (crs, error) {
	if !crsPattern.MatchString(s) {
		return crs{}, fmt.Errorf("the CRS %q is not EPSG:4326 nor a UTM zone (EPSG:326zz, EPSG:327zz, EPSG:258zz)", s)
	}
	code := s[len("EPSG:"):]
	if code == "4326" {
		return crs{}, nil
	}
	zone, _ := strconv.Atoi(code[3:])
	return crs{utm: true, zone: zone, south: code[:3] == "327"}, nil
}

// UTMCRS is the EPSG code of the UTM zone of WGS84 of a point.
func UTMCRS(lon, lat float64) string {
	if lat < 0 {
		return fmt.Sprintf("EPSG:327%02d", UTMZone(lon))
	}
	return fmt.Sprintf("EPSG:326%02d", UTMZone(lon))
}

func finite(v ...float64) bool {
	for _, x := range v {
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return false
		}
	}
	return true
}

// Validate says what is wrong in a grid.
func (g Grid) Validate() error {
	c, err := parseCRS(g.CRS)
	if err != nil {
		return err
	}
	if g.Nx < 1 || g.Ny < 1 || g.Nx > MaxSide || g.Ny > MaxSide || g.Nx*g.Ny > MaxCells {
		return fmt.Errorf("the grid has %d × %d cells: at most %d a side and %d in all", g.Nx, g.Ny, MaxSide, MaxCells)
	}
	if !finite(g.Origin[0], g.Origin[1], g.Dx, g.Dy) || g.Dx <= 0 || g.Dy <= 0 {
		return errors.New("the grid needs its origin and positive dx and dy")
	}
	w, s := g.Origin[0]-g.Dx/2, g.Origin[1]-g.Dy/2
	e, n := w+float64(g.Nx)*g.Dx, s+float64(g.Ny)*g.Dy
	if !c.utm {
		if w < -180 || e > 180 || s < -85 || n > 85 {
			return errors.New("a grid in longitude and latitude must be within -180..180 and -85..85")
		}
		return nil
	}
	// a UTM grid within its zone's reach (some 3° beyond its edges) and its hemisphere
	if w < -500_000 || e > 1_500_000 || s < -10_000 || n > 10_010_000 {
		return errors.New("the grid is too far from its UTM zone")
	}
	return nil
}

// Cells is how many cells it has.
func (g Grid) Cells() int { return g.Nx * g.Ny }

// Center is the centre of a cell, in the grid's CRS.
func (g Grid) Center(i, j int) (x, y float64) {
	return g.Origin[0] + float64(i)*g.Dx, g.Origin[1] + float64(j)*g.Dy
}

// ToLonLat gives a point of the grid's CRS in longitude and latitude.
func (g Grid) ToLonLat(x, y float64) (lon, lat float64) {
	c, _ := parseCRS(g.CRS)
	if !c.utm {
		return x, y
	}
	return FromUTM(x, y, c.zone, c.south)
}

// FromLonLat gives a longitude and latitude in the grid's CRS.
func (g Grid) FromLonLat(lon, lat float64) (x, y float64) {
	c, _ := parseCRS(g.CRS)
	if !c.utm {
		return lon, lat
	}
	return ToUTM(lon, lat, c.zone, c.south)
}

// Corners are the outer corners of the grid (the edges of its cells) in longitude and latitude, in the order of an
// image of MapLibre: north-west, north-east, south-east, south-west.
func (g Grid) Corners() [4][2]float64 {
	w, s := g.Origin[0]-g.Dx/2, g.Origin[1]-g.Dy/2
	e, n := w+float64(g.Nx)*g.Dx, s+float64(g.Ny)*g.Dy
	var out [4][2]float64
	for k, p := range [4][2]float64{{w, n}, {e, n}, {e, s}, {w, s}} {
		out[k][0], out[k][1] = g.ToLonLat(p[0], p[1])
	}
	return out
}

// Bounds is the box in longitude and latitude that holds the grid: west, south, east, north.
func (g Grid) Bounds() [4]float64 {
	c := g.Corners()
	b := [4]float64{c[0][0], c[0][1], c[0][0], c[0][1]}
	for _, p := range c[1:] {
		b[0], b[1] = math.Min(b[0], p[0]), math.Min(b[1], p[1])
		b[2], b[3] = math.Max(b[2], p[0]), math.Max(b[3], p[1])
	}
	return b
}

// Index is where a point falls in the grid, in cells from the origin (fractions: between centres); inside says whether
// it is within the outer edges.
func (g Grid) Index(lon, lat float64) (fi, fj float64, inside bool) {
	x, y := g.FromLonLat(lon, lat)
	fi, fj = (x-g.Origin[0])/g.Dx, (y-g.Origin[1])/g.Dy
	inside = fi >= -0.5 && fj >= -0.5 && fi <= float64(g.Nx)-0.5 && fj <= float64(g.Ny)-0.5
	return
}

// Bilinear is the value of a field of the grid (nx*ny, row by row from the south) at a fractional index, between the
// centres of the four cells around it (at the edges, that of the nearest cell); NaN where one of them has none.
func (g Grid) Bilinear(values []float32, fi, fj float64) float64 {
	fi = math.Min(math.Max(fi, 0), float64(g.Nx-1))
	fj = math.Min(math.Max(fj, 0), float64(g.Ny-1))
	i0, j0 := int(math.Floor(fi)), int(math.Floor(fj))
	i1, j1 := min(i0+1, g.Nx-1), min(j0+1, g.Ny-1)
	ti, tj := fi-float64(i0), fj-float64(j0)
	at := func(i, j int) float64 { return float64(values[j*g.Nx+i]) }
	return (1-tj)*((1-ti)*at(i0, j0)+ti*at(i1, j0)) + tj*((1-ti)*at(i0, j1)+ti*at(i1, j1))
}

// metres is the distance between two points of longitude and latitude (haversine: enough for a site and a region).
func metres(lon1, lat1, lon2, lat2 float64) float64 {
	const r = 6371008.8
	p1, p2 := lat1*math.Pi/180, lat2*math.Pi/180
	dp, dl := p2-p1, (lon2-lon1)*math.Pi/180
	h := math.Sin(dp/2)*math.Sin(dp/2) + math.Cos(p1)*math.Cos(p2)*math.Sin(dl/2)*math.Sin(dl/2)
	return 2 * r * math.Asin(math.Min(1, math.Sqrt(h)))
}

// Around is a grid in longitude and latitude of nx × ny cells centred on a point, that covers radius metres to each
// side (its cells about square on the ground).
func Around(lon, lat, radius float64, nx, ny int) (Grid, error) {
	if !finite(lon, lat, radius) || radius <= 0 || nx < 1 || ny < 1 {
		return Grid{}, errors.New("a grid around a point needs its longitude, latitude, a positive radius and the cells")
	}
	dLat := 2 * radius / 111_195 / float64(ny)
	dLon := 2 * radius / (111_195 * math.Cos(lat*math.Pi/180)) / float64(nx)
	g := Grid{CRS: LonLat, Dx: dLon, Dy: dLat, Nx: nx, Ny: ny}
	g.Origin = [2]float64{lon - dLon*float64(nx-1)/2, lat - dLat*float64(ny-1)/2}
	return g, g.Validate()
}

// Distance is the distance in metres between two points (on a sphere, enough for a site of some km).
func Distance(lon1, lat1, lon2, lat2 float64) float64 {
	return metres(lon1, lat1, lon2, lat2)
}
