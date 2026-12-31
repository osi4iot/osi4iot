package function_library

// The pressures of OpenFOAM on the walls and roofs of buildings as loads of a FEM model (docs/cfd_viento.md §13): the
// cases of a FEM Runner node of type cfd_wind that named the buildings of its pressures (cfdLoadBuildings) are in the
// digital twin's folder of the bucket, cfd_cache/<key>/case_*.bin, each with the Cp of the points of those walls and
// roofs. geo.CfdPressureLoads places a model among them and gives the loads of a wind; the FEM Runner node does the same
// with its settings cfdLoad* before it sends a job (nodes/femRunnerCfdLoads.go).

import (
	"context"
	"errors"
	"fmt"
	"math"
	"path"
	"regexp"
	"strconv"
	"strings"

	"github.com/dop251/goja"
	"github.com/osi4iot/fem_go_lib/cfd"
	"github.com/osi4iot/fem_go_lib/fem"

	"pipelines/geo"
	"pipelines/utils"
)

var (
	cfdKeyName  = regexp.MustCompile(`^[0-9a-f]{16}$`)
	cfdCaseName = regexp.MustCompile(`^case_[0-9]{3}\.[0-9]\.bin$`)
	utmCRS      = regexp.MustCompile(`^EPSG:(32[67]|258)(\d\d)$`)
)

// CfdLoadOptions is what the loads of a wind need: the wind, where the model is (its origin in longitude and latitude,
// its height and where its y axis looks), the elements loaded (nil: all) and the key of the cases ("": the newest)
type CfdLoadOptions struct {
	Wind     cfd.Wind
	Lon, Lat float64
	Z        float64
	Bearing  float64
	Elements any
	Key      string
	// the slide whose 3D scene the model is in (as fem.FromScene gives it): the points of the objects of that scene
	// are taken from their bases to the z of the scene, so that the model placed at the scene's origin meets them
	Scene string
}

// CfdLoadResult is the loads of a wind, and the cases they came from
type CfdLoadResult struct {
	*cfd.LoadResult
	Key       string   `json:"key"`
	Buildings []string `json:"buildings"`
	// steady, or les (transient)
	Method string `json:"method"`
	// of the transient cases, how long their average is with this wind, s: the peaks are those of that time
	AverageTime float64 `json:"averageTime,omitempty"`
}

func (g *Geo) cfdCacheBase() string {
	return fmt.Sprintf("org_data/org_%s/group_%s/digitalTwin_%s/cfd_cache/", g.node.GetOrgId(), g.node.GetGroupId(), g.node.GetDigitalTwinId())
}

func (g *Geo) listBucket(ctx context.Context, prefix string) ([]string, error) {
	if g.fm == nil || g.fm.GetS3Client() == nil || g.fm.GetS3BucketName() == "" {
		return nil, errors.New("the storage of the platform is not available")
	}
	return utils.ListS3Keys(ctx, g.fm.GetS3Client(), g.fm.GetS3BucketName(), prefix, 0)
}

func (g *Geo) newestInBucket(ctx context.Context, prefix string) (string, error) {
	if g.fm == nil || g.fm.GetS3Client() == nil || g.fm.GetS3BucketName() == "" {
		return "", errors.New("the storage of the platform is not available")
	}
	return utils.NewestS3Object(ctx, g.fm.GetS3Client(), g.fm.GetS3BucketName(), prefix)
}

