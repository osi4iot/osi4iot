package nodes

// The type cfd_wind of the FEM Runner node (docs/cfd_viento.md): the wind around the buildings of the site with
// OpenFOAM (package cfd of fem_go_lib, in fem_runner), at some heights over a square area, for each
// time of a forecast. The node gathers the buildings, puts them and the area in metres of the UTM zone of its centre
// and sends the job; fem_runner leaves the geo set <set> in the slide, a vector wind_<h>m for each height, that the
// field and vectors layers of the Map panel show; the end message carries the cases and the wind at the probes.
//
// The buildings come from (cfdSource):
//   - geojson: the GeoJSON of the settings (cfdGeojson), or that of payload.cfd.buildings: polygons in longitude and
//     latitude with their height in properties.height (m), or building:levels / levels (3 m each); 9 m if none;
//   - osm: the buildings of OpenStreetMap around the centre (Overpass, way["building"]), their heights as above;
//   - scene: the 3D scenes of some slides (cfdScenes; or the one of cfdSceneSlide), in metres with z up, the (0, 0) of
//     each at its longitude and latitude and its y axis towards its bearing (degrees from the north, clockwise).
//     Objects flatter than 0.3 m (the ground) and those marked fem_role or cfd = ignore are left out; the others should
//     be closed. With the other sources the scenes of cfdScenes are added to their buildings.
//
// The ground is flat, or the terrain of a geo set of the slide (cfdTerrainSet) with the ground objects of the scenes
// over it (femRunnerCfdTerrain.go).
//
// The winds come from the message of a Weather node (wind_10m, as the type wind) or payload.cfd.times: [{time, speed,
// direction}] (m/s at 10 m, the direction it comes from in degrees).
//
// payload.cfd, all optional: {times, probes: [{name, lon, lat}], buildings, hours, directions, heights, roughness,
// groundRoughness, cellSize, set, comfort, method, inletTurbulence, only, draw, mesh}
//
// With cfdCatastro the buildings of OpenStreetMap without a height take that of the Spanish cadastre,
// which also adds the buildings that it lacks (femRunnerCfdCatastro.go); with cfdModelSlide the geometry calculated is left as the 3D model of a slide, and
// payload.cfd.draw = true leaves it without calculating, with the domain of the direction of times (femRunnerCfdModel.go).
// payload.cfd.mesh = true sends a job that only makes the mesh of that direction with OpenFOAM, which takes the place of the
// geometry in the slide when it ends (femRunnerCfdMesh.go).
//
// The method is steady (RANS) or les: transient, some hours for each direction, whose pressures also have
// their rms and peaks (docs/cfd_viento.md §19). Only some directions may be calculated (cfdOnly, payload.cfd.only): the
// others keep their place, and may be calculated later.
//
// payload.cfd.comfort (true, or {criteria, years, roughness, set}) asks for the comfort of the pedestrians instead of
// the winds of a forecast (femRunnerCfdComfort.go): the same cases with the wind climate of the centre (ERA5 through
// Open-Meteo, the hours of each direction and speed over some years), classes of Lawson or NEN 8100 in the geo set
// <cfdComfortSet>.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/osi4iot/fem_go_lib/cfd"

	"pipelines/geo"
)

const (
	// as cfd.MaxDirections, MaxHeights, MaxTimes, MaxBuildings, MaxTriangles, MaxGridCells and geoset.MaxValues of
	// fem_go_lib, checked before the job is sent
	cfdMaxDirections = 36
	cfdMaxHeights    = 8
	cfdMaxTimes      = 500
	cfdMaxBuildings  = 2000
	cfdMaxTriangles  = 1_000_000
	cfdMaxGridCells  = 1_000_000
	cfdMaxCases      = 10_000_000
	cfdMaxValues     = 50_000_000
	cfdMaxProbes     = 100
	// a building without height in its data
	cfdDefaultHeight = 9.0
	cfdLevelHeight   = 3.0

	cfdSourceGeojson = "geojson"
	cfdSourceOsm     = "osm"
	cfdSourceScene   = "scene"

	// how the cases are calculated: steady (RANS, minutes), or transient (LES, some hours for each direction)
	cfdMethodSteady = "steady"
	cfdMethodLES    = "les"
)

type cfdConfig struct {
	Source  string
	Geojson string // the buildings of the settings (geojson)
	// osm: the radius around the centre where the buildings are taken, m
	OsmRadius float64
	// scene: its slide, and where its origin is and where its y axis looks
	SceneSlide                       string
	SceneLon, SceneLat, SceneBearing float64
	// the scenes placed on the map (the one above if none, with the source scene)
	Scenes []cfdScene
	// the geo set of the slide with the elevation of the ground, and its variable (none: a flat ground)
	TerrainSet, TerrainVariable string
	// the area of the results: its centre (0, 0: that of the Weather message), its half side and its cells, m
	Lon, Lat, Radius, Resolution float64
	Directions                   int
	Heights                      []float64
	Roughness                    float64 // z0 of the ground around (m)
	// z0 of the ground between the buildings drawn (m; 0: that of the ground around): those buildings are the
	// roughness of the site, so the ground between them is smoother (streets, yards: 0.01 to 0.05)
	GroundRoughness float64
	CellSize        float64 // the cells on the buildings (m)
	MaxCells        int     // of a case
	Iterations      int
	Method          string // cfdMethodSteady or cfdMethodLES
	// transient: the measured turbulence of the wind that arrives, its rms along, across and vertical by the mean speed at
	// 10 m (none: that of a neutral boundary layer over the roughness)
	InletTurbulence []float64
	// only these of the directions, in degrees (none: all of them)
	Only  []float64
	Set   string
	Hours float64 // of a forecast, those from the hour before now
	// the comfort of the pedestrians: the criteria (lawson, nen8100), the years of ERA5, the roughness length of the
	// ground of its winds (m) and the geo set
	ComfortCriteria  string
	ComfortYears     int
	ComfortRoughness float64
	ComfortSet       string
	// the buildings whose walls and roofs keep their pressures, for the loads of FEM models (none: the one at the
	// centre, or the nearest)
	LoadBuildings []string
	// osm: the buildings without a height take that of the floors of the Spanish Catastro, and
	// the buildings that it lacks are added (femRunnerCfdCatastro.go)
	Catastro bool
	// the slide whose 3D model is the geometry calculated (femRunnerCfdModel.go; none: it is not drawn)
	ModelSlide string
}

