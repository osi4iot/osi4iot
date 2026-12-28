package nodes

import (
	"testing"
	"time"

	"github.com/dop251/goja"
)

// A Function node reads the histogram of a summary with the names the help says (from, to, count).
func TestRainflowSummaryHistogramInAFunctionNode(t *testing.T) {
	c, err := parseRainflowConfig(map[string]any{"binWidth": 5.0}, time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	vm := goja.New()
	_ = vm.Set("p", c.summary(&rainflowState{Histogram: map[int]float64{2: 3, 0: 4}}, "", time.Now(), false))
	v, err := vm.RunString(`JSON.stringify(p.histogram.map((b) => [b.from, b.to, b.count]))`)
	if err != nil {
		t.Fatal(err)
	}
	if got := v.String(); got != "[[0,5,4],[10,15,3]]" {
		t.Fatalf("the bins: %s", got)
	}
}
