package agentdata

// The data tools by the asset graph (docs/grafo_assets.md §9, stage G2d): the sensors and assets below a folder or
// an asset ("under"), and the statistics of a field over all the sensors of a folder.

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"

	"pipelines/agentdata/graphtext"
)

// at most this many sensors in the statistics of a folder (one query each)
const folderStatisticsMax = 100

// assetsUnder gives the uids of the assets below the call's Under node (the node's own asset included) and its path
func (s *Service) assetsUnder(ctx context.Context, c *call) (map[string]bool, string, error) {
	g := s.groupGraph(ctx, c.GroupID)
	if g == nil {
		return nil, "", fmt.Errorf("the asset graph of the group could not be read: leave under out")
	}
	ref := strings.TrimSpace(c.Under)
	if strings.EqualFold(ref, "current") {
		if a := digitalTwinAsset(s.groupAssets(c)); a != nil {
			ref = a.Uid
		}
	}
	n, err := graphtext.Find(g, ref)
	if err != nil {
		return nil, "", err
	}
	if n.Kind != "folder" && n.Kind != "asset" {
		return nil, "", fmt.Errorf("under is a folder or an asset; %q is a %s", n.Name, n.Kind)
	}
	return graphtext.AssetsUnder(g, n), graphtext.PathOf(g, n), nil
}

// sensorsUnder keeps the sensors of the assets below the call's Under node, or that measure one of them
func (s *Service) sensorsUnder(ctx context.Context, c *call, sensors []SensorInfo) ([]SensorInfo, string, error) {
	set, path, err := s.assetsUnder(ctx, c)
	if err != nil {
		return nil, "", err
	}
	measured := map[string]string{}
	if g := s.groupGraph(ctx, c.GroupID); g != nil {
		measured = graphtext.MeasuredAssets(g)
	}
	var out []SensorInfo
	for _, sn := range sensors {
		if set[sn.AssetUid] || set[measured[sn.Uid]] {
			out = append(out, sn)
		}
	}
	return out, path, nil
}

// SensorStatistics are the statistics of one sensor of a folder
type SensorStatistics struct {
	Sensor     string      `json:"sensor"`
	Asset      string      `json:"asset"`
	AssetPath  []string    `json:"asset_path,omitempty"`
	Field      string      `json:"field"`
	Units      string      `json:"units,omitempty"`
	Statistics *Statistics `json:"statistics"`
}

// FolderTotals are the statistics of all of them together
type FolderTotals struct {
	Sensors     int      `json:"sensors"`
	WithData    int      `json:"sensors_with_data"`
	Count       int64    `json:"count"`
	Avg         *float64 `json:"avg,omitempty"`            // of all the values (weighted by count)
	AvgOfAvgs   *float64 `json:"avg_of_sensors,omitempty"` // the mean of the sensors' averages
	Min         *Point   `json:"min,omitempty"`
	MinSensor   string   `json:"min_sensor,omitempty"`
	Max         *Point   `json:"max,omitempty"`
	MaxSensor   string   `json:"max_sensor,omitempty"`
	MixedUnits  bool     `json:"mixed_units,omitempty"`
	FieldsTaken []string `json:"fields,omitempty"`
}

// folderTotals adds up the statistics of several sensors
func folderTotals(rows []SensorStatistics) FolderTotals {
	t := FolderTotals{Sensors: len(rows)}
	var sum, sumAvgs float64
	units, fields := map[string]bool{}, map[string]bool{}
	for _, r := range rows {
		units[r.Units] = true
		fields[r.Field] = true
		st := r.Statistics
		if st == nil || st.Count == 0 || st.Avg == nil {
			continue
		}
		t.WithData++
		t.Count += st.Count
		sum += *st.Avg * float64(st.Count)
		sumAvgs += *st.Avg
		if st.Min != nil && (t.Min == nil || st.Min.Value < t.Min.Value) {
			t.Min, t.MinSensor = st.Min, r.Sensor
		}
		if st.Max != nil && (t.Max == nil || st.Max.Value > t.Max.Value) {
			t.Max, t.MaxSensor = st.Max, r.Sensor
		}
	}
	if t.Count > 0 {
		avg := sum / float64(t.Count)
		avgs := sumAvgs / float64(t.WithData)
		if !math.IsNaN(avg) {
			t.Avg, t.AvgOfAvgs = &avg, &avgs
		}
	}
	t.MixedUnits = len(units) > 1
	for f := range fields {
		t.FieldsTaken = append(t.FieldsTaken, f)
	}
	sort.Strings(t.FieldsTaken)
	return t
}

func (s *Service) handleFolderStatistics(w http.ResponseWriter, r *http.Request) {
	c, ok := s.readCall(w, r)
	if !ok {
		return
	}
	if strings.TrimSpace(c.Under) == "" {
		writeError(w, http.StatusBadRequest, "under is the folder or asset whose sensors are taken")
		return
	}
	if strings.TrimSpace(c.Field) == "" {
		writeError(w, http.StatusBadRequest, "field is the measured field (its name or label) of the sensors")
		return
	}
	from, to, err := callRange(c, s.now())
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	all, err := s.groupSensors(r.Context(), c)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	sensors, path, err := s.sensorsUnder(r.Context(), c, all)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	paths := s.cachedPaths(c.GroupID)
	descriptions := map[string]string{}
	for _, a := range s.groupAssets(c) {
		descriptions[a.Uid] = a.Description
	}
	var rows []SensorStatistics
	skipped := 0
	for _, sn := range sensors {
		if st := strings.TrimSpace(c.SensorType); st != "" && !strings.EqualFold(sn.Type, st) {
			continue
		}
		f, err := resolveField(sn, c.Field)
		if err != nil {
			skipped++ // a sensor without that field
			continue
		}
		if len(rows) == folderStatisticsMax {
			writeError(w, http.StatusBadRequest, fmt.Sprintf(
				"more than %d sensors under %s have the field %q: narrow it with a deeper folder or sensor_type", folderStatisticsMax, path, c.Field))
			return
		}
		st, err := statistics(r.Context(), s.db, c.groupUid, sn, f, from, to)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		asset := sn.AssetUid
		if d := descriptions[sn.AssetUid]; d != "" {
			asset = d + " [" + sn.AssetUid + "]"
		}
		rows = append(rows, SensorStatistics{Sensor: sn.name(), Asset: asset, AssetPath: paths[sn.AssetUid],
			Field: f.Name, Units: f.Units, Statistics: st})
	}
	if len(rows) == 0 {
		writeError(w, http.StatusBadRequest, fmt.Sprintf(
			"no sensor under %s has the field %q (%d sensors there): list-sensors with under shows their fields", path, c.Field, len(sensors)))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"under": path, "from": from, "to": to, "sensors": rows, "totals": folderTotals(rows),
		"sensors_without_the_field": skipped,
	})
}
