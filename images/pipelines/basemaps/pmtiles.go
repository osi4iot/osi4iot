// Package basemaps makes the base maps of the accounts for the Map panel (docs/mapas.md, §4): a PMTiles v3 archive of vector tiles cut out of
// a bigger one (a daily build of Protomaps, of the whole planet, read by HTTP ranges) for the box of a site, stored in
// the bucket for the browsers to read. The administrator of an account asks for them in the platform (service.go).
//
// The extract is written here with the standard library alone: go-pmtiles brings the clients of every cloud with it. The format (https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md):
//
//	header (127 bytes) | root directory | metadata (JSON) | leaf directories | tile data
//
// A directory is a list of entries (tileId, offset, length, runLength), sorted by tileId and compressed (gzip): an entry
// with runLength > 0 gives the data of runLength consecutive tiles, and one with runLength 0 points to a leaf directory
// (offset from the start of the leaf directories). Tiles are numbered along a Hilbert curve, zoom after zoom.
package basemaps

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"sort"
)

const (
	headerLength = 127
	// the header and the root directory are within the first bytes of an archive
	rootLimit = 16384

	compressionNone = 1
	compressionGzip = 2

	tileTypeMVT = 1
)

type header struct {
	RootOffset, RootLength         uint64
	MetadataOffset, MetadataLength uint64
	LeafOffset, LeafLength         uint64
	DataOffset, DataLength         uint64
	AddressedTiles                 uint64
	TileEntries                    uint64
	TileContents                   uint64
	Clustered                      bool
	InternalCompression            uint8
	TileCompression                uint8
	TileType                       uint8
	MinZoom, MaxZoom               uint8
	MinLonE7, MinLatE7             int32
	MaxLonE7, MaxLatE7             int32
	CenterZoom                     uint8
	CenterLonE7, CenterLatE7       int32
}

func parseHeader(b []byte) (header, error) {
	var h header
	if len(b) < headerLength || string(b[0:7]) != "PMTiles" {
		return h, errors.New("not a PMTiles archive")
	}
	if b[7] != 3 {
		return h, fmt.Errorf("PMTiles version %d: only version 3 is read", b[7])
	}
	u64 := func(at int) uint64 { return binary.LittleEndian.Uint64(b[at : at+8]) }
	i32 := func(at int) int32 { return int32(binary.LittleEndian.Uint32(b[at : at+4])) }
	h.RootOffset, h.RootLength = u64(8), u64(16)
	h.MetadataOffset, h.MetadataLength = u64(24), u64(32)
	h.LeafOffset, h.LeafLength = u64(40), u64(48)
	h.DataOffset, h.DataLength = u64(56), u64(64)
	h.AddressedTiles, h.TileEntries, h.TileContents = u64(72), u64(80), u64(88)
	h.Clustered = b[96] == 1
	h.InternalCompression, h.TileCompression, h.TileType = b[97], b[98], b[99]
	h.MinZoom, h.MaxZoom = b[100], b[101]
	h.MinLonE7, h.MinLatE7, h.MaxLonE7, h.MaxLatE7 = i32(102), i32(106), i32(110), i32(114)
	h.CenterZoom = b[118]
	h.CenterLonE7, h.CenterLatE7 = i32(119), i32(123)
	return h, nil
}