func parseCfdConfig(settings map[string]any) (cfdConfig, error) {
	c := cfdConfig{
		Source:          settingString(settings, "cfdSource", cfdSourceOsm),
		Geojson:         settingString(settings, "cfdGeojson", ""),
		OsmRadius:       settingNumber(settings, "cfdOsmRadius", 300),
		SceneSlide:      settingString(settings, "cfdSceneSlide", ""),
		SceneLon:        settingNumber(settings, "cfdSceneLon", 0),
		SceneLat:        settingNumber(settings, "cfdSceneLat", 0),
		SceneBearing:    settingNumber(settings, "cfdSceneBearing", 0),
		TerrainSet:      strings.TrimSpace(settingString(settings, "cfdTerrainSet", "")),
		TerrainVariable: settingString(settings, "cfdTerrainVariable", "elevation"),
		Lon:             settingNumber(settings, "cfdLon", 0),
		Lat:             settingNumber(settings, "cfdLat", 0),
		Radius:          settingNumber(settings, "cfdRadius", 200),
		Resolution:      settingNumber(settings, "cfdResolution", 5),
		Directions:      int(settingNumber(settings, "cfdDirections", 12)),
		Roughness:       settingNumber(settings, "cfdRoughness", 0.3),
		GroundRoughness: settingNumber(settings, "cfdGroundRoughness", 0),
		CellSize:        settingNumber(settings, "cfdCellSize", 1),
		MaxCells:        int(settingNumber(settings, "cfdMaxCells", cfdMaxCases)),
		Iterations:      int(settingNumber(settings, "cfdIterations", 1500)),
		Method:          settingString(settings, "cfdMethod", cfdMethodSteady),
		Set:             settingString(settings, "cfdSet", "cfd_wind"),
		Hours:           settingNumber(settings, "cfdHours", 48),

		Catastro:   settingBool(settings, "cfdCatastro", false),
		ModelSlide: strings.TrimSpace(settingString(settings, "cfdModelSlide", "")),

		ComfortCriteria:  settingString(settings, "cfdComfortCriteria", cfdCriteriaLawson),
		ComfortYears:     int(settingNumber(settings, "cfdComfortYears", 10)),
		ComfortRoughness: settingNumber(settings, "cfdComfortRoughness", 0.03),
		ComfortSet:       settingString(settings, "cfdComfortSet", "cfd_comfort"),
	}
	for _, name := range strings.Split(settingString(settings, "cfdLoadBuildings", ""), ",") {
		if name = strings.TrimSpace(name); name != "" {
			c.LoadBuildings = append(c.LoadBuildings, name)
		}
	}
	heights, err := parseWindHeights(settingString(settings, "cfdHeights", "1.75, 10"))
	if err != nil {
		return c, err
	}
	c.Heights = heights
	if text := strings.TrimSpace(settingString(settings, "cfdInletTurbulence", "")); text != "" && c.Method == cfdMethodLES {
		for _, part := range strings.Split(text, ",") {
			x, err := strconv.ParseFloat(strings.TrimSpace(part), 64)
			if err != nil {
				return c, errCfdTurbulence
			}
			c.InletTurbulence = append(c.InletTurbulence, x)
		}
	}
	if c.Only, err = parseCfdOnly(settingString(settings, "cfdOnly", "")); err != nil {
		return c, err
	}
	if c.Scenes, err = parseCfdScenes(settings["cfdScenes"]); err != nil {
		return c, err
	}
	if len(c.Scenes) == 0 && c.Source == cfdSourceScene {
		c.Scenes = []cfdScene{{Slide: c.SceneSlide, Lon: c.SceneLon, Lat: c.SceneLat, Bearing: c.SceneBearing}}
	}
	return c, c.check()
}

var errCfdTurbulence = errors.New("the turbulence of the wind that arrives is three numbers over 0 and up to 1: its rms along the wind, across it and vertical, by the mean speed at 10 m (0.2, 0.15, 0.12)")

var errCfdOnly = errors.New("the directions to calculate are degrees from the north separated by commas (270, 300), some of those of the node")

// parseCfdOnly reads "270, 300"
func parseCfdOnly(text string) ([]float64, error) {
	var out []float64
	for _, part := range strings.Split(text, ",") {
		if part = strings.TrimSpace(part); part == "" {
			continue
		}
		x, err := strconv.ParseFloat(part, 64)
		if err != nil || !finite(x) {
			return nil, errCfdOnly
		}
		out = append(out, x)
	}
	return out, nil
}

