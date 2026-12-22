package nodes

import (
	"context"
	"io"
	"math"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"pipelines/geo"
)

func TestEcmwfStepsRunsAndIndex(t *testing.T) {
	steps := ecmwfSteps(150)
	if steps[0] != 0 || steps[1] != 3 || steps[48] != 144 || steps[len(steps)-1] != 150 || len(steps) != 50 {
		t.Error(steps)
	}
	if s := ecmwfSteps(1000); s[len(s)-1] != 360 {
		t.Error(s[len(s)-1])
	}
	runs := ecmwfRuns(time.Date(2026, 12, 22, 9, 30, 0, 0, time.UTC))
	if runs[0] != time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC) || runs[1] != time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC) {
		t.Error(runs)
	}
	if u := ecmwfURL(runs[1], 6); u != "https://data.ecmwf.int/forecasts/20261221/12z/ifs/0p25/oper/20261221120000-6h-oper-fc.grib2" {
		t.Error(u)
	}
	if u := ecmwfIndexURL(runs[1], 6); !strings.HasSuffix(u, "-6h-oper-fc.index") {
		t.Error(u)
	}
	index := `{"domain": "g", "levtype": "sfc", "param": "2t", "_offset": 100, "_length": 50}
{"domain": "g", "levelist": "850", "levtype": "pl", "param": "2t", "_offset": 5, "_length": 9}
{"domain": "g", "levtype": "sfc", "param": "10u", "_offset": 0, "_length": 30}
{"domain": "g", "levtype": "sfc", "param": "lsm", "_offset": 300, "_length": 30}
`
	ranges, err := parseEcmwfIndex([]byte(index), []string{"2t", "10u", "10v"})
	if err != nil || len(ranges) != 2 || ranges["2t"] != (ecmwfRange{100, 50}) {
		t.Fatal(ranges, err)
	}
	if h := ecmwfRangeHeader(ranges); h != "bytes=0-29,100-149" {
		t.Error(h)
	}
	if _, err := parseEcmwfIndex([]byte("<html>"), nil); err == nil {
		t.Error("an index that is not JSON")
	}
}

func TestEcmwfConfigAndSet(t *testing.T) {
	if _, err := parseWeatherConfig(map[string]any{"source": "ecmwf-opendata", "variables": []any{"precipitation_probability"}}); err == nil {
		t.Error("a variable ECMWF does not give")
	}
	if _, err := parseWeatherConfig(map[string]any{"source": "ecmwf-opendata", "hours": 384.0}); err == nil {
		t.Error("more than 360 hours")
	}
	c, err := parseWeatherConfig(map[string]any{"source": "ecmwf-opendata", "center": "point", "lon": -0.37, "lat": 39.47,
		"variables": []any{"temperature_2m", "precipitation", "wind_10m", "relative_humidity_2m", "shortwave_radiation"}})
	if err != nil {
		t.Fatal(err)
	}
	if p := c.ecmwfParams(); strings.Join(p, ",") != "2t,tp,10u,10v,2d,ssrd" {
		t.Error(p)
	}
	g, err := geo.Around(-0.37, 39.47, 10000, 2, 2)
	if err != nil {
		t.Fatal(err)
	}
	cells := ecmwfCells(g)
	if len(cells) != 4 || math.Abs(cells[0][0]+0.37) > 0.2 {
		t.Error(cells)
	}
	fill := func(v float64) []float64 { return []float64{v, v, v, v} }
	run := time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)
	fields := []map[string][]float64{
		{"2t": fill(283.15), "2d": fill(283.15), "tp": fill(0), "10u": fill(3), "10v": fill(-4)},
		{"2t": fill(285.15), "2d": fill(278.15), "tp": fill(0.002), "ssrd": fill(10800 * 200), "10u": fill(1), "10v": fill(1)},
	}
	set, err := c.ecmwfSet(g, run, []int{0, 3}, fields, run.Add(8*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if set.Times[1] != run.Add(3*time.Hour) || set.Source != "ecmwf-opendata:ifs025" || set.Attribution == "" {
		t.Error(set.Times, set.Source)
	}
	near := func(got float32, want float64) bool { return math.Abs(float64(got)-want) < 1e-3 }
	v := set.Values
	if !near(v["temperature_2m"][1][2], 12) || !near(v["relative_humidity_2m"][0][0], 100) || v["relative_humidity_2m"][1][0] > 70 {
		t.Error(v["temperature_2m"][1][2], v["relative_humidity_2m"][1][0])
	}
	// accumulations: the interval that ends at each step, nothing at the first
	if !math.IsNaN(float64(v["precipitation"][0][0])) || !near(v["precipitation"][1][3], 2) || !near(v["shortwave_radiation"][1][1], 200) {
		t.Error(v["precipitation"], v["shortwave_radiation"])
	}
	if !near(v["wind_10m.u"][0][0], 3) || !near(v["wind_10m.v"][0][0], -4) {
		t.Error(v["wind_10m.u"], v["wind_10m.v"])
	}
	if _, err := c.ecmwfSet(g, run, []int{0, 3}, fields[:1], run); err == nil {
		t.Error("a step without its fields")
	}
}

// the open data of ECMWF read for real, with ecCodes (ECMWF_LIVE=1)
func TestEcmwfLive(t *testing.T) {
	if os.Getenv("ECMWF_LIVE") == "" {
		t.Skip("ECMWF_LIVE=1 reads the open data of ECMWF")
	}
	c, err := parseWeatherConfig(map[string]any{"source": "ecmwf-opendata", "center": "point", "lon": -0.376, "lat": 39.47,
		"radiusKm": 60.0, "cells": 4.0, "hours": 24.0, "variables": []any{"temperature_2m", "precipitation", "wind_10m", "cloud_cover", "wind_gusts_10m"}})
	if err != nil {
		t.Fatal(err)
	}
	g, _ := geo.Around(-0.376, 39.47, 60000, 4, 4)
	get := func(ctx context.Context, url string, header map[string]string) (int, []byte, error) {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		for k, v := range header {
			req.Header.Set(k, v)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			return 0, nil, err
		}
		defer res.Body.Close()
		data, err := io.ReadAll(io.LimitReader(res.Body, ecmwfMaxStepBytes+1))
		return res.StatusCode, data, err
	}
	set, err := c.ecmwfFetch(context.Background(), get, g, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	for k, at := range set.Times {
		t.Logf("%s T %.1f °C, rain %.2f mm, wind %.1f %.1f, clouds %.0f %%, gusts %.1f", at.Format(time.RFC3339),
			set.Values["temperature_2m"][k][5], set.Values["precipitation"][k][5], set.Values["wind_10m.u"][k][5],
			set.Values["wind_10m.v"][k][5], set.Values["cloud_cover"][k][5], set.Values["wind_gusts_10m"][k][5])
	}
}
