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
	"path"
	"regexp"
	"strconv"
	"strings"

	"github.com/dop251/goja"
	"github.com/osi4iot/fem_go_lib/cfd"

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
}

// CfdLoadResult is the loads of a wind, and the cases they came from
type CfdLoadResult struct {
	*cfd.LoadResult
	Key       string   `json:"key"`
	Buildings []string `json:"buildings"`
}

func (g *Geo) cfdCacheBase() string {
	return fmt.Sprintf("org_data/org_%d/group_%d/digitalTwin_%d/cfd_cache/", g.node.GetOrgId(), g.node.GetGroupId(), g.node.GetDigitalTwinId())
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

// CfdPressures (not a method: the scripts do not see it) reads the pressures of the cases of a key of the digital twin ("": those of the newest case that has them)
func CfdPressures(ctx context.Context, g *Geo, key string) (*cfd.PressureSet, string, error) {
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
	s, first := g.cfdPressuresOf(ctx, base, key)
	if first == nil {
		return s, key, nil
	}
	// the newest cases have no pressures (another node, or calculated before the buildings were named): the others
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
		if s, err := g.cfdPressuresOf(ctx, base, other); err == nil {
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

// CfdLoads gives the loads of a wind on a FEM model from the pressures of OpenFOAM
func CfdLoads(ctx context.Context, g *Geo, model any, o CfdLoadOptions) (*CfdLoadResult, error) {
	s, key, err := CfdPressures(ctx, g, o.Key)
	if err != nil {
		return nil, err
	}
	m := utmCRS.FindStringSubmatch(s.CRS)
	if m == nil {
		return nil, fmt.Errorf("the cases %s are not in metres of a UTM zone (%q)", key, s.CRS)
	}
	zone, _ := strconv.Atoi(m[2])
	if !(o.Lon >= -180 && o.Lon <= 180 && o.Lat >= -85 && o.Lat <= 85) || (o.Lon == 0 && o.Lat == 0) {
		return nil, errors.New("the origin of the model is a longitude and a latitude")
	}
	toGrid := func(lon, lat float64) (float64, float64) { return geo.ToUTM(lon, lat, zone, m[1] == "327") }
	x, y := toGrid(o.Lon, o.Lat)
	bearing := geo.GridBearing(o.Lon, o.Lat, o.Bearing, toGrid)
	r, err := cfd.PressureLoads(model, s, o.Wind, cfd.Placement{X: x, Y: y, Z: o.Z, Bearing: bearing}, o.Elements)
	if err != nil {
		return nil, err
	}
	return &CfdLoadResult{LoadResult: r, Key: key, Buildings: s.Buildings}, nil
}

// ReadCfdLoadOptions reads the options of the loads of a wind: {speed, direction, gust?, internal?, rho?, origin: {lon,
// lat, bearing?, z?}, elements?, key?}
func ReadCfdLoadOptions(v any, what string) (CfdLoadOptions, error) {
	var o CfdLoadOptions
	m, err := options(v, what, "speed", "direction", "gust", "internal", "rho", "origin", "elements", "key")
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
	origin, err := options(m["origin"], what+": origin", "lon", "lat", "bearing", "z")
	if err != nil {
		return o, fmt.Errorf("%s needs origin: {lon, lat, bearing?, z?}, where the (0, 0, 0) of the model is", what)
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
// geo.CfdPressureLoads(model, {speed, direction, gust?, internal?, rho?, origin: {lon, lat, bearing?, z?}, elements?,
// key?}) gives {key, buildings, loads, faces, loaded, q, maxPressure, minPressure, force, warnings}; add loads to those of
// the model. The model is in metres with z up, its (0, 0, 0) at origin and its y axis towards bearing (degrees from the
// north); its shells, membranes and free faces of the 3D continuum near the walls and roofs of the buildings take
// q · (Cp − internal), q = ½ ρ (gust · speed)².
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
