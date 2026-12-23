package nodes

// The type wind of the FEM Runner node (docs/mapas.md §9.4): the wind of a forecast or of some anemometers adjusted to
// the terrain of a geo set of the node's slide by fem_runner (package wind of fem_go_lib, a mass-consistent model). The
// node reads the terrain, puts the winds of the message on it and sends the job; fem_runner leaves the geo set <set> in
// the slide, a vector wind_<h>m for each height above the ground, that the field and vectors layers of the Map panel
// show; the end message carries the wind at the probes (result.json), for the alarms. This file is the logic without
// the bucket: the model and the geo set of a message.
//
// The winds come from:
//   - the message of a Weather node (payload.series with time, wind_10m_speed and wind_10m_direction, at payload.lon and
//     payload.lat): the forecast at its centre, at 10 m;
//   - or payload.wind.times: [{time, stations: [{lon, lat, height, speed, direction}]}], own anemometers (speed in m/s,
//     the direction it comes from in degrees, height above the ground in m, 10 if not given).
//
// payload.wind, all optional (the settings give the rest): {times, probes: [{name, lon, lat}], hours, roughness,
// heights, layers, verticalWeight, terrainSet, terrainVariable, windSet}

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

	"pipelines/geo"
)

const (
	// as wind.MaxTimes, wind.MaxHeights, wind.MaxNodes and geoset.MaxValues of fem_go_lib, checked before the terrain
	// is sent
	windMaxTimes    = 500
	windMaxHeights  = 8
	windMaxNodes    = 3_000_000
	windMaxValues   = 50_000_000
	windMaxStations = 1000
	windMaxProbes   = 100
)

type windConfig struct {
	TerrainSet      string
	TerrainVariable string
	Set             string    // the name of the geo set of the results
	Roughness       float64   // z0 (m)
	Heights         []float64 // above the ground (m)
	Layers          int
	VerticalWeight  float64
	Hours           float64 // of a forecast, those from the hour before now
}

func parseWindConfig(settings map[string]any) (windConfig, error) {
	w := windConfig{
		TerrainSet:      settingString(settings, "terrainSet", "terrain"),
		TerrainVariable: settingString(settings, "terrainVariable", "elevation"),
		Set:             settingString(settings, "windSet", "wind"),
		Roughness:       settingNumber(settings, "roughness", 0.1),
		Layers:          int(settingNumber(settings, "layers", 20)),
		VerticalWeight:  settingNumber(settings, "verticalWeight", 1),
		Hours:           settingNumber(settings, "windHours", 48),
	}
	heights, err := parseWindHeights(settingString(settings, "windHeights", "10"))
	if err != nil {
		return w, err
	}
	w.Heights = heights
	return w, w.check()
}

// parseWindHeights reads heights written as "10, 50"
func parseWindHeights(text string) ([]float64, error) {
	var out []float64
	for _, part := range strings.FieldsFunc(text, func(r rune) bool { return r == ',' || r == ';' || r == ' ' }) {
		h, err := strconv.ParseFloat(part, 64)
		if err != nil {
			return nil, fmt.Errorf("the heights of the wind are numbers in metres: %q", part)
		}
		out = append(out, h)
	}
	return out, nil
}