// CfdPressures (not a method: the scripts do not see it) reads the pressures of the cases of a key of the digital twin ("": those of the newest case that has them,
// with those of a wind from a direction)
func CfdPressures(ctx context.Context, g *Geo, key string, direction float64) (*cfd.PressureSet, string, error) {
	if g.node == nil {
		return nil, "", errors.New("the pressures of OpenFOAM are only for the nodes of a digital twin")
	}
	base := g.cfdCacheBase()
	if key != "" {
		if !cfdKeyName.MatchString(key) {
			return nil, "", fmt.Errorf("the key of the cases is 16 hexadecimal characters, not %q", key)
		}
		s, err := g.cfdPressuresOf(ctx, base, key)
		return s, key, err
	}
	newest, err := g.newest(ctx, base)
	if err != nil {
		return nil, "", err
	}
	if newest == "" {
		return nil, "", errors.New("the digital twin has no cases of OpenFOAM: a FEM Runner node of type cfd_wind calculates them")
	}
	key = path.Base(path.Dir(newest))
	of := func(key string) (*cfd.PressureSet, error) {
		s, err := g.cfdPressuresOf(ctx, base, key)
		if err == nil {
			err = s.Has(direction)
		}
		return s, err
	}
	s, first := of(key)
	if first == nil {
		return s, key, nil
	}
	// the newest cases have no pressures (another node, or calculated before the buildings were named), or not those of
	// this wind (only some directions): the others
	all, err := g.list(ctx, base)
	if err != nil {
		return nil, "", err
	}
	seen := map[string]bool{key: true}
	for _, k := range all {
		other := path.Base(path.Dir(k))
		if seen[other] || !cfdKeyName.MatchString(other) || len(seen) > 20 {
			continue
		}
		seen[other] = true
		if s, err := of(other); err == nil {
			return s, other, nil
		}
	}
	return nil, "", fmt.Errorf("the cases %s: %w", key, first)
}

func (g *Geo) cfdPressuresOf(ctx context.Context, base, key string) (*cfd.PressureSet, error) {
	keys, err := g.list(ctx, base+key+"/")
	if err != nil {
		return nil, err
	}
	var files [][]byte
	for _, k := range keys {
		if !cfdCaseName.MatchString(path.Base(k)) {
			continue
		}
		data, found, err := g.readObject(ctx, k)
		if err != nil {
			return nil, err
		}
		if found {
			files = append(files, data)
		}
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("the digital twin has no cases %s", key)
	}
	s, err := cfd.ReadPressureSet(files)
	if err != nil {
		return nil, fmt.Errorf("the cases %s: %w", key, err)
	}
	return s, nil
}

// CfdEvolutionResult is the loads of a wind at some instants, one after another (cfd.PressureEvolution)
type CfdEvolutionResult struct {
	*cfd.EvolutionResult
	Key       string
	Buildings []string
	Method    string
}

// CfdEvolution (not a method: the scripts do not see it) gives the loads of a wind on a FEM model at the instants of an evolution of the pressures of OpenFOAM,
// which only the transient cases have
func CfdEvolution(ctx context.Context, g *Geo, model any, o CfdLoadOptions, e cfd.Evolution) (*CfdEvolutionResult, error) {
	s, key, place, err := cfdPlaced(ctx, g, o)
	if err != nil {
		return nil, err
	}
	r, err := cfd.PressureEvolution(model, s, o.Wind, place, o.Elements, e)
	if err != nil {
		return nil, fmt.Errorf("the cases %s: %w", key, err)
	}
	return &CfdEvolutionResult{EvolutionResult: r, Key: key, Buildings: s.Buildings, Method: s.Method}, nil
}

// CfdLoads gives the loads of a wind on a FEM model from the pressures of OpenFOAM
func CfdLoads(ctx context.Context, g *Geo, model any, o CfdLoadOptions) (*CfdLoadResult, error) {
	s, key, place, err := cfdPlaced(ctx, g, o)
	if err != nil {
		return nil, err
	}
	r, err := cfd.PressureLoads(model, s, o.Wind, place, o.Elements)
	if err != nil {
		return nil, err
	}
	out := &CfdLoadResult{LoadResult: r, Key: key, Buildings: s.Buildings, Method: s.Method}
	if out.Method == "" {
		out.Method = "steady"
	}
	if s.AverageTime > 0 && o.Wind.Speed > 0 {
		out.AverageTime = math.Round(s.AverageTime / o.Wind.Speed)
	}
	return out, nil
}

