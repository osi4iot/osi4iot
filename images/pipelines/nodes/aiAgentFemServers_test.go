package nodes

import (
	"testing"

	"pipelines/common"
)

// Each model of a slide with FEM results has its own fem_results server; the names of before several FEM models
// stay for the FEM model "fem", or for the FEM objects of the scene alone.
func TestFemServerName(t *testing.T) {
	alone := []common.FemResultsSet{{Model: ""}}
	if got := femServerName("", alone); got != "fem_results" {
		t.Error(got)
	}
	both := []common.FemResultsSet{{Model: ""}, {Model: "fem"}, {Model: "seccion_A"}}
	if got := femServerName("", both) + " " + femServerName("fem", both) + " " + femServerName("seccion_A", both); got != "fem_results_scene fem_results femres_seccion_A" {
		t.Error(got)
	}
	// with the longest name of a model and of a tool, at most 64 characters
	long := "a234567890123456789012345678901234567890"
	if n := len(femServerName(long, both) + "__critical-value"); n > 64 {
		t.Error(n)
	}
	if got := femModelLabel("portico"); got != `the FEM model "portico" of the slide` {
		t.Error(got)
	}
}
