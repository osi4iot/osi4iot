package nodes

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/osi4iot/fem_go_lib/cfd"
	"github.com/osi4iot/fem_go_lib/fem"
	"github.com/osi4iot/fem_go_lib/geoset"

	fl "pipelines/function_library"
	"pipelines/geo"
)

// two buildings near the centre of the Weather message (-0.39, 39.47): one with its height, one with its levels, and
// one far away
const cfdTestGeojson = `{"type": "FeatureCollection", "features": [
 {"type": "Feature", "properties": {"name": "Nave", "height": "12 m"}, "geometry": {"type": "Polygon", "coordinates":
   [[[-0.3902, 39.4699], [-0.3898, 39.4699], [-0.3898, 39.4702], [-0.3902, 39.4702], [-0.3902, 39.4699]]]}},
 {"type": "Feature", "properties": {"building:levels": "4"}, "geometry": {"type": "MultiPolygon", "coordinates":
   [[[[-0.3895, 39.4695], [-0.3893, 39.4695], [-0.3893, 39.4697], [-0.3895, 39.4695]]]]}},
 {"type": "Feature", "properties": {}, "geometry": {"type": "Polygon", "coordinates":
   [[[-0.30, 39.47], [-0.299, 39.47], [-0.299, 39.471], [-0.30, 39.47]]]}}]}`

func cfdJobFor(t *testing.T, settings, payload map[string]any) (map[string]any, map[string]any, []string, error) {
	t.Helper()
	c, err := parseCfdConfig(settings)
	if err != nil {
		return nil, nil, nil, err
	}
	r, err := readCfdRequest(c, payload, windTestNow)
	if err != nil {
		return nil, nil, nil, err
	}
	return r.cfdJob()
}

// What the node sends is what fem_go_lib takes: the model and the geo set pass its checks
func TestCfdJobFromForecast(t *testing.T) {
	settings := map[string]any{"cfdSource": "geojson", "cfdGeojson": cfdTestGeojson, "cfdHours": 4.0, "cfdRadius": 100.0,
		"cfdResolution": 4.0, "cfdDirections": 8.0}
	payload := weatherMessage(12)
	payload["cfd"] = map[string]any{"probes": []any{map[string]any{"name": "door", "lon": -0.39, "lat": 39.47}}}
	model, geoSet, warnings, err := cfdJobFor(t, settings, payload)
	if err != nil || len(warnings) != 0 {
		t.Fatal(err, warnings)
	}
	data, _ := json.Marshal(map[string]any{"cfd": model, "geo": geoSet})
	var job struct {
		Cfd cfd.Model  `json:"cfd"`
		Geo geoset.Geo `json:"geo"`
	}
	if err := json.Unmarshal(data, &job); err != nil {
		t.Fatal(err)
	}
	job.Cfd.Cases.Defaults()
	if err := job.Cfd.Check(); err != nil {
		t.Fatal(err)
	}
	if err := cfd.CheckGeo(&job.Geo, &job.Cfd); err != nil {
		t.Fatal(err)
	}
	c := job.Cfd.Cases
	if len(c.Buildings) != 2 || c.Buildings[0].Height != 12 || c.Buildings[1].Height != 12 || c.Directions != 8 || c.Roughness != 0.3 ||
		c.Grid.Nx != 50 || c.Grid.Dx != 4 || len(c.Heights) != 2 || c.Heights[0] != 1.75 {
		t.Fatalf("cases %+v", c)
	}
	// from 09:20 to 14:20, 11:00 without direction
	if len(job.Cfd.Times) != 4 || job.Cfd.Times[1].T != 7200 || job.Cfd.Times[0].Speed != 7 || job.Cfd.Times[0].Direction != 270 {
		t.Fatalf("times %+v", job.Cfd.Times)
	}
	// the centre of the grid is the centre asked, in its UTM zone
	g := geoSet["grid"].(geo.Grid)
	x, y := geo.ToUTM(-0.39, 39.47, 30, false)
	if g.CRS != "EPSG:32630" || math.Abs(c.Grid.X0+24.5*4-x) > 0.01 || math.Abs(c.Grid.Y0+24.5*4-y) > 0.01 ||
		math.Abs(job.Cfd.Probes[0].X-x) > 1e-6 || geoSet["source"] != "osi4iot:cfd_wind" {
		t.Fatalf("grid %+v, probe %+v", c.Grid, job.Cfd.Probes)
	}
	// the pressures are kept on the building at the centre; or on those named, which must be there
	if c.Pressures == nil || len(c.Pressures.Buildings) != 1 || c.Pressures.Buildings[0] != "Nave" || c.Pressures.CRS != "EPSG:32630" ||
		c.Buildings[1].Name != "building_2" {
		t.Fatalf("pressures %+v, buildings %+v", c.Pressures, c.Buildings)
	}
	settings["cfdLoadBuildings"] = " building_2, Nave "
	if named, _, _, err := cfdJobFor(t, settings, payload); err != nil ||
		len(named["cases"].(map[string]any)["pressures"].(map[string]any)["buildings"].([]string)) != 2 {
		t.Fatal(err, named["cases"])
	}
	settings["cfdLoadBuildings"] = "Nave, nope"
	if _, _, _, err := cfdJobFor(t, settings, payload); err == nil || !strings.Contains(err.Error(), `"nope"`) {
		t.Fatal(err)
	}
	delete(settings, "cfdLoadBuildings")
	// the same job, the same hash; other directions, another
	again, geo2, _, _ := cfdJobFor(t, settings, payload)
	settings["cfdDirections"] = 12.0
	other, geo3, _, _ := cfdJobFor(t, settings, payload)
	if cfdHash(model, geoSet) != cfdHash(again, geo2) || cfdHash(model, geoSet) == cfdHash(other, geo3) {
		t.Fatal("the hash of the jobs")
	}
	// the body for admin_api
	body, err := (&femRunnerConfig{Kind: "cfd_wind", Slide: "map"}).femJobBody(map[string]any{"cfd": model, "geo": geoSet}, "7", "n1")
	if err != nil || body["kind"] != "cfd_wind" || body["slide"] != "map" || body["cfd"] == nil || body["fem"] != nil {
		t.Fatalf("%v %v", err, body)
	}
}

