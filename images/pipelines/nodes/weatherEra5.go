package nodes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"pipelines/geo"
	"pipelines/grib"
)

// The source era5 of the Weather node (docs/mapas.md §5.1): the reanalysis ERA5 of Copernicus (hourly, 0.25°, from
// 1940 to some 5 days ago) from the Climate Data Store, with the key of the organization (provider cds; each user of
// CDS accepts the licence CC BY of the dataset once on its page). The requests of CDS are asynchronous: the node sends
// one, waits for it (at most ten minutes) and reads its GRIB with ecCodes. A request still queued when the node stops
// waiting is asked again at the next period: CDS serves the same request from its cache.

const (
	cdsAPI          = "https://cds.climate.copernicus.eu/api/retrieve/v1"
	era5Dataset     = "reanalysis-era5-single-levels"
	era5MaxDays     = 31
	era5Latency     = 5 * 24 * time.Hour
	era5MaxBytes    = 64 << 20
	era5Attribution = "Hersbach et al. (2023): ERA5 hourly data on single levels from 1940 to present. Copernicus Climate Change Service (C3S) Climate Data Store (CDS), CC BY 4.0"
)

var era5Date = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

// the names of CDS of the fields of ECMWF
var era5Names = map[string]string{
	"2t": "2m_temperature", "2d": "2m_dewpoint_temperature", "tp": "total_precipitation", "sf": "snowfall",
	"tcc": "total_cloud_cover", "msl": "mean_sea_level_pressure", "ssrd": "surface_solar_radiation_downwards",
	"10u": "10m_u_component_of_wind", "10v": "10m_v_component_of_wind", "100u": "100m_u_component_of_wind",
	"100v": "100m_v_component_of_wind", "10fg": "10m_wind_gust_since_previous_post_processing",
}

// era5Range is the period of the node: its dates (from and to, whole days), or else the last pastHours (48 without
// them) up to 5 days ago, by the hour.
func (c *weatherConfig) era5Range(now time.Time) (time.Time, time.Time, error) {
	if c.From != "" || c.To != "" {
		from, err1 := time.Parse("2006-01-02", c.From)
		to, err2 := time.Parse("2006-01-02", c.To)
		if err1 != nil || err2 != nil {
			return time.Time{}, time.Time{}, errors.New("the dates of ERA5 are yyyy-mm-dd")
		}
		to = to.Add(23 * time.Hour)
		return from, to, nil
	}
	hours := c.PastHours
	if hours <= 0 {
		hours = 48
	}
	to := now.UTC().Add(-era5Latency).Truncate(time.Hour)
	return to.Add(-time.Duration(hours-1) * time.Hour), to, nil
}

// era5Request is the request of CDS for the node's variables, its period and the box of the grid (with a margin of a
// cell of ERA5)
func (c *weatherConfig) era5Request(g geo.Grid, from, to time.Time) map[string]any {
	var variables []string
	for _, p := range c.ecmwfParams() {
		variables = append(variables, era5Names[p])
	}
	years, months, days, hours := []string{}, []string{}, []string{}, []string{}
	add := func(list *[]string, v string) {
		if !slices.Contains(*list, v) {
			*list = append(*list, v)
		}
	}
	for t := from; !t.After(to); t = t.Add(time.Hour) {
		add(&years, t.Format("2006"))
		add(&months, t.Format("01"))
		add(&days, t.Format("02"))
		if t.Hour()%c.StepHours == 0 {
			add(&hours, t.Format("15:04"))
		}
	}
	for _, l := range [][]string{years, months, days, hours} {
		sort.Strings(l)
	}
	b := g.Bounds()
	round := func(v float64, up bool) float64 {
		if up {
			return math.Ceil(v/0.25)*0.25 + 0.25
		}
		return math.Floor(v/0.25)*0.25 - 0.25
	}
	return map[string]any{
		"product_type": []string{"reanalysis"}, "variable": variables,
		"year": years, "month": months, "day": days, "time": hours,
		// north, west, south, east
		"area":        []float64{math.Min(90, round(b[3], true)), round(b[0], false), math.Max(-90, round(b[1], false)), round(b[2], true)},
		"data_format": "grib", "download_format": "unarchived",
	}
}

