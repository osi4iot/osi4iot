package nodes

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/osi4iot/fem_go_lib/femmodel"

	"pipelines/common"
)

func (m *twinManager) FemModelData(_ context.Context, key string) (map[string]any, error) {
	text, ok := m.data[key]
	if !ok {
		return nil, errors.New("no " + key)
	}
	var data map[string]any
	return data, json.Unmarshal([]byte(text), &data)
}

func (m *twinManager) CheckFemModel(_ context.Context, mesh string, data map[string]any, _ string) (*femmodel.Result, error) {
	text, _ := json.Marshal(data)
	m.checked = append(m.checked, mesh+" "+string(text))
	if m.invalid != "" {
		return &femmodel.Result{State: "invalid", Problems: []femmodel.Problem{{Level: "error", Path: "loads", Message: m.invalid}}}, nil
	}
	return &femmodel.Result{State: "ready"}, nil
}

func (m *twinManager) GetTopicByTopicRef(_, _ string, ref string) *common.Topic {
	return &common.Topic{TopicType: ref, GroupUid: "g", TopicUid: "t"}
}
func (*twinPipeline) GetAssetId() string { return "a" }
func (*twinPipeline) GetOrgId() string   { return "o" }

const savedTabs = `{"tabs": [{"tabUid": "t1", "name": "Motions", "class": "Operate", "enabled": true, "revision": 4, "nodes": [
	{"nodeUid": "n1", "name": "In", "type": "Delay", "x": 30, "y": 60, "numOutputs": 1, "settings": "{\"duration\": 1}", "wires": [[{"nodeEndUid": "n2"}]]},
	{"nodeUid": "n2", "name": "Send", "type": "Delay", "x": 230, "y": 60, "numOutputs": 1, "settings": "{\"duration\": 2, \"token\": \"s3cret\"}", "wires": [[]]},
	{"nodeUid": "n3", "name": "Note", "type": "Comment", "x": 30, "y": 130, "numOutputs": 0, "settings": "{\"comment\": \"x\"}", "wires": []}]}]}`

func tabAgent(t *testing.T) (*AiAgentNode, *twinManager, func(string)) {
	n, m, _, ask := twinAgent(t)
	m.answers["/digital_twin_pipeline/g/d"] = savedTabs
	m.answers["POST /digital_twin_pipeline_check/g/d"] = `{"problem": null}`
	return n, m, ask
}

func TestProposeTabChanges(t *testing.T) {
	n, m, ask := tabAgent(t)
	ask("eva")
	out, err := callTwin(t, n, "propose-tab", map[string]any{"tab": "motions", "reason": "It filters", "remove": `["Note"]`,
		"nodes": `[{"name": "Limit", "type": "Switch", "settings": {"property": "payload.value", "rules": [{"operator": "gt", "value": "3"}], "otherwise": false}, "outputs_to": [["Send"]]},
			{"name": "In", "settings": {"duration": 5}, "outputs_to": [["Limit"]]}, {"uid": "n2", "settings": {"duration": 3}}]`})
	if err != nil || out["saved"] != false {
		t.Fatalf("%v %v", out, err)
	}
	card := n.pendingCards[0]
	p := card.Tab
	if card.Kind != proposalTab || card.Note != "It filters" || p.TabUid != "t1" || p.Revision != 4 || p.Class != "Operate" || !reflect.DeepEqual(p.Removed, []string{"n3"}) || len(p.Nodes) != 3 {
		t.Fatalf("%+v %+v", card, p)
	}
	in, send, limit := p.Nodes[0], p.Nodes[1], p.Nodes[2]
	if in.NodeUid != "n1" || in.Wires[0][0].NodeEndUid != limit.NodeUid || in.X != 30 || in.Settings["duration"] != 5.0 {
		t.Errorf("%+v", in)
	}
	if limit.NumOutputs != 1 || limit.Wires[0][0].NodeEndUid != "n2" || len(limit.NodeUid) != 32 || limit.X != 230 || limit.Y < 110 {
		t.Errorf("%+v", limit)
	}
	// the card does not carry what was there, as its secrets; what is checked is the tab whole
	text, _ := json.Marshal(card)
	if strings.Contains(string(text), "s3cret") || len(send.Settings) != 1 {
		t.Errorf("%s", text)
	}
	if len(m.checked) != 1 || !strings.Contains(m.checked[0], "s3cret") || strings.Contains(m.checked[0], `"n3"`) || !strings.Contains(m.checked[0], `"revision":4`) {
		t.Errorf("%v", m.checked)
	}
	if len(m.jobs) != 0 {
		t.Errorf("%v", m.jobs)
	}
}

