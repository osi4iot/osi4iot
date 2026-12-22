package nodes

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"pipelines/geo"
)

// The Sensor field node (docs/mapas.md §7.3, M3): the platform's own sensors as a field. Its messages bring measured
// points (a list of them, or one point a message, known by its id); the node keeps the last value of each point in the
// digital twin's KV and, every period, the leader takes a snapshot of the points that are recent enough, interpolates
// each variable on a grid by inverse distance at every snapshot kept and saves them as a geo set of a slide.

const (
	sensorFieldMaxVariables = 8
	sensorFieldMaxPoints    = 200
	sensorFieldMaxTimes     = 500
	sensorFieldMaxSide      = 100
	// the state in the KV is kept under this size: the oldest snapshots go first
	sensorFieldMaxStateBytes = 700 << 10
)

var sensorFieldName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,63}$`)

// a variable: a scalar (path) or a vector from its speed and the direction it comes from
type sensorFieldVariable struct {
	Name          string `json:"name"`
	Path          string `json:"path"`
	DirectionPath string `json:"directionPath,omitempty"`
	Units         string `json:"units,omitempty"`
}

func (v sensorFieldVariable) vector() bool { return v.DirectionPath != "" }

type sensorFieldConfig struct {
	ListPath  string
	IdPath    string
	LonPath   string
	LatPath   string
	Variables []sensorFieldVariable
	// asset, point or points (the box of the points)
	Center      string
	Lon, Lat    float64
	RadiusKm    float64
	Cells       int
	Power       float64
	InfluenceKm float64
	MaxAge      time.Duration
	Period      time.Duration
	KeepTimes   int
	Slide       string
	Set         string
}

func parseSensorFieldConfig(settings map[string]any) (*sensorFieldConfig, error) {
	c := &sensorFieldConfig{
		ListPath:    settingString(settings, "listPath", ""),
		IdPath:      settingString(settings, "idPath", "id"),
		LonPath:     settingString(settings, "lonPath", "lon"),
		LatPath:     settingString(settings, "latPath", "lat"),
		Center:      settingString(settings, "center", "points"),
		Lon:         settingNumber(settings, "lon", math.NaN()),
		Lat:         settingNumber(settings, "lat", math.NaN()),
		RadiusKm:    settingNumber(settings, "radiusKm", 5),
		Cells:       int(settingNumber(settings, "cells", 40)),
		Power:       settingNumber(settings, "power", 2),
		InfluenceKm: settingNumber(settings, "influenceKm", 0),
		MaxAge:      time.Duration(settingNumber(settings, "maxAgeMinutes", 60) * float64(time.Minute)),
		Period:      time.Duration(settingNumber(settings, "everyMinutes", 10) * float64(time.Minute)),
		KeepTimes:   int(settingNumber(settings, "keepTimes", 48)),
		Slide:       settingString(settings, "slide", ""),
		Set:         settingString(settings, "set", "sensors"),
	}
	if raw, ok := settings["variables"]; ok {
		data, _ := json.Marshal(raw)
		if err := json.Unmarshal(data, &c.Variables); err != nil {
			return nil, errors.New("the variables are a list of {name, path, units, directionPath}")
		}
	}
	if len(c.Variables) == 0 || len(c.Variables) > sensorFieldMaxVariables {
		return nil, fmt.Errorf("from 1 to %d variables", sensorFieldMaxVariables)
	}
	seen := map[string]bool{}
	for i, v := range c.Variables {
		c.Variables[i].Name, c.Variables[i].Path = strings.TrimSpace(v.Name), strings.TrimSpace(v.Path)
		c.Variables[i].DirectionPath, c.Variables[i].Units = strings.TrimSpace(v.DirectionPath), strings.TrimSpace(v.Units)
		v = c.Variables[i]
		if !sensorFieldName.MatchString(v.Name) || seen[v.Name] {
			return nil, fmt.Errorf("the variable %q needs a name of its own (a letter, then letters, digits and _)", v.Name)
		}
		seen[v.Name] = true
		if v.Path == "" || len(v.Units) > 20 {
			return nil, fmt.Errorf("the variable %s needs the path of its value (and units of 20 characters at most)", v.Name)
		}
	}
	if c.LonPath == "" || c.LatPath == "" {
		return nil, errors.New("the paths of the longitude and the latitude are needed")
	}
	switch c.Center {
	case "points", "asset":
	case "point":
		if math.IsNaN(c.Lon) || math.IsNaN(c.Lat) || math.Abs(c.Lon) > 180 || math.Abs(c.Lat) > 85 {
			return nil, errors.New("the point needs its longitude and latitude")
		}
	default:
		return nil, errors.New(`the grid is around "points", the "asset" or a "point"`)
	}
	if c.Center != "points" && (c.RadiusKm < 0.05 || c.RadiusKm > 500) {
		return nil, errors.New("the radius is from 0.05 to 500 km")
	}
	if c.Cells < 2 || c.Cells > sensorFieldMaxSide {
		return nil, fmt.Errorf("the grid has from 2 to %d cells a side", sensorFieldMaxSide)
	}
	if c.Power <= 0 || c.Power > 10 || c.InfluenceKm < 0 || c.InfluenceKm > 1000 {
		return nil, errors.New("the power is from 0 to 10, and the radius of influence from 0 (all the points) to 1000 km")
	}
	if c.MaxAge < time.Minute || c.MaxAge > 30*24*time.Hour {
		return nil, errors.New("a point is old after 1 minute to 30 days")
	}
	if c.Period < time.Minute || c.Period > 7*24*time.Hour {
		return nil, errors.New("a snapshot every minute at least, and every week at most")
	}
	if c.KeepTimes < 1 || c.KeepTimes > sensorFieldMaxTimes {
		return nil, fmt.Errorf("it keeps from 1 to %d snapshots", sensorFieldMaxTimes)
	}
	if c.Slide != "" && !weatherSlide.MatchString(c.Slide) {
		return nil, errors.New("the slide is the id of a slide of the Viewer")
	}
	if !geo.SetName.MatchString(c.Set) {
		return nil, errors.New("the name of the set has letters, digits, _ and -, at most 40")
	}
	return c, nil
}

// columns of the values of a variable (a vector: u and v)
func (v sensorFieldVariable) columns() []string {
	if v.vector() {
		return []string{v.Name + ".u", v.Name + ".v"}
	}
	return []string{v.Name}
}

// a point measured: its position, when, and its values by column
type sensorFieldPoint struct {
	Lon    float64            `json:"lon"`
	Lat    float64            `json:"lat"`
	At     int64              `json:"at,omitempty"`
	Values map[string]float64 `json:"values"`
}

type sensorFieldSnapshot struct {
	T      int64              `json:"t"`
	Points []sensorFieldPoint `json:"points"`
}

// the state in the KV: the last of each point, and the snapshots
type sensorFieldState struct {
	Points  map[string]sensorFieldPoint `json:"points"`
	History []sensorFieldSnapshot       `json:"history"`
	Last    int64                       `json:"last"`
}

// pointsOf reads the points of a message: the items of its list (or the message itself), each with its id
func (c *sensorFieldConfig) pointsOf(topic string, payload map[string]any, at time.Time) (map[string]sensorFieldPoint, int) {
	var items []map[string]any
	if c.ListPath == "" {
		items = []map[string]any{payload}
	} else if list, ok := lookupPath(topic, payload, c.ListPath); ok {
		if array, ok := list.([]any); ok {
			for _, item := range array {
				if m, ok := item.(map[string]any); ok {
					items = append(items, m)
				}
			}
		}
	}
	out := map[string]sensorFieldPoint{}
	skipped := 0
	for _, item := range items {
		lonValue, ok1 := lookupPath(topic, item, c.LonPath)
		latValue, ok2 := lookupPath(topic, item, c.LatPath)
		lon, ok3 := toNumber(lonValue)
		lat, ok4 := toNumber(latValue)
		if !ok1 || !ok2 || !ok3 || !ok4 || math.Abs(lon) > 180 || math.Abs(lat) > 85 {
			skipped++
			continue
		}
		id := ""
		if v, ok := lookupPath(topic, item, c.IdPath); ok {
			id = strings.TrimSpace(fmt.Sprint(v))
		}
		if id == "" || id == "<nil>" {
			// without an id, a message alone is its topic; an item of a list, its position
			if c.ListPath == "" {
				id = topic
			} else {
				id = fmt.Sprintf("%.6f,%.6f", lon, lat)
			}
		}
		p := sensorFieldPoint{Lon: lon, Lat: lat, At: at.UnixMilli(), Values: map[string]float64{}}
		for _, v := range c.Variables {
			raw, ok := lookupPath(topic, item, v.Path)
			x, isNumber := toNumber(raw)
			if !ok || !isNumber || math.IsNaN(x) || math.IsInf(x, 0) {
				continue
			}
			if !v.vector() {
				p.Values[v.Name] = x
				continue
			}
			rawDir, ok := lookupPath(topic, item, v.DirectionPath)
			from, isNumber := toNumber(rawDir)
			if !ok || !isNumber || math.IsNaN(from) {
				continue
			}
			rad := from * math.Pi / 180
			p.Values[v.Name+".u"], p.Values[v.Name+".v"] = -x*math.Sin(rad), -x*math.Cos(rad)
		}
		if len(p.Values) == 0 {
			skipped++
			continue
		}
		out[id] = p
	}
	return out, skipped
}

// add puts the points of a message in the state (the most points kept: the newest)
func (s *sensorFieldState) add(points map[string]sensorFieldPoint) {
	if s.Points == nil {
		s.Points = map[string]sensorFieldPoint{}
	}
	for id, p := range points {
		old, ok := s.Points[id]
		if ok {
			// a message with only some of the values keeps the others
			for k, v := range old.Values {
				if _, has := p.Values[k]; !has {
					p.Values[k] = v
				}
			}
		}
		s.Points[id] = p
	}
	if len(s.Points) > sensorFieldMaxPoints {
		ids := make([]string, 0, len(s.Points))
		for id := range s.Points {
			ids = append(ids, id)
		}
		sort.Slice(ids, func(i, j int) bool { return s.Points[ids[i]].At > s.Points[ids[j]].At })
		for _, id := range ids[sensorFieldMaxPoints:] {
			delete(s.Points, id)
		}
	}
}

// snapshot takes the points no older than maxAge as the snapshot of t, and keeps the last keep snapshots (and fewer,
// when the state would be too large)
func (s *sensorFieldState) snapshot(t time.Time, maxAge time.Duration, keep int) int {
	var points []sensorFieldPoint
	for id, p := range s.Points {
		if t.Sub(time.UnixMilli(p.At)) > maxAge {
			delete(s.Points, id)
			continue
		}
		points = append(points, sensorFieldPoint{Lon: p.Lon, Lat: p.Lat, Values: p.Values})
	}
	slices.SortFunc(points, func(a, b sensorFieldPoint) int {
		if a.Lon != b.Lon {
			return int(math.Copysign(1, a.Lon-b.Lon))
		}
		return int(math.Copysign(1, a.Lat-b.Lat))
	})
	s.Last = t.UnixMilli()
	if len(points) > 0 {
		s.History = append(s.History, sensorFieldSnapshot{T: t.UnixMilli(), Points: points})
	}
	if len(s.History) > keep {
		s.History = s.History[len(s.History)-keep:]
	}
	for len(s.History) > 1 {
		data, _ := json.Marshal(s)
		if len(data) <= sensorFieldMaxStateBytes {
			break
		}
		s.History = s.History[1:]
	}
	return len(points)
}

// grid is the grid of the set: around the asset or a point, or over the box of all the points kept (a tenth wider)
func (c *sensorFieldConfig) grid(history []sensorFieldSnapshot, assetLon, assetLat float64) (geo.Grid, error) {
	switch c.Center {
	case "point":
		return geo.Around(c.Lon, c.Lat, c.RadiusKm*1000, c.Cells, c.Cells)
	case "asset":
		return geo.Around(assetLon, assetLat, c.RadiusKm*1000, c.Cells, c.Cells)
	}
	w, s, e, n := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for _, snap := range history {
		for _, p := range snap.Points {
			w, s, e, n = math.Min(w, p.Lon), math.Min(s, p.Lat), math.Max(e, p.Lon), math.Max(n, p.Lat)
		}
	}
	if math.IsInf(w, 1) {
		return geo.Grid{}, errors.New("no points yet")
	}
	// at least some 200 m, and a tenth more on each side
	minimum := 0.002
	if e-w < minimum {
		w, e = (w+e)/2-minimum/2, (w+e)/2+minimum/2
	}
	if n-s < minimum {
		s, n = (s+n)/2-minimum/2, (s+n)/2+minimum/2
	}
	padX, padY := (e-w)/10, (n-s)/10
	w, e, s, n = math.Max(w-padX, -180), math.Min(e+padX, 180), math.Max(s-padY, -85), math.Min(n+padY, 85)
	// square cells on the ground: the cells go to the longer side
	scale := math.Cos((s + n) / 2 * math.Pi / 180)
	width, height := (e-w)*scale, n-s
	nx, ny := c.Cells, c.Cells
	if width > height {
		ny = max(2, int(math.Round(float64(c.Cells)*height/width)))
	} else {
		nx = max(2, int(math.Round(float64(c.Cells)*width/height)))
	}
	dx, dy := (e-w)/float64(nx), (n-s)/float64(ny)
	return geo.Grid{CRS: geo.LonLat, Origin: [2]float64{w + dx/2, s + dy/2}, Dx: dx, Dy: dy, Nx: nx, Ny: ny}, nil
}

// set is the geo set of the snapshots
func (c *sensorFieldConfig) set(g geo.Grid, history []sensorFieldSnapshot, issued time.Time) (*geo.Set, error) {
	if len(history) == 0 {
		return nil, errors.New("no snapshots yet")
	}
	s := &geo.Set{Name: c.Set, Source: "sensors", Issued: issued.UTC().Truncate(time.Second), Grid: g, Values: map[string][][]float32{}}
	for _, snap := range history {
		s.Times = append(s.Times, time.UnixMilli(snap.T).UTC())
	}
	for _, v := range c.Variables {
		variable := geo.Variable{Name: v.Name, Units: v.Units, Kind: geo.Scalar}
		if v.vector() {
			variable.Kind, variable.Components = geo.Vector, []string{"u", "v"}
		}
		s.Variables = append(s.Variables, variable)
		for _, col := range v.columns() {
			s.Values[col] = make([][]float32, len(history))
			for t, snap := range history {
				var points []geo.Point
				for _, p := range snap.Points {
					if x, ok := p.Values[col]; ok {
						points = append(points, geo.Point{Lon: p.Lon, Lat: p.Lat, Value: x})
					}
				}
				values, err := geo.IDW(g, points, c.Power, c.InfluenceKm*1000)
				if err != nil {
					values = make([]float32, g.Cells())
					for i := range values {
						values[i] = float32(math.NaN())
					}
				}
				s.Values[col][t] = values
			}
		}
	}
	return s, s.Validate()
}
