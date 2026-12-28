package basemaps

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

// Source is a PMTiles archive read by ranges: a file or an http(s) address.
type Source interface {
	ReadRange(ctx context.Context, offset, length uint64) ([]byte, error)
}

// OpenSource opens a file or, for an address that starts with http:// or https://, reads it by HTTP ranges.
func OpenSource(location string) (Source, func(), error) {
	if strings.HasPrefix(location, "http://") || strings.HasPrefix(location, "https://") {
		return &httpSource{url: location, client: &http.Client{Timeout: 2 * time.Minute}}, func() {}, nil
	}
	f, err := os.Open(location)
	if err != nil {
		return nil, nil, err
	}
	return fileSource{f}, func() { f.Close() }, nil
}

type fileSource struct{ f *os.File }

func (s fileSource) ReadRange(_ context.Context, offset, length uint64) ([]byte, error) {
	b := make([]byte, length)
	n, err := s.f.ReadAt(b, int64(offset))
	if err != nil && !(errors.Is(err, io.EOF) && n > 0) {
		return nil, err
	}
	return b[:n], nil
}

type httpSource struct {
	url    string
	client *http.Client
}

// ReadRange asks for bytes [offset, offset+length), three times at most. The server may give fewer at the end of the
// file.
func (s *httpSource) ReadRange(ctx context.Context, offset, length uint64) ([]byte, error) {
	var last error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(time.Duration(attempt) * 2 * time.Second):
			}
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.url, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", offset, offset+length-1))
		req.Header.Set("User-Agent", userAgent)
		resp, err := s.client.Do(req)
		if err != nil {
			last = err
			continue
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, int64(length)+1))
		resp.Body.Close()
		switch {
		case err != nil:
			last = err
		case resp.StatusCode == http.StatusPartialContent:
			return body, nil
		case resp.StatusCode == http.StatusOK:
			return nil, fmt.Errorf("%s does not read by ranges", s.url)
		default:
			last = fmt.Errorf("%s: %s", s.url, resp.Status)
			if resp.StatusCode < 500 {
				return nil, last
			}
		}
	}
	return nil, last
}

// Info describes an archive: what the bucket keeps beside it (<name>.json) for admin_api and the Map panel.
type Info struct {
	Bounds    [4]float64 `json:"bounds"` // west, south, east, north
	Center    [3]float64 `json:"center"` // longitude, latitude, zoom
	MinZoom   int        `json:"minZoom"`
	MaxZoom   int        `json:"maxZoom"`
	Tiles     uint64     `json:"tiles"`
	TileType  string     `json:"tileType"`
	Clustered bool       `json:"clustered"`
	// what the maps of the archive must say about their data (the attribution of its metadata)
	Attribution string `json:"attribution,omitempty"`
}

func infoOf(h header) Info {
	tileType := map[uint8]string{1: "mvt", 2: "png", 3: "jpg", 4: "webp", 5: "avif"}[h.TileType]
	if tileType == "" {
		tileType = "unknown"
	}
	return Info{
		Bounds:    [4]float64{float64(h.MinLonE7) / 1e7, float64(h.MinLatE7) / 1e7, float64(h.MaxLonE7) / 1e7, float64(h.MaxLatE7) / 1e7},
		Center:    [3]float64{float64(h.CenterLonE7) / 1e7, float64(h.CenterLatE7) / 1e7, float64(h.CenterZoom)},
		MinZoom:   int(h.MinZoom),
		MaxZoom:   int(h.MaxZoom),
		Tiles:     h.AddressedTiles,
		TileType:  tileType,
		Clustered: h.Clustered,
	}
}

// ReadInfo reads the header and the attribution of an archive.
func ReadInfo(ctx context.Context, src Source) (Info, error) {
	b, err := src.ReadRange(ctx, 0, headerLength)
	if err != nil {
		return Info{}, err
	}
	h, err := parseHeader(b)
	if err != nil {
		return Info{}, err
	}
	info := infoOf(h)
	if metadata, err := src.ReadRange(ctx, h.MetadataOffset, h.MetadataLength); err == nil {
		info.Attribution = attributionOf(metadata, h.InternalCompression)
	}
	return info, nil
}

