package geotiff

import (
	"errors"
	"fmt"
	"math"

	"pipelines/geo"
)

// Georef is where the pixels of the full image are: the corner of the pixel (0, 0) (its outer edge, north-west) in
// the CRS, and the size of a pixel (Dy downwards)
type Georef struct {
	// EPSG:4326 (also for EPSG:4258, ETRS89, the same to a metre), EPSG:3857, or a UTM zone (EPSG:326zz, 327zz, 258zz;
	// EPSG:4083 of the Canary Islands is zone 28)
	CRS    string
	X0, Y0 float64
	Dx, Dy float64
	// the transformation of the CRS
	kind  int
	zone  int
	south bool
}

const (
	kindLonLat = iota
	kindMercator
	kindUTM
)

// the keys of GeoTIFF read
const (
	keyModelType     = 1024
	keyRasterType    = 1025
	keyGeographic    = 2048
	keyProjected     = 3072
	rasterPixelPoint = 2
)

func georef(tags map[uint16][]float64, keys []uint16) (Georef, error) {
	var g Georef
	values := map[uint16]uint16{}
	if len(keys) >= 4 {
		n := int(keys[3])
		for i := range n {
			e := 4 + i*4
			if e+3 >= len(keys) {
				break
			}
			// only the keys with their value in place (location 0)
			if keys[e+1] == 0 {
				values[keys[e]] = keys[e+3]
			}
		}
	}
	code := 0
	switch values[keyModelType] {
	case 1:
		code = int(values[keyProjected])
	case 2:
		code = int(values[keyGeographic])
	default:
		if values[keyProjected] != 0 {
			code = int(values[keyProjected])
		} else {
			code = int(values[keyGeographic])
		}
	}
	switch {
	case code == 4326 || code == 4258 || code == 4269 || code == 4019 || code == 4081:
		g.CRS, g.kind = geo.LonLat, kindLonLat
	case code == 3857 || code == 900913:
		g.CRS, g.kind = "EPSG:3857", kindMercator
	case code > 32600 && code <= 32660:
		g.CRS, g.kind, g.zone = fmt.Sprintf("EPSG:%d", code), kindUTM, code-32600
	case code > 32700 && code <= 32760:
		g.CRS, g.kind, g.zone, g.south = fmt.Sprintf("EPSG:%d", code), kindUTM, code-32700, true
	case code >= 25828 && code <= 25838:
		g.CRS, g.kind, g.zone = fmt.Sprintf("EPSG:%d", code), kindUTM, code-25800
	case code == 4083:
		g.CRS, g.kind, g.zone = "EPSG:4083", kindUTM, 28
	case code == 0:
		return g, errors.New("the TIFF has no CRS (GeoKeys)")
	default:
		return g, fmt.Errorf("the CRS EPSG:%d of the TIFF is not read (EPSG:4326, 4258, 3857 and UTM zones are)", code)
	}
	scale, tie, matrix := tags[tagPixelScale], tags[tagTiepoint], tags[tagTransformation]
	switch {
	case len(scale) >= 2 && len(tie) >= 6:
		g.Dx, g.Dy = scale[0], scale[1]
		g.X0, g.Y0 = tie[3]-tie[0]*g.Dx, tie[4]+tie[1]*g.Dy
	case len(matrix) >= 16:
		if matrix[1] != 0 || matrix[4] != 0 {
			return g, errors.New("the TIFF is rotated: not read")
		}
		g.Dx, g.Dy, g.X0, g.Y0 = matrix[0], -matrix[5], matrix[3], matrix[7]
	default:
		return g, errors.New("the TIFF has no position (ModelPixelScale and ModelTiepoint, or ModelTransformation)")
	}
	if !(g.Dx > 0) || !(g.Dy > 0) || math.IsInf(g.X0, 0) || math.IsInf(g.Y0, 0) {
		return g, errors.New("the TIFF has a pixel size that is not positive")
	}
	// the tie point at the centre of the pixel
	if values[keyRasterType] == rasterPixelPoint {
		g.X0 -= g.Dx / 2
		g.Y0 += g.Dy / 2
	}
	return g, nil
}

// FromLonLat is a point in the CRS of the file
func (g Georef) FromLonLat(lon, lat float64) (x, y float64) {
	switch g.kind {
	case kindMercator:
		const r = 6378137.0
		lat = math.Max(-85.06, math.Min(85.06, lat))
		return r * lon * math.Pi / 180, r * math.Log(math.Tan(math.Pi/4+lat*math.Pi/360))
	case kindUTM:
		return geo.ToUTM(lon, lat, g.zone, g.south)
	}
	return lon, lat
}

// ToLonLat is a point of the CRS of the file in longitude and latitude
func (g Georef) ToLonLat(x, y float64) (lon, lat float64) {
	switch g.kind {
	case kindMercator:
		const r = 6378137.0
		return x / r * 180 / math.Pi, (2*math.Atan(math.Exp(y/r)) - math.Pi/2) * 180 / math.Pi
	case kindUTM:
		return geo.FromUTM(x, y, g.zone, g.south)
	}
	return x, y
}

