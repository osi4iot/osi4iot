package nodes

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/osi4iot/fem_go_lib/fem"
)

// The buildings of a wind around buildings that the node fetches (femRunnerCfd.go): those of OpenStreetMap, kept in
// memory for a day by centre and radius, and the scene of a slide.

const (
	overpassURL      = "https://overpass-api.de/api/interpreter"
	overpassMaxBytes = 64 << 20
	osmKeep          = 24 * time.Hour
)

type osmBuildings struct {
	at        time.Time
	buildings []cfdBuilding
}

// osmAround is the buildings of OpenStreetMap around a point, from the memory of the node or from Overpass
func (n *FemRunnerNode) osmAround(ctx context.Context, lon, lat, radius float64) ([]cfdBuilding, error) {
	key := fmt.Sprintf("%.5f %.5f %.0f", lon, lat, radius)
	n.cfdMu.Lock()
	if got, ok := n.osm[key]; ok && time.Since(got.at) < osmKeep {
		n.cfdMu.Unlock()
		return got.buildings, nil
	}
	n.cfdMu.Unlock()
	form := url.Values{"data": {overpassQuery(lon, lat, radius)}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, overpassURL, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", "osi4iot-pipelines")
	res, err := n.Fm.GetFunctionHttpClient().Do(req)
	if err != nil {
		return nil, fmt.Errorf("OpenStreetMap (Overpass) could not be reached: %w", err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, overpassMaxBytes))
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("OpenStreetMap (Overpass) answered %d: %.200s", res.StatusCode, strings.TrimSpace(string(data)))
	}
	buildings, err := readOsmBuildings(data)
	if err != nil {
		return nil, err
	}
	n.cfdMu.Lock()
	if n.osm == nil {
		n.osm = map[string]osmBuildings{}
	}
	n.osm[key] = osmBuildings{at: time.Now(), buildings: buildings}
	n.cfdMu.Unlock()
	return buildings, nil
}

// sceneObjects reads the objects of the scene of a slide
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

// cfdPayload is the payload of a wind around buildings with its model and geo set. skip: why it is not sent (the same
// job as the last one, or sooner than the minimum interval)
func (n *FemRunnerNode) cfdPayload(payload map[string]any) (map[string]any, string, []string, error) {
	r, err := readCfdRequest(n.cfg.Cfd, payload, time.Now())
	if err != nil {
		return nil, "", nil, err
	}
	ctx, cancel := context.WithTimeout(n.Ctx, 2*time.Minute)
	defer cancel()
	c := r.c
	var warnings []string
	if r.buildings == nil {
		switch c.Source {
		case cfdSourceOsm:
			if r.buildings, err = n.osmAround(ctx, c.Lon, c.Lat, c.OsmRadius); err != nil {
				return nil, "", nil, err
			}
			r.osm = true
		case cfdSourceScene:
			slide := c.SceneSlide
			if slide == "" {
				slide = n.cfg.Slide
			}
			objects, err := n.sceneObjects(ctx, slide)
			if err != nil {
				return nil, "", nil, err
			}
			zone, south := utmOf(c.Lon, c.Lat)
			var left int
			r.surfaces, left = sceneSurfaces(objects, c, func(lon, lat float64) (float64, float64) { return lonLatToUTM(lon, lat, zone, south) })
			if left > 0 {
				warnings = append(warnings, fmt.Sprintf("%d objects of the scene left out (flat, or marked ignore)", left))
			}
		}
	}
	model, geoSet, more, err := r.cfdJob()
	if err != nil {
		return nil, "", nil, err
	}
	warnings = append(warnings, more...)
	hash := cfdHash(model, geoSet)
	n.cfdMu.Lock()
	defer n.cfdMu.Unlock()
	switch {
	case n.cfg.OnlyOnChange && hash == n.cfdHash:
		return nil, "the same buildings and winds as the last job", nil, nil
	case n.cfg.MinInterval > 0 && time.Since(n.cfdLast) < n.cfg.MinInterval:
		return nil, fmt.Sprintf("a wind was sent %s ago: the minimum interval is %s", time.Since(n.cfdLast).Round(time.Second), n.cfg.MinInterval), nil, nil
	}
	n.cfdLast, n.cfdHash = time.Now(), hash
	return map[string]any{"fem_runner_type": "cfd_wind", "cfd": model, "geo": geoSet}, "", warnings, nil
}
