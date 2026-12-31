package nodes

// The loads of the wind of OpenFOAM on the model of a FEM Runner node of type viewer or solve (docs/cfd_viento.md §13):
// with cfdLoads on, the model (payload.model or the FEM JSON of the node) is placed among the buildings whose pressures
// a FEM Runner node of type cfd_wind of the digital twin calculated (cfdLoadLon, cfdLoadLat: its origin; cfdLoadBearing:
// where its y axis looks; cfdLoadZ; cfdLoadScene: the slide whose 3D scene the model is in, as fem.FromScene gives it,
// placed as that scene in the node cfd_wind, so that the objects of the scene keep their heights), and the wind of payload.windLoad = {speed, direction, gust?, internal?, peak?} (m/s at
// 10 m, degrees it comes from; or windLoad of the model, as a FEM JSON in the node writes it with its {{…}} values) loads its shells, membranes and free faces of the 3D continuum (function_library
// geo_cfd.go). The gust factor and the Cp inside of the settings serve when the message does not say them.
// peak: "pressure" or "suction" loads the largest of each face in the transient cases (les), without the gust factor.
// evolution: {seconds?, frames?, from?} (or true) loads the model with the pressures of the transient cases at some
// instants, one after another: a job of type viewer becomes one of type parametric whose variable is the time t, each
// instant an equilibrium of its own (without the inertia of the structure), which the viewer plays.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/osi4iot/fem_go_lib/cfd"

	fl "pipelines/function_library"
)

// the most that the models of the instants of an evolution take together, as JSON (admin_api takes jobs of 256 MB)
const cfdEvolutionMaxBytes = 200 << 20

type cfdLoadConfig struct {
	On                   bool
	Lon, Lat, Bearing, Z float64
	Gust, Internal       float64
	Key                  string
	Elements             string // an element selector as JSON, or the name of a set ("": all)
	Scene                string // the slide whose 3D scene the model is in (fem.FromScene): its objects keep their bases
}

func parseCfdLoadConfig(settings map[string]any) (cfdLoadConfig, error) {
	c := cfdLoadConfig{
		On:       settingBool(settings, "cfdLoads", false),
		Lon:      settingNumber(settings, "cfdLoadLon", 0),
		Lat:      settingNumber(settings, "cfdLoadLat", 0),
		Bearing:  settingNumber(settings, "cfdLoadBearing", 0),
		Z:        settingNumber(settings, "cfdLoadZ", 0),
		Gust:     settingNumber(settings, "cfdLoadGust", 1),
		Internal: settingNumber(settings, "cfdLoadInternal", 0),
		Key:      strings.TrimSpace(settingString(settings, "cfdLoadKey", "")),
		Elements: strings.TrimSpace(settingString(settings, "cfdLoadElements", "")),
		Scene:    strings.TrimSpace(settingString(settings, "cfdLoadScene", "")),
	}
	if !c.On {
		return c, nil
	}
	switch {
	case !(c.Lon >= -180 && c.Lon <= 180 && c.Lat >= -85 && c.Lat <= 85) || (c.Lon == 0 && c.Lat == 0):
		return c, errors.New("the loads of the wind need the origin of the model: its longitude and latitude")
	case !finite(c.Bearing, c.Z):
		return c, errors.New("the bearing and the height of the model are numbers")
	case !(c.Gust > 0 && c.Gust <= 5):
		return c, errors.New("the gust factor of the loads is from 0 to 5")
	case math.Abs(c.Internal) > 2:
		return c, errors.New("the Cp inside the building is from -2 to 2")
	case c.Key != "" && !cfdKeyText(c.Key):
		return c, errors.New("the key of the cases is 16 hexadecimal characters (empty: the newest)")
	}
	if _, err := c.elements(); err != nil {
		return c, err
	}
	return c, nil
}

func cfdKeyText(s string) bool {
	if len(s) != 16 {
		return false
	}
	for _, r := range s {
		if !strings.ContainsRune("0123456789abcdef", r) {
			return false
		}
	}
	return true
}

// elements is the element selector of the loads: nil (all), the name of a set, or JSON
func (c cfdLoadConfig) elements() (any, error) {
	if c.Elements == "" {
		return nil, nil
	}
	if strings.ContainsAny(c.Elements[:1], "[{0123456789") {
		var v any
		if err := json.Unmarshal([]byte(c.Elements), &v); err != nil {
			return nil, fmt.Errorf("the elements of the loads are a set or a selector in JSON: %w", err)
		}
		return v, nil
	}
	return c.Elements, nil
}