func TestCfdTimesAndBuildingsOfTheMessage(t *testing.T) {
	payload := map[string]any{"cfd": map[string]any{
		"times": []any{
			map[string]any{"time": "2026-12-23T12:00:00Z", "speed": 3.0, "direction": 90.0},
			map[string]any{"time": "2026-12-23T11:00:00Z", "speed": 4.0, "direction": 80.0},
		},
		"buildings": map[string]any{"type": "Polygon", "coordinates": []any{[]any{
			[]any{1.0001, 41.0001}, []any{1.0003, 41.0001}, []any{1.0003, 41.0003}, []any{1.0001, 41.0001}}}},
		"heights": []any{2.0}, "set": "around", "groundRoughness": 0.02}}
	model, geoSet, _, err := cfdJobFor(t, map[string]any{"cfdLon": 1.0002, "cfdLat": 41.0002, "cfdRadius": 50.0}, payload)
	if err != nil {
		t.Fatal(err)
	}
	times := model["times"].([]map[string]any)
	cases := model["cases"].(map[string]any)
	if len(times) != 2 || times[0]["speed"] != 4.0 || times[1]["t"] != 3600.0 || geoSet["name"] != "around" ||
		len(cases["buildings"].([]map[string]any)) != 1 || cases["buildings"].([]map[string]any)[0]["height"] != 9.0 ||
		cases["groundRoughness"] != 0.02 {
		t.Fatalf("%v %v", model, geoSet)
	}
	if strings.Contains(geoSet["attribution"].(string), "OpenStreetMap") {
		t.Fatal("not from OpenStreetMap")
	}
}

