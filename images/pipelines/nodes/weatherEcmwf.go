package nodes

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"

	"pipelines/geo"
	"pipelines/grib"
)

// The source ecmwf-opendata of the Weather node (docs/mapas.md §5.1): the forecast of the IFS model of ECMWF at 0.25°
// from its open data (CC BY 4.0, without a key), read as GRIB 2 with ecCodes (package grib). Each step of a run is a
// file of some 100 MB with an index (one JSON a field): only the fields of the node's variables are asked for, with
// byte ranges. The runs of 00 and 12 UTC go to 360 hours (every 3 h to 144, then every 6 h); they are published some
// 7-9 hours later. The values at the cells of the node's grid are interpolated (bilinear) from the 0.25° grid.

const (
	ecmwfOpenData = "https://data.ecmwf.int/forecasts"
	// the most bytes of the fields of a step
	ecmwfMaxStepBytes = 48 << 20
	// runs to look back for a published one
	ecmwfRunsBack    = 4
	ecmwfAttribution = "Forecast by ECMWF (open data, CC BY 4.0)"
)

// how a variable of the node is made from the fields of ECMWF
type ecmwfVariable struct {
	params []string
	// the value of a cell from those of its fields (in their order); acc: the fields are accumulated since the start
	// of the run, and make the value of the interval that ends at this step (dt: its seconds)
	make func(v []float64, dt float64) float64
	acc  bool
	// a value of the period before the step (the gusts): none at the step 0
	period bool
}

var ecmwfVariables = map[string]ecmwfVariable{
	"temperature_2m": {params: []string{"2t"}, make: func(v []float64, _ float64) float64 { return v[0] - 273.15 }},
	"dew_point_2m":   {params: []string{"2d"}, make: func(v []float64, _ float64) float64 { return v[0] - 273.15 }},
	"relative_humidity_2m": {params: []string{"2t", "2d"}, make: func(v []float64, _ float64) float64 {
		return relativeHumidity(v[0]-273.15, v[1]-273.15)
	}},
	// metres of water → mm in the interval
	"precipitation": {params: []string{"tp"}, acc: true, make: func(v []float64, _ float64) float64 { return math.Max(0, v[0]*1000) }},
	// metres of water equivalent → cm of snow (10:1)
	"snowfall":     {params: []string{"sf"}, acc: true, make: func(v []float64, _ float64) float64 { return math.Max(0, v[0]*1000) }},
	"pressure_msl": {params: []string{"msl"}, make: func(v []float64, _ float64) float64 { return v[0] / 100 }},
	"cloud_cover":  {params: []string{"tcc"}, make: func(v []float64, _ float64) float64 { return cloudPercent(v[0]) }},
	// J/m² in the interval → its mean W/m²
	"shortwave_radiation": {params: []string{"ssrd"}, acc: true, make: func(v []float64, dt float64) float64 {
		if dt <= 0 {
			return math.NaN()
		}
		return math.Max(0, v[0]/dt)
	}},
	"wind_10m":       {params: []string{"10u", "10v"}},
	"wind_100m":      {params: []string{"100u", "100v"}},
	"wind_gusts_10m": {params: []string{"10fg"}, period: true, make: func(v []float64, _ float64) float64 { return v[0] }},
}

// relativeHumidity from the temperature and the dew point (°C), Magnus
func relativeHumidity(t, td float64) float64 {
	const a, b = 17.625, 243.04
	return math.Min(100, 100*math.Exp(a*td/(b+td)-a*t/(b+t)))
}

// the cloud cover of ECMWF is a fraction (0-1) in some files and % in others
func cloudPercent(v float64) float64 {
	if v <= 1.0001 {
		return v * 100
	}
	return v
}

// ecmwfSteps are the hours of a run of 00 or 12 UTC up to hours
func ecmwfSteps(hours int) []int {
	var out []int
	for s := 0; s <= min(hours, 360); {
		out = append(out, s)
		if s < 144 {
			s += 3
		} else {
			s += 6
		}
	}
	return out
}

// ecmwfRuns are the runs that may be published, the newest first
func ecmwfRuns(now time.Time) []time.Time {
	t := now.UTC().Truncate(time.Hour)
	run := time.Date(t.Year(), t.Month(), t.Day(), 12*(t.Hour()/12), 0, 0, 0, time.UTC)
	out := make([]time.Time, ecmwfRunsBack)
	for i := range out {
		out[i] = run.Add(-12 * time.Hour * time.Duration(i))
	}
	return out
}

