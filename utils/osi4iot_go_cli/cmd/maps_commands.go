package cmd

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/data"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/docker"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/maps"
	"github.com/spf13/cobra"
)

// The base maps of the Map panel (docs/mapas.md, §4): PMTiles archives in the bucket, under org_data/maps/ (the part
// of the bucket that browsers read with presigned URLs), each one with a <name>.json that describes it. admin_api lists
// the .json files; it is written after the archive, so a map is listed only once it is whole.
const (
	mapsPrefix = "org_data/maps/"
	// the list of the daily builds of Protomaps (OpenStreetMap, the whole planet) and where they are
	protomapsBuilds = "https://build-metadata.protomaps.dev/builds.json"
	protomapsBase   = "https://build.protomaps.com/"
	// one PutObject of AWS S3 takes at most 5 GB
	mapMaxBytes = 5 << 30
)

var mapName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,39}$`)

// mapRecord is the <name>.json beside each archive.
type mapRecord struct {
	Name string `json:"name"`
	maps.Info
	Bytes   int64  `json:"bytes"`
	Source  string `json:"source"`
	Created string `json:"created"`
}

var cmdMaps = &cobra.Command{
	Use:   "maps [add|remove NAME]",
	Short: "List, add or remove the base maps of the Map panel",
	Long: `The base maps of the Map panel of the viewer: vector tiles of OpenStreetMap in PMTiles
archives that the platform keeps in its bucket (org_data/maps/), so that the maps need no
other server. Every organization can use them.

  (none)       lists the maps
  add NAME     cuts out the box of a site from the newest daily build of Protomaps (the
               whole planet, read by ranges: only the tiles of the box are downloaded),
               or from another PMTiles archive (--source), and stores it as NAME
  remove NAME  removes the map; the Map panels that use it show no base map

  --bbox W,S,E,N  the box: longitudes west and east, latitudes south and north (degrees)
  --maxzoom Z     the last zoom of the map (15 by default: the streets and the buildings)
  --source S      the archive to cut it from: a file or an https:// address of a PMTiles v3
                  archive (by default the newest build of Protomaps)
  --file F        stores the PMTiles archive F as it is (no --bbox)

A site of a few km up to zoom 15 takes tens of MB; a region, hundreds; a whole country
like Spain, 1 to 2 GB (at most 5 GB). The maps are part of org_data, and so of the
snapshots ('osi4iot backup snapshot'). Data © OpenStreetMap contributors (ODbL), tiles of
Protomaps.

Examples:
  osi4iot maps
  osi4iot maps add valencia --bbox -0.45,39.42,-0.33,39.51
  osi4iot maps add spain --bbox -9.6,35.9,4.5,43.9 --maxzoom 14
  osi4iot maps add site --file site.pmtiles
  osi4iot maps remove valencia
