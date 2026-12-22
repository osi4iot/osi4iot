package function_library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/dop251/goja"

	"pipelines/common"
	"pipelines/geo"
	"pipelines/utils"
)

// Geo is go.geo of the Function nodes' scripts: the geo sets of the Map panel (docs/mapas.md §7) — fields on a grid at
// some times, saved in a slide for its Map panels — and what to do with points and grids: sample, interpolate,
// isolines, UTM. The Weather node saves its forecasts with the same code (SaveGeoSet).
type Geo struct {
	node    common.Node
	fm      common.Manager
	timeout time.Duration

	// what SaveToSlide does out of here (the tests replace them)
	slideState func(ctx context.Context, slide, name string, change func(*slideModelState) bool) error
	putSet     func(ctx context.Context, slide, name, version, dir string) (bool, error)
	removeSet  func(ctx context.Context, slide, name string) (bool, error)
	// version "": the set was removed
	notify func(slide, name, version string) error
}

// a geo set is saved in a slide, not in a frame of its canvas: every Map panel of the slide may show it
var geoSlide = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)

func NewGeo(node common.Node, fm common.Manager) *Geo {
	g := &Geo{node: node, fm: fm, timeout: 20 * time.Second}
	g.slideState, g.putSet, g.removeSet, g.notify = g.modifyState, g.putSlideSet, g.removeSlideSet, g.notifySet
	if fm != nil {
		if t := time.Duration(fm.GetFunctionsTimeout()) * time.Millisecond; t > 0 && t < g.timeout {
			g.timeout = t
		}
	}
	return g
}

func throwGeo(vm *goja.Runtime, err error) {
	e := vm.NewGoError(err)
	_ = e.Set("name", "GeoError")
	_ = e.Set("message", err.Error())
	panic(e)
}

func (g *Geo) context() (context.Context, context.CancelFunc) {
	parent := context.Background()
	if g.node != nil {
		if c := g.node.GetNodeContext(); c != nil {
			parent = c
		}
	}
	return context.WithTimeout(parent, g.timeout)
}

// geoArgument reads an argument of a script as decoded JSON.
func geoArgument(call goja.FunctionCall, vm *goja.Runtime, i int) any {
	data, err := json.Marshal(call.Argument(i).Export())
	if err != nil {
		throwGeo(vm, err)
	}
	var v any
	if err := json.Unmarshal(data, &v); err != nil {
		throwGeo(vm, err)
	}
	return v
}

// geoValue gives a result to the script as plain objects and arrays; NaN as null.
func geoValue(vm *goja.Runtime, v any) goja.Value {
	data, err := json.Marshal(v)
	if err != nil {
		throwGeo(vm, err)
	}
	var out any
	if err := json.Unmarshal(data, &out); err != nil {
		throwGeo(vm, err)
	}
	return vm.ToValue(out)
}

func number(v any) (float64, bool) {
	x, ok := v.(float64)
	return x, ok && !math.IsNaN(x) && !math.IsInf(x, 0)
}

// options reads an object of options and refuses those it does not know.
func options(v any, what string, known ...string) (map[string]any, error) {
	o, ok := v.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("%s needs an object", what)
	}
	for k := range o {
		found := false
		for _, n := range known {
			found = found || n == k
		}
		if !found {
			return nil, fmt.Errorf("%s has no option %q", what, k)
		}
	}
	return o, nil
}

// readGrid reads a grid: {crs, origin: [x, y], dx, dy, nx, ny}.
func readGrid(v any) (geo.Grid, error) {
	o, err := options(v, "a grid", "crs", "origin", "dx", "dy", "nx", "ny", "bounds", "corners")
	if err != nil {
		return geo.Grid{}, err
	}
	g := geo.Grid{CRS: geo.LonLat}
	if c, ok := o["crs"].(string); ok {
		g.CRS = c
	}
	origin, _ := o["origin"].([]any)
	x, okX := number(nth(origin, 0))
	y, okY := number(nth(origin, 1))
	dx, okDx := number(o["dx"])
	dy, okDy := number(o["dy"])
	nx, okNx := number(o["nx"])
	ny, okNy := number(o["ny"])
	if len(origin) != 2 || !okX || !okY || !okDx || !okDy || !okNx || !okNy || nx != math.Trunc(nx) || ny != math.Trunc(ny) {
		return geo.Grid{}, errors.New("a grid is {crs, origin: [x, y] (the centre of its south-west cell), dx, dy, nx, ny}")
	}
	g.Origin, g.Dx, g.Dy, g.Nx, g.Ny = [2]float64{x, y}, dx, dy, int(nx), int(ny)
	return g, g.Validate()
}

