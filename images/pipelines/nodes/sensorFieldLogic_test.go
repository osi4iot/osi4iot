package nodes

import (
	"math"
	"testing"
	"time"
)

func sensorFieldTestConfig(t *testing.T, extra map[string]any) *sensorFieldConfig {
	settings := map[string]any{
		"variables": []any{
			map[string]any{"name": "temperature", "path": "t", "units": "°C"},
			map[string]any{"name": "wind", "path": "ws", "directionPath": "wd", "units": "m/s"},
		},
		"cells": 10.0,
	}
	for k, v := range extra {
		settings[k] = v
	}
	c, err := parseSensorFieldConfig(settings)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestSensorFieldConfig(t *testing.T) {
	c := sensorFieldTestConfig(t, nil)
	if c.Center != "points" || c.Period != 10*time.Minute || c.KeepTimes != 48 || c.Set != "sensors" || !c.Variables[1].vector() {
		t.Errorf("%+v", c)
	}
	for _, bad := range []map[string]any{
		{"variables": []any{}},
		{"variables": []any{map[string]any{"name": "1t", "path": "t"}}},
		{"variables": []any{map[string]any{"name": "t", "path": "t"}, map[string]any{"name": "t", "path": "u"}}},
		{"variables": "t"},
		{"variables": []any{map[string]any{"name": "t", "path": "t"}}, "cells": 500.0},
		{"variables": []any{map[string]any{"name": "t", "path": "t"}}, "center": "point"},
		{"variables": []any{map[string]any{"name": "t", "path": "t"}}, "everyMinutes": 0.5},
		{"variables": []any{map[string]any{"name": "t", "path": "t"}}, "keepTimes": 1000.0},
	} {
		if _, err := parseSensorFieldConfig(bad); err == nil {
			t.Errorf("%v is valid", bad)
		}
	}
}

func TestSensorFieldPoints(t *testing.T) {
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	// one point a message: its id, or its topic
	c := sensorFieldTestConfig(t, nil)
	points, skipped := c.pointsOf("dev2pdb_1", map[string]any{"id": "S1", "lon": -0.37, "lat": 39.47, "t": 14.5, "ws": 5.0, "wd": 270.0}, now)
	p := points["S1"]
	if skipped != 0 || p.Values["temperature"] != 14.5 || math.Abs(p.Values["wind.u"]-5) > 1e-9 || math.Abs(p.Values["wind.v"]) > 1e-9 {
		t.Errorf("%v %d", points, skipped)
	}
	points, _ = c.pointsOf("dev2pdb_2", map[string]any{"lon": -0.36, "lat": 39.48, "t": 13.0}, now)
	if _, ok := points["dev2pdb_2"]; !ok {
		t.Errorf("%v", points)
	}
	// a list: the stations of the Weather node, by their position without an id; one without position is left out
	c = sensorFieldTestConfig(t, map[string]any{"listPath": "payload.stations", "idPath": "code"})
	points, skipped = c.pointsOf("x", map[string]any{"stations": []any{
		map[string]any{"code": "A", "lon": -0.37, "lat": 39.47, "t": 14.0},
		map[string]any{"lon": -0.30, "lat": 39.40, "t": 16.0},
		map[string]any{"code": "C", "t": 1.0},
		map[string]any{"code": "D", "lon": -0.2, "lat": 39.5},
	}}, now)
	if len(points) != 2 || skipped != 2 || points["-0.300000,39.400000"].Values["temperature"] != 16 {
		t.Errorf("%v %d", points, skipped)
	}
}

func TestSensorFieldSnapshotsAndSet(t *testing.T) {
	c := sensorFieldTestConfig(t, map[string]any{"keepTimes": 3.0, "maxAgeMinutes": 30.0})
	t0 := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	s := &sensorFieldState{}
	add := func(id string, lon, lat, temp float64, at time.Time) {
		points, _ := c.pointsOf("x", map[string]any{"id": id, "lon": lon, "lat": lat, "t": temp, "ws": 3.0, "wd": 180.0}, at)
		s.add(points)
	}
	add("A", -0.40, 39.45, 10, t0)
	add("B", -0.34, 39.45, 20, t0)
	add("C", -0.37, 39.50, 15, t0)
	if n := s.snapshot(t0, c.MaxAge, c.KeepTimes); n != 3 {
		t.Fatal(n)
	}
	// a message with only the wind keeps the temperature
	points, _ := c.pointsOf("x", map[string]any{"id": "A", "lon": -0.40, "lat": 39.45, "ws": 4.0, "wd": 180.0}, t0.Add(10*time.Minute))
	s.add(points)
	if s.Points["A"].Values["temperature"] != 10 || math.Abs(s.Points["A"].Values["wind.v"]-4) > 1e-9 {
		t.Errorf("%v", s.Points["A"])
	}
	// C is old 40 minutes later: it is left out (and forgotten)
	add("B", -0.34, 39.45, 22, t0.Add(30*time.Minute))
	if n := s.snapshot(t0.Add(40*time.Minute), c.MaxAge, c.KeepTimes); n != 2 || len(s.Points) != 2 {
		t.Errorf("%d points, %v", n, s.Points)
	}
	s.snapshot(t0.Add(50*time.Minute), c.MaxAge, c.KeepTimes)
	s.snapshot(t0.Add(60*time.Minute), c.MaxAge, c.KeepTimes)
	if len(s.History) != 3 || s.History[0].T != t0.Add(40*time.Minute).UnixMilli() {
		t.Errorf("%d snapshots", len(s.History))
	}
	g, err := c.grid(s.History, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if g.Nx != 10 || g.Ny < 2 || g.Ny > 10 {
		t.Errorf("%+v", g)
	}
	set, err := c.set(g, s.History, t0)
	if err != nil {
		t.Fatal(err)
	}
	if len(set.Times) != 3 || set.Source != "sensors" || len(set.Variables) != 2 || set.Variables[1].Kind != "vector" {
		t.Errorf("%+v", set.Variables)
	}
	// between the points the temperature is between theirs; the wind from the south blows to the north
	for _, v := range set.Values["temperature"][0] {
		if v < 10 || v > 22 {
			t.Fatal(v)
		}
	}
	if v := set.Values["wind.v"][0][0]; v < 2.9 || v > 4.1 {
		t.Error(v)
	}
	// around a point
	c = sensorFieldTestConfig(t, map[string]any{"center": "point", "lon": -0.37, "lat": 39.47, "radiusKm": 2.0})
	if g, err := c.grid(nil, 0, 0); err != nil || g.Nx != 10 || g.Ny != 10 || g.CRS != "EPSG:4326" {
		t.Errorf("%+v %v", g, err)
	}
	if _, err := (&sensorFieldConfig{Center: "points"}).grid(nil, 0, 0); err == nil {
		t.Error("a grid without points")
	}
}