`,
	Args: cobra.RangeArgs(0, 2),
	Run: func(cmd *cobra.Command, args []string) {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		defer stop()
		if len(args) == 0 {
			listMaps(ctx)
			return
		}
		if len(args) != 2 {
			exitWithError("Give the action (add or remove) and the name of the map")
		}
		action, name := args[0], args[1]
		if !mapName.MatchString(name) {
			exitWithError("The name of a map has 1 to 40 lowercase letters, digits, - and _, and begins with a letter or a digit")
		}
		switch action {
		case "add":
			flags := cmd.Flags()
			bbox, _ := flags.GetString("bbox")
			maxZoom, _ := flags.GetInt("maxzoom")
			source, _ := flags.GetString("source")
			file, _ := flags.GetString("file")
			addMap(ctx, name, bbox, maxZoom, source, file)
		case "remove":
			removeMap(ctx, name)
		default:
			exitWithError(fmt.Sprintf("Unknown action %q: use add or remove", action))
		}
	},
}

func init() {
	cmdMaps.Flags().String("bbox", "", "the box of the map: west,south,east,north (degrees)")
	cmdMaps.Flags().Int("maxzoom", 15, "the last zoom of the map")
	cmdMaps.Flags().String("source", "", "the PMTiles archive to cut the map from (a file or an https:// address)")
	cmdMaps.Flags().String("file", "", "a PMTiles archive to store as it is")
}

func openMapStore(ctx context.Context) *docker.PlatformS3 {
	dc, err := docker.GetManagerDC()
	if err != nil {
		exitWithError(fmt.Sprintf("Error reaching the swarm: %v", err))
	}
	store, err := docker.OpenPlatformS3(ctx, data.GetData(), dc, "", nil)
	if err != nil {
		exitWithError(fmt.Sprintf("Error opening the bucket: %v", err))
	}
	return store
}

func readMapRecords(ctx context.Context, store *docker.PlatformS3) []mapRecord {
	objects, err := store.List(ctx, store.Bucket(), mapsPrefix)
	if err != nil {
		exitWithError(fmt.Sprintf("Error listing the maps: %v", err))
	}
	var records []mapRecord
	for _, o := range objects {
		if !strings.HasSuffix(o.Key, ".json") || strings.Contains(strings.TrimPrefix(o.Key, mapsPrefix), "/") {
			continue
		}
		body, err := store.Get(ctx, store.Bucket(), o.Key)
		if err != nil {
			exitWithError(fmt.Sprintf("Error reading %s: %v", o.Key, err))
		}
		var r mapRecord
		raw, err := io.ReadAll(body)
		body.Close()
		if err != nil || json.Unmarshal(raw, &r) != nil {
			fmt.Fprintf(os.Stderr, "Warning: %s is not the description of a map\n", o.Key)
			continue
		}
		records = append(records, r)
	}
	sort.Slice(records, func(i, j int) bool { return records[i].Name < records[j].Name })
	return records
}

func listMaps(ctx context.Context) {
	store := openMapStore(ctx)
	defer store.Close()
	records := readMapRecords(ctx, store)
	if len(records) == 0 {
		fmt.Println("There are no base maps. Add one with 'osi4iot maps add NAME --bbox W,S,E,N'.")
		return
	}
	w := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(w, "NAME\tBOX (W,S,E,N)\tZOOMS\tSIZE\tCREATED")
	for _, r := range records {
		fmt.Fprintf(w, "%s\t%.4f,%.4f,%.4f,%.4f\t%d-%d\t%s\t%s\n", r.Name, r.Bounds[0], r.Bounds[1], r.Bounds[2], r.Bounds[3],
			r.MinZoom, r.MaxZoom, humanBytes(r.Bytes), r.Created)
	}
	w.Flush()
}

func parseBBox(text string) (maps.Bounds, error) {
	parts := strings.Split(text, ",")
	if len(parts) != 4 {
		return maps.Bounds{}, fmt.Errorf("--bbox takes four numbers: west,south,east,north")
	}
	var v [4]float64
	for i, p := range parts {
		f, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil {
			return maps.Bounds{}, fmt.Errorf("--bbox: %q is not a number", p)
		}
		v[i] = f
	}
	b := maps.Bounds{MinLon: v[0], MinLat: v[1], MaxLon: v[2], MaxLat: v[3]}
	return b, b.Valid()
}

// newestProtomapsBuild is the address of the newest daily build of the planet.
func newestProtomapsBuild(ctx context.Context) (string, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, protomapsBuilds, nil)
	req.Header.Set("User-Agent", "osi4iot-cli")
	resp, err := (&http.Client{Timeout: time.Minute}).Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("%s: %s", protomapsBuilds, resp.Status)
	}
	var builds []struct {
		Key string `json:"key"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&builds); err != nil {
		return "", fmt.Errorf("%s: %w", protomapsBuilds, err)
	}
	newest := ""
	for _, b := range builds {
		if strings.HasSuffix(b.Key, ".pmtiles") && b.Key > newest {
			newest = b.Key
		}
	}
	if newest == "" {
		return "", fmt.Errorf("%s lists no build", protomapsBuilds)
	}
	return protomapsBase + newest, nil
}

