package nodes

import (
	"pipelines/common"
	"reflect"
	"testing"
	"time"
)

func TestSubassetSubjects(t *testing.T) {
	got := subassetSubjects([]common.Subasset{
		{AssetUid: "t1", Description: "Taxi 0123", Path: []string{"North", "Electric"}, NatsSubjects: []string{"dev2pdb.Group_g.Topic_a", ""}},
		{AssetUid: "t2", Description: "Taxi 0789", NatsSubjects: []string{"dev2pdb.Group_g.Topic_b"}},
		{AssetUid: "t3", Description: "Taxi without sensors"},
	})
	if len(got) != 2 {
		t.Fatalf("subjects %v", got)
	}
	if of := got["dev2pdb.Group_g.Topic_a"]; of.AssetUid != "t1" || !reflect.DeepEqual(of.Path, []string{"North", "Electric"}) {
		t.Fatalf("t1 %+v", of)
	}
	if got["dev2pdb.Group_g.Topic_b"].AssetUid != "t2" {
		t.Fatalf("t2 %+v", got)
	}
}

func TestWithSubasset(t *testing.T) {
	p := withSubasset(map[string]any{"latitude": 39.4, "longitude": -0.3}, subassetOfSubject{AssetUid: "t1", Description: "Taxi", Path: []string{"North"}})
	if p["assetUid"] != "t1" || p["assetDescription"] != "Taxi" || !reflect.DeepEqual(p["path"], []any{"North"}) || p["latitude"] != 39.4 {
		t.Fatalf("payload %v", p)
	}
	if p := withSubasset(nil, subassetOfSubject{AssetUid: "t2"}); p["assetUid"] != "t2" || len(p["path"].([]any)) != 0 {
		t.Fatalf("payload %v", p)
	}
}

func TestRoutePoint(t *testing.T) {
	now := time.Now()
	a := geolocationPosition{Latitude: 39.47, Longitude: -0.376, At: now}
	if !routePoint(nil, a) {
		t.Fatal("the first position is a point of the route")
	}
	still := geolocationPosition{Latitude: 39.47, Longitude: -0.376, At: now.Add(time.Minute)}
	if routePoint(&a, still) {
		t.Fatal("a refresh without moving is not a point of the route")
	}
	moved := geolocationPosition{Latitude: 39.4701, Longitude: -0.376, At: now.Add(time.Minute)} // ~11 m
	if !routePoint(&a, moved) {
		t.Fatal("a position that moved is a point of the route")
	}
}

func TestDev2pdbSubjects(t *testing.T) {
	topics := map[string]map[string]*common.Topic{
		"2": {
			"dev2pdb_1":    {TopicType: "dev2pdb", GroupUid: "g", TopicUid: "a"},
			"dev2pdb_wt_1": {TopicType: "dev2pdb_wt", GroupUid: "g", TopicUid: "b"},
			"dev2dtm_1":    {TopicType: "dev2dtm", GroupUid: "g", TopicUid: "c"},
		},
		// not one of the subassets
		"9": {"dev2pdb_1": {TopicType: "dev2pdb", GroupUid: "g", TopicUid: "z"}},
	}
	got := dev2pdbSubjects([]common.Subasset{{AssetId: "2", AssetUid: "t2"}, {AssetId: "3", AssetUid: "t3"}},
		func(id string) map[string]*common.Topic { return topics[id] })
	if len(got) != 2 {
		t.Fatalf("subjects %v", got)
	}
	for _, subject := range []string{"dev2pdb.Group_g.Topic_a", "dev2pdb_wt.Group_g.Topic_b"} {
		if got[subject].AssetUid != "t2" {
			t.Fatalf("%s: %v", subject, got)
		}
	}
}
