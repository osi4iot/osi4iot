package nodes

// The type flood of the FEM Runner node (docs/mapas.md §8.2): a flood simulated by fem_runner (package hydro of
// fem_go_lib) on the terrain of a geo set of the node's slide (the Raster node saves one). The node reads the terrain,
// puts the water of the message on its cells and sends the job; fem_runner leaves two geo sets in the slide, <set>
// (depth and velocity at the times kept) and <set>_max (greatest depth and speed, arrival of the water), that its Map
// panels show. This file is the logic without the bucket: the model and the geo sets of a message.
//
// payload.flood, all optional (the settings give the rest):
//
//	{start, durationHours, outputMinutes, manning, initialLevel, arrivalDepth, edges: "free" | "closed",
//	 inflows: [{lon, lat, name, discharge}], rain, boundaries: [{side, kind, from, to, slope, level}],
//	 probes: [{name, lon, lat}]}
//
// The probes are points whose water the end message tells (result.probes: the depth and speed at each state kept,
// the greatest of each and the arrival in seconds), for the alarms of an asset.
//
// A discharge (m³/s), the rain (mm/h) and a level (m) are a number, [{t, v}] (seconds from the start) or a series
// [{time, value}] (times RFC 3339; median or v also serve as the value, so that the series of the Weather node's
// glofas fit).

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"pipelines/geo"
)

const (
	floodEdgesFree   = "free"
	floodEdgesClosed = "closed"
	// as hydro.GeoMinEvery and hydro.GeoMaxValues of fem_go_lib, checked before the terrain is sent
	floodMinOutputMinutes = 1.0
	floodMaxValues        = 50_000_000
	floodMaxInflows       = 50
	floodMaxProbes        = 100 // hydro.MaxProbes
)

