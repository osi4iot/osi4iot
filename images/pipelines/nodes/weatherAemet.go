package nodes

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"pipelines/geo"
)

// AEMET OpenData (docs/mapas.md §5.1, §5.2) for the Weather node: the hourly observation of the stations near the
// centre (the last 12 hours), interpolated on the grid, and the warnings of adverse weather (CAP 1.2 of Meteoalerta)
// of an area, with the level at the centre. Every request takes the key that the organization may use (that of its account) and
// answers {descripcion, estado, datos, metadatos}: the data are at the address of datos.

const (
	aemetBase = "https://opendata.aemet.es/opendata/api"
	// the stations that make the field: those within this distance of the centre (and the radius), the nearest first
	aemetStationsMargin = 25000.0
	aemetMaxStations    = 40
	// fewer stations than these make no field (one station would colour the whole grid with its value)
	aemetMinStations = 3
	// the most a datos may be
	aemetMaxBytes = 64 << 20
)

// AEMET's areas of the warnings
var aemetAreas = []string{"esp", "61", "62", "63", "64", "65", "66", "67", "68", "69", "70", "71", "72", "73", "74", "75", "76", "77", "78", "79"}

// a variable of the observation: its fields in the data of AEMET
type aemetVariable struct {
	name   string
	units  string
	fields []string
	vector bool
}

var aemetVariables = []aemetVariable{
	{name: "temperature_2m", units: "°C", fields: []string{"ta"}},
	{name: "dew_point_2m", units: "°C", fields: []string{"tpr"}},
	{name: "relative_humidity_2m", units: "%", fields: []string{"hr"}},
	{name: "precipitation", units: "mm", fields: []string{"prec"}},
	{name: "pressure", units: "hPa", fields: []string{"pres"}},
	{name: "pressure_msl", units: "hPa", fields: []string{"pres_nmar"}},
	{name: "wind_10m", units: "m/s", fields: []string{"vv", "dv"}, vector: true},
	{name: "wind_gusts_10m", units: "m/s", fields: []string{"vmax"}},
	{name: "snow_depth", units: "cm", fields: []string{"nieve"}},
}

// aemetEnvelope reads the first answer of AEMET: the address of its data, or why there are none.
func aemetEnvelope(status int, data []byte) (string, error) {
	var answer struct {
		Descripcion string `json:"descripcion"`
		Estado      int    `json:"estado"`
		Datos       string `json:"datos"`
	}
	if err := json.Unmarshal(utf8Text(data), &answer); err != nil {
		if status == 429 {
			return "", errors.New("AEMET: too many requests (its limit is per minute)")
		}
		return "", fmt.Errorf("AEMET answered %d and something that is not its JSON", status)
	}
	switch {
	case answer.Estado == 401 || status == 401:
		return "", errors.New("AEMET: the key of the organization is not valid (Account admin › Providers)")
	case answer.Estado == 429 || status == 429:
		return "", errors.New("AEMET: too many requests (its limit is per minute)")
	case answer.Estado != 200 || answer.Datos == "":
		return "", fmt.Errorf("AEMET: %s (%d)", strings.TrimSpace(answer.Descripcion), answer.Estado)
	case !strings.HasPrefix(answer.Datos, "https://"):
		return "", errors.New("AEMET gave an address of its data that is not https")
	}
	return answer.Datos, nil
}

// the differences of ISO-8859-15 with Latin-1
var latin9 = map[byte]rune{0xA4: '€', 0xA6: 'Š', 0xA8: 'š', 0xB4: 'Ž', 0xB8: 'ž', 0xBC: 'Œ', 0xBD: 'œ', 0xBE: 'Ÿ'}

// utf8Text is a text of AEMET in UTF-8: its data come in ISO-8859-15 (and some in UTF-8)
func utf8Text(data []byte) []byte {
	if utf8.Valid(data) {
		return data
	}
	var out bytes.Buffer
	out.Grow(len(data) + len(data)/8)
	for _, b := range data {
		if r, ok := latin9[b]; ok {
			out.WriteRune(r)
		} else {
			out.WriteRune(rune(b))
		}
	}
	return out.Bytes()
}