func nth(list []any, i int) any {
	if i < len(list) {
		return list[i]
	}
	return nil
}

// gridValue is a grid for the script, with its box and corners in longitude and latitude.
func gridValue(g geo.Grid) map[string]any {
	return map[string]any{"crs": g.CRS, "origin": g.Origin, "dx": g.Dx, "dy": g.Dy, "nx": g.Nx, "ny": g.Ny,
		"bounds": g.Bounds(), "corners": g.Corners()}
}

// readField reads the values of the cells of a grid: numbers, or null where there is none.
func readField(v any, cells int, what string) ([]float32, error) {
	list, ok := v.([]any)
	if !ok || len(list) != cells {
		return nil, fmt.Errorf("%s needs a value for each of the %d cells of the grid (null: none)", what, cells)
	}
	out := make([]float32, cells)
	for i, x := range list {
		if x == nil {
			out[i] = float32(math.NaN())
			continue
		}
		f, ok := number(x)
		if !ok {
			return nil, fmt.Errorf("%s: the value %d is not a number", what, i)
		}
		out[i] = float32(f)
	}
	return out, nil
}

func fieldValue(values []float32) []any {
	out := make([]any, len(values))
	for i, x := range values {
		if !math.IsNaN(float64(x)) {
			out[i] = float64(x)
		}
	}
	return out
}

func readTime(v any, what string) (time.Time, error) {
	s, _ := v.(string)
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return time.Time{}, fmt.Errorf("%s is a time in ISO 8601 (2026-12-22T06:00:00Z)", what)
	}
	return t.UTC(), nil
}

// readSet reads a geo set of a script: {name, source?, issued?, attribution?, grid, times, variables, values}, values
// by variable: for each time the values of the cells, and of a vector {u: [...], v: [...]} (its components).
func readSet(v any) (*geo.Set, error) {
	o, err := options(v, "a geo set", "name", "source", "issued", "attribution", "grid", "times", "variables", "values")
	if err != nil {
		return nil, err
	}
	s := &geo.Set{Values: map[string][][]float32{}}
	s.Name, _ = o["name"].(string)
	s.Source, _ = o["source"].(string)
	s.Attribution, _ = o["attribution"].(string)
	if o["issued"] != nil {
		if s.Issued, err = readTime(o["issued"], "issued"); err != nil {
			return nil, err
		}
	}
	if s.Grid, err = readGrid(o["grid"]); err != nil {
		return nil, err
	}
	times, _ := o["times"].([]any)
	for i, t := range times {
		x, err := readTime(t, fmt.Sprintf("the time %d", i))
		if err != nil {
			return nil, err
		}
		s.Times = append(s.Times, x)
	}
	data, _ := json.Marshal(o["variables"])
	if err := json.Unmarshal(data, &s.Variables); err != nil {
		return nil, errors.New("the variables of a geo set are [{name, units, kind: \"scalar\" | \"vector\", components?: [\"u\", \"v\"]}]")
	}
	for i := range s.Variables {
		if s.Variables[i].Kind == "" {
			s.Variables[i].Kind = geo.Scalar
		}
		if s.Variables[i].Kind == geo.Vector && len(s.Variables[i].Components) == 0 {
			s.Variables[i].Components = []string{"u", "v"}
		}
	}
	values, _ := o["values"].(map[string]any)
	if len(times) == 0 || len(times) > geo.MaxTimes {
		return nil, fmt.Errorf("a geo set has from 1 to %d times", geo.MaxTimes)
	}
	if total := len(times) * s.Grid.Cells(); total > geo.MaxValues {
		return nil, fmt.Errorf("the geo set has %d values a variable: at most %d", total, geo.MaxValues)
	}
	read := func(column string, steps any) error {
		list, ok := steps.([]any)
		if !ok || len(list) != len(times) {
			return fmt.Errorf("the values of %s are a list of the cells' values for each of the %d times", column, len(times))
		}
		for t, cells := range list {
			field, err := readField(cells, s.Grid.Cells(), fmt.Sprintf("%s at the time %d", column, t))
			if err != nil {
				return err
			}
			s.Values[column] = append(s.Values[column], field)
		}
		return nil
	}
	for _, variable := range s.Variables {
		if variable.Kind != geo.Vector {
			if err := read(variable.Name, values[variable.Name]); err != nil {
				return nil, err
			}
			continue
		}
		parts, _ := values[variable.Name].(map[string]any)
		for k, c := range variable.Components {
			if err := read(variable.Columns()[k], parts[c]); err != nil {
				return nil, err
			}
		}
	}
	return s, s.Validate()
}

