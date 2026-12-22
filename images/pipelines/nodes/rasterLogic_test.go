package nodes

import (
	"context"
	"math"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"pipelines/geo"
)

func TestRasterConfig(t *testing.T) {
	for _, s := range []map[string]any{
		{"source": "url", "url": "http://x/a.tif"},
		{"source": "wcs"},
		{"radiusKm": 20.0, "resolutionM": 5.0},
		{"variable": "1x"},
		{"everyHours": 0.5},
		{"center": "point"},
	} {
		if _, err := parseRasterConfig(s); err == nil {
			t.Error("taken:", s)
		}
	}
	c, err := parseRasterConfig(map[string]any{"source": "ign-mdt", "center": "point", "lon": -0.3753, "lat": 39.4755, "radiusKm": 0.5, "atStart": false})
	if err != nil {
		t.Fatal(err)
	}
	if c.ResolutionM != 5 || c.side() != 200 || c.AtStart || c.Set != "terrain" || c.Variable != "elevation" {
		t.Errorf("%+v", c)
	}
	g, err := c.grid(c.Lon, c.Lat)
	if err != nil || g.CRS != "EPSG:32630" || g.Nx != 200 || g.Dx != 5 {
		t.Fatal(g, err)
	}
	// the centre of the grid is the point
	fi, fj, inside := g.Index(c.Lon, c.Lat)
	if !inside || math.Abs(fi-99.5) > 0.01 || math.Abs(fj-99.5) > 0.01 {
		t.Error(fi, fj)
	}
	u, err := ignURL(g, 5)
	if err != nil || !strings.Contains(u, "CoverageId=Elevacion25830_5") || !strings.Contains(u, "SUBSET=x(") {
		t.Error(u, err)
	}
	if cov, zone := ignCoverage(30, -15.4, 28.1); cov != "Elevacion4083_25" || zone != 28 {
		t.Error(cov, zone)
	}
	if _, err := ignURL(mustGrid(t, -3.7, 40.4, 15, 30), 5); err == nil {
		t.Error("an area too large for the WCS")
	}
	tiles := copernicusTiles([4]float64{-0.2, 39.9, 0.3, 40.2})
	if strings.Join(tiles, ",") != "Copernicus_DSM_COG_10_N39_00_W001_00_DEM,Copernicus_DSM_COG_10_N39_00_E000_00_DEM,Copernicus_DSM_COG_10_N40_00_W001_00_DEM,Copernicus_DSM_COG_10_N40_00_E000_00_DEM" {
		t.Error(tiles)
	}
	if s := copernicusTiles([4]float64{-70.5, -33.5, -70.4, -33.4}); s[0] != "Copernicus_DSM_COG_10_S34_00_W071_00_DEM" {
		t.Error(s)
	}
	values := make([]float32, g.Cells())
	for i := range values {
		values[i] = float32(i % 7)
	}
	values[3] = float32(math.NaN())
	set, err := c.rasterSet(g, values, "ign-mdt", time.Now())
	if err != nil || len(set.Times) != 1 || !strings.Contains(set.Attribution, "Instituto Geográfico") {
		t.Fatal(err)
	}
	st := rasterStats(values)
	if st["min"] != 0.0 || st["max"] != 6.0 || math.Abs(st["missing"].(float64)-1/40000.0) > 1e-12 {
		t.Error(st)
	}
}

func mustGrid(t *testing.T, lon, lat, radiusKm, resolution float64) geo.Grid {
	c := &rasterConfig{RadiusKm: radiusKm, ResolutionM: resolution}
	g, err := c.grid(lon, lat)
	if err != nil {
		t.Fatal(err)
	}
	return g
}

// Copernicus DEM and the MDT of the IGN read for real (RASTER_LIVE=1)
func TestRasterLive(t *testing.T) {
	if os.Getenv("RASTER_LIVE") == "" {
		t.Skip("RASTER_LIVE=1 reads Copernicus DEM and the MDT of the IGN")
	}
	for _, source := range []string{"copernicus-dem", "ign-mdt"} {
		c, err := parseRasterConfig(map[string]any{"source": source, "center": "point", "lon": -0.3753, "lat": 39.4755, "radiusKm": 1.0})
		if err != nil {
			t.Fatal(err)
		}
		g, _ := c.grid(c.Lon, c.Lat)
		start := time.Now()
		values, src, err := readRaster(context.Background(), http.DefaultClient, c, g)
		if err != nil {
			t.Fatal(source, err)
		}
		fi, fj, _ := g.Index(c.Lon, c.Lat)
		t.Logf("%s: %d × %d, centre %.1f m, %v, %v", src, g.Nx, g.Ny, g.Bilinear(values, fi, fj), rasterStats(values), time.Since(start).Round(time.Millisecond))
	}
}
