package common

// XYChart is a chart of lines that a tool of an AI agent draws.
type XYChart struct {
	Title  string
	XLabel string
	YLabel string
	Series []XYSeries
	// EqualAxes: the same scale in both (drawings).
	EqualAxes bool
	LogY      bool
}

// XYSeries is one or several lines with the same colour.
type XYSeries struct {
	Name   string
	Lines  [][][2]float64
	Dashed bool
	Muted  bool // in grey, behind the others
}
