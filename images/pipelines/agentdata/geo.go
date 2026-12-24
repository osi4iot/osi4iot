package agentdata

// The geo sets of the slides of a digital twin for the agents' geo_data MCP server (docs/mapas.md §10.6): the
// forecasts of the Weather nodes, the terrain of the Raster nodes, the floods and winds of fem_runner. They are read
// from the bucket, in the digital twin's folder only:
//
//	org_data/org_<o>/group_<g>/digitalTwin_<d>/slides/<slide>/geo/<set>/manifest.json and set_<version>/*.parquet
//
// Three calls: geo_sets lists them; geo_point gives the values at a point or an asset, at one time or as a series;
// geo_area sums up a variable over an area (the whole grid, a box or a circle), at a time or over all of them.

import (
	"container/list"
	"context"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"pipelines/geo"
	"pipelines/timeparser"
)

// GeoStore reads the bucket: an object, and the keys under a prefix
type GeoStore interface {
	GetObject(ctx context.Context, key string) ([]byte, bool, error)
	ListKeys(ctx context.Context, prefix string, limit int) ([]string, error)
}

// SetGeoStore gives the service the bucket (without it, the geo calls answer that there are no geo sets)
func (s *Service) SetGeoStore(store GeoStore) { s.geoStore = store }

const (
	geoMaxSets       = 200 // listed
	geoMaxSeries     = 240 // times of a series at a point
	geoMaxAreaTimes  = 400 // times an area goes over
	geoCacheBytes    = 512 << 20
	geoMaxFileBytes  = 256 << 20
	geoCallTimeout   = 2 * time.Minute
	geoListedSetKeys = 20000
)

// geoFileCache keeps the files of the sets read last: their keys name their version, so they never change
type geoFileCache struct {
	mu    sync.Mutex
	order *list.List // of keys, the newest first
	files map[string]*list.Element
	data  map[string][]byte
	bytes int
}

func (c *geoFileCache) get(key string) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.files == nil {
		return nil, false
	}
	e, ok := c.files[key]
	if !ok {
		return nil, false
	}
	c.order.MoveToFront(e)
	return c.data[key], true
}

func (c *geoFileCache) put(key string, data []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.files == nil {
		c.order, c.files, c.data = list.New(), map[string]*list.Element{}, map[string][]byte{}
	}
	if _, ok := c.files[key]; ok || len(data) > geoCacheBytes/2 {
		return
	}
	c.files[key], c.data[key] = c.order.PushFront(key), data
	c.bytes += len(data)
	for c.bytes > geoCacheBytes {
		last := c.order.Back()
		k := last.Value.(string)
		c.order.Remove(last)
		c.bytes -= len(c.data[k])
		delete(c.files, k)
		delete(c.data, k)
	}
}

// geoSetRef is a set of a slide
type geoSetRef struct {
	Slide string
	Name  string
	Base  string // its folder in the bucket
}

func (s *Service) geoPrefix(c *call) (string, error) {
	dt := s.source.GetDigitalTwin(c.DigitalTwinID)
	if dt == nil {
		return "", fmt.Errorf("the digital twin is no longer in this group")
	}
	return fmt.Sprintf("org_data/org_%d/group_%d/digitalTwin_%d/slides/", dt.OrgId, c.GroupID, c.DigitalTwinID), nil
}

