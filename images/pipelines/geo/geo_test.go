package geo

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/apache/arrow/go/v14/arrow/memory"
	"github.com/apache/arrow/go/v14/parquet/file"
	"github.com/apache/arrow/go/v14/parquet/pqarrow"
)

func TestUTM(t *testing.T) {
	// on the central meridian of zone 30, at the equator and at 40°: the meridian arc times k0
	if x, y := ToUTM(-3, 0, 30, false); math.Abs(x-500000) > 1e-6 || math.Abs(y) > 1e-6 {
		t.Errorf("equator: %f %f", x, y)
	}
	if _, y := ToUTM(-3, 40, 30, false); math.Abs(y-0.9996*4429529.030) > 0.01 {
		t.Errorf("40°: %f", y)
	}
	for _, p := range [][2]float64{{-0.376, 39.47}, {-3.7038, 40.4168}, {2.17, 41.38}, {-70.6, -33.45}, {139.7, 35.7}} {
		zone, south := UTMZone(p[0]), p[1] < 0
		x, y := ToUTM(p[0], p[1], zone, south)
		lon, lat := FromUTM(x, y, zone, south)
		if math.Abs(lon-p[0]) > 1e-9 || math.Abs(lat-p[1]) > 1e-9 {
			t.Errorf("%v: back %f %f", p, lon, lat)
		}
	}
	// Puerta del Sol, Madrid, 30N (ETRS89: 440 291, 4 474 254, within a metre)
	if x, y := ToUTM(-3.7037902, 40.4167754, 30, false); math.Abs(x-440291) > 2 || math.Abs(y-4474254) > 2 {
		t.Errorf("Madrid: %f %f", x, y)
	}
}

func TestGrid(t *testing.T) {
	g, err := Around(-0.376, 39.47, 5000, 10, 8)
	if err != nil {
		t.Fatal(err)
	}
	b := g.Bounds()
	// 10 km a side
	if w := metres(b[0], 39.47, b[2], 39.47); math.Abs(w-10000) > 20 {
		t.Errorf("width %f", w)
	}
	if h := metres(-0.376, b[1], -0.376, b[3]); math.Abs(h-10000) > 20 {
		t.Errorf("height %f", h)
	}
	fi, fj, inside := g.Index(-0.376, 39.47)
	if !inside || math.Abs(fi-4.5) > 1e-9 || math.Abs(fj-3.5) > 1e-9 {
		t.Errorf("centre at %f %f", fi, fj)
	}
	if _, _, inside := g.Index(-0.5, 39.47); inside {
		t.Error("a point outside is inside")
	}
	u := Grid{CRS: "EPSG:25830", Origin: [2]float64{725000, 4372000}, Dx: 100, Dy: 100, Nx: 50, Ny: 40}
	if err := u.Validate(); err != nil {
		t.Fatal(err)
	}
	lon, lat := u.ToLonLat(u.Center(10, 10))
	if fi, fj, _ := u.Index(lon, lat); math.Abs(fi-10) > 1e-6 || math.Abs(fj-10) > 1e-6 {
		t.Errorf("UTM cell back at %f %f", fi, fj)
	}
	for _, bad := range []Grid{
		{CRS: "EPSG:3857", Dx: 1, Dy: 1, Nx: 1, Ny: 1},
		{CRS: LonLat, Dx: 0, Dy: 1, Nx: 1, Ny: 1},
		{CRS: LonLat, Dx: 1, Dy: 1, Nx: 2000, Ny: 2000},
		{CRS: LonLat, Origin: [2]float64{179.9, 0}, Dx: 1, Dy: 1, Nx: 2, Ny: 1},
	} {
		if bad.Validate() == nil {
			t.Errorf("%+v is valid", bad)
		}
	}
	// a plane: bilinear is exact
	values := make([]float32, g.Cells())
	for j := range g.Ny {
		for i := range g.Nx {
			values[j*g.Nx+i] = float32(2*i + 3*j)
		}
	}
	if v := g.Bilinear(values, 2.25, 4.5); math.Abs(v-(4.5+13.5)) > 1e-6 {
		t.Errorf("bilinear %f", v)
	}
}

func sampleSet(t *testing.T) *Set {
	t.Helper()
	g, err := Around(-0.376, 39.47, 3000, 6, 5)
	if err != nil {
		t.Fatal(err)
	}
	s := &Set{Name: "forecast", Source: "test", Attribution: "Test", Grid: g, Values: map[string][][]float32{},
		Variables: []Variable{{Name: "t2m", Units: "°C", Kind: Scalar}, {Name: "wind", Units: "m/s", Kind: Vector, Components: []string{"u", "v"}}}}
	start := time.Date(2026, 12, 22, 6, 0, 0, 0, time.UTC)
	for k := range 3 {
		s.Times = append(s.Times, start.Add(time.Duration(k)*time.Hour))
		t2m, u, v := make([]float32, g.Cells()), make([]float32, g.Cells()), make([]float32, g.Cells())
		for c := range t2m {
			t2m[c], u[c], v[c] = float32(10+k+c%g.Nx), float32(k), -1
		}
		t2m[7] = float32(math.NaN())
		s.Values["t2m"] = append(s.Values["t2m"], t2m)
		s.Values["wind.u"] = append(s.Values["wind.u"], u)
		s.Values["wind.v"] = append(s.Values["wind.v"], v)
	}
	return s
}

