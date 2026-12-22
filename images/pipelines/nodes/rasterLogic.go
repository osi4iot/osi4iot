package nodes

import (
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"strings"
	"time"

	"pipelines/geo"
)

// The Raster node (docs/mapas.md §5.3, §5.4, M4): a raster of a GeoTIFF or COG on a grid in metres (the UTM zone of
// its centre) around the asset or a point, saved as a geo set of a slide: the model of the terrain (Copernicus DEM
// GLO-30, of the surface, with buildings and trees; or the MDT of the IGN, of the ground, in Spain) or any GeoTIFF over
// https (the depths of a flood map of the JRC, an own LiDAR...). The terrain is the relief of the Map panels and, later,
// the ground of the flood simulations.

const (
	rasterCopernicus = "copernicus-dem"
	rasterIGN        = "ign-mdt"
	rasterURL        = "url"
	// the tiles of 1° of Copernicus DEM GLO-30 on AWS Open Data
	copernicusDEM = "https://copernicus-dem-30m.s3.amazonaws.com/%[1]s/%[1]s.tif"
	// the MDT of the IGN by WCS (INSPIRE)
	ignWCS = "https://servicios.idee.es/wcs-inspire/mdt"
	// cells a side, and the bytes read
	rasterMaxSide  = 1000
	rasterMaxBytes = 256 << 20
	rasterMaxTiles = 4
	// the pixels a side of a request of the WCS
	ignMaxSide = 5000
)

