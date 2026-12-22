package geotiff

import (
	"context"
	"net/http"
	"os"
	"testing"

	"pipelines/geo"
)

// a COG of Copernicus DEM read by ranges (GEOTIFF_LIVE=1)
func TestCopernicusLive(t *testing.T) {
	if os.Getenv("GEOTIFF_LIVE") == "" {
		t.Skip("GEOTIFF_LIVE=1 reads a tile of Copernicus DEM")
	}
	url := "https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N39_00_W001_00_DEM/Copernicus_DSM_COG_10_N39_00_W001_00_DEM.tif"
	r, err := NewRangeReader(context.Background(), http.DefaultClient, url, nil, 64<<20)
	if err != nil {
		t.Fatal(err)
	}
	f, err := Open(r)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%d images, %s, bounds %v", len(f.Images), f.Geo.CRS, f.Bounds())
	// around the Micalet of Valencia (some 15 m), 1 km at 30 m; and 20 km at 500 m (an overview)
	for _, c := range [][3]float64{{1000, 30, 0}, {20000, 500, 0}} {
		n := int(2 * c[0] / c[1])
		g, _ := geo.Around(-0.3753, 39.4755, c[0], n, n)
		v, err := f.Resample(g)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%g m at %g m: centre %.1f m, a corner %.1f m; %d MB read", c[0], c[1], v[(n/2)*n+n/2], v[0], r.Read()>>20)
	}
}