func TestCfdRefused(t *testing.T) {
	for name, c := range map[string]struct {
		settings map[string]any
		payload  string
	}{
		"source":       {map[string]any{"cfdSource": "lidar"}, `{}`},
		"no centre":    {map[string]any{"cfdSource": "geojson", "cfdGeojson": cfdTestGeojson}, `{"cfd": {"times": [{"time": "2026-12-23T10:00:00Z", "speed": 1, "direction": 1}]}}`},
		"empty":        {map[string]any{"cfdSource": "geojson", "cfdLon": 1.0, "cfdLat": 41.0}, `{"cfd": {"times": [{"time": "2026-12-23T10:00:00Z", "speed": 1, "direction": 1}]}}`},
		"too many":     {map[string]any{"cfdRadius": 5000.0, "cfdResolution": 1.0}, `{}`},
		"unknown":      {nil, `{"cfd": {"speed": 3}}`},
		"ground":       {map[string]any{"cfdGroundRoughness": -0.1}, `{}`},
		"no buildings": {map[string]any{"cfdSource": "geojson", "cfdGeojson": cfdTestGeojson, "cfdLon": 10.0, "cfdLat": 50.0}, `{"cfd": {"times": [{"time": "2026-12-23T10:00:00Z", "speed": 1, "direction": 1}]}}`},
		"same time":    {map[string]any{"cfdLon": 1.0, "cfdLat": 41.0}, `{"cfd": {"buildings": {"type": "Polygon", "coordinates": [[[1, 41], [1.001, 41], [1.001, 41.001], [1, 41]]]}, "times": [{"time": "2026-12-23T10:00:00Z", "speed": 1, "direction": 1}, {"time": "2026-12-23T10:00:00Z", "speed": 1, "direction": 1}]}}`},
	} {
		var payload map[string]any
		if err := json.Unmarshal([]byte(c.payload), &payload); err != nil {
			t.Fatal(err)
		}
		if _, _, _, err := cfdJobFor(t, c.settings, payload); err == nil {
			t.Errorf("%s: not refused", name)
		}
	}
}

func TestOsmBuildings(t *testing.T) {
	data := []byte(`{"elements": [
	  {"type": "way", "id": 7, "tags": {"building": "yes", "height": "15.5"}, "geometry": [{"lat": 39.47, "lon": -0.39}, {"lat": 39.47, "lon": -0.3898}, {"lat": 39.4702, "lon": -0.3898}, {"lat": 39.47, "lon": -0.39}]},
	  {"type": "way", "id": 8, "tags": {"building": "house", "building:levels": "2", "name": "Casa"}, "geometry": [{"lat": 39.47, "lon": -0.39}, {"lat": 39.47, "lon": -0.3899}, {"lat": 39.4701, "lon": -0.3899}, {"lat": 39.47, "lon": -0.39}]},
	  {"type": "way", "id": 9, "tags": {"building": "yes"}, "geometry": [{"lat": 39.47, "lon": -0.39}]}]}`)
	b, err := readOsmBuildings(data)
	if err != nil || len(b) != 2 || b[0].Height != 15.5 || b[0].Name != "way/7" || b[1].Height != 6 || b[1].Name != "Casa" {
		t.Fatalf("%v %+v", err, b)
	}
	if q := overpassQuery(-0.39, 39.47, 300); !strings.Contains(q, `way["building"](around:300,39.4700000,-0.3900000)`) {
		t.Fatal(q)
	}
}

// The scene: its y axis to the east (bearing 90), the ground and an object marked ignore left out
func TestSceneSurfaces(t *testing.T) {
	box := sceneObject{Name: "Tank", Points: [][3]float64{{0, 10, 0}, {1, 10, 0}, {0, 10, 5}}, Triangles: [][3]int{{0, 1, 2}}}
	ground := sceneObject{Name: "Ground", Points: [][3]float64{{-50, -50, 0}, {50, -50, 0}, {0, 50, 0.1}}, Triangles: [][3]int{{0, 1, 2}}}
	hidden := sceneObject{Name: "Car", Extras: map[string]any{"cfd": "ignore"}, Points: box.Points, Triangles: box.Triangles}
	c := cfdConfig{SceneLon: 0, SceneLat: 0, SceneBearing: 90}
	surfaces, _, left := sceneSurfaces([]sceneObject{box, ground, hidden}, cfdScene{Lon: c.SceneLon, Lat: c.SceneLat, Bearing: c.SceneBearing}, func(lon, lat float64) (float64, float64) { return 1000, 2000 })
	if len(surfaces) != 1 || left != 2 {
		t.Fatalf("%d %d", len(surfaces), left)
	}
	// (0, 10) of the scene is 10 m to the east; (1, 10) is also 1 m to the south
	p := surfaces[0].Points
	if math.Abs(p[0][0]-1010) > 1e-9 || math.Abs(p[0][1]-2000) > 1e-9 || math.Abs(p[1][1]-1999) > 1e-9 || p[2][2] != 5 {
		t.Fatalf("%v", p)
	}
}

