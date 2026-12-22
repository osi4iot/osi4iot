package nodes

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The source glofas of the Weather node (docs/mapas.md §8.1, M4): the river discharge of GloFAS (Copernicus Emergency
// Management Service) at the cell of the river nearest the centre (some 5 km), by the Flood API of Open-Meteo (free for
// non-commercial use, CC BY 4.0). Its forecast is an ensemble of 50 members: the node sends their median, quartiles and
// extremes day by day, and the probability that each return period is exceeded. The discharges of the return periods
// are fitted (Gumbel, by moments) to the annual maxima of the reanalysis of GloFAS since 1984 at that cell, and kept
// 30 days.

const (
	floodAPI          = "https://flood-api.open-meteo.com/v1/flood"
	floodCustomerAPI  = "https://customer-flood-api.open-meteo.com/v1/flood"
	glofasFirstYear   = 1984
	glofasKeep        = 30 * 24 * time.Hour
	glofasMaxDays     = 210
	glofasAttribution = "River discharge of GloFAS, Copernicus Emergency Management Service, by Open-Meteo.com (CC BY 4.0)"
)

// the return periods, in years; the level for an Alarm node: 1 from 2 years, 2 from 5, 3 from 20 (as EFAS)
var glofasPeriods = []int{2, 5, 10, 20, 50, 100}

func glofasLevel(period int) int {
	switch {
	case period >= 20:
		return 3
	case period >= 5:
		return 2
	case period >= 2:
		return 1
	}
	return 0
}

// floodURL is a request of the Flood API (with the key of Open-Meteo, its commercial service)
func floodURL(lon, lat float64, key string, params map[string]string) string {
	q := url.Values{}
	q.Set("latitude", strconv.FormatFloat(lat, 'f', 5, 64))
	q.Set("longitude", strconv.FormatFloat(lon, 'f', 5, 64))
	q.Set("daily", "river_discharge")
	for k, v := range params {
		q.Set(k, v)
	}
	if key != "" {
		q.Set("apikey", key)
		return floodCustomerAPI + "?" + q.Encode()
	}
	return floodAPI + "?" + q.Encode()
}

// glofasRetroURL asks for the reanalysis from 1984 to the end of the last year
func glofasRetroURL(lon, lat float64, key string, now time.Time) string {
	return floodURL(lon, lat, key, map[string]string{
		"start_date": fmt.Sprintf("%d-01-01", glofasFirstYear),
		"end_date":   fmt.Sprintf("%d-12-31", now.UTC().Year()-1),
	})
}

func (c *weatherConfig) glofasForecastURL(lon, lat float64, key string) string {
	return floodURL(lon, lat, key, map[string]string{
		"forecast_days": strconv.Itoa(c.ForecastDays), "past_days": strconv.Itoa(c.PastDays), "ensemble": "true",
	})
}

// floodAnswer is an answer of the Flood API: the cell of the river, the days and the series by name
type floodAnswer struct {
	Lon, Lat float64
	Times    []string
	Series   map[string][]float64
}

func parseFlood(data []byte) (*floodAnswer, error) {
	var raw struct {
		Latitude  float64                    `json:"latitude"`
		Longitude float64                    `json:"longitude"`
		Error     bool                       `json:"error"`
		Reason    string                     `json:"reason"`
		Daily     map[string]json.RawMessage `json:"daily"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, errors.New("the Flood API of Open-Meteo did not answer JSON")
	}
	if raw.Error {
		return nil, fmt.Errorf("the Flood API of Open-Meteo: %s", raw.Reason)
	}
	a := &floodAnswer{Lon: raw.Longitude, Lat: raw.Latitude, Series: map[string][]float64{}}
	if err := json.Unmarshal(raw.Daily["time"], &a.Times); err != nil || len(a.Times) == 0 {
		return nil, errors.New("the Flood API of Open-Meteo gave no days")
	}
	for name, values := range raw.Daily {
		if !strings.HasPrefix(name, "river_discharge") {
			continue
		}
		var list []*float64
		if err := json.Unmarshal(values, &list); err != nil || len(list) != len(a.Times) {
			return nil, fmt.Errorf("the Flood API of Open-Meteo gave a series %s that is not of its days", name)
		}
		series := make([]float64, len(list))
		for i, v := range list {
			series[i] = math.NaN()
			if v != nil {
				series[i] = *v
			}
		}
		a.Series[name] = series
	}
	if len(a.Series) == 0 {
		return nil, errors.New("the Flood API of Open-Meteo gave no discharge (is the point on land?)")
	}
	return a, nil
}

// glofasThresholds are the discharges of the return periods (Gumbel by the moments of the annual maxima of the
// complete years), and the years they come from
func glofasThresholds(a *floodAnswer) (map[int]float64, int, error) {
	maxima := map[string]float64{}
	counts := map[string]int{}
	for i, day := range a.Times {
		v := a.Series["river_discharge"][i]
		if math.IsNaN(v) || len(day) < 4 {
			continue
		}
		y := day[:4]
		counts[y]++
		if m, ok := maxima[y]; !ok || v > m {
			maxima[y] = v
		}
	}
	var annual []float64
	for y, m := range maxima {
		// a year with most of its days
		if counts[y] >= 300 {
			annual = append(annual, m)
		}
	}
	if len(annual) < 10 {
		return nil, len(annual), fmt.Errorf("the reanalysis of GloFAS has %d complete years at the point: at least 10", len(annual))
	}
	mean, sd := meanSD(annual)
	alpha := math.Sqrt(6) * sd / math.Pi
	u := mean - 0.5772156649*alpha
	out := map[int]float64{}
	for _, t := range glofasPeriods {
		out[t] = math.Max(0, u-alpha*math.Log(-math.Log(1-1/float64(t))))
	}
	return out, len(annual), nil
}

func meanSD(v []float64) (float64, float64) {
	sum := 0.0
	for _, x := range v {
		sum += x
	}
	mean := sum / float64(len(v))
	ss := 0.0
	for _, x := range v {
		ss += (x - mean) * (x - mean)
	}
	return mean, math.Sqrt(ss / float64(max(1, len(v)-1)))
}

// quantile of sorted values (linear between them)
func quantile(sorted []float64, q float64) float64 {
	if len(sorted) == 0 {
		return math.NaN()
	}
	p := q * float64(len(sorted)-1)
	i := int(math.Floor(p))
	if i >= len(sorted)-1 {
		return sorted[len(sorted)-1]
	}
	return sorted[i] + (p-float64(i))*(sorted[i+1]-sorted[i])
}

// glofasPayload makes the message of a forecast: the series of the ensemble, the thresholds, the probability that
// each one is exceeded from today on, the return period of the peak of the median and its level
func glofasPayload(a *floodAnswer, thresholds map[int]float64, years int, now time.Time) map[string]any {
	var members []string
	for name := range a.Series {
		if strings.HasPrefix(name, "river_discharge_member") {
			members = append(members, name)
		}
	}
	slices.Sort(members)
	if len(members) == 0 {
		members = []string{"river_discharge"}
	}
	n := len(a.Times)
	series := map[string][]any{"time": {}, "median": {}, "p25": {}, "p75": {}, "min": {}, "max": {}, "control": {}}
	today := now.UTC().Format("2006-01-02")
	peaks := make([]float64, len(members))
	for k := range peaks {
		peaks[k] = math.Inf(-1)
	}
	peakMedian, peakDay := math.Inf(-1), ""
	for i := range n {
		var values []float64
		for k, m := range members {
			v := a.Series[m][i]
			if math.IsNaN(v) {
				continue
			}
			values = append(values, v)
			if a.Times[i] >= today {
				peaks[k] = math.Max(peaks[k], v)
			}
		}
		slices.Sort(values)
		median := quantile(values, 0.5)
		series["time"] = append(series["time"], a.Times[i])
		series["median"] = append(series["median"], nanToNil(median))
		series["p25"] = append(series["p25"], nanToNil(quantile(values, 0.25)))
		series["p75"] = append(series["p75"], nanToNil(quantile(values, 0.75)))
		series["min"] = append(series["min"], nanToNil(quantile(values, 0)))
		series["max"] = append(series["max"], nanToNil(quantile(values, 1)))
		control := math.NaN()
		if c, ok := a.Series["river_discharge"]; ok {
			control = c[i]
		}
		series["control"] = append(series["control"], nanToNil(control))
		if a.Times[i] >= today && !math.IsNaN(median) && median > peakMedian {
			peakMedian, peakDay = median, a.Times[i]
		}
	}
	payload := map[string]any{
		"source": "glofas", "lon": a.Lon, "lat": a.Lat, "series": series, "members": len(members), "attribution": glofasAttribution,
	}
	if peakDay != "" {
		payload["peak"] = map[string]any{"time": peakDay, "median": peakMedian}
	}
	period := 0
	if thresholds != nil {
		th, probability := map[string]any{}, map[string]any{}
		for _, t := range glofasPeriods {
			key := strconv.Itoa(t)
			th[key] = thresholds[t]
			over := 0
			for _, p := range peaks {
				if p >= thresholds[t] {
					over++
				}
			}
			probability[key] = float64(over) / float64(len(peaks))
			if peakDay != "" && peakMedian >= thresholds[t] {
				period = t
			}
		}
		payload["thresholds"], payload["probability"], payload["years"] = th, probability, years
	}
	payload["returnPeriod"], payload["levelNumber"] = period, glofasLevel(period)
	payload["level"] = []string{"none", "yellow", "orange", "red"}[glofasLevel(period)]
	return payload
}