// ---- observation ----

// aemetRecord is an hour of a station: its fields as AEMET gives them (numbers, and the texts idema, ubi, fint)
type aemetRecord map[string]any

func (r aemetRecord) number(field string) float64 {
	switch v := r[field].(type) {
	case float64:
		return v
	case string:
		if f, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil {
			return f
		}
	}
	return math.NaN()
}

func (r aemetRecord) text(field string) string {
	if s, ok := r[field].(string); ok {
		return strings.TrimSpace(s)
	}
	return ""
}

// aemetTime reads fint: 2026-12-22T10:00:00 in UTC (with or without a zone)
func aemetTime(text string) (time.Time, bool) {
	for _, layout := range []string{time.RFC3339, "2006-01-02T15:04:05-0700", "2006-01-02T15:04:05", "2006-01-02T15:04"} {
		if t, err := time.Parse(layout, text); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

func parseAemetObservation(data []byte) ([]aemetRecord, error) {
	var records []aemetRecord
	if err := json.Unmarshal(utf8Text(data), &records); err != nil {
		return nil, fmt.Errorf("AEMET gave an observation that is not a list: %w", err)
	}
	return records, nil
}

// aemetStation is a station near the centre with its hours
type aemetStation struct {
	id, name      string
	lon, lat, alt float64
	distance      float64
	hours         map[time.Time]aemetRecord
}

// aemetStations are the stations within the radius and the margin of the centre, the nearest first
func aemetStations(records []aemetRecord, lon, lat, radius float64) []*aemetStation {
	byId := map[string]*aemetStation{}
	reach := radius + aemetStationsMargin
	for _, r := range records {
		id := r.text("idema")
		slon, slat := r.number("lon"), r.number("lat")
		at, ok := aemetTime(r.text("fint"))
		if id == "" || !ok || math.IsNaN(slon) || math.IsNaN(slat) {
			continue
		}
		d := geo.Distance(lon, lat, slon, slat)
		if d > reach {
			continue
		}
		s := byId[id]
		if s == nil {
			s = &aemetStation{id: id, name: r.text("ubi"), lon: slon, lat: slat, alt: r.number("alt"), distance: d, hours: map[time.Time]aemetRecord{}}
			byId[id] = s
		}
		s.hours[at] = r
	}
	stations := make([]*aemetStation, 0, len(byId))
	for _, s := range byId {
		stations = append(stations, s)
	}
	slices.SortFunc(stations, func(a, b *aemetStation) int {
		if a.distance != b.distance {
			return int(math.Copysign(1, a.distance-b.distance))
		}
		return strings.Compare(a.id, b.id)
	})
	if len(stations) > aemetMaxStations {
		stations = stations[:aemetMaxStations]
	}
	return stations
}

// the value of a variable in an hour of a station: a vector as u, v (from the speed and the direction it comes from)
func aemetValue(r aemetRecord, v aemetVariable) []float64 {
	if !v.vector {
		return []float64{r.number(v.fields[0])}
	}
	speed, from := r.number(v.fields[0]), r.number(v.fields[1])
	if speed == 0 && (math.IsNaN(from) || from == 0) {
		return []float64{0, 0}
	}
	rad := from * math.Pi / 180
	return []float64{-speed * math.Sin(rad), -speed * math.Cos(rad)}
}

func (c *weatherConfig) aemetVariables() []aemetVariable {
	var out []aemetVariable
	for _, v := range c.Variables {
		if i := slices.IndexFunc(aemetVariables, func(a aemetVariable) bool { return a.name == v.name }); i >= 0 {
			out = append(out, aemetVariables[i])
		}
	}
	return out
}

// aemetObservationSet is the field of the stations at each hour (inverse distance), or why there is none
func (c *weatherConfig) aemetObservationSet(g geo.Grid, stations []*aemetStation, issued time.Time) (*geo.Set, string, error) {
	if len(stations) < aemetMinStations {
		return nil, fmt.Sprintf("only %d AEMET stations near the centre: no field is made with fewer than %d", len(stations), aemetMinStations), nil
	}
	hours := map[time.Time]bool{}
	for _, s := range stations {
		for t := range s.hours {
			hours[t] = true
		}
	}
	times := make([]time.Time, 0, len(hours))
	for t := range hours {
		times = append(times, t)
	}
	slices.SortFunc(times, func(a, b time.Time) int { return a.Compare(b) })
	s := &geo.Set{Name: c.Set, Source: "aemet:observation", Issued: issued.UTC().Truncate(time.Second), Grid: g, Times: times,
		Attribution: "© AEMET", Values: map[string][][]float32{}}
	for _, v := range c.aemetVariables() {
		variable := geo.Variable{Name: v.name, Units: v.units, Kind: geo.Scalar}
		if v.vector {
			variable.Kind, variable.Components = geo.Vector, []string{"u", "v"}
		}
		s.Variables = append(s.Variables, variable)
		columns := variable.Columns()
		for _, col := range columns {
			s.Values[col] = make([][]float32, len(times))
		}
		for ti, t := range times {
			points := make([][]geo.Point, len(columns))
			for _, st := range stations {
				r, ok := st.hours[t]
				if !ok {
					continue
				}
				for k, x := range aemetValue(r, v) {
					points[k] = append(points[k], geo.Point{Lon: st.lon, Lat: st.lat, Value: x})
				}
			}
			for k, col := range columns {
				values, err := geo.IDW(g, points[k], 2, 0)
				if err != nil {
					// no station had it at that time
					values = make([]float32, g.Cells())
					for i := range values {
						values[i] = float32(math.NaN())
					}
				}
				s.Values[col][ti] = values
			}
		}
	}
	return s, "", s.Validate()
}

// the stations for the message: their last hour, the nearest first
func aemetStationsPayload(stations []*aemetStation, variables []aemetVariable) []map[string]any {
	out := []map[string]any{}
	round := func(x float64) any {
		if math.IsNaN(x) {
			return nil
		}
		return math.Round(x*100) / 100
	}
	for _, s := range stations {
		var last time.Time
		for t := range s.hours {
			if t.After(last) {
				last = t
			}
		}
		r := s.hours[last]
		item := map[string]any{"id": s.id, "name": s.name, "lon": s.lon, "lat": s.lat, "alt": round(s.alt),
			"distanceKm": round(s.distance / 1000), "time": last.Format(time.RFC3339)}
		for _, v := range variables {
			if !v.vector {
				item[v.name] = round(r.number(v.fields[0]))
				continue
			}
			item[v.name+"_speed"], item[v.name+"_direction"] = round(r.number(v.fields[0])), round(r.number(v.fields[1]))
		}
		out = append(out, item)
	}
	return out
}

// ---- warnings (CAP 1.2) ----

type capAlert struct {
	Identifier string    `xml:"identifier"`
	Sent       string    `xml:"sent"`
	MsgType    string    `xml:"msgType"`
	Infos      []capInfo `xml:"info"`
}

type capInfo struct {
	Language    string     `xml:"language"`
	Event       string     `xml:"event"`
	Urgency     string     `xml:"urgency"`
	Severity    string     `xml:"severity"`
	Certainty   string     `xml:"certainty"`
	Onset       string     `xml:"onset"`
	Effective   string     `xml:"effective"`
	Expires     string     `xml:"expires"`
	Headline    string     `xml:"headline"`
	Description string     `xml:"description"`
	Instruction string     `xml:"instruction"`
	Parameters  []capValue `xml:"parameter"`
	Areas       []capArea  `xml:"area"`
}

type capValue struct {
	Name  string `xml:"valueName"`
	Value string `xml:"value"`
}

type capArea struct {
	Desc     string     `xml:"areaDesc"`
	Polygons []string   `xml:"polygon"`
	Geocodes []capValue `xml:"geocode"`
}

// a warning for the message
type aemetWarning struct {
	Id          string         `json:"id"`
	Event       string         `json:"event"`
	Level       string         `json:"level"`
	LevelNumber int            `json:"levelNumber"`
	Severity    string         `json:"severity"`
	Certainty   string         `json:"certainty"`
	Onset       string         `json:"onset,omitempty"`
	Expires     string         `json:"expires,omitempty"`
	Headline    string         `json:"headline,omitempty"`
	Description string         `json:"description,omitempty"`
	Instruction string         `json:"instruction,omitempty"`
	Phenomenon  string         `json:"phenomenon,omitempty"`
	Area        string         `json:"area"`
	Zone        string         `json:"zone,omitempty"`
	AtCenter    bool           `json:"atCenter"`
	polygons    [][][2]float64 // lon, lat
}

var warningLevels = map[string]struct {
	level  string
	number int
	color  string
}{
	"amarillo": {"yellow", 1, "#f5c400"},
	"naranja":  {"orange", 2, "#f08c00"},
	"rojo":     {"red", 3, "#e03131"},
	"Moderate": {"yellow", 1, "#f5c400"},
	"Severe":   {"orange", 2, "#f08c00"},
	"Extreme":  {"red", 3, "#e03131"},
}

// capFiles are the XML of a datos of warnings: a tar (or tar.gz) of them, or one alone
func capFiles(data []byte) ([][]byte, error) {
	if len(data) > 2 && data[0] == 0x1f && data[1] == 0x8b {
		z, err := gzip.NewReader(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		unzipped, err := io.ReadAll(io.LimitReader(z, aemetMaxBytes))
		if err != nil {
			return nil, err
		}
		data = unzipped
	}
	trimmed := bytes.TrimLeft(data, "\xef\xbb\xbf \t\r\n")
	if bytes.HasPrefix(trimmed, []byte("<")) {
		return [][]byte{trimmed}, nil
	}
	var files [][]byte
	r := tar.NewReader(bytes.NewReader(data))
	for {
		h, err := r.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("AEMET gave warnings that are not a tar of CAP files: %w", err)
		}
		if h.Typeflag != tar.TypeReg || !strings.HasSuffix(strings.ToLower(h.Name), ".xml") {
			continue
		}
		file, err := io.ReadAll(io.LimitReader(r, 4<<20))
		if err != nil {
			return nil, err
		}
		files = append(files, file)
	}
	return files, nil
}

// capPolygon reads "lat,lon lat,lon …" into a ring of lon, lat
func capPolygon(text string) [][2]float64 {
	var ring [][2]float64
	for pair := range strings.FieldsSeq(text) {
		latText, lonText, ok := strings.Cut(pair, ",")
		if !ok {
			return nil
		}
		lat, err1 := strconv.ParseFloat(latText, 64)
		lon, err2 := strconv.ParseFloat(lonText, 64)
		if err1 != nil || err2 != nil || math.Abs(lat) > 90 || math.Abs(lon) > 180 {
			return nil
		}
		ring = append(ring, [2]float64{lon, lat})
	}
	if len(ring) < 4 {
		return nil
	}
	return ring
}

func insideRing(ring [][2]float64, lon, lat float64) bool {
	inside := false
	for i, j := 0, len(ring)-1; i < len(ring); j, i = i, i+1 {
		xi, yi, xj, yj := ring[i][0], ring[i][1], ring[j][0], ring[j][1]
		if (yi > lat) != (yj > lat) && lon < (xj-xi)*(lat-yi)/(yj-yi)+xi {
			inside = !inside
		}
	}
	return inside
}

// parseAemetWarnings reads the CAP files: the warnings in force at now (not expired; not green), each area one
func parseAemetWarnings(files [][]byte, lon, lat float64, now time.Time) []aemetWarning {
	var out []aemetWarning
	seen := map[string]bool{}
	for _, file := range files {
		var alert capAlert
		if err := xml.Unmarshal(file, &alert); err != nil || alert.MsgType == "Cancel" || len(alert.Infos) == 0 {
			continue
		}
		// the Spanish text when there is one
		info := alert.Infos[0]
		for _, i := range alert.Infos {
			if strings.HasPrefix(strings.ToLower(i.Language), "es") {
				info = i
				break
			}
		}
		if expires, ok := aemetTime(info.Expires); ok && expires.Before(now) {
			continue
		}
		levelText, phenomenon := "", ""
		for _, p := range info.Parameters {
			switch {
			case strings.Contains(p.Name, "nivel"):
				levelText = strings.ToLower(strings.TrimSpace(p.Value))
			case strings.Contains(p.Name, "fenomeno"):
				phenomenon = strings.TrimSpace(p.Value)
			}
		}
		// the level of Meteoalerta decides (green: no warning); without it, the severity of CAP
		level, ok := warningLevels[levelText]
		if levelText == "" {
			level, ok = warningLevels[info.Severity]
		}
		if !ok {
			continue
		}
		for _, area := range info.Areas {
			w := aemetWarning{Id: alert.Identifier, Event: strings.TrimSpace(info.Event), Level: level.level, LevelNumber: level.number,
				Severity: info.Severity, Certainty: info.Certainty, Onset: info.Onset, Expires: info.Expires,
				Headline: strings.TrimSpace(info.Headline), Description: strings.TrimSpace(info.Description),
				Instruction: strings.TrimSpace(info.Instruction), Phenomenon: phenomenon, Area: strings.TrimSpace(area.Desc)}
			if w.Onset == "" {
				w.Onset = info.Effective
			}
			for _, g := range area.Geocodes {
				if strings.Contains(g.Name, "zona") {
					w.Zone = strings.TrimSpace(g.Value)
				}
			}
			key := w.Id + "|" + w.Zone + "|" + w.Area
			if seen[key] {
				continue
			}
			seen[key] = true
			for _, text := range area.Polygons {
				if ring := capPolygon(text); ring != nil {
					w.polygons = append(w.polygons, ring)
					if insideRing(ring, lon, lat) {
						w.AtCenter = true
					}
				}
			}
			out = append(out, w)
		}
	}
	slices.SortFunc(out, func(a, b aemetWarning) int {
		if a.LevelNumber != b.LevelNumber {
			return b.LevelNumber - a.LevelNumber
		}
		return strings.Compare(a.Onset, b.Onset)
	})
	return out
}

// the warnings as GeoJSON, with the colour of their level (the GeoJSON layer of the Map panel takes it)
func warningsGeoJSON(warnings []aemetWarning) map[string]any {
	features := []any{}
	for _, w := range warnings {
		for _, ring := range w.polygons {
			coordinates := make([][]float64, len(ring))
			for i, p := range ring {
				coordinates[i] = []float64{p[0], p[1]}
			}
			color := "#f5c400"
			for _, l := range warningLevels {
				if l.level == w.Level {
					color = l.color
				}
			}
			features = append(features, map[string]any{
				"type":     "Feature",
				"geometry": map[string]any{"type": "Polygon", "coordinates": [][][]float64{coordinates}},
				"properties": map[string]any{"label": w.Event, "level": w.Level, "levelNumber": w.LevelNumber, "color": color,
					"event": w.Event, "area": w.Area, "onset": w.Onset, "expires": w.Expires, "headline": w.Headline},
			})
		}
	}
	return map[string]any{"type": "FeatureCollection", "features": features}
}

func warningsPayload(warnings []aemetWarning) map[string]any {
	list, atCenter := []aemetWarning{}, []aemetWarning{}
	level, number := "none", 0
	for _, w := range warnings {
		list = append(list, w)
		if w.AtCenter {
			atCenter = append(atCenter, w)
			if w.LevelNumber > number {
				level, number = w.Level, w.LevelNumber
			}
		}
	}
	return map[string]any{"warnings": list, "atCenter": atCenter, "level": level, "levelNumber": number, "geojson": warningsGeoJSON(warnings)}
}