// TestFetchOverpass: a server at capacity passes to the next, a refused query is an error at once, and the rounds
// wait between them
func TestFetchOverpass(t *testing.T) {
	ctx := context.Background()
	calls := map[string]int{}
	server := func(name string, answer func(n int) (int, string)) string {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls[name]++
			if r.Method != http.MethodPost || !strings.Contains(r.FormValue("data"), "building") {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			code, body := answer(calls[name])
			w.WriteHeader(code)
			_, _ = w.Write([]byte(body))
		}))
		t.Cleanup(s.Close)
		return s.URL
	}
	busy := server("busy", func(int) (int, string) {
		return http.StatusBadGateway, "This Overpass API server is currently at capacity"
	})
	html := server("html", func(int) (int, string) { return http.StatusOK, "<html>busy</html>" })
	good := server("good", func(int) (int, string) { return http.StatusOK, `{"elements": []}` })
	later := server("later", func(n int) (int, string) {
		if n < 2 {
			return http.StatusTooManyRequests, "slow down"
		}
		return http.StatusOK, `{"elements": []}`
	})
	refused := server("refused", func(int) (int, string) { return http.StatusBadRequest, "syntax error" })
	query := overpassQuery(-0.4185, 39.4268, 250)
	client := &http.Client{}

	data, err := fetchOverpass(ctx, client, []string{busy, html, good}, nil, query)
	if err != nil || string(data) != `{"elements": []}` || calls["busy"] != 1 || calls["html"] != 1 {
		t.Fatalf("%s %v %v", data, err, calls)
	}
	if _, err := fetchOverpass(ctx, client, []string{later}, []time.Duration{time.Millisecond}, query); err != nil || calls["later"] != 2 {
		t.Fatalf("a second round: %v %v", err, calls)
	}
	if _, err := fetchOverpass(ctx, client, []string{refused, good}, nil, query); err == nil || !strings.Contains(err.Error(), "400") || calls["good"] != 1 {
		t.Fatalf("a refused query: %v %v", err, calls)
	}
	_, err = fetchOverpass(ctx, client, []string{busy}, []time.Duration{time.Millisecond}, query)
	if err == nil || !strings.Contains(err.Error(), "no server") || !strings.Contains(err.Error(), "502") {
		t.Fatalf("all busy: %v", err)
	}
	stop, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := fetchOverpass(stop, client, []string{busy}, []time.Duration{time.Hour}, query); err == nil || !strings.Contains(err.Error(), "in time") {
		t.Fatalf("cancelled: %v", err)
	}
}

