package agentdata

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"pipelines/common"
	"pipelines/geo"
)

// dirStore is the bucket in a folder
type dirStore struct{ dir string }

func (d dirStore) GetObject(ctx context.Context, key string) ([]byte, bool, error) {
	data, err := os.ReadFile(filepath.Join(d.dir, key))
	if errors.Is(err, os.ErrNotExist) {
		return nil, false, nil
	}
	return data, err == nil, err
}

func (d dirStore) ListKeys(ctx context.Context, prefix string, limit int) ([]string, error) {
	var keys []string
	err := filepath.WalkDir(d.dir, func(path string, e os.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return err
		}
		key, _ := filepath.Rel(d.dir, path)
		if strings.HasPrefix(key, prefix) {
			keys = append(keys, key)
		}
		return nil
	})
	return keys, err
}

// a forecast over the asset a1 (-0.376, 39.47): 6 hourly times from 2026-12-23 06:00, the wind from the west growing
// 1 m/s an hour, the rain 2 mm in the east half; and a flood depth on another slide
func writeGeoSets(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	g, err := geo.Around(-0.376, 39.47, 3000, 6, 6)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 12, 23, 6, 0, 0, 0, time.UTC)
	write := func(slide string, s *geo.Set) {
		base := filepath.Join(dir, "org_data/org_1/group_7/digitalTwin_70/slides", slide, "geo", s.Name)
		m, err := s.Write(base)
		if err != nil {
			t.Fatal(err)
		}
		data, _ := json.Marshal(m)
		if err := os.WriteFile(filepath.Join(base, geo.ManifestFile), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	forecast := &geo.Set{Name: "forecast", Source: "open-meteo", Grid: g, Values: map[string][][]float32{},
		Variables: []geo.Variable{{Name: "rain", Units: "mm", Kind: geo.Scalar}, {Name: "wind_10m", Units: "m/s", Kind: geo.Vector, Components: []string{"u", "v"}}}}
	for k := range 6 {
		forecast.Times = append(forecast.Times, start.Add(time.Duration(k)*time.Hour))
		rain, u, v := make([]float32, g.Cells()), make([]float32, g.Cells()), make([]float32, g.Cells())
		for c := range rain {
			if c%g.Nx >= g.Nx/2 {
				rain[c] = 2
			}
			u[c] = float32(5 + k)
		}
		forecast.Values["rain"] = append(forecast.Values["rain"], rain)
		forecast.Values["wind_10m.u"] = append(forecast.Values["wind_10m.u"], u)
		forecast.Values["wind_10m.v"] = append(forecast.Values["wind_10m.v"], v)
	}
	write("site", forecast)
	flood := &geo.Set{Name: "flood", Grid: g, Times: []time.Time{start, start.Add(time.Hour)}, Values: map[string][][]float32{},
		Variables: []geo.Variable{{Name: "depth", Units: "m", Kind: geo.Scalar}}}
	for k := range 2 {
		depth := make([]float32, g.Cells())
		for c := range depth {
			depth[c] = float32(math.NaN())
			if c < g.Nx*2 {
				depth[c] = float32(0.2 * float64(k+1) * float64(c%g.Nx+1))
			}
		}
		flood.Values["depth"] = append(flood.Values["depth"], depth)
	}
	write("river", flood)
	return dir
}

func TestGeoData(t *testing.T) {
	s, _ := newTestService(t, nil)
	if code, out := post(t, s, "geo_sets", auth(s, nil)); code != http.StatusBadRequest || !strings.Contains(out["error"].(string), "no bucket") {
		t.Fatalf("without the bucket: %d %v", code, out)
	}
	s.SetGeoStore(dirStore{writeGeoSets(t)})
	s.now = func() time.Time { return time.Date(2026, 12, 23, 8, 10, 0, 0, time.UTC) }

	code, out := post(t, s, "geo_sets", auth(s, nil))
	sets, _ := out["sets"].([]any)
	if code != http.StatusOK || len(sets) != 2 {
		t.Fatalf("sets: %d %v", code, out)
	}
	first := sets[0].(map[string]any)
	if first["slide"] != "river" || first["name"] != "flood" || first["times"] != 2.0 {
		t.Fatalf("first set %v", first)
	}

	// the wind at the asset of the digital twin, at a time: from the west, 5 + 3 m/s at 09:00
	code, out = post(t, s, "geo_point", auth(s, map[string]any{"set": "forecast", "at": "now+1h", "variable": "wind_10m"}))
	rows, _ := out["rows"].([]any)
	if code != http.StatusOK || len(rows) != 1 || out["asset"] == "" {
		t.Fatalf("point: %d %v", code, out)
	}
	row := rows[0].(map[string]any)
	values := row["values"].(map[string]any)
	if row["time"] != "2026-12-23T09:00:00Z" || values["wind_10m_speed"] != 8.0 || values["wind_10m_direction"] != 270.0 {
		t.Fatalf("row %v", row)
	}
	// a series, all the variables
	code, out = post(t, s, "geo_point", auth(s, map[string]any{"set": "forecast", "lon": -0.376, "lat": 39.47, "from": "2026-12-23T07:00:00Z", "to": "2026-12-23T09:00:00Z"}))
	if rows, _ := out["rows"].([]any); code != http.StatusOK || len(rows) != 3 || len(rows[0].(map[string]any)["values"].(map[string]any)) != 3 {
		t.Fatalf("series: %d %v", code, out)
	}
	// outside, an unknown set or variable
	for _, body := range []map[string]any{
		{"set": "forecast", "lon": 10.0, "lat": 39.47},
		{"set": "nothing"},
		{"set": "forecast", "variable": "snow"},
		{"set": "forecast", "lon": 1.0},
	} {
		if code, out := post(t, s, "geo_point", auth(s, body)); code != http.StatusBadRequest {
			t.Errorf("%v: %d %v", body, code, out)
		}
	}

	// the greatest depth of the flood and the area deeper than 0.5 m
	code, out = post(t, s, "geo_area", auth(s, map[string]any{"set": "flood", "variable": "depth", "over": "max", "threshold": 0.5}))
	if code != http.StatusOK {
		t.Fatalf("area: %d %v", code, out)
	}
	max := out["max"].(map[string]any)
	// 0.4 × 6 at the last column of the first rows, at 07:00
	if math.Abs(max["value"].(float64)-2.4) > 1e-6 || max["time"] != "2026-12-23T07:00:00Z" || out["with_value"] != 12.0 {
		t.Fatalf("max %v of %v", max, out)
	}
	// 0.4·(i+1) ≥ 0.5 for i ≥ 1: 5 of each 6 cells
	if out["cells_above"] != 10.0 || out["area_above_m2"].(float64) <= 0 {
		t.Fatalf("above: %v", out)
	}
	// the rain within 1 km of the asset, now (08:00)
	code, out = post(t, s, "geo_area", auth(s, map[string]any{"set": "forecast", "variable": "rain", "radius": 1000.0, "asset": "a1"}))
	if code != http.StatusOK || out["time"] != "2026-12-23T08:00:00Z" || !strings.Contains(out["area"].(string), "a1") {
		t.Fatalf("circle: %d %v", code, out)
	}
	if code, out := post(t, s, "geo_area", auth(s, map[string]any{"set": "forecast"})); code != http.StatusBadRequest {
		t.Fatalf("no variable: %d %v", code, out)
	}
}

// a conceptual asset (the frame of a content) has no position: geo_data says so
func TestGeoDataConceptualAsset(t *testing.T) {
	s, src := newTestService(t, nil)
	src.extra = []*common.Asset{{Id: "4", GroupId: "7", AssetUid: "a4", Description: "Modal analysis", Nature: "conceptual"}}
	s.SetGeoStore(dirStore{writeGeoSets(t)})
	s.now = func() time.Time { return time.Date(2026, 12, 23, 8, 10, 0, 0, time.UTC) }
	code, out := post(t, s, "geo_point", auth(s, map[string]any{"set": "forecast", "asset": "a4"}))
	if code != http.StatusBadRequest || !strings.Contains(fmt.Sprint(out["error"]), "conceptual") {
		t.Fatalf("conceptual asset: %d %v", code, out)
	}
}

func TestGeoFileCache(t *testing.T) {
	var c geoFileCache
	big := make([]byte, geoCacheBytes/4)
	for k := range 5 {
		c.put(string(rune('a'+k)), big)
	}
	if _, ok := c.get("a"); ok {
		t.Fatal("the oldest file stayed")
	}
	if _, ok := c.get("e"); !ok || c.bytes > geoCacheBytes {
		t.Fatalf("the newest file is gone, or the cache has %d bytes", c.bytes)
	}
}
