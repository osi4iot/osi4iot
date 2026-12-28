package function_library

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dop251/goja"

	"pipelines/geo"
)

// fakeGeo saves in memory, and keeps what it was given.
type fakeGeo struct {
	state    map[string]*slideModelState
	saved    []string
	manifest geo.Manifest
	files    []string
	notices  []string
}

func newFakeGeo(t *testing.T) (*Geo, *fakeGeo) {
	g := NewGeo(libraryNode{}, libraryManager{})
	f := &fakeGeo{state: map[string]*slideModelState{}}
	g.slideState = func(_ context.Context, slide, name string, change func(*slideModelState) bool) error {
		key := slide + "/" + name
		if f.state[key] == nil {
			f.state[key] = &slideModelState{}
		}
		copy := *f.state[key]
		if change(&copy) {
			*f.state[key] = copy
		}
		return nil
	}
	g.putSet = func(_ context.Context, slide, name, version, dir string) (bool, error) {
		f.saved = append(f.saved, slide+"/"+name+"@"+version)
		data, err := os.ReadFile(filepath.Join(dir, geo.ManifestFile))
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(data, &f.manifest); err != nil {
			t.Fatal(err)
		}
		entries, _ := os.ReadDir(filepath.Join(dir, f.manifest.Path))
		f.files = nil
		for _, e := range entries {
			f.files = append(f.files, e.Name())
		}
		return true, nil
	}
	g.removeSet = func(_ context.Context, slide, name string) (bool, error) { return true, nil }
	g.notify = func(slide, name, version string) error {
		f.notices = append(f.notices, slide+"/"+name+"@"+version)
		return nil
	}
	return g, f
}

const geoScript = `
const grid = geo.Around({lon: -0.376, lat: 39.47, radiusKm: 2, nx: 4, ny: 3});
const cells = geo.Cells(grid);
const stations = [{lon: -0.39, lat: 39.46, value: 10}, {lon: -0.36, lat: 39.48, value: 20}];
const t2m = geo.Interpolate(stations, {grid});
const wind = {u: [cells.map(() => 3), cells.map(() => 0)], v: [cells.map(() => 0), cells.map(() => -4)]};
const set = {name: "forecast", source: "test", attribution: "Test", grid, times: ["2026-12-22T06:00:00Z", "2026-12-22T07:00:00Z"],
  variables: [{name: "t2m", units: "°C"}, {name: "wind", units: "m/s", kind: "vector"}],
  values: {t2m: [t2m, t2m.map((v) => v + 1)], wind}};
const sample = geo.Sample(set, {lon: -0.376, lat: 39.47, time: "2026-12-22T07:10:00Z"});
const outside = geo.Sample(set, {lon: 2, lat: 41});
const lines = geo.Contours(grid, t2m, [15]);
const utm = geo.ToUTM(-0.376, 39.47);
const back = geo.FromUTM(utm.x, utm.y, utm.crs);
const first = geo.SaveToSlide(set, {slide: "site"});
const again = geo.SaveToSlide(set, {slide: "site"});
[cells.length, grid.bounds.length, Math.round(sample.values.t2m * 10) / 10 > 10, sample.time, sample.values.wind.speed,
 sample.values.wind.direction, outside, lines.features.length, utm.crs, Math.abs(back.lon + 0.376) < 1e-9,
 first.saved, again.saved, again.reason].join("|")`

func TestGeoScript(t *testing.T) {
	g, f := newFakeGeo(t)
	vm := goja.New()
	_ = vm.Set("geo", g)
	v, err := vm.RunString(geoScript)
	if err != nil {
		t.Fatal(err)
	}
	want := "12|4|true|2026-12-22T07:00:00Z|4|0||1|EPSG:32630|true|true|false|unchanged"
	if got := v.String(); got != want {
		t.Errorf("%s\nwant %s", got, want)
	}
	if len(f.saved) != 1 || len(f.notices) != 1 || !strings.HasPrefix(f.saved[0], "site/forecast@") {
		t.Errorf("saved %v, told %v", f.saved, f.notices)
	}
	m := f.manifest
	if m.Format != geo.Format || m.Name != "forecast" || len(m.Times) != 2 || len(m.Variables) != 2 || m.Variables[1].Components[1] != "v" ||
		len(f.files) != 1 || f.files[0] != m.Files[0].Name || m.Ranges["wind.v"] != [2]float64{-4, 0} {
		t.Errorf("%+v %v", m, f.files)
	}
	for _, bad := range []string{
		`geo.SaveToSlide({name: "x"}, {slide: "site"})`,
		`geo.SaveToSlide({name: "bad name", grid: geo.Around({lon: 0, lat: 0, radiusKm: 1, nx: 1}), times: ["2026-12-22T06:00:00Z"], variables: [{name: "a"}], values: {a: [[1]]}}, {slide: "site"})`,
		`geo.SaveToSlide({name: "x", grid: geo.Around({lon: 0, lat: 0, radiusKm: 1, nx: 2}), times: ["2026-12-22T06:00:00Z"], variables: [{name: "a"}], values: {a: [[1]]}}, {slide: "site"})`,
		`geo.SaveToSlide({name: "x", grid: geo.Around({lon: 0, lat: 0, radiusKm: 1, nx: 1}), times: ["2026-12-22T06:00:00Z"], variables: [{name: "a"}], values: {a: [[1]]}}, {slide: "a:b"})`,
		`geo.Grid({crs: "EPSG:3857", origin: [0, 0], dx: 1, dy: 1, nx: 1, ny: 1})`,
		`geo.Interpolate([], {grid: geo.Around({lon: 0, lat: 0, radiusKm: 1, nx: 2})})`,
		`geo.FromUTM(1, 2, "EPSG:4326")`,
	} {
		v, err := vm.RunString(`try { ` + bad + `; "no error" } catch (e) { e.name }`)
		if err != nil || v.String() != "GeoError" {
			t.Errorf("%s: %v %v", bad, v, err)
		}
	}
	v, err = vm.RunString(`geo.RemoveFromSlide({slide: "site", name: "forecast"}).removed`)
	if err != nil || !v.ToBoolean() || f.notices[len(f.notices)-1] != "site/forecast@" {
		t.Errorf("remove: %v %v %v", v, err, f.notices)
	}
}

