package nodes

import (
	"encoding/json"
	"math"
	"testing"

	"github.com/osi4iot/fem_go_lib/cfd"
)

func TestRoofOf(t *testing.T) {
	if roofOf(map[string]any{}) != nil || roofOf(map[string]any{"roof:shape": "flat"}) != nil || roofOf(map[string]any{"roof:shape": "spiral"}) != nil {
		t.Fatal("flat roofs")
	}
	r := roofOf(map[string]any{"roof:shape": "Half-Hipped", "roof:height": "3,5 m", "roof:direction": "SW", "roof:orientation": "across"})
	if r == nil || r.Shape != "hipped" || r.Height != 3.5 || *r.Direction != 225 || !r.Across {
		t.Fatalf("%+v", r)
	}
	if r = roofOf(map[string]any{"roof:shape": "gabled", "roof:levels": "1"}); r.Height != 3 {
		t.Fatalf("%+v", r)
	}
	// 20 × 10 m: half a width of 5 m
	fp := [][]float64{{0, 0}, {20, 0}, {20, 10}, {0, 10}}
	same := func(b float64) float64 { return b }
	for _, c := range []struct {
		roof         cfdRoof
		height       float64
		given        bool
		roofH, total float64
	}{
		{cfdRoof{Shape: "gabled"}, 9, false, 5 * math.Tan(math.Pi/6), 9 + 5*math.Tan(math.Pi/6)}, // over the walls, 30°
		{cfdRoof{Shape: "gabled", Angle: 45}, 12, true, 5, 12},                                   // within the height
		{cfdRoof{Shape: "dome"}, 6, false, 5, 11},
		{cfdRoof{Shape: "skillion", Angle: 45}, 6, false, 10, 16},
		{cfdRoof{Shape: "hipped", Height: 20}, 12, true, 11.5, 12}, // no more than the building
	} {
		m, total := c.roof.roofModel(fp, c.height, c.given, same)
		if m == nil || math.Abs(m["height"].(float64)-c.roofH) > 0.01 || math.Abs(total-c.total) > 0.01 {
			t.Errorf("%+v: %v %.2f", c.roof, m, total)
		}
	}
}

// A GeoJSON with roofs: the job carries them, and fem_go_lib takes it; the pressures on an object of a scene
func TestCfdRoofsJob(t *testing.T) {
	geojson := `{"type": "Feature", "properties": {"name": "Barn", "height": 10, "roof:shape": "gabled", "roof:height": 4},
		"geometry": {"type": "Polygon", "coordinates": [[[-0.3902, 39.4699], [-0.3898, 39.4699], [-0.3898, 39.4701], [-0.3902, 39.4701], [-0.3902, 39.4699]]]}}`
	c, err := parseCfdConfig(map[string]any{"cfdSource": "geojson", "cfdGeojson": geojson, "cfdRadius": 60.0, "cfdResolution": 4.0,
		"cfdLon": -0.39, "cfdLat": 39.47, "cfdLoadBuildings": "Barn, Tank"})
	if err != nil {
		t.Fatal(err)
	}
	payload := map[string]any{"cfd": map[string]any{"times": []any{map[string]any{"time": "2026-12-24T10:00:00Z", "speed": 5.0, "direction": 270.0}}}}
	r, err := readCfdRequest(c, payload, windTestNow)
	if err != nil {
		t.Fatal(err)
	}
	zone, south := utmOf(c.Lon, c.Lat)
	toUTM := func(lon, lat float64) (float64, float64) { return lonLatToUTM(lon, lat, zone, south) }
	tank := sceneObject{Name: "Tank", Points: [][3]float64{{-3, -3, 0}, {3, -3, 0}, {0, 3, 0}, {0, 0, 6}}, Triangles: [][3]int{{0, 2, 1}, {0, 1, 3}, {1, 2, 3}, {2, 0, 3}}}
	r.surfaces, _, _ = sceneSurfaces([]sceneObject{tank}, cfdScene{Lon: -0.3895, Lat: 39.4703}, toUTM)
	model, _, _, err := r.cfdJob()
	if err != nil {
		t.Fatal(err)
	}
	cases := model["cases"].(map[string]any)
	b := cases["buildings"].([]map[string]any)[0]
	roof := b["roof"].(map[string]any)
	if b["height"] != 10.0 || roof["shape"] != "gabled" || roof["height"] != 4.0 {
		t.Fatalf("%v", b)
	}
	if names := cases["pressures"].(map[string]any)["buildings"].([]string); len(names) != 2 || names[1] != "Tank" {
		t.Fatalf("%v", names)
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
	// a name that is neither
	r.c.LoadBuildings = []string{"Silo"}
	if _, _, _, err := r.cfdJob(); err == nil {
		t.Fatal("the loads of a building that is not there")
	}
}

func TestSceneNames(t *testing.T) {
	surfaces := []cfdSurface{{Name: "Wall", Slide: "warehouse"}, {Name: "Roof", Slide: "warehouse"}, {Name: "Wall", Slide: "warehouse"}, {Name: "Tank", Slide: "tanks"}}
	got, err := sceneNames([]string{"Barn", "scene:warehouse", "Roof"}, surfaces)
	if err != nil || len(got) != 3 || got[0] != "Barn" || got[1] != "Wall" || got[2] != "Roof" {
		t.Fatalf("%v %v", got, err)
	}
	if _, err := sceneNames([]string{"scene:silos"}, surfaces); err == nil {
		t.Fatal("a scene that is not there")
	}
	c, err := parseCfdLoadConfig(map[string]any{"cfdLoads": true, "cfdLoadLon": -0.39, "cfdLoadLat": 39.47, "cfdLoadScene": "warehouse"})
	if err != nil {
		t.Fatal(err)
	}
	o, err := c.options(map[string]any{"windLoad": map[string]any{"speed": 20.0, "direction": 270.0}})
	if err != nil || o.Scene != "warehouse" {
		t.Fatalf("%v %+v", err, o)
	}
}