func (c cfdConfig) check() error {
	switch {
	case c.Method != cfdMethodSteady && c.Method != cfdMethodLES:
		return fmt.Errorf("the method is %q or %q (transient, some hours for each direction)", cfdMethodSteady, cfdMethodLES)
	case len(c.InletTurbulence) > 0 && c.Method != cfdMethodLES:
		return errors.New("the turbulence of the wind that arrives (inletTurbulence) is of the method les")
	case len(c.InletTurbulence) != 0 && (len(c.InletTurbulence) != 3 || slices.ContainsFunc(c.InletTurbulence, func(x float64) bool { return !(x > 0 && x <= 1) })):
		return errCfdTurbulence
	case c.Source != cfdSourceGeojson && c.Source != cfdSourceOsm && c.Source != cfdSourceScene:
		return fmt.Errorf("the buildings come from %q, %q or %q", cfdSourceGeojson, cfdSourceOsm, cfdSourceScene)
	case !(c.OsmRadius >= 20 && c.OsmRadius <= 2000):
		return errors.New("the buildings of OpenStreetMap are taken from 20 to 2000 m around the centre")
	case strings.Contains(c.ModelSlide, ":"):
		return errors.New("the slide of the calculation model is that of a slide, not a frame")
	case c.ModelSlide != "" && slices.ContainsFunc(c.Scenes, func(s cfdScene) bool { return s.Slide == c.ModelSlide }):
		return fmt.Errorf("the slide %s has a scene of the buildings: the calculation model would take its place", c.ModelSlide)
	case !(c.SceneLon >= -180 && c.SceneLon <= 180 && c.SceneLat >= -85 && c.SceneLat <= 85) || !finite(c.SceneBearing):
		return errors.New("the origin of the scene is a longitude and a latitude, and its bearing a number of degrees")
	case len(c.Scenes) > cfdMaxScenes:
		return fmt.Errorf("at most %d scenes", cfdMaxScenes)
	case c.TerrainSet != "" && !geo.SetName.MatchString(c.TerrainSet):
		return errors.New("the geo set of the terrain has a name of letters, digits, _ and -")
	case c.TerrainSet != "" && strings.TrimSpace(c.TerrainVariable) == "":
		return errors.New("the variable of the terrain's elevation is missing")
	case !(c.Lon >= -180 && c.Lon <= 180 && c.Lat >= -85 && c.Lat <= 85):
		return errors.New("the centre of the area is a longitude and a latitude")
	case !(c.Radius >= 10 && c.Radius <= 5000):
		return errors.New("the half side of the area is from 10 to 5000 m")
	case !(c.Resolution >= 0.5 && c.Resolution <= 100):
		return errors.New("the cells of the results are from 0.5 to 100 m")
	case c.Directions < 1 || c.Directions > cfdMaxDirections:
		return fmt.Errorf("from 1 to %d directions of the wind", cfdMaxDirections)
	case !(c.Roughness > 0 && c.Roughness <= 5):
		return errors.New("the roughness length z0 of the ground around is from 0 to 5 m (0.03 open land, 0.3 suburbs, 1 city)")
	case !(c.GroundRoughness >= 0 && c.GroundRoughness <= 5):
		return errors.New("the roughness length z0 of the ground between the buildings is from 0 to 5 m (0: that of the ground around; 0.01 to 0.05 streets and yards)")
	case !(c.CellSize >= 0.1 && c.CellSize <= 50):
		return errors.New("the cells on the buildings are from 0.1 to 50 m")
	case c.MaxCells < 10_000 || c.MaxCells > cfdMaxCases:
		return fmt.Errorf("a case has from 10 000 to %d cells", cfdMaxCases)
	case c.Iterations < 10 || c.Iterations > 20_000:
		return errors.New("from 10 to 20 000 iterations")
	case !floodSetName(c.Set):
		return errors.New("the geo set of the wind has a name of letters, digits, _ and -, at most 36")
	case !(c.Hours >= 1 && c.Hours <= 24*16):
		return errors.New("the hours of a forecast are from 1 to 384")
	case c.ComfortCriteria != cfdCriteriaLawson && c.ComfortCriteria != cfdCriteriaNen8100:
		return fmt.Errorf("the criteria of comfort are %s or %s", cfdCriteriaLawson, cfdCriteriaNen8100)
	case c.ComfortYears < 1 || c.ComfortYears > cfdMaxComfortYears:
		return fmt.Errorf("the climate of the comfort takes from 1 to %d years of ERA5", cfdMaxComfortYears)
	case !(c.ComfortRoughness > 0 && c.ComfortRoughness <= 5):
		return errors.New("the roughness length of the ground of ERA5's winds is from 0 to 5 m (0.03 open land)")
	case !floodSetName(c.ComfortSet):
		return errors.New("the geo set of the comfort has a name of letters, digits, _ and -, at most 36")
	case len(c.Heights) == 0 || len(c.Heights) > cfdMaxHeights:
		return fmt.Errorf("from 1 to %d heights of the wind", cfdMaxHeights)
	}
	if err := cfd.CheckOnly(c.Directions, c.Only, nil); err != nil {
		return err
	}
	for k, s := range c.Scenes {
		if err := s.check(k); err != nil {
			return err
		}
	}
	for k, h := range c.Heights {
		if !(h > 0 && h <= 500) || (k > 0 && h <= c.Heights[k-1]) {
			return errors.New("the heights of the wind are from 0 to 500 m above the ground, growing")
		}
	}
	n := int(math.Ceil(2 * c.Radius / c.Resolution))
	if n*n > cfdMaxGridCells {
		return fmt.Errorf("an area of %.0f m with cells of %g m has %d cells: at most %d (larger cells or a smaller area)", 2*c.Radius, c.Resolution, n*n, cfdMaxGridCells)
	}
	return nil
}

func finite(v ...float64) bool {
	for _, x := range v {
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return false
		}
	}
	return true
}

// cfdBuilding is a footprint in longitude and latitude with its height
type cfdBuilding struct {
	Name      string
	Footprint [][2]float64
	Height    float64
	// whether the tags said the height (the whole one, roof included), and the roof (nil: flat)
	HeightGiven bool
	Roof        *cfdRoof
	// where the height comes from: heightTag, heightLevels, heightCatastro or heightAssumed
	From string
}

// cfdSurface is a closed surface in metres of the UTM zone of the job, z up from the ground of its scene; over a
// terrain, Z is the elevation of its scene's origin (nil: it stands on the terrain), and Origin where that is
type cfdSurface struct {
	Name      string
	Points    [][3]float64
	Triangles [][3]int
	Z         *float64
	Origin    [2]float64
	Slide     string // of its scene
}

// cfdWindTime is a wind of the forecast at 10 m
type cfdWindTime struct {
	At               time.Time
	Speed, Direction float64
}

// cfdRequest is what a message asks of a wind around buildings, over the settings
type cfdRequest struct {
	c         cfdConfig
	now       time.Time
	comfort   bool        // the comfort of the pedestrians, not the winds of a forecast
	climate   *cfdClimate // the comfort: the wind climate of the centre (the node fetches it)
	times     []cfdWindTime
	probes    []windProbe
	buildings []cfdBuilding // from payload.cfd.buildings, or the settings' GeoJSON; the node adds those of OSM
	extra     []cfdBuilding // the GeoJSON of the settings with OSM or the scene: added, over the buildings it covers
	surfaces  []cfdSurface  // the node adds those of the scenes
	grounds   []cfdSurface  // the objects of the scenes marked as ground
	terrain   *floodTerrain // the elevation of cfdTerrainSet (the node reads it)
	osm       bool          // the buildings came from OpenStreetMap: its attribution
	draw      bool          // payload.cfd.draw: only the model of the slide ModelSlide, without calculating
	mesh      bool          // payload.cfd.mesh: only the mesh of a direction, for the slide ModelSlide
	from      []string      // cfdJob gives it: where the height of each building of the job comes from, in their order
	analysed  []string      // cfdJob gives it: the buildings and objects of the scenes whose pressures are for the loads
}

