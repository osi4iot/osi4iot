package geotiff

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"pipelines/geo"
)

// a TIFF to test: width × height values of a function, in tiles (tile > 0) or strips of rows, compressed with Deflate
// or not, with a predictor, as float32 or int16; with the overview of half its size when overview
type testTIFF struct {
	order        binary.ByteOrder
	w, h         int
	tile         int
	rows         int
	deflate      bool
	predictor    int
	int16        bool
	value        func(x, y int) float64
	scale, tie   [3]float64
	crs          uint16
	pixelPoint   bool
	noData       string
	withOverview bool
}

func (t testTIFF) bytesPer() int {
	if t.int16 {
		return 2
	}
	return 4
}

// the chunks of an image of w × h whose values are value(x*f, y*f)
func (t testTIFF) chunks(w, h, f int) [][]byte {
	tw, th := w, t.rows
	if t.tile > 0 {
		tw, th = t.tile, t.tile
	}
	var out [][]byte
	across, down := (w+tw-1)/tw, (h+th-1)/th
	bp := t.bytesPer()
	for ty := range down {
		for tx := range across {
			rows := th
			if t.tile == 0 {
				rows = min(th, h-ty*th)
			}
			raw := make([]byte, tw*rows*bp)
			for r := range rows {
				for c := range tw {
					x, y := tx*tw+c, ty*th+r
					v := 0.0
					if x < w && y < h {
						v = t.value(x*f, y*f)
					}
					at := (r*tw + c) * bp
					if t.int16 {
						t.order.PutUint16(raw[at:], uint16(int16(v)))
					} else {
						t.order.PutUint32(raw[at:], math.Float32bits(float32(v)))
					}
				}
			}
			switch t.predictor {
			case 2:
				for r := range rows {
					row := raw[r*tw*bp : (r+1)*tw*bp]
					for c := tw - 1; c > 0; c-- {
						a, b := row[c*bp:], row[(c-1)*bp:]
						if bp == 2 {
							t.order.PutUint16(a, t.order.Uint16(a)-t.order.Uint16(b))
						} else {
							t.order.PutUint32(a, t.order.Uint32(a)-t.order.Uint32(b))
						}
					}
				}
			case 3:
				for r := range rows {
					row := raw[r*tw*bp : (r+1)*tw*bp]
					planes := make([]byte, len(row))
					for s := range tw {
						be := make([]byte, bp)
						binary.BigEndian.PutUint32(be, t.order.Uint32(row[s*bp:]))
						for b := range bp {
							planes[b*tw+s] = be[b]
						}
					}
					for i := len(planes) - 1; i > 0; i-- {
						planes[i] -= planes[i-1]
					}
					copy(row, planes)
				}
			}
			if t.deflate {
				var buf bytes.Buffer
				z := zlib.NewWriter(&buf)
				_, _ = z.Write(raw)
				_ = z.Close()
				raw = buf.Bytes()
			}
			out = append(out, raw)
		}
	}
	return out
}

type entry struct {
	tag, typ uint16
	values   []uint64
	floats   []float64
	text     string
}