func (w windConfig) check() error {
	switch {
	case !geo.SetName.MatchString(w.TerrainSet):
		return errors.New("the terrain is a geo set of the slide: its name has letters, digits, _ and -")
	case !geoVariablePattern.MatchString(w.TerrainVariable):
		return errors.New("the variable of the terrain has letters, digits and _")
	case !floodSetName(w.Set):
		return errors.New("the geo set of the wind has a name of letters, digits, _ and -, at most 36")
	case !(w.Roughness > 0 && w.Roughness <= 3):
		return errors.New("the roughness length z0 is from 0 to 3 m (0.03 open land, 0.1 crops, 0.5 town, 1 forest)")
	case w.Layers < 4 || w.Layers > 60:
		return errors.New("the mesh of the wind has from 4 to 60 layers")
	case !(w.VerticalWeight >= 0.1 && w.VerticalWeight <= 10):
		return errors.New("the vertical weight is from 0.1 to 10 (1: neutral; more, a stable air that goes round the hills)")
	case !(w.Hours >= 1 && w.Hours <= 24*16):
		return errors.New("the hours of a forecast are from 1 to 384")
	case len(w.Heights) == 0 || len(w.Heights) > windMaxHeights:
		return fmt.Errorf("from 1 to %d heights of the wind", windMaxHeights)
	}
	for k, h := range w.Heights {
		if !(h >= 1 && h <= 1000) || (k > 0 && h <= w.Heights[k-1]) {
			return errors.New("the heights of the wind are from 1 to 1000 m above the ground, growing")
		}
	}
	return nil
}

// windStation is a wind at a point
type windStation struct {
	Lon, Lat, Height, Speed, Direction float64
}

type windTime struct {
	At       time.Time
	Stations []windStation
}

type windProbe struct {
	Name     string
	Lon, Lat float64
}

// windRequest is what a message asks of a wind, over the settings
type windRequest struct {
	w      windConfig
	times  []windTime
	probes []windProbe
}

func number(v any) (float64, bool) {
	n, ok := v.(float64)
	return n, ok && !math.IsNaN(n) && !math.IsInf(n, 0)
}