func readCfdRequest(c cfdConfig, payload map[string]any, now time.Time) (*cfdRequest, error) {
	req := map[string]any{}
	if v, ok := payload["cfd"]; ok {
		m, ok := v.(map[string]any)
		if !ok {
			return nil, errors.New("payload.cfd is an object: {times, probes, buildings, hours, directions, heights, comfort…}")
		}
		req = m
	}
	known := []string{"times", "probes", "buildings", "hours", "directions", "heights", "roughness", "groundRoughness", "cellSize",
		"set", "comfort", "method", "inletTurbulence", "only", "draw", "mesh"}
	for k := range req {
		if !slices.Contains(known, k) {
			return nil, fmt.Errorf("payload.cfd.%s is not known: %s", k, strings.Join(known, ", "))
		}
	}
	for key, dst := range map[string]*float64{"hours": &c.Hours, "roughness": &c.Roughness, "groundRoughness": &c.GroundRoughness,
		"cellSize": &c.CellSize} {
		if v, ok := req[key]; ok {
			n, ok := number(v)
			if !ok {
				return nil, fmt.Errorf("payload.cfd.%s is a number", key)
			}
			*dst = n
		}
	}
	if v, ok := req["directions"]; ok {
		n, ok := number(v)
		if !ok || n != math.Trunc(n) {
			return nil, errors.New("payload.cfd.directions is a whole number")
		}
		c.Directions = int(n)
	}
	if v, ok := req["set"]; ok {
		s, ok := v.(string)
		if !ok {
			return nil, errors.New("payload.cfd.set is a text")
		}
		c.Set = s
	}
	if v, ok := req["method"]; ok {
		s, ok := v.(string)
		if !ok {
			return nil, errors.New("payload.cfd.method is a text: steady or les")
		}
		if c.Method = s; s != cfdMethodLES {
			c.InletTurbulence = nil // that of the settings
		}
	}
	if v, ok := req["inletTurbulence"]; ok {
		list, ok := v.([]any)
		if !ok || len(list) != 3 {
			return nil, fmt.Errorf("payload.cfd.inletTurbulence: %w", errCfdTurbulence)
		}
		c.InletTurbulence = nil
		for _, x := range list {
			n, ok := number(x)
			if !ok {
				return nil, fmt.Errorf("payload.cfd.inletTurbulence: %w", errCfdTurbulence)
			}
			c.InletTurbulence = append(c.InletTurbulence, n)
		}
	}
	if v, ok := req["only"]; ok {
		list, ok := v.([]any)
		if !ok {
			return nil, errors.New("payload.cfd.only is a list of directions in degrees, some of those of the node")
		}
		c.Only = nil // []: all of them
		for _, x := range list {
			n, ok := number(x)
			if !ok {
				return nil, errors.New("payload.cfd.only is a list of directions in degrees, some of those of the node")
			}
			c.Only = append(c.Only, n)
		}
	}
	comfort := false
	switch v := req["comfort"].(type) {
	case nil:
	case bool:
		comfort = v
	case map[string]any:
		comfort = true
		for k, x := range v {
			switch k {
			case "criteria", "set":
				text, ok := x.(string)
				if !ok {
					return nil, fmt.Errorf("payload.cfd.comfort.%s is a text", k)
				}
				if k == "criteria" {
					c.ComfortCriteria = text
				} else {
					c.ComfortSet = text
				}
			case "years", "roughness":
				n, ok := number(x)
				if !ok {
					return nil, fmt.Errorf("payload.cfd.comfort.%s is a number", k)
				}
				if k == "years" {
					if n != math.Trunc(n) {
						return nil, errors.New("payload.cfd.comfort.years is a whole number")
					}
					c.ComfortYears = int(n)
				} else {
					c.ComfortRoughness = n
				}
			default:
				return nil, fmt.Errorf("payload.cfd.comfort.%s is not known: criteria, years, roughness, set", k)
			}
		}
	default:
		return nil, errors.New("payload.cfd.comfort is true, or {criteria, years, roughness, set}")
	}
	if v, ok := req["heights"]; ok {
		list, ok := v.([]any)
		if !ok {
			return nil, errors.New("payload.cfd.heights is a list of heights in metres")
		}
		c.Heights = nil
		for _, x := range list {
			h, ok := number(x)
			if !ok {
				return nil, errors.New("payload.cfd.heights is a list of heights in metres")
			}
			c.Heights = append(c.Heights, h)
		}
	}
	// the centre of the area: the settings', else that of the Weather message
	if c.Lon == 0 && c.Lat == 0 {
		lon, okLon := number(payload["lon"])
		lat, okLat := number(payload["lat"])
		if !okLon || !okLat {
			return nil, errors.New("the area of the wind needs its centre: in the settings (cfdLon, cfdLat) or the lon and lat of the Weather message")
		}
		c.Lon, c.Lat = lon, lat
	}
	if err := c.check(); err != nil {
		return nil, err
	}
	r := &cfdRequest{c: c, now: now, comfort: comfort}
	var err error
	for key, dst := range map[string]*bool{"draw": &r.draw, "mesh": &r.mesh} {
		v, ok := req[key]
		if !ok {
			continue
		}
		if *dst, ok = v.(bool); !ok {
			return nil, fmt.Errorf("payload.cfd.%s is true or false", key)
		}
		if *dst && c.ModelSlide == "" {
			return nil, fmt.Errorf("payload.cfd.%s needs the slide of the calculation model, in the settings of the node", key)
		}
	}
	if r.draw && r.mesh {
		return nil, errors.New("payload.cfd.draw leaves the geometry and payload.cfd.mesh the mesh, in the same slide: one of them")
	}
	if r.draw || r.mesh {
		// the geometry does not depend on the winds, but the domain drawn, and the mesh, are those of their direction
		r.comfort, r.times = false, []cfdWindTime{{At: now, Speed: 1}}
		if v, ok := req["times"]; ok {
			r.times, err = readCfdTimes(v)
		}
	} else if comfort {
		if req["times"] != nil {
			return nil, errors.New("payload.cfd.comfort takes the climate of the site: not with times")
		}
	} else if v, ok := req["times"]; ok {
		r.times, err = readCfdTimes(v)
	} else {
		var forecast []windTime
		if forecast, err = windForecast(payload, now, c.Hours); err == nil {
			for _, t := range forecast {
				r.times = append(r.times, cfdWindTime{At: t.At, Speed: t.Stations[0].Speed, Direction: t.Stations[0].Direction})
			}
		}
	}
	if err != nil {
		return nil, err
	}
	if v, ok := req["probes"]; ok {
		list, ok := v.([]any)
		if !ok || len(list) > cfdMaxProbes {
			return nil, fmt.Errorf("payload.cfd.probes is a list of at most %d: [{name, lon, lat}]", cfdMaxProbes)
		}
		for k, item := range list {
			p, _ := item.(map[string]any)
			lon, okLon := number(p["lon"])
			lat, okLat := number(p["lat"])
			if !okLon || !okLat {
				return nil, fmt.Errorf("the probe %d needs lon and lat", k+1)
			}
			name, _ := p["name"].(string)
			if name == "" {
				name = fmt.Sprintf("probe_%d", k+1)
			}
			r.probes = append(r.probes, windProbe{Name: name, Lon: lon, Lat: lat})
		}
	}
	switch {
	case req["buildings"] != nil:
		if r.buildings, err = readGeojsonBuildings(req["buildings"]); err != nil {
			return nil, fmt.Errorf("payload.cfd.buildings: %w", err)
		}
	case c.Source == cfdSourceGeojson:
		if strings.TrimSpace(c.Geojson) == "" {
			return nil, errors.New("the buildings come from the GeoJSON of the node, which is empty")
		}
		var v any
		if err := json.Unmarshal([]byte(c.Geojson), &v); err != nil {
			return nil, fmt.Errorf("the GeoJSON of the buildings: %w", err)
		}
		if r.buildings, err = readGeojsonBuildings(v); err != nil {
			return nil, fmt.Errorf("the GeoJSON of the buildings: %w", err)
		}
	case strings.TrimSpace(c.Geojson) != "":
		// added to those of OpenStreetMap or the scene
		var v any
		if err := json.Unmarshal([]byte(c.Geojson), &v); err != nil {
			return nil, fmt.Errorf("the GeoJSON of the buildings: %w", err)
		}
		if r.extra, err = readGeojsonBuildings(v); err != nil {
			return nil, fmt.Errorf("the GeoJSON of the buildings: %w", err)
		}
	}
	return r, nil
}