func (t testTIFF) bytes() []byte {
	var buf bytes.Buffer
	o := t.order
	put16 := func(v uint16) { _ = binary.Write(&buf, o, v) }
	put32 := func(v uint32) { _ = binary.Write(&buf, o, v) }
	if o == binary.LittleEndian {
		buf.WriteString("II")
	} else {
		buf.WriteString("MM")
	}
	put16(42)
	put32(0)
	type image struct {
		w, h, f int
	}
	images := []image{{t.w, t.h, 1}}
	if t.withOverview {
		images = append(images, image{t.w / 2, t.h / 2, 2})
	}
	var ifdAt []int
	var link []int
	for k, img := range images {
		chunks := t.chunks(img.w, img.h, img.f)
		var offsets, counts []uint64
		for _, c := range chunks {
			offsets = append(offsets, uint64(buf.Len()))
			counts = append(counts, uint64(len(c)))
			buf.Write(c)
		}
		comp, bits, format := uint64(1), uint64(32), uint64(3)
		if t.deflate {
			comp = 8
		}
		if t.int16 {
			bits, format = 16, 2
		}
		pred := uint64(max(1, t.predictor))
		entries := []entry{{tag: 256, typ: 4, values: []uint64{uint64(img.w)}}, {tag: 257, typ: 4, values: []uint64{uint64(img.h)}},
			{tag: 258, typ: 3, values: []uint64{bits}}, {tag: 259, typ: 3, values: []uint64{comp}}, {tag: 277, typ: 3, values: []uint64{1}},
			{tag: 317, typ: 3, values: []uint64{pred}}, {tag: 339, typ: 3, values: []uint64{format}}}
		if t.tile > 0 {
			entries = append(entries, entry{tag: 322, typ: 3, values: []uint64{uint64(t.tile)}}, entry{tag: 323, typ: 3, values: []uint64{uint64(t.tile)}},
				entry{tag: 324, typ: 4, values: offsets}, entry{tag: 325, typ: 4, values: counts})
		} else {
			entries = append(entries, entry{tag: 273, typ: 4, values: offsets}, entry{tag: 278, typ: 3, values: []uint64{uint64(t.rows)}},
				entry{tag: 279, typ: 4, values: counts})
		}
		if k == 0 {
			raster := uint64(1)
			if t.pixelPoint {
				raster = 2
			}
			model := uint64(2)
			key := uint64(2048)
			if t.crs != 4326 {
				model, key = 1, 3072
			}
			entries = append(entries, entry{tag: 33550, typ: 12, floats: t.scale[:]}, entry{tag: 33922, typ: 12, floats: []float64{0, 0, 0, t.tie[0], t.tie[1], 0}},
				entry{tag: 34735, typ: 3, values: []uint64{1, 1, 0, 3, 1024, 0, 1, model, 1025, 0, 1, raster, key, 0, 1, uint64(t.crs)}})
			if t.noData != "" {
				entries = append(entries, entry{tag: 42113, typ: 2, text: t.noData + "\x00"})
			}
		}
		// sorted by tag
		for i := range entries {
			for j := i + 1; j < len(entries); j++ {
				if entries[j].tag < entries[i].tag {
					entries[i], entries[j] = entries[j], entries[i]
				}
			}
		}
		// the values that do not fit, before the IFD
		type out struct {
			e    entry
			data []byte
		}
		var outs []out
		for _, e := range entries {
			var d bytes.Buffer
			switch e.typ {
			case 2:
				d.WriteString(e.text)
			case 3:
				for _, v := range e.values {
					_ = binary.Write(&d, o, uint16(v))
				}
			case 4:
				for _, v := range e.values {
					_ = binary.Write(&d, o, uint32(v))
				}
			case 12:
				for _, v := range e.floats {
					_ = binary.Write(&d, o, v)
				}
			}
			outs = append(outs, out{e, d.Bytes()})
		}
		where := make([]uint32, len(outs))
		for i, x := range outs {
			if len(x.data) > 4 {
				where[i] = uint32(buf.Len())
				buf.Write(x.data)
				if buf.Len()%2 == 1 {
					buf.WriteByte(0)
				}
			}
		}
		ifdAt = append(ifdAt, buf.Len())
		put16(uint16(len(outs)))
		for i, x := range outs {
			put16(x.e.tag)
			put16(x.e.typ)
			n := len(x.e.values) + len(x.e.floats)
			if x.e.typ == 2 {
				n = len(x.e.text)
			}
			put32(uint32(n))
			if len(x.data) > 4 {
				put32(where[i])
			} else {
				pad := make([]byte, 4)
				copy(pad, x.data)
				buf.Write(pad)
			}
		}
		link = append(link, buf.Len())
		put32(0)
	}
	b := buf.Bytes()
	o.PutUint32(b[4:], uint32(ifdAt[0]))
	for k := 0; k+1 < len(ifdAt); k++ {
		o.PutUint32(b[link[k]:], uint32(ifdAt[k+1]))
	}
	return b
}

