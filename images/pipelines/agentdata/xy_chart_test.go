package agentdata

import (
	"bytes"
	"image/png"
	"math"
	"testing"

	"pipelines/common"
)

func TestDrawXY(t *testing.T) {
	s, _ := newTestService(t, nil)
	line := [][2]float64{{0, 0}, {1, 2}, {2, 1}}
	for name, c := range map[string]common.XYChart{
		"lines":    {Title: "Momentos", XLabel: "x", YLabel: "Mz", Series: []common.XYSeries{{Name: "a", Lines: [][][2]float64{line, line}}, {Name: "b", Lines: [][][2]float64{line}, Dashed: true}}},
		"drawing":  {Title: "Deformed", EqualAxes: true, Series: []common.XYSeries{{Lines: [][][2]float64{line}, Muted: true}, {Name: "x 10", Lines: [][][2]float64{line}}}},
		"vertical": {EqualAxes: true, Series: []common.XYSeries{{Lines: [][][2]float64{{{0, 0}, {0, 5}}}}}},
		"flat":     {Series: []common.XYSeries{{Lines: [][][2]float64{{{0, 3}, {1, 3}}}}}},
		"point":    {EqualAxes: true, Series: []common.XYSeries{{Lines: [][][2]float64{{{1, 1}}}}}},
		"log":      {LogY: true, Series: []common.XYSeries{{Lines: [][][2]float64{{{0, 0}, {1, 1e-3}, {2, 10}}}}}},
		"zeros":    {LogY: true, Series: []common.XYSeries{{Lines: [][][2]float64{{{0, 0}, {1, 0}}}}}},
	} {
		id, err := s.DrawXY("7", c)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if _, ok := s.TakeChart("8", id); ok {
			t.Errorf("%s: another digital twin took it", name)
		}
		chart, ok := s.TakeChart("7", id)
		if !ok || chart.Title != c.Title {
			t.Errorf("%s: not kept", name)
			continue
		}
		img, err := png.Decode(bytes.NewReader(chart.Data))
		if err != nil || img.Bounds().Dx() != 1200 || img.Bounds().Dy() != 600 {
			t.Errorf("%s: %v", name, err)
		}
	}
	for _, c := range []common.XYChart{{}, {Series: []common.XYSeries{{Lines: [][][2]float64{{{math.NaN(), 1}}}}}}} {
		if _, err := s.DrawXY("7", c); err == nil {
			t.Error("there was nothing to draw")
		}
	}
}
