// Package geotiff reads rasters of GeoTIFF files and Cloud Optimized GeoTIFFs (COG) without GDAL (docs/mapas.md §5.3,
// §5.4): the models of the terrain (Copernicus DEM, IGN MDT, an own LiDAR) and the maps of flood depths. It reads the
// first band of classic TIFF and BigTIFF, in tiles or strips, uncompressed, LZW, Deflate, PackBits or ZSTD, with the
// predictors 2 (integers) and 3 (floats), of integers and floats of 8 to 64 bits, with the GDAL no-data value. A COG is
// read by byte ranges (http.go): its header, and only the tiles of the window, at the overview that fits the grid.
package geotiff

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"

	"github.com/klauspost/compress/zstd"
	"golang.org/x/image/tiff/lzw"
)

// the tags read
const (
	tagWidth          = 256
	tagHeight         = 257
	tagBits           = 258
	tagCompression    = 259
	tagStripOffsets   = 273
	tagSamples        = 277
	tagRowsPerStrip   = 278
	tagStripCounts    = 279
	tagPlanar         = 284
	tagPredictor      = 317
	tagTileWidth      = 322
	tagTileLength     = 323
	tagTileOffsets    = 324
	tagTileCounts     = 325
	tagSampleFormat   = 339
	tagPixelScale     = 33550
	tagTiepoint       = 33922
	tagTransformation = 34264
	tagGeoKeys        = 34735
	tagNoData         = 42113
)

const (
	// a header, an IFD or a list of offsets is at most this large
	maxTagBytes = 64 << 20
	// a tile or strip, compressed and not
	maxChunkBytes = 256 << 20
	// the pixels of a window
	MaxWindowPixels = 64 << 20
)

// Image is one image of the file: the full one or an overview
type Image struct {
	Width, Height int
	// a tile, or a strip (TileWidth = Width, TileHeight = its rows)
	TileWidth, TileHeight int
	tiled                 bool
	offsets, counts       []uint64
	compression           int
	predictor             int
	// 1 unsigned, 2 signed, 3 float
	format  int
	bits    int
	samples int
	planar  int
}

// File is a GeoTIFF: its images (the full one first, then its overviews, smaller and smaller) and where it is
type File struct {
	Images []*Image
	Geo    Georef
	// NaN without one
	NoData float64
	r      io.ReaderAt
	order  binary.ByteOrder
	big    bool
}

// Open reads the header and the images of a file
func Open(r io.ReaderAt) (*File, error) {
	head := make([]byte, 16)
	if _, err := r.ReadAt(head, 0); err != nil && !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("the TIFF could not be read: %w", err)
	}
	f := &File{r: r, NoData: math.NaN()}
	switch string(head[:2]) {
	case "II":
		f.order = binary.LittleEndian
	case "MM":
		f.order = binary.BigEndian
	default:
		return nil, errors.New("it is not a TIFF")
	}
	var next uint64
	switch f.order.Uint16(head[2:4]) {
	case 42:
		next = uint64(f.order.Uint32(head[4:8]))
	case 43:
		f.big = true
		next = f.order.Uint64(head[8:16])
	default:
		return nil, errors.New("it is not a TIFF")
	}
	var geoTags map[uint16][]float64
	var geoKeys []uint16
	for n := 0; next != 0 && n < 64; n++ {
		tags, following, err := f.readIFD(next)
		if err != nil {
			return nil, err
		}
		next = following
		img, err := f.image(tags)
		if err != nil {
			if n == 0 {
				return nil, err
			}
			// a mask or another kind of image: left out
			continue
		}
		if n == 0 {
			geoTags = map[uint16][]float64{}
			for _, t := range []uint16{tagPixelScale, tagTiepoint, tagTransformation} {
				if v, ok := tags[t]; ok {
					geoTags[t] = v.floats
				}
			}
			if v, ok := tags[tagGeoKeys]; ok {
				for _, k := range v.ints {
					geoKeys = append(geoKeys, uint16(k))
				}
			}
			if v, ok := tags[tagNoData]; ok {
				if nd, err := strconv.ParseFloat(strings.TrimSpace(strings.TrimRight(v.text, "\x00")), 64); err == nil {
					f.NoData = nd
				}
			}
		} else if img.Width >= f.Images[len(f.Images)-1].Width || img.samples != f.Images[0].samples {
			continue
		}
		f.Images = append(f.Images, img)
	}
	if len(f.Images) == 0 {
		return nil, errors.New("the TIFF has no image")
	}
	geo, err := georef(geoTags, geoKeys)
	if err != nil {
		return nil, err
	}
	f.Geo = geo
	return f, nil
}