// Grid checks a grid and gives it with its box and corners in longitude and latitude: geo.Grid({crs, origin, dx, dy,
// nx, ny}).
func (g *Geo) Grid(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	grid, err := readGrid(geoArgument(call, vm, 0))
	if err != nil {
		throwGeo(vm, err)
	}
	return geoValue(vm, gridValue(grid))
}

// Around is a grid in longitude and latitude centred on a point: geo.Around({lon, lat, radiusKm, nx, ny?}) (ny: nx).
func (g *Geo) Around(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	o, err := options(geoArgument(call, vm, 0), "geo.Around", "lon", "lat", "radiusKm", "nx", "ny")
	if err != nil {
		throwGeo(vm, err)
	}
	lon, okLon := number(o["lon"])
	lat, okLat := number(o["lat"])
	r, okR := number(o["radiusKm"])
	nx, okNx := number(o["nx"])
	ny, okNy := number(o["ny"])
	if !okNy {
		ny = nx
	}
	if !okLon || !okLat || !okR || !okNx || o["ny"] != nil && !okNy {
		throwGeo(vm, errors.New("geo.Around needs {lon, lat, radiusKm, nx, ny?}"))
	}
	grid, err := geo.Around(lon, lat, r*1000, int(nx), int(ny))
	if err != nil {
		throwGeo(vm, err)
	}
	return geoValue(vm, gridValue(grid))
}

// Cells are the centres of the cells of a grid in longitude and latitude, row by row from the south: [{lon, lat}].
func (g *Geo) Cells(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	grid, err := readGrid(geoArgument(call, vm, 0))
	if err != nil {
		throwGeo(vm, err)
	}
	out := make([]any, 0, grid.Cells())
	for j := range grid.Ny {
		for i := range grid.Nx {
			lon, lat := grid.ToLonLat(grid.Center(i, j))
			out = append(out, map[string]any{"lon": lon, "lat": lat})
		}
	}
	return geoValue(vm, out)
}

// Sample is the value of each variable of a set at a point and a time (the nearest of the set; by default the first),
// bilinear between the centres of the cells: {time, values: {t2m: 12.3, wind: {u, v, speed, direction}}}, or null
// outside the grid. geo.Sample(set, {lon, lat, time?}). The direction of a vector is where it comes from, in degrees
// from the north (that of the wind).
func (g *Geo) Sample(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	s, err := readSet(geoArgument(call, vm, 0))
	if err != nil {
		throwGeo(vm, err)
	}
	o, err := options(geoArgument(call, vm, 1), "geo.Sample", "lon", "lat", "time")
	if err != nil {
		throwGeo(vm, err)
	}
	lon, okLon := number(o["lon"])
	lat, okLat := number(o["lat"])
	if !okLon || !okLat {
		throwGeo(vm, errors.New("geo.Sample needs {lon, lat, time?}"))
	}
	t := 0
	if o["time"] != nil {
		at, err := readTime(o["time"], "time")
		if err != nil {
			throwGeo(vm, err)
		}
		t = s.TimeIndex(at)
	}
	values, inside := s.Sample(lon, lat, t)
	if !inside {
		return goja.Null()
	}
	return geoValue(vm, map[string]any{"time": s.Times[t].Format(time.RFC3339), "values": sampleValues(s, values)})
}