// geoSlideNode is a node of the digital twin 3 of the group 2 of the organization 1
type geoSlideNode struct{ libraryNode }

func (geoSlideNode) GetOrgId() string         { return "1" }
func (geoSlideNode) GetGroupId() string       { return "2" }
func (geoSlideNode) GetDigitalTwinId() string { return "3" }
func (geoSlideNode) GetAssetId() string       { return "4" }

func TestGeoReadFromSlide(t *testing.T) {
	dir := t.TempDir()
	g := NewGeo(geoSlideNode{}, libraryManager{})
	grid, err := geo.Around(-0.376, 39.47, 3000, 6, 5)
	if err != nil {
		t.Fatal(err)
	}
	set := &geo.Set{Name: "forecast", Source: "test", Grid: grid, Values: map[string][][]float32{},
		Variables: []geo.Variable{{Name: "t2m", Units: "°C", Kind: geo.Scalar}, {Name: "wind", Units: "m/s", Kind: geo.Vector, Components: []string{"u", "v"}}}}
	for k := range 3 {
		set.Times = append(set.Times, time.Date(2026, 12, 22, 6+k, 0, 0, 0, time.UTC))
		t2m, u, v := make([]float32, grid.Cells()), make([]float32, grid.Cells()), make([]float32, grid.Cells())
		for c := range t2m {
			t2m[c], u[c], v[c] = float32(10+k), float32(k), -1
		}
		set.Values["t2m"] = append(set.Values["t2m"], t2m)
		set.Values["wind.u"] = append(set.Values["wind.u"], u)
		set.Values["wind.v"] = append(set.Values["wind.v"], v)
	}
	base := filepath.Join(dir, "org_data/org_1/group_2/digitalTwin_3/slides/site/geo", set.Name)
	m, err := set.Write(base)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(m)
	if err := os.WriteFile(filepath.Join(base, geo.ManifestFile), data, 0o644); err != nil {
		t.Fatal(err)
	}
	g.readObject = func(_ context.Context, key string) ([]byte, bool, error) {
		data, err := os.ReadFile(filepath.Join(dir, key))
		if os.IsNotExist(err) {
			return nil, false, nil
		}
		return data, err == nil, err
	}
	vm := goja.New()
	_ = vm.Set("geo", g)
	v, err := vm.RunString(`
const all = geo.ReadFromSlide({slide: "site", set: "forecast", lon: -0.376, lat: 39.47});
const one = geo.ReadFromSlide({slide: "site", set: "forecast", lon: -0.376, lat: 39.47, variables: ["wind"], time: "2026-12-22T07:20:00Z"});
const out = geo.ReadFromSlide({slide: "site", set: "forecast", lon: 5, lat: 39.47});
const q = geo.WindPressure({speed: 20});
const high = geo.WindPressure({speed: 20, height: 30, z0: 0.05});
[all.times.length, all.values.t2m.length, all.values.wind.speed[2], one.times[0], one.values.wind.direction[0],
 Object.keys(one.values).length, out, q.q, high.speed > 20].join("|")`)
	if err != nil {
		t.Fatal(err)
	}
	// the wind of the time 2 is u = 2, v = −1; at 07:00, u = 1, v = −1: from the north-west (315°)
	if got := v.String(); got != "3|3|2.2361|2026-12-22T07:00:00Z|315|1||250|true" {
		t.Fatalf("got %s", got)
	}
	for _, script := range []string{
		`geo.ReadFromSlide({slide: "site", set: "none", lon: 0, lat: 0})`,
		`geo.ReadFromSlide({slide: "site", set: "forecast", lon: 0})`,
		`geo.ReadFromSlide({slide: "site", set: "forecast", lon: -0.376, lat: 39.47, variables: ["snow"]})`,
		`geo.WindPressure({speed: -1})`,
	} {
		if _, err := vm.RunString(script); err == nil {
			t.Errorf("%s: no error", script)
		}
	}
}
