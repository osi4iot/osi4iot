package nodes

// The wind climate of the comfort of the pedestrians (femRunnerCfd.go, docs/cfd_viento.md §12): the hourly wind at 10 m
// of ERA5 at the centre over the last whole years, through the archive of Open-Meteo (with the organization's key of
// Open-Meteo when it has one), counted by direction (36 sectors of 10°, centred on 0°, 10°…) and speed (classes of
// 0.5 m/s up to 30 m/s, the last one takes the faster). The climate of some years does not change: it is kept in the
// memory of the node and in the digital twin's KV by centre and years.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"pipelines/function_library"
)

const (
	cfdCriteriaLawson  = "lawson"
	cfdCriteriaNen8100 = "nen8100"
	cfdMaxComfortYears = 30

	climateSectors  = 36
	climateBin      = 0.5
	climateClasses  = 60
	climateMaxBytes = 64 << 20
	climateTimeout  = 90 * time.Second

	openMeteoArchive         = "https://archive-api.open-meteo.com/v1/archive"
	openMeteoArchiveCustomer = "https://customer-archive-api.open-meteo.com/v1/archive"
	climateSource            = "ERA5 (Copernicus Climate Change Service, CC BY 4.0) through Open-Meteo (CC BY 4.0)"
)

// cfdClimate is the wind climate of a point: Hours[sector][class] of the wind at 10 m
type cfdClimate struct {
	From   string      `json:"from"`
	To     string      `json:"to"`
	Bin    float64     `json:"bin"`
	Hours  [][]float64 `json:"hours"`
	Count  int         `json:"count"`
	Source string      `json:"source"`
}

// climateYears is the whole years of a climate: the last ones before the current one
func climateYears(now time.Time, years int) (from, to string) {
	last := now.UTC().Year() - 1
	return fmt.Sprintf("%d-01-01", last-years+1), fmt.Sprintf("%d-12-31", last)
}

// climateURL is the request of the archive of Open-Meteo
func climateURL(lon, lat float64, from, to, key string) string {
	q := url.Values{}
	q.Set("latitude", strconv.FormatFloat(lat, 'f', 4, 64))
	q.Set("longitude", strconv.FormatFloat(lon, 'f', 4, 64))
	q.Set("start_date", from)
	q.Set("end_date", to)
	q.Set("hourly", "wind_speed_10m,wind_direction_10m")
	q.Set("models", "era5")
	q.Set("wind_speed_unit", "ms")
	q.Set("timezone", "GMT")
	q.Set("timeformat", "unixtime")
	if key != "" {
		q.Set("apikey", key)
		return openMeteoArchiveCustomer + "?" + q.Encode()
	}
	return openMeteoArchive + "?" + q.Encode()
}

// readClimate counts the hours of the answer of the archive by direction and speed
func readClimate(data []byte, from, to string) (*cfdClimate, error) {
	var answer struct {
		Error  bool   `json:"error"`
		Reason string `json:"reason"`
		Hourly struct {
			Speed     []*float64 `json:"wind_speed_10m"`
			Direction []*float64 `json:"wind_direction_10m"`
		} `json:"hourly"`
	}
	if err := json.Unmarshal(data, &answer); err != nil {
		return nil, fmt.Errorf("the archive of Open-Meteo did not answer JSON: %w", err)
	}
	if answer.Error {
		return nil, fmt.Errorf("the archive of Open-Meteo: %s", answer.Reason)
	}
	h := answer.Hourly
	if len(h.Speed) != len(h.Direction) {
		return nil, errors.New("the archive of Open-Meteo answered speeds and directions of different lengths")
	}
	c := &cfdClimate{From: from, To: to, Bin: climateBin, Hours: make([][]float64, climateSectors), Source: climateSource}
	for s := range c.Hours {
		c.Hours[s] = make([]float64, climateClasses)
	}
	width := 360.0 / climateSectors
	for k := range h.Speed {
		if h.Speed[k] == nil || h.Direction[k] == nil || !finite(*h.Speed[k], *h.Direction[k]) || *h.Speed[k] < 0 {
			continue
		}
		d := math.Mod(math.Mod(*h.Direction[k], 360)+360, 360)
		s := int(math.Floor(d/width+0.5)) % climateSectors
		b := min(int(*h.Speed[k]/climateBin), climateClasses-1)
		c.Hours[s][b]++
		c.Count++
	}
	if c.Count == 0 {
		return nil, errors.New("the archive of Open-Meteo has no winds of ERA5 there")
	}
	return c, nil
}

func (n *FemRunnerNode) climateKvKey(key string) string {
	sum := sha256.Sum256([]byte(key))
	return n.state.prefix + "_climate." + hex.EncodeToString(sum[:8])
}

// climateAt is the wind climate of a point over some years: from the memory of the node, the digital twin's KV or the
// archive of Open-Meteo
func (n *FemRunnerNode) climateAt(ctx context.Context, lon, lat float64, years int) (*cfdClimate, error) {
	from, to := climateYears(time.Now(), years)
	key := fmt.Sprintf("%.3f %.3f %s %s", lon, lat, from, to)
	n.cfdMu.Lock()
	got := n.climates[key]
	n.cfdMu.Unlock()
	if got != nil {
		return got, nil
	}
	kv, kvErr := n.GetDigitalTwinKvStore(n.GetDigitalTwinId())
	if kvErr == nil {
		var stored cfdClimate
		if err := kv.GetValue(ctx, n.climateKvKey(key), &stored); err == nil && stored.Count > 0 {
			n.keepClimate(key, &stored)
			return &stored, nil
		}
	}
	apiKey, err := n.Fm.GetGeoProviderKey(ctx, n.GetOrgId(), "openmeteo")
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, climateTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, climateURL(lon, lat, from, to, apiKey), nil)
	if err != nil {
		return nil, err
	}
	res, err := n.Fm.GetFunctionHttpClient().Do(req)
	if err != nil {
		return nil, fmt.Errorf("the archive of Open-Meteo (ERA5): %w", function_library.WithoutURL(err))
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, climateMaxBytes))
	if err != nil {
		return nil, fmt.Errorf("the archive of Open-Meteo (ERA5): %w", err)
	}
	if res.StatusCode != http.StatusOK {
		var answer struct {
			Reason string `json:"reason"`
		}
		_ = json.Unmarshal(data, &answer)
		return nil, fmt.Errorf("the archive of Open-Meteo (ERA5) answered %d: %s", res.StatusCode, answer.Reason)
	}
	climate, err := readClimate(data, from, to)
	if err != nil {
		return nil, err
	}
	n.keepClimate(key, climate)
	if kvErr == nil {
		if err := kv.SetValue(ctx, n.climateKvKey(key), climate); err != nil {
			n.HandleWarn("Wind around buildings: the wind climate was not kept: " + err.Error())
		}
	}
	return climate, nil
}

func (n *FemRunnerNode) keepClimate(key string, c *cfdClimate) {
	n.cfdMu.Lock()
	defer n.cfdMu.Unlock()
	if n.climates == nil {
		n.climates = map[string]*cfdClimate{}
	}
	n.climates[key] = c
}