func TestProposeTabRefused(t *testing.T) {
	n, m, ask := tabAgent(t)
	for user, why := range map[string]string{"vic": "only an Editor", "": "only a user of the platform"} {
		ask(user)
		if _, err := callTwin(t, n, "propose-tab", map[string]any{"name": "X", "nodes": `[{"name": "a", "type": "Comment"}]`}); err == nil || !strings.Contains(err.Error(), why) {
			t.Errorf("%q: %v", user, err)
		}
	}
	for why, args := range map[string]map[string]any{
		"not its value":             {"tab": "Motions", "nodes": `[{"name": "Send", "settings": {"token": "(hidden)"}}]`},
		"nothing changes":           {"tab": "Motions"},
		"no node \"Ghost\" to":      {"tab": "Motions", "remove": `["Ghost"]`},
		"not a node of the tab":     {"tab": "Motions", "nodes": `[{"name": "In", "outputs_to": [["Ghost"]]}]`},
		"needs its type":            {"tab": "Motions", "nodes": `[{"name": "Ghost"}]`},
		"does not change":           {"tab": "Motions", "nodes": `[{"name": "In", "type": "Switch"}]`},
		"has 1 outputs":             {"tab": "Motions", "nodes": `[{"name": "In", "outputs_to": [[], []]}]`},
		"unknown node type":         {"name": "X", "nodes": `[{"name": "a", "type": "Magic"}]`},
		"Unexpected":                {"name": "X", "nodes": `[{"name": "a", "type": "Function", "settings": {"onMessageScript": "function process(msg) { return"}}]`},
		"must define":               {"name": "X", "nodes": `[{"name": "a", "type": "Function"}]`},
		"is twice":                  {"tab": "Motions", "nodes": `[{"name": "In"}, {"uid": "n1"}]`},
		"there is no tab":           {"tab": "Ghost"},
		"a new tab needs its nodes": {"name": "X"},
	} {
		ask("eva")
		if _, err := callTwin(t, n, "propose-tab", args); err == nil || !strings.Contains(err.Error(), why) {
			t.Errorf("%s: %v", why, err)
		}
		if len(n.pendingCards) != 0 {
			t.Errorf("%s: it was proposed", why)
		}
	}
	// what admin_api says of it goes to the model
	m.answers["POST /digital_twin_pipeline_check/g/d"] = `{"problem": "The pipeline contains cycles, which is not allowed."}`
	ask("eva")
	if _, err := callTwin(t, n, "propose-tab", map[string]any{"name": "X", "nodes": `[{"name": "a", "type": "Comment"}]`}); err == nil || !strings.Contains(err.Error(), "cycles") || len(n.pendingCards) != 0 {
		t.Errorf("%v", err)
	}
}

func TestOutputsFollowTheNode(t *testing.T) {
	// a Switch of two rules with one wire, as the editor saves it
	was := &twinTab{Revision: 1, PipelineTab: common.PipelineTab{TabUid: "t", Name: "T", Class: "View", Nodes: []common.PipelineNode{
		{NodeUid: "s", Name: "S", Type: "Switch", NumOutputs: 1, Settings: `{"property": "payload.value", "rules": [{"operator": "gt", "value": "1"}], "otherwise": true}`, Wires: [][]common.WireData{{{NodeEndUid: "c"}}}},
		{NodeUid: "c", Name: "C", Type: "Comment", Settings: "{}"}}}}
	p, _, err := proposeTab(was, "", "", []askedNode{{Name: "S", OutputsTo: &[][]string{{"C"}, {"C"}}}, {Name: "F", Type: "Function", OutputsTo: &[][]string{{}, {"C"}, {"S"}}}}, nil)
	if err != nil || p.Nodes[0].NumOutputs != 2 || len(p.Nodes[0].Wires) != 2 || p.Nodes[1].NumOutputs != 3 {
		t.Errorf("%+v %v", p, err)
	}
}

func TestNewTabIsPlaced(t *testing.T) {
	asked := []askedNode{{Name: "c", Type: "Comment"}, {Name: "a", Type: "Delay", OutputsTo: &[][]string{{"b", "d"}}}, {Name: "b", Type: "Delay", OutputsTo: &[][]string{{"a"}}}, {Name: "d", Type: "Delay"}}
	p, after, err := proposeTab(nil, "New", "", asked, nil)
	if err != nil || p.Class != "View" || p.Revision != 0 || !after.Enabled {
		t.Fatalf("%+v %v", p, err)
	}
	for i, x := range p.Nodes {
		for _, y := range p.Nodes[:i] {
			if x.X == y.X && x.Y == y.Y {
				t.Errorf("%s covers %s", x.Name, y.Name)
			}
		}
	}
	if d, a := p.Nodes[3], p.Nodes[1]; d.X <= a.X {
		t.Errorf("%v %v", a, d)
	}
}

const draftModel = `[{"id": "m1", "name": "frame", "title": "", "madeBy": "", "version": {"version": 3, "state": "ready", "meshHash": "h1", "summary": {"elements": 20}}}]`

