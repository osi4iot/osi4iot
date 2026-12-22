package nodes

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"pipelines/geo"
)

func TestEra5ConfigAndRequest(t *testing.T) {
	bad := []map[string]any{
		{"source": "era5", "from": "2024-01-01"},
		{"source": "era5", "from": "2024-01-01", "to": "2024-03-01"},
		{"source": "era5", "from": "2024-01-05", "to": "2024-01-01"},
		{"source": "era5", "stepHours": 5.0},
		{"source": "era5", "pastHours": 2000.0},
		{"source": "era5", "variables": []any{"apparent_temperature"}},
	}
	for _, s := range bad {
		if _, err := parseWeatherConfig(s); err == nil {
			t.Error("taken:", s)
		}
	}
	c, err := parseWeatherConfig(map[string]any{"source": "era5", "center": "point", "lon": -0.37, "lat": 39.47, "from": "2024-01-30",
		"to": "2024-02-01", "stepHours": 6.0, "variables": []any{"temperature_2m", "precipitation", "wind_10m"}})
	if err != nil {
		t.Fatal(err)
	}
	from, to, _ := c.era5Range(time.Now())
	if from != time.Date(2024, 1, 30, 0, 0, 0, 0, time.UTC) || to != time.Date(2024, 2, 1, 23, 0, 0, 0, time.UTC) {
		t.Error(from, to)
	}
	g, _ := geo.Around(-0.37, 39.47, 10000, 2, 2)
	r := c.era5Request(g, from, to)
	if strings.Join(r["variable"].([]string), ",") != "2m_temperature,total_precipitation,10m_u_component_of_wind,10m_v_component_of_wind" ||
		strings.Join(r["month"].([]string), ",") != "01,02" || strings.Join(r["day"].([]string), ",") != "01,30,31" ||
		strings.Join(r["time"].([]string), ",") != "00:00,06:00,12:00,18:00" {
		t.Error(r)
	}
	area := r["area"].([]float64)
	if area[0] <= 39.47 || area[2] >= 39.47 || area[1] >= -0.37 || area[3] <= -0.37 || math.Mod(area[0]*4, 1) != 0 {
		t.Error(area)
	}
	// without dates: the last 48 hours, 5 days ago
	c2, _ := parseWeatherConfig(map[string]any{"source": "era5"})
	now := time.Date(2026, 12, 22, 10, 30, 0, 0, time.UTC)
	f2, t2, _ := c2.era5Range(now)
	if t2 != time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC) || t2.Sub(f2) != 47*time.Hour {
		t.Error(f2, t2)
	}
	// the set: the times of the period at the step, the hourly accumulation in mm
	fill := func(v float64) []float64 { return []float64{v, v, v, v} }
	fields := map[time.Time]map[string][]float64{}
	for h := -6; h <= 80; h++ {
		at := from.Add(time.Duration(h) * time.Hour)
		fields[at] = map[string][]float64{"2t": fill(280), "tp": fill(0.001), "10u": fill(1), "10v": fill(2)}
	}
	set, err := c.era5Set(g, from, to, fields, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(set.Times) != 12 || set.Times[0] != from || set.Source != "era5" || !strings.Contains(set.Attribution, "Copernicus") {
		t.Error(len(set.Times), set.Times[0], set.Source)
	}
	if math.Abs(float64(set.Values["precipitation"][3][0])-1) > 1e-6 || math.Abs(float64(set.Values["temperature_2m"][0][0])-6.85) > 1e-4 {
		t.Error(set.Values["precipitation"][3], set.Values["temperature_2m"][0])
	}
}

// the API of CDS: the request, its state and the error of a licence not accepted (the GRIB is read in TestEcmwfLive)
func TestCdsCalls(t *testing.T) {
	var got map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != "k" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.Method == http.MethodPost {
			_ = json.NewDecoder(r.Body).Decode(&got)
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"title":"required licences not accepted","detail":"accept the licence"}`))
			return
		}
		_, _ = w.Write([]byte(`{"jobID":"j1","status":"running"}`))
	}))
	defer server.Close()
	_, err := cdsCall(context.Background(), server.Client(), http.MethodPost, server.URL, "k", map[string]any{"inputs": map[string]any{"a": 1}})
	if err == nil || !strings.Contains(err.Error(), "403") || !strings.Contains(err.Error(), "accepts the licence") {
		t.Error(err)
	}
	if got["inputs"] == nil {
		t.Error(got)
	}
	data, err := cdsCall(context.Background(), server.Client(), http.MethodGet, server.URL, "k", nil)
	if err != nil || !strings.Contains(string(data), "running") {
		t.Error(err)
	}
	if _, err := cdsCall(context.Background(), server.Client(), http.MethodGet, server.URL, "x", nil); err == nil || !strings.Contains(err.Error(), "key of CDS") {
		t.Error(err)
	}
}