// The comfort of the pedestrians: the climate of ERA5 counted by direction and speed, and the job that fem_go_lib takes
func TestCfdComfortJob(t *testing.T) {
	// 0 m/s from the north, 3.2 from 355° (the sector of 0°), 7 from 274° (270°), 40 m/s (the last class), and nulls
	answer := `{"hourly": {"time": [1, 2, 3, 4, 5, 6], "wind_speed_10m": [0, 3.2, 7, 40, null, 2],
		"wind_direction_10m": [0, 355, 274, 90, 10, null]}}`
	climate, err := readClimate([]byte(answer), "2016-01-01", "2025-12-31")
	if err != nil {
		t.Fatal(err)
	}
	if climate.Count != 4 || climate.Hours[0][0] != 1 || climate.Hours[0][6] != 1 || climate.Hours[27][14] != 1 || climate.Hours[9][climateClasses-1] != 1 {
		t.Fatalf("%+v", climate)
	}
	if _, err := readClimate([]byte(`{"error": true, "reason": "Parameter 'start_date' is out of range"}`), "", ""); err == nil || !strings.Contains(err.Error(), "out of range") {
		t.Fatal(err)
	}
	if from, to := climateYears(windTestNow, 10); from != "2016-01-01" || to != "2025-12-31" {
		t.Fatal(from, to)
	}
	if u := climateURL(-0.39, 39.47, "2016-01-01", "2025-12-31", ""); !strings.HasPrefix(u, openMeteoArchive+"?") || !strings.Contains(u, "models=era5") ||
		!strings.Contains(u, "wind_speed_unit=ms") || strings.Contains(u, "apikey") {
		t.Fatal(u)
	}
	if u := climateURL(-0.39, 39.47, "2016-01-01", "2025-12-31", "k"); !strings.HasPrefix(u, openMeteoArchiveCustomer) || !strings.Contains(u, "apikey=k") {
		t.Fatal(u)
	}
	settings := map[string]any{"cfdSource": "geojson", "cfdGeojson": cfdTestGeojson, "cfdRadius": 100.0, "cfdResolution": 4.0,
		"cfdLon": -0.39, "cfdLat": 39.47, "cfdComfortCriteria": "nen8100"}
	c, err := parseCfdConfig(settings)
	if err != nil {
		t.Fatal(err)
	}
	payload := map[string]any{"cfd": map[string]any{"comfort": map[string]any{"years": 5.0, "set": "comfort"},
		"probes": []any{map[string]any{"name": "door", "lon": -0.39, "lat": 39.47}}}}
	r, err := readCfdRequest(c, payload, windTestNow)
	if err != nil || !r.comfort || r.c.ComfortYears != 5 || r.c.ComfortCriteria != "nen8100" {
		t.Fatal(err, r)
	}
	if _, _, _, err := r.cfdJob(); err == nil {
		t.Fatal("a comfort without its climate")
	}
	r.climate = climate
	model, geoSet, _, err := r.cfdJob()
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(map[string]any{"cfd": model, "geo": geoSet})
	var job struct {
		Cfd cfd.Model  `json:"cfd"`
		Geo geoset.Geo `json:"geo"`
	}
	if err := json.Unmarshal(data, &job); err != nil {
		t.Fatal(err)
	}
	job.Cfd.Cases.Defaults()
	if err := job.Cfd.Check(); err != nil {
		t.Fatal(err)
	}
	if err := cfd.CheckGeo(&job.Geo, &job.Cfd); err != nil {
		t.Fatal(err)
	}
	if job.Cfd.Comfort == nil || job.Cfd.Comfort.Criteria != "nen8100" || job.Cfd.Comfort.Roughness != 0.03 || len(job.Cfd.Comfort.Hours) != climateSectors ||
		len(job.Cfd.Times) != 0 || job.Geo.Name != "comfort" || geoSet["source"] != "osi4iot:cfd_comfort" || !strings.Contains(geoSet["attribution"].(string), "ERA5") {
		t.Fatalf("%s", data)
	}
	// the same cases as a forecast: the same key of the cache
	forecast, _, _, err := cfdJobFor(t, settings, map[string]any{"cfd": map[string]any{"times": []any{
		map[string]any{"time": "2026-12-23T12:00:00Z", "speed": 3.0, "direction": 90.0}}}})
	if err != nil {
		t.Fatal(err)
	}
	a, _ := json.Marshal(model["cases"])
	b, _ := json.Marshal(forecast["cases"])
	if string(a) != string(b) {
		t.Fatal("the cases of the comfort are not those of the forecast")
	}
	for name, p := range map[string]any{
		"with times": map[string]any{"comfort": true, "times": []any{map[string]any{"time": "2026-12-23T12:00:00Z", "speed": 3.0, "direction": 90.0}}},
		"criteria":   map[string]any{"comfort": map[string]any{"criteria": "beaufort"}},
		"unknown":    map[string]any{"comfort": map[string]any{"hours": 3.0}},
		"years":      map[string]any{"comfort": map[string]any{"years": 50.0}},
		"not bool":   map[string]any{"comfort": "yes"},
	} {
		if _, err := readCfdRequest(c, map[string]any{"cfd": p}, windTestNow); err == nil {
			t.Fatal(name)
		}
	}
}