// readCfdTimes reads payload.cfd.times
func readCfdTimes(v any) ([]cfdWindTime, error) {
	list, ok := v.([]any)
	if !ok || len(list) == 0 || len(list) > cfdMaxTimes {
		return nil, fmt.Errorf("payload.cfd.times is a list of 1 to %d times: [{time, speed, direction}]", cfdMaxTimes)
	}
	var out []cfdWindTime
	for k, item := range list {
		m, _ := item.(map[string]any)
		text, _ := m["time"].(string)
		at, err := time.Parse(time.RFC3339, text)
		if err != nil {
			return nil, fmt.Errorf("the time %d of the wind has no time (RFC 3339)", k+1)
		}
		speed, okSpeed := number(m["speed"])
		dir, okDir := number(m["direction"])
		if !okSpeed || !okDir || speed < 0 || speed > 100 {
			return nil, fmt.Errorf("the time %d of the wind needs speed (m/s at 10 m, up to 100) and direction (degrees it comes from)", k+1)
		}
		out = append(out, cfdWindTime{At: at.UTC(), Speed: speed, Direction: dir})
	}
	slices.SortFunc(out, func(a, b cfdWindTime) int { return a.At.Compare(b.At) })
	for k := 1; k < len(out); k++ {
		if !out[k].At.After(out[k-1].At) {
			return nil, fmt.Errorf("two times of the wind are the same: %s", out[k].At.Format(time.RFC3339))
		}
	}
	return out, nil
}

// buildingHeight is the height of a building from its tags or properties: height (m, "12 m" too), else its levels
// buildingHeight is the height of a building from its tags, and whether they said it (else it is that of its walls:
// its levels, or 9 m)
// buildingHeight is the height that the tags of a building say, and where it comes from
func buildingHeight(tags map[string]any) (float64, string) {
	for _, key := range []string{"height", "building:height"} {
		if h, ok := heightOf(tags[key]); ok {
			return h, heightTag
		}
	}
	for _, key := range []string{"building:levels", "levels"} {
		if n, ok := heightOf(tags[key]); ok && n >= 1 {
			return n * cfdLevelHeight, heightLevels
		}
	}
	return cfdDefaultHeight, heightAssumed
}

// newCfdBuilding is a building of a footprint and its tags
func newCfdBuilding(name string, fp [][2]float64, tags map[string]any) cfdBuilding {
	h, from := buildingHeight(tags)
	return cfdBuilding{Name: name, Footprint: fp, Height: h, HeightGiven: from == heightTag, Roof: roofOf(tags), From: from}
}

func heightOf(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, x > 0 && x <= 1000
	case string:
		fields := strings.Fields(strings.ReplaceAll(x, ",", "."))
		if len(fields) == 0 {
			return 0, false
		}
		n, err := strconv.ParseFloat(strings.TrimSuffix(fields[0], "m"), 64)
		return n, err == nil && n > 0 && n <= 1000
	}
	return 0, false
}

