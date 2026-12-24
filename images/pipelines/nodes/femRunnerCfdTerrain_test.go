package nodes

import (
	"encoding/json"
	"math"
	"testing"

	"github.com/osi4iot/fem_go_lib/cfd"

	"pipelines/geo"
)

func TestParseCfdScenes(t *testing.T) {
	// the list, as JSON text or as a list
	scenes, err := parseCfdScenes(`[{"slide": "warehouse", "lon": -0.39, "lat": 39.47, "bearing": 30},
		{"slide": "tanks", "lon": -0.391, "lat": 39.471, "z": 52.5}]`)
	if err != nil || len(scenes) != 2 || scenes[0].Bearing != 30 || scenes[0].Z != nil || *scenes[1].Z != 52.5 {
		t.Fatalf("%v %+v", err, scenes)
	}
	if scenes, err = parseCfdScenes([]any{map[string]any{"slide": "a", "lon": 1.0, "lat": 2.0}}); err != nil || len(scenes) != 1 {
		t.Fatalf("%v %+v", err, scenes)
	}
	for _, bad := range []any{`{"slide": "a"}`, `[{"lon": 1, "lat": 2}]`, `[{"slide": "a", "lon": 1, "lat": 2, "x": 3}]`,
		`[{"slide": "a", "lon": 1, "lat": 2, "z": "high"}]`, `[x`} {
		if _, err := parseCfdScenes(bad); err == nil {
			t.Errorf("%v: not refused", bad)
		}
	}
	// the source scene without the list: the scene of cfdSceneSlide; the list with the source osm
	c, err := parseCfdConfig(map[string]any{"cfdSource": "scene", "cfdSceneLon": -0.39, "cfdSceneLat": 39.47, "cfdSceneBearing": 10.0})
	if err != nil || len(c.Scenes) != 1 || c.Scenes[0].Lon != -0.39 || c.Scenes[0].Bearing != 10 {
		t.Fatalf("%v %+v", err, c.Scenes)
	}
	if c, err = parseCfdConfig(map[string]any{"cfdScenes": `[{"slide": "a", "lon": -0.39, "lat": 39.47}]`}); err != nil || len(c.Scenes) != 1 {
		t.Fatalf("%v %+v", err, c.Scenes)
	}
	if _, err := parseCfdConfig(map[string]any{"cfdScenes": `[{"slide": "a", "lon": -0.39, "lat": 99}]`}); err == nil {
		t.Fatal("a scene out of the map")
	}
	if _, err := parseCfdConfig(map[string]any{"cfdTerrainSet": "a b"}); err == nil {
		t.Fatal("a terrain set of a wrong name")
	}
}

// cfdTestSlope is a terrain that rises 5 m every 100 m to the east, 100 m at the centre (-0.39, 39.47), a hole in it
func cfdTestSlope() *floodTerrain {
	lon, lat := -0.39, 39.47
	g := geo.Grid{CRS: geo.UTMCRS(lon, lat), Dx: 10, Dy: 10, Nx: 81, Ny: 81}
	x, y := geo.ToUTM(lon, lat, 30, false)
	g.Origin = [2]float64{x - 400, y - 400}
	z := make([]float32, g.Cells())
	for j := range g.Ny {
		for i := range g.Nx {
			z[j*g.Nx+i] = float32(100 + 0.05*(float64(i)*10-400))
		}
	}
	z[60*81+20] = float32(math.NaN())
	return &floodTerrain{Manifest: &geo.Manifest{Grid: g}, Elevation: z}
}