// The GeoJSON of the settings goes with the buildings of OpenStreetMap, over those it covers
func TestCfdExtraBuildings(t *testing.T) {
	square := func(name string, x, y, side float64) cfdBuilding {
		return cfdBuilding{Name: name, Footprint: [][2]float64{{x, y}, {x + side, y}, {x + side, y + side}, {x, y + side}}, Height: 6}
	}
	osm := []cfdBuilding{square("way/1", 0, 0, 10), square("way/2", 20, 0, 10), square("way/3", 0, 20, 2)}
	got := withExtra(osm, []cfdBuilding{square("warehouse", 5, 5, 4), square("shed", -1, 19, 5)})
	var names []string
	for _, b := range got {
		names = append(names, b.Name)
	}
	if strings.Join(names, ",") != "way/2,warehouse,shed" {
		t.Fatal(names)
	}
	if len(withExtra(osm, nil)) != 3 {
		t.Fatal("without extra")
	}
	c, err := parseCfdConfig(map[string]any{"cfdSource": "osm", "cfdGeojson": cfdTestGeojson, "cfdLon": -0.39, "cfdLat": 39.47})
	if err != nil {
		t.Fatal(err)
	}
	r, err := readCfdRequest(c, weatherMessage(12), windTestNow)
	if err != nil || r.buildings != nil || len(r.extra) != 3 {
		t.Fatal(err, r.buildings, r.extra)
	}
}

func TestCfdLoadConfig(t *testing.T) {
	if c, err := parseCfdLoadConfig(map[string]any{}); err != nil || c.On {
		t.Fatal(err, c)
	}
	settings := map[string]any{"cfdLoads": true, "cfdLoadLon": -0.4185, "cfdLoadLat": 39.4268, "cfdLoadBearing": 30.0,
		"cfdLoadGust": 1.5, "cfdLoadInternal": -0.3, "cfdLoadElements": "walls"}
	c, err := parseCfdLoadConfig(settings)
	if err != nil {
		t.Fatal(err)
	}
	o, err := c.options(map[string]any{"windLoad": map[string]any{"speed": 20.0, "direction": 250.0, "gust": 1.2}})
	if err != nil || o.Wind.Speed != 20 || o.Wind.Gust != 1.2 || o.Wind.Internal != -0.3 || o.Bearing != 30 || o.Lat != 39.4268 ||
		o.Elements != "walls" || o.Key != "" {
		t.Fatalf("%v %+v", err, o)
	}
	for _, payload := range []map[string]any{{}, {"windLoad": map[string]any{"speed": 20.0}},
		{"windLoad": map[string]any{"speed": 20.0, "direction": 1.0, "height": 3.0}}} {
		if _, err := c.options(payload); err == nil {
			t.Errorf("%v: no error", payload)
		}
	}
	settings["cfdLoadElements"] = `{"z": [7, 9]}`
	if c, err := parseCfdLoadConfig(settings); err != nil || c.Elements == "" {
		t.Fatal(err)
	} else if e, _ := c.elements(); e.(map[string]any)["z"] == nil {
		t.Fatal(e)
	}
	for k, v := range map[string]any{"cfdLoadLon": 0.0, "cfdLoadGust": 9.0, "cfdLoadInternal": 3.0, "cfdLoadKey": "abc", "cfdLoadElements": "[1,"} {
		bad := map[string]any{}
		for kk, vv := range settings {
			bad[kk] = vv
		}
		bad[k] = v
		if k == "cfdLoadLon" {
			bad["cfdLoadLat"] = 0.0
		}
		if _, err := parseCfdLoadConfig(bad); err == nil {
			t.Errorf("%s %v: no error", k, v)
		}
	}
}