// geoSets lists the sets of the digital twin's slides
func (s *Service) geoSets(ctx context.Context, c *call) ([]geoSetRef, error) {
	if s.geoStore == nil {
		return nil, fmt.Errorf("the geo sets are not available: the platform has no bucket")
	}
	prefix, err := s.geoPrefix(c)
	if err != nil {
		return nil, err
	}
	keys, err := s.geoStore.ListKeys(ctx, prefix, geoListedSetKeys)
	if err != nil {
		return nil, err
	}
	var out []geoSetRef
	for _, key := range keys {
		parts := strings.Split(strings.TrimPrefix(key, prefix), "/")
		if len(parts) == 4 && parts[1] == "geo" && parts[3] == geo.ManifestFile {
			out = append(out, geoSetRef{Slide: parts[0], Name: parts[2], Base: prefix + parts[0] + "/geo/" + parts[2]})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Slide != out[j].Slide {
			return out[i].Slide < out[j].Slide
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

// findGeoSet is the set of a call, by its name and, when several slides have one so named, its slide
func (s *Service) findGeoSet(ctx context.Context, c *call) (geoSetRef, *geo.Manifest, error) {
	if strings.TrimSpace(c.Set) == "" {
		return geoSetRef{}, nil, fmt.Errorf("name the geo set (list-geo-sets gives them)")
	}
	sets, err := s.geoSets(ctx, c)
	if err != nil {
		return geoSetRef{}, nil, err
	}
	var found []geoSetRef
	var names []string
	for _, r := range sets {
		names = append(names, r.Slide+"/"+r.Name)
		if strings.EqualFold(r.Name, c.Set) && (c.Slide == "" || r.Slide == c.Slide) {
			found = append(found, r)
		}
	}
	switch {
	case len(found) == 0 && len(sets) == 0:
		return geoSetRef{}, nil, fmt.Errorf("the slides of the digital twin have no geo sets")
	case len(found) == 0:
		return geoSetRef{}, nil, fmt.Errorf("no geo set %q; there are (slide/set): %s", c.Set, strings.Join(names, ", "))
	case len(found) > 1:
		var slides []string
		for _, r := range found {
			slides = append(slides, r.Slide)
		}
		return geoSetRef{}, nil, fmt.Errorf("several slides have a geo set %q (%s): name the slide", c.Set, strings.Join(slides, ", "))
	}
	ref := found[0]
	data, ok, err := s.geoStore.GetObject(ctx, ref.Base+"/"+geo.ManifestFile)
	if err != nil || !ok {
		return geoSetRef{}, nil, fmt.Errorf("the geo set %s cannot be read now", ref.Name)
	}
	m, err := geo.ReadManifest(data)
	if err != nil {
		return geoSetRef{}, nil, err
	}
	return ref, m, nil
}

// geoReader reads the columns of a set, its files from the cache
type geoReader struct {
	s   *Service
	ref geoSetRef
	m   *geo.Manifest
}

func (r geoReader) column(ctx context.Context, column string, t int) ([]float32, error) {
	f, ok := r.m.FileOf(t)
	if !ok {
		return nil, fmt.Errorf("the geo set has no time %d", t)
	}
	if f.Bytes > geoMaxFileBytes {
		return nil, fmt.Errorf("the file %s of the geo set is too large to read here (%d MB)", f.Name, f.Bytes>>20)
	}
	key := r.ref.Base + "/" + r.m.Path + "/" + f.Name
	data, ok := r.s.geoFiles.get(key)
	if !ok {
		var found bool
		var err error
		data, found, err = r.s.geoStore.GetObject(ctx, key)
		if err != nil || !found {
			return nil, fmt.Errorf("the file %s of the geo set cannot be read now", f.Name)
		}
		r.s.geoFiles.put(key, data)
	}
	return r.m.ReadColumn(ctx, data, column, t)
}

// geoVariables are the variables of a call: the one named, or all
func geoVariables(m *geo.Manifest, name string) ([]geo.Variable, error) {
	if strings.TrimSpace(name) == "" {
		return m.Variables, nil
	}
	var names []string
	for _, v := range m.Variables {
		if strings.EqualFold(v.Name, name) {
			return []geo.Variable{v}, nil
		}
		names = append(names, v.Name)
	}
	return nil, fmt.Errorf("the geo set has no variable %q; it has: %s", name, strings.Join(names, ", "))
}

// geoTimes are the times of a set
func geoTimes(m *geo.Manifest) []time.Time {
	out := make([]time.Time, len(m.Times))
	for k, text := range m.Times {
		out[k], _ = time.Parse(time.RFC3339, text)
	}
	return out
}

// nearestTime is the time of the set nearest to at
func nearestTime(times []time.Time, at time.Time) int {
	best := 0
	for k, t := range times {
		if t.Sub(at).Abs() < times[best].Sub(at).Abs() {
			best = k
		}
	}
	return best
}

// geoTimeOf reads a time of a call ("now+6h", "now/d", a date…), in its time zone
func geoTimeOf(text string, now time.Time, loc *time.Location) (time.Time, error) {
	t, err := timeparser.NewGrafanaTimeParserAt(now, loc).Parse(strings.TrimSpace(text))
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid time %q: use e.g. now, now+6h, now+1d/d or 2026-12-24T15:00:00", text)
	}
	return t.UTC(), nil
}

// geoTimeRange are the indexes of the times of a set a call takes: at (the nearest), from–to, or all
func (s *Service) geoTimeRange(c *call, times []time.Time) ([]int, error) {
	loc, err := chartLocation(c.Timezone)
	if err != nil {
		return nil, err
	}
	now := s.now()
	if c.At != "" {
		at, err := geoTimeOf(c.At, now, loc)
		if err != nil {
			return nil, err
		}
		return []int{nearestTime(times, at)}, nil
	}
	if c.From == "" && c.To == "" {
		all := make([]int, len(times))
		for k := range all {
			all[k] = k
		}
		return all, nil
	}
	from, to := times[0], times[len(times)-1]
	if c.From != "" {
		if from, err = geoTimeOf(c.From, now, loc); err != nil {
			return nil, err
		}
	}
	if c.To != "" {
		if to, err = geoTimeOf(c.To, now, loc); err != nil {
			return nil, err
		}
	}
	var out []int
	for k, t := range times {
		if !t.Before(from) && !t.After(to) {
			out = append(out, k)
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("the geo set has no time from %s to %s; it goes from %s to %s", from.Format(time.RFC3339),
			to.Format(time.RFC3339), times[0].Format(time.RFC3339), times[len(times)-1].Format(time.RFC3339))
	}
	return out, nil
}

// thin keeps at most n of the indexes, evenly, with the first and the last
func thin(idx []int, n int) []int {
	if len(idx) <= n {
		return idx
	}
	out := make([]int, 0, n)
	for k := range n {
		out = append(out, idx[k*(len(idx)-1)/(n-1)])
	}
	return out
}

// GeoSetInfo is a set as geo_sets lists it
type GeoSetInfo struct {
	Slide       string          `json:"slide"`
	Name        string          `json:"name"`
	Source      string          `json:"source,omitempty"`
	Issued      string          `json:"issued,omitempty"`
	Attribution string          `json:"attribution,omitempty"`
	Times       int             `json:"times"`
	First       string          `json:"first"`
	Last        string          `json:"last"`
	Variables   []GeoVariable   `json:"variables"`
	Bounds      [4]float64      `json:"bounds"` // west, south, east, north
	Grid        string          `json:"grid"`   // "nx × ny cells of dx m (crs)"
	Error       string          `json:"error,omitempty"`
	Ranges      map[string]Pair `json:"ranges,omitempty"`
}

// GeoVariable is a variable of a set
type GeoVariable struct {
	Name  string `json:"name"`
	Units string `json:"units,omitempty"`
	Kind  string `json:"kind"`
}

// Pair is a minimum and a maximum
type Pair [2]float64

func gridText(g geo.Grid) string {
	if g.CRS == geo.LonLat {
		return fmt.Sprintf("%d × %d cells of %g° × %g°", g.Nx, g.Ny, g.Dx, g.Dy)
	}
	return fmt.Sprintf("%d × %d cells of %g × %g m (%s)", g.Nx, g.Ny, g.Dx, g.Dy, g.CRS)
}

func (s *Service) handleGeoSets(w http.ResponseWriter, r *http.Request) {
	c, ok := s.readCall(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), geoCallTimeout)
	defer cancel()
	sets, err := s.geoSets(ctx, c)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var out []GeoSetInfo
	for _, ref := range sets {
		if c.Slide != "" && ref.Slide != c.Slide {
			continue
		}
		if len(out) == geoMaxSets {
			break
		}
		info := GeoSetInfo{Slide: ref.Slide, Name: ref.Name}
		data, found, err := s.geoStore.GetObject(ctx, ref.Base+"/"+geo.ManifestFile)
		var m *geo.Manifest
		if err == nil && found {
			m, err = geo.ReadManifest(data)
		}
		if m == nil {
			info.Error = "its manifest cannot be read"
			out = append(out, info)
			continue
		}
		info.Source, info.Issued, info.Attribution = m.Source, m.Issued, m.Attribution
		info.Times, info.First, info.Last = len(m.Times), m.Times[0], m.Times[len(m.Times)-1]
		info.Bounds, info.Grid = m.Bounds, gridText(m.Grid)
		info.Ranges = map[string]Pair{}
		for _, v := range m.Variables {
			info.Variables = append(info.Variables, GeoVariable{Name: v.Name, Units: v.Units, Kind: v.Kind})
			if v.Kind != geo.Vector {
				if rg, ok := m.Ranges[v.Name]; ok {
					info.Ranges[v.Name] = Pair(rg)
				}
			}
		}
		out = append(out, info)
	}
	if out == nil {
		out = []GeoSetInfo{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sets": out})
}

// geoPoint is the point of a call: lon and lat, or an asset of the group
func (s *Service) geoPoint(c *call) (lon, lat float64, name string, err error) {
	if c.Lon != nil && c.Lat != nil {
		return *c.Lon, *c.Lat, "", nil
	}
	if c.Lon != nil || c.Lat != nil {
		return 0, 0, "", fmt.Errorf("give lon and lat together, or an asset")
	}
	a, err := resolveAsset(s.groupAssets(c), c.Asset, c.dtDescription)
	if err != nil {
		return 0, 0, "", err
	}
	if a.Nature == "conceptual" {
		return 0, 0, "", fmt.Errorf("the asset %s is conceptual (the frame of a content): it has no position; give lon and lat", a.name())
	}
	if a.Lon == 0 && a.Lat == 0 {
		return 0, 0, "", fmt.Errorf("the asset %s has no location", a.name())
	}
	return a.Lon, a.Lat, a.name(), nil
}

// GeoPointRow is the values at a point at a time: a scalar by its name, a vector as <name>_speed and
// <name>_direction (the direction it comes from, degrees from the north, as a wind) and, for a current that flows,
// <name>_towards
type GeoPointRow struct {
	Time   string              `json:"time"`
	Values map[string]*float64 `json:"values"` // nil: no value there
}

func rounded(x float64) *float64 {
	if math.IsNaN(x) || math.IsInf(x, 0) {
		return nil
	}
	v := math.Round(x*1000) / 1000
	return &v
}

func (s *Service) handleGeoPoint(w http.ResponseWriter, r *http.Request) {
	c, ok := s.readCall(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), geoCallTimeout)
	defer cancel()
	ref, m, err := s.findGeoSet(ctx, c)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	lon, lat, asset, err := s.geoPoint(c)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	variables, err := geoVariables(m, c.Variable)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	fi, fj, inside := m.Grid.Index(lon, lat)
	if !inside {
		b := m.Bounds
		writeError(w, http.StatusBadRequest, fmt.Sprintf("the point (%.5f, %.5f) is outside the geo set %s, which covers lon %.5f to %.5f and lat %.5f to %.5f",
			lon, lat, ref.Name, b[0], b[2], b[1], b[3]))
		return
	}
	times := geoTimes(m)
	idx, err := s.geoTimeRange(c, times)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	all := len(idx)
	idx = thin(idx, geoMaxSeries)
	reader := geoReader{s: s, ref: ref, m: m}
	var rows []GeoPointRow
	for _, t := range idx {
		row := GeoPointRow{Time: times[t].UTC().Format(time.RFC3339), Values: map[string]*float64{}}
		for _, v := range variables {
			var values []float64
			for _, column := range v.Columns() {
				field, err := reader.column(ctx, column, t)
				if err != nil {
					writeError(w, http.StatusBadGateway, err.Error())
					return
				}
				values = append(values, m.Grid.Bilinear(field, fi, fj))
			}
			if v.Kind == geo.Vector {
				u, vv := values[0], values[1]
				row.Values[v.Name+"_speed"] = rounded(math.Hypot(u, vv))
				row.Values[v.Name+"_direction"] = rounded(math.Mod(math.Atan2(-u, -vv)*180/math.Pi+360, 360))
			} else {
				row.Values[v.Name] = rounded(values[0])
			}
		}
		rows = append(rows, row)
	}
	var units []GeoVariable
	for _, v := range variables {
		units = append(units, GeoVariable{Name: v.Name, Units: v.Units, Kind: v.Kind})
	}
	writeJSON(w, http.StatusOK, map[string]any{"slide": ref.Slide, "set": ref.Name, "lon": lon, "lat": lat, "asset": asset,
		"variables": units, "rows": rows, "times": all, "shown": len(rows), "source": m.Source, "issued": m.Issued})
}

// geoArea is the cells of a call's area: the whole grid, a box, or a circle around a point
func (s *Service) geoArea(c *call, g geo.Grid) (cells []int, what string, err error) {
	inBox := func(lon, lat float64) bool { return true }
	what = "the whole set"
	switch {
	case len(c.Bbox) > 0:
		if len(c.Bbox) != 4 || !(c.Bbox[0] < c.Bbox[2] && c.Bbox[1] < c.Bbox[3]) {
			return nil, "", fmt.Errorf("bbox is [west, south, east, north] in degrees")
		}
		b := c.Bbox
		inBox = func(lon, lat float64) bool { return lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3] }
		what = fmt.Sprintf("the box lon %.5f to %.5f, lat %.5f to %.5f", b[0], b[2], b[1], b[3])
	case c.Radius > 0:
		lon, lat, asset, err := s.geoPoint(c)
		if err != nil {
			return nil, "", err
		}
		radius := c.Radius
		inBox = func(x, y float64) bool { return geo.Distance(lon, lat, x, y) <= radius }
		what = fmt.Sprintf("%g m around (%.5f, %.5f)", radius, lon, lat)
		if asset != "" {
			what = fmt.Sprintf("%g m around %s", radius, asset)
		}
	}
	for j := range g.Ny {
		for i := range g.Nx {
			lon, lat := g.ToLonLat(g.Center(i, j))
			if inBox(lon, lat) {
				cells = append(cells, j*g.Nx+i)
			}
		}
	}
	if len(cells) == 0 {
		return nil, "", fmt.Errorf("no cell of the geo set is in %s", what)
	}
	return cells, what, nil
}

// cellArea is the area of a cell (m²) at a latitude
func cellArea(g geo.Grid, lat float64) float64 {
	if g.CRS != geo.LonLat {
		return g.Dx * g.Dy
	}
	return geo.Distance(0, lat, g.Dx, lat) * geo.Distance(0, lat, 0, lat+g.Dy)
}

func (s *Service) handleGeoArea(w http.ResponseWriter, r *http.Request) {
	c, ok := s.readCall(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), geoCallTimeout)
	defer cancel()
	fail := func(status int, err error) { writeError(w, status, err.Error()) }
	ref, m, err := s.findGeoSet(ctx, c)
	if err != nil {
		fail(http.StatusBadRequest, err)
		return
	}
	if strings.TrimSpace(c.Variable) == "" {
		fail(http.StatusBadRequest, fmt.Errorf("name the variable to sum up"))
		return
	}
	variables, err := geoVariables(m, c.Variable)
	if err != nil {
		fail(http.StatusBadRequest, err)
		return
	}
	v := variables[0]
	over := strings.ToLower(strings.TrimSpace(c.Over))
	if over != "" && over != "max" && over != "min" && over != "mean" {
		fail(http.StatusBadRequest, fmt.Errorf("over is max, min or mean (of each cell over the times), or empty (one time)"))
		return
	}
	cells, what, err := s.geoArea(c, m.Grid)
	if err != nil {
		fail(http.StatusBadRequest, err)
		return
	}
	times := geoTimes(m)
	var idx []int
	if over == "" {
		at := s.now()
		if c.At != "" {
			loc, err := chartLocation(c.Timezone)
			if err != nil {
				fail(http.StatusBadRequest, err)
				return
			}
			if at, err = geoTimeOf(c.At, s.now(), loc); err != nil {
				fail(http.StatusBadRequest, err)
				return
			}
		}
		idx = []int{nearestTime(times, at)}
	} else if idx, err = s.geoTimeRange(c, times); err != nil {
		fail(http.StatusBadRequest, err)
		return
	}
	all := len(idx)
	idx = thin(idx, geoMaxAreaTimes)
	reader := geoReader{s: s, ref: ref, m: m}
	// the value of each cell of the area: that of the time, or the max, min or mean over the times; and when its max or min was
	value := make([]float64, len(cells))
	when := make([]int, len(cells))
	count := make([]int, len(cells))
	for k := range value {
		value[k] = math.NaN()
	}
	for _, t := range idx {
		var fields [][]float32
		for _, column := range v.Columns() {
			f, err := reader.column(ctx, column, t)
			if err != nil {
				fail(http.StatusBadGateway, err)
				return
			}
			fields = append(fields, f)
		}
		for k, cell := range cells {
			x := float64(fields[0][cell])
			if v.Kind == geo.Vector {
				x = math.Hypot(x, float64(fields[1][cell]))
			}
			if math.IsNaN(x) {
				continue
			}
			switch {
			case math.IsNaN(value[k]):
				value[k], when[k] = x, t
			case over == "max" && x > value[k], over == "min" && x < value[k]:
				value[k], when[k] = x, t
			case over == "mean":
				value[k] += x
			}
			count[k]++
		}
	}
	var n int
	var sum, area, above, aboveArea float64
	lo, hi := math.Inf(1), math.Inf(-1)
	var loCell, hiCell int
	for k, cell := range cells {
		x := value[k]
		if math.IsNaN(x) {
			continue
		}
		if over == "mean" {
			x /= float64(count[k])
			value[k] = x
		}
		_, lat := m.Grid.ToLonLat(m.Grid.Center(cell%m.Grid.Nx, cell/m.Grid.Nx))
		a := cellArea(m.Grid, lat)
		n++
		sum += x
		area += a
		if x < lo {
			lo, loCell = x, k
		}
		if x > hi {
			hi, hiCell = x, k
		}
		if c.Threshold != nil && x >= *c.Threshold {
			above++
			aboveArea += a
		}
	}
	units := v.Units
	name := v.Name
	if v.Kind == geo.Vector {
		name += " (speed)"
	}
	if n == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"slide": ref.Slide, "set": ref.Name, "variable": name, "units": units,
			"area": what, "cells": len(cells), "with_value": 0})
		return
	}
	place := func(k int) map[string]any {
		cell := cells[k]
		lon, lat := m.Grid.ToLonLat(m.Grid.Center(cell%m.Grid.Nx, cell/m.Grid.Nx))
		p := map[string]any{"value": rounded(value[k]), "lon": math.Round(lon*1e5) / 1e5, "lat": math.Round(lat*1e5) / 1e5}
		if over != "mean" {
			p["time"] = times[when[k]].UTC().Format(time.RFC3339)
		}
		return p
	}
	out := map[string]any{"slide": ref.Slide, "set": ref.Name, "variable": name, "units": units, "area": what,
		"cells": len(cells), "with_value": n, "area_m2": math.Round(area), "min": place(loCell), "max": place(hiCell),
		"mean": rounded(sum / float64(n)), "over": over, "times": all, "source": m.Source, "issued": m.Issued}
	if over == "" {
		out["time"] = times[idx[0]].UTC().Format(time.RFC3339)
	}
	if c.Threshold != nil {
		out["threshold"] = *c.Threshold
		out["cells_above"] = above
		out["area_above_m2"] = math.Round(aboveArea)
		out["fraction_above"] = rounded(above / float64(n))
	}
	writeJSON(w, http.StatusOK, out)
}
