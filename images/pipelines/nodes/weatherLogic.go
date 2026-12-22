package nodes

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"pipelines/geo"
)

// The Weather node (docs/mapas.md §7.3): a forecast of Open-Meteo on a grid around the asset of the digital twin (or a
// point), saved as a geo set of a slide for its Map panels, and its series at the centre as a message. Open-Meteo
// decodes the models (ECMWF, ICON, AROME, GFS…) and answers several points in one request; without a key it is free
// for non-commercial use (a commercial key is a later delivery: the keys of the organizations).

const (
	openMeteoForecast = "https://api.open-meteo.com/v1/forecast"
	// with the commercial key of the organization
	openMeteoCustomer = "https://customer-api.open-meteo.com/v1/forecast"
	// points a request, and in all (nx × nx)
	weatherBatch     = 100
	weatherMaxSide   = 20
	weatherMaxHours  = 384
	weatherMaxPast   = 92 * 24
	weatherMinPeriod = 15 * time.Minute
	// a message makes it ask at most this often
	weatherMinAsk = time.Minute
)

// a variable of the node: the hourly variables of Open-Meteo it asks for, its units and how it is made
type weatherVariable struct {
	name   string
	units  string
	hourly []string
	vector bool
}

var weatherVariables = []weatherVariable{
	{name: "temperature_2m", units: "°C", hourly: []string{"temperature_2m"}},
	{name: "apparent_temperature", units: "°C", hourly: []string{"apparent_temperature"}},
	{name: "dew_point_2m", units: "°C", hourly: []string{"dew_point_2m"}},
	{name: "relative_humidity_2m", units: "%", hourly: []string{"relative_humidity_2m"}},
	{name: "precipitation", units: "mm", hourly: []string{"precipitation"}},
	{name: "rain", units: "mm", hourly: []string{"rain"}},
	{name: "snowfall", units: "cm", hourly: []string{"snowfall"}},
	{name: "precipitation_probability", units: "%", hourly: []string{"precipitation_probability"}},
	{name: "cloud_cover", units: "%", hourly: []string{"cloud_cover"}},
	{name: "pressure_msl", units: "hPa", hourly: []string{"pressure_msl"}},
	{name: "shortwave_radiation", units: "W/m²", hourly: []string{"shortwave_radiation"}},
	{name: "wind_10m", units: "m/s", hourly: []string{"wind_speed_10m", "wind_direction_10m"}, vector: true},
	{name: "wind_100m", units: "m/s", hourly: []string{"wind_speed_100m", "wind_direction_100m"}, vector: true},
	{name: "wind_gusts_10m", units: "m/s", hourly: []string{"wind_gusts_10m"}},
}

var (
	weatherModel = regexp.MustCompile(`^[a-z0-9_]{1,40}$`)
	weatherSlide = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)
)

// the sources of the node
const (
	sourceOpenMeteo   = "open-meteo"
	sourceObservation = "aemet-observation"
	sourceWarnings    = "aemet-warnings"
	sourceEcmwf       = "ecmwf-opendata"
	sourceEra5        = "era5"
	sourceGlofas      = "glofas"
)

type weatherConfig struct {
	Source string
	// the area of the warnings of AEMET
	Area      string
	Model     string
	Variables []weatherVariable
	// the asset of the digital twin, or a point
	Center    string
	Lon, Lat  float64
	RadiusKm  float64
	Cells     int
	Hours     int
	PastHours int
	Period    time.Duration
	// the slide and the name of the set ("" slide: only the message)
	Slide string
	Set   string
	// ERA5: its days (yyyy-mm-dd; none: the last pastHours up to 5 days ago) and every how many hours
	From, To  string
	StepHours int
	// GloFAS: the days of the forecast and before today
	ForecastDays, PastDays int
}