func TestReadLayouts(t *testing.T) {
	value := func(x, y int) float64 { return float64(100 + x - 2*y) }
	for _, c := range []testTIFF{
		{order: binary.LittleEndian, w: 37, h: 23, rows: 5},
		{order: binary.BigEndian, w: 37, h: 23, rows: 4, deflate: true, predictor: 3},
		{order: binary.LittleEndian, w: 37, h: 23, tile: 16, deflate: true, predictor: 3},
		{order: binary.BigEndian, w: 37, h: 23, tile: 16, predictor: 3},
		{order: binary.LittleEndian, w: 37, h: 23, tile: 16, deflate: true, predictor: 2, int16: true},
		{order: binary.BigEndian, w: 37, h: 23, rows: 3, predictor: 2, int16: true},
	} {
		c.value, c.crs, c.scale, c.tie = value, 4326, [3]float64{0.01, 0.01, 0}, [3]float64{-1, 40, 0}
		f, err := Open(bytes.NewReader(c.bytes()))
		if err != nil {
			t.Fatalf("%+v: %v", c, err)
		}
		win, err := f.Window(0, 30, 18, 10, 8)
		if err != nil {
			t.Fatal(err)
		}
		for y := range 8 {
			for x := range 10 {
				v := win[y*10+x]
				if 30+x >= 37 || 18+y >= 23 {
					if !math.IsNaN(float64(v)) {
						t.Errorf("%+v: outside (%d, %d) = %v", c, x, y, v)
					}
					continue
				}
				if float64(v) != value(30+x, 18+y) {
					t.Fatalf("%+v: (%d, %d) = %v, not %v", c, 30+x, 18+y, v, value(30+x, 18+y))
				}
			}
		}
		if b := f.Bounds(); math.Abs(b[0]+1) > 1e-9 || math.Abs(b[3]-40) > 1e-9 || math.Abs(b[2]-(-1+0.37)) > 1e-9 {
			t.Error(b)
		}
	}
}

