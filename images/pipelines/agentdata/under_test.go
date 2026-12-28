package agentdata

import (
	"net/http"
	"testing"
	"time"

	"pipelines/agentdata/graphtext"
)

func TestUnderAndAssetPaths(t *testing.T) {
	s, src := newTestService(t, nil)
	root, line := "nd_root", "nd_line"
	src.graph = &graphtext.Graph{GroupId: "7", Nodes: []graphtext.Node{
		{NodeUid: root, Kind: "asset", Name: "Portal frame", AssetId: "1", AssetUid: "a1"},
		{NodeUid: line, Kind: "folder", Name: "Line 1", ParentUid: &root},
		{NodeUid: "nd_pump", Kind: "asset", Name: "Pump", AssetId: "2", AssetUid: "a2", ParentUid: &line, IsSubasset: true},
		{NodeUid: "nd_pump3", Kind: "asset", Name: "Pump", AssetId: "3", AssetUid: "a3", ParentUid: &root, IsSubasset: true},
	}}
	code, out := post(t, s, "sensors", auth(s, map[string]any{"under": "Portal frame/Line 1"}))
	sensors, _ := out["sensors"].([]any)
	if code != http.StatusOK || len(sensors) != 1 || sensors[0].(map[string]any)["uid"] != "s2" || out["under"] != "Portal frame / Line 1" {
		t.Fatalf("under the line: %d %v", code, out)
	}
	if code, out = post(t, s, "sensors", auth(s, map[string]any{"under": "current"})); code != http.StatusOK || len(out["sensors"].([]any)) != 3 {
		t.Fatalf("under the digital twin's asset: %d %v", code, out)
	}
	if code, _ = post(t, s, "sensors", auth(s, map[string]any{"under": "Line 2"})); code != http.StatusBadRequest {
		t.Fatalf("an unknown folder: %d", code)
	}
	// an asset by its path: the repeated name "Pump" is told apart by its folder
	c := &call{Request: Request{GroupID: "7", DigitalTwinID: "70"}, groupUid: "Group_test_7", dtAssetID: "1"}
	assets := s.groupAssets(c)
	if a, err := resolveAsset(assets, "Line 1/Pump"); err != nil || a.Uid != "a2" {
		t.Fatalf("by path: %+v %v", a, err)
	}
	if a, err := resolveAsset(assets, "portal frame / pump"); err != nil || a.Uid != "a3" {
		t.Fatalf("by the whole path: %+v %v", a, err)
	}
	if _, err := resolveAsset(assets, "Line 9/Pump"); err == nil {
		t.Fatal("a wrong path was found")
	}
}

func TestFolderTotals(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	at := time.Unix(0, 0)
	rows := []SensorStatistics{
		{Sensor: "speed (Taxi 1)", Field: "speed", Units: "km/h", Statistics: &Statistics{Count: 10, Avg: f(30), Min: &Point{Time: at, Value: 0}, Max: &Point{Time: at, Value: 80}}},
		{Sensor: "speed (Taxi 2)", Field: "speed", Units: "km/h", Statistics: &Statistics{Count: 30, Avg: f(50), Min: &Point{Time: at, Value: 5}, Max: &Point{Time: at, Value: 120}}},
		{Sensor: "speed (Taxi 3)", Field: "speed", Units: "km/h", Statistics: &Statistics{Count: 0}},
	}
	tot := folderTotals(rows)
	if tot.Sensors != 3 || tot.WithData != 2 || tot.Count != 40 || *tot.Avg != 45 || *tot.AvgOfAvgs != 40 ||
		tot.Max.Value != 120 || tot.MaxSensor != "speed (Taxi 2)" || tot.Min.Value != 0 || tot.MixedUnits {
		t.Fatalf("totals: %+v", tot)
	}
}
