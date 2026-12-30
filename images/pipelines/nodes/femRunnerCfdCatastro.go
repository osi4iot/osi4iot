package nodes

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The heights of the buildings of Spain, and those that OpenStreetMap lacks, for a wind around buildings (cfdCatastro; docs/cfd_viento.md §20). Few buildings
// of OpenStreetMap say how high they are; the Spanish cadastre (Dirección General del Catastro, its INSPIRE service, free
// and without a key) has the floors above the ground of each part of every building, except in the Basque Country and
// Navarre, which have cadastres of their own. A building of OpenStreetMap without a height takes the mean of the parts
// under it, by area, so that it keeps their volume: 3 m a floor, and cfdHallHeight for the parts of one floor of the
// industrial and agricultural buildings, which are halls. Its footprint stays that of OpenStreetMap. The
// parts that no building of OpenStreetMap covers are buildings that it lacks, and are added with their own footprint.
//
// They are kept in the digital twin's KV: they are part of what identifies the cases of OpenFOAM, which take hours,
// so an answer lost one day must not calculate them again with other buildings. Without an answer nor a copy no job is sent.

const (
	catastroURL = "https://ovc.catastro.meh.es/INSPIRE/wfsBU.aspx"
	// a hall of one floor
	cfdHallHeight = 8.0
	// the service takes seconds for 200 m of a town, and does not answer for 1 km in time
	catastroTile      = 200.0
	catastroMaxTiles  = 49
	catastroParallel  = 4
	catastroTries     = 3
	catastroMaxBytes  = 32 << 20
	catastroKeep      = 30 * 24 * time.Hour
	catastroMinCover  = 0.3 // of a footprint, to take its height
	catastroMaxPoints = 400 // of a footprint, to see the parts under it
	// of the buildings that OpenStreetMap lacks: m², and corners (as cfd.Building)
	catastroMinArea    = 10.0
	catastroMaxCorners = 1000
)

// catastroPart is a part of a building: its rings (the outer and the holes) in longitude and latitude, its floors above
// the ground and its use (that of its building)
type catastroPart struct {
	Id       string
	Building string
	Rings    [][][2]float64
	Floors   int
	Use      string
}

func (p *catastroPart) height() float64 {
	if p.Floors == 1 && (strings.Contains(p.Use, "industrial") || strings.Contains(p.Use, "agriculture")) {
		return cfdHallHeight
	}
	return float64(p.Floors) * cfdLevelHeight
}

// catastroKept is what is kept: the heights of the buildings of OpenStreetMap, by catastroKey, and the buildings it lacks
type catastroKept struct {
	At      time.Time          `json:"at"`
	Heights map[string]float64 `json:"heights"`
	Missing []cfdBuilding      `json:"missing"`
}

// catastroKey identifies a building of OpenStreetMap: several may have the same name
func catastroKey(b cfdBuilding) string {
	if len(b.Footprint) == 0 {
		return b.Name
	}
	return fmt.Sprintf("%s %.6f %.6f", b.Name, b.Footprint[0][0], b.Footprint[0][1])
}

// inSpain is a box around Spain: outside it the service is not asked
func inSpain(lon, lat float64) bool { return lon > -18.3 && lon < 4.5 && lat > 27.5 && lat < 43.9 }

// catastroRequest is the address of the parts (BU.BUILDINGPART) or the buildings (BU.BUILDING) of a box: south, west,
// north, east
func catastroRequest(base, kind string, box [4]float64) string {
	q := url.Values{"service": {"WFS"}, "version": {"2.0.0"}, "request": {"GetFeature"}, "typeNames": {kind}, "srsName": {"EPSG:4326"},
		"bbox": {fmt.Sprintf("%.6f,%.6f,%.6f,%.6f", box[0], box[1], box[2], box[3])}}
	return base + "?" + q.Encode()
}