// The transient method: the library takes the job, with its pressures, and what it does not do is said
func TestCfdJobLES(t *testing.T) {
	base := func(more map[string]any) map[string]any {
		s := map[string]any{"cfdSource": "geojson", "cfdGeojson": cfdTestGeojson, "cfdHours": 4.0, "cfdRadius": 100.0, "cfdDirections": 4.0,
			"cfdMethod": "les", "cfdInletTurbulence": "0.2, 0.15, 0.12"}
		for k, v := range more {
			s[k] = v
		}
		return s
	}
	model, _, warnings, err := cfdJobFor(t, base(nil), weatherMessage(12))
	if err != nil || len(warnings) != 1 || !strings.Contains(warnings[0], "4 of 4") {
		t.Fatal(err, warnings)
	}
	data, _ := json.Marshal(model)
	var m cfd.Model
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	m.Cases.Defaults()
	if err := m.Check(); err != nil {
		t.Fatal(err)
	}
	cases := model["cases"].(map[string]any)
	if cases["method"] != "les" || cases["inletTurbulence"].([]float64)[1] != 0.15 || cases["pressures"] == nil {
		t.Fatalf("%v", cases)
	}
	// a message may ask for the other method, without the turbulence of the settings
	payload := weatherMessage(12)
	payload["cfd"] = map[string]any{"method": "steady"}
	if model, _, _, err = cfdJobFor(t, base(nil), payload); err != nil {
		t.Fatal(err)
	}
	cases = model["cases"].(map[string]any)
	if cases["method"] != nil || cases["inletTurbulence"] != nil || cases["pressures"] == nil {
		t.Fatalf("%v", cases)
	}
	for name, c := range map[string]struct{ settings, payload map[string]any }{
		"only another":      {map[string]any{"cfdOnly": "45"}, nil},
		"only a text":       {map[string]any{"cfdOnly": "north"}, nil},
		"only a number":     {nil, map[string]any{"only": 90.0}},
		"two numbers":       {map[string]any{"cfdInletTurbulence": "0.2, 0.1"}, nil},
		"too much":          {map[string]any{"cfdInletTurbulence": "20, 15, 12"}, nil},
		"unknown method":    {map[string]any{"cfdMethod": "des"}, nil},
		"steady turbulence": {map[string]any{"cfdMethod": "steady"}, map[string]any{"inletTurbulence": []any{0.2, 0.1, 0.1}}},
		"bad turbulence":    {nil, map[string]any{"inletTurbulence": "0.2"}},
	} {
		payload := weatherMessage(12)
		if c.payload != nil {
			payload["cfd"] = c.payload
		}
		if _, _, _, err := cfdJobFor(t, base(c.settings), payload); err == nil {
			t.Errorf("%s: taken", name)
		}
	}
}

// Only some directions: the winds must blow from them, or between two of them
func TestCfdOnly(t *testing.T) {
	settings := map[string]any{"cfdSource": "geojson", "cfdGeojson": cfdTestGeojson, "cfdRadius": 100.0, "cfdDirections": 12.0, "cfdMethod": "les", "cfdOnly": "270, 300"}
	job := func(direction float64, more map[string]any) (map[string]any, error) {
		payload := weatherMessage(12)
		c := map[string]any{"times": []any{map[string]any{"time": "2026-12-31T12:00:00Z", "speed": 25.0, "direction": direction}}}
		for k, v := range more {
			c[k] = v
		}
		payload["cfd"] = c
		model, _, _, err := cfdJobFor(t, settings, payload)
		return model, err
	}
	model, err := job(285, nil)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(model)
	var m cfd.Model
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	m.Cases.Defaults()
	if err := m.Check(); err != nil || len(m.Only) != 2 {
		t.Fatal(err, m.Only)
	}
	if _, err := job(200, nil); err == nil || !strings.Contains(err.Error(), "needs the cases of 180°, 210°") {
		t.Fatal(err)
	}
	if model, err = job(200, map[string]any{"only": []any{}}); err != nil || model["only"] != nil {
		t.Fatal(err, model["only"])
	}
	if model, err = job(90, map[string]any{"only": []any{90.0}}); err != nil || model["only"].([]float64)[0] != 90 {
		t.Fatal(err)
	}
}

func TestCfdLoadPeak(t *testing.T) {
	c, err := parseCfdLoadConfig(map[string]any{"cfdLoads": true, "cfdLoadLon": -0.4, "cfdLoadLat": 39.4, "cfdLoadGust": 1.5})
	if err != nil {
		t.Fatal(err)
	}
	o, err := c.options(map[string]any{"windLoad": map[string]any{"speed": 20.0, "direction": 270.0, "peak": "suction"}})
	if err != nil || o.Wind.Peak != "suction" || o.Wind.Gust != 1 {
		t.Fatalf("%v %+v", err, o)
	}
	if _, err := c.options(map[string]any{"windLoad": map[string]any{"speed": 20.0, "direction": 270.0, "peak": "max"}}); err == nil {
		t.Fatal("max")
	}
}

