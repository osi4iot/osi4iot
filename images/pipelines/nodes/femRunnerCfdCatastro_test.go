package nodes

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/osi4iot/fem_go_lib/fem"
	"pipelines/geo"
)

// a part of the Catastro as it answers it: rings of lat lon
func catastroMember(id, floors, outer string, holes ...string) string {
	inner := ""
	for _, h := range holes {
		inner += `<gml:interior><gml:LinearRing><gml:posList>` + h + `</gml:posList></gml:LinearRing></gml:interior>`
	}
	return `<gml:featureMember><bu-ext2d:BuildingPart gml:id="ES.SDGC.BU.` + id + `">
	 <bu-core2d:inspireId><base:Identifier><base:localId>` + id + `</base:localId><base:namespace>ES.SDGC.BU</base:namespace></base:Identifier></bu-core2d:inspireId>
	 <bu-ext2d:geometry><bu-core2d:BuildingGeometry><bu-core2d:geometry><gml:Surface><gml:patches><gml:PolygonPatch><gml:exterior><gml:LinearRing>
	 <gml:posList srsDimension="2" count="5"> ` + outer + `</gml:posList></gml:LinearRing></gml:exterior>` + inner + `</gml:PolygonPatch></gml:patches></gml:Surface></bu-core2d:geometry></bu-core2d:BuildingGeometry></bu-ext2d:geometry>
	 <bu-ext2d:numberOfFloorsAboveGround>` + floors + `</bu-ext2d:numberOfFloorsAboveGround></bu-ext2d:BuildingPart></gml:featureMember>`
}

func catastroAnswer(members ...string) string {
	return `<?xml version="1.0" encoding="ISO-8859-1"?>` + "\n<!--Edificios, a\xf1o-->" + `<gml:FeatureCollection xmlns:gml="g" xmlns:base="b" xmlns:bu-core2d="c" xmlns:bu-ext2d="e">` +
		strings.Join(members, "") + `</gml:FeatureCollection>`
}

func catastroUse(id, use string) string {
	return `<gml:featureMember><bu-ext2d:Building><bu-core2d:inspireId><base:Identifier><base:localId>` + id + `</base:localId></base:Identifier></bu-core2d:inspireId>
	 <bu-ext2d:currentUse>` + use + `</bu-ext2d:currentUse></bu-ext2d:Building></gml:featureMember>`
}

const catastroNone = `<?xml version='1.0' encoding="ISO-8859-1"?><ExceptionReport xmlns="http://www.opengis.net/ows/1.1"><Exception exceptionCode="OperationProcessingFailed"><ExceptionText><![CDATA[No records founded for BBOX and SRS provided]]></ExceptionText></Exception></ExceptionReport>`

func square(x0, y0, x1, y1 float64) [][2]float64 {
	return [][2]float64{{x0, y0}, {x1, y0}, {x1, y1}, {x0, y1}}
}

func TestCatastroHeights(t *testing.T) {
	parts, _, err := readCatastro([]byte(catastroAnswer(
		// west half of the first building: 5 floors; east half: a yard (0) with a hole that nothing covers
		catastroMember("AAA_part1", "5", "40 -3 40 -2.9995 40.001 -2.9995 40.001 -3 40 -3"),
		catastroMember("AAA_part2", "0", "40 -2.9995 40 -2.999 40.001 -2.999 40.001 -2.9995 40 -2.9995"),
		// the second: 2 floors with a hole where there is one of 4
		catastroMember("BBB_part1", "2", "40 -2.99 40 -2.989 40.001 -2.989 40.001 -2.99 40 -2.99", "40.00025 -2.98975 40.00025 -2.98925 40.00075 -2.98925 40.00075 -2.98975 40.00025 -2.98975"),
		catastroMember("BBB_part2", "4", "40.00025 -2.98975 40.00025 -2.98925 40.00075 -2.98925 40.00075 -2.98975 40.00025 -2.98975"),
		catastroMember("CCC_part1", "1", "40 -2.98 40 -2.979 40.001 -2.979 40.001 -2.98 40 -2.98"),
		// a corner of the fourth, too little of it
		catastroMember("DDD_part1", "9", "40 -2.97 40 -2.9698 40.0002 -2.9698 40.0002 -2.97 40 -2.97"))))
	if err != nil || len(parts) != 6 || len(parts[2].Rings) != 2 {
		t.Fatalf("%v %+v", err, parts)
	}
	_, uses, err := readCatastro([]byte(catastroAnswer(catastroUse("CCC", "3_industrial"))))
	if err != nil || uses["CCC"] != "3_industrial" {
		t.Fatalf("%v %v", err, uses)
	}
	parts[4].Use = uses["CCC"]
	buildings := []cfdBuilding{{Name: "a", Footprint: square(-3, 40, -2.999, 40.001)}, {Name: "b", Footprint: square(-2.99, 40, -2.989, 40.001)},
		{Name: "c", Footprint: square(-2.98, 40, -2.979, 40.001)}, {Name: "d", Footprint: square(-2.97, 40, -2.969, 40.001)}, {Name: "e", Footprint: square(-2.9, 40, -2.899, 40.001)}}
	h := heightsFrom(buildings, parts)
	of := func(k int) float64 { return h[catastroKey(buildings[k])] }
	if len(h) != 3 || of(0) != 15 || math.Abs(of(1)-7.5) > 0.01 || of(2) != cfdHallHeight {
		t.Fatalf("%v", h)
	}
	if p, u, err := readCatastro([]byte(catastroNone)); err != nil || p != nil || u != nil {
		t.Fatalf("nothing there: %v %v %v", p, u, err)
	}
	for _, bad := range []string{"<html><body>busy</body></html>", "", strings.Replace(catastroNone, "No records founded", "Too many", 1)} {
		if _, _, err := readCatastro([]byte(bad)); err == nil {
			t.Errorf("%.40q: not refused", bad)
		}
	}
}