// Progress is told what has been done: a stage ("directories", "tiles") and its bytes or items so far and in all.
type Progress func(stage string, done, total uint64)

// MaxExtractTiles bounds the tiles of an extract: the ids are kept in memory (8 bytes each), and a box this big at
// this zoom is not that of a site.
const MaxExtractTiles = 5_000_000

// userAgent is what the servers of the maps see.
const userAgent = "osi4iot"

// Extract writes to out the tiles of src within the box b, from the archive's minimum zoom to maxZoom (or the
// archive's maximum, if lower), if they take maxBytes at most. out must be empty; the data of the tiles is written at its place (WriteAt).
func Extract(ctx context.Context, src Source, b Bounds, maxZoom uint8, maxBytes uint64, out *os.File, progress Progress) (Info, error) {
	if progress == nil {
		progress = func(string, uint64, uint64) {}
	}
	if err := b.Valid(); err != nil {
		return Info{}, err
	}
	first, err := src.ReadRange(ctx, 0, rootLimit)
	if err != nil {
		return Info{}, fmt.Errorf("reading the header: %w", err)
	}
	h, err := parseHeader(first)
	if err != nil {
		return Info{}, err
	}
	if h.InternalCompression != compressionGzip && h.InternalCompression != compressionNone {
		return Info{}, fmt.Errorf("directories compressed with method %d: only gzip is read", h.InternalCompression)
	}
	// the box within the archive's
	b = Bounds{
		MinLon: math.Max(b.MinLon, float64(h.MinLonE7)/1e7), MinLat: math.Max(b.MinLat, float64(h.MinLatE7)/1e7),
		MaxLon: math.Min(b.MaxLon, float64(h.MaxLonE7)/1e7), MaxLat: math.Min(b.MaxLat, float64(h.MaxLatE7)/1e7),
	}
	if b.Valid() != nil {
		return Info{}, errors.New("the box is outside the archive")
	}
	minZoom := h.MinZoom
	maxZoom = min(maxZoom, h.MaxZoom)
	if maxZoom < minZoom {
		return Info{}, fmt.Errorf("the archive has zooms %d to %d", h.MinZoom, h.MaxZoom)
	}
	if n := b.TileCount(minZoom, maxZoom); n > MaxExtractTiles {
		return Info{}, fmt.Errorf("the box has %d tiles up to zoom %d (at most %d): make it smaller or lower its last zoom", n, maxZoom, MaxExtractTiles)
	}
	wanted := b.wantedIDs(minZoom, maxZoom)

	// 1. the entries of the wanted tiles, going down the directories where they are
	read := func(offset, length uint64) ([]byte, error) {
		if offset+length <= uint64(len(first)) {
			return first[offset : offset+length], nil
		}
		return src.ReadRange(ctx, offset, length)
	}
	rootBytes, err := read(h.RootOffset, h.RootLength)
	if err != nil {
		return Info{}, err
	}
	root, err := decodeEntries(rootBytes, h.InternalCompression)
	if err != nil {
		return Info{}, fmt.Errorf("the root directory: %w", err)
	}
	type dir struct {
		entries []entry
		end     uint64 // the first tile after the directory
	}
	level := []dir{{root, math.MaxUint64}}
	var found []entry // the entries of the source within the box, cut to the wanted tiles
	var leavesRead uint64
	for len(level) > 0 {
		type leaf struct {
			e   entry
			end uint64
		}
		var leaves []leaf
		for _, d := range level {
			for i, e := range d.entries {
				end := d.end
				if i+1 < len(d.entries) {
					end = d.entries[i+1].TileID
				}
				if e.RunLength == 0 {
					if anyIn(wanted, e.TileID, end) {
						leaves = append(leaves, leaf{e, end})
					}
					continue
				}
				found = appendWanted(found, wanted, e)
			}
		}
		next := make([]dir, len(leaves))
		errs := make([]error, len(leaves))
		var wg sync.WaitGroup
		limit := make(chan struct{}, 8)
		var mu sync.Mutex
		for i, l := range leaves {
			wg.Add(1)
			go func() {
				defer wg.Done()
				limit <- struct{}{}
				defer func() { <-limit }()
				data, err := src.ReadRange(ctx, h.LeafOffset+l.e.Offset, uint64(l.e.Length))
				if err == nil {
					next[i].entries, err = decodeEntries(data, h.InternalCompression)
				}
				next[i].end, errs[i] = l.end, err
				mu.Lock()
				leavesRead++
				progress("directories", leavesRead, 0)
				mu.Unlock()
			}()
		}
		wg.Wait()
		if err := errors.Join(errs...); err != nil {
			return Info{}, fmt.Errorf("a leaf directory: %w", err)
		}
		level = next
	}
	if len(found) == 0 {
		return Info{}, errors.New("the archive has no tiles in the box")
	}
	sort.Slice(found, func(i, j int) bool { return found[i].TileID < found[j].TileID })

	// 2. the new places of the contents: each one once, in the order of its first tile (the archive stays clustered)
	type content struct {
		source, target uint64
		length         uint32
	}
	placed := map[uint64]int{}
	var contents []content
	var dataLength, addressed uint64
	entries := make([]entry, 0, len(found))
	for _, e := range found {
		i, ok := placed[e.Offset]
		if !ok {
			i = len(contents)
			placed[e.Offset] = i
			contents = append(contents, content{source: e.Offset, target: dataLength, length: e.Length})
			dataLength += uint64(e.Length)
		}
		addressed += uint64(e.RunLength)
		ne := entry{TileID: e.TileID, Offset: contents[i].target, Length: e.Length, RunLength: e.RunLength}
		// a run of the same content right after the last tile: one entry
		if last := len(entries) - 1; last >= 0 && entries[last].Offset == ne.Offset && entries[last].TileID+uint64(entries[last].RunLength) == ne.TileID {
			entries[last].RunLength += ne.RunLength
			continue
		}
		entries = append(entries, ne)
	}

	if dataLength > maxBytes {
		return Info{}, fmt.Errorf("the map takes %d MB (at most %d): make its box smaller or lower its last zoom", dataLength>>20, maxBytes>>20)
	}

	// 3. the directories, the metadata and the header
	rootOut, leavesOut := buildDirectories(entries, rootLimit-headerLength)
	metadata, err := src.ReadRange(ctx, h.MetadataOffset, h.MetadataLength)
	if err != nil {
		return Info{}, fmt.Errorf("the metadata: %w", err)
	}
	attribution := attributionOf(metadata, h.InternalCompression)
	// the directories of the extract are gzipped, and so must be its metadata: a reader takes one method for both
	n := h
	n.InternalCompression = compressionGzip
	if h.InternalCompression != compressionGzip {
		metadata = gzipBytes(metadata)
	}
	n.RootOffset, n.RootLength = headerLength, uint64(len(rootOut))
	n.MetadataOffset, n.MetadataLength = n.RootOffset+n.RootLength, uint64(len(metadata))
	n.LeafOffset, n.LeafLength = n.MetadataOffset+n.MetadataLength, uint64(len(leavesOut))
	n.DataOffset, n.DataLength = n.LeafOffset+n.LeafLength, dataLength
	n.AddressedTiles, n.TileEntries, n.TileContents = addressed, uint64(len(entries)), uint64(len(contents))
	n.Clustered = true
	n.MinZoom, n.MaxZoom = minZoom, maxZoom
	n.MinLonE7, n.MinLatE7, n.MaxLonE7, n.MaxLatE7 = e7(b.MinLon), e7(b.MinLat), e7(b.MaxLon), e7(b.MaxLat)
	n.CenterLonE7, n.CenterLatE7 = e7((b.MinLon+b.MaxLon)/2), e7((b.MinLat+b.MaxLat)/2)
	n.CenterZoom = min(max(minZoom, fitZoom(b)), maxZoom)
	head := append(append(append(n.bytes(), rootOut...), metadata...), leavesOut...)
	if _, err := out.WriteAt(head, 0); err != nil {
		return Info{}, err
	}

	// 4. the tile data: the contents in the order of the source, in ranges that join those that are close
	sort.Slice(contents, func(i, j int) bool { return contents[i].source < contents[j].source })
	const gap, most = 64 << 10, 8 << 20
	type span struct{ from, to, first, last int }
	var spans []span
	for i, c := range contents {
		if s := len(spans) - 1; s >= 0 {
			prev := contents[spans[s].last]
			end := prev.source + uint64(prev.length)
			if c.source <= end+gap && c.source+uint64(c.length)-contents[spans[s].first].source <= most {
				spans[s].last = i
				continue
			}
		}
		spans = append(spans, span{first: i, last: i})
	}
	var done uint64
	var mu sync.Mutex
	errs := make([]error, len(spans))
	var wg sync.WaitGroup
	limit := make(chan struct{}, 8)
	for i, s := range spans {
		wg.Add(1)
		go func() {
			defer wg.Done()
			limit <- struct{}{}
			defer func() { <-limit }()
			if ctx.Err() != nil {
				errs[i] = ctx.Err()
				return
			}
			start := contents[s.first].source
			last := contents[s.last]
			data, err := src.ReadRange(ctx, h.DataOffset+start, last.source+uint64(last.length)-start)
			if err != nil {
				errs[i] = err
				return
			}
			var size uint64
			for _, c := range contents[s.first : s.last+1] {
				from := c.source - start
				if from+uint64(c.length) > uint64(len(data)) {
					errs[i] = errors.New("the source gave less data than its directory says")
					return
				}
				if _, err := out.WriteAt(data[from:from+uint64(c.length)], int64(n.DataOffset+c.target)); err != nil {
					errs[i] = err
					return
				}
				size += uint64(c.length)
			}
			mu.Lock()
			done += size
			progress("tiles", done, dataLength)
			mu.Unlock()
		}()
	}
	wg.Wait()
	if err := errors.Join(errs...); err != nil {
		return Info{}, fmt.Errorf("the tiles: %w", err)
	}
	info := infoOf(n)
	info.Attribution = attribution
	return info, nil
}

