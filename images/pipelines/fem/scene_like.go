package fem

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

// A model built from a scene keeps, in "scene", the options it was built with (FORMAT.md §13): built again (a finer
// mesh, other thicknesses), it can take from the earlier one what was added to it afterwards.

// sceneCarried are the keys of a model that FromScene does not write: those added to it afterwards.
var sceneCarried = []string{"supports", "springs", "loads", "initial", "functions", "analysis", "output", "temperatures", "voltages"}

// SceneOptionsOf gives the options a model was built with by FromScene; ok false when it was not.
func SceneOptionsOf(model map[string]any) (opts SceneOptions, ok bool) {
	v, ok := model["scene"]
	if !ok {
		return opts, false
	}
	b, err := json.Marshal(v)
	if err != nil || json.Unmarshal(b, &opts) != nil {
		return SceneOptions{}, false
	}
	return opts, true
}

// CarryOver gives the model of r, built again from a scene, what was added to the earlier model of that scene: its
// supports, springs, loads, analysis… whole (they select the nodes and elements by the names of the objects and by
// coordinates, which a new mesh keeps), and the materials and thicknesses that were missing in the scene and are
// still missing. An entry that selects nodes or elements by their number (of the earlier mesh) is left out. It
// returns what was taken, and the entries left out.
func (r *SceneModel) CarryOver(old map[string]any) (taken, dropped []string) {
	for _, k := range sceneCarried {
		v, ok := old[k]
		if !ok {
			continue
		}
		if list, isList := v.([]any); isList {
			var kept []any
			for i, x := range list {
				if byNumber(x) {
					dropped = append(dropped, fmt.Sprintf("%s[%d]", k, i))
					continue
				}
				kept = append(kept, x)
			}
			if len(kept) == 0 {
				continue
			}
			v = kept
		}
		r.Model[k] = v
		taken = append(taken, k)
	}
	// what the scene lacked, given afterwards in changes
	filled := map[string]bool{}
	oldMats, _ := old["materials"].(map[string]any)
	mats, _ := r.Model["materials"].(map[string]any)
	for name, v := range mats {
		if s, _ := v.(string); s == name && oldMats[name] != nil && oldMats[name] != name && r.missing("material "+name+":") {
			mats[name] = oldMats[name]
			filled["material "+name+":"] = true
			taken = append(taken, "materials."+name)
		}
	}
	oldSecs, _ := old["sections"].(map[string]any)
	secs, _ := r.Model["sections"].(map[string]any)
	for name, v := range secs {
		if s, _ := v.(map[string]any); len(s) == 0 {
			if o, _ := oldSecs[name].(map[string]any); len(o) > 0 {
				secs[name] = o
				filled["sections."+name+".t"] = true
				taken = append(taken, "sections."+name)
			}
		}
	}
	var missing []string
	for _, m := range r.Report.Missing {
		given := false
		for f := range filled {
			given = given || strings.HasPrefix(m, f) || strings.HasSuffix(m, f)
		}
		if !given {
			missing = append(missing, m)
		}
	}
	r.Report.Missing = missing
	sort.Strings(taken)
	return taken, dropped
}

func (r *SceneModel) missing(prefix string) bool {
	for _, m := range r.Report.Missing {
		if strings.HasPrefix(m, prefix) {
			return true
		}
	}
	return false
}

// byNumber tells whether an entry (a support, a load…) selects nodes or elements by their number.
func byNumber(entry any) bool {
	m, ok := entry.(map[string]any)
	if !ok {
		return false
	}
	for _, k := range []string{"nodes", "elements", "boundary"} {
		if v, ok := m[k]; ok && selectsByNumber(v) {
			return true
		}
	}
	return false
}

func selectsByNumber(v any) bool {
	switch x := v.(type) {
	case float64, int:
		return true
	case []any:
		return len(x) > 0
	case map[string]any:
		if _, ok := x["from"]; ok {
			return true
		}
		for _, k := range []string{"union", "minus"} {
			if list, ok := x[k].([]any); ok {
				for _, s := range list {
					if selectsByNumber(s) {
						return true
					}
				}
			}
		}
		for _, k := range []string{"nodes", "boundary"} {
			if s, ok := x[k]; ok && selectsByNumber(s) {
				return true
			}
		}
	}
	return false
}