// a tag: its numbers, and its text
type tag struct {
	ints   []uint64
	floats []float64
	text   string
}

func (f *File) readAt(off uint64, n int) ([]byte, error) {
	if n < 0 || n > maxTagBytes {
		return nil, fmt.Errorf("a part of the TIFF of %d bytes", n)
	}
	b := make([]byte, n)
	got, err := f.r.ReadAt(b, int64(off))
	if got == n {
		return b, nil
	}
	if err == nil {
		err = io.ErrUnexpectedEOF
	}
	return nil, fmt.Errorf("the TIFF is cut: %w", err)
}

// readIFD reads the tags of an IFD and the offset of the next one
func (f *File) readIFD(off uint64) (map[uint16]tag, uint64, error) {
	countSize, entrySize, nextSize := 2, 12, 4
	if f.big {
		countSize, entrySize, nextSize = 8, 20, 8
	}
	head, err := f.readAt(off, countSize)
	if err != nil {
		return nil, 0, err
	}
	var count uint64
	if f.big {
		count = f.order.Uint64(head)
	} else {
		count = uint64(f.order.Uint16(head))
	}
	if count == 0 || count > 4096 {
		return nil, 0, errors.New("an IFD of the TIFF is damaged")
	}
	body, err := f.readAt(off+uint64(countSize), int(count)*entrySize+nextSize)
	if err != nil {
		return nil, 0, err
	}
	tags := map[uint16]tag{}
	for i := range int(count) {
		e := body[i*entrySize : (i+1)*entrySize]
		id, typ := f.order.Uint16(e[0:2]), f.order.Uint16(e[2:4])
		var n uint64
		var inline []byte
		if f.big {
			n, inline = f.order.Uint64(e[4:12]), e[12:20]
		} else {
			n, inline = uint64(f.order.Uint32(e[4:8])), e[8:12]
		}
		size := typeSize(typ)
		if size == 0 || n == 0 {
			continue
		}
		if !wanted(id) {
			continue
		}
		total := n * uint64(size)
		var data []byte
		if total <= uint64(len(inline)) {
			data = inline[:total]
		} else {
			var at uint64
			if f.big {
				at = f.order.Uint64(inline)
			} else {
				at = uint64(f.order.Uint32(inline))
			}
			if total > maxTagBytes {
				return nil, 0, fmt.Errorf("the tag %d of the TIFF is too large", id)
			}
			if data, err = f.readAt(at, int(total)); err != nil {
				return nil, 0, err
			}
		}
		tags[id] = f.decodeTag(typ, n, data)
	}
	tail := body[int(count)*entrySize:]
	var next uint64
	if f.big {
		next = f.order.Uint64(tail)
	} else {
		next = uint64(f.order.Uint32(tail))
	}
	return tags, next, nil
}

func wanted(id uint16) bool {
	switch id {
	case tagWidth, tagHeight, tagBits, tagCompression, tagStripOffsets, tagSamples, tagRowsPerStrip, tagStripCounts,
		tagPlanar, tagPredictor, tagTileWidth, tagTileLength, tagTileOffsets, tagTileCounts, tagSampleFormat,
		tagPixelScale, tagTiepoint, tagTransformation, tagGeoKeys, tagNoData:
		return true
	}
	return false
}

func typeSize(t uint16) int {
	switch t {
	case 1, 2, 6, 7:
		return 1
	case 3, 8:
		return 2
	case 4, 9, 11:
		return 4
	case 5, 10, 12, 16, 17, 18:
		return 8
	}
	return 0
}