func readWindRequest(w windConfig, payload map[string]any, now time.Time) (*windRequest, error) {
	req := map[string]any{}
	if v, ok := payload["wind"]; ok {
		m, ok := v.(map[string]any)
		if !ok {
			return nil, errors.New("payload.wind is an object: {times, probes, hours, roughness, heights…}")
		}
		req = m
	}
	known := []string{"times", "probes", "hours", "roughness", "heights", "layers", "verticalWeight", "terrainSet", "terrainVariable", "windSet"}
	for k := range req {
		if !slices.Contains(known, k) {
			return nil, fmt.Errorf("payload.wind.%s is not known: %s", k, strings.Join(known, ", "))
		}
	}
	for key, dst := range map[string]*float64{"hours": &w.Hours, "roughness": &w.Roughness, "verticalWeight": &w.VerticalWeight} {
		if v, ok := req[key]; ok {
			n, ok := number(v)
			if !ok {
				return nil, fmt.Errorf("payload.wind.%s is a number", key)
			}
			*dst = n
		}
	}
	if v, ok := req["layers"]; ok {
		n, ok := number(v)
		if !ok || n != math.Trunc(n) {
			return nil, errors.New("payload.wind.layers is a whole number")
		}
		w.Layers = int(n)
	}
	for key, dst := range map[string]*string{"terrainSet": &w.TerrainSet, "terrainVariable": &w.TerrainVariable, "windSet": &w.Set} {
		if v, ok := req[key]; ok {
			s, ok := v.(string)
			if !ok {
				return nil, fmt.Errorf("payload.wind.%s is a text", key)
			}
			*dst = s
		}
	}
	if v, ok := req["heights"]; ok {
		list, ok := v.([]any)
		if !ok {
			return nil, errors.New("payload.wind.heights is a list of heights in metres")
		}
		w.Heights = nil
		for _, x := range list {
			h, ok := number(x)
			if !ok {
				return nil, errors.New("payload.wind.heights is a list of heights in metres")
			}
			w.Heights = append(w.Heights, h)
		}
	}
	if err := w.check(); err != nil {
		return nil, err
	}
	r := &windRequest{w: w}
	var err error
	if v, ok := req["times"]; ok {
		r.times, err = readWindTimes(v)
	} else {
		r.times, err = windForecast(payload, now, w.Hours)
	}
	if err != nil {
		return nil, err
	}
	if v, ok := req["probes"]; ok {
		list, ok := v.([]any)
		if !ok || len(list) > windMaxProbes {
			return nil, fmt.Errorf("payload.wind.probes is a list of at most %d: [{name, lon, lat}]", windMaxProbes)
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
	return r, nil
}

// readWindTimes reads payload.wind.times
func readWindTimes(v any) ([]windTime, error) {
	list, ok := v.([]any)
	if !ok || len(list) == 0 || len(list) > windMaxTimes {
		return nil, fmt.Errorf("payload.wind.times is a list of 1 to %d times: [{time, stations: [{lon, lat, height, speed, direction}]}]", windMaxTimes)
	}
	var out []windTime
	for k, item := range list {
		m, _ := item.(map[string]any)
		text, _ := m["time"].(string)
		at, err := time.Parse(time.RFC3339, text)
		if err != nil {
			return nil, fmt.Errorf("the time %d of the wind has no time (RFC 3339)", k+1)
		}
		stations, _ := m["stations"].([]any)
		if len(stations) == 0 || len(stations) > windMaxStations {
			return nil, fmt.Errorf("the time %d of the wind has from 1 to %d stations", k+1, windMaxStations)
		}
		t := windTime{At: at.UTC()}
		for s, item := range stations {
			st, _ := item.(map[string]any)
			lon, okLon := number(st["lon"])
			lat, okLat := number(st["lat"])
			speed, okSpeed := number(st["speed"])
			dir, okDir := number(st["direction"])
			if !okLon || !okLat || !okSpeed || !okDir {
				return nil, fmt.Errorf("the station %d of the time %d needs lon, lat, speed (m/s) and direction (degrees it comes from)", s+1, k+1)
			}
			height := 10.0
			if h, ok := number(st["height"]); ok {
				height = h
			}
			t.Stations = append(t.Stations, windStation{Lon: lon, Lat: lat, Height: height, Speed: speed, Direction: dir})
		}
		out = append(out, t)
	}
	slices.SortFunc(out, func(a, b windTime) int { return a.At.Compare(b.At) })
	for k := 1; k < len(out); k++ {
		if !out[k].At.After(out[k-1].At) {
			return nil, fmt.Errorf("two times of the wind are the same: %s", out[k].At.Format(time.RFC3339))
		}
	}
	return out, nil
}

// windForecast reads the wind at 10 m of the message of a Weather node, from the hour before now and for some hours
func windForecast(payload map[string]any, now time.Time, hours float64) ([]windTime, error) {
	series, _ := payload["series"].(map[string]any)
	lon, okLon := number(payload["lon"])
	lat, okLat := number(payload["lat"])
	times, _ := series["time"].([]any)
	speeds, _ := series["wind_10m_speed"].([]any)
	dirs, _ := series["wind_10m_direction"].([]any)
	if !okLon || !okLat || len(times) == 0 || len(speeds) != len(times) || len(dirs) != len(times) {
		return nil, errors.New("the wind needs the message of a Weather node with the variable wind_10m (series.time, series.wind_10m_speed and series.wind_10m_direction at lon, lat), or payload.wind.times")
	}
	from, to := now.Add(-time.Hour), now.Add(time.Duration(hours*float64(time.Hour)))
	var out []windTime
	for k := range times {
		text, _ := times[k].(string)
		at, err := time.Parse(time.RFC3339, text)
		speed, okSpeed := number(speeds[k])
		dir, okDir := number(dirs[k])
		if err != nil || !okSpeed || !okDir || at.Before(from) || at.After(to) {
			continue
		}
		if len(out) > 0 && !at.After(out[len(out)-1].At) {
			continue
		}
		out = append(out, windTime{At: at.UTC(), Stations: []windStation{{Lon: lon, Lat: lat, Height: 10, Speed: speed, Direction: dir}}})
		if len(out) == windMaxTimes {
			break
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("the forecast has no wind from %s to %s", from.Format(time.RFC3339), to.Format(time.RFC3339))
	}
	return out, nil
}

// windJob is the wind and the geo set of a job (POST /fem_job: wind, geo) on a terrain
func (wr *windRequest) windJob(terrain floodTerrain) (model, geoSet map[string]any, err error) {
	w := wr.w
	m := terrain.Manifest
	g := m.Grid
	if g.CRS == geo.LonLat || math.Abs(g.Dx-g.Dy) > 1e-6*g.Dx {
		return nil, nil, fmt.Errorf("the terrain %s is not on a grid of square cells in metres (the Raster node saves one)", w.TerrainSet)
	}
	if len(terrain.Elevation) != g.Cells() {
		return nil, nil, fmt.Errorf("the terrain has %d values for %d cells", len(terrain.Elevation), g.Cells())
	}
	if nodes := g.Cells() * (w.Layers + 1); nodes > windMaxNodes {
		return nil, nil, fmt.Errorf("the terrain %s has %d cells: with %d layers the mesh of the wind would have %d nodes, at most %d (a coarser terrain or fewer layers)",
			w.TerrainSet, g.Cells(), w.Layers, nodes, windMaxNodes)
	}
	if values := 2 * len(w.Heights) * len(wr.times) * g.Cells(); values > windMaxValues {
		return nil, nil, fmt.Errorf("%d times of %d heights on %d cells do not fit in a geo set: fewer hours or heights", len(wr.times), len(w.Heights), g.Cells())
	}
	elevation := make([]any, len(terrain.Elevation))
	some := false
	for k, z := range terrain.Elevation {
		if !math.IsNaN(float64(z)) {
			elevation[k] = float64(z)
			some = true
		}
	}
	if !some {
		return nil, nil, fmt.Errorf("the terrain %s has no elevation", w.TerrainSet)
	}
	// x and y in metres from the centre of the cell (0, 0)
	xy := func(lon, lat float64) (float64, float64) {
		fi, fj, _ := g.Index(lon, lat)
		return fi * g.Dx, fj * g.Dy
	}
	start := wr.times[0].At
	var times []map[string]any
	for _, t := range wr.times {
		var stations []map[string]any
		for _, s := range t.Stations {
			x, y := xy(s.Lon, s.Lat)
			stations = append(stations, map[string]any{"x": x, "y": y, "height": s.Height, "speed": s.Speed, "direction": s.Direction})
		}
		times = append(times, map[string]any{"t": t.At.Sub(start).Seconds(), "stations": stations})
	}
	model = map[string]any{"nx": g.Nx, "ny": g.Ny, "dx": g.Dx, "elevation": elevation, "roughness": w.Roughness,
		"layers": w.Layers, "verticalWeight": w.VerticalWeight, "heights": w.Heights, "times": times}
	if len(wr.probes) > 0 {
		var probes []map[string]any
		for _, p := range wr.probes {
			x, y := xy(p.Lon, p.Lat)
			probes = append(probes, map[string]any{"name": p.Name, "x": x, "y": y})
		}
		model["probes"] = probes
	}
	attribution := "Wind adjusted to the terrain by OSI4IOT (mass-consistent)"
	if m.Attribution != "" {
		attribution += "; terrain: " + m.Attribution
	}
	geoSet = map[string]any{"name": w.Set, "grid": g, "bounds": g.Bounds(), "corners": g.Corners(),
		"start": start.Format(time.RFC3339), "source": "osi4iot:wind", "attribution": attribution}
	return model, geoSet, nil
}

// windHash identifies the winds and settings of a job, so that a forecast that does not change sends nothing
func windHash(model, geoSet map[string]any) string {
	copyOf := map[string]any{"start": geoSet["start"], "set": geoSet["name"]}
	for k, v := range model {
		if k != "elevation" {
			copyOf[k] = v
		}
	}
	data, _ := json.Marshal(copyOf)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:8])
}