func gzipBytes(data []byte) []byte {
	var out bytes.Buffer
	w, _ := gzip.NewWriterLevel(&out, gzip.BestCompression)
	_, _ = w.Write(data)
	_ = w.Close()
	return out.Bytes()
}

// attributionOf reads the attribution of the metadata (JSON); "" when it has none.
func attributionOf(metadata []byte, compression uint8) string {
	raw, err := decompress(metadata, compression)
	if err != nil {
		return ""
	}
	var m struct {
		Attribution string `json:"attribution"`
	}
	if json.Unmarshal(raw, &m) != nil {
		return ""
	}
	return m.Attribution
}

// appendWanted adds the parts of a run of tiles e that are wanted: one entry for each stretch of consecutive ids.
func appendWanted(found []entry, wanted []uint64, e entry) []entry {
	end := e.TileID + uint64(e.RunLength)
	i := sort.Search(len(wanted), func(i int) bool { return wanted[i] >= e.TileID })
	for i < len(wanted) && wanted[i] < end {
		j := i
		for j+1 < len(wanted) && wanted[j+1] == wanted[j]+1 && wanted[j+1] < end {
			j++
		}
		found = append(found, entry{TileID: wanted[i], Offset: e.Offset, Length: e.Length, RunLength: uint32(j - i + 1)})
		i = j + 1
	}
	return found
}

// fitZoom is the zoom at which the box is about 1000 pixels wide or high (256-pixel tiles).
func fitZoom(b Bounds) uint8 {
	x0, _, x1, _ := b.tileRange(20)
	_, y0, _, y1 := b.tileRange(20)
	span := float64(max(x1-x0, y1-y0) + 1)
	z := 20 - math.Ceil(math.Log2(span*256/1000))
	return uint8(math.Max(0, math.Min(20, z)))
}
