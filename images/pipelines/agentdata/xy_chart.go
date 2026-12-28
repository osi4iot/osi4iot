package agentdata

import (
	"errors"
	"math"

	"gonum.org/v1/plot"
	"gonum.org/v1/plot/plotter"
	"gonum.org/v1/plot/vg"

	"pipelines/common"
)

// DrawXY draws a chart of lines for the agent of a digital twin, kept until its
// answer (TakeChart). It returns the chart's id.
func (s *Service) DrawXY(digitalTwinID string, c common.XYChart) (string, error) {
	png, err := renderXY(c)
	if err != nil {
		return "", err
	}
	return s.charts.put(s.now(), digitalTwinID, common.ChatChart{Title: c.Title, MimeType: "image/png", Data: png})
}

// KeepImage keeps a picture made elsewhere (the preview of a Blender scene) as a chart of the digital twin's agent:
// its id, for the answer (TakeChart).
func (s *Service) KeepImage(digitalTwinID string, image common.ChatChart) (string, error) {
	return s.charts.put(s.now(), digitalTwinID, image)
}

func renderXY(c common.XYChart) ([]byte, error) {
	p := newPlot(c.Title)
	p.X.Label.Text, p.Y.Label.Text = c.XLabel, c.YLabel
	if c.YLabel == "" {
		p.Y.Label.Text = " " // room for the numbers of the axis
	}
	var legend []legendEntry
	count, colour := 0, 0
	top := 0.0
	for _, s := range c.Series {
		for _, l := range s.Lines {
			for _, q := range l {
				top = math.Max(top, q[1])
			}
		}
	}
	for _, s := range c.Series {
		col := chartAxis
		if !s.Muted {
			col = paletteColor(colour)
			colour++
		}
		for i, l := range s.Lines {
			pts := make(plotter.XYs, 0, len(l))
			for _, q := range l {
				if math.IsNaN(q[0]+q[1]) || math.IsInf(q[0]+q[1], 0) {
					continue
				}
				y := q[1]
				if c.LogY {
					y = math.Max(y, top*1e-8)
				}
				pts = append(pts, plotter.XY{X: q[0], Y: y})
			}
			if len(pts) == 0 {
				continue
			}
			line, err := plotter.NewLine(pts)
			if err != nil {
				return nil, err
			}
			line.Color, line.Width = col, vg.Points(1.5)
			if s.Muted {
				line.Width = vg.Points(0.8)
			}
			if s.Dashed {
				line.Dashes = []vg.Length{vg.Points(5), vg.Points(3)}
			}
			p.Add(line)
			count++
			if i == 0 && s.Name != "" {
				legend = append(legend, legendEntry{s.Name, line})
			}
		}
	}
	if count == 0 {
		return nil, errors.New("there is nothing to draw")
	}
	if c.LogY && top > 0 {
		p.Y.Scale, p.Y.Tick.Marker = plot.LogScale{}, decadeTicks{}
	}
	if c.EqualAxes {
		// The plot is twice as wide as high (about 1.9 without labels).
		const ratio = 1.9
		w, h := p.X.Max-p.X.Min, p.Y.Max-p.Y.Min
		if w < ratio*h {
			mid := (p.X.Max + p.X.Min) / 2
			p.X.Min, p.X.Max = mid-ratio*h/2, mid+ratio*h/2
		} else if w > 0 {
			mid := (p.Y.Max + p.Y.Min) / 2
			p.Y.Min, p.Y.Max = mid-w/ratio/2, mid+w/ratio/2
		}
	}
	// A line that does not change also needs an axis.
	for _, a := range []*plot.Axis{&p.X, &p.Y} {
		if !(a.Max > a.Min) {
			a.Min, a.Max = a.Min-0.5, a.Max+0.5
		}
	}
	return renderPNG(p, legendPanel(p, legend))
}