func (f *File) decodeTag(typ uint16, n uint64, data []byte) tag {
	var t tag
	if typ == 2 {
		t.text = string(data)
		return t
	}
	size := typeSize(typ)
	for i := range int(n) {
		b := data[i*size : (i+1)*size]
		var v float64
		var u uint64
		switch typ {
		case 1, 7:
			u = uint64(b[0])
			v = float64(u)
		case 6:
			v = float64(int8(b[0]))
			u = uint64(int64(v))
		case 3:
			u = uint64(f.order.Uint16(b))
			v = float64(u)
		case 8:
			v = float64(int16(f.order.Uint16(b)))
			u = uint64(int64(v))
		case 4:
			u = uint64(f.order.Uint32(b))
			v = float64(u)
		case 9:
			v = float64(int32(f.order.Uint32(b)))
			u = uint64(int64(v))
		case 16:
			u = f.order.Uint64(b)
			v = float64(u)
		case 17:
			v = float64(int64(f.order.Uint64(b)))
			u = uint64(int64(v))
		case 11:
			v = float64(math.Float32frombits(f.order.Uint32(b)))
		case 12:
			v = math.Float64frombits(f.order.Uint64(b))
		case 5:
			num, den := f.order.Uint32(b[0:4]), f.order.Uint32(b[4:8])
			if den != 0 {
				v = float64(num) / float64(den)
			}
		case 10:
			num, den := int32(f.order.Uint32(b[0:4])), int32(f.order.Uint32(b[4:8]))
			if den != 0 {
				v = float64(num) / float64(den)
			}
		}
		t.ints = append(t.ints, u)
		t.floats = append(t.floats, v)
	}
	return t
}

func first(tags map[uint16]tag, id uint16, fallback int) int {
	if t, ok := tags[id]; ok && len(t.ints) > 0 {
		return int(t.ints[0])
	}
	return fallback
}

// image reads the layout of an image from its tags
func (f *File) image(tags map[uint16]tag) (*Image, error) {
	img := &Image{
		Width: first(tags, tagWidth, 0), Height: first(tags, tagHeight, 0),
		compression: first(tags, tagCompression, 1), predictor: first(tags, tagPredictor, 1),
		format: first(tags, tagSampleFormat, 1), bits: first(tags, tagBits, 1),
		samples: first(tags, tagSamples, 1), planar: first(tags, tagPlanar, 1),
	}
	if img.Width <= 0 || img.Height <= 0 || img.Width > 1<<24 || img.Height > 1<<24 {
		return nil, errors.New("the TIFF has no size")
	}
	if img.samples < 1 || img.samples > 64 {
		return nil, errors.New("the TIFF has no samples")
	}
	switch {
	case img.format == 3 && (img.bits == 32 || img.bits == 64):
	case (img.format == 1 || img.format == 2) && (img.bits == 8 || img.bits == 16 || img.bits == 32 || img.bits == 64):
	default:
		return nil, fmt.Errorf("the TIFF has samples of %d bits of the format %d: not read", img.bits, img.format)
	}
	switch img.compression {
	case 1, 5, 8, 32946, 32773, 50000:
	default:
		return nil, fmt.Errorf("the compression %d of the TIFF is not read (none, LZW, Deflate, PackBits and ZSTD are)", img.compression)
	}
	if img.predictor != 1 && img.predictor != 2 && img.predictor != 3 {
		return nil, fmt.Errorf("the predictor %d of the TIFF is not read", img.predictor)
	}
	if _, ok := tags[tagTileOffsets]; ok {
		img.tiled = true
		img.TileWidth, img.TileHeight = first(tags, tagTileWidth, 0), first(tags, tagTileLength, 0)
		img.offsets, img.counts = tags[tagTileOffsets].ints, tags[tagTileCounts].ints
	} else {
		img.TileWidth, img.TileHeight = img.Width, first(tags, tagRowsPerStrip, img.Height)
		img.TileHeight = min(img.TileHeight, img.Height)
		img.offsets, img.counts = tags[tagStripOffsets].ints, tags[tagStripCounts].ints
	}
	if img.TileWidth <= 0 || img.TileHeight <= 0 {
		return nil, errors.New("the TIFF has tiles without a size")
	}
	across, down := img.tilesAcross(), img.tilesDown()
	need := across * down
	if img.planar == 2 {
		need *= img.samples
	}
	if len(img.offsets) < need || len(img.counts) < need {
		return nil, errors.New("the TIFF has not the offsets of all its tiles")
	}
	return img, nil
}

func (img *Image) tilesAcross() int { return (img.Width + img.TileWidth - 1) / img.TileWidth }
func (img *Image) tilesDown() int   { return (img.Height + img.TileHeight - 1) / img.TileHeight }

