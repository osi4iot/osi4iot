package llmagent

import (
	"encoding/json"
	"fmt"
	"strings"
	"unicode"
)

// The web chat sends with each question what its 3D viewer holds (field
// "viewer" of the message): the names of the collections of sensors,
// assets, animated, generic and FEM objects, and the FEM results. The
// viewer options take them by their exact name, so the model gets them
// with the question. And where the user is: the slides and the frames of the
// slide shown (uiOpts.goTo), the panels in sight, whether the simulator is
// running (uiOpts.simulator) and the animation of the FEM results shown
// (uiOpts.femAnimation).

// viewerKinds are the lists of the "viewer" field, in the order they are
// told, with the uiOpts map their names are keys of.
var viewerKinds = []struct{ key, label, uiOpts string }{
	{"sensors", "sensor collections", "sensorsVisibilityState"},
	{"assets", "asset collections", "assetsVisibilityState"},
	{"animatedObjects", "animated objects", "animatedObjectsVisibilityState"},
	{"genericObjects", "generic object collections", "genericObjectsVisibilityState"},
	{"femSimulationObjects", "FEM object collections", "femSimulationObjectsVisibilityState"},
	{"femResults", "FEM results", "femSimulationResult"},
}

const (
	maxViewerNames   = 80
	maxViewerNameLen = 80
)

// ViewerContext is the context line for what the viewer holds ("" when
// the message says nothing of it). The names are quoted (JSON strings):
// they are data written by whoever made the 3D model.
func ViewerContext(viewer any) string {
	m, ok := viewer.(map[string]any)
	if !ok {
		return ""
	}
	var parts []string
	for _, k := range viewerKinds {
		names := viewerNames(m[k.key])
		if len(names) == 0 {
			continue
		}
		quoted := make([]string, len(names))
		for i, n := range names {
			b, _ := json.Marshal(n)
			quoted[i] = string(b)
		}
		parts = append(parts, k.label+" ("+k.uiOpts+"): "+strings.Join(quoted, ", "))
	}
	if sim := simulatorFields(m["simulator"]); sim != "" {
		parts = append(parts, "simulator inputs (digitalTwinSimulatorState; sending them locks the reading of the live measurements; "+
			"a request to change one of them, by its label or by what it is, as \"cambia la longitud a 5 m\", is done by sending it, "+
			"which recomputes what the slide shows, not with fem_solver): "+sim)
	}
	parts = append(parts, whereTheUserIs(m)...)
	if len(parts) == 0 {
		return ""
	}
	return "[Viewer: the 3D viewer next to the chat holds these, by their exact names. In uiOpts use these " +
		"names exactly as written, matching what the user says to them whatever its capitals. " +
		strings.Join(parts, "; ") + ".]\n\n"
}

// ViewerHasSimulator tells whether the viewer of the message has a simulator with inputs (the slide shown).
func ViewerHasSimulator(viewer any) bool {
	m, ok := viewer.(map[string]any)
	return ok && simulatorFields(m["simulator"]) != ""
}

// simulatorFields tells the inputs of the digital twin simulator: field,
// label, units, range (or the texts of a list) and current value.
func simulatorFields(v any) string {
	list, ok := v.([]any)
	if !ok {
		return ""
	}
	var out []string
	for _, item := range list {
		f, ok := item.(map[string]any)
		if !ok {
			continue
		}
		field := viewerNames([]any{f["field"]})
		if len(field) == 0 {
			continue
		}
		name, _ := json.Marshal(field[0])
		desc := []string{}
		if label := viewerNames([]any{f["label"]}); len(label) == 1 {
			desc = append(desc, label[0])
		}
		if units := viewerNames([]any{f["units"]}); len(units) == 1 {
			desc = append(desc, units[0])
		}
		minV, okMin := f["min"].(float64)
		maxV, okMax := f["max"].(float64)
		if okMin && okMax {
			desc = append(desc, fmt.Sprintf("%g to %g", minV, maxV))
		}
		// a list: one of its texts
		if options, _ := f["options"].([]any); len(options) > 0 {
			var quoted []string
			for _, o := range viewerNames(options) {
				q, _ := json.Marshal(o)
				quoted = append(quoted, string(q))
			}
			desc = append(desc, "one of "+strings.Join(quoted, ", "))
		}
		if now, ok := f["value"].(float64); ok {
			desc = append(desc, fmt.Sprintf("now %g", now))
		} else if now := viewerNames([]any{f["value"]}); len(now) == 1 {
			q, _ := json.Marshal(now[0])
			desc = append(desc, "now "+string(q))
		}
		entry := string(name)
		if len(desc) > 0 {
			entry += " (" + strings.Join(desc, ", ") + ")"
		}
		out = append(out, entry)
		if len(out) == maxViewerNames {
			break
		}
	}
	return strings.Join(out, ", ")
}

