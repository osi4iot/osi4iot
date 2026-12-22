package common

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

// FemSlideKey is the key, in the KV of a digital twin, of what fem.SaveToSlide
// keeps of a slide (or a frame of its canvas, "slide:frame"): the version saved
// last and the saves left.
// (fem: the FEM model of the slide, admin_api slideModels.ts; that of DefaultFemModel keeps the key of before several
// FEM models)
func FemSlideKey(orgHash, digitalTwinUid, scope, fem string) string {
	key := fmt.Sprintf("org_%s.dt_%s.femslide.%s", orgHash, digitalTwinUid, strings.ReplaceAll(scope, ":", "/"))
	if fem != "" && fem != DefaultFemModel {
		key += "." + fem
	}
	return key
}

// GeoSlideKey is the key, in the KV of a digital twin, of what geo.SaveToSlide (and the Weather node) keeps of a geo set
// of a slide: the version saved last and the saves left.
func GeoSlideKey(orgHash, digitalTwinUid, slide, name string) string {
	return fmt.Sprintf("org_%s.dt_%s.geoslide.%s.%s", orgHash, digitalTwinUid, slide, name)
}

// DefaultFemModel is the FEM model of a slide that fem.SaveToSlide writes without a name (admin_api slideModels.ts
// DEFAULT_FEM_MODEL).
const DefaultFemModel = "fem"

// SectionModelName is the FEM model of a cross section saved with others (fem.SectionStresses): <fem>--<section>,
// which RemoveFromSlide of <fem> also removes.
func SectionModelName(fem, section string) string { return fem + SectionSeparator + section }

const SectionSeparator = "--"

// FemModelName is the pattern of the name of a FEM model.
var FemModelName = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)

// ForgetFemSlideVersion takes the version saved last out of the state of a slide
// (when its model is removed, the same model is saved again), and keeps the saves
// left. Nothing to write if it has none.
func ForgetFemSlideVersion(current []byte) ([]byte, bool, error) {
	var state map[string]any
	if json.Unmarshal(current, &state) != nil || state["version"] == nil || state["version"] == "" {
		return nil, false, nil
	}
	delete(state, "version")
	delete(state, "saved")
	next, err := json.Marshal(state)
	return next, err == nil, err
}

type byEditorKey struct{}

// ByEditor marks a context in which an Editor (or an administrator) of the group asked, in the chat, for what is
// saved in a slide: admin_api then takes the FEM model also in a 3D Model panel that does not take the pipeline's.
func ByEditor(ctx context.Context) context.Context {
	return context.WithValue(ctx, byEditorKey{}, true)
}

// IsByEditor tells whether ByEditor marked the context.
func IsByEditor(ctx context.Context) bool { v, _ := ctx.Value(byEditorKey{}).(bool); return v }

// SlideFemFiles are the files of a FEM model to save in a slide, in a folder of their own.
type SlideFemFiles struct {
	// 16 hexadecimal digits: the same for the same model
	Version string
	// with model.glb (SlideFemModelFile), results.zip, manifest.json and the folder Set with the Parquet files
	// (results.WriteFemResultsSet of fem_go_lib)
	Dir string
	Set string
}

// SlideFemModelFile is the 3D model in SlideFemFiles.
const SlideFemModelFile = "model.glb"
