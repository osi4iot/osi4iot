package nodes

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
	"time"

	"pipelines/geo"
)

func floodTestTerrain(t *testing.T) floodTerrain {
	t.Helper()
	lon, lat := -0.39, 39.47
	g := geo.Grid{CRS: geo.UTMCRS(lon, lat), Dx: 10, Dy: 10, Nx: 30, Ny: 20}
	x, y := geo.ToUTM(lon, lat, 30, false)
	g.Origin = [2]float64{x - 145, y - 95}
	z := make([]float32, g.Cells())
	for k := range z {
		z[k] = float32(5 + k%30)
	}
	z[0] = float32(math.NaN())
	return floodTerrain{Manifest: &geo.Manifest{Grid: g, Attribution: "IGN"}, Elevation: z}
}

func floodJobFor(t *testing.T, settings, payload map[string]any) (map[string]any, map[string]any, error) {
	t.Helper()
	fl, err := parseFloodConfig(settings)
	if err != nil {
		return nil, nil, err
	}
	fr, err := readFloodRequest(fl, payload)
	if err != nil {
		return nil, nil, err
	}
	return fr.floodJob(floodTestTerrain(t), time.Date(2026, 12, 22, 10, 7, 33, 0, time.UTC))
}

func TestFloodJob(t *testing.T) {
	payload := map[string]any{}
	if err := json.Unmarshal([]byte(`{"flood": {"durationHours": 2, "outputMinutes": 20,
		"inflows": [{"lon": -0.39, "lat": 39.47, "name": "river",
			"discharge": [{"time": "2026-12-22T10:07:00Z", "median": 5}, {"time": "2026-12-22T11:07:00Z", "value": 20}]}],
		"rain": 12, "probes": [{"name": "warehouse", "lon": -0.3902, "lat": 39.4701}]}}`), &payload); err != nil {
		t.Fatal(err)
	}
	flood, geoSets, err := floodJobFor(t, map[string]any{"floodSet": "riada"}, payload)
	if err != nil {
		t.Fatal(err)
	}
	if flood["duration"] != 7200.0 || flood["outputEvery"] != 1200.0 || flood["manning"] != 0.04 || flood["nx"] != 30 {
		t.Fatalf("flood %v", flood)
	}
	if probes, ok := flood["probes"].([]map[string]any); !ok || len(probes) != 1 || probes[0]["name"] != "warehouse" || probes[0]["i"].(int) != 13 || probes[0]["j"].(int) != 11 {
		t.Fatalf("probes %v", flood["probes"])
	}
	in := flood["inflows"].([]map[string]any)[0]
	// the point is at the centre: cell (14.5, 9.5) rounds to 15, 10 (or 14, 9)
	if i, j := in["i"].(int), in["j"].(int); i < 14 || i > 15 || j < 9 || j > 10 {
		t.Fatalf("the inflow at %d, %d", i, j)
	}
	h := in["hydrograph"].([]map[string]any)
	if h[0]["t"] != 0.0 || h[1]["t"] != 3600.0 || h[1]["v"] != 20.0 {
		t.Fatalf("hydrograph %v (from the start at 10:07)", h)
	}
	if len(flood["boundaries"].([]map[string]any)) != 4 || flood["rain"].([]map[string]any)[0]["v"] != 12.0 {
		t.Fatalf("edges or rain: %v", flood)
	}
	if flood["elevation"].([]any)[0] != nil || flood["elevation"].([]any)[1] != 6.0 {
		t.Fatal("the elevation: null where none")
	}
	if geoSets["name"] != "riada" || geoSets["start"] != "2026-12-22T10:07:00Z" || !strings.Contains(geoSets["attribution"].(string), "IGN") {
		t.Fatalf("geo %v", geoSets)
	}
	// the whole goes as JSON to admin_api
	if _, err := json.Marshal(map[string]any{"flood": flood, "geo": geoSets}); err != nil {
		t.Fatal(err)
	}
	// closed edges and a level boundary
	flood, _, err = floodJobFor(t, map[string]any{"edges": "closed"}, map[string]any{"flood": map[string]any{
		"boundaries": []any{map[string]any{"side": "west", "kind": "level", "level": 8.0}}}})
	if err != nil || len(flood["boundaries"].([]map[string]any)) != 1 {
		t.Fatalf("%v %v", err, flood["boundaries"])
	}
}