// ecmwfURL is the file of a step of a run (and its index: .index)
func ecmwfURL(run time.Time, step int) string {
	d := run.Format("20060102")
	return fmt.Sprintf("%s/%s/%02dz/ifs/0p25/oper/%s%02d0000-%dh-oper-fc.grib2", ecmwfOpenData, d, run.Hour(), d, run.Hour(), step)
}

func ecmwfIndexURL(run time.Time, step int) string {
	return strings.TrimSuffix(ecmwfURL(run, step), ".grib2") + ".index"
}

// the byte range of a field
type ecmwfRange struct{ offset, length int64 }

// parseEcmwfIndex reads the index of a step: the ranges of the surface fields asked for
func parseEcmwfIndex(data []byte, params []string) (map[string]ecmwfRange, error) {
	out := map[string]ecmwfRange{}
	scan := bufio.NewScanner(bytes.NewReader(data))
	scan.Buffer(make([]byte, 64<<10), 1<<20)
	for scan.Scan() {
		line := bytes.TrimSpace(scan.Bytes())
		if len(line) == 0 {
			continue
		}
		var e struct {
			Levtype string `json:"levtype"`
			Param   string `json:"param"`
			Offset  int64  `json:"_offset"`
			Length  int64  `json:"_length"`
		}
		if err := json.Unmarshal(line, &e); err != nil {
			return nil, fmt.Errorf("the index of ECMWF is not JSON lines: %w", err)
		}
		if e.Levtype == "sfc" && slices.Contains(params, e.Param) && e.Length > 0 {
			out[e.Param] = ecmwfRange{e.Offset, e.Length}
		}
	}
	return out, scan.Err()
}

// ecmwfRangeHeader is the Range of the fields of a step (in the order of the file)
func ecmwfRangeHeader(ranges map[string]ecmwfRange) string {
	list := make([]ecmwfRange, 0, len(ranges))
	for _, r := range ranges {
		list = append(list, r)
	}
	slices.SortFunc(list, func(a, b ecmwfRange) int { return int(a.offset - b.offset) })
	parts := make([]string, len(list))
	for i, r := range list {
		parts[i] = fmt.Sprintf("%d-%d", r.offset, r.offset+r.length-1)
	}
	return "bytes=" + strings.Join(parts, ",")
}

// the parameters of the node's variables
func (c *weatherConfig) ecmwfParams() []string {
	var out []string
	for _, v := range c.Variables {
		for _, p := range ecmwfVariables[v.name].params {
			if !slices.Contains(out, p) {
				out = append(out, p)
			}
		}
	}
	return out
}

// ecmwfCells are the centres of the cells of a grid
func ecmwfCells(g geo.Grid) [][2]float64 {
	out := make([][2]float64, g.Cells())
	for j := range g.Ny {
		for i := range g.Nx {
			lon, lat := g.ToLonLat(g.Center(i, j))
			out[j*g.Nx+i] = [2]float64{lon, lat}
		}
	}
	return out
}

// ecmwfSample decodes the fields of a step (the answer to its ranges, one part or several) and keeps only their values
// at the cells, by their short name: a global field is some 8 MB, and is let go at once.
func ecmwfSample(data []byte, cells [][2]float64) (map[string][]float64, error) {
	messages, err := grib.Messages(data)
	if err != nil {
		return nil, err
	}
	out := map[string][]float64{}
	for _, m := range messages {
		f, err := grib.Decode(m)
		if err != nil {
			return nil, err
		}
		values := make([]float64, len(cells))
		for k, c := range cells {
			values[k] = f.At(c[0], c[1])
		}
		out[f.ShortName] = values
	}
	return out, nil
}

