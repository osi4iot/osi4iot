package basemaps

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestZxyToID(t *testing.T) {
	// the values of the PMTiles specification (and of go-pmtiles)
	cases := []struct {
		z    uint8
		x, y uint32
		id   uint64
	}{{0, 0, 0, 0}, {1, 0, 0, 1}, {1, 0, 1, 2}, {1, 1, 1, 3}, {1, 1, 0, 4}, {2, 0, 0, 5}, {3, 0, 0, 21}, {3, 7, 0, 84}, {12, 3423, 1763, 19078479}}
	for _, c := range cases {
		if got := zxyToID(c.z, c.x, c.y); got != c.id {
			t.Errorf("zxyToID(%d, %d, %d) = %d, want %d", c.z, c.x, c.y, got, c.id)
		}
	}
	// each tile of a zoom has its own id, all of them between those of the zoom before and after
	seen := map[uint64]bool{}
	for x := uint32(0); x < 16; x++ {
		for y := uint32(0); y < 16; y++ {
			id := zxyToID(4, x, y)
			if seen[id] || id < 85 || id >= 341 {
				t.Fatalf("id %d of 4/%d/%d repeated or outside zoom 4", id, x, y)
			}
			seen[id] = true
		}
	}
}

func TestEntriesRoundTrip(t *testing.T) {
	entries := []entry{{1, 0, 10, 1}, {2, 10, 20, 3}, {9, 5, 7, 1}, {10, 12, 4, 0}}
	got, err := decodeEntries(encodeEntries(entries), compressionGzip)
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(got) != fmt.Sprint(entries) {
		t.Fatalf("got %v, want %v", got, entries)
	}
}

func TestHeaderRoundTrip(t *testing.T) {
	h := header{RootOffset: 127, RootLength: 300, MetadataOffset: 427, MetadataLength: 50, DataOffset: 900, DataLength: 1234,
		AddressedTiles: 9, TileEntries: 7, TileContents: 5, Clustered: true, InternalCompression: 2, TileCompression: 2, TileType: 1,
		MinZoom: 0, MaxZoom: 14, MinLonE7: -12345678, MinLatE7: 393000000, MaxLonE7: -3000000, MaxLatE7: 400000000, CenterZoom: 9,
		CenterLonE7: -7000000, CenterLatE7: 396000000}
	got, err := parseHeader(h.bytes())
	if err != nil || got != h {
		t.Fatalf("got %+v, %v", got, err)
	}
}