// cfdPlaced reads the pressures of a wind and where the model is among them
func cfdPlaced(ctx context.Context, g *Geo, o CfdLoadOptions) (*cfd.PressureSet, string, cfd.Placement, error) {
	var none cfd.Placement
	s, key, err := CfdPressures(ctx, g, o.Key, o.Wind.Direction)
	if err != nil {
		return nil, "", none, err
	}
	m := utmCRS.FindStringSubmatch(s.CRS)
	if m == nil {
		return nil, "", none, fmt.Errorf("the cases %s are not in metres of a UTM zone (%q)", key, s.CRS)
	}
	zone, _ := strconv.Atoi(m[2])
	if !(o.Lon >= -180 && o.Lon <= 180 && o.Lat >= -85 && o.Lat <= 85) || (o.Lon == 0 && o.Lat == 0) {
		return nil, "", none, errors.New("the origin of the model is a longitude and a latitude")
	}
	toGrid := func(lon, lat float64) (float64, float64) { return geo.ToUTM(lon, lat, zone, m[1] == "327") }
	x, y := toGrid(o.Lon, o.Lat)
	bearing := geo.GridBearing(o.Lon, o.Lat, o.Bearing, toGrid)
	if o.Scene != "" {
		if s, err = g.inScene(ctx, s, o.Scene); err != nil {
			return nil, "", none, err
		}
	}
	return s, key, cfd.Placement{X: x, Y: y, Z: o.Z, Bearing: bearing}, nil
}

// inScene gives the pressures with the points of the objects of the scene of a slide in its z: each object's points are
// from its base (its lowest point), which is in the scene at the lowest z of the object of that name
func (g *Geo) inScene(ctx context.Context, s *cfd.PressureSet, slide string) (*cfd.PressureSet, error) {
	if !slideScope.MatchString(slide) {
		return nil, fmt.Errorf("the scene of the model is the id of a slide, not %q", slide)
	}
	file, data, err := g.sceneOf(ctx, slide)
	switch {
	case err != nil:
		return nil, fmt.Errorf("the scene of the slide %s: %w", slide, err)
	case file == "":
		return nil, fmt.Errorf("the slide %s has no 3D scene", slide)
	case !strings.EqualFold(path.Ext(file), ".glb"):
		return nil, fmt.Errorf("the scene of the slide %s (%s) is not a .glb", slide, path.Base(file))
	}
	meshes, err := fem.ReadSceneMeshes(data)
	if err != nil {
		return nil, fmt.Errorf("the scene of the slide %s: %w", slide, err)
	}
	base := map[string]float64{}
	for _, m := range meshes {
		for _, p := range m.Points {
			if z, ok := base[m.Name]; !ok || p[2] < z {
				base[m.Name] = p[2]
			}
		}
	}
	lift := make([]float64, len(s.Buildings))
	found := false
	for k, name := range s.Buildings {
		if z, ok := base[name]; ok {
			lift[k], found = z, true
		}
	}
	if !found {
		return nil, fmt.Errorf("no object of the scene of the slide %s keeps pressures: name them in the buildings of the pressures of the FEM Runner node of type cfd_wind (or scene:%s)", slide, slide)
	}
	out := *s
	out.Points = append([]cfd.PressurePoint(nil), s.Points...)
	for k := range out.Points {
		out.Points[k].Z += lift[out.Points[k].Building]
	}
	return &out, nil
}