// cfdLoadOptions is the options of the loads of a message: payload.windLoad over the settings
func (c cfdLoadConfig) options(payload map[string]any) (fl.CfdLoadOptions, error) {
	w, ok := payload["windLoad"].(map[string]any)
	if !ok {
		return fl.CfdLoadOptions{}, errors.New("the loads of the wind need payload.windLoad = {speed, direction, gust?, internal?, peak?, evolution?}, or windLoad in the model")
	}
	o := map[string]any{"gust": c.Gust, "internal": c.Internal,
		"origin": map[string]any{"lon": c.Lon, "lat": c.Lat, "bearing": c.Bearing, "z": c.Z}}
	if c.Scene != "" {
		o["origin"].(map[string]any)["scene"] = c.Scene
	}
	if peak, _ := w["peak"].(string); peak != "" || (w["evolution"] != nil && w["evolution"] != false) {
		o["gust"] = 1.0 // they have the gusts: that of the settings is for the mean
	}
	for k, v := range w {
		switch k {
		case "speed", "direction", "gust", "internal", "peak":
			o[k] = v
		case "evolution": // cfdEvolution
		default:
			return fl.CfdLoadOptions{}, fmt.Errorf("payload.windLoad.%s is not known: speed, direction, gust, internal, peak, evolution", k)
		}
	}
	if c.Key != "" {
		o["key"] = c.Key
	}
	opt, err := fl.ReadCfdLoadOptions(o, "payload.windLoad")
	if err != nil {
		return opt, err
	}
	opt.Elements, _ = c.elements()
	return opt, nil
}

// cfdEvolution is the evolution of the pressures that a message asks: windLoad.evolution = true or {seconds?, frames?,
// from?}; nil: the mean (or the peak)
func cfdEvolution(payload map[string]any) (*cfd.Evolution, error) {
	w, _ := payload["windLoad"].(map[string]any)
	switch v := w["evolution"].(type) {
	case nil:
		return nil, nil
	case bool:
		if v {
			return &cfd.Evolution{}, nil
		}
		return nil, nil
	case map[string]any:
		e := &cfd.Evolution{}
		for name, x := range v {
			n, ok := x.(float64)
			if i, whole := x.(int64); whole {
				n, ok = float64(i), true
			}
			if !ok || !finite(n) || n < 0 {
				return nil, fmt.Errorf("payload.windLoad.evolution.%s is a number, from 0 on", name)
			}
			switch name {
			case "seconds":
				e.Seconds = n
			case "frames":
				if n != math.Trunc(n) || n > cfd.MostEvolutionFrames {
					return nil, fmt.Errorf("payload.windLoad.evolution.frames is a whole number up to %d", cfd.MostEvolutionFrames)
				}
				e.Frames = int(n)
			case "from":
				e.From = &n
			default:
				return nil, fmt.Errorf("payload.windLoad.evolution.%s is not known: seconds, frames, from", name)
			}
		}
		return e, nil
	}
	return nil, errors.New("payload.windLoad.evolution is true or {seconds?, frames?, from?}")
}

// evolutionPayload is the job of the instants of an evolution: a parametric model whose variable is the time
func evolutionPayload(payload, bare map[string]any, r *cfd.EvolutionResult) (map[string]any, error) {
	size, err := json.Marshal(bare)
	if err != nil {
		return nil, err
	}
	loads, err := json.Marshal(r.Instants[0].Loads)
	if err != nil {
		return nil, err
	}
	if total := len(r.Instants) * (len(size) + len(loads)); total > cfdEvolutionMaxBytes {
		return nil, fmt.Errorf("the model takes %d MB at the %d instants of the evolution, more than %d MB: ask fewer (windLoad.evolution.frames) or a coarser mesh",
			total>>20, len(r.Instants), cfdEvolutionMaxBytes>>20)
	}
	var times, points []any
	for _, i := range r.Instants {
		model := map[string]any{}
		for k, v := range bare {
			model[k] = v
		}
		model["loads"] = withCfdLoads(bare, i.Loads)
		times = append(times, i.Time)
		points = append(points, map[string]any{"parameters": map[string]any{"t": i.Time}, "model": model, "label": fmt.Sprintf("%.2f s", i.Time)})
	}
	out := map[string]any{}
	for k, v := range payload {
		out[k] = v
	}
	delete(out, "model")
	delete(out, "windLoad")
	delete(out, "kind")
	out["fem_runner_type"] = "parametric"
	out["study"] = map[string]any{"name": "wind", "label": "The wind along the time", "play": "t",
		"parameters": []any{map[string]any{"name": "t", "label": "Time", "units": "s", "default": r.Instants[0].Time}},
		"families":   []any{map[string]any{"name": "time", "grid": map[string]any{"t": times}}}}
	out["points"] = points
	return out, nil
}

