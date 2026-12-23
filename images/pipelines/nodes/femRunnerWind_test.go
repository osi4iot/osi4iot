package nodes

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
	"time"
)

var windTestNow = time.Date(2026, 12, 23, 10, 20, 0, 0, time.UTC)

func windJobFor(t *testing.T, settings, payload map[string]any) (map[string]any, map[string]any, error) {
	t.Helper()
	w, err := parseWindConfig(settings)
	if err != nil {
		return nil, nil, err
	}
	wr, err := readWindRequest(w, payload, windTestNow)
	if err != nil {
		return nil, nil, err
	}
	return wr.windJob(floodTestTerrain(t))
}

// the message of a Weather node: hourly from 08:00, wind_10m
func weatherMessage(hours int) map[string]any {
	var times, speeds, dirs []any
	for h := range hours {
		times = append(times, time.Date(2026, 12, 23, 8+h, 0, 0, 0, time.UTC).Format(time.RFC3339))
		speeds = append(speeds, 5+float64(h))
		dirs = append(dirs, 270.0)
	}
	dirs[3] = nil
	return map[string]any{"source": "open-meteo", "lon": -0.39, "lat": 39.47,
		"series": map[string]any{"time": times, "wind_10m_speed": speeds, "wind_10m_direction": dirs}}
}

func TestWindJobFromForecast(t *testing.T) {
	model, geoSet, err := windJobFor(t, map[string]any{"windHours": 4.0, "windHeights": "10, 50", "windSet": "local_wind"}, weatherMessage(12))
	if err != nil {
		t.Fatal(err)
	}
	// from 09:20 to 14:20: 10:00, 12:00, 13:00, 14:00 (11:00 has no direction)
	times := model["times"].([]map[string]any)
	if len(times) != 4 || times[0]["t"] != 0.0 || times[1]["t"] != 7200.0 || geoSet["start"] != "2026-12-23T10:00:00Z" {
		t.Fatalf("times %v, start %v", times, geoSet["start"])
	}
	st := times[0]["stations"].([]map[string]any)[0]
	// the centre of the terrain: cell (14.5, 9.5) of 10 m
	if math.Abs(st["x"].(float64)-145) > 1 || math.Abs(st["y"].(float64)-95) > 1 || st["speed"] != 7.0 || st["height"] != 10.0 {
		t.Fatalf("station %v", st)
	}
	if model["nx"] != 30 || model["dx"] != 10.0 || model["roughness"] != 0.1 || model["elevation"].([]any)[0] != nil {
		t.Fatalf("model %v", model)
	}
	if h := model["heights"].([]float64); len(h) != 2 || h[1] != 50 {
		t.Fatalf("heights %v", h)
	}
	if geoSet["name"] != "local_wind" || geoSet["source"] != "osi4iot:wind" || !strings.Contains(geoSet["attribution"].(string), "IGN") {
		t.Fatalf("geo %v", geoSet)
	}
	// the same forecast, the same hash; another one, another
	again, geo2, _ := windJobFor(t, map[string]any{"windHours": 4.0, "windHeights": "10, 50", "windSet": "local_wind"}, weatherMessage(12))
	other, geo3, _ := windJobFor(t, map[string]any{"windHours": 5.0, "windHeights": "10, 50", "windSet": "local_wind"}, weatherMessage(12))
	if windHash(model, geoSet) != windHash(again, geo2) || windHash(model, geoSet) == windHash(other, geo3) {
		t.Fatal("the hash of the winds")
	}
}

func TestWindJobFromStations(t *testing.T) {
	payload := map[string]any{}
	if err := json.Unmarshal([]byte(`{"wind": {"heights": [2, 10], "roughness": 0.5, "layers": 12,
		"times": [{"time": "2026-12-23T11:00:00Z", "stations": [{"lon": -0.39, "lat": 39.47, "speed": 4, "direction": 90}]},
		          {"time": "2026-12-23T10:00:00Z", "stations": [{"lon": -0.39, "lat": 39.47, "height": 3, "speed": 3, "direction": 80},
		                                                       {"lon": -0.391, "lat": 39.47, "speed": 2, "direction": 70}]}],
		"probes": [{"name": "crane", "lon": -0.3905, "lat": 39.4702}]}}`), &payload); err != nil {
		t.Fatal(err)
	}
	model, geoSet, err := windJobFor(t, map[string]any{}, payload)
	if err != nil {
		t.Fatal(err)
	}
	times := model["times"].([]map[string]any)
	if len(times) != 2 || len(times[0]["stations"].([]map[string]any)) != 2 || times[1]["t"] != 3600.0 || geoSet["start"] != "2026-12-23T10:00:00Z" {
		t.Fatalf("times %v", times)
	}
	probe := model["probes"].([]map[string]any)[0]
	if probe["name"] != "crane" || model["layers"] != 12 || model["roughness"] != 0.5 {
		t.Fatalf("model %v", model)
	}
}

func TestWindJobRefused(t *testing.T) {
	cases := map[string]struct {
		settings map[string]any
		payload  string
	}{
		"no wind":        {nil, `{"temperature": 3}`},
		"unknown":        {nil, `{"wind": {"speed": 3}}`},
		"bad height":     {map[string]any{"windHeights": "50, 10"}, `{}`},
		"no forecast":    {nil, `{"lon": 0, "lat": 0, "series": {"time": ["2020-01-01T00:00:00Z"], "wind_10m_speed": [3], "wind_10m_direction": [3]}}`},
		"same time":      {nil, `{"wind": {"times": [{"time": "2026-12-23T10:00:00Z", "stations": [{"lon": 0, "lat": 0, "speed": 1, "direction": 1}]}, {"time": "2026-12-23T10:00:00Z", "stations": [{"lon": 0, "lat": 0, "speed": 1, "direction": 1}]}]}}`},
		"no stations":    {nil, `{"wind": {"times": [{"time": "2026-12-23T10:00:00Z", "stations": []}]}}`},
		"too many nodes": {map[string]any{"layers": 60.0}, `{"wind": {"layers": 61}}`},
	}
	for name, c := range cases {
		payload := map[string]any{}
		if err := json.Unmarshal([]byte(c.payload), &payload); err != nil {
			t.Fatal(err)
		}
		settings := c.settings
		if settings == nil {
			settings = map[string]any{}
		}
		if _, _, err := windJobFor(t, settings, payload); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
	if _, err := parseFemRunnerConfig(map[string]any{"kind": "wind"}); err == nil || !strings.Contains(err.Error(), "slide") {
		t.Fatalf("a wind without slide: %v", err)
	}
}