func TestFloodJobRefused(t *testing.T) {
	cases := map[string]struct {
		settings map[string]any
		payload  string
	}{
		"no water":        {nil, `{"flood": {}}`},
		"outside":         {nil, `{"flood": {"inflows": [{"lon": 2, "lat": 39.47, "discharge": 3}]}}`},
		"on no terrain":   {nil, `{"flood": {"inflows": [{"lon": -0.391693, "lat": 39.469144, "discharge": 3}]}}`},
		"unknown field":   {nil, `{"flood": {"rains": 3}}`},
		"bad series":      {nil, `{"flood": {"rain": [{"time": "now", "v": 3}]}}`},
		"many states":     {nil, `{"flood": {"rain": 3, "durationHours": 720, "outputMinutes": 1}}`},
		"bad manning":     {map[string]any{"manning": 2.0}, `{"flood": {"rain": 3}}`},
		"bad edges":       {map[string]any{"edges": "open"}, `{"flood": {"rain": 3}}`},
		"long set name":   {map[string]any{"floodSet": strings.Repeat("a", 37)}, `{"flood": {"rain": 3}}`},
		"payload manning": {nil, `{"flood": {"rain": 3, "manning": "high"}}`},
	}
	for name, c := range cases {
		var payload map[string]any
		if err := json.Unmarshal([]byte(c.payload), &payload); err != nil {
			t.Fatal(err)
		}
		if _, _, err := floodJobFor(t, c.settings, payload); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
	// the terrain must be in metres
	fl, _ := parseFloodConfig(nil)
	fr, _ := readFloodRequest(fl, map[string]any{"flood": map[string]any{"rain": 3.0}})
	lonLat := floodTerrain{Manifest: &geo.Manifest{Grid: geo.Grid{CRS: geo.LonLat, Dx: 0.01, Dy: 0.01, Nx: 2, Ny: 1}}, Elevation: []float32{1, 2}}
	if _, _, err := fr.floodJob(lonLat, time.Now()); err == nil {
		t.Error("a terrain in degrees")
	}
}

// The numbers of a Function node come as int64 (goja exports whole numbers so)
func TestFloodJobWholeNumbers(t *testing.T) {
	payload := map[string]any{"flood": map[string]any{"durationHours": int64(2), "outputMinutes": int64(30),
		"inflows": []any{map[string]any{"lon": -0.39, "lat": 39.47, "name": "river",
			"discharge": []any{map[string]any{"t": int64(0), "v": int64(0)}, map[string]any{"t": int64(1800), "v": int64(40)}}}},
		"probes": []any{map[string]any{"name": "warehouse", "lon": -0.3902, "lat": 39.4701}}}}
	flood, _, err := floodJobFor(t, nil, payload)
	if err != nil {
		t.Fatal(err)
	}
	if flood["duration"] != 7200.0 || len(flood["probes"].([]map[string]any)) != 1 {
		t.Fatalf("flood %v", flood)
	}
}

func TestFemRunnerFloodBody(t *testing.T) {
	if _, err := parseFemRunnerConfig(map[string]any{"kind": "flood"}); err == nil {
		t.Fatal("a flood without slide")
	}
	cfg, err := parseFemRunnerConfig(map[string]any{"kind": "flood", "slide": "slide-2", "fem": "x"})
	if err != nil {
		t.Fatal(err)
	}
	body, err := cfg.femJobBody(map[string]any{"fem_runner_type": "flood", "flood": map[string]any{"nx": 1}, "geo": map[string]any{"name": "f"}}, "3", "n")
	if err != nil {
		t.Fatal(err)
	}
	if body["kind"] != "flood" || body["slide"] != "slide-2" || body["fem"] != nil || body["flood"] == nil || body["geo"] == nil {
		t.Fatalf("%v", body)
	}
	if resultFile("flood", "done", []string{"geo/flood/manifest.json", "result.json"}) != "result.json" {
		t.Fatal("the result of a flood")
	}
}