// ReadCfdLoadOptions reads the options of the loads of a wind: {speed, direction, gust?, internal?, rho?, peak?, origin:
// {lon, lat, bearing?, z?}, elements?, key?}
func ReadCfdLoadOptions(v any, what string) (CfdLoadOptions, error) {
	var o CfdLoadOptions
	m, err := options(v, what, "speed", "direction", "gust", "internal", "rho", "peak", "origin", "elements", "key")
	if err != nil {
		return o, err
	}
	speed, okSpeed := number(m["speed"])
	direction, okDirection := number(m["direction"])
	if !okSpeed || !okDirection {
		return o, fmt.Errorf("%s needs speed (m/s at 10 m) and direction (degrees it comes from)", what)
	}
	o.Wind = cfd.Wind{Speed: speed, Direction: direction}
	for name, dst := range map[string]*float64{"gust": &o.Wind.Gust, "internal": &o.Wind.Internal, "rho": &o.Wind.Rho} {
		if m[name] != nil {
			x, ok := number(m[name])
			if !ok {
				return o, fmt.Errorf("%s: %s is a number", what, name)
			}
			*dst = x
		}
	}
	if m["peak"] != nil {
		peak, ok := m["peak"].(string)
		if !ok || (peak != "" && peak != cfd.PeakPressure && peak != cfd.PeakSuction) {
			return o, fmt.Errorf("%s: peak is %q or %q (none: the mean pressures)", what, cfd.PeakPressure, cfd.PeakSuction)
		}
		o.Wind.Peak = peak
	}
	origin, err := options(m["origin"], what+": origin", "lon", "lat", "bearing", "z", "scene")
	if err != nil {
		return o, fmt.Errorf("%s needs origin: {lon, lat, bearing?, z?, scene?}, where the (0, 0, 0) of the model is", what)
	}
	if origin["scene"] != nil {
		scene, ok := origin["scene"].(string)
		if !ok {
			return o, fmt.Errorf("%s: origin.scene is the id of the slide whose scene the model is in", what)
		}
		o.Scene = strings.TrimSpace(scene)
	}
	lon, okLon := number(origin["lon"])
	lat, okLat := number(origin["lat"])
	if !okLon || !okLat {
		return o, fmt.Errorf("%s: origin needs lon and lat", what)
	}
	o.Lon, o.Lat = lon, lat
	for name, dst := range map[string]*float64{"bearing": &o.Bearing, "z": &o.Z} {
		if origin[name] != nil {
			x, ok := number(origin[name])
			if !ok {
				return o, fmt.Errorf("%s: origin.%s is a number", what, name)
			}
			*dst = x
		}
	}
	o.Elements = m["elements"]
	if m["key"] != nil {
		key, ok := m["key"].(string)
		if !ok {
			return o, fmt.Errorf("%s: key is a text", what)
		}
		o.Key = strings.TrimSpace(key)
	}
	return o, nil
}

// CfdPressureLoads gives the loads on a FEM model of a wind around the buildings calculated by OpenFOAM:
// geo.CfdPressureLoads(model, {speed, direction, gust?, internal?, rho?, peak?, origin: {lon, lat, bearing?, z?}, elements?,
// key?}) gives {key, buildings, method, averageTime, loads, faces, loaded, q, maxPressure, minPressure, force, warnings}; add loads to those of
// the model. The model is in metres with z up, its (0, 0, 0) at origin and its y axis towards bearing (degrees from the
// north); its shells, membranes and free faces of the 3D continuum near the walls and roofs of the buildings take
// q · (Cp − internal), q = ½ ρ (gust · speed)². With the transient method, peak: "pressure" or "suction" gives the largest
// of each face, not at once in all of them (the skin and its fixings), without gust. origin.scene: the slide whose 3D scene the model is in (as
// fem.FromScene gives it), with origin where that scene was placed: the objects of the scene keep their heights.
func (g *Geo) CfdPressureLoads(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	model := geoArgument(call, vm, 0)
	if _, ok := model.(map[string]any); !ok {
		throwGeo(vm, errors.New("geo.CfdPressureLoads(model, {speed, direction, origin: {lon, lat}}): the model first"))
	}
	o, err := ReadCfdLoadOptions(geoArgument(call, vm, 1), "geo.CfdPressureLoads")
	if err != nil {
		throwGeo(vm, err)
	}
	ctx, cancel := g.context()
	defer cancel()
	r, err := CfdLoads(ctx, g, model, o)
	if err != nil {
		throwGeo(vm, fmt.Errorf("geo.CfdPressureLoads: %w", err))
	}
	return geoValue(vm, r)
}
