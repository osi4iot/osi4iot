package common

import (
	"fmt"
	"slices"
	"strings"
)

// What a View tab of a pipeline may have (docs/pestanas_pipeline.md §4): it shows, and neither changes the state of the
// digital twin nor calculates. It is a list of what is allowed: a type of node that is not here is only for Operate tabs.
//
// admin_api (pipelineNodeClasses.ts) and the frontend (pipelineNodeClasses.ts) have the same table; a test of each one
// compares its own with docs/pipeline_node_classes.json.

// NodeViewRule is when a type of node may be in a View tab: always, without conditions.
type NodeViewRule struct {
	// its settings must be as one of these: each setting with one of its values ("": it is not there)
	Only []map[string][]string `json:"only,omitempty"`
	// and none of these settings may have one of these values
	Not map[string][]string `json:"not,omitempty"`
	// what is wrong when it may not
	Why string `json:"why,omitempty"`
}

var (
	gpuProviders = map[string][]string{"executionProvider": {"cuda", "tensorrt"}}
	onlyRead     = []map[string][]string{{"queryMode": {"static_query"}, "action": {"Read"}}}
)

var viewNodes = map[string]NodeViewRule{
	"Listen":         {},
	"Inject":         {},
	"Trigger":        {},
	"Delay":          {},
	"Splitter":       {},
	"Batch":          {},
	"Switch":         {},
	"Join":           {},
	"Window":         {},
	"Deadband":       {},
	"Comment":        {},
	"Function":       {}, // (what its scripts may do: ViewFunctions)
	"Raster":         {},
	"SensorField":    {},
	"FemResults":     {},
	"LinkIn":         {},
	"LinkOut":        {},
	"AiTool":         {},
	"MlModel":        {Not: gpuProviders, Why: "it asks for the GPU"},
	"PoseEstimation": {Not: gpuProviders, Why: "it asks for the GPU"},
	"Weather": {
		Only: []map[string][]string{{"source": {"", "open-meteo", "ecmwf-opendata", "glofas"}}},
		Why:  "its source needs a key, whose quota is that of the account",
	},
	"Publish": {
		Only: []map[string][]string{{"publishTo": {"Reply"}}, {"publishTo": {"Topic reference"}, "topic": {"dtm2sim"}}},
		Why:  "it publishes to something else than dtm2sim, or the Reply of an AI Tool",
	},
	"IoTDb":     {Only: onlyRead, Why: "its action is not Read"},
	"S3Storage": {Only: onlyRead, Why: "its action is not Read"},
	"AssetState": {
		Only: []map[string][]string{{"action": {"Get state of current asset", "Get states of assets in current group"}}},
		Why:  "its action is not one of Get",
	},
}

// ViewFunctions are the functions of the library that the scripts of a View tab may call; "*": all those of its package.
var ViewFunctions = map[string][]string{
	"log":      {"*"},
	"utils":    {"*"},
	"time":     {"*"},
	"image":    {"*"},
	"color":    {"*"},
	"dsp":      {"*"},
	"yolo":     {"*"},
	"tabStore": {"*"},
	"kvStore":  {"GetNumberValue", "GetStringValue", "GetBooleanValue", "GetArrayValue", "GetObjectValue", "ExistsKey", "ListKeys"},
	"http":     {"Get"},
	"geo": {"Grid", "Around", "Cells", "Sample", "Interpolate", "Contours", "ToUTM", "FromUTM", "ReadFromSlide",
		"CfdPressureLoads", "WindPressure"},
	// those that solve a model are not here, whatever their name: Solve, Check, ToViewer, ViewerUpdate, SectionStresses,
	// ParametricModel and ReducedModel
	"fem": {"Points", "ReducedCoefficients", "ViewerCoordinates", "SdofDuhamel", "SdofNewmark", "Amplification", "Validate", "Estimate",
		"Beam", "Frame", "Truss", "Rect", "Brick", "Box"},
}

// ViewFunctionAllowed says whether the scripts of a View tab may call a function of a package of the library.
func ViewFunctionAllowed(pkg, function string) bool {
	allowed := ViewFunctions[pkg]
	return slices.Contains(allowed, "*") || slices.Contains(allowed, function)
}

func settingIn(settings map[string]any, name string, values []string) bool {
	value, _ := settings[name].(string)
	value = strings.TrimSpace(value)
	return slices.ContainsFunc(values, func(v string) bool { return strings.EqualFold(v, value) })
}

// NodeViewProblem is why a node cannot be in a View tab ("": it can).
func NodeViewProblem(nodeType string, settings map[string]any) string {
	rule, ok := viewNodes[nodeType]
	if !ok {
		return fmt.Sprintf("the nodes %s are only for Operate tabs", nodeType)
	}
	for name, values := range rule.Not {
		if settingIn(settings, name, values) {
			return rule.Why
		}
	}
	if len(rule.Only) == 0 {
		return ""
	}
	for _, option := range rule.Only {
		fits := true
		for name, values := range option {
			fits = fits && settingIn(settings, name, values)
		}
		if fits {
			return ""
		}
	}
	return rule.Why
}