var (
	rasterVariable = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,39}$`)
	attributions   = map[string]string{
		rasterCopernicus: "Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA",
		rasterIGN:        "MDT © Instituto Geográfico Nacional (CC BY 4.0, scne.es)",
	}
)

type rasterConfig struct {
	Source string
	URL    string
	// the asset of the digital twin, or a point
	Center      string
	Lon, Lat    float64
	RadiusKm    float64
	ResolutionM float64
	Variable    string
	Units       string
	Attribution string
	// when it reads: at the start (in the leader), with each message and every so many hours (0: never)
	AtStart    bool
	EveryHours float64
	Slide      string
	Set        string
}

func parseRasterConfig(settings map[string]any) (*rasterConfig, error) {
	c := &rasterConfig{
		Source:      settingString(settings, "source", rasterCopernicus),
		URL:         strings.TrimSpace(settingString(settings, "url", "")),
		Center:      settingString(settings, "center", "asset"),
		Lon:         settingNumber(settings, "lon", math.NaN()),
		Lat:         settingNumber(settings, "lat", math.NaN()),
		RadiusKm:    settingNumber(settings, "radiusKm", 1),
		ResolutionM: settingNumber(settings, "resolutionM", 0),
		Variable:    settingString(settings, "variable", "elevation"),
		Units:       settingString(settings, "units", "m"),
		Attribution: strings.TrimSpace(settingString(settings, "attribution", "")),
		AtStart:     settingString(settings, "atStart", "true") != "false",
		EveryHours:  settingNumber(settings, "everyHours", 0),
		Slide:       settingString(settings, "slide", ""),
		Set:         settingString(settings, "set", "terrain"),
	}
	if v, ok := settings["atStart"].(bool); ok {
		c.AtStart = v
	}
	switch c.Source {
	case rasterCopernicus, rasterIGN:
	case rasterURL:
		u, err := url.Parse(c.URL)
		if err != nil || u.Scheme != "https" || u.Host == "" || len(c.URL) > 2000 {
			return nil, errors.New("the address of the GeoTIFF begins with https://")
		}
	default:
		return nil, fmt.Errorf("the source %q is not copernicus-dem, ign-mdt or url", c.Source)
	}
	if c.ResolutionM == 0 {
		c.ResolutionM = map[string]float64{rasterCopernicus: 30, rasterIGN: 5, rasterURL: 10}[c.Source]
	}
	switch c.Center {
	case "asset":
	case "point":
		if math.IsNaN(c.Lon) || math.IsNaN(c.Lat) || math.Abs(c.Lon) > 180 || math.Abs(c.Lat) > 84 {
			return nil, errors.New("the point needs its longitude and latitude")
		}
	default:
		return nil, errors.New(`the centre is "asset" or "point"`)
	}
	if c.RadiusKm < 0.05 || c.RadiusKm > 100 {
		return nil, errors.New("the radius is from 0.05 to 100 km")
	}
	if c.ResolutionM < 0.5 || c.ResolutionM > 5000 {
		return nil, errors.New("the resolution is from 0.5 to 5000 m")
	}
	if side := c.side(); side > rasterMaxSide {
		return nil, fmt.Errorf("the grid would have %d cells a side, at most %d: a coarser resolution or a smaller radius", side, rasterMaxSide)
	}
	if !rasterVariable.MatchString(c.Variable) {
		return nil, errors.New("the variable is a name of letters, digits and _")
	}
	if len(c.Units) > 20 || len(c.Attribution) > 300 {
		return nil, errors.New("the units have at most 20 characters, and the attribution 300")
	}
	if c.EveryHours < 0 || c.EveryHours > 24*365 || (c.EveryHours > 0 && c.EveryHours < 1) {
		return nil, errors.New("it reads every hour at least (0: only at the start and with messages)")
	}
	if c.Slide != "" && !weatherSlide.MatchString(c.Slide) {
		return nil, errors.New("the slide is the id of a slide of the Viewer")
	}
	if !geo.SetName.MatchString(c.Set) {
		return nil, errors.New("the name of the set has letters, digits, _ and -, at most 40")
	}
	return c, nil
}

func (c *rasterConfig) side() int {
	return max(1, int(math.Round(2*c.RadiusKm*1000/c.ResolutionM)))
}

// grid is the grid of the node: square cells of the resolution in the UTM zone of the centre
func (c *rasterConfig) grid(lon, lat float64) (geo.Grid, error) {
	crs := geo.UTMCRS(lon, lat)
	n := c.side()
	g := geo.Grid{CRS: crs, Dx: c.ResolutionM, Dy: c.ResolutionM, Nx: n, Ny: n}
	x, y := g.FromLonLat(lon, lat)
	half := float64(n-1) / 2 * c.ResolutionM
	g.Origin = [2]float64{x - half, y - half}
	return g, g.Validate()
}

// copernicusTiles are the names of the tiles of 1° under a box (west, south, east, north)
func copernicusTiles(b [4]float64) []string {
	var out []string
	for lat := int(math.Floor(b[1])); lat <= int(math.Floor(b[3])); lat++ {
		for lon := int(math.Floor(b[0])); lon <= int(math.Floor(b[2])); lon++ {
			ns, ew := "N", "E"
			if lat < 0 {
				ns = "S"
			}
			if lon < 0 {
				ew = "W"
			}
			out = append(out, fmt.Sprintf("Copernicus_DSM_COG_10_%s%02d_00_%s%03d_00_DEM", ns, abs(lat), ew, abs(lon)))
		}
	}
	return out
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

// ignCoverage is the coverage of the WCS of the IGN for a resolution and a place: of the Canary Islands (REGCAN95,
// UTM 28) or of the rest (ETRS89, UTM 30, extended), with its zone
func ignCoverage(resolution, lon, lat float64) (string, int) {
	step := "5"
	switch {
	case resolution >= 500:
		step = "500"
	case resolution >= 200:
		step = "200"
	case resolution >= 25:
		step = "25"
	}
	if lon < -12.5 && lat < 30 {
		return "Elevacion4083_" + step, 28
	}
	return "Elevacion25830_" + step, 30
}

// ignURL is the request of the WCS for the box of a grid (with a margin of two pixels of the coverage)
func ignURL(g geo.Grid, resolution float64) (string, error) {
	b := g.Bounds()
	lon, lat := (b[0]+b[2])/2, (b[1]+b[3])/2
	coverage, zone := ignCoverage(resolution, lon, lat)
	var step float64
	fmt.Sscanf(coverage[strings.LastIndexByte(coverage, '_')+1:], "%g", &step)
	minX, minY, maxX, maxY := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for _, p := range [][2]float64{{b[0], b[1]}, {b[2], b[1]}, {b[2], b[3]}, {b[0], b[3]}} {
		x, y := geo.ToUTM(p[0], p[1], zone, false)
		minX, minY, maxX, maxY = math.Min(minX, x), math.Min(minY, y), math.Max(maxX, x), math.Max(maxY, y)
	}
	minX, minY = math.Floor(minX/step)*step-2*step, math.Floor(minY/step)*step-2*step
	maxX, maxY = math.Ceil(maxX/step)*step+2*step, math.Ceil(maxY/step)*step+2*step
	if (maxX-minX)/step > ignMaxSide || (maxY-minY)/step > ignMaxSide {
		return "", fmt.Errorf("the area is %g × %g pixels of the MDT of %g m: a smaller radius or a coarser resolution", (maxX-minX)/step, (maxY-minY)/step, step)
	}
	q := url.Values{}
	q.Set("SERVICE", "WCS")
	q.Set("REQUEST", "GetCoverage")
	q.Set("VERSION", "2.0.1")
	q.Set("CoverageId", coverage)
	q.Set("FORMAT", "image/tiff")
	return fmt.Sprintf("%s?%s&SUBSET=x(%.0f,%.0f)&SUBSET=y(%.0f,%.0f)", ignWCS, q.Encode(), minX, maxX, minY, maxY), nil
}

// rasterSet is the geo set of the values of a grid, with one time
func (c *rasterConfig) rasterSet(g geo.Grid, values []float32, source string, issued time.Time) (*geo.Set, error) {
	attribution := c.Attribution
	if attribution == "" {
		attribution = attributions[c.Source]
	}
	s := &geo.Set{Name: c.Set, Source: source, Issued: issued.UTC().Truncate(time.Second), Grid: g,
		Times: []time.Time{issued.UTC().Truncate(time.Second)}, Attribution: attribution,
		Variables: []geo.Variable{{Name: c.Variable, Units: c.Units, Kind: geo.Scalar}},
		Values:    map[string][][]float32{c.Variable: {values}}}
	return s, s.Validate()
}

// rasterStats are the minimum, maximum and mean of the values, and the part without one
func rasterStats(values []float32) map[string]any {
	lo, hi, sum, n := math.Inf(1), math.Inf(-1), 0.0, 0
	for _, v := range values {
		if math.IsNaN(float64(v)) {
			continue
		}
		f := float64(v)
		lo, hi, sum, n = math.Min(lo, f), math.Max(hi, f), sum+f, n+1
	}
	out := map[string]any{"missing": 1 - float64(n)/float64(max(1, len(values)))}
	if n > 0 {
		out["min"], out["max"], out["mean"] = lo, hi, sum/float64(n)
	}
	return out
}