func parseWeatherConfig(settings map[string]any) (*weatherConfig, error) {
	c := &weatherConfig{
		Source:       settingString(settings, "source", sourceOpenMeteo),
		Area:         settingString(settings, "area", "esp"),
		Model:        settingString(settings, "model", "best_match"),
		Center:       settingString(settings, "center", "asset"),
		Lon:          settingNumber(settings, "lon", math.NaN()),
		Lat:          settingNumber(settings, "lat", math.NaN()),
		RadiusKm:     settingNumber(settings, "radiusKm", 10),
		Cells:        int(settingNumber(settings, "cells", 5)),
		Hours:        int(settingNumber(settings, "hours", 48)),
		PastHours:    int(settingNumber(settings, "pastHours", 0)),
		Period:       time.Duration(settingNumber(settings, "everyMinutes", 60)) * time.Minute,
		Slide:        settingString(settings, "slide", ""),
		Set:          settingString(settings, "set", "weather"),
		From:         settingString(settings, "from", ""),
		To:           settingString(settings, "to", ""),
		StepHours:    int(settingNumber(settings, "stepHours", 1)),
		ForecastDays: int(settingNumber(settings, "forecastDays", 30)),
		PastDays:     int(settingNumber(settings, "pastDays", 7)),
	}
	if !slices.Contains([]string{sourceOpenMeteo, sourceObservation, sourceWarnings, sourceEcmwf, sourceEra5, sourceGlofas}, c.Source) {
		return nil, fmt.Errorf("the source %q is not open-meteo, ecmwf-opendata, era5, glofas, aemet-observation or aemet-warnings", c.Source)
	}
	if c.Source == sourceGlofas && (c.ForecastDays < 1 || c.ForecastDays > glofasMaxDays || c.PastDays < 0 || c.PastDays > 92) {
		return nil, fmt.Errorf("the forecast of GloFAS is of 1 to %d days, and the past of 0 to 92", glofasMaxDays)
	}
	if c.Source == sourceEra5 {
		if err := c.checkEra5(); err != nil {
			return nil, err
		}
	}
	if c.Source == sourceWarnings && !slices.Contains(aemetAreas, c.Area) {
		return nil, fmt.Errorf("the area %q of the warnings is not one of AEMET (esp, 61…79)", c.Area)
	}
	if !weatherModel.MatchString(c.Model) {
		return nil, fmt.Errorf("the model %q is not one of Open-Meteo (best_match, ecmwf_ifs025, icon_d2…)", c.Model)
	}
	names := settingStrings(settings, "variables")
	if len(names) == 0 {
		names = []string{"temperature_2m", "precipitation", "wind_10m"}
	}
	for _, name := range names {
		i := slices.IndexFunc(weatherVariables, func(v weatherVariable) bool { return v.name == name })
		if c.Source == sourceObservation {
			// the variables of the stations: their own list (pressure and snow depth are only there)
			j := slices.IndexFunc(aemetVariables, func(v aemetVariable) bool { return v.name == name })
			if j < 0 {
				return nil, fmt.Errorf("the stations of AEMET do not give the variable %q", name)
			}
			a := aemetVariables[j]
			if !slices.ContainsFunc(c.Variables, func(v weatherVariable) bool { return v.name == name }) {
				c.Variables = append(c.Variables, weatherVariable{name: a.name, units: a.units, vector: a.vector})
			}
			continue
		}
		if i < 0 {
			return nil, fmt.Errorf("the variable %q is not one the node asks for", name)
		}
		if _, ok := ecmwfVariables[name]; (c.Source == sourceEcmwf || c.Source == sourceEra5) && !ok {
			return nil, fmt.Errorf("%s does not give the variable %q", c.Source, name)
		}
		if !slices.ContainsFunc(c.Variables, func(v weatherVariable) bool { return v.name == name }) {
			c.Variables = append(c.Variables, weatherVariables[i])
		}
	}
	if len(c.Variables) > geo.MaxVariables {
		return nil, fmt.Errorf("at most %d variables", geo.MaxVariables)
	}
	switch c.Center {
	case "asset":
	case "point":
		if math.IsNaN(c.Lon) || math.IsNaN(c.Lat) || math.Abs(c.Lon) > 180 || math.Abs(c.Lat) > 85 {
			return nil, errors.New("the point needs its longitude and latitude")
		}
	default:
		return nil, errors.New(`the centre is "asset" or "point"`)
	}
	if c.RadiusKm < 0.5 || c.RadiusKm > 500 {
		return nil, errors.New("the radius is from 0.5 to 500 km")
	}
	if c.Cells < 1 || c.Cells > weatherMaxSide {
		return nil, fmt.Errorf("the grid has from 1 to %d points a side", weatherMaxSide)
	}
	if c.Source == sourceEcmwf && c.Hours > 360 {
		return nil, errors.New("the forecast of ECMWF goes to 360 hours")
	}
	if c.Hours < 1 || c.Hours > weatherMaxHours || c.PastHours < 0 || c.PastHours > weatherMaxPast {
		return nil, fmt.Errorf("the forecast is of 1 to %d hours, and the past of 0 to %d", weatherMaxHours, weatherMaxPast)
	}
	if c.Period < weatherMinPeriod || c.Period > 7*24*time.Hour {
		return nil, errors.New("it asks every 15 minutes at least, and every week at most")
	}
	if c.Slide != "" && !weatherSlide.MatchString(c.Slide) {
		return nil, errors.New("the slide is the id of a slide of the Viewer")
	}
	if !geo.SetName.MatchString(c.Set) {
		return nil, errors.New("the name of the set has letters, digits, _ and -, at most 40")
	}
	return c, nil
}