// sampleValues are the values of a sample by variable; NaN as null.
func sampleValues(s *geo.Set, values map[string]float64) map[string]any {
	clean := func(x float64) any {
		if math.IsNaN(x) {
			return nil
		}
		return x
	}
	out := map[string]any{}
	for _, v := range s.Variables {
		if v.Kind != geo.Vector {
			out[v.Name] = clean(values[v.Name])
			continue
		}
		c := v.Columns()
		u, w := values[c[0]], values[c[1]]
		speed := math.Hypot(u, w)
		// where it comes from
		direction := math.Mod(math.Atan2(-u, -w)*180/math.Pi+360, 360)
		out[v.Name] = map[string]any{v.Components[0]: clean(u), v.Components[1]: clean(w), "speed": clean(speed), "direction": clean(direction)}
	}
	return out
}

// Interpolate fills the cells of a grid with the values of some points (sensors, stations), weighted by the inverse of
// the distance (IDW): geo.Interpolate([{lon, lat, value}], {grid, power?: 2, radiusKm?}) gives the value of each cell,
// null where no point is within radiusKm.
func (g *Geo) Interpolate(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	list, _ := geoArgument(call, vm, 0).([]any)
	o, err := options(geoArgument(call, vm, 1), "geo.Interpolate", "grid", "power", "radiusKm")
	if err != nil {
		throwGeo(vm, err)
	}
	grid, err := readGrid(o["grid"])
	if err != nil {
		throwGeo(vm, err)
	}
	power, radius := 2.0, 0.0
	if o["power"] != nil {
		power, _ = number(o["power"])
	}
	if o["radiusKm"] != nil {
		radius, _ = number(o["radiusKm"])
		radius *= 1000
	}
	var points []geo.Point
	for _, x := range list {
		p, _ := x.(map[string]any)
		lon, ok1 := number(p["lon"])
		lat, ok2 := number(p["lat"])
		value, ok3 := number(p["value"])
		if ok1 && ok2 && ok3 {
			points = append(points, geo.Point{Lon: lon, Lat: lat, Value: value})
		}
	}
	values, err := geo.IDW(grid, points, power, radius)
	if err != nil {
		throwGeo(vm, err)
	}
	return geoValue(vm, fieldValue(values))
}

// Contours are the isolines of a field of a grid as GeoJSON (a MultiLineString with its level for each level):
// geo.Contours(grid, values, levels).
func (g *Geo) Contours(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	grid, err := readGrid(geoArgument(call, vm, 0))
	if err != nil {
		throwGeo(vm, err)
	}
	values, err := readField(geoArgument(call, vm, 1), grid.Cells(), "geo.Contours")
	if err != nil {
		throwGeo(vm, err)
	}
	var levels []float64
	raw, _ := geoArgument(call, vm, 2).([]any)
	for _, x := range raw {
		if l, ok := number(x); ok {
			levels = append(levels, l)
		}
	}
	if len(levels) == 0 || len(levels) != len(raw) {
		throwGeo(vm, errors.New("geo.Contours needs the levels, a list of numbers"))
	}
	lines, err := geo.Contours(grid, values, levels)
	if err != nil {
		throwGeo(vm, err)
	}
	features := []any{}
	for k, segments := range lines {
		if len(segments) == 0 {
			continue
		}
		features = append(features, map[string]any{"type": "Feature", "properties": map[string]any{"level": levels[k]},
			"geometry": map[string]any{"type": "MultiLineString", "coordinates": segments}})
	}
	return geoValue(vm, map[string]any{"type": "FeatureCollection", "features": features})
}

// ToUTM gives a point in its UTM zone (of WGS84): {x, y, zone, south, crs}.
func (g *Geo) ToUTM(lon, lat float64) map[string]any {
	zone, south := geo.UTMZone(lon), lat < 0
	x, y := geo.ToUTM(lon, lat, zone, south)
	return map[string]any{"x": x, "y": y, "zone": zone, "south": south, "crs": geo.UTMCRS(lon, lat)}
}