func viewerNames(v any) []string {
	list, ok := v.([]any)
	if !ok {
		return nil
	}
	var out []string
	for _, item := range list {
		s, ok := item.(string)
		if !ok {
			continue
		}
		s = strings.Map(func(r rune) rune {
			if unicode.IsControl(r) {
				return -1
			}
			return r
		}, strings.TrimSpace(s))
		if s == "" {
			continue
		}
		if r := []rune(s); len(r) > maxViewerNameLen {
			s = string(r[:maxViewerNameLen])
		}
		out = append(out, s)
		if len(out) == maxViewerNames {
			break
		}
	}
	return out
}

// whereTheUserIs tells the slides and the frames, the one shown of each, the
// panels in sight, the simulator and the animation.
func whereTheUserIs(m map[string]any) []string {
	var parts []string
	numbered := func(names []string) string {
		out := make([]string, len(names))
		for i, n := range names {
			b, _ := json.Marshal(n)
			out[i] = fmt.Sprintf("%d %s", i+1, b)
		}
		return strings.Join(out, ", ")
	}
	shown := func(v any, key string) string {
		c, ok := v.(map[string]any)
		if !ok {
			return ""
		}
		pos, _ := c["position"].(float64)
		name := viewerNames([]any{c[key]})
		if pos < 1 || len(name) == 0 {
			return ""
		}
		b, _ := json.Marshal(name[0])
		return fmt.Sprintf("; shown now: %d %s", int(pos), b)
	}
	if slides := viewerNames(m["slides"]); len(slides) > 0 {
		parts = append(parts, "slides (uiOpts.goTo.slide, by position or title): "+numbered(slides)+shown(m["currentSlide"], "title"))
	}
	if frames := viewerNames(m["frames"]); len(frames) > 0 {
		parts = append(parts, "frames of the slide shown (uiOpts.goTo.frame, by position or name): "+numbered(frames)+shown(m["currentFrame"], "name"))
	}
	if list, ok := m["panels"].([]any); ok && len(list) > 0 {
		var panels []string
		for _, item := range list {
			p, ok := item.(map[string]any)
			if !ok {
				continue
			}
			kind := viewerNames([]any{p["type"]})
			if len(kind) == 0 {
				continue
			}
			entry := fmt.Sprintf("%d %s", len(panels)+1, kind[0])
			if title := viewerNames([]any{p["title"]}); len(title) == 1 {
				b, _ := json.Marshal(title[0])
				entry += " " + string(b)
			}
			panels = append(panels, entry)
			if len(panels) == maxViewerNames {
				break
			}
		}
		if len(panels) > 0 {
			parts = append(parts, "panels in sight (uiOpts.panel.panel, by position, title or type): "+strings.Join(panels, ", "))
		}
	}
	quoted := func(v any) string {
		name := viewerNames([]any{v})
		if len(name) == 0 {
			return ""
		}
		b, _ := json.Marshal(name[0])
		return string(b)
	}
	if name := quoted(m["maximizedPanel"]); name != "" {
		parts = append(parts, "panel maximized (full page): "+name)
	}
	if name := quoted(m["fullscreen"]); name != "" {
		parts = append(parts, "in full screen: "+name)
	}
	if t, ok := m["timeRange"].(map[string]any); ok {
		from, to := quoted(t["from"]), quoted(t["to"])
		if from != "" && to != "" {
			desc := "range of time of the charts (uiOpts.timeRange): from " + from + " to " + to
			if display := quoted(t["display"]); display != "" {
				desc += " (" + strings.Trim(display, `"`) + ")"
			}
			if refresh := quoted(t["refresh"]); refresh != "" {
				desc += ", refreshed every " + strings.Trim(refresh, `"`)
			} else {
				desc += ", not refreshed"
			}
			parts = append(parts, desc)
		}
	}
	if running, ok := m["simulatorRunning"].(bool); ok {
		state := "stopped (the viewer reads the live measurements)"
		if running {
			state = "running (its values are sent to the digital twin)"
		}
		parts = append(parts, "simulator (uiOpts.simulator.running): "+state)
	}
	if a, ok := m["femAnimation"].(map[string]any); ok {
		kind := viewerNames([]any{a["kind"]})
		instant := viewerNames([]any{a["instant"]})
		if len(kind) == 1 {
			state := "paused"
			if playing, _ := a["playing"].(bool); playing {
				state = "playing"
			}
			desc := fmt.Sprintf("animation of the FEM results (uiOpts.femAnimation): a %s, %s", kind[0], state)
			if len(instant) == 1 {
				b, _ := json.Marshal(instant[0])
				desc += " at " + string(b)
			}
			start, okS := a["start"].(float64)
			end, okE := a["end"].(float64)
			if okS && okE {
				desc += fmt.Sprintf(", time from %g to %g", start, end)
			}
			if speed, ok := a["speed"].(float64); ok {
				desc += fmt.Sprintf(", speed %g×", speed)
			}
			if loop, ok := a["loop"].(bool); ok {
				desc += map[bool]string{true: ", in a loop", false: ", without loop"}[loop]
			}
			parts = append(parts, desc)
		}
	}
	return parts
}