// era5Sample decodes the GRIB of CDS: the values at the cells of each field, by its time and its short name
func era5Sample(data []byte, cells [][2]float64) (map[time.Time]map[string][]float64, error) {
	messages, err := grib.Messages(data)
	if err != nil {
		return nil, err
	}
	out := map[time.Time]map[string][]float64{}
	for _, m := range messages {
		f, err := grib.Decode(m)
		if err != nil {
			return nil, err
		}
		values := make([]float64, len(cells))
		for k, c := range cells {
			values[k] = f.At(c[0], c[1])
		}
		if out[f.Valid] == nil {
			out[f.Valid] = map[string][]float64{}
		}
		out[f.Valid][f.ShortName] = values
	}
	return out, nil
}

// era5Set makes the geo set of the fields of ERA5 in the period. Its accumulations (precipitation, snow, radiation)
// and gusts are those of the hour before each time.
func (c *weatherConfig) era5Set(g geo.Grid, from, to time.Time, fields map[time.Time]map[string][]float64, issued time.Time) (*geo.Set, error) {
	var times []time.Time
	for t := range fields {
		if !t.Before(from) && !t.After(to) && t.Hour()%c.StepHours == 0 {
			times = append(times, t)
		}
	}
	if len(times) == 0 {
		return nil, errors.New("CDS gave no fields of ERA5 in the period")
	}
	slices.SortFunc(times, func(a, b time.Time) int { return a.Compare(b) })
	s := &geo.Set{Name: c.Set, Source: "era5", Issued: issued.UTC().Truncate(time.Second), Grid: g, Times: times,
		Attribution: era5Attribution, Values: map[string][][]float32{}}
	cells := g.Cells()
	at := func(t time.Time, param string, cell int) float64 {
		f := fields[t][param]
		if len(f) != cells {
			return math.NaN()
		}
		return f[cell]
	}
	for _, v := range c.Variables {
		ev, ok := ecmwfVariables[v.name]
		if !ok {
			return nil, fmt.Errorf("ERA5 does not give the variable %q", v.name)
		}
		variable := geo.Variable{Name: v.name, Units: v.units, Kind: geo.Scalar}
		if v.vector {
			variable.Kind, variable.Components = geo.Vector, []string{"u", "v"}
		}
		s.Variables = append(s.Variables, variable)
		columns := variable.Columns()
		for _, col := range columns {
			s.Values[col] = make([][]float32, len(times))
		}
		for k, t := range times {
			for _, col := range columns {
				s.Values[col][k] = make([]float32, cells)
			}
			for cell := range cells {
				if v.vector {
					s.Values[columns[0]][k][cell] = float32(at(t, ev.params[0], cell))
					s.Values[columns[1]][k][cell] = float32(at(t, ev.params[1], cell))
					continue
				}
				values := make([]float64, len(ev.params))
				for i, p := range ev.params {
					values[i] = at(t, p, cell)
				}
				s.Values[v.name][k][cell] = float32(ev.make(values, 3600))
			}
		}
	}
	return s, s.Validate()
}

// --- the API of CDS ------------------------------------------------------------------------------------------------

