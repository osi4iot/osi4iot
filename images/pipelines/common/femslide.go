package common

import (
	"encoding/json"
	"fmt"
	"strings"
)

// FemSlideKey is the key, in the KV of a digital twin, of what fem.SaveToSlide
// keeps of a slide (or a frame of its canvas, "slide:frame"): the version saved
// last and the saves left.
func FemSlideKey(orgHash, digitalTwinUid, scope string) string {
	return fmt.Sprintf("org_%s.dt_%s.femslide.%s", orgHash, digitalTwinUid, strings.ReplaceAll(scope, ":", "/"))
}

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
