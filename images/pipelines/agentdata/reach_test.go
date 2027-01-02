package agentdata

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"pipelines/agentdata/graphtext"
	"pipelines/common"
)

// An agent gives only what reaches who asks (docs/roles_por_carpetas.md): the sensors, the states and the graph.
func TestReachOfAgent(t *testing.T) {
	s, src := newTestService(t, nil)
	north, south := "nd_north", "nd_south"
	a1, a2 := "nd_a1", "nd_a2"
	src.graph = &graphtext.Graph{GroupId: "7", Nodes: []graphtext.Node{
		{NodeUid: north, Kind: "folder", Name: "North", Props: map[string]any{"note": "secret"}},
		{NodeUid: south, Kind: "folder", Name: "South"},
		{NodeUid: a1, Kind: "asset", Name: "Portal frame", AssetId: "1", AssetUid: "a1", ParentUid: &north},
		{NodeUid: a2, Kind: "asset", Name: "Hidden pump", AssetId: "2", AssetUid: "a2", ParentUid: &south},
		{NodeUid: "nd_t1", Kind: "topic", Name: "t", TopicUid: "t1", ParentUid: &a1},
		{NodeUid: "nd_t2", Kind: "topic", Name: "hidden topic", TopicUid: "t2", ParentUid: &a2},
		{NodeUid: "nd_s2", Kind: "sensor", Name: "hidden sensor", SensorUid: "s2", ParentUid: &a2},
	}, Edges: []graphtext.Edge{
		{ParentUid: north, ChildUid: a1, Relation: "contains"}, {ParentUid: south, ChildUid: a2, Relation: "contains"},
		{ParentUid: a1, ChildUid: "nd_s2", Relation: "measures"},
	}, Places: &graphtext.Places{Assets: []graphtext.PlaceAsset{{AssetId: "1"}, {AssetId: "2"}}}}

	var reach *common.Reach
	var problem error
	token := s.AgentToken("7", "70", "agent", func(context.Context) (*common.Reach, error) { return reach, problem })
	ask := func(path string, more map[string]any) (int, string) {
		body := map[string]any{"group_id": "7", "digital_twin_id": "70", "token": token}
		for k, v := range more {
			body[k] = v
		}
		code, out := post(t, s, path, body)
		return code, fmt.Sprint(out)
	}
	if code, out := ask("sensors", nil); code != http.StatusOK || !strings.Contains(out, "Pump temperature") {
		t.Fatalf("of the whole group: %d %s", code, out)
	}
	reach = common.ReachOf([]string{"a1"}, []string{"t1"})
	if code, out := ask("sensors", nil); code != http.StatusOK || !strings.Contains(out, "Load cell") || strings.Contains(out, "ump") {
		t.Fatalf("its sensors: %d %s", code, out)
	}
	for _, call := range []map[string]any{{"sensor": "s2"}, {"asset": "a2"}, {"sensor": "load (Pump)"}} {
		if code, out := ask("latest", call); code != http.StatusBadRequest || strings.Contains(out, "°C") {
			t.Errorf("latest of %v: %d %s", call, code, out)
		}
	}
	code, out := ask("asset_graph", nil)
	if code != http.StatusOK || !strings.Contains(out, "Portal frame") || !strings.Contains(out, "North") {
		t.Fatalf("its graph: %d %s", code, out)
	}
	for _, hidden := range []string{"ump", "South", "hidden", "secret", "measures"} {
		if strings.Contains(out, hidden) {
			t.Errorf("the graph has %q: %s", hidden, out)
		}
	}
	if code, _ := ask("sensors", map[string]any{"under": "South"}); code != http.StatusBadRequest {
		t.Errorf("under a hidden folder: %d", code)
	}
	problem = errors.New("no administration")
	if code, _ := ask("sensors", nil); code != http.StatusServiceUnavailable {
		t.Errorf("when it is not known: %d", code)
	}
	// the token of an agent does not serve as that of another
	if code, _ := post(t, s, "sensors", map[string]any{"group_id": "7", "digital_twin_id": "70", "token": strings.Replace(token, "agent.", "n1.", 1)}); code != http.StatusForbidden {
		t.Errorf("another agent: %d", code)
	}
}