// withCfdLoads is the loads of a model and those of the wind
func withCfdLoads(model map[string]any, wind []map[string]any) []any {
	loads, _ := model["loads"].([]any)
	all := append(make([]any, 0, len(loads)+len(wind)), loads...)
	for _, l := range wind {
		all = append(all, l)
	}
	return all
}

// addCfdLoads adds the loads of the wind of payload.windLoad to payload.model; it gives what they are, for the message
// of the job accepted (windLoad), and the warnings
func (n *FemRunnerNode) addCfdLoads(payload map[string]any) (map[string]any, map[string]any, []string, error) {
	c := n.cfg.CfdLoads
	model, ok := payload["model"].(map[string]any)
	if !ok {
		return nil, nil, nil, errors.New("the loads of the wind go on payload.model")
	}
	wind := payload
	if _, ok := payload["windLoad"]; !ok {
		wind = map[string]any{"windLoad": model["windLoad"]}
	}
	opt, err := c.options(wind)
	if err != nil {
		return nil, nil, nil, err
	}
	ctx, cancel := context.WithTimeout(n.Ctx, time.Minute)
	defer cancel()
	bare := map[string]any{}
	for k, v := range model {
		if k != "windLoad" {
			bare[k] = v
		}
	}
	evolution, err := cfdEvolution(wind)
	if err != nil {
		return nil, nil, nil, err
	}
	if evolution != nil {
		return n.cfdEvolutionLoads(ctx, payload, bare, opt, *evolution)
	}
	r, err := fl.CfdLoads(ctx, fl.NewGeo(n, n.Fm), bare, opt)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("the loads of the wind: %w", err)
	}
	bare["loads"] = withCfdLoads(bare, r.Loads)
	out := map[string]any{}
	for k, v := range payload {
		out[k] = v
	}
	out["model"] = bare
	delete(out, "windLoad")
	summary := map[string]any{"speed": opt.Wind.Speed, "direction": opt.Wind.Direction, "key": r.Key, "buildings": r.Buildings,
		"faces": r.Faces, "loaded": r.Loaded, "q": r.Q, "minPressure": r.MinPressure, "maxPressure": r.MaxPressure,
		"force": r.Force[:], "warnings": r.Warnings, "method": r.Method}
	if opt.Wind.Peak != "" {
		summary["peak"] = opt.Wind.Peak
	}
	if r.AverageTime > 0 {
		summary["averageTime"] = r.AverageTime
	}
	return out, summary, r.Warnings, nil
}

// cfdEvolutionLoads makes the job of the instants of an evolution of the pressures, and gives what they are: the range of
// the pressures and the least and greatest force among them
func (n *FemRunnerNode) cfdEvolutionLoads(ctx context.Context, payload, bare map[string]any, opt fl.CfdLoadOptions, e cfd.Evolution) (map[string]any, map[string]any, []string, error) {
	if kind, err := n.cfg.femRunnerType(payload); err != nil || kind != "viewer" {
		return nil, nil, nil, errors.New("the evolution of the pressures is drawn in a slide: it needs the type viewer")
	}
	r, err := fl.CfdEvolution(ctx, fl.NewGeo(n, n.Fm), bare, opt, e)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("the loads of the wind: %w", err)
	}
	out, err := evolutionPayload(payload, bare, r.EvolutionResult)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("the loads of the wind: %w", err)
	}
	return out, evolutionSummary(opt, r), r.Warnings, nil
}

// evolutionSummary is what the message of the job accepted says of an evolution (windLoad)
func evolutionSummary(opt fl.CfdLoadOptions, r *fl.CfdEvolutionResult) map[string]any {
	first := r.Instants[0]
	low, high := first.MinPressure, first.MaxPressure
	size := func(f [3]float64) float64 { return math.Sqrt(f[0]*f[0] + f[1]*f[1] + f[2]*f[2]) }
	most := first
	least := size(first.Force)
	for _, i := range r.Instants {
		low, high = math.Min(low, i.MinPressure), math.Max(high, i.MaxPressure)
		least = math.Min(least, size(i.Force))
		if size(i.Force) > size(most.Force) {
			most = i
		}
	}
	round := func(x float64) float64 { return math.Round(100*x) / 100 }
	return map[string]any{"speed": opt.Wind.Speed, "direction": opt.Wind.Direction, "key": r.Key, "buildings": r.Buildings,
		"faces": first.Faces, "loaded": first.Loaded, "q": first.Q, "minPressure": low, "maxPressure": high,
		"force": most.Force[:], "warnings": r.Warnings, "method": r.Method,
		"evolution": map[string]any{"frames": len(r.Instants), "seconds": round(r.Instants[len(r.Instants)-1].Time), "from": round(r.From),
			"of": round(r.Of), "greatestForceAt": round(most.Time), "leastForce": math.Round(least), "greatestForce": math.Round(size(most.Force))}}
}