func TestCatastroTiles(t *testing.T) {
	tiles, left := catastroTiles(-3, 40, 250)
	if left != 0 || len(tiles) != 9 || !(tiles[0][0] < 40 && tiles[0][2] > 40 && tiles[0][1] < -3 && tiles[0][3] > -3) {
		t.Fatalf("%d left, %d tiles: %v", left, len(tiles), tiles)
	}
	if tiles, left = catastroTiles(-3, 40, 2000); len(tiles) != catastroMaxTiles || left == 0 {
		t.Fatalf("%d tiles, %d left", len(tiles), left)
	}
}

// The buildings that OpenStreetMap lacks come from the Catastro; those it has, the yards, the far and the tiny ones do not
func TestCatastroMissing(t *testing.T) {
	part := func(id string, floors int, x0, y0, x1, y1 float64) catastroPart {
		return catastroPart{Id: id, Building: id, Floors: floors, Rings: [][][2]float64{square(x0, y0, x1, y1)}}
	}
	// two buildings of the same name, with other heights
	osm := []cfdBuilding{{Name: "Nave", Height: 9, Footprint: square(-3, 40, -2.9998, 40.0002)}, {Name: "Nave", Height: 9, Footprint: square(-2.9996, 40, -2.9994, 40.0002)}}
	parts := []catastroPart{part("has", 2, -3, 40, -2.9998, 40.0002), part("has2", 5, -2.9996, 40, -2.9994, 40.0002),
		part("mostly", 3, -3, 40, -2.99972, 40.0002), part("new", 4, -3.0003, 40, -2.99998, 40.0002), part("yard", 0, -3.001, 40, -3.0008, 40.0002),
		part("tiny", 1, -3.001, 40, -3.00098, 40.00002), part("far", 3, -3.01, 40, -3.0098, 40.0002)}
	kept := catastroKept{Heights: heightsFrom(osm, parts[:2]), Missing: missingFrom(-3, 40, 300, osm, parts)}
	out := kept.apply(osm)
	if len(out) != 3 || out[0].Height != 6 || out[1].Height != 15 || out[2].Name != "new" || out[2].Height != 12 || out[2].From != heightCatastroBuilding {
		t.Fatalf("%+v", out)
	}
	if osm[0].Height != 9 {
		t.Fatal("the buildings kept in memory changed")
	}
	// OpenStreetMap has it since then
	if out = kept.apply(append(osm, cfdBuilding{Name: "drawn", Height: 9, Footprint: square(-3.0003, 40, -3, 40.0002)})); len(out) != 3 {
		t.Fatalf("%+v", out)
	}
	if n := countHeights([]string{heightCatastroBuilding, heightCatastro, heightAssumed}); n.Added != 1 || n.Catastro != 1 || n.Assumed != 1 {
		t.Fatalf("%+v", n)
	}
}

