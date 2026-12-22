package nodes

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	"pipelines/geo"
)

func TestAemetEnvelope(t *testing.T) {
	address, err := aemetEnvelope(200, []byte(`{"descripcion":"exito","estado":200,"datos":"https://opendata.aemet.es/opendata/sh/abc","metadatos":"https://opendata.aemet.es/opendata/sh/def"}`))
	if err != nil || address != "https://opendata.aemet.es/opendata/sh/abc" {
		t.Fatal(address, err)
	}
	for _, c := range []struct {
		status int
		body   string
		want   string
	}{
		{401, `{"descripcion":"API key invalido","estado":401}`, "not valid"},
		{200, `{"descripcion":"No hay datos que satisfagan esos criterios","estado":404}`, "No hay datos"},
		{429, `<html>Too Many Requests</html>`, "too many"},
		{200, `{"descripcion":"exito","estado":200,"datos":"http://x"}`, "not https"},
	} {
		if _, err := aemetEnvelope(c.status, []byte(c.body)); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%d %s: %v", c.status, c.body, err)
		}
	}
	// ISO-8859-15: the ñ and the €
	if got := string(utf8Text([]byte{'E', 'S', 'P', 'A', 0xD1, 'A', ' ', 0xA4})); got != "ESPAÑA €" {
		t.Error(got)
	}
}

// three stations around Valencia and one far away, at two hours; the text in ISO-8859-15
func aemetObservationFixture() []byte {
	var b strings.Builder
	b.WriteString("[")
	stations := []struct {
		id, name      string
		lon, lat, ta float64
	}{
		{"8416", "VALENCIA", -0.3664, 39.4806, 14},
		{"8414A", "VALENCIA AEROPUERTO", -0.4738, 39.485, 12},
		{"8058X", "OLIVA", -0.0722, 38.9208, 16},
		{"3195", "MADRID RETIRO", -3.6781, 40.4117, 8},
	}
	first := true
	for _, s := range stations {
		for h := range 2 {
			if !first {
				b.WriteString(",")
			}
			first = false
			fmt.Fprintf(&b, `{"idema":"%s","lon":%g,"lat":%g,"alt":11.0,"ubi":"%s","fint":"2026-12-22T%02d:00:00","prec":0.0,"vv":4.0,"dv":270.0,"vmax":7.5,"ta":%g,"hr":70.0,"pres":1015.2}`,
				s.id, s.lon, s.lat, s.name, 9+h, s.ta+float64(h))
		}
	}
	b.WriteString("]")
	// a name with ñ in Latin-9
	return bytes.Replace([]byte(b.String()), []byte("OLIVA"), []byte{'O', 'L', 'I', 0xD1, 'A'}, 1)
}

func TestAemetObservation(t *testing.T) {
	records, err := parseAemetObservation(aemetObservationFixture())
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 8 {
		t.Fatal(len(records))
	}
	// Valencia centre, 10 km: the three stations within 35 km… Oliva is 62 km away
	stations := aemetStations(records, -0.376, 39.47, 10000)
	if len(stations) != 2 || stations[0].id != "8416" {
		t.Fatalf("%d stations", len(stations))
	}
	stations = aemetStations(records, -0.376, 39.47, 50000)
	if len(stations) != 3 || stations[2].name != "OLIÑA" {
		t.Fatalf("%v", stations)
	}
	c, err := parseWeatherConfig(map[string]any{"source": "aemet-observation", "variables": []any{"temperature_2m", "wind_10m", "pressure"}, "cells": 3.0})
	if err != nil {
		t.Fatal(err)
	}
	g, _ := geo.Around(-0.376, 39.47, 10000, 3, 3)
	set, reason, err := c.aemetObservationSet(g, stations, time.Now())
	if err != nil || set == nil {
		t.Fatal(reason, err)
	}
	if len(set.Times) != 2 || set.Times[1].Hour() != 10 || set.Source != "aemet:observation" {
		t.Errorf("%v", set.Times)
	}
	// the wind from the west: u 4, v 0 everywhere
	if u := set.Values["wind_10m.u"][0][4]; math.Abs(float64(u)-4) > 1e-4 {
		t.Error(u)
	}
	// the temperature between those of the stations, warmer an hour later
	t0, t1 := set.Values["temperature_2m"][0][4], set.Values["temperature_2m"][1][4]
	if t0 < 12 || t0 > 16 || math.Abs(float64(t1-t0)-1) > 1e-4 {
		t.Error(t0, t1)
	}
	payload := aemetStationsPayload(stations, c.aemetVariables())
	if payload[0]["temperature_2m"] != 15.0 || payload[0]["wind_10m_direction"] != 270.0 || payload[0]["time"] != "2026-12-22T10:00:00Z" {
		t.Errorf("%v", payload[0])
	}
	// too few stations: no field
	if set, reason, _ := c.aemetObservationSet(g, stations[:2], time.Now()); set != nil || !strings.Contains(reason, "only 2") {
		t.Error(reason)
	}
	if _, err := parseWeatherConfig(map[string]any{"source": "aemet-observation", "variables": []any{"cloud_cover"}}); err == nil {
		t.Error("cloud cover of the stations is accepted")
	}
	if _, err := parseWeatherConfig(map[string]any{"source": "aemet-warnings", "area": "99"}); err == nil {
		t.Error("area 99 is accepted")
	}
}