// The evolution of the pressures: what the message asks, and the parametric job of its instants
func TestCfdEvolution(t *testing.T) {
	c, err := parseCfdLoadConfig(map[string]any{"cfdLoads": true, "cfdLoadLon": -0.4, "cfdLoadLat": 39.4, "cfdLoadGust": 1.5})
	if err != nil {
		t.Fatal(err)
	}
	ask := func(v any) map[string]any {
		return map[string]any{"windLoad": map[string]any{"speed": 20.0, "direction": 270.0, "evolution": v}}
	}
	if o, err := c.options(ask(true)); err != nil || o.Wind.Gust != 1 {
		t.Fatal(o, err)
	}
	if o, err := c.options(ask(false)); err != nil || o.Wind.Gust != 1.5 {
		t.Fatal(o, err)
	}
	e, err := cfdEvolution(ask(map[string]any{"seconds": 5.0, "frames": 20.0, "from": 0.0}))
	if err != nil || e.Seconds != 5 || e.Frames != 20 || e.From == nil || *e.From != 0 {
		t.Fatal(e, err)
	}
	if e, err := cfdEvolution(ask(false)); e != nil || err != nil {
		t.Fatal(e, err)
	}
	for _, v := range []any{"yes", map[string]any{"frames": 2.5}, map[string]any{"frames": 1000.0}, map[string]any{"seconds": -1.0}, map[string]any{"to": 1.0}} {
		if _, err := cfdEvolution(ask(v)); err == nil {
			t.Errorf("%v", v)
		}
	}

	bare := map[string]any{"problem": "structural", "elemType": "SHELL3D", "nodes": []any{[]any{0, 0, 3}, []any{4, 0, 3}, []any{4, 4, 3}, []any{0, 4, 3}},
		"elements": []any{[]any{0, 1, 2}, []any{0, 2, 3}}, "materials": map[string]any{"m": map[string]any{"E": 3e10, "nu": 0.2, "rho": 2500}},
		"sections": map[string]any{"s": map[string]any{"t": 0.2}}, "properties": []any{map[string]any{"elements": "all", "material": "m", "section": "s"}},
		"supports": []any{map[string]any{"nodes": map[string]any{"x": 0}, "fix": "fixed"}}, "loads": []any{map[string]any{"nodes": 1, "fz": -100}}}
	r := &cfd.EvolutionResult{From: 3, Of: 90}
	for k := range 3 {
		p := float64(-100 * (k + 1))
		r.Instants = append(r.Instants, cfd.Instant{Time: float64(k) / 2, LoadResult: &cfd.LoadResult{Faces: 2, Loaded: 2, MinPressure: p, MaxPressure: p + 50,
			Force: [3]float64{0, 0, -16 * p}, Loads: []map[string]any{{"elements": []int{0}, "p": p}, {"elements": []int{1}, "p": p}}}})
	}
	out, err := evolutionPayload(map[string]any{"model": bare, "windLoad": 1, "kind": "viewer", "viewer": map[string]any{"scale": 1.0}}, bare, r)
	if err != nil {
		t.Fatal(err)
	}
	// as it goes to admin_api, and as fem_runner reads it
	plain, err := jsonPayload(out)
	if err != nil {
		t.Fatal(err)
	}
	cfg := femRunnerConfig{Kind: "viewer", Slide: "loads"}
	body, err := cfg.femJobBody(plain, "1", "n")
	if err != nil || body["kind"] != "parametric" || body["slide"] != "loads" || body["model"] != nil || body["viewer"] == nil {
		t.Fatal(body, err)
	}
	x, err := fem.ExportParametric(context.Background(), body["study"], body["points"], fem.Options{}, map[string]any{})
	if err != nil || len(x.Points) != 3 || x.Points[2].Step == nil || x.Results.Metadata.Sequences[0].Play != "t" {
		t.Fatal(x, err)
	}
	found := false
	for _, m := range x.Results.MeshResults {
		_, ok := m.ResultFields["Load_Pressure"]
		found = found || ok
	}
	if !found || len(bare["loads"].([]any)) != 1 {
		t.Fatal("no Load_Pressure, or the model of the message changed")
	}
	s := evolutionSummary(fl.CfdLoadOptions{Wind: cfd.Wind{Speed: 20}}, &fl.CfdEvolutionResult{EvolutionResult: r})
	if s["minPressure"] != -300.0 || s["maxPressure"] != -50.0 || s["evolution"].(map[string]any)["greatestForceAt"] != 1.0 {
		t.Fatal(s)
	}
}
