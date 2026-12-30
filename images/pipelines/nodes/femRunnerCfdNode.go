package nodes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/osi4iot/fem_go_lib/fem"
)

// The buildings of a wind around buildings that the node fetches (femRunnerCfd.go): those of OpenStreetMap and the
// scene of a slide. The buildings of OpenStreetMap are kept for a day by centre and radius, in the memory of the node
// and in the digital twin's KV (any replica, and after a restart); when Overpass cannot answer, an older copy serves.

const (
	overpassMaxBytes = 64 << 20
	osmKeep          = 24 * time.Hour
	// the most a copy in the KV may take (NATS takes messages of 1 MB)
	osmKvMaxBytes = 900 << 10
	// each request to a server of Overpass
	overpassRequestTimeout = 45 * time.Second
)

// the public servers of Overpass, tried in turn: the main one is often at capacity
// (https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances)
var overpassURLs = []string{
	"https://overpass-api.de/api/interpreter",
	"https://overpass.private.coffee/api/interpreter",
	"https://overpass.kumi.systems/api/interpreter",
	"https://maps.mail.ru/osm/tools/overpass/api/interpreter",
}

// the waits before each new round over the servers
var overpassWaits = []time.Duration{5 * time.Second, 20 * time.Second}

type osmBuildings struct {
	At        time.Time     `json:"at"`
	Buildings []cfdBuilding `json:"buildings"`
}

// osmKvKey is the KV key of the buildings of a centre and radius
func (n *FemRunnerNode) osmKvKey(key string) string {
	sum := sha256.Sum256([]byte(key))
	return n.state.prefix + "_osm2." + hex.EncodeToString(sum[:8])
}

// osmAround is the buildings of OpenStreetMap around a point: from the memory of the node, the digital twin's KV or
// Overpass. When Overpass fails, an older copy serves with a warning.
func (n *FemRunnerNode) osmAround(ctx context.Context, lon, lat, radius float64) ([]cfdBuilding, string, error) {
	key := fmt.Sprintf("%.5f %.5f %.0f", lon, lat, radius)
	n.cfdMu.Lock()
	got, inMemory := n.osm[key]
	n.cfdMu.Unlock()
	if inMemory && time.Since(got.At) < osmKeep {
		return got.Buildings, "", nil
	}
	kv, kvErr := n.GetDigitalTwinKvStore(n.GetDigitalTwinId())
	if kvErr == nil {
		var stored osmBuildings
		if err := kv.GetValue(ctx, n.osmKvKey(key), &stored); err == nil && stored.At.After(got.At) {
			got, inMemory = stored, true
			n.keepOsm(key, stored)
			if time.Since(stored.At) < osmKeep {
				return stored.Buildings, "", nil
			}
		}
	}
	data, err := fetchOverpass(ctx, n.Fm.GetFunctionHttpClient(), overpassURLs, overpassWaits, overpassQuery(lon, lat, radius))
	if err != nil {
		if inMemory {
			return got.Buildings, fmt.Sprintf("%v; the buildings of %s are used", err, got.At.UTC().Format("2006-01-02 15:04 UTC")), nil
		}
		return nil, "", err
	}
	buildings, err := readOsmBuildings(data)
	if err != nil {
		return nil, "", err
	}
	fresh := osmBuildings{At: time.Now(), Buildings: buildings}
	n.keepOsm(key, fresh)
	if kvErr == nil {
		if b, err := json.Marshal(fresh); err == nil && len(b) <= osmKvMaxBytes {
			if err := kv.SetValue(ctx, n.osmKvKey(key), fresh); err != nil {
				n.HandleWarn("Wind around buildings: the buildings of OpenStreetMap were not kept: " + err.Error())
			}
		}
	}
	return buildings, "", nil
}

func (n *FemRunnerNode) keepOsm(key string, b osmBuildings) {
	n.cfdMu.Lock()
	defer n.cfdMu.Unlock()
	if n.osm == nil {
		n.osm = map[string]osmBuildings{}
	}
	n.osm[key] = b
}