// an archive of every tile up to zoom maxZoom, whose content says which tile it is; the sea tiles (y even at the top
// zoom) share one content. leafTarget small makes leaf directories.
func writeArchive(t *testing.T, path string, maxZoom uint8, rootMax int) map[uint64]string {
	t.Helper()
	type tile struct {
		id   uint64
		data string
	}
	var tiles []tile
	for z := uint8(0); z <= maxZoom; z++ {
		n := uint32(1) << z
		for x := uint32(0); x < n; x++ {
			for y := uint32(0); y < n; y++ {
				data := fmt.Sprintf("%d/%d/%d", z, x, y)
				if z == maxZoom && y%2 == 0 {
					data = "sea"
				}
				tiles = append(tiles, tile{zxyToID(z, x, y), data})
			}
		}
	}
	byID := map[uint64]string{}
	for _, tl := range tiles {
		byID[tl.id] = tl.data
	}
	// sorted by id, contents once each
	ids := make([]uint64, 0, len(byID))
	for id := range byID {
		ids = append(ids, id)
	}
	sortIDs(ids)
	var data bytes.Buffer
	at := map[string]uint64{}
	var entries []entry
	for _, id := range ids {
		d := byID[id]
		off, ok := at[d]
		if !ok {
			off = uint64(data.Len())
			at[d] = off
			data.WriteString(d)
		}
		if l := len(entries) - 1; l >= 0 && entries[l].Offset == off && entries[l].TileID+uint64(entries[l].RunLength) == id {
			entries[l].RunLength++
			continue
		}
		entries = append(entries, entry{TileID: id, Offset: off, Length: uint32(len(d)), RunLength: 1})
	}
	root, leaves := buildDirectories(entries, rootMax)
	metadata := gzipBytes([]byte(`{"attribution":"test data"}`))
	h := header{InternalCompression: compressionGzip, TileCompression: 1, TileType: tileTypeMVT, MinZoom: 0, MaxZoom: maxZoom,
		MinLonE7: -1800000000, MinLatE7: -850000000, MaxLonE7: 1800000000, MaxLatE7: 850000000, Clustered: true}
	h.RootOffset, h.RootLength = headerLength, uint64(len(root))
	h.MetadataOffset, h.MetadataLength = h.RootOffset+h.RootLength, uint64(len(metadata))
	h.LeafOffset, h.LeafLength = h.MetadataOffset+h.MetadataLength, uint64(len(leaves))
	h.DataOffset, h.DataLength = h.LeafOffset+h.LeafLength, uint64(data.Len())
	h.TileEntries, h.AddressedTiles = uint64(len(entries)), uint64(len(ids))
	var file bytes.Buffer
	for _, part := range [][]byte{h.bytes(), root, metadata, leaves, data.Bytes()} {
		file.Write(part)
	}
	if err := os.WriteFile(path, file.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	return byID
}

func sortIDs(ids []uint64) {
	for i := 1; i < len(ids); i++ {
		for j := i; j > 0 && ids[j] < ids[j-1]; j-- {
			ids[j], ids[j-1] = ids[j-1], ids[j]
		}
	}
}

// readTile finds a tile in an archive by going down its directories.
func readTile(t *testing.T, src Source, id uint64) (string, bool) {
	t.Helper()
	ctx := context.Background()
	b, _ := src.ReadRange(ctx, 0, headerLength)
	h, err := parseHeader(b)
	if err != nil {
		t.Fatal(err)
	}
	offset, length := h.RootOffset, h.RootLength
	for depth := 0; depth < 4; depth++ {
		data, _ := src.ReadRange(ctx, offset, length)
		entries, err := decodeEntries(data, h.InternalCompression)
		if err != nil {
			t.Fatal(err)
		}
		k := -1
		for i, e := range entries {
			if e.TileID <= id {
				k = i
			}
		}
		if k < 0 {
			return "", false
		}
		e := entries[k]
		if e.RunLength == 0 {
			offset, length = h.LeafOffset+e.Offset, uint64(e.Length)
			continue
		}
		if id >= e.TileID+uint64(e.RunLength) {
			return "", false
		}
		d, _ := src.ReadRange(ctx, h.DataOffset+e.Offset, uint64(e.Length))
		return string(d), true
	}
	t.Fatal("directories too deep")
	return "", false
}

func TestExtract(t *testing.T) {
	for _, rootMax := range []int{rootLimit - headerLength, 300} {
		t.Run(fmt.Sprint("root ", rootMax), func(t *testing.T) {
			dir := t.TempDir()
			planet := filepath.Join(dir, "planet.pmtiles")
			all := writeArchive(t, planet, 6, rootMax)
			src, closeSrc, err := OpenSource(planet)
			if err != nil {
				t.Fatal(err)
			}
			defer closeSrc()
			out, err := os.Create(filepath.Join(dir, "site.pmtiles"))
			if err != nil {
				t.Fatal(err)
			}
			box := Bounds{MinLon: -1.0, MinLat: 39.0, MaxLon: 12.0, MaxLat: 46.0}
			info, err := Extract(context.Background(), src, box, 5, 1<<30, out, nil)
			if err != nil {
				t.Fatal(err)
			}
			out.Close()
			if info.MaxZoom != 5 || info.MinZoom != 0 || info.Attribution != "test data" {
				t.Fatalf("info %+v", info)
			}
			site, closeSite, err := OpenSource(out.Name())
			if err != nil {
				t.Fatal(err)
			}
			defer closeSite()
			wanted := map[uint64]bool{}
			for _, id := range box.wantedIDs(0, 5) {
				wanted[id] = true
			}
			if uint64(len(wanted)) != info.Tiles {
				t.Fatalf("%d tiles in the extract, %d in the box", info.Tiles, len(wanted))
			}
			for id, data := range all {
				got, ok := readTile(t, site, id)
				if wanted[id] && (!ok || got != data) {
					t.Fatalf("tile %d: got %q %v, want %q", id, got, ok, data)
				}
				if !wanted[id] && ok {
					t.Fatalf("tile %d outside the box is in the extract", id)
				}
			}
		})
	}
}

func TestExtractRefusesHugeBoxes(t *testing.T) {
	b := Bounds{MinLon: -10, MinLat: 35, MaxLon: 5, MaxLat: 44}
	if b.TileCount(0, 15) < 1_000_000 || b.TileCount(0, 15) > MaxExtractTiles {
		t.Fatalf("Spain up to zoom 15 has %d tiles: it must be allowed", b.TileCount(0, 15))
	}
	world := Bounds{MinLon: -180, MinLat: -85, MaxLon: 180, MaxLat: 85}
	if world.TileCount(0, 14) <= MaxExtractTiles {
		t.Fatal("the world up to zoom 14 must be refused")
	}
}