func TestWriteSet(t *testing.T) {
	s := sampleSet(t)
	dir := t.TempDir()
	m, err := s.Write(dir)
	if err != nil {
		t.Fatal(err)
	}
	if m.Path != "set_"+s.Version() || len(m.Files) != 1 || m.Files[0].Name != "steps_0000-0002.parquet" || !IsSetFile(m.Files[0].Name) {
		t.Fatalf("%+v", m)
	}
	if r := m.Ranges["t2m"]; r != [2]float64{10, 17} {
		t.Errorf("range %v", r)
	}
	f, err := os.Open(filepath.Join(dir, m.Path, m.Files[0].Name))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	pf, err := file.NewParquetReader(f)
	if err != nil {
		t.Fatal(err)
	}
	// a row group a time
	if pf.NumRowGroups() != 3 || pf.NumRows() != int64(3*s.Grid.Cells()) {
		t.Fatalf("%d row groups, %d rows", pf.NumRowGroups(), pf.NumRows())
	}
	r, err := pqarrow.NewFileReader(pf, pqarrow.ArrowReadProperties{}, memory.DefaultAllocator)
	if err != nil {
		t.Fatal(err)
	}
	table, err := r.ReadRowGroups(context.Background(), []int{0}, []int{0})
	if err != nil {
		t.Fatal(err)
	}
	defer table.Release()
	col := table.Column(0).Data().Chunk(0)
	if table.Column(0).Name() != "t2m" || !col.IsNull(7) || col.NullN() != 1 {
		t.Errorf("%s: nulls %d", table.Column(0).Name(), col.NullN())
	}
	// the same set, the same version; another value, another
	again := sampleSet(t)
	if again.Version() != s.Version() {
		t.Error("the version changes")
	}
	again.Values["wind.v"][2][0] = 0
	if again.Version() == s.Version() {
		t.Error("the version does not change")
	}
	if got, ok := s.Sample(-0.376, 39.47, 1); !ok || math.Abs(got["wind.u"]-1) > 1e-9 || math.Abs(got["t2m"]-(11+2.5)) > 1e-6 {
		t.Errorf("sample %v", got)
	}
	bad := sampleSet(t)
	bad.Values["t2m"] = bad.Values["t2m"][:2]
	if bad.Validate() == nil {
		t.Error("missing values are valid")
	}
	bad = sampleSet(t)
	bad.Times[2] = bad.Times[1]
	if bad.Validate() == nil {
		t.Error("repeated times are valid")
	}
}

func TestIDWAndContours(t *testing.T) {
	g, _ := Around(0, 40, 1000, 21, 21)
	values, err := IDW(g, []Point{{Lon: 0, Lat: 40, Value: 10}, {Lon: 0.01, Lat: 40, Value: 20}}, 2, 0)
	if err != nil {
		t.Fatal(err)
	}
	if v := values[10*21+10]; v != 10 {
		t.Errorf("on the point: %f", v)
	}
	if v := values[0]; v <= 10 || v >= 20 {
		t.Errorf("between: %f", v)
	}
	far, _ := IDW(g, []Point{{Lon: 0, Lat: 40, Value: 10}}, 2, 500)
	if !math.IsNaN(float64(far[0])) || far[10*21+10] != 10 {
		t.Errorf("radius: %f %f", far[0], far[10*21+10])
	}
	// a cone: the isoline of 5 is a closed ring round the centre, at about 5 cells
	cone := make([]float32, g.Cells())
	for j := range 21 {
		for i := range 21 {
			cone[j*21+i] = float32(math.Hypot(float64(i-10), float64(j-10)))
		}
	}
	lines, err := Contours(g, cone, []float64{5})
	if err != nil {
		t.Fatal(err)
	}
	if n := len(lines[0]); n < 20 {
		t.Fatalf("%d segments", n)
	}
	for _, seg := range lines[0] {
		for _, p := range seg {
			fi, fj, _ := g.Index(p[0], p[1])
			if r := math.Hypot(fi-10, fj-10); r < 4.6 || r > 5.1 {
				t.Errorf("a point of the ring at %f", r)
			}
		}
	}
}

func TestReadWritten(t *testing.T) {
	g := Grid{CRS: "EPSG:25830", Origin: [2]float64{725005, 4372005}, Dx: 10, Dy: 10, Nx: 3, Ny: 2}
	t0 := time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)
	nan := float32(math.NaN())
	s := &Set{Name: "terrain", Grid: g, Times: []time.Time{t0, t0.Add(time.Hour)},
		Variables: []Variable{{Name: "elevation", Units: "m", Kind: Scalar}},
		Values:    map[string][][]float32{"elevation": {{1, 2, 3, 4, nan, 6}, {7, 8, 9, 10, 11, 12}}}}
	dir := t.TempDir()
	m, err := s.Write(dir)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(m)
	read, err := ReadManifest(data)
	if err != nil {
		t.Fatal(err)
	}
	f, _ := read.FileOf(1)
	bytes, err := os.ReadFile(filepath.Join(dir, read.Path, f.Name))
	if err != nil {
		t.Fatal(err)
	}
	for k, want := range [][]float32{{1, 2, 3, 4, nan, 6}, {7, 8, 9, 10, 11, 12}} {
		got, err := read.ReadColumn(context.Background(), bytes, "elevation", k)
		if err != nil {
			t.Fatal(err)
		}
		for i := range want {
			if got[i] != want[i] && !(math.IsNaN(float64(got[i])) && math.IsNaN(float64(want[i]))) {
				t.Fatalf("time %d: %v", k, got)
			}
		}
	}
	if _, err := read.ReadColumn(context.Background(), bytes, "wind", 0); err == nil {
		t.Fatal("a column that is not there")
	}
	if _, err := ReadManifest([]byte(`{"format":"other"}`)); err == nil {
		t.Fatal("not a geo set")
	}
}