// fetchOverpass asks the servers of Overpass in turn, and again after each wait, until one answers. A server that
// is busy (429, 5xx) or cannot be reached passes to the next; a query it refuses (4xx) is an error at once.
func fetchOverpass(ctx context.Context, client *http.Client, urls []string, waits []time.Duration, query string) ([]byte, error) {
	form := url.Values{"data": {query}}.Encode()
	var last error
	for round := 0; round <= len(waits); round++ {
		if round > 0 {
			select {
			case <-ctx.Done():
				return nil, fmt.Errorf("OpenStreetMap (Overpass) did not answer in time: %w", last)
			case <-time.After(waits[round-1]):
			}
		}
		for _, u := range urls {
			data, retry, err := askOverpass(ctx, client, u, form)
			if err == nil {
				return data, nil
			}
			if !retry {
				return nil, err
			}
			last = err
			if ctx.Err() != nil {
				return nil, fmt.Errorf("OpenStreetMap (Overpass) did not answer in time: %w", last)
			}
		}
	}
	return nil, fmt.Errorf("no server of OpenStreetMap (Overpass) answered: %w", last)
}

// askOverpass asks one server; retry says whether another server or a later try may answer
func askOverpass(ctx context.Context, client *http.Client, u, form string) ([]byte, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, overpassRequestTimeout)
	defer cancel()
	host := u
	if p, err := url.Parse(u); err == nil {
		host = p.Host
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, strings.NewReader(form))
	if err != nil {
		return nil, false, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", "osi4iot-pipelines")
	res, err := client.Do(req)
	if err != nil {
		return nil, true, fmt.Errorf("%s could not be reached: %w", host, err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, overpassMaxBytes))
	if err != nil {
		return nil, true, fmt.Errorf("%s: %w", host, err)
	}
	if res.StatusCode != http.StatusOK {
		retry := res.StatusCode == http.StatusTooManyRequests || res.StatusCode >= 500
		return nil, retry, fmt.Errorf("%s answered %d: %.120s", host, res.StatusCode, strings.TrimSpace(string(data)))
	}
	if !json.Valid(data) {
		// a server at capacity may answer 200 with a page of HTML
		return nil, true, fmt.Errorf("%s answered something that is not JSON: %.120s", host, strings.TrimSpace(string(data)))
	}
	return data, false, nil
}

func (n *FemRunnerNode) sceneObjects(ctx context.Context, slide string) ([]sceneObject, error) {
	file, data, err := n.Fm.SlideScene(ctx, n.GetGroupId(), n.GetDigitalTwinId(), slide)
	switch {
	case err != nil:
		return nil, fmt.Errorf("the scene of the slide %s could not be read: %s", slide, strings.TrimSpace(err.Error()))
	case file == "":
		return nil, fmt.Errorf("the slide %s has no 3D scene", slide)
	case !strings.EqualFold(path.Ext(file), ".glb"):
		return nil, fmt.Errorf("the scene of the slide %s is not a .glb", slide)
	case len(data) > femSceneMaxBytes:
		return nil, fmt.Errorf("the scene of the slide has %d MB: at most %d MB are read", len(data)>>20, femSceneMaxBytes>>20)
	}
	meshes, err := fem.ReadSceneMeshes(data)
	if err != nil {
		return nil, fmt.Errorf("the scene of the slide %s: %w", slide, err)
	}
	out := make([]sceneObject, len(meshes))
	for k, m := range meshes {
		out[k] = sceneObject{Name: m.Name, Extras: m.Extras, Points: m.Points, Triangles: m.Triangles}
	}
	return out, nil
}

// cfdDrawn is why payload.cfd.draw sends no job
const cfdDrawn = "the geometry was left in the slide of the calculation model, without calculating"