// the name of a variable of a geo set (geo/set.go)
var geoVariablePattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,63}$`)

type floodConfig struct {
	TerrainSet      string  // the geo set of the slide with the terrain
	TerrainVariable string  // its variable
	Set             string  // the name of the geo sets of the results
	Manning         float64 // s/m^(1/3)
	DurationHours   float64
	OutputMinutes   float64
	Edges           string
}

func parseFloodConfig(settings map[string]any) (floodConfig, error) {
	fl := floodConfig{
		TerrainSet:      settingString(settings, "terrainSet", "terrain"),
		TerrainVariable: settingString(settings, "terrainVariable", "elevation"),
		Set:             settingString(settings, "floodSet", "flood"),
		Manning:         settingNumber(settings, "manning", 0.04),
		DurationHours:   settingNumber(settings, "durationHours", 6),
		OutputMinutes:   settingNumber(settings, "outputMinutes", 30),
		Edges:           settingString(settings, "edges", floodEdgesFree),
	}
	return fl, fl.check()
}

func (fl floodConfig) check() error {
	switch {
	case !geo.SetName.MatchString(fl.TerrainSet):
		return errors.New("the terrain is a geo set of the slide: its name has letters, digits, _ and -")
	case !geoVariablePattern.MatchString(fl.TerrainVariable):
		return errors.New("the variable of the terrain has letters, digits and _")
	case !floodSetName(fl.Set):
		return errors.New("the geo sets of the flood have a name of letters, digits, _ and -, at most 36")
	case !(fl.Manning > 0 && fl.Manning < 1):
		return errors.New("Manning's n is from 0 to 1 (0.03 a field, 0.05 a wood, 0.015 a street)")
	case !(fl.DurationHours > 0 && fl.DurationHours <= 24*30):
		return errors.New("the flood lasts from a moment to 30 days (durationHours)")
	case !(fl.OutputMinutes >= floodMinOutputMinutes):
		return fmt.Errorf("a state is kept every %g minutes at least (outputMinutes)", floodMinOutputMinutes)
	case fl.Edges != floodEdgesFree && fl.Edges != floodEdgesClosed:
		return fmt.Errorf("edges is %q (the water leaves the terrain) or %q", floodEdgesFree, floodEdgesClosed)
	}
	return nil
}

func floodSetName(name string) bool {
	return geo.SetName.MatchString(name) && len(name) <= 36
}

// floodTerrain is the terrain of a flood: the manifest of its set and the elevation of its cells
type floodTerrain struct {
	Manifest  *geo.Manifest
	Elevation []float32
}

// floodRequest is what a message asks of a flood, over the settings
type floodRequest struct {
	fl  floodConfig
	req map[string]any
}

func readFloodRequest(fl floodConfig, payload map[string]any) (*floodRequest, error) {
	req := map[string]any{}
	if v, ok := payload["flood"]; ok {
		m, ok := v.(map[string]any)
		if !ok {
			return nil, errors.New("payload.flood is an object: {start, durationHours, inflows, rain, boundaries…}")
		}
		// through JSON: the numbers of a Function node come as int64 too, and here all are float64
		data, err := json.Marshal(m)
		if err != nil || json.Unmarshal(data, &req) != nil {
			return nil, errors.New("payload.flood cannot be read as JSON")
		}
	}
	known := []string{"start", "durationHours", "outputMinutes", "manning", "initialLevel", "arrivalDepth", "edges",
		"inflows", "rain", "boundaries", "probes", "terrainSet", "terrainVariable", "floodSet"}
	for k := range req {
		if !slices.Contains(known, k) {
			return nil, fmt.Errorf("payload.flood.%s is not known: %s", k, strings.Join(known, ", "))
		}
	}
	for key, dst := range map[string]*float64{"durationHours": &fl.DurationHours, "outputMinutes": &fl.OutputMinutes, "manning": &fl.Manning} {
		if v, ok := req[key]; ok {
			n, ok := v.(float64)
			if !ok {
				return nil, fmt.Errorf("payload.flood.%s is a number", key)
			}
			*dst = n
		}
	}
	for key, dst := range map[string]*string{"edges": &fl.Edges, "terrainSet": &fl.TerrainSet, "terrainVariable": &fl.TerrainVariable, "floodSet": &fl.Set} {
		if v, ok := req[key]; ok {
			s, ok := v.(string)
			if !ok {
				return nil, fmt.Errorf("payload.flood.%s is a text", key)
			}
			*dst = s
		}
	}
	if err := fl.check(); err != nil {
		return nil, err
	}
	return &floodRequest{fl: fl, req: req}, nil
}

// floodSeries is a value in time as hydro takes it, [{t, v}], from a number, [{t, v}] or [{time, value}]
func floodSeries(v any, start time.Time, what string) ([]map[string]any, error) {
	switch x := v.(type) {
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return nil, fmt.Errorf("%s is not a number", what)
		}
		return []map[string]any{{"t": 0.0, "v": x}}, nil
	case []any:
		if len(x) == 0 || len(x) > 10000 {
			return nil, fmt.Errorf("%s has from 1 to 10000 points", what)
		}
		out := make([]map[string]any, 0, len(x))
		for k, p := range x {
			m, ok := p.(map[string]any)
			if !ok {
				return nil, fmt.Errorf("%s: the point %d is {t, v} or {time, value}", what, k+1)
			}
			var t, value float64
			if s, ok := m["time"].(string); ok {
				at, err := time.Parse(time.RFC3339, s)
				if err != nil {
					return nil, fmt.Errorf("%s: the time of the point %d is RFC 3339", what, k+1)
				}
				t = at.Sub(start).Seconds()
			} else if n, ok := m["t"].(float64); ok {
				t = n
			} else {
				return nil, fmt.Errorf("%s: the point %d has no t nor time", what, k+1)
			}
			found := false
			for _, key := range []string{"v", "value", "median"} {
				if n, ok := m[key].(float64); ok {
					value, found = n, true
					break
				}
			}
			if !found {
				return nil, fmt.Errorf("%s: the point %d has no value", what, k+1)
			}
			out = append(out, map[string]any{"t": t, "v": value})
		}
		return out, nil
	}
	return nil, fmt.Errorf("%s is a number, [{t, v}] or [{time, value}]", what)
}

// floodJob is the flood and the geo sets of a job (POST /fem_job: flood, geo) on a terrain
func (fr *floodRequest) floodJob(terrain floodTerrain, now time.Time) (flood, geoSets map[string]any, err error) {
	fl, req := fr.fl, fr.req
	m := terrain.Manifest
	g := m.Grid
	if g.CRS == geo.LonLat || math.Abs(g.Dx-g.Dy) > 1e-6*g.Dx {
		return nil, nil, fmt.Errorf("the terrain %s is not on a grid of square cells in metres (the Raster node saves one)", fl.TerrainSet)
	}
	if len(terrain.Elevation) != g.Cells() {
		return nil, nil, fmt.Errorf("the terrain has %d values for %d cells", len(terrain.Elevation), g.Cells())
	}
	start := now.UTC().Truncate(time.Minute)
	if v, ok := req["start"]; ok {
		s, _ := v.(string)
		if start, err = time.Parse(time.RFC3339, s); err != nil {
			return nil, nil, errors.New("payload.flood.start is a time (RFC 3339)")
		}
	}
	duration, every := fl.DurationHours*3600, fl.OutputMinutes*60
	times := int(math.Ceil(duration/every-1e-9)) + 1
	if values := 3 * times * g.Cells(); values > floodMaxValues {
		return nil, nil, fmt.Errorf("%d states of %d cells do not fit in a geo set: keep a state every %.0f minutes at least", times, g.Cells(),
			math.Ceil(fl.OutputMinutes*float64(values)/floodMaxValues))
	}
	elevation := make([]any, len(terrain.Elevation))
	wet := 0
	for k, z := range terrain.Elevation {
		if !math.IsNaN(float64(z)) {
			elevation[k] = float64(z)
			wet++
		}
	}
	if wet == 0 {
		return nil, nil, fmt.Errorf("the terrain %s has no elevation", fl.TerrainSet)
	}
	flood = map[string]any{"nx": g.Nx, "ny": g.Ny, "dx": g.Dx, "elevation": elevation, "manning": fl.Manning,
		"duration": duration, "outputEvery": every}
	moves := false
	for _, key := range []string{"initialLevel", "arrivalDepth"} {
		if v, ok := req[key]; ok {
			n, ok := v.(float64)
			if !ok {
				return nil, nil, fmt.Errorf("payload.flood.%s is a number", key)
			}
			flood[key] = n
			moves = moves || key == "initialLevel"
		}
	}
	if v, ok := req["inflows"]; ok {
		list, ok := v.([]any)
		if !ok || len(list) > floodMaxInflows {
			return nil, nil, fmt.Errorf("payload.flood.inflows is a list of at most %d: [{lon, lat, name, discharge}]", floodMaxInflows)
		}
		var inflows []map[string]any
		for k, item := range list {
			in, ok := item.(map[string]any)
			lon, okLon := in["lon"].(float64)
			lat, okLat := in["lat"].(float64)
			if !ok || !okLon || !okLat {
				return nil, nil, fmt.Errorf("the inflow %d needs lon and lat", k+1)
			}
			fi, fj, inside := g.Index(lon, lat)
			i, j := int(math.Round(fi)), int(math.Round(fj))
			if !inside || i < 0 || j < 0 || i >= g.Nx || j >= g.Ny {
				return nil, nil, fmt.Errorf("the inflow %d (%.5f, %.5f) is outside the terrain", k+1, lon, lat)
			}
			if math.IsNaN(float64(terrain.Elevation[j*g.Nx+i])) {
				return nil, nil, fmt.Errorf("the inflow %d (%.5f, %.5f) falls on a cell without elevation", k+1, lon, lat)
			}
			hydrograph, err := floodSeries(in["discharge"], start, fmt.Sprintf("the discharge of the inflow %d", k+1))
			if err != nil {
				return nil, nil, err
			}
			name, _ := in["name"].(string)
			inflows = append(inflows, map[string]any{"i": i, "j": j, "name": name, "hydrograph": hydrograph})
		}
		if len(inflows) > 0 {
			flood["inflows"] = inflows
			moves = true
		}
	}
	if v, ok := req["rain"]; ok {
		rain, err := floodSeries(v, start, "the rain")
		if err != nil {
			return nil, nil, err
		}
		flood["rain"] = rain
		moves = true
	}
	var boundaries []map[string]any
	if v, ok := req["boundaries"]; ok {
		list, ok := v.([]any)
		if !ok {
			return nil, nil, errors.New("payload.flood.boundaries is a list: [{side, kind, from, to, slope, level}]")
		}
		for k, item := range list {
			b, ok := item.(map[string]any)
			if !ok {
				return nil, nil, fmt.Errorf("the boundary %d is an object", k+1)
			}
			out := map[string]any{"side": b["side"], "kind": b["kind"]}
			for _, key := range []string{"from", "to", "slope"} {
				if x, ok := b[key]; ok {
					out[key] = x
				}
			}
			if lv, ok := b["level"]; ok {
				level, err := floodSeries(lv, start, fmt.Sprintf("the level of the boundary %d", k+1))
				if err != nil {
					return nil, nil, err
				}
				out["level"] = level
				moves = true
			}
			boundaries = append(boundaries, out)
		}
	} else if fl.Edges == floodEdgesFree {
		for _, side := range []string{"west", "east", "south", "north"} {
			boundaries = append(boundaries, map[string]any{"side": side, "kind": "free"})
		}
	}
	if len(boundaries) > 0 {
		flood["boundaries"] = boundaries
	}
	if !moves {
		return nil, nil, errors.New("the flood has no water: payload.flood needs inflows, rain, a level boundary or an initial level")
	}
	if v, ok := req["probes"]; ok {
		list, ok := v.([]any)
		if !ok || len(list) > floodMaxProbes {
			return nil, nil, fmt.Errorf("payload.flood.probes is a list of at most %d: [{name, lon, lat}]", floodMaxProbes)
		}
		var probes []map[string]any
		for k, item := range list {
			p, _ := item.(map[string]any)
			lon, okLon := p["lon"].(float64)
			lat, okLat := p["lat"].(float64)
			if !okLon || !okLat {
				return nil, nil, fmt.Errorf("the probe %d needs lon and lat", k+1)
			}
			fi, fj, inside := g.Index(lon, lat)
			i, j := int(math.Round(fi)), int(math.Round(fj))
			if !inside || i < 0 || j < 0 || i >= g.Nx || j >= g.Ny {
				return nil, nil, fmt.Errorf("the probe %d (%.5f, %.5f) is outside the terrain", k+1, lon, lat)
			}
			name, _ := p["name"].(string)
			if name == "" {
				name = fmt.Sprintf("probe_%d", k+1)
			}
			probes = append(probes, map[string]any{"name": name, "i": i, "j": j})
		}
		if len(probes) > 0 {
			flood["probes"] = probes
		}
	}
	attribution := "Flood simulated by OSI4IOT (local inertial shallow water)"
	if m.Attribution != "" {
		attribution += "; terrain: " + m.Attribution
	}
	geoSets = map[string]any{"name": fl.Set, "grid": g, "bounds": g.Bounds(), "corners": g.Corners(),
		"start": start.Format(time.RFC3339), "source": "osi4iot:hydro", "attribution": attribution}
	return flood, geoSets, nil
}