type catastroFeatures struct {
	XMLName xml.Name
	Error   string `xml:"Exception>ExceptionText"`
	Members []struct {
		Part struct {
			Id     string `xml:"inspireId>Identifier>localId"`
			Floors string `xml:"numberOfFloorsAboveGround"`
			Rings  []struct {
				Outer string   `xml:"exterior>LinearRing>posList"`
				Holes []string `xml:"interior>LinearRing>posList"`
			} `xml:"geometry>BuildingGeometry>geometry>Surface>patches>PolygonPatch"`
		} `xml:"BuildingPart"`
		Building struct {
			Id  string `xml:"inspireId>Identifier>localId"`
			Use string `xml:"currentUse"`
		} `xml:"Building"`
	} `xml:"featureMember"`
}

// readCatastro reads an answer of the service: the parts, and the use of each building
func readCatastro(data []byte) ([]catastroPart, map[string]string, error) {
	d := xml.NewDecoder(bytes.NewReader(data))
	d.CharsetReader = func(charset string, in io.Reader) (io.Reader, error) {
		if !strings.EqualFold(charset, "ISO-8859-1") {
			return nil, fmt.Errorf("the encoding %s is not known", charset)
		}
		b, err := io.ReadAll(in)
		if err != nil {
			return nil, err
		}
		runes := make([]rune, len(b))
		for k, c := range b {
			runes[k] = rune(c)
		}
		return strings.NewReader(string(runes)), nil
	}
	var f catastroFeatures
	if err := d.Decode(&f); err != nil {
		return nil, nil, fmt.Errorf("the answer of the Catastro: %w", err)
	}
	switch f.XMLName.Local {
	case "ExceptionReport":
		// how it says that there is nothing there
		if strings.Contains(strings.ToLower(f.Error), "no records") {
			return nil, nil, nil
		}
		return nil, nil, fmt.Errorf("the Catastro answered: %.200s", strings.TrimSpace(f.Error))
	case "FeatureCollection":
	default:
		return nil, nil, fmt.Errorf("the Catastro answered something else: <%s>", f.XMLName.Local)
	}
	var parts []catastroPart
	uses := map[string]string{}
	for _, m := range f.Members {
		if m.Building.Id != "" {
			uses[m.Building.Id] = strings.TrimSpace(m.Building.Use)
		}
		floors, err := strconv.Atoi(strings.TrimSpace(m.Part.Floors))
		if m.Part.Id == "" || err != nil {
			continue
		}
		building, _, _ := strings.Cut(m.Part.Id, "_part")
		for _, patch := range m.Part.Rings {
			outer := catastroRing(patch.Outer)
			if len(outer) < 3 {
				continue
			}
			rings := [][][2]float64{outer}
			for _, h := range patch.Holes {
				if hole := catastroRing(h); len(hole) >= 3 {
					rings = append(rings, hole)
				}
			}
			parts = append(parts, catastroPart{Id: m.Part.Id, Building: building, Rings: rings, Floors: floors})
		}
	}
	return parts, uses, nil
}

// catastroRing reads "lat lon lat lon …" as longitudes and latitudes
func catastroRing(text string) [][2]float64 {
	fields := strings.Fields(text)
	var out [][2]float64
	for k := 0; k+1 < len(fields); k += 2 {
		lat, err1 := strconv.ParseFloat(fields[k], 64)
		lon, err2 := strconv.ParseFloat(fields[k+1], 64)
		if err1 != nil || err2 != nil {
			return nil
		}
		out = append(out, [2]float64{lon, lat})
	}
	return out
}

// boxOf is west, south, east, north
func boxOf(ring [][2]float64) [4]float64 {
	b := [4]float64{math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)}
	for _, p := range ring {
		b[0], b[1], b[2], b[3] = math.Min(b[0], p[0]), math.Min(b[1], p[1]), math.Max(b[2], p[0]), math.Max(b[3], p[1])
	}
	return b
}

