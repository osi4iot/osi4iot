package nodes

// The loads of the wind of OpenFOAM on the model of a FEM Runner node of type viewer or solve (docs/cfd_viento.md §13):
// with cfdLoads on, the model (payload.model or the FEM JSON of the node) is placed among the buildings whose pressures
// a FEM Runner node of type cfd_wind of the digital twin calculated (cfdLoadLon, cfdLoadLat: its origin; cfdLoadBearing:
// where its y axis looks; cfdLoadZ; cfdLoadScene: the slide whose 3D scene the model is in, as fem.FromScene gives it,
// placed as that scene in the node cfd_wind, so that the objects of the scene keep their heights), and the wind of payload.windLoad = {speed, direction, gust?, internal?} (m/s at
// 10 m, degrees it comes from; or windLoad of the model, as a FEM JSON in the node writes it with its {{…}} values) loads its shells, membranes and free faces of the 3D continuum (function_library
// geo_cfd.go). The gust factor and the Cp inside of the settings serve when the message does not say them.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	fl "pipelines/function_library"
)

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
		return fl.CfdLoadOptions{}, errors.New("the loads of the wind need payload.windLoad = {speed, direction, gust?, internal?}, or windLoad in the model")
	}
	o := map[string]any{"gust": c.Gust, "internal": c.Internal,
		"origin": map[string]any{"lon": c.Lon, "lat": c.Lat, "bearing": c.Bearing, "z": c.Z}}
	if c.Scene != "" {
		o["origin"].(map[string]any)["scene"] = c.Scene
	}
	for k, v := range w {
		switch k {
		case "speed", "direction", "gust", "internal":
			o[k] = v
		default:
			return fl.CfdLoadOptions{}, fmt.Errorf("payload.windLoad.%s is not known: speed, direction, gust, internal", k)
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
	r, err := fl.CfdLoads(ctx, fl.NewGeo(n, n.Fm), bare, opt)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("the loads of the wind: %w", err)
	}
	loads, _ := model["loads"].([]any)
	all := append([]any{}, loads...)
	for _, l := range r.Loads {
		all = append(all, l)
	}
	bare["loads"] = all
	out := map[string]any{}
	for k, v := range payload {
		out[k] = v
	}
	out["model"] = bare
	delete(out, "windLoad")
	summary := map[string]any{"speed": opt.Wind.Speed, "direction": opt.Wind.Direction, "key": r.Key, "buildings": r.Buildings,
		"faces": r.Faces, "loaded": r.Loaded, "q": r.Q, "minPressure": r.MinPressure, "maxPressure": r.MaxPressure,
		"force": r.Force[:], "warnings": r.Warnings}
	return out, summary, r.Warnings, nil
}
