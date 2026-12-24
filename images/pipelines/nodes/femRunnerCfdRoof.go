package nodes

// The roofs of the buildings of OpenStreetMap and the GeoJSON in a wind around buildings (docs/cfd_viento.md §16): the
// tags of OSM roof:shape, roof:height (or roof:levels × 3 m, or roof:angle), roof:direction and roof:orientation give
// fem_go_lib's buildings[k].roof. height is the whole height, the roof included; without it the walls are those of
// building:levels (or 9 m) and the roof goes over them.

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
)

// cfdRoof is the roof of a building as its tags say it
type cfdRoof struct {
	Shape         string
	Height, Angle float64  // 0: not said
	Direction     *float64 // where it faces, degrees from the north
	Across        bool
}

// the roof:shape of OSM as the shapes of fem_go_lib (the others are flat)
var cfdRoofShapes = map[string]string{
	"flat": "flat", "skillion": "skillion", "lean_to": "skillion", "gabled": "gabled", "saltbox": "gabled",
	"gabled_row": "gabled", "hipped": "hipped", "half-hipped": "hipped", "side_hipped": "hipped", "pyramidal": "pyramidal",
	"gambrel": "gambrel", "mansard": "mansard", "dome": "dome", "onion": "dome", "round": "round", "cone": "pyramidal",
}

// roofOf reads the roof of the tags of a building (nil: flat)
func roofOf(tags map[string]any) *cfdRoof {
	s, _ := tags["roof:shape"].(string)
	shape, ok := cfdRoofShapes[strings.ToLower(strings.TrimSpace(s))]
	if !ok || shape == "flat" {
		return nil
	}
	r := &cfdRoof{Shape: shape}
	if h, ok := heightOf(tags["roof:height"]); ok {
		r.Height = h
	} else if n, ok := heightOf(tags["roof:levels"]); ok {
		r.Height = n * cfdLevelHeight
	}
	if a, ok := heightOf(tags["roof:angle"]); ok && a < 85 {
		r.Angle = a
	}
	if d, ok := compassOf(tags["roof:direction"]); ok {
		r.Direction = &d
	}
	if o, _ := tags["roof:orientation"].(string); strings.EqualFold(strings.TrimSpace(o), "across") {
		r.Across = true
	}
	return r
}

// sceneNames is the buildings of the pressures with scene:<slide> taken as the names of the objects of that scene
func sceneNames(names []string, surfaces []cfdSurface) ([]string, error) {
	var out []string
	for _, name := range names {
		slide, ok := strings.CutPrefix(name, "scene:")
		if !ok {
			if !slices.Contains(out, name) {
				out = append(out, name)
			}
			continue
		}
		found := false
		for _, s := range surfaces {
			if s.Slide == slide && s.Name != "" {
				found = true
				if !slices.Contains(out, s.Name) {
					out = append(out, s.Name)
				}
			}
		}
		if !found {
			return nil, fmt.Errorf("the buildings of the pressures name %s, but no scene of that slide has objects in the wind (cfdScenes)", name)
		}
	}
	return out, nil
}

// compassOf reads a direction: degrees, or N, NNE, NE…
func compassOf(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return math.Mod(x+360, 360), finite(x)
	case string:
		x = strings.ToUpper(strings.TrimSpace(x))
		if n, err := strconv.ParseFloat(x, 64); err == nil && finite(n) {
			return math.Mod(n+360, 360), true
		}
		points := []string{"N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"}
		for k, p := range points {
			if x == p {
				return float64(k) * 22.5, true
			}
		}
	}
	return 0, false
}

// halfWidth is half the width of the smallest box around a footprint in metres (it has a side along a side of it)
func halfWidth(fp [][]float64) float64 {
	best, half := math.Inf(1), 0.0
	for k := range fp {
		q := fp[(k+1)%len(fp)]
		l := math.Hypot(q[0]-fp[k][0], q[1]-fp[k][1])
		if l < 1e-9 {
			continue
		}
		u := [2]float64{(q[0] - fp[k][0]) / l, (q[1] - fp[k][1]) / l}
		a0, a1, b0, b1 := math.Inf(1), math.Inf(-1), math.Inf(1), math.Inf(-1)
		for _, p := range fp {
			a, b := p[0]*u[0]+p[1]*u[1], -p[0]*u[1]+p[1]*u[0]
			a0, a1, b0, b1 = math.Min(a0, a), math.Max(a1, a), math.Min(b0, b), math.Max(b1, b)
		}
		if area := (a1 - a0) * (b1 - b0); area < best {
			best, half = area, math.Min(a1-a0, b1-b0)/2
		}
	}
	return half
}

// roofModel is the building's roof for fem_go_lib, and the building's whole height: the footprint in metres, its
// height (the whole one when the tags said it, else that of the walls) and the bearing of the grid of the zone at it
// (bearing → grid)
func (r *cfdRoof) roofModel(fp [][]float64, height float64, given bool, toGrid func(bearing float64) float64) (map[string]any, float64) {
	hw := halfWidth(fp)
	h := r.Height
	if h == 0 {
		angle := r.Angle
		if angle == 0 {
			angle = 30
		}
		switch r.Shape {
		case "dome", "round":
			if r.Angle == 0 {
				h = hw
			} else {
				h = hw * math.Tan(angle*math.Pi/180)
			}
		case "skillion":
			h = 2 * hw * math.Tan(angle*math.Pi/180)
		default:
			h = hw * math.Tan(angle*math.Pi/180)
		}
	}
	total := height
	if given {
		h = math.Min(h, height-0.5)
	} else {
		total = height + h
	}
	if h < 0.1 {
		return nil, height
	}
	m := map[string]any{"shape": r.Shape, "height": math.Round(h*100) / 100}
	if r.Direction != nil {
		m["direction"] = math.Round(toGrid(*r.Direction)*100) / 100
	}
	if r.Across {
		m["across"] = true
	}
	return m, math.Round(total*100) / 100
}