func (h header) bytes() []byte {
	b := make([]byte, headerLength)
	copy(b, "PMTiles")
	b[7] = 3
	put64 := func(at int, v uint64) { binary.LittleEndian.PutUint64(b[at:at+8], v) }
	put32 := func(at int, v int32) { binary.LittleEndian.PutUint32(b[at:at+4], uint32(v)) }
	put64(8, h.RootOffset)
	put64(16, h.RootLength)
	put64(24, h.MetadataOffset)
	put64(32, h.MetadataLength)
	put64(40, h.LeafOffset)
	put64(48, h.LeafLength)
	put64(56, h.DataOffset)
	put64(64, h.DataLength)
	put64(72, h.AddressedTiles)
	put64(80, h.TileEntries)
	put64(88, h.TileContents)
	if h.Clustered {
		b[96] = 1
	}
	b[97], b[98], b[99] = h.InternalCompression, h.TileCompression, h.TileType
	b[100], b[101] = h.MinZoom, h.MaxZoom
	put32(102, h.MinLonE7)
	put32(106, h.MinLatE7)
	put32(110, h.MaxLonE7)
	put32(114, h.MaxLatE7)
	b[118] = h.CenterZoom
	put32(119, h.CenterLonE7)
	put32(123, h.CenterLatE7)
	return b
}

type entry struct {
	TileID    uint64
	Offset    uint64
	Length    uint32
	RunLength uint32
}

// zxyToID numbers a tile: the tiles of the zooms before it, and then its place along the Hilbert curve of its zoom
// (as ZxyToID of go-pmtiles).
func zxyToID(z uint8, x, y uint32) uint64 {
	id := (uint64(1)<<(2*uint(z)) - 1) / 3
	if z == 0 {
		return id
	}
	n := uint32(z - 1)
	for s := uint32(1) << n; s > 0; s >>= 1 {
		rx, ry := s&x, s&y
		id += uint64((3*rx)^ry) << n
		if ry == 0 {
			if rx != 0 {
				x, y = s-1-x, s-1-y
			}
			x, y = y, x
		}
		n--
	}
	return id
}