// heightsFrom is the height of each building by the parts under it: the mean of those of one floor or more (the others
// are yards and pools) at points spread over its footprint; none where they cover less than catastroMinCover of it
func heightsFrom(buildings []cfdBuilding, parts []catastroPart) map[string]float64 {
	boxes := make([][4]float64, len(parts))
	for k := range parts {
		boxes[k] = boxOf(parts[k].Rings[0])
	}
	out := map[string]float64{}
	for _, b := range buildings {
		if len(b.Footprint) < 3 {
			continue
		}
		box := boxOf(b.Footprint)
		var near []int
		for k, p := range boxes {
			if p[0] <= box[2] && p[2] >= box[0] && p[1] <= box[3] && p[3] >= box[1] {
				near = append(near, k)
			}
		}
		if len(near) == 0 {
			continue
		}
		n := int(math.Sqrt(catastroMaxPoints))
		inside, covered, sum := 0, 0, 0.0
		for j := range n {
			for i := range n {
				x := box[0] + (float64(i)+0.5)/float64(n)*(box[2]-box[0])
				y := box[1] + (float64(j)+0.5)/float64(n)*(box[3]-box[1])
				if !inPolygon(b.Footprint, x, y) {
					continue
				}
				inside++
				for _, k := range near {
					in := inPolygon(parts[k].Rings[0], x, y)
					for _, hole := range parts[k].Rings[1:] {
						in = in && !inPolygon(hole, x, y)
					}
					if in && parts[k].Floors > 0 {
						covered++
						sum += parts[k].height()
						break
					}
				}
			}
		}
		if covered > 0 && float64(covered) >= catastroMinCover*float64(inside) {
			out[catastroKey(b)] = math.Round(sum/float64(covered)*10) / 10
		}
	}
	return out
}

// missingFrom is the parts of one floor or more that the buildings of OpenStreetMap do not have (they cover less than half
// of them), each a building of its own height, with the centre within a radius of a point. Their courtyards are filled, as
// those of the buildings of OpenStreetMap; those of less than catastroMinArea are left out.
func missingFrom(lon, lat, radius float64, buildings []cfdBuilding, parts []catastroPart) []cfdBuilding {
	var out []cfdBuilding
	mx, my := 111_320*math.Cos(lat*math.Pi/180), 111_000.0
	for _, p := range parts {
		ring := p.Rings[0]
		if p.Floors < 1 || len(ring) > catastroMaxCorners {
			continue
		}
		area, sx, sy := 0.0, 0.0, 0.0
		for k, a := range ring {
			b := ring[(k+1)%len(ring)]
			area += ((a[0]-lon)*(b[1]-lat) - (b[0]-lon)*(a[1]-lat)) * mx * my / 2
			sx, sy = sx+a[0]/float64(len(ring)), sy+a[1]/float64(len(ring))
		}
		if math.Abs(area) < catastroMinArea || math.Hypot((sx-lon)*mx, (sy-lat)*my) > radius {
			continue
		}
		b := cfdBuilding{Name: p.Id, Height: p.height(), From: heightCatastroBuilding}
		for _, q := range ring {
			// a centimetre, to keep them short
			b.Footprint = append(b.Footprint, [2]float64{math.Round(q[0]*1e7) / 1e7, math.Round(q[1]*1e7) / 1e7})
		}
		out = append(out, b)
	}
	return withoutKnown(out, buildings)
}

