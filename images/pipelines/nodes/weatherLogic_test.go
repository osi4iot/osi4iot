package nodes

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"strings"
	"testing"
	"time"

	"pipelines/geo"
)

func TestWeatherConfig(t *testing.T) {
	c, err := parseWeatherConfig(map[string]any{"variables": []any{"temperature_2m", "wind_10m"}, "cells": 3.0, "radiusKm": 5.0, "slide": "site"})
	if err != nil {
		t.Fatal(err)
	}
	if c.Model != "best_match" || c.Center != "asset" || c.Hours != 48 || c.Period != time.Hour || c.Set != "weather" || len(c.Variables) != 2 {
		t.Errorf("%+v", c)
	}
	if got := strings.Join(c.hourly(), ","); got != "temperature_2m,wind_speed_10m,wind_direction_10m" {
		t.Error(got)
	}
	for _, bad := range []map[string]any{
		{"variables": []any{"snow_depth_on_mars"}},
		{"center": "point"},
		{"cells": 30.0},
		{"everyMinutes": 5.0},
		{"slide": "a:b"},
		{"model": "Not a model"},
		{"hours": 1000.0},
	} {
		if _, err := parseWeatherConfig(bad); err == nil {
			t.Errorf("%v is valid", bad)
		}
	}
}

func TestWeatherURLs(t *testing.T) {
	c, _ := parseWeatherConfig(map[string]any{"cells": 11.0, "variables": "temperature_2m"})
	g, _ := geo.Around(-0.376, 39.47, 10000, 11, 11)
	urls := c.weatherURLs(g, "")
	// 121 points: 100 and 21
	if len(urls) != 2 {
		t.Fatalf("%d requests", len(urls))
	}
	u, _ := url.Parse(urls[1])
	q := u.Query()
	if n := len(strings.Split(q.Get("latitude"), ",")); n != 21 || q.Get("timezone") != "GMT" || q.Get("wind_speed_unit") != "ms" || q.Get("forecast_hours") != "48" {
		t.Errorf("%d points, %v", n, q)
	}
	// with the commercial key of the organization
	keyed, _ := url.Parse(c.weatherURLs(g, "k3y")[0])
	if keyed.Host != "customer-api.open-meteo.com" || keyed.Query().Get("apikey") != "k3y" {
		t.Error(keyed)
	}
}

// an answer of Open-Meteo for the points of a grid: the temperature grows to the east, the wind comes from the west
func openMeteoAnswer(g geo.Grid, hours int) []byte {
	var points []map[string]any
	for j := range g.Ny {
		for i := range g.Nx {
			times, temp, speed, dir := []string{}, []any{}, []any{}, []any{}
			for h := range hours {
				times = append(times, fmt.Sprintf("2026-12-22T%02d:00", 6+h))
				temp = append(temp, 10.0+float64(i)+float64(h))
				speed = append(speed, 5.0)
				dir = append(dir, 270.0)
			}
			temp[0] = nil
			points = append(points, map[string]any{"latitude": 39.47, "longitude": -0.37 + float64(i)*0.01 + float64(j)*0, "hourly": map[string]any{
				"time": times, "temperature_2m": temp, "wind_speed_10m": speed, "wind_direction_10m": dir}})
		}
	}
	data, _ := json.Marshal(points)
	return data
}

func TestWeatherSet(t *testing.T) {
	c, _ := parseWeatherConfig(map[string]any{"cells": 3.0, "variables": []any{"temperature_2m", "wind_10m"}})
	g, _ := geo.Around(-0.376, 39.47, 5000, 3, 3)
	points, err := parseOpenMeteo(openMeteoAnswer(g, 4))
	if err != nil {
		t.Fatal(err)
	}
	s, err := c.weatherSet(g, points, time.Date(2026, 12, 22, 5, 30, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Times) != 4 || !s.Times[1].Equal(time.Date(2026, 12, 22, 7, 0, 0, 0, time.UTC)) || s.Source != "open-meteo:best_match" {
		t.Errorf("%v %s", s.Times, s.Source)
	}
	// the wind from the west blows to the east: u = 5, v = 0
	if u, v := s.Values["wind_10m.u"][0][4], s.Values["wind_10m.v"][0][4]; math.Abs(float64(u)-5) > 1e-5 || math.Abs(float64(v)) > 1e-5 {
		t.Errorf("u %f v %f", u, v)
	}
	if !math.IsNaN(float64(s.Values["temperature_2m"][0][0])) || s.Values["temperature_2m"][1][2] != 13 {
		t.Errorf("temperature %v", s.Values["temperature_2m"][1])
	}
	series := weatherSeries(s, -0.376, 39.47)
	speeds := series["wind_10m_speed"].([]any)
	directions := series["wind_10m_direction"].([]any)
	temps := series["temperature_2m"].([]any)
	if speeds[2] != 5.0 || directions[2] != 270.0 || temps[0] != nil || temps[3] != 14.0 || len(series["time"].([]string)) != 4 {
		t.Errorf("%v", series)
	}
	// a point alone, and an error
	one, err := parseOpenMeteo([]byte(`{"hourly": {"time": ["2026-12-22T06:00"], "temperature_2m": [1.5]}}`))
	if err != nil || len(one) != 1 {
		t.Errorf("%v %v", one, err)
	}
	if _, err := parseOpenMeteo([]byte(`{"error": true, "reason": "Cannot initialize WeatherVariable"}`)); err == nil || !strings.Contains(err.Error(), "Cannot initialize") {
		t.Error(err)
	}
	if _, err := c.weatherSet(g, points[:5], time.Now()); err == nil {
		t.Error("missing points are accepted")
	}
}