func TestProposeFemChange(t *testing.T) {
	n, m, ask := tabAgent(t)
	folder := "org_data/org_o/group_g/digitalTwin_d/fem/m1"
	m.answers["/fem_models/g/d"] = draftModel
	m.data = map[string]string{folder + "/versions/3/data.json.gz": `{"materials": {"steel": {"E": 2e11}}, "loads": [{"fz": 1}, {"fz": 2}]}`}
	ask("vic")
	change := map[string]any{"name": "frame", "reason": "Stronger", "changes": `[{"op": "replace", "path": "/materials/steel/E", "value": 2.1e11}, {"op": "remove", "path": "/loads/0"}, {"op": "add", "path": "/loads/-", "value": {"fz": 0}}]`}
	if _, err := callTwin(t, n, "propose-fem-change", change); err == nil || !strings.Contains(err.Error(), "only an Editor") {
		t.Errorf("%v", err)
	}
	ask("eva")
	if _, err := callTwin(t, n, "propose-fem-change", change); err != nil {
		t.Fatal(err)
	}
	card := n.pendingCards[0]
	if card.Kind != proposalFem || card.Fem.Base != 3 || card.Fem.Revision != "" || card.Fem.ModelId != "m1" || len(card.Fem.Changes) != 3 {
		t.Errorf("%+v", card.Fem)
	}
	if card.Values[0].Name != "/materials/steel/E" || !strings.Contains(card.Values[0].Value, " → ") || !strings.HasSuffix(card.Values[1].Value, "→ removed") || !strings.HasPrefix(card.Values[2].Value, "new: ") {
		t.Errorf("%+v", card.Values)
	}
	if m.checked[0] != folder+`/mesh/h1/mesh.json.gz {"loads":[{"fz":2},{"fz":0}],"materials":{"steel":{"E":210000000000}}}` {
		t.Errorf("%v", m.checked)
	}
	for why, text := range map[string]string{
		"is of the mesh":    `[{"op": "remove", "path": "/nodes"}]`,
		"there is no":       `[{"op": "replace", "path": "/materials/wood/E", "value": 1}]`,
		"the list has 2":    `[{"op": "replace", "path": "/loads/2", "value": 1}]`,
		"needs its value":   `[{"op": "add", "path": "/x"}]`,
		"op must be":        `[{"op": "move", "path": "/x"}]`,
		"no changes":        `[]`,
		"must begin with /": `[{"op": "remove", "path": "loads"}]`,
	} {
		ask("eva")
		if _, err := callTwin(t, n, "propose-fem-change", map[string]any{"name": "frame", "changes": text}); err == nil || !strings.Contains(err.Error(), why) {
			t.Errorf("%s: %v", why, err)
		}
	}
	ask("eva")
	m.invalid = "no supports"
	if _, err := callTwin(t, n, "propose-fem-change", change); err == nil || !strings.Contains(err.Error(), "loads: no supports") || len(n.pendingCards) != 0 {
		t.Errorf("%v", err)
	}
	// over the draft, one that could not be calculated either
	m.answers["/fem_models/g/d"] = strings.Replace(draftModel, `"madeBy": "",`, `"madeBy": "", "draft": {"version": 0, "state": "invalid", "base": 2, "revision": "r7", "meshHash": "h1"},`, 1)
	m.data[folder+"/draft/r7/data.json.gz"] = m.data[folder+"/versions/3/data.json.gz"]
	if _, err := callTwin(t, n, "propose-fem-change", change); err != nil {
		t.Fatal(err)
	}
	if f := n.pendingCards[0].Fem; f.Base != 2 || f.Revision != "r7" || !strings.Contains(n.pendingCards[0].Description, "no supports") {
		t.Errorf("%+v", n.pendingCards[0])
	}
	m.answers["/fem_models/g/d"] = strings.Replace(draftModel, `"madeBy": ""`, `"madeBy": "pipeline"`, 1)
	if _, err := callTwin(t, n, "propose-fem-change", change); err == nil || !strings.Contains(err.Error(), "the pipeline makes") {
		t.Errorf("%v", err)
	}
}

func TestReadFemData(t *testing.T) {
	n, m, ask := tabAgent(t)
	m.answers["/fem_models/g/d"] = draftModel
	m.data = map[string]string{"org_data/org_o/group_g/digitalTwin_d/fem/m1/versions/3/data.json.gz": `{"materials": {"steel": {"E": 2e11}}, "loads": [` + strings.Repeat(`{"fz": 1},`, 5000) + `{"fz": 2}]}`}
	ask("vic")
	out, err := callTwin(t, n, "read-fem-model", map[string]any{"name": "frame", "data": "/"})
	if err != nil || !strings.Contains(out["has"].(map[string]any)["loads"].(string), "5001") {
		t.Errorf("%v %v", out, err)
	}
	out, err = callTwin(t, n, "read-fem-model", map[string]any{"name": "frame", "data": "/materials/steel/E"})
	if err != nil || out["value"] != 2e11 {
		t.Errorf("%v %v", out, err)
	}
	if out, err = callTwin(t, n, "read-fem-model", map[string]any{"name": "frame", "data": "/loads"}); err != nil || out["length"] != 5001.0 {
		t.Errorf("%v %v", out, err)
	}
}