// the hourly variables of Open-Meteo of all the node's
func (c *weatherConfig) hourly() []string {
	var out []string
	for _, v := range c.Variables {
		out = append(out, v.hourly...)
	}
	return out
}

// weatherURLs are the requests for the centres of the cells of a grid, weatherBatch points each; with a key, those of
// the commercial service.
func (c *weatherConfig) weatherURLs(g geo.Grid, key string) []string {
	var lons, lats []string
	for j := range g.Ny {
		for i := range g.Nx {
			lon, lat := g.ToLonLat(g.Center(i, j))
			lons = append(lons, strconv.FormatFloat(lon, 'f', 5, 64))
			lats = append(lats, strconv.FormatFloat(lat, 'f', 5, 64))
		}
	}
	var out []string
	for from := 0; from < len(lons); from += weatherBatch {
		to := min(from+weatherBatch, len(lons))
		q := url.Values{}
		q.Set("latitude", strings.Join(lats[from:to], ","))
		q.Set("longitude", strings.Join(lons[from:to], ","))
		q.Set("hourly", strings.Join(c.hourly(), ","))
		q.Set("models", c.Model)
		q.Set("forecast_hours", strconv.Itoa(c.Hours))
		if c.PastHours > 0 {
			q.Set("past_hours", strconv.Itoa(c.PastHours))
		}
		q.Set("timezone", "GMT")
		q.Set("wind_speed_unit", "ms")
		if key != "" {
			q.Set("apikey", key)
			out = append(out, openMeteoCustomer+"?"+q.Encode())
			continue
		}
		out = append(out, openMeteoForecast+"?"+q.Encode())
	}
	return out
}

// openMeteoPoint is the answer of one point
type openMeteoPoint struct {
	Hourly map[string]json.RawMessage `json:"hourly"`
}

// parseOpenMeteo reads an answer: a list of points, or one point alone. An error of Open-Meteo is {"error": true, "reason"}.
func parseOpenMeteo(data []byte) ([]openMeteoPoint, error) {
	var failed struct {
		Error  bool   `json:"error"`
		Reason string `json:"reason"`
	}
	if json.Unmarshal(data, &failed) == nil && failed.Error {
		return nil, fmt.Errorf("Open-Meteo: %s", failed.Reason)
	}
	var many []openMeteoPoint
	if err := json.Unmarshal(data, &many); err == nil {
		return many, nil
	}
	var one openMeteoPoint
	if err := json.Unmarshal(data, &one); err != nil || one.Hourly == nil {
		return nil, errors.New("Open-Meteo answered something that is not a forecast")
	}
	return []openMeteoPoint{one}, nil
}