type cdsJob struct {
	JobID  string `json:"jobID"`
	Status string `json:"status"`
	// the error of a request that failed (in its results)
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

// cdsCall calls the API of CDS with the key; the body of the answer, or an error with its title and detail
func cdsCall(ctx context.Context, client *http.Client, method, url, key string, body any) ([]byte, error) {
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, reader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("PRIVATE-TOKEN", key)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("CDS did not answer: %w", err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if res.StatusCode >= 300 {
		return nil, cdsError(res.StatusCode, data)
	}
	return data, nil
}

func cdsError(status int, data []byte) error {
	var e cdsJob
	_ = json.Unmarshal(data, &e)
	text := strings.TrimSpace(strings.Join(slices.DeleteFunc([]string{e.Title, e.Detail}, func(s string) bool { return s == "" }), ": "))
	if text == "" {
		text = http.StatusText(status)
	}
	if status == http.StatusUnauthorized {
		text += " (the key of CDS of the organization)"
	}
	if status == http.StatusForbidden || strings.Contains(strings.ToLower(text), "licen") {
		text += " (the user of the key accepts the licence of ERA5 once, at the bottom of the download form of reanalysis-era5-single-levels in CDS)"
	}
	return fmt.Errorf("CDS answered %d: %s", status, text)
}

// era5Fetch sends the request of the node to CDS, waits for it and reads its GRIB
func (c *weatherConfig) era5Fetch(ctx context.Context, client *http.Client, key string, grid geo.Grid, now time.Time) (*geo.Set, error) {
	if err := grib.Available(); err != nil {
		return nil, err
	}
	from, to, err := c.era5Range(now)
	if err != nil {
		return nil, err
	}
	data, err := cdsCall(ctx, client, http.MethodPost, cdsAPI+"/processes/"+era5Dataset+"/execution", key,
		map[string]any{"inputs": c.era5Request(grid, from, to)})
	if err != nil {
		return nil, err
	}
	var job cdsJob
	if err := json.Unmarshal(data, &job); err != nil || job.JobID == "" {
		return nil, errors.New("CDS did not give the id of the request")
	}
	jobURL := cdsAPI + "/jobs/" + job.JobID
	wait := 3 * time.Second
	for job.Status != "successful" {
		switch job.Status {
		case "accepted", "running", "queued", "":
		case "failed", "rejected":
			data, err := cdsCall(ctx, client, http.MethodGet, jobURL+"/results", key, nil)
			if err != nil {
				return nil, err
			}
			return nil, cdsError(http.StatusBadRequest, data)
		default:
			return nil, fmt.Errorf("the request of CDS is %s", job.Status)
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("CDS has not made the request yet (%s): it is asked again at the next period", job.Status)
		case <-time.After(wait):
		}
		wait = min(wait*3/2, 30*time.Second)
		data, err := cdsCall(ctx, client, http.MethodGet, jobURL, key, nil)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(data, &job); err != nil {
			return nil, errors.New("CDS gave a state that is not JSON")
		}
	}
	data, err = cdsCall(ctx, client, http.MethodGet, jobURL+"/results", key, nil)
	if err != nil {
		return nil, err
	}
	var results struct {
		Asset struct {
			Value struct {
				Href string `json:"href"`
				Size int64  `json:"file:size"`
			} `json:"value"`
		} `json:"asset"`
	}
	if err := json.Unmarshal(data, &results); err != nil || !strings.HasPrefix(results.Asset.Value.Href, "https://") {
		return nil, errors.New("CDS gave no file of the request")
	}
	if results.Asset.Value.Size > era5MaxBytes {
		return nil, fmt.Errorf("the file of ERA5 has %d MB: at most %d (a shorter period or a smaller grid)", results.Asset.Value.Size>>20, era5MaxBytes>>20)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, results.Asset.Value.Href, nil)
	if err != nil {
		return nil, err
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("the file of ERA5: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the file of ERA5: %d", res.StatusCode)
	}
	file, err := io.ReadAll(io.LimitReader(res.Body, era5MaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(file) > era5MaxBytes {
		return nil, errors.New("the file of ERA5 is too large")
	}
	fields, err := era5Sample(file, ecmwfCells(grid))
	if err != nil {
		return nil, err
	}
	return c.era5Set(grid, from, to, fields, now)
}

// checkEra5 checks the period of ERA5: its dates, at most 31 days, and the step
func (c *weatherConfig) checkEra5() error {
	if !slices.Contains([]int{1, 2, 3, 6, 12, 24}, c.StepHours) {
		return errors.New("the step of ERA5 is 1, 2, 3, 6, 12 or 24 hours")
	}
	if c.From == "" && c.To == "" {
		if c.PastHours > era5MaxDays*24 {
			return fmt.Errorf("ERA5 asks for %d days at most", era5MaxDays)
		}
		return nil
	}
	if !era5Date.MatchString(c.From) || !era5Date.MatchString(c.To) {
		return errors.New("the dates of ERA5 are yyyy-mm-dd, both")
	}
	from, err1 := time.Parse("2006-01-02", c.From)
	to, err2 := time.Parse("2006-01-02", c.To)
	if err1 != nil || err2 != nil || to.Before(from) || from.Year() < 1940 {
		return errors.New("the dates of ERA5 go from 1940, the first before the last")
	}
	if to.Sub(from) >= era5MaxDays*24*time.Hour {
		return fmt.Errorf("ERA5 asks for %d days at most", era5MaxDays)
	}
	return nil
}
