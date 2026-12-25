package flows_manager

import (
	"testing"

	"pipelines/common"
)

func TestUsesAssetTopic(t *testing.T) {
	listenAll := &common.NodeData{Settings: map[string]any{"listenTo": "Topic reference", "topic": "all_dev2pdb"}}
	listenOne := &common.NodeData{Settings: map[string]any{"listenTo": "Topic reference", "topic": "dev2pdb_2"}}
	nested := &common.NodeData{Settings: map[string]any{"inputs": []any{map[string]any{"ref": "dev2dtm_1"}}}}
	for _, c := range []struct {
		name      string
		node      *common.NodeData
		ref, kind string
		want      bool
	}{
		{"all, a measurement topic", listenAll, "dev2pdb_1", "dev2pdb", true},
		{"all, one with timestamp", listenAll, "dev2pdb_1", "dev2pdb_wt", true},
		{"all, not a measurement topic", listenAll, "dev2dtm_1", "dev2dtm", false},
		{"its reference", listenOne, "dev2pdb_2", "dev2pdb", true},
		{"another reference", listenOne, "dev2pdb_1", "dev2pdb", false},
		{"nested in the settings", nested, "dev2dtm_1", "dev2dtm", true},
		{"no settings", &common.NodeData{}, "dev2pdb_1", "dev2pdb", false},
		{"no node", nil, "dev2pdb_1", "dev2pdb", false},
	} {
		if got := usesAssetTopic(c.node, c.ref, c.kind); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// A topic deleted goes from its asset too, and only it
func TestDeleteAssetRefsOfTopic(t *testing.T) {
	fm := &FlowsManager{AssetTopicsRef: common.NewShardedSyncMap(4)}
	fm.AssetTopicsRef.Store(makeAssetTopicRefKey(4, "dev2pdb_1"), &common.Topic{Id: 10})
	fm.AssetTopicsRef.Store(makeAssetTopicRefKey(4, "dev2pdb_2"), &common.Topic{Id: 11})
	fm.AssetTopicsRef.Store(makeAssetTopicRefKey(41, "dev2pdb_1"), &common.Topic{Id: 12})
	refs := fm.deleteAssetRefsOfTopic(10)
	if len(refs) != 1 || refs[0].AssetId != 4 || refs[0].TopicRef != "dev2pdb_1" {
		t.Fatalf("refs %+v", refs)
	}
	if left := fm.GetTopicsByAssetId(4); len(left) != 1 || left["dev2pdb_2"] == nil {
		t.Fatalf("left in the asset 4: %v", left)
	}
	if len(fm.GetTopicsByAssetId(41)) != 1 {
		t.Fatal("the asset 41 lost its topic")
	}
}