// a request that fails is asked again; one that always fails is an error of all, not heights left out
func TestFetchCatastro(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		if r.FormValue("typeNames") == "BU.BUILDING" {
			fmt.Fprint(w, catastroAnswer(catastroUse("CCC", "2_agriculture")))
			return
		}
		fmt.Fprint(w, catastroAnswer(catastroMember("CCC_part1", "1", "40 -3 40 -2.999 40.001 -2.999 40.001 -3 40 -3")))
	}))
	defer s.Close()
	parts, err := fetchCatastro(context.Background(), s.Client(), s.URL, [][4]float64{{39.9, -3.1, 40.1, -2.9}, {39.9, -2.9, 40.1, -2.7}}, time.Millisecond)
	if err != nil || len(parts) != 1 || parts[0].height() != cfdHallHeight {
		t.Fatalf("%v %+v", err, parts)
	}
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
	defer down.Close()
	if _, err := fetchCatastro(context.Background(), down.Client(), down.URL, make([][4]float64, 9), time.Millisecond); err == nil || !strings.Contains(err.Error(), "503") {
		t.Fatalf("%v", err)
	}
}

// The model drawn is a scene that the platform reads, with the measures of the job: the warehouse at its place, 12 m high
func TestCfdModelGlb(t *testing.T) {
	settings := map[string]any{"cfdSource": "geojson", "cfdGeojson": cfdTestGeojson, "cfdRadius": 100.0, "cfdResolution": 4.0,
		"cfdModelSlide": "model"}
	c, err := parseCfdConfig(settings)
	if err != nil {
		t.Fatal(err)
	}
	r, err := readCfdRequest(c, map[string]any{"lon": -0.39, "lat": 39.47, "cfd": map[string]any{"draw": true,
		"times": []any{map[string]any{"time": "2026-12-30T12:00:00Z", "speed": 9.0, "direction": 262.0}}}}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	model, _, _, err := r.cfdJob()
	if err != nil {
		t.Fatal(err)
	}
	if n := countHeights(r.from); n.Total != 2 || n.Height != 1 || n.Levels != 1 || n.Assumed != 0 {
		t.Fatalf("%+v", n)
	}
	glb, domain, err := cfdModelGlb(model, r.from, r.analysed, r.strongestFrom())
	if err != nil {
		t.Fatal(err)
	}
	// it is left in the slide, and the open viewers are told
	fm := &sceneManager{}
	n := &FemRunnerNode{BaseNode: BaseNode{Fm: fm, Pipeline: scenePipeline{}}}
	if _, err := n.drawCfdModel(context.Background(), "model", model, r); err != nil {
		t.Fatal(err)
	}
	notice := fmt.Sprintf(`"newSlideModel":{"scene":true,"slide":"model","version":"%s"}`, glbVersion(glb))
	if len(fm.saved) != 1 || len(fm.published) != 1 || !strings.HasPrefix(fm.published[0], "dtm2sim.") || !strings.Contains(fm.published[0], notice) {
		t.Fatalf("saved %d, published %v", len(fm.saved), fm.published)
	}
	meshes, err := fem.ReadSceneMeshes(glb)
	if err != nil || len(meshes) != 8 {
		t.Fatalf("%v, %d objects", err, len(meshes))
	}
	found, collections := false, map[string]int{}
	for _, m := range meshes {
		collections[fmt.Sprint(m.Extras["collectionName"])]++
		if !strings.Contains(m.Name, "Nave") {
			continue
		}
		found = true
		lo, hi := math.Inf(1), math.Inf(-1)
		for _, p := range m.Points {
			lo, hi = math.Min(lo, p[2]), math.Max(hi, p[2])
		}
		// 1 m into the ground, as it is meshed
		if math.Abs(hi-12) > 1e-3 || math.Abs(lo+1) > 1e-3 || m.Extras["heightFrom"] != "height" {
			t.Fatalf("from %g to %g, %v", lo, hi, m.Extras)
		}
	}
	if !found {
		t.Fatal("there is no warehouse")
	}
	// the warehouse is at the centre: it is the one analysed
	if len(collections) != 4 || collections[cfdDomainGroup] != 5 || collections["Analysed"] != 1 || collections["Height from its floors in the map"] != 1 || collections["Ground"] != 1 {
		t.Fatalf("%v", collections)
	}
	// the domain of the direction calculated next to the wind: from the west, the inlet at that side of the others
	if domain.Direction != 270 || domain.Height < 6*12 || domain.Length < domain.Width {
		t.Fatalf("%+v", domain)
	}
	inlet := math.Inf(-1)
	for _, m := range meshes {
		if strings.HasPrefix(m.Name, "Inlet, wind from 270") && m.Extras["backdrop"] == "true" {
			for _, p := range m.Points {
				inlet = math.Max(inlet, p[0])
			}
		}
	}
	if !(inlet < -99) || math.IsInf(inlet, 0) {
		t.Fatalf("the inlet at %g", inlet)
	}
	if got := (heightCounts{domain: domain}).payload()["domain"].(map[string]any); got["direction"] != 270.0 {
		t.Fatalf("%v", got)
	}
	if meshes[0].Name != "ANALYSED Nave (12 m)" {
		t.Fatalf("%q", meshes[0].Name)
	}
	if a := r.analysedOf(model); len(a) != 1 || a[0] != (cfdAnalysed{"Nave", 12, "height"}) {
		t.Fatalf("%+v", a)
	}
	for name, change := range map[string]func(map[string]any) map[string]any{
		"a frame": func(s map[string]any) map[string]any { s["cfdModelSlide"] = "a:b"; return s },
		"its own scene": func(s map[string]any) map[string]any {
			s["cfdScenes"] = `[{"slide": "model", "lon": 1, "lat": 1}]`
			return s
		},
	} {
		s := map[string]any{}
		for k, v := range settings {
			s[k] = v
		}
		if _, err := parseCfdConfig(change(s)); err == nil {
			t.Errorf("%s: not refused", name)
		}
	}
	c.ModelSlide = ""
	if _, err := readCfdRequest(c, map[string]any{"lon": -0.39, "lat": 39.47, "cfd": map[string]any{"draw": true}}, time.Now()); err == nil {
		t.Error("draw without a slide: not refused")
	}
}

// The real service, by hand: CATASTRO=1 go test ./nodes -run CatastroLive -v
func TestCatastroLive(t *testing.T) {
	if os.Getenv("CATASTRO") == "" {
		t.Skip("CATASTRO is not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	client := &http.Client{Timeout: 15 * time.Second}
	lon, lat, radius := -0.41725, 39.43235, 250.0
	data, err := fetchOverpass(ctx, client, overpassURLs, nil, overpassQuery(lon, lat, radius))
	if err != nil {
		t.Fatal(err)
	}
	buildings, err := readOsmBuildings(data)
	if err != nil {
		t.Fatal(err)
	}
	tiles, left := catastroTiles(lon, lat, radius)
	start := time.Now()
	parts, err := fetchCatastro(ctx, client, catastroURL, tiles, 3*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	kept := catastroKept{Heights: heightsFrom(buildings, parts), Missing: missingFrom(lon, lat, radius, buildings, parts)}
	h := kept.Heights
	hist := map[int]int{}
	for _, v := range h {
		hist[int(v/3)*3]++
	}
	t.Logf("%d buildings, %d tiles (%d left), %d parts in %s: %d heights, by 3 m %v; %d buildings that OpenStreetMap lacks", len(buildings), len(tiles), left, len(parts), time.Since(start).Round(time.Second), len(h), hist, len(kept.Missing))
	// CATASTRO_GLB: a file for the model of this place, to look at it
	file := os.Getenv("CATASTRO_GLB")
	if file == "" {
		return
	}
	buildings = kept.apply(buildings)
	c, err := parseCfdConfig(map[string]any{"cfdLon": lon, "cfdLat": lat, "cfdRadius": 150.0, "cfdResolution": 3.0})
	if err != nil {
		t.Fatal(err)
	}
	r := &cfdRequest{c: c, now: time.Now(), osm: true, buildings: buildings, terrain: waves(lon, lat), times: []cfdWindTime{{At: time.Now(), Speed: 1, Direction: 270}}}
	model, _, _, err := r.cfdJob()
	if err != nil {
		t.Fatal(err)
	}
	glb, domain, err := cfdModelGlb(model, r.from, r.analysed, r.strongestFrom())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, glb, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Logf("%d kB, %+v, the domain %+v", len(glb)>>10, countHeights(r.from), *domain)
}

// waves is a gentle relief of 6 m around a place, 2 km wide
func waves(lon, lat float64) *floodTerrain {
	g := geo.Grid{CRS: geo.UTMCRS(lon, lat), Dx: 10, Dy: 10, Nx: 201, Ny: 201}
	x, y := geo.ToUTM(lon, lat, 30, false)
	g.Origin = [2]float64{x - 1000, y - 1000}
	z := make([]float32, g.Cells())
	for j := range g.Ny {
		for i := range g.Nx {
			z[j*g.Nx+i] = float32(20 + 3*math.Sin(float64(i)/12) + 3*math.Cos(float64(j)/15))
		}
	}
	return &floodTerrain{Manifest: &geo.Manifest{Grid: g}, Elevation: z}
}