// hourlyValues are the values of an hourly variable of a point (NaN: none)
func (p openMeteoPoint) hourlyValues(name string, n int) ([]float32, error) {
	raw, ok := p.Hourly[name]
	if !ok {
		return nil, fmt.Errorf("Open-Meteo did not give %s", name)
	}
	var values []*float64
	if err := json.Unmarshal(raw, &values); err != nil || len(values) != n {
		return nil, fmt.Errorf("Open-Meteo gave %s for other times", name)
	}
	out := make([]float32, n)
	for i, v := range values {
		if v == nil {
			out[i] = float32(math.NaN())
		} else {
			out[i] = float32(*v)
		}
	}
	return out, nil
}

// weatherSet makes the geo set of the answers of the points of a grid (in the order of its cells).
func (c *weatherConfig) weatherSet(g geo.Grid, points []openMeteoPoint, issued time.Time) (*geo.Set, error) {
	if len(points) != g.Cells() || len(points) == 0 {
		return nil, fmt.Errorf("Open-Meteo answered %d points of %d", len(points), g.Cells())
	}
	var texts []string
	if err := json.Unmarshal(points[0].Hourly["time"], &texts); err != nil || len(texts) == 0 {
		return nil, errors.New("Open-Meteo gave no times")
	}
	s := &geo.Set{Name: c.Set, Source: "open-meteo:" + c.Model, Issued: issued.UTC().Truncate(time.Second), Grid: g,
		Attribution: "Weather data by Open-Meteo.com (CC BY 4.0)", Values: map[string][][]float32{}}
	for _, t := range texts {
		at, err := time.Parse("2006-01-02T15:04", t)
		if err != nil {
			return nil, fmt.Errorf("Open-Meteo gave the time %q", t)
		}
		s.Times = append(s.Times, at.UTC())
	}
	n := len(s.Times)
	for _, v := range c.Variables {
		variable := geo.Variable{Name: v.name, Units: v.units, Kind: geo.Scalar}
		if v.vector {
			variable.Kind, variable.Components = geo.Vector, []string{"u", "v"}
		}
		s.Variables = append(s.Variables, variable)
		columns := variable.Columns()
		for _, col := range columns {
			s.Values[col] = make([][]float32, n)
			for t := range n {
				s.Values[col][t] = make([]float32, g.Cells())
			}
		}
		for cell, p := range points {
			first, err := p.hourlyValues(v.hourly[0], n)
			if err != nil {
				return nil, err
			}
			if !v.vector {
				for t, x := range first {
					s.Values[v.name][t][cell] = x
				}
				continue
			}
			// speed and the direction it comes from → towards the east and the north
			direction, err := p.hourlyValues(v.hourly[1], n)
			if err != nil {
				return nil, err
			}
			for t := range n {
				speed, from := float64(first[t]), float64(direction[t])*math.Pi/180
				s.Values[columns[0]][t][cell] = float32(-speed * math.Sin(from))
				s.Values[columns[1]][t][cell] = float32(-speed * math.Cos(from))
			}
		}
	}
	return s, s.Validate()
}

// weatherSeries is the series of each variable at a point of the set (a vector as its speed and the direction it comes
// from), for the message.
func weatherSeries(s *geo.Set, lon, lat float64) map[string]any {
	out := map[string]any{}
	times := make([]string, len(s.Times))
	for t, at := range s.Times {
		times[t] = at.Format(time.RFC3339)
	}
	out["time"] = times
	round := func(x float64) any {
		if math.IsNaN(x) {
			return nil
		}
		return math.Round(x*100) / 100
	}
	for _, v := range s.Variables {
		columns := v.Columns()
		first, second := make([]any, len(s.Times)), make([]any, len(s.Times))
		for t := range s.Times {
			values, ok := s.Sample(lon, lat, t)
			if !ok {
				continue
			}
			if v.Kind != geo.Vector {
				first[t] = round(values[columns[0]])
				continue
			}
			u, w := values[columns[0]], values[columns[1]]
			first[t] = round(math.Hypot(u, w))
			second[t] = round(math.Mod(math.Atan2(-u, -w)*180/math.Pi+360, 360))
		}
		if v.Kind != geo.Vector {
			out[v.Name] = first
		} else {
			out[v.Name+"_speed"], out[v.Name+"_direction"] = first, second
		}
	}
	return out
}
