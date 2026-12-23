package geo

import (
	"math"
	"testing"
)

// East of the central meridian the meridians lean towards the west of the grid's north: a building squared to the
// true north is turned back by the convergence, (λ − λ₀)·sin φ
func TestGridBearing(t *testing.T) {
	toGrid := func(lon, lat float64) (float64, float64) { return ToUTM(lon, lat, 30, false) }
	got := GridBearing(-0.4185, 39.4268, 90, toGrid)
	want := 90 - (-0.4185+3)*math.Sin(39.4268*math.Pi/180)
	if math.Abs(got-want) > 0.01 {
		t.Fatalf("%.4f, not %.4f", got, want)
	}
	if b := GridBearing(-3, 39.4268, 30, toGrid); math.Abs(b-30) > 1e-6 {
		t.Fatal("on the central meridian", b)
	}
}