func decompress(data []byte, compression uint8) ([]byte, error) {
	switch compression {
	case compressionNone, 0:
		return data, nil
	case compressionGzip:
		r, err := gzip.NewReader(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		defer r.Close()
		return io.ReadAll(r)
	default:
		return nil, fmt.Errorf("directories compressed with method %d: only gzip is read", compression)
	}
}

func decodeEntries(data []byte, compression uint8) ([]entry, error) {
	raw, err := decompress(data, compression)
	if err != nil {
		return nil, err
	}
	r := bytes.NewReader(raw)
	next := func() (uint64, error) { return binary.ReadUvarint(r) }
	count, err := next()
	if err != nil {
		return nil, fmt.Errorf("a directory: %w", err)
	}
	if count > uint64(len(raw)) {
		return nil, errors.New("a directory says it has more entries than bytes")
	}
	entries := make([]entry, count)
	var last uint64
	for i := range entries {
		delta, err := next()
		if err != nil {
			return nil, err
		}
		last += delta
		entries[i].TileID = last
	}
	for i := range entries {
		v, err := next()
		if err != nil {
			return nil, err
		}
		entries[i].RunLength = uint32(v)
	}
	for i := range entries {
		v, err := next()
		if err != nil {
			return nil, err
		}
		entries[i].Length = uint32(v)
	}
	for i := range entries {
		v, err := next()
		if err != nil {
			return nil, err
		}
		if i > 0 && v == 0 {
			entries[i].Offset = entries[i-1].Offset + uint64(entries[i-1].Length)
		} else {
			entries[i].Offset = v - 1
		}
	}
	return entries, nil
}

func encodeEntries(entries []entry) []byte {
	var raw bytes.Buffer
	tmp := make([]byte, binary.MaxVarintLen64)
	put := func(v uint64) { raw.Write(tmp[:binary.PutUvarint(tmp, v)]) }
	put(uint64(len(entries)))
	var last uint64
	for _, e := range entries {
		put(e.TileID - last)
		last = e.TileID
	}
	for _, e := range entries {
		put(uint64(e.RunLength))
	}
	for _, e := range entries {
		put(uint64(e.Length))
	}
	for i, e := range entries {
		if i > 0 && e.Offset == entries[i-1].Offset+uint64(entries[i-1].Length) {
			put(0)
		} else {
			put(e.Offset + 1)
		}
	}
	var out bytes.Buffer
	w, _ := gzip.NewWriterLevel(&out, gzip.BestCompression)
	_, _ = w.Write(raw.Bytes())
	_ = w.Close()
	return out.Bytes()
}

// buildDirectories makes the root directory (at most rootMax bytes) and the leaf directories of sorted entries: all of
// them in the root when they fit, or leaves of a size that grows until the root of their pointers fits (as go-pmtiles).
func buildDirectories(entries []entry, rootMax int) (root, leaves []byte) {
	if len(entries) < 16384 {
		if root := encodeEntries(entries); len(root) <= rootMax {
			return root, nil
		}
	}
	leafSize := math.Max(4096, float64(len(entries))/3500)
	for {
		size := int(leafSize)
		var pointers []entry
		var all bytes.Buffer
		for i := 0; i < len(entries); i += size {
			end := min(i+size, len(entries))
			leaf := encodeEntries(entries[i:end])
			pointers = append(pointers, entry{TileID: entries[i].TileID, Offset: uint64(all.Len()), Length: uint32(len(leaf))})
			all.Write(leaf)
		}
		if root := encodeEntries(pointers); len(root) <= rootMax {
			return root, all.Bytes()
		}
		leafSize *= 1.2
	}
}

// Bounds is a box of longitudes and latitudes (degrees, WGS84).
type Bounds struct {
	MinLon, MinLat, MaxLon, MaxLat float64
}

func (b Bounds) Valid() error {
	if !(b.MinLon >= -180 && b.MaxLon <= 180 && b.MinLon < b.MaxLon) {
		return errors.New("the longitudes of the box must go from west to east, between -180 and 180")
	}
	if !(b.MinLat >= -85.05 && b.MaxLat <= 85.05 && b.MinLat < b.MaxLat) {
		return errors.New("the latitudes of the box must go from south to north, between -85.05 and 85.05")
	}
	return nil
}

// tileRange gives the columns and rows of the tiles of zoom z that the box covers (Web Mercator, rows from the north).
func (b Bounds) tileRange(z uint8) (x0, y0, x1, y1 uint32) {
	n := float64(uint64(1) << z)
	col := func(lon float64) uint32 { return uint32(math.Min(n-1, math.Max(0, math.Floor((lon+180)/360*n)))) }
	row := func(lat float64) uint32 {
		r := lat * math.Pi / 180
		y := (1 - math.Log(math.Tan(r)+1/math.Cos(r))/math.Pi) / 2 * n
		return uint32(math.Min(n-1, math.Max(0, math.Floor(y))))
	}
	return col(b.MinLon), row(b.MaxLat), col(b.MaxLon), row(b.MinLat)
}

// TileCount is how many tiles the box has from zoom minZoom to maxZoom.
func (b Bounds) TileCount(minZoom, maxZoom uint8) uint64 {
	var count uint64
	for z := minZoom; z <= maxZoom; z++ {
		x0, y0, x1, y1 := b.tileRange(z)
		count += uint64(x1-x0+1) * uint64(y1-y0+1)
	}
	return count
}

// wantedIDs are the tiles of the box, sorted.
func (b Bounds) wantedIDs(minZoom, maxZoom uint8) []uint64 {
	ids := make([]uint64, 0, b.TileCount(minZoom, maxZoom))
	for z := minZoom; z <= maxZoom; z++ {
		x0, y0, x1, y1 := b.tileRange(z)
		for x := x0; x <= x1; x++ {
			for y := y0; y <= y1; y++ {
				ids = append(ids, zxyToID(z, x, y))
			}
		}
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids
}

// anyIn says whether a sorted list has a value in [from, to).
func anyIn(ids []uint64, from, to uint64) bool {
	i := sort.Search(len(ids), func(i int) bool { return ids[i] >= from })
	return i < len(ids) && ids[i] < to
}

func e7(v float64) int32 { return int32(math.Round(v * 1e7)) }