// withoutKnown is the buildings of the Catastro that those of OpenStreetMap cover in less than a half
func withoutKnown(found, buildings []cfdBuilding) []cfdBuilding {
	boxes := make([][4]float64, len(buildings))
	for k, b := range buildings {
		boxes[k] = boxOf(b.Footprint)
	}
	var out []cfdBuilding
	n := int(math.Sqrt(catastroMaxPoints))
	for _, f := range found {
		box := boxOf(f.Footprint)
		var near []int
		for k, b := range boxes {
			if b[0] <= box[2] && b[2] >= box[0] && b[1] <= box[3] && b[3] >= box[1] {
				near = append(near, k)
			}
		}
		inside, covered := 0, 0
		for j := range n {
			for i := range n {
				x := box[0] + (float64(i)+0.5)/float64(n)*(box[2]-box[0])
				y := box[1] + (float64(j)+0.5)/float64(n)*(box[3]-box[1])
				if !inPolygon(f.Footprint, x, y) {
					continue
				}
				inside++
				if slices.ContainsFunc(near, func(k int) bool { return inPolygon(buildings[k].Footprint, x, y) }) {
					covered++
				}
			}
		}
		if 2*covered < inside {
			out = append(out, f)
		}
	}
	return out
}

// catastroTiles is the boxes (south, west, north, east) of catastroTile metres that cover a circle, the nearest to its
// centre first, catastroMaxTiles at most; left is those that did not fit
func catastroTiles(lon, lat, radius float64) (tiles [][4]float64, left int) {
	dy := catastroTile / 111_000
	dx := catastroTile / (111_320 * math.Cos(lat*math.Pi/180))
	type cell struct{ i, j int }
	var cells []cell
	n := int(math.Ceil(radius/catastroTile + 0.5))
	for i := -n; i <= n; i++ {
		for j := -n; j <= n; j++ {
			// the nearest point of the tile to the centre
			x := math.Max(0, math.Abs(float64(i))-0.5) * catastroTile
			y := math.Max(0, math.Abs(float64(j))-0.5) * catastroTile
			if math.Hypot(x, y) < radius {
				cells = append(cells, cell{i, j})
			}
		}
	}
	slices.SortStableFunc(cells, func(a, b cell) int { return a.i*a.i + a.j*a.j - b.i*b.i - b.j*b.j })
	if len(cells) > catastroMaxTiles {
		cells, left = cells[:catastroMaxTiles], len(cells)-catastroMaxTiles
	}
	for _, c := range cells {
		x, y := lon+float64(c.i)*dx, lat+float64(c.j)*dy
		tiles = append(tiles, [4]float64{y - dy/2, x - dx/2, y + dy/2, x + dx/2})
	}
	return tiles, left
}

// fetchCatastro asks the parts of some boxes and the uses of their buildings, a few at once; one that fails after its
// tries is an error of all
func fetchCatastro(ctx context.Context, client *http.Client, base string, tiles [][4]float64, wait time.Duration) ([]catastroPart, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var (
		mu    sync.Mutex
		wg    sync.WaitGroup
		first error
		parts []catastroPart
		uses  = map[string]string{}
		seen  = map[string]int{} // the tile each part came with
		slots = make(chan struct{}, catastroParallel)
	)
	for k, tile := range tiles {
		for _, kind := range []string{"BU.BUILDINGPART", "BU.BUILDING"} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				select {
				case slots <- struct{}{}:
				case <-ctx.Done():
					return
				}
				defer func() { <-slots }()
				p, u, err := askCatastro(ctx, client, catastroRequest(base, kind, tile), wait)
				mu.Lock()
				defer mu.Unlock()
				if err != nil {
					if first == nil {
						first = err
						cancel()
					}
					return
				}
				// a part over the edge of a tile comes in both
				for _, x := range p {
					if from, ok := seen[x.Id]; !ok || from == k {
						seen[x.Id] = k
						parts = append(parts, x)
					}
				}
				for id, use := range u {
					uses[id] = use
				}
			}()
		}
	}
	wg.Wait()
	if first == nil {
		first = ctx.Err()
	}
	if first != nil {
		return nil, first
	}
	for k := range parts {
		parts[k].Use = uses[parts[k].Building]
	}
	return parts, nil
}

func askCatastro(ctx context.Context, client *http.Client, address string, wait time.Duration) (parts []catastroPart, uses map[string]string, err error) {
	for try := range catastroTries {
		if try > 0 {
			select {
			case <-ctx.Done():
				return nil, nil, fmt.Errorf("the Catastro did not answer in time: %w", err)
			case <-time.After(wait):
			}
		}
		var data []byte
		if data, err = getCatastro(ctx, client, address); err == nil {
			if parts, uses, err = readCatastro(data); err == nil {
				return parts, uses, nil
			}
		}
	}
	return nil, nil, err
}

