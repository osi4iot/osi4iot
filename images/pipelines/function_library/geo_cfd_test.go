package function_library

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dop251/goja"

	"pipelines/geo"
)

// the cases of testdata/cfd_pressures: a building of 20 × 10 × 8 m with its corner at (726000, 4367000) of EPSG:25830,
// whose walls and roof have Cp 0.8 from every direction (but a point of its south wall, missing)
func TestGeoCfdPressureLoads(t *testing.T) {
	const key = "0123456789abcdef"
	files, _ := filepath.Glob("testdata/cfd_pressures/case_*.bin")
	base := "org_data/org_1/group_2/digitalTwin_3/cfd_cache/"
	g := NewGeo(geoSlideNode{}, libraryManager{})
	g.list = func(_ context.Context, prefix string) ([]string, error) {
		var keys []string
		if prefix == base {
			keys = append(keys, base+"aaaaaaaaaaaaaaaa/case_000.0.bin")
			prefix += key + "/"
		}
		if prefix == base+key+"/" {
			for _, f := range files {
				keys = append(keys, prefix+filepath.Base(f))
			}
			keys = append(keys, prefix+"geo.json")
		}
		return keys, nil
	}
	g.newest = func(_ context.Context, prefix string) (string, error) {
		if prefix != base {
			t.Errorf("newest under %s", prefix)
		}
		return base + "aaaaaaaaaaaaaaaa/case_000.0.bin", nil // without pressures: the next one has them
	}
	g.readObject = func(_ context.Context, k string) ([]byte, bool, error) {
		if !strings.HasPrefix(k, base+key+"/case_") {
			return []byte("OSI4CFD2"), true, nil
		}
		data, err := os.ReadFile(filepath.Join("testdata/cfd_pressures", filepath.Base(k)))
		return data, err == nil, err
	}
	lon, lat := geo.FromUTM(726000, 4367000, 30, false)
	vm := goja.New()
	_ = vm.Set("geo", g)
	_ = vm.Set("origin", map[string]any{"lon": lon, "lat": lat})
	v, err := vm.RunString(`
const model = {problem: "structural",
  mesh: {box: {lx: 20, ly: 10, lz: 8, cell: 2, faces: ["top", "front", "back", "left", "right"]}},
  materials: {c: {E: 3e10, nu: 0.2}}, sections: {s: {t: 0.2}},
  properties: [{elements: "all", material: "c", section: "s"}],
  supports: [{nodes: {z: 0}, fix: "fixed"}]};
const r = geo.CfdPressureLoads(model, {speed: 10, direction: 250, origin});
[r.key, r.buildings[0], r.faces, r.loaded, r.q, r.minPressure, r.maxPressure, Math.round(r.force[2]), r.loads[0].p, r.warnings.length].join("|")`)
	if err != nil {
		t.Fatal(err)
	}
	if got := v.String(); got != key+"|Nave|340|340|62.5|50|50|-10000|-50|0" {
		t.Fatalf("got %s", got)
	}
	for _, script := range []string{
		`geo.CfdPressureLoads(model, {speed: 10, origin})`,
		`geo.CfdPressureLoads(model, {speed: 10, direction: 0, origin: {lon: 1, lat: 39}})`,
		`geo.CfdPressureLoads(model, {speed: 10, direction: 0, origin, key: "nope"})`,
		`geo.CfdPressureLoads(model, {speed: 10, direction: 0, origin, key: "fedcba9876543210"})`,
		`geo.CfdPressureLoads(model, {speed: 10, direction: 0, origin, colour: 1})`,
	} {
		if _, err := vm.RunString(script); err == nil {
			t.Errorf("%s: no error", script)
		}
	}
}