// FromUTM gives a point of a UTM zone (crs: EPSG:326zz, EPSG:327zz or EPSG:258zz) in longitude and latitude: {lon, lat}.
func (g *Geo) FromUTM(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	x, okX := number(geoArgument(call, vm, 0))
	y, okY := number(geoArgument(call, vm, 1))
	crs, _ := geoArgument(call, vm, 2).(string)
	grid := geo.Grid{CRS: crs, Origin: [2]float64{x, y}, Dx: 1, Dy: 1, Nx: 1, Ny: 1}
	if !okX || !okY || grid.Validate() != nil || crs == geo.LonLat {
		throwGeo(vm, errors.New("geo.FromUTM needs x, y and the CRS of a UTM zone (EPSG:326zz, EPSG:327zz, EPSG:258zz)"))
	}
	lon, lat := grid.ToLonLat(x, y)
	return geoValue(vm, map[string]any{"lon": lon, "lat": lat})
}

// SaveToSlide saves a geo set in a slide, where its Map panels show it: geo.SaveToSlide(set, {slide}) gives {saved,
// version, reason?} ("unchanged": that version is there; "too soon": a slide takes about one save a minute, in bursts of
// 10). A set replaces the one of the same name.
func (g *Geo) SaveToSlide(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	s, err := readSet(geoArgument(call, vm, 0))
	if err != nil {
		throwGeo(vm, err)
	}
	o, err := options(geoArgument(call, vm, 1), "geo.SaveToSlide", "slide")
	if err != nil {
		throwGeo(vm, err)
	}
	slide, _ := o["slide"].(string)
	ctx, cancel := g.context()
	defer cancel()
	version, reason, err := g.save(ctx, s, slide)
	if err != nil {
		throwGeo(vm, err)
	}
	out := map[string]any{"saved": reason == "", "version": version}
	if reason != "" {
		out["reason"] = reason
	}
	return geoValue(vm, out)
}

// RemoveFromSlide removes a geo set of a slide: geo.RemoveFromSlide({slide, name}) gives {removed}.
func (g *Geo) RemoveFromSlide(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	o, err := options(geoArgument(call, vm, 0), "geo.RemoveFromSlide", "slide", "name")
	if err != nil {
		throwGeo(vm, err)
	}
	slide, _ := o["slide"].(string)
	name, _ := o["name"].(string)
	if !geoSlide.MatchString(slide) || !geo.SetName.MatchString(name) {
		throwGeo(vm, errors.New(`geo.RemoveFromSlide needs {slide: "<slide id>", name: "<name of the set>"}`))
	}
	ctx, cancel := g.context()
	defer cancel()
	removed, err := g.removeSet(ctx, slide, name)
	if err == nil && removed {
		_ = g.slideState(ctx, slide, name, func(s *slideModelState) bool {
			s.Version, s.Saved = "", 0
			return true
		})
		if err := g.notify(slide, name, ""); err != nil && g.node != nil {
			g.node.HandleWarn("geo.RemoveFromSlide: the set is removed, but the Viewer was not told: " + err.Error())
		}
	}
	if err != nil {
		throwGeo(vm, err)
	}
	return geoValue(vm, map[string]any{"removed": removed})
}

// SaveGeoSet saves a geo set in a slide for a node (the Weather node): as geo.SaveToSlide. A function and not a method,
// which the scripts would see.
func SaveGeoSet(ctx context.Context, node common.Node, fm common.Manager, s *geo.Set, slide string) (version, reason string, err error) {
	return NewGeo(node, fm).save(ctx, s, slide)
}