func getCatastro(ctx context.Context, client *http.Client, address string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "osi4iot-pipelines")
	res, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("the Catastro could not be reached: %w", err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, catastroMaxBytes+1))
	switch {
	case err != nil:
		return nil, fmt.Errorf("the Catastro: %w", err)
	case res.StatusCode != http.StatusOK:
		return nil, fmt.Errorf("the Catastro answered %d", res.StatusCode)
	case len(data) > catastroMaxBytes:
		return nil, errors.New("the answer of the Catastro is too long")
	}
	return data, nil
}

func (n *FemRunnerNode) catastroKvKey(key string) string {
	sum := sha256.Sum256([]byte(key))
	return n.state.prefix + "_catastro." + hex.EncodeToString(sum[:8])
}

// catastroReach is how far from the centre the buildings matter: those of the job are within its area and three times
// their height
func catastroReach(c cfdConfig) float64 {
	return math.Min(c.OsmRadius, math.Ceil(math.Sqrt2*(c.Radius+100)))
}

// withCatastro is the buildings of OpenStreetMap with the height of the Catastro where theirs is not known, and the
// buildings of the Catastro that they lack. The slice given (that of the memory of the node) does not change.
func (n *FemRunnerNode) withCatastro(ctx context.Context, lon, lat, radius float64, buildings []cfdBuilding) ([]cfdBuilding, string, error) {
	if !inSpain(lon, lat) {
		return buildings, "the Catastro only has the buildings of Spain", nil
	}
	key := fmt.Sprintf("%.5f %.5f %.0f", lon, lat, radius)
	kv, err := n.GetDigitalTwinKvStore(n.GetDigitalTwinId())
	if err != nil {
		return nil, "", fmt.Errorf("the buildings of the Catastro cannot be kept: %w", err)
	}
	var kept catastroKept
	found := kv.GetValue(ctx, n.catastroKvKey(key), &kept) == nil && !kept.At.IsZero()
	note := ""
	if !found || time.Since(kept.At) > catastroKeep {
		tiles, left := catastroTiles(lon, lat, radius)
		parts, err := fetchCatastro(ctx, n.Fm.GetFunctionHttpClient(), catastroURL, tiles, 3*time.Second)
		switch {
		case err == nil:
			kept = catastroKept{At: time.Now(), Heights: heightsFrom(buildings, parts), Missing: missingFrom(lon, lat, radius, buildings, parts)}
			if err := kv.SetValue(ctx, n.catastroKvKey(key), kept); err != nil {
				n.HandleWarn("Wind around buildings: the buildings of the Catastro were not kept: " + err.Error())
			}
			if left > 0 {
				note = "the Catastro was only asked for the nearest buildings: a smaller radius takes them all"
			}
		case found:
			note = fmt.Sprintf("%v; its buildings of %s are used", err, kept.At.UTC().Format("2006-01-02"))
		default:
			return nil, "", fmt.Errorf("%w: try again later, or turn Catastro off in the node (the buildings without a height would be %g m high, and those that OpenStreetMap lacks left out)", err, cfdDefaultHeight)
		}
	}
	return kept.apply(buildings), note, nil
}

// apply gives the heights and the missing buildings to those of OpenStreetMap, which may have changed since they were kept
func (k *catastroKept) apply(buildings []cfdBuilding) []cfdBuilding {
	out := slices.Clone(buildings)
	for i := range out {
		if h, ok := k.Heights[catastroKey(out[i])]; ok && out[i].From == heightAssumed {
			out[i].Height, out[i].From = h, heightCatastro
		}
	}
	return append(out, withoutKnown(k.Missing, buildings)...)
}