// cfdPayload is the payload of a wind around buildings with its model and geo set, and where the heights of its buildings
// come from. skip: why it is not sent (the same
// job as the last one, or sooner than the minimum interval)
func (n *FemRunnerNode) cfdPayload(payload map[string]any) (map[string]any, *heightCounts, string, []string, error) {
	r, err := readCfdRequest(n.cfg.Cfd, payload, time.Now())
	if err != nil {
		return nil, nil, "", nil, err
	}
	ctx, cancel := context.WithTimeout(n.Ctx, 4*time.Minute) // OpenStreetMap and up to catastroMaxTiles of the Catastro
	defer cancel()
	c := r.c
	var warnings []string
	// payload.cfd.buildings replaces the buildings of the source, and so the scenes with the source scene
	scenes := c.Scenes
	if r.buildings != nil && c.Source == cfdSourceScene {
		scenes = nil
	}
	if r.buildings == nil {
		switch c.Source {
		case cfdSourceOsm:
			var stale string
			if r.buildings, stale, err = n.osmAround(ctx, c.Lon, c.Lat, c.OsmRadius); err != nil {
				return nil, nil, "", nil, err
			}
			if stale != "" {
				warnings = append(warnings, stale)
			}
			r.osm = true
			if c.Catastro {
				var note string
				if r.buildings, note, err = n.withCatastro(ctx, c.Lon, c.Lat, catastroReach(c), r.buildings); err != nil {
					return nil, nil, "", nil, err
				}
				if note != "" {
					warnings = append(warnings, note)
				}
			}
			r.buildings = withExtra(r.buildings, r.extra)
		case cfdSourceScene:
			r.buildings = r.extra
		}
	}
	// the scenes: the buildings of the source scene, added to the others
	zone, south := utmOf(c.Lon, c.Lat)
	toUTM := func(lon, lat float64) (float64, float64) { return lonLatToUTM(lon, lat, zone, south) }
	for _, sc := range scenes {
		slide := sc.Slide
		if slide == "" {
			slide = n.cfg.Slide
		}
		if slide == c.ModelSlide {
			return nil, nil, "", nil, fmt.Errorf("the slide %s has a scene of the buildings: the calculation model would take its place", slide)
		}
		objects, err := n.sceneObjects(ctx, slide)
		if err != nil {
			return nil, nil, "", nil, err
		}
		surfaces, grounds, left := sceneSurfaces(objects, sc, toUTM)
		for k := range surfaces {
			surfaces[k].Slide = slide
		}
		r.surfaces, r.grounds = append(r.surfaces, surfaces...), append(r.grounds, grounds...)
		if left > 0 {
			warnings = append(warnings, fmt.Sprintf("%d objects of the scene of %s left out (flat, or marked ignore)", left, slide))
		}
	}
	if c.TerrainSet != "" {
		terrain, err := n.readTerrain(ctx, c.TerrainSet, c.TerrainVariable)
		if err != nil {
			return nil, nil, "", nil, err
		}
		r.terrain = &terrain
	}
	if r.comfort {
		if r.climate, err = n.climateAt(ctx, c.Lon, c.Lat, c.ComfortYears); err != nil {
			return nil, nil, "", nil, err
		}
	}
	model, geoSet, more, err := r.cfdJob()
	if err != nil {
		return nil, nil, "", nil, err
	}
	warnings = append(warnings, more...)
	heights := countHeights(r.from)
	heights.analysed = r.analysedOf(model)
	if heights.Assumed > 0 {
		warnings = append(warnings, fmt.Sprintf("%d of the %d buildings have no height in their data: they are taken as %g m high", heights.Assumed, heights.Total, cfdDefaultHeight))
	}
	if r.mesh {
		// the slide keeps what it shows until the mesh is there; the minimum interval and the last wind are not for it
		return r.meshPayload(model, geoSet), &heights, "", warnings, nil
	}
	if c.ModelSlide != "" {
		if heights.domain, err = n.drawCfdModel(ctx, c.ModelSlide, model, r); err != nil {
			if r.draw {
				return nil, nil, "", nil, err
			}
			warnings = append(warnings, err.Error())
		}
	}
	if r.draw {
		return nil, &heights, cfdDrawn, warnings, nil
	}
	hash := cfdHash(model, geoSet)
	n.cfdMu.Lock()
	defer n.cfdMu.Unlock()
	switch {
	case n.cfg.OnlyOnChange && hash == n.cfdHash:
		return nil, &heights, "the same buildings and winds as the last job", nil, nil
	case n.cfg.MinInterval > 0 && time.Since(n.cfdLast) < n.cfg.MinInterval:
		return nil, &heights, fmt.Sprintf("a wind was sent %s ago: the minimum interval is %s", time.Since(n.cfdLast).Round(time.Second), n.cfg.MinInterval), nil, nil
	}
	n.cfdLast, n.cfdHash = time.Now(), hash
	return map[string]any{"fem_runner_type": "cfd_wind", "cfd": model, "geo": geoSet}, &heights, "", warnings, nil
}