// save saves a geo set in a slide, at most about once a minute (slideModelInterval, slideModelBurst in a row), and
// tells the open viewers; reason: why it was not saved ("unchanged", "too soon").
func (g *Geo) save(ctx context.Context, s *geo.Set, slide string) (version, reason string, err error) {
	if !geoSlide.MatchString(slide) {
		return "", "", errors.New(`geo.SaveToSlide needs the slide: {slide: "<slide id>"}`)
	}
	if err := s.Validate(); err != nil {
		return "", "", err
	}
	version = s.Version()
	now := time.Now().UnixMilli()
	var claim int64
	if err := g.slideState(ctx, slide, s.Name, func(st *slideModelState) bool {
		reason = ""
		if st.Version == version && now-st.Saved < slideModelInterval.Milliseconds() {
			reason = "unchanged"
			return false
		}
		if st.Next-now > (slideModelBurst-1)*slideModelInterval.Milliseconds() {
			reason = "too soon"
			return false
		}
		claim = max(st.Next, now) + slideModelInterval.Milliseconds()
		st.Next = claim
		return true
	}); err != nil {
		return "", "", err
	}
	if reason != "" {
		return version, reason, nil
	}
	settle := func(change func(*slideModelState)) {
		c, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer cancel()
		if err := g.slideState(c, slide, s.Name, func(st *slideModelState) bool {
			if st.Next != claim {
				return false
			}
			change(st)
			return true
		}); err != nil && g.node != nil {
			g.node.HandleWarn("geo.SaveToSlide: " + err.Error())
		}
	}
	saved, err := g.writeAndPut(ctx, s, slide, version)
	if err != nil {
		settle(func(st *slideModelState) {
			st.Next -= (slideModelInterval - slideModelRetry).Milliseconds()
			st.Version = ""
		})
		return "", "", err
	}
	settle(func(st *slideModelState) { st.Version, st.Saved = version, now })
	if !saved {
		return version, "unchanged", nil
	}
	if err := g.notify(slide, s.Name, version); err != nil && g.node != nil {
		g.node.HandleWarn("geo.SaveToSlide: the set is saved, but the Viewer was not told: " + err.Error())
	}
	return version, "", nil
}

// writeAndPut writes the files of the set in a folder of its own and hands them to the slide.
func (g *Geo) writeAndPut(ctx context.Context, s *geo.Set, slide, version string) (bool, error) {
	dir, err := os.MkdirTemp("", "geoset_")
	if err != nil {
		return false, err
	}
	defer os.RemoveAll(dir)
	m, err := s.Write(dir)
	if err != nil {
		return false, err
	}
	data, err := json.Marshal(m)
	if err != nil {
		return false, err
	}
	if err := os.WriteFile(filepath.Join(dir, geo.ManifestFile), data, 0o600); err != nil {
		return false, err
	}
	return g.putSet(ctx, slide, s.Name, version, dir)
}

func (g *Geo) modifyState(ctx context.Context, slide, name string, change func(*slideModelState) bool) error {
	if g.fm == nil || g.node == nil {
		return errors.New("geo.SaveToSlide is only for the nodes of a digital twin")
	}
	kv := g.fm.GetDigitalTwinKvStore(g.node.GetDigitalTwinId())
	if kv == nil {
		return errors.New("the state of the digital twin is not available")
	}
	key := common.GeoSlideKey(g.node.GetOrgHash(), g.node.GetDigitalTwinUid(), slide, name)
	_, err := kv.Modify(ctx, key, func(current []byte) ([]byte, bool, error) {
		return changeSlideState(current, change)
	})
	return err
}

func (g *Geo) putSlideSet(ctx context.Context, slide, name, version, dir string) (bool, error) {
	return g.fm.SaveSlideGeoSet(ctx, g.node.GetGroupId(), g.node.GetDigitalTwinId(), slide, name, version, dir)
}

func (g *Geo) removeSlideSet(ctx context.Context, slide, name string) (bool, error) {
	if g.fm == nil || g.node == nil {
		return false, errors.New("geo.RemoveFromSlide is only for the nodes of a digital twin")
	}
	return g.fm.RemoveSlideGeoSet(ctx, g.node.GetGroupId(), g.node.GetDigitalTwinId(), slide, name)
}

// notifySet tells the open viewers: {"newGeoSet": {slide, name, version}}, or {..., removed: true}.
func (g *Geo) notifySet(slide, name, version string) error {
	topic := g.fm.GetTopicByTopicRef(g.node.GetAssetId(), g.node.GetDigitalTwinId(), "dtm2sim")
	if topic == nil {
		return errors.New("the digital twin has no topic dtm2sim")
	}
	notice := map[string]any{"slide": slide, "name": name, "version": version}
	if version == "" {
		notice = map[string]any{"slide": slide, "name": name, "removed": true}
	}
	msg, err := json.Marshal(map[string]any{"newGeoSet": notice})
	if err != nil {
		return err
	}
	return g.fm.NatsPublish(utils.TopicToNatsSubject(topic.TopicType, topic.GroupUid, topic.TopicUid), msg)
}