// Window reads the pixels of the first band of a rectangle of an image (columns x0 to x0+w, rows y0 to y0+h), row by
// row from the top; NaN where there is no data. The pixels outside the image are NaN.
func (f *File) Window(level, x0, y0, w, h int) ([]float32, error) {
	if level < 0 || level >= len(f.Images) {
		return nil, errors.New("no such image in the TIFF")
	}
	if w <= 0 || h <= 0 || w*h > MaxWindowPixels {
		return nil, fmt.Errorf("a window of %d × %d pixels", w, h)
	}
	img := f.Images[level]
	out := make([]float32, w*h)
	for i := range out {
		out[i] = float32(math.NaN())
	}
	tx0, ty0 := max(0, x0)/img.TileWidth, max(0, y0)/img.TileHeight
	tx1, ty1 := min(img.Width-1, x0+w-1)/img.TileWidth, min(img.Height-1, y0+h-1)/img.TileHeight
	if x0+w <= 0 || y0+h <= 0 || x0 >= img.Width || y0 >= img.Height {
		return out, nil
	}
	for ty := ty0; ty <= ty1; ty++ {
		for tx := tx0; tx <= tx1; tx++ {
			values, rows, err := f.chunk(img, ty*img.tilesAcross()+tx)
			if err != nil {
				return nil, err
			}
			for r := range rows {
				y := ty*img.TileHeight + r - y0
				if y < 0 || y >= h || ty*img.TileHeight+r >= img.Height {
					continue
				}
				for c := range img.TileWidth {
					x := tx*img.TileWidth + c - x0
					if x < 0 || x >= w || tx*img.TileWidth+c >= img.Width {
						continue
					}
					v := values[r*img.TileWidth+c]
					if !math.IsNaN(f.NoData) && (float64(v) == f.NoData || (f.NoData != 0 && math.Abs(float64(v)-f.NoData) <= 1e-6*math.Abs(f.NoData))) {
						v = float32(math.NaN())
					}
					out[y*w+x] = v
				}
			}
		}
	}
	return out, nil
}

// chunk reads a tile (or strip) of the first band: its values (TileWidth a row) and its rows
func (f *File) chunk(img *Image, index int) ([]float32, int, error) {
	rows := img.TileHeight
	if !img.tiled {
		rows = min(img.TileHeight, img.Height-(index/img.tilesAcross())*img.TileHeight)
	}
	off, count := img.offsets[index], img.counts[index]
	if count == 0 {
		out := make([]float32, img.TileWidth*rows)
		for i := range out {
			out[i] = float32(math.NaN())
		}
		return out, rows, nil
	}
	if count > maxChunkBytes {
		return nil, 0, errors.New("a tile of the TIFF is too large")
	}
	raw, err := f.readAt(off, int(count))
	if err != nil {
		return nil, 0, err
	}
	spp := img.samples
	if img.planar == 2 {
		spp = 1
	}
	bytesPer := img.bits / 8
	rowBytes := img.TileWidth * spp * bytesPer
	want := rowBytes * rows
	data, err := decompress(img.compression, raw, want)
	if err != nil {
		return nil, 0, err
	}
	if len(data) < want {
		// a strip may be shorter than its rows at the end
		if !img.tiled && len(data) >= rowBytes {
			rows = len(data) / rowBytes
			want = rowBytes * rows
		} else {
			return nil, 0, fmt.Errorf("a tile of the TIFF has %d bytes of %d", len(data), want)
		}
	}
	data = data[:want]
	switch img.predictor {
	case 2:
		undoHorizontal(data, rows, img.TileWidth, spp, bytesPer, f.order)
	case 3:
		data = undoFloat(data, rows, img.TileWidth*spp, bytesPer, f.order)
	}
	out := make([]float32, img.TileWidth*rows)
	for i := range out {
		at := i * spp * bytesPer
		out[i] = sample(data[at:at+bytesPer], img.format, img.bits, f.order)
	}
	return out, rows, nil
}