// readGeojsonBuildings reads the polygons of a GeoJSON (a FeatureCollection, a Feature or a geometry) as buildings: the
// outer ring of each, its height from its properties
func readGeojsonBuildings(v any) ([]cfdBuilding, error) {
	var out []cfdBuilding
	var walk func(v any, props map[string]any) error
	ring := func(coords any, props map[string]any) error {
		rings, _ := coords.([]any)
		if len(rings) == 0 {
			return errors.New("a polygon without rings")
		}
		points, _ := rings[0].([]any)
		var fp [][2]float64
		for _, p := range points {
			xy, _ := p.([]any)
			if len(xy) < 2 {
				return errors.New("a point of a polygon is [lon, lat]")
			}
			lon, ok1 := number(xy[0])
			lat, ok2 := number(xy[1])
			if !ok1 || !ok2 || lon < -180 || lon > 180 || lat < -90 || lat > 90 {
				return errors.New("a point of a polygon is [lon, lat]")
			}
			fp = append(fp, [2]float64{lon, lat})
		}
		if len(fp) < 4 {
			return errors.New("a polygon has 3 points at least")
		}
		name, _ := props["name"].(string)
		if name == "" {
			name = fmt.Sprintf("building_%d", len(out)+1)
		}
		out = append(out, newCfdBuilding(name, fp, props))
		return nil
	}
	walk = func(v any, props map[string]any) error {
		m, ok := v.(map[string]any)
		if !ok {
			return errors.New("it is not GeoJSON")
		}
		switch m["type"] {
		case "FeatureCollection":
			features, _ := m["features"].([]any)
			for _, f := range features {
				if err := walk(f, nil); err != nil {
					return err
				}
			}
		case "Feature":
			p, _ := m["properties"].(map[string]any)
			if m["geometry"] == nil {
				return nil
			}
			return walk(m["geometry"], p)
		case "Polygon":
			return ring(m["coordinates"], props)
		case "MultiPolygon":
			polys, _ := m["coordinates"].([]any)
			for _, p := range polys {
				if err := ring(p, props); err != nil {
					return err
				}
			}
		case "GeometryCollection":
			geoms, _ := m["geometries"].([]any)
			for _, g := range geoms {
				if err := walk(g, props); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := walk(v, nil); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, errors.New("it has no polygons")
	}
	return out, nil
}

// readOsmBuildings reads the answer of Overpass to way["building"] … out geom tags
func readOsmBuildings(data []byte) ([]cfdBuilding, error) {
	var answer struct {
		Elements []struct {
			Type     string         `json:"type"`
			Id       int64          `json:"id"`
			Tags     map[string]any `json:"tags"`
			Geometry []struct {
				Lat float64 `json:"lat"`
				Lon float64 `json:"lon"`
			} `json:"geometry"`
		} `json:"elements"`
	}
	if err := json.Unmarshal(data, &answer); err != nil {
		return nil, fmt.Errorf("the answer of OpenStreetMap: %w", err)
	}
	var out []cfdBuilding
	for _, e := range answer.Elements {
		if e.Type != "way" || len(e.Geometry) < 4 {
			continue
		}
		fp := make([][2]float64, len(e.Geometry))
		for k, p := range e.Geometry {
			fp[k] = [2]float64{p.Lon, p.Lat}
		}
		name, _ := e.Tags["name"].(string)
		if name == "" {
			name = fmt.Sprintf("way/%d", e.Id)
		}
		out = append(out, newCfdBuilding(name, fp, e.Tags))
	}
	return out, nil
}

// overpassQuery is the query of the buildings around a point
func overpassQuery(lon, lat, radius float64) string {
	return fmt.Sprintf(`[out:json][timeout:60];way["building"](around:%.0f,%.7f,%.7f);out geom tags;`, radius, lat, lon)
}

// sceneObject is an object of a scene glb in its own metres, z up (fem.ReadSceneMeshes)
type sceneObject struct {
	Name      string
	Extras    map[string]any
	Points    [][3]float64
	Triangles [][3]int
}

// sceneSurfaces places the objects of a scene: its (0, 0) at the scene's origin and its y axis towards the bearing,
// in the metres x, y of the zone of the job (toUTM); z stays that of the scene (femRunnerCfdTerrain.go places it over
// a terrain). Those marked cfd = ground are ground; other flat objects (the ground) and those marked ignore are left
// out.
func sceneSurfaces(objects []sceneObject, sc cfdScene, toUTM func(lon, lat float64) (float64, float64)) (surfaces, grounds []cfdSurface, left int) {
	ox, oy := toUTM(sc.Lon, sc.Lat)
	// the bearing is from the true north, as on the map; the grid of the zone turns with the meridians
	t := geo.GridBearing(sc.Lon, sc.Lat, sc.Bearing, toUTM) * math.Pi / 180
	cos, sin := math.Cos(t), math.Sin(t)
	place := func(o sceneObject) cfdSurface {
		s := cfdSurface{Name: o.Name, Triangles: o.Triangles, Points: make([][3]float64, len(o.Points)), Z: sc.Z, Origin: [2]float64{ox, oy}}
		for k, p := range o.Points {
			s.Points[k] = [3]float64{ox + p[0]*cos + p[1]*sin, oy - p[0]*sin + p[1]*cos, p[2]}
		}
		return s
	}
	for _, o := range objects {
		if isGround(o) && len(o.Triangles) > 0 {
			grounds = append(grounds, place(o))
			continue
		}
		role, _ := o.Extras["fem_role"].(string)
		cfdRole, _ := o.Extras["cfd"].(string)
		if strings.EqualFold(role, "ignore") || strings.EqualFold(cfdRole, "ignore") || len(o.Triangles) == 0 {
			left++
			continue
		}
		lo, hi := math.Inf(1), math.Inf(-1)
		for _, p := range o.Points {
			lo, hi = math.Min(lo, p[2]), math.Max(hi, p[2])
		}
		if hi-lo < 0.3 || hi <= 0 {
			left++
			continue
		}
		surfaces = append(surfaces, place(o))
	}
	return surfaces, grounds, left
}

// cfdJob is the model and the geo set of a job (POST /fem_job: cfd, geo): the area around its centre in the UTM zone
// of it, the buildings that reach it, and the winds
func (r *cfdRequest) cfdJob() (model, geoSet map[string]any, warnings []string, err error) {
	c := r.c
	if r.comfort && r.climate == nil {
		return nil, nil, nil, errors.New("the comfort needs the wind climate of the site")
	}
	if !r.comfort && len(r.times) == 0 {
		return nil, nil, nil, errors.New("there are no winds")
	}
	if len(r.times) > cfdMaxTimes {
		r.times = r.times[:cfdMaxTimes]
	}
	crs := geo.UTMCRS(c.Lon, c.Lat)
	zone, south := utmOf(c.Lon, c.Lat)
	toUTM := func(lon, lat float64) (float64, float64) { return lonLatToUTM(lon, lat, zone, south) }
	cx, cy := toUTM(c.Lon, c.Lat)
	n := int(math.Ceil(2 * c.Radius / c.Resolution))
	half := float64(n-1) / 2 * c.Resolution
	// whole centimetres: the same area gives the same cases
	origin := [2]float64{math.Round((cx-half)*100) / 100, math.Round((cy-half)*100) / 100}
	g := geo.Grid{CRS: crs, Origin: origin, Dx: c.Resolution, Dy: c.Resolution, Nx: n, Ny: n}
	if values := 2 * len(c.Heights) * len(r.times) * n * n; values > cfdMaxValues {
		return nil, nil, nil, fmt.Errorf("%d times of %d heights on %d cells do not fit in a geo set: fewer hours, heights or cells", len(r.times), len(c.Heights), n*n)
	}
	if values := 4 * len(c.Heights) * n * n; r.comfort && values > cfdMaxValues {
		return nil, nil, nil, fmt.Errorf("the comfort at %d heights on %d cells does not fit in a geo set: fewer heights or cells", len(c.Heights), n*n)
	}
	// the buildings whose centre is within the area and a margin of their own height
	type near = cfdNear
	var kept []near
	for _, b := range r.buildings {
		var fp [][]float64
		sx, sy := 0.0, 0.0
		for _, p := range b.Footprint {
			x, y := toUTM(p[0], p[1])
			fp = append(fp, []float64{math.Round(x*100) / 100, math.Round(y*100) / 100})
			sx, sy = sx+x, sy+y
		}
		mx, my := sx/float64(len(fp)), sy/float64(len(fp))
		margin := c.Radius + 3*b.Height
		if math.Abs(mx-cx) > margin || math.Abs(my-cy) > margin {
			continue
		}
		model := map[string]any{"name": b.Name, "footprint": fp, "height": b.Height}
		if b.Roof != nil {
			lon, lat := 0.0, 0.0
			for _, p := range b.Footprint {
				lon, lat = lon+p[0]/float64(len(b.Footprint)), lat+p[1]/float64(len(b.Footprint))
			}
			toGrid := func(bearing float64) float64 { return geo.GridBearing(lon, lat, bearing, toUTM) }
			if roof, total := b.Roof.roofModel(fp, b.Height, b.HeightGiven, toGrid); roof != nil {
				model["roof"], model["height"] = roof, total
			}
		}
		kept = append(kept, near{model, math.Hypot(mx-cx, my-cy), b.From})
	}
	if len(kept) > cfdMaxBuildings {
		slices.SortFunc(kept, func(a, b near) int { return int(math.Copysign(1, a.dist-b.dist)) })
		warnings = append(warnings, fmt.Sprintf("%d buildings: the %d nearest to the centre are taken", len(kept), cfdMaxBuildings))
		kept = kept[:cfdMaxBuildings]
	}
	// the scenes take the place of the buildings of OpenStreetMap whose centre they cover
	if r.osm && len(r.surfaces) > 0 {
		kept = withoutCovered(kept, r.surfaces)
	}
	// the ground: a terrain, with the ground objects of the scenes, or flat
	sceneSurfaces := copySurfaces(r.surfaces)
	var terrain *cfdTerrainGrid
	if r.terrain != nil || len(r.grounds) > 0 {
		tall := 0.0
		for _, b := range kept {
			tall = math.Max(tall, b.b["height"].(float64))
		}
		for _, s := range sceneSurfaces {
			lo, hi := math.Inf(1), math.Inf(-1)
			for _, p := range s.Points {
				lo, hi = math.Min(lo, p[2]), math.Max(hi, p[2])
			}
			tall = math.Max(tall, hi-lo)
		}
		margin := math.Max(cfdTerrainMargin, 15*tall)
		lo := [2]float64{g.Origin[0] - g.Dx/2 - margin, g.Origin[1] - g.Dy/2 - margin}
		hi := [2]float64{g.Origin[0] + (float64(g.Nx)-0.5)*g.Dx + margin, g.Origin[1] + (float64(g.Ny)-0.5)*g.Dy + margin}
		dx := math.Max(1, c.CellSize)
		if r.terrain != nil {
			if tg := r.terrain.Manifest.Grid; tg.CRS == geo.LonLat {
				dx = tg.Dx * 111_000
			} else {
				dx = tg.Dx
			}
		}
		fromUTM := func(x, y float64) (float64, float64) { return geo.FromUTM(x, y, zone, south) }
		if terrain, err = newTerrainGrid(lo, hi, dx, r.terrain, fromUTM); err != nil {
			return nil, nil, nil, err
		}
		grounds := copySurfaces(r.grounds)
		terrain.groundsOn(grounds)
		terrain.lay(grounds)
		terrain.standOn(sceneSurfaces)
		for _, b := range kept {
			var fp [][2]float64
			for _, p := range b.b["footprint"].([][]float64) {
				fp = append(fp, [2]float64{p[0], p[1]})
			}
			b.b["base"] = math.Round(terrain.lowest(fp)*100) / 100
		}
	}
	buildings := make([]map[string]any, len(kept))
	for k, b := range kept {
		buildings[k] = b.b
		r.from = append(r.from, b.from)
	}
	triangles := 0
	var surfaces []map[string]any
	for _, s := range sceneSurfaces {
		triangles += len(s.Triangles)
		surfaces = append(surfaces, map[string]any{"name": s.Name, "points": s.Points, "triangles": s.Triangles})
	}
	if triangles > cfdMaxTriangles {
		return nil, nil, nil, fmt.Errorf("the scene has %d triangles: at most %d", triangles, cfdMaxTriangles)
	}
	if len(buildings)+len(surfaces) == 0 {
		return nil, nil, nil, errors.New("there are no buildings in the area of the wind")
	}
	var surfaceNames []string
	for _, s := range sceneSurfaces {
		surfaceNames = append(surfaceNames, s.Name)
	}
	names, err := sceneNames(c.LoadBuildings, sceneSurfaces)
	if err != nil {
		return nil, nil, nil, err
	}
	pressures, err := loadBuildings(names, kept, surfaceNames, cx, cy)
	if err != nil {
		return nil, nil, nil, err
	}
	r.analysed = pressures
	cases := map[string]any{"grid": map[string]any{"x0": g.Origin[0], "y0": g.Origin[1], "dx": g.Dx, "nx": g.Nx, "ny": g.Ny},
		"directions": c.Directions, "roughness": c.Roughness, "heights": c.Heights, "cellSize": c.CellSize,
		"maxCells": c.MaxCells, "iterations": c.Iterations}
	if c.GroundRoughness > 0 {
		cases["groundRoughness"] = c.GroundRoughness
	}
	if terrain != nil {
		cases["terrain"] = terrain.model()
	}
	if len(buildings) > 0 {
		cases["buildings"] = buildings
	}
	if len(surfaces) > 0 {
		cases["surfaces"] = surfaces
	}
	if c.Method == cfdMethodLES {
		cases["method"] = cfdMethodLES
		if len(c.InletTurbulence) > 0 {
			cases["inletTurbulence"] = c.InletTurbulence
		}
		n := len(c.Only)
		if n == 0 {
			n = c.Directions
		}
		warnings = append(warnings, fmt.Sprintf("the transient method takes about an hour or more of 8 CPUs for each direction, the first time (%d of %d are asked for)", n, c.Directions))
	}
	if len(pressures) > 0 {
		cases["pressures"] = map[string]any{"buildings": pressures, "crs": crs}
	}
	var start time.Time
	times := []map[string]any{}
	set, source := c.Set, "osi4iot:cfd_wind"
	if r.comfort {
		start, set, source = r.now.UTC().Truncate(time.Second), c.ComfortSet, "osi4iot:cfd_comfort"
	} else {
		start = r.times[0].At
		for _, t := range r.times {
			times = append(times, map[string]any{"t": t.At.Sub(start).Seconds(), "speed": t.Speed, "direction": t.Direction})
		}
	}
	model = map[string]any{"cases": cases, "times": times}
	if len(c.Only) > 0 {
		if r.comfort {
			return nil, nil, nil, errors.New("the comfort needs all the directions of the wind, not only some of them")
		}
		winds := make([]float64, len(r.times))
		for k, t := range r.times {
			winds[k] = t.Direction
		}
		if err := cfd.CheckOnly(c.Directions, c.Only, winds); err != nil && !r.draw && !r.mesh {
			return nil, nil, nil, err
		}
		model["only"] = c.Only
	}
	if r.comfort {
		model["comfort"] = map[string]any{"criteria": c.ComfortCriteria, "roughness": c.ComfortRoughness, "bin": r.climate.Bin,
			"hours": r.climate.Hours, "source": r.climate.Source}
	}
	if len(r.probes) > 0 {
		var probes []map[string]any
		for _, p := range r.probes {
			x, y := toUTM(p.Lon, p.Lat)
			probes = append(probes, map[string]any{"name": p.Name, "x": x, "y": y})
		}
		model["probes"] = probes
	}
	attribution := "Wind around the buildings by OSI4IOT with OpenFOAM"
	if r.osm {
		attribution += "; buildings © OpenStreetMap contributors (ODbL)"
	}
	if slices.Contains(r.from, heightCatastro) || slices.Contains(r.from, heightCatastroBuilding) {
		attribution += "; heights and buildings: Dirección General del Catastro"
	}
	if r.comfort {
		attribution += "; climate: " + r.climate.Source
	}
	geoSet = map[string]any{"name": set, "grid": g, "bounds": g.Bounds(), "corners": g.Corners(),
		"start": start.Format(time.RFC3339), "source": source, "attribution": attribution}
	return model, geoSet, warnings, nil
}

// cfdNear is a building of the area as the job takes it, and how far its centre is from that of the area
type cfdNear struct {
	b    map[string]any
	dist float64
	from string // of its height
}

// loadBuildings is the names of the buildings whose pressures are kept: those named (each must be a building in the
// area or an object of the scenes), or the one whose footprint holds the centre, or else the nearest to it
func loadBuildings(names []string, kept []cfdNear, surfaces []string, cx, cy float64) ([]string, error) {
	if len(names) > 100 {
		return nil, errors.New("the pressures are kept on 100 buildings at most")
	}
	for _, name := range names {
		found := slices.Contains(surfaces, name)
		for _, b := range kept {
			found = found || b.b["name"] == name
		}
		if !found {
			return nil, fmt.Errorf("the building %q of the loads is not in the area of the wind nor an object of the scenes", name)
		}
	}
	if len(names) > 0 || len(kept) == 0 {
		return names, nil
	}
	best := -1
	for k, b := range kept {
		fp, _ := b.b["footprint"].([][]float64)
		poly := make([][2]float64, len(fp))
		for i, p := range fp {
			poly[i] = [2]float64{p[0], p[1]}
		}
		if inPolygon(poly, cx, cy) {
			best = k
			break
		}
		if best < 0 || b.dist < kept[best].dist {
			best = k
		}
	}
	name, _ := kept[best].b["name"].(string)
	if name == "" {
		return nil, nil
	}
	return []string{name}, nil
}

func inPolygon(p [][2]float64, x, y float64) bool {
	in := false
	for i, j := 0, len(p)-1; i < len(p); j, i = i, i+1 {
		if (p[i][1] > y) != (p[j][1] > y) && x < (p[j][0]-p[i][0])*(y-p[i][1])/(p[j][1]-p[i][1])+p[i][0] {
			in = !in
		}
	}
	return in
}

// withExtra is the buildings of OpenStreetMap or the scene with those of the GeoJSON of the settings, which take the
// place of those they overlap
func withExtra(buildings, extra []cfdBuilding) []cfdBuilding {
	if len(extra) == 0 {
		return buildings
	}
	overlap := func(a, b cfdBuilding) bool {
		for _, p := range a.Footprint {
			if inPolygon(b.Footprint, p[0], p[1]) {
				return true
			}
		}
		for _, p := range b.Footprint {
			if inPolygon(a.Footprint, p[0], p[1]) {
				return true
			}
		}
		return false
	}
	var out []cfdBuilding
	for _, b := range buildings {
		covered := false
		for _, e := range extra {
			covered = covered || overlap(b, e)
		}
		if !covered {
			out = append(out, b)
		}
	}
	return append(out, extra...)
}

// utmOf is the UTM zone of a point, and whether it is in the south
func utmOf(lon, lat float64) (int, bool) { return geo.UTMZone(lon), lat < 0 }

func lonLatToUTM(lon, lat float64, zone int, south bool) (float64, float64) {
	return geo.ToUTM(lon, lat, zone, south)
}

// cfdHash identifies a job, so that a forecast that does not change sends nothing
func cfdHash(model, geoSet map[string]any) string {
	data, _ := json.Marshal(map[string]any{"model": model, "start": geoSet["start"], "set": geoSet["name"]})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:8])
}