// ecmwfSet makes the geo set of the steps of a run from the values of their fields at the cells of the grid (ecmwfSample).
// A step without a field (the gusts and the accumulations have none at 0) gives NaN.
func (c *weatherConfig) ecmwfSet(g geo.Grid, run time.Time, steps []int, fields []map[string][]float64, issued time.Time) (*geo.Set, error) {
	if len(steps) == 0 || len(steps) != len(fields) {
		return nil, fmt.Errorf("ECMWF gave %d steps of %d", len(fields), len(steps))
	}
	s := &geo.Set{Name: c.Set, Source: "ecmwf-opendata:ifs025", Issued: issued.UTC().Truncate(time.Second), Grid: g,
		Attribution: ecmwfAttribution, Values: map[string][][]float32{}}
	for _, step := range steps {
		s.Times = append(s.Times, run.Add(time.Duration(step)*time.Hour))
	}
	cells := g.Cells()
	// the value of a parameter at a cell at a step (NaN without it)
	at := func(t int, param string, cell int) float64 {
		f := fields[t][param]
		if len(f) != cells {
			return math.NaN()
		}
		return f[cell]
	}
	for _, v := range c.Variables {
		ev, ok := ecmwfVariables[v.name]
		if !ok {
			return nil, fmt.Errorf("ECMWF does not give the variable %q", v.name)
		}
		variable := geo.Variable{Name: v.name, Units: v.units, Kind: geo.Scalar}
		if v.vector {
			variable.Kind, variable.Components = geo.Vector, []string{"u", "v"}
		}
		s.Variables = append(s.Variables, variable)
		columns := variable.Columns()
		for _, col := range columns {
			s.Values[col] = make([][]float32, len(steps))
		}
		for t := range steps {
			for _, col := range columns {
				s.Values[col][t] = make([]float32, cells)
			}
			dt := 0.0
			if t > 0 {
				dt = float64(steps[t]-steps[t-1]) * 3600
			}
			for cell := range cells {
				if v.vector {
					s.Values[columns[0]][t][cell] = float32(at(t, ev.params[0], cell))
					s.Values[columns[1]][t][cell] = float32(at(t, ev.params[1], cell))
					continue
				}
				if ev.period && steps[t] == 0 {
					s.Values[v.name][t][cell] = float32(math.NaN())
					continue
				}
				values := make([]float64, len(ev.params))
				for k, p := range ev.params {
					values[k] = at(t, p, cell)
					if ev.acc {
						// the interval that ends here: nothing before the first step
						if t == 0 {
							values[k] = math.NaN()
						} else if before := at(t-1, p, cell); !math.IsNaN(before) || steps[t-1] != 0 {
							values[k] -= before
						}
						// (at the step 0 of the run an accumulation is 0, given or not)
					}
				}
				s.Values[v.name][t][cell] = float32(ev.make(values, dt))
			}
		}
	}
	return s, s.Validate()
}

// a GET: the status and the body
type weatherGet func(ctx context.Context, url string, header map[string]string) (int, []byte, error)

// ecmwfFetch reads the newest run whose last step is published: the index of each step, and the byte ranges of its
// fields, four steps at a time.
func (c *weatherConfig) ecmwfFetch(ctx context.Context, get weatherGet, grid geo.Grid, now time.Time) (*geo.Set, error) {
	if err := grib.Available(); err != nil {
		return nil, err
	}
	steps := ecmwfSteps(c.Hours)
	params := c.ecmwfParams()
	var run time.Time
	for _, r := range ecmwfRuns(now) {
		status, _, err := get(ctx, ecmwfIndexURL(r, steps[len(steps)-1]), nil)
		if err != nil {
			return nil, fmt.Errorf("ECMWF did not answer: %w", err)
		}
		if status == http.StatusOK {
			run = r
			break
		}
	}
	if run.IsZero() {
		return nil, errors.New("ECMWF has published no run of the last two days")
	}
	cells := ecmwfCells(grid)
	fields := make([]map[string][]float64, len(steps))
	group, gctx := errgroup.WithContext(ctx)
	group.SetLimit(4)
	for t, step := range steps {
		group.Go(func() error {
			status, index, err := get(gctx, ecmwfIndexURL(run, step), nil)
			if err != nil || status != http.StatusOK {
				return fmt.Errorf("the index of ECMWF of the step %d h: %d %v", step, status, err)
			}
			ranges, err := parseEcmwfIndex(index, params)
			if err != nil {
				return err
			}
			if len(ranges) == 0 {
				fields[t] = map[string][]float64{}
				return nil
			}
			status, data, err := get(gctx, ecmwfURL(run, step), map[string]string{"Range": ecmwfRangeHeader(ranges)})
			if err != nil || status != http.StatusPartialContent {
				return fmt.Errorf("the fields of ECMWF of the step %d h: %d %v", step, status, err)
			}
			if len(data) > ecmwfMaxStepBytes {
				return fmt.Errorf("the fields of ECMWF of the step %d h are too large", step)
			}
			fields[t], err = ecmwfSample(data, cells)
			return err
		})
	}
	if err := group.Wait(); err != nil {
		return nil, err
	}
	return c.ecmwfSet(grid, run, steps, fields, now)
}