func addMap(ctx context.Context, name, bbox string, maxZoom int, source, file string) {
	if file != "" && (bbox != "" || source != "") {
		exitWithError("--file stores an archive as it is: it goes without --bbox and --source")
	}
	if file == "" && bbox == "" {
		exitWithError("Give the box of the map (--bbox W,S,E,N) or an archive to store (--file)")
	}
	if maxZoom < 0 || maxZoom > 18 {
		exitWithError("--maxzoom goes from 0 to 18")
	}

	var path string
	var record mapRecord
	if file != "" {
		src, closeSrc, err := maps.OpenSource(file)
		if err != nil {
			exitWithError(fmt.Sprintf("Error opening %s: %v", file, err))
		}
		info, err := maps.ReadInfo(ctx, src)
		closeSrc()
		if err != nil {
			exitWithError(fmt.Sprintf("%s: %v", file, err))
		}
		path, record = file, mapRecord{Info: info, Source: file}
	} else {
		box, err := parseBBox(bbox)
		if err != nil {
			exitWithError(err.Error())
		}
		if source == "" {
			if source, err = newestProtomapsBuild(ctx); err != nil {
				exitWithError(fmt.Sprintf("Error finding the newest build of Protomaps: %v", err))
			}
		}
		if n := box.TileCount(0, uint8(maxZoom)); n > maps.MaxExtractTiles {
			exitWithError(fmt.Sprintf("The box has %d tiles up to zoom %d (at most %d): make it smaller or lower --maxzoom", n, maxZoom, maps.MaxExtractTiles))
		}
		src, closeSrc, err := maps.OpenSource(source)
		if err != nil {
			exitWithError(fmt.Sprintf("Error opening %s: %v", source, err))
		}
		defer closeSrc()
		tmp, err := os.CreateTemp("", "osi4iot-map-*.pmtiles")
		if err != nil {
			exitWithError(fmt.Sprintf("Error creating a temporary file: %v", err))
		}
		defer os.Remove(tmp.Name())
		fmt.Printf("Cutting out the map from %s\n", source)
		started := time.Now()
		info, err := maps.Extract(ctx, src, box, uint8(maxZoom), tmp, mapProgress())
		closeErr := tmp.Close()
		fmt.Println()
		if err == nil {
			err = closeErr
		}
		if err != nil {
			exitWithError(fmt.Sprintf("Error cutting out the map: %v", err))
		}
		fmt.Printf("%d tiles in %s\n", info.Tiles, time.Since(started).Round(time.Second))
		path, record = tmp.Name(), mapRecord{Info: info, Source: source}
	}
	if record.TileType != "mvt" {
		exitWithError(fmt.Sprintf("The archive has tiles of type %s: the Map panel draws vector tiles (mvt)", record.TileType))
	}
	stat, err := os.Stat(path)
	if err != nil {
		exitWithError(err.Error())
	}
	if stat.Size() > mapMaxBytes {
		exitWithError(fmt.Sprintf("The map takes %s (at most %s): make the box smaller or lower --maxzoom", humanBytes(stat.Size()), humanBytes(mapMaxBytes)))
	}
	record.Name, record.Bytes, record.Created = name, stat.Size(), time.Now().UTC().Format(time.RFC3339)

	store := openMapStore(ctx)
	defer store.Close()
	f, err := os.Open(path)
	if err != nil {
		exitWithError(err.Error())
	}
	defer f.Close()
	fmt.Printf("Storing %s (%s) in the bucket\n", name, humanBytes(stat.Size()))
	if err := store.Put(ctx, store.Bucket(), mapsPrefix+name+".pmtiles", stat.Size(), f); err != nil {
		exitWithError(fmt.Sprintf("Error storing the map: %v", err))
	}
	described, _ := json.MarshalIndent(record, "", "  ")
	if err := store.Put(ctx, store.Bucket(), mapsPrefix+name+".json", int64(len(described)), bytes.NewReader(described)); err != nil {
		exitWithError(fmt.Sprintf("Error storing the description of the map: %v", err))
	}
	fmt.Printf("The map %s is ready: choose it in the settings of a Map panel.\n", name)
}

func removeMap(ctx context.Context, name string) {
	store := openMapStore(ctx)
	defer store.Close()
	found := false
	for _, r := range readMapRecords(ctx, store) {
		found = found || r.Name == name
	}
	if !found {
		exitWithError(fmt.Sprintf("There is no map %q", name))
	}
	// the description first: the map is no longer listed even if the archive could not go
	for _, key := range []string{mapsPrefix + name + ".json", mapsPrefix + name + ".pmtiles"} {
		if err := store.Delete(ctx, store.Bucket(), key); err != nil {
			exitWithError(fmt.Sprintf("Error removing the map: %v", err))
		}
	}
	fmt.Printf("The map %s was removed.\n", name)
}

// mapProgress prints how the extract goes, on one line.
func mapProgress() maps.Progress {
	var last time.Time
	return func(stage string, done, total uint64) {
		if time.Since(last) < 500*time.Millisecond && done != total {
			return
		}
		last = time.Now()
		if total > 0 {
			fmt.Printf("\r%s: %s of %s (%d%%)   ", stage, humanBytes(int64(done)), humanBytes(int64(total)), done*100/total)
		} else {
			fmt.Printf("\r%s: %d read   ", stage, done)
		}
	}
}
