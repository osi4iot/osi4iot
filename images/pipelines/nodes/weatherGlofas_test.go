package nodes

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

func floodJSON(t *testing.T, times []string, series map[string][]any) []byte {
	daily := map[string]any{"time": times}
	for k, v := range series {
		daily[k] = v
	}
	data, err := json.Marshal(map[string]any{"latitude": 39.475, "longitude": -0.375, "daily": daily})
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestGlofasThresholdsAndPayload(t *testing.T) {
	if _, err := parseWeatherConfig(map[string]any{"source": "glofas", "forecastDays": 300.0}); err == nil {
		t.Error("300 days")
	}
	c, err := parseWeatherConfig(map[string]any{"source": "glofas", "forecastDays": 10.0, "pastDays": 2.0})
	if err != nil {
		t.Fatal(err)
	}
	if u := c.glofasForecastURL(-0.37, 39.47, ""); !strings.Contains(u, "forecast_days=10") || !strings.Contains(u, "ensemble=true") || !strings.HasPrefix(u, floodAPI) {
		t.Error(u)
	}
	if u := glofasRetroURL(-0.37, 39.47, "k", time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)); !strings.Contains(u, "end_date=2025-12-31") || !strings.HasPrefix(u, floodCustomerAPI) {
		t.Error(u)
	}
	// 30 years whose annual maxima go from 100 to 390 (the rest of the days 10)
	var times []string
	var values []any
	for y := 1990; y < 2020; y++ {
		for d := 0; d < 365; d++ {
			times = append(times, time.Date(y, 1, 1, 0, 0, 0, 0, time.UTC).AddDate(0, 0, d).Format("2006-01-02"))
			v := 10.0
			if d == 100 {
				v = float64(100 + 10*(y-1990))
			}
			values = append(values, v)
		}
	}
	retro, err := parseFlood(floodJSON(t, times, map[string][]any{"river_discharge": values}))
	if err != nil {
		t.Fatal(err)
	}
	th, years, err := glofasThresholds(retro)
	if err != nil || years != 30 {
		t.Fatal(err, years)
	}
	// Gumbel of mean 245 and deviation 88.03: Q2 = 230.5, Q100 = 521.1
	if math.Abs(th[2]-230.5) > 0.5 || math.Abs(th[100]-521.1) > 0.5 || !(th[5] < th[10] && th[10] < th[20]) {
		t.Error(th)
	}
	// a forecast of 3 days from today with 4 members: two pass Q5 (about 309), the median peak passes Q2
	now := time.Date(2026, 12, 22, 9, 0, 0, 0, time.UTC)
	days := []string{"2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"}
	series := map[string][]any{"river_discharge": {900.0, 200, 210, 220}}
	for k, peak := range []float64{150, 240, 320, 400} {
		series[fmt.Sprintf("river_discharge_member%02d", k+1)] = []any{999.0, 100, peak, 100}
	}
	forecast, err := parseFlood(floodJSON(t, days, series))
	if err != nil {
		t.Fatal(err)
	}
	p := glofasPayload(forecast, th, years, now)
	prob := p["probability"].(map[string]any)
	if p["members"] != 4 || prob["2"] != 0.75 || prob["5"] != 0.5 || prob["100"] != 0.0 {
		t.Error(p["members"], prob)
	}
	// the median of the 23rd: (240 + 320) / 2 = 280 > Q2: yellow; the 21st (999, before today) does not count
	if p["returnPeriod"] != 2 || p["levelNumber"] != 1 || p["level"] != "yellow" || p["peak"].(map[string]any)["time"] != "2026-12-23" {
		t.Error(p["returnPeriod"], p["level"], p["peak"])
	}
	s := p["series"].(map[string][]any)
	if len(s["median"]) != 4 || s["median"][2] != 280.0 || s["control"][1] != 200.0 {
		t.Error(s["median"], s["control"])
	}
	// without thresholds: the series and level 0
	p = glofasPayload(forecast, nil, 0, now)
	if p["levelNumber"] != 0 || p["thresholds"] != nil {
		t.Error(p)
	}
	if _, err := parseFlood([]byte(`{"error":true,"reason":"No data is available"}`)); err == nil || !strings.Contains(err.Error(), "No data") {
		t.Error(err)
	}
	// few years
	short, _ := parseFlood(floodJSON(t, times[:365*5], map[string][]any{"river_discharge": values[:365*5]}))
	if _, _, err := glofasThresholds(short); err == nil {
		t.Error("5 years")
	}
}

// GloFAS read for real at the Ebro in Zaragoza (GLOFAS_LIVE=1)
func TestGlofasLive(t *testing.T) {
	if os.Getenv("GLOFAS_LIVE") == "" {
		t.Skip("GLOFAS_LIVE=1 reads GloFAS")
	}
	c, _ := parseWeatherConfig(map[string]any{"source": "glofas", "forecastDays": 15.0, "pastDays": 1.0})
	get := func(u string) *floodAnswer {
		res, err := http.Get(u)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		data, _ := io.ReadAll(res.Body)
		a, err := parseFlood(data)
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	forecast := get(c.glofasForecastURL(-0.876, 41.66, ""))
	retro := get(glofasRetroURL(forecast.Lon, forecast.Lat, "", time.Now()))
	th, years, err := glofasThresholds(retro)
	if err != nil {
		t.Fatal(err)
	}
	p := glofasPayload(forecast, th, years, time.Now())
	t.Logf("cell %.3f, %.3f; %d years; thresholds %v; peak %v; probability %v; level %v", forecast.Lon, forecast.Lat, years, p["thresholds"], p["peak"], p["probability"], p["level"])
}