func decompress(compression int, raw []byte, want int) ([]byte, error) {
	switch compression {
	case 1:
		return raw, nil
	case 8, 32946:
		r, err := zlib.NewReader(bytes.NewReader(raw))
		if err != nil {
			return nil, fmt.Errorf("a tile of the TIFF: %w", err)
		}
		defer r.Close()
		return readUpTo(r, want)
	case 5:
		r := lzw.NewReader(bytes.NewReader(raw), lzw.MSB, 8)
		defer r.Close()
		return readUpTo(r, want)
	case 50000:
		d, err := zstd.NewReader(nil, zstd.WithDecoderMaxMemory(maxChunkBytes))
		if err != nil {
			return nil, err
		}
		defer d.Close()
		return d.DecodeAll(raw, make([]byte, 0, want))
	case 32773:
		return unpackBits(raw, want)
	}
	return nil, fmt.Errorf("the compression %d", compression)
}

// readUpTo reads at most want bytes (a stream that ends early or has more is taken as it is)
func readUpTo(r io.Reader, want int) ([]byte, error) {
	out := make([]byte, want)
	n, err := io.ReadFull(r, out)
	if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("a tile of the TIFF: %w", err)
	}
	return out[:n], nil
}

func unpackBits(src []byte, want int) ([]byte, error) {
	out := make([]byte, 0, want)
	for i := 0; i < len(src) && len(out) < want; {
		n := int(int8(src[i]))
		i++
		switch {
		case n >= 0:
			if i+n+1 > len(src) {
				return nil, errors.New("PackBits is cut")
			}
			out = append(out, src[i:i+n+1]...)
			i += n + 1
		case n != -128:
			if i >= len(src) {
				return nil, errors.New("PackBits is cut")
			}
			for range 1 - n {
				out = append(out, src[i])
			}
			i++
		}
	}
	return out, nil
}

// undoHorizontal undoes the predictor 2: each sample is the difference with the one to its left
func undoHorizontal(data []byte, rows, width, spp, bytesPer int, order binary.ByteOrder) {
	rowBytes := width * spp * bytesPer
	for r := range rows {
		row := data[r*rowBytes : (r+1)*rowBytes]
		for i := spp; i < width*spp; i++ {
			a, b := row[i*bytesPer:(i+1)*bytesPer], row[(i-spp)*bytesPer:(i-spp+1)*bytesPer]
			switch bytesPer {
			case 1:
				a[0] += b[0]
			case 2:
				order.PutUint16(a, order.Uint16(a)+order.Uint16(b))
			case 4:
				order.PutUint32(a, order.Uint32(a)+order.Uint32(b))
			case 8:
				order.PutUint64(a, order.Uint64(a)+order.Uint64(b))
			}
		}
	}
}

// undoFloat undoes the predictor 3: the bytes of a row are differences, and stand in planes (the most significant
// bytes of all the samples first); the result is in the file's byte order
func undoFloat(data []byte, rows, samples, bytesPer int, order binary.ByteOrder) []byte {
	rowBytes := samples * bytesPer
	out := make([]byte, len(data))
	for r := range rows {
		row := data[r*rowBytes : (r+1)*rowBytes]
		for i := 1; i < len(row); i++ {
			row[i] += row[i-1]
		}
		dst := out[r*rowBytes : (r+1)*rowBytes]
		for s := range samples {
			for b := range bytesPer {
				// plane b holds the byte b counted from the most significant
				v := row[b*samples+s]
				if order == binary.BigEndian {
					dst[s*bytesPer+b] = v
				} else {
					dst[s*bytesPer+bytesPer-1-b] = v
				}
			}
		}
	}
	return out
}

func sample(b []byte, format, bits int, order binary.ByteOrder) float32 {
	switch {
	case format == 3 && bits == 32:
		return math.Float32frombits(order.Uint32(b))
	case format == 3 && bits == 64:
		return float32(math.Float64frombits(order.Uint64(b)))
	case bits == 8 && format == 2:
		return float32(int8(b[0]))
	case bits == 8:
		return float32(b[0])
	case bits == 16 && format == 2:
		return float32(int16(order.Uint16(b)))
	case bits == 16:
		return float32(order.Uint16(b))
	case bits == 32 && format == 2:
		return float32(int32(order.Uint32(b)))
	case bits == 32:
		return float32(order.Uint32(b))
	case bits == 64 && format == 2:
		return float32(int64(order.Uint64(b)))
	default:
		return float32(order.Uint64(b))
	}
}