func capXML(id, level, expires, polygon string, cancel bool) string {
	msgType := "Alert"
	if cancel {
		msgType = "Cancel"
	}
	return `<?xml version="1.0" encoding="UTF-8"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
<identifier>` + id + `</identifier><sender>http://www.aemet.es</sender><sent>2026-12-22T08:00:00+01:00</sent><status>Actual</status><msgType>` + msgType + `</msgType><scope>Public</scope>
<info><language>en-GB</language><event>Yellow wind warning</event><severity>Moderate</severity><certainty>Likely</certainty>
<onset>2026-12-22T12:00:00+01:00</onset><expires>` + expires + `</expires><headline>Wind</headline>
<parameter><valueName>AEMET-Meteoalerta nivel</valueName><value>` + level + `</value></parameter>
<area><areaDesc>Litoral norte de Valencia</areaDesc><polygon>` + polygon + `</polygon></area></info>
<info><language>es-ES</language><event>Aviso de vientos de nivel ` + level + `</event><urgency>Future</urgency><severity>Moderate</severity><certainty>Likely</certainty>
<onset>2026-12-22T12:00:00+01:00</onset><expires>` + expires + `</expires><headline>Rachas de 70 km/h</headline><description>Rachas máximas de 70 km/h.</description>
<parameter><valueName>AEMET-Meteoalerta fenomeno</valueName><value>VI;Vientos</value></parameter>
<parameter><valueName>AEMET-Meteoalerta nivel</valueName><value>` + level + `</value></parameter>
<area><areaDesc>Litoral norte de Valencia</areaDesc><polygon>` + polygon + `</polygon><geocode><valueName>AEMET-Meteoalerta zona</valueName><value>774601</value></geocode></area></info>
</alert>`
}

func capTarGz(files map[string]string) []byte {
	var buf bytes.Buffer
	z := gzip.NewWriter(&buf)
	w := tar.NewWriter(z)
	for name, text := range files {
		_ = w.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(text)), Typeflag: tar.TypeReg})
		_, _ = w.Write([]byte(text))
	}
	_ = w.Close()
	_ = z.Close()
	return buf.Bytes()
}

func TestAemetWarnings(t *testing.T) {
	// a square around Valencia (lat,lon), and another to the south
	around := "39.3,-0.6 39.3,-0.2 39.6,-0.2 39.6,-0.6 39.3,-0.6"
	south := "38.8,-0.3 38.8,0.1 39.0,0.1 39.0,-0.3 38.8,-0.3"
	files, err := capFiles(capTarGz(map[string]string{
		"a.xml":      capXML("w1", "amarillo", "2026-12-22T23:00:00+01:00", around, false),
		"b.xml":      capXML("w2", "naranja", "2026-12-22T23:00:00+01:00", south, false),
		"c.xml":      capXML("w3", "rojo", "2026-12-22T09:00:00+01:00", around, false),
		"d.xml":      capXML("w4", "verde", "2026-12-22T23:00:00+01:00", around, false),
		"e.xml":      capXML("w5", "rojo", "2026-12-22T23:00:00+01:00", around, true),
		"readme.txt": "not a warning",
	}))
	if err != nil || len(files) != 5 {
		t.Fatal(len(files), err)
	}
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	warnings := parseAemetWarnings(files, -0.376, 39.47, now)
	// the expired, the green and the cancelled are left out; the orange first
	if len(warnings) != 2 || warnings[0].Id != "w2" || warnings[1].Id != "w1" {
		t.Fatalf("%+v", warnings)
	}
	w := warnings[1]
	if !w.AtCenter || w.Level != "yellow" || w.Event != "Aviso de vientos de nivel amarillo" || w.Phenomenon != "VI;Vientos" || w.Zone != "774601" {
		t.Errorf("%+v", w)
	}
	payload := warningsPayload(warnings)
	if payload["level"] != "yellow" || payload["levelNumber"] != 1 || len(payload["atCenter"].([]aemetWarning)) != 1 {
		t.Errorf("%v", payload)
	}
	features := payload["geojson"].(map[string]any)["features"].([]any)
	first := features[0].(map[string]any)
	if len(features) != 2 || first["properties"].(map[string]any)["color"] != "#f08c00" {
		t.Errorf("%v", first)
	}
	ring := first["geometry"].(map[string]any)["coordinates"].([][][]float64)[0]
	if ring[0][0] != -0.3 || ring[0][1] != 38.8 {
		t.Error(ring[0])
	}
	// one XML alone
	if files, _ := capFiles([]byte(capXML("w1", "amarillo", "2026-12-22T23:00:00+01:00", around, false))); len(files) != 1 {
		t.Error("one CAP alone is not read")
	}
}