// Bounds is the box of the full image in longitude and latitude: west, south, east, north
func (f *File) Bounds() [4]float64 {
	img := f.Images[0]
	g := f.Geo
	b := [4]float64{math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)}
	for _, p := range [][2]float64{{0, 0}, {1, 0}, {1, 1}, {0, 1}, {0.5, 0}, {0.5, 1}, {0, 0.5}, {1, 0.5}} {
		lon, lat := g.ToLonLat(g.X0+p[0]*float64(img.Width)*g.Dx, g.Y0-p[1]*float64(img.Height)*g.Dy)
		b[0], b[1] = math.Min(b[0], lon), math.Min(b[1], lat)
		b[2], b[3] = math.Max(b[2], lon), math.Max(b[3], lat)
	}
	return b
}

// Resample gives the values of the first band at the centres of the cells of a grid (bilinear between the pixels; the
// nearest pixel where one of the four has no data; NaN outside the file). It reads the overview whose pixels are as
// large as the cells or smaller, and only its tiles under the grid.
func (f *File) Resample(grid geo.Grid) ([]float32, error) {
	if err := grid.Validate(); err != nil {
		return nil, err
	}
	g := f.Geo
	full := f.Images[0]
	// the pixel (of the full image, fractional, from the centre of the pixel 0) of each cell
	px := make([][2]float64, grid.Cells())
	for j := range grid.Ny {
		for i := range grid.Nx {
			lon, lat := grid.ToLonLat(grid.Center(i, j))
			x, y := g.FromLonLat(lon, lat)
			px[j*grid.Nx+i] = [2]float64{(x-g.X0)/g.Dx - 0.5, (g.Y0-y)/g.Dy - 0.5}
		}
	}
	// the size of a cell in pixels of the full image
	cell := math.Inf(1)
	if grid.Nx > 1 {
		a, b := px[0], px[1]
		cell = math.Min(cell, math.Hypot(b[0]-a[0], b[1]-a[1]))
	}
	if grid.Ny > 1 {
		a, b := px[0], px[grid.Nx]
		cell = math.Min(cell, math.Hypot(b[0]-a[0], b[1]-a[1]))
	}
	level := 0
	for l := 1; l < len(f.Images); l++ {
		if float64(full.Width)/float64(f.Images[l].Width) <= cell {
			level = l
		}
	}
	img := f.Images[level]
	sx, sy := float64(img.Width)/float64(full.Width), float64(img.Height)/float64(full.Height)
	minX, minY, maxX, maxY := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for k := range px {
		// the centre of a pixel of the level: (p + 0.5) * s - 0.5
		px[k] = [2]float64{(px[k][0]+0.5)*sx - 0.5, (px[k][1]+0.5)*sy - 0.5}
		minX, minY = math.Min(minX, px[k][0]), math.Min(minY, px[k][1])
		maxX, maxY = math.Max(maxX, px[k][0]), math.Max(maxY, px[k][1])
	}
	out := make([]float32, grid.Cells())
	for k := range out {
		out[k] = float32(math.NaN())
	}
	x0, y0 := max(0, int(math.Floor(minX))-1), max(0, int(math.Floor(minY))-1)
	x1, y1 := min(img.Width-1, int(math.Ceil(maxX))+1), min(img.Height-1, int(math.Ceil(maxY))+1)
	if x1 < x0 || y1 < y0 {
		return out, nil
	}
	w, h := x1-x0+1, y1-y0+1
	if w*h > MaxWindowPixels {
		return nil, fmt.Errorf("the grid covers %d × %d pixels of the TIFF: a coarser grid or a smaller area", w, h)
	}
	win, err := f.Window(level, x0, y0, w, h)
	if err != nil {
		return nil, err
	}
	at := func(x, y int) float64 {
		if x < 0 || y < 0 || x >= w || y >= h {
			return math.NaN()
		}
		return float64(win[y*w+x])
	}
	for k, p := range px {
		fx, fy := p[0]-float64(x0), p[1]-float64(y0)
		// outside the image (half a pixel beyond its edge)
		if p[0] < -0.5 || p[1] < -0.5 || p[0] > float64(img.Width)-0.5 || p[1] > float64(img.Height)-0.5 {
			continue
		}
		ix, iy := int(math.Floor(fx)), int(math.Floor(fy))
		tx, ty := fx-float64(ix), fy-float64(iy)
		a, b, c, d := at(ix, iy), at(ix+1, iy), at(ix, iy+1), at(ix+1, iy+1)
		v := (1-ty)*((1-tx)*a+tx*b) + ty*((1-tx)*c+tx*d)
		if math.IsNaN(v) {
			v = at(int(math.Round(fx)), int(math.Round(fy)))
			if math.IsNaN(v) {
				// at the edge of the image: the nearest inside
				v = at(min(max(int(math.Round(fx)), 0), w-1), min(max(int(math.Round(fy)), 0), h-1))
			}
		}
		out[k] = float32(v)
	}
	return out, nil
}