// The buildings of a GeoJSON and two scenes over a slope: the buildings and the objects stand on it, a scene with its
// elevation keeps it, the ground object of a scene is laid on the terrain
func TestCfdTerrainJob(t *testing.T) {
	c, err := parseCfdConfig(map[string]any{"cfdSource": "geojson", "cfdGeojson": cfdTestGeojson, "cfdRadius": 60.0,
		"cfdResolution": 4.0, "cfdDirections": 4.0, "cfdTerrainSet": "terrain", "cfdLon": -0.39, "cfdLat": 39.47})
	if err != nil {
		t.Fatal(err)
	}
	payload := map[string]any{"cfd": map[string]any{"times": []any{map[string]any{"time": "2026-12-24T10:00:00Z", "speed": 5.0, "direction": 270.0}}}}
	r, err := readCfdRequest(c, payload, windTestNow)
	if err != nil {
		t.Fatal(err)
	}
	r.terrain = cfdTestSlope()
	zone, south := utmOf(c.Lon, c.Lat)
	toUTM := func(lon, lat float64) (float64, float64) { return lonLatToUTM(lon, lat, zone, south) }
	cx, cy := toUTM(c.Lon, c.Lat)
	// a tank of 6 m 40 m east of the centre, on the terrain, and its platform 2 m high under the ground of the scene
	tank := sceneObject{Name: "Tank", Points: [][3]float64{{-3, -3, 0}, {3, -3, 0}, {0, 3, 0}, {0, 0, 6}}, Triangles: [][3]int{{0, 2, 1}, {0, 1, 3}, {1, 2, 3}, {2, 0, 3}}}
	pad := sceneObject{Name: "Pad", Extras: map[string]any{"cfd": "ground"}, Points: [][3]float64{{-20, -20, 2}, {20, -20, 2}, {20, 20, 2}, {-20, 20, 2}},
		Triangles: [][3]int{{0, 1, 2}, {0, 2, 3}}}
	lon, lat := geo.FromUTM(cx+40, cy, zone, south)
	surfaces, grounds, left := sceneSurfaces([]sceneObject{tank, pad}, cfdScene{Lon: lon, Lat: lat}, toUTM)
	if len(surfaces) != 1 || len(grounds) != 1 || left != 0 {
		t.Fatalf("%d %d %d", len(surfaces), len(grounds), left)
	}
	// a mast at a given elevation, 40 m west
	z := 150.0
	lon, lat = geo.FromUTM(cx-40, cy, zone, south)
	mast, _, _ := sceneSurfaces([]sceneObject{tank}, cfdScene{Lon: lon, Lat: lat, Z: &z}, toUTM)
	r.surfaces, r.grounds = append(surfaces, mast...), grounds
	model, _, _, err := r.cfdJob()
	if err != nil {
		t.Fatal(err)
	}
	cases := model["cases"].(map[string]any)
	tm := cases["terrain"].(map[string]any)
	tz := tm["z"].([]float64)
	tx0, ty0, tdx, tnx := tm["x0"].(float64), tm["y0"].(float64), tm["dx"].(float64), tm["nx"].(int)
	ground := func(x, y float64) float64 {
		return tz[int(math.Round((y-ty0)/tdx))*tnx+int(math.Round((x-tx0)/tdx))]
	}
	// the slope, the hole filled; the pad laid at the terrain of its origin (102 m) plus 2 m
	if !(math.Abs(ground(cx, cy)-100) < 0.6) || !(math.Abs(ground(cx+200, cy)-110) < 0.6) || math.Abs(ground(cx+40, cy)-104) > 0.01 {
		t.Fatalf("the terrain: %.2f at the centre, %.2f 200 m east, %.2f on the pad", ground(cx, cy), ground(cx+200, cy), ground(cx+40, cy))
	}
	// the buildings on the lowest ground under them
	for _, b := range cases["buildings"].([]map[string]any) {
		base := b["base"].(float64)
		if !(base > 95 && base < 105) {
			t.Fatalf("%v: base %.2f", b["name"], base)
		}
	}
	// the tank on the pad (its lowest point there, 104 m), the mast at 150 m
	ss := cases["surfaces"].([]map[string]any)
	tankZ, mastZ := ss[0]["points"].([][3]float64)[0][2], ss[1]["points"].([][3]float64)[0][2]
	if math.Abs(tankZ-104) > 0.01 || mastZ != 150 {
		t.Fatalf("the tank at %.2f, the mast at %.2f", tankZ, mastZ)
	}
	if r.surfaces[0].Points[0][2] != 0 {
		t.Fatal("the job changed the surfaces of the request")
	}
	// fem_go_lib takes it
	data, _ := json.Marshal(model)
	var m cfd.Model
	if err := json.Unmarshal(data, &m); err != nil {
		t.Fatal(err)
	}
	m.Cases.Defaults()
	if err := m.Check(); err != nil {
		t.Fatal(err)
	}
	// without the terrain set nor ground objects: flat, without bases
	r.terrain, r.grounds = nil, nil
	if model, _, _, err = r.cfdJob(); err != nil || model["cases"].(map[string]any)["terrain"] != nil {
		t.Fatal(err)
	}
}