func TestResampleUTMAndNoData(t *testing.T) {
	// a UTM 30N terrain of 5 m from (725000, 4373000), 200 × 200, a plane; with a hole of no data
	c := testTIFF{order: binary.LittleEndian, w: 200, h: 200, tile: 64, deflate: true, predictor: 2, int16: true, crs: 25830,
		scale: [3]float64{5, 5, 0}, tie: [3]float64{725000, 4373000, 0}, noData: "-32767", withOverview: true}
	c.value = func(x, y int) float64 {
		if x >= 100 && x < 104 && y >= 100 && y < 104 {
			return -32767
		}
		return float64(x + y)
	}
	f, err := Open(bytes.NewReader(c.bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if len(f.Images) != 2 || f.Geo.CRS != "EPSG:25830" {
		t.Fatal(len(f.Images), f.Geo)
	}
	// a grid of the same zone, cells of 10 m centred on pixel corners: a plane is exact (between pixel centres)
	grid := geo.Grid{CRS: "EPSG:25830", Origin: [2]float64{725100, 4372100}, Dx: 10, Dy: 10, Nx: 30, Ny: 30}
	values, err := f.Resample(grid)
	if err != nil {
		t.Fatal(err)
	}
	// pixel of x 725100 → column 20 (its left edge); y 4372100 → row 180 (its bottom edge... of the row 179)
	want := func(i, j int) float64 {
		px := (725100+10*float64(i)-725000)/5 - 0.5
		py := (4373000-(4372100+10*float64(j)))/5 - 0.5
		return px + py
	}
	for _, ij := range [][2]int{{0, 0}, {5, 7}, {29, 29}} {
		got := float64(values[ij[1]*30+ij[0]])
		if math.Abs(got-want(ij[0], ij[1])) > 1.01 {
			t.Errorf("cell %v: %v, not %v", ij, got, want(ij[0], ij[1]))
		}
	}
	// the hole: a value of a neighbour, not -32767
	hole := geo.Grid{CRS: "EPSG:25830", Origin: [2]float64{725000 + 5*102, 4373000 - 5*102}, Dx: 5, Dy: 5, Nx: 1, Ny: 1}
	v, err := f.Resample(hole)
	if err != nil || !math.IsNaN(float64(v[0])) {
		t.Errorf("the hole: %v %v", v, err)
	}
	// outside: NaN; a grid in longitude and latitude around the place reads it too
	out := geo.Grid{CRS: geo.LonLat, Origin: [2]float64{10, 50}, Dx: 0.001, Dy: 0.001, Nx: 2, Ny: 2}
	if v, _ := f.Resample(out); !math.IsNaN(float64(v[0])) {
		t.Error("outside", v)
	}
	lon, lat := geo.FromUTM(725300, 4372700, 30, false)
	around, _ := geo.Around(lon, lat, 50, 3, 3)
	v, err = f.Resample(around)
	if err != nil || math.Abs(float64(v[4])-((725300-725000)/5-0.5+(4373000-4372700)/5-0.5)) > 1.5 {
		t.Error("around", v, err)
	}
}

func TestRangeReader(t *testing.T) {
	// values that do not compress: the file is larger than a block
	c := testTIFF{order: binary.LittleEndian, w: 600, h: 600, tile: 128, deflate: true, predictor: 3, crs: 4326,
		scale: [3]float64{0.001, 0.001, 0}, tie: [3]float64{2, 41, 0}, value: func(x, y int) float64 {
			if x == 550 {
				return 550
			}
			h := uint64(x)*0x9e3779b97f4a7c15 ^ uint64(y)*0xbf58476d1ce4e5b9
			h ^= h >> 31
			h *= 0x94d049bb133111eb
			h ^= h >> 29
			return float64(h%1_000_000_007) / 3.7
		}}
	data := c.bytes()
	var ranges int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Range") != "" {
			ranges++
		}
		http.ServeContent(w, r, "a.tif", time.Time{}, bytes.NewReader(data))
	}))
	defer server.Close()
	r, err := NewRangeReader(context.Background(), server.Client(), server.URL, nil, 64<<20)
	if err != nil {
		t.Fatal(err)
	}
	f, err := Open(r)
	if err != nil {
		t.Fatal(err)
	}
	win, err := f.Window(0, 550, 550, 3, 3)
	if err != nil || win[0] != 550 {
		t.Fatal(win, err)
	}
	if r.Read() >= int64(len(data)) || ranges < 2 {
		t.Errorf("read %d of %d in %d ranges", r.Read(), len(data), ranges)
	}
	// a server without ranges: the whole file
	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(data) }))
	defer plain.Close()
	r2, err := NewRangeReader(context.Background(), plain.Client(), plain.URL, nil, 64<<20)
	if err != nil {
		t.Fatal(err)
	}
	if f, err := Open(r2); err != nil || f.Images[0].Width != 600 {
		t.Fatal(err)
	}
	if _, err := NewRangeReader(context.Background(), plain.Client(), plain.URL, nil, 1000); err == nil {
		t.Error("a file over the limit")
	}
}

// real files (GEOTIFF_FILE: a path)
func TestRealFile(t *testing.T) {
	path := os.Getenv("GEOTIFF_FILE")
	if path == "" {
		t.Skip("GEOTIFF_FILE=<a GeoTIFF> reads it")
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	f, err := Open(file)
	if err != nil {
		t.Fatal(err)
	}
	b := f.Bounds()
	t.Logf("%d images, %d × %d, %s, bounds %v, no data %v", len(f.Images), f.Images[0].Width, f.Images[0].Height, f.Geo.CRS, b, f.NoData)
	g, _ := geo.Around((b[0]+b[2])/2, (b[1]+b[3])/2, 200, 5, 5)
	v, err := f.Resample(g)
	if err != nil {
		t.Fatal(err)
	}
	t.Log(v)
}
