package nodes

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"pipelines/common"
	"pipelines/logger"
	nats_pkg "pipelines/nats"
)

// memoryKV is a KV bucket in memory, with what the states of the nodes use of it.
type memoryKV struct {
	jetstream.KeyValue
	mu       sync.Mutex
	revision uint64
	entries  map[string]*memoryEntry
}

type memoryEntry struct {
	jetstream.KeyValueEntry
	value    []byte
	revision uint64
}

func (e *memoryEntry) Value() []byte    { return e.value }
func (e *memoryEntry) Revision() uint64 { return e.revision }

func (kv *memoryKV) Get(_ context.Context, key string) (jetstream.KeyValueEntry, error) {
	kv.mu.Lock()
	defer kv.mu.Unlock()
	if e, ok := kv.entries[key]; ok {
		return e, nil
	}
	return nil, jetstream.ErrKeyNotFound
}

func (kv *memoryKV) put(key string, value []byte) uint64 {
	kv.revision++
	kv.entries[key] = &memoryEntry{value: value, revision: kv.revision}
	return kv.revision
}

func (kv *memoryKV) Create(_ context.Context, key string, value []byte, _ ...jetstream.KVCreateOpt) (uint64, error) {
	kv.mu.Lock()
	defer kv.mu.Unlock()
	if _, ok := kv.entries[key]; ok {
		return 0, jetstream.ErrKeyExists
	}
	return kv.put(key, value), nil
}

func (kv *memoryKV) Update(_ context.Context, key string, value []byte, revision uint64) (uint64, error) {
	kv.mu.Lock()
	defer kv.mu.Unlock()
	if e, ok := kv.entries[key]; !ok || e.revision != revision {
		return 0, jetstream.ErrKeyExists
	}
	return kv.put(key, value), nil
}

func (kv *memoryKV) Delete(_ context.Context, key string, _ ...jetstream.KVDeleteOpt) error {
	kv.mu.Lock()
	defer kv.mu.Unlock()
	delete(kv.entries, key)
	return nil
}

type memoryKeys chan string

func (k memoryKeys) Keys() <-chan string { return k }
func (k memoryKeys) Stop() error         { return nil }

func (kv *memoryKV) ListKeys(context.Context, ...jetstream.WatchOpt) (jetstream.KeyLister, error) {
	kv.mu.Lock()
	defer kv.mu.Unlock()
	out := make(memoryKeys, len(kv.entries))
	for k := range kv.entries {
		out <- k
	}
	close(out)
	return out, nil
}

type twinManager struct {
	common.Manager
	kv         *nats_pkg.KVStore
	roles      map[string]string
	groupRoles map[string]*common.GroupRole
	answers    map[string]string // of admin_api, by path
	jobs       []map[string]any  // sent to it
	checked    []string          // the bodies of the routes of answers that are not read
	data       map[string]string // of the FEM models, by key
	invalid    string            // why CheckFemModel says that a model cannot be calculated
	log        *logger.Logger
}

func (m *twinManager) Log() *logger.Logger                            { return m.log }
func (m *twinManager) GetDigitalTwinKvStore(string) *nats_pkg.KVStore { return m.kv }
func (m *twinManager) NatsPublish(string, []byte) error               { return nil }
func (m *twinManager) GetGroupRole(_ context.Context, _ string, login string) (common.MemberRole, error) {
	return common.MemberRole{Role: m.roles[login], Group: m.groupRoles[login]}, nil
}
func (m *twinManager) CanOperateGroup(_ context.Context, _ string, login string) (bool, error) {
	return common.MemberRole{Role: m.roles[login]}.IsEditor(), nil
}
func (m *twinManager) FemJobRequest(_ context.Context, method, path string, body any) (int, []byte, error) {
	if a, ok := m.answers[method+" "+path]; ok {
		data, _ := json.Marshal(body)
		m.checked = append(m.checked, string(data))
		return 200, []byte(a), nil
	}
	if method == "POST" {
		var job map[string]any
		data, _ := json.Marshal(body)
		_ = json.Unmarshal(data, &job)
		m.jobs = append(m.jobs, job)
		return 201, []byte(`{"id": "fj_confirmed12", "state": "queued", "kind": "viewer"}`), nil
	}
	if a, ok := m.answers[path]; ok {
		return 200, []byte(a), nil
	}
	return 404, nil, nil
}

type twinPipeline struct {
	common.Pipeline
	nodes []common.Node
	wire  *common.Wire
}

func (*twinPipeline) GetGroupId() string                  { return "g" }
func (*twinPipeline) GetDigitalTwinId() string            { return "d" }
func (*twinPipeline) GetDigitalTwinUid() string           { return "D" }
func (*twinPipeline) GetDigitalTwinDescription() string   { return "An estate" }
func (*twinPipeline) GetOrgHash() string                  { return "O" }
func (*twinPipeline) GetNodeData(string) *common.NodeData { return nil }
func (p *twinPipeline) GetNodes() []common.Node           { return p.nodes }
func (p *twinPipeline) GetNodeOutputWires(uid string) [][]*common.Wire {
	if uid == "a1" {
		return [][]*common.Wire{{p.wire}}
	}
	return nil
}

// twinAgent is an agent of a digital twin with an action of each kind, and who asks it.
func twinAgent(t *testing.T) (*AiAgentNode, *twinManager, *twinPipeline, func(user string)) {
	t.Helper()
	log := logger.NewLogger()
	m := &twinManager{log: log, roles: map[string]string{"eva": "Editor", "vic": "Viewer", "ada": "Admin"}, answers: map[string]string{},
		kv: nats_pkg.NewKVStore(&memoryKV{entries: map[string]*memoryEntry{}}, log)}
	p := &twinPipeline{wire: &common.Wire{Channel: make(chan common.Message, 10)}}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	base := func(uid, typ string) BaseNode {
		return BaseNode{NodeUid: uid, Name: uid, Type: typ, Fm: m, Pipeline: p, Ctx: ctx, status: common.NodeStatusRunning}
	}
	action := func(uid string, settings map[string]any) {
		cfg, err := parseActionConfig(settings)
		if err != nil {
			t.Fatal(err)
		}
		a := &ActionNode{BaseNode: base(uid, "Action"), cfg: cfg, subject: "action.g.t"}
		a.state = newSignalState(&a.BaseNode)
		p.nodes = append(p.nodes, a)
	}
	action("a1", map[string]any{"actionName": "wind", "description": "The wind around the buildings", "effects": []any{"costly"}, "confirm": "never", "estimatedTime": "2 h",
		"parameters": []any{map[string]any{"name": "direction", "type": "number", "unit": "°", "min": 0.0, "max": 360.0, "default": 270.0}}})
	action("a2", map[string]any{"actionName": "refresh", "effects": []any{}, "confirm": "never", "minRole": "Viewer"})
	n := &AiAgentNode{BaseNode: base("ai", "AiAgent"), mcpSelected: map[string]bool{twinServer: true}}
	p.nodes = append(p.nodes, n)
	return n, m, p, func(user string) {
		n.pendingCards, n.pendingQuestion = nil, "the question"
		n.pendingUser, n.pendingSender, n.pendingAt = user, nil, time.Now()
		if user != "" {
			n.pendingSender = &common.Sender{User: user, Source: common.SenderSourceNats, At: time.Now()}
		}
	}
}

func callTwin(t *testing.T, n *AiAgentNode, name string, args map[string]any) (map[string]any, error) {
	t.Helper()
	data, _ := json.Marshal(args)
	for _, tool := range n.twinTools() {
		if tool.Name() == twinToolPrefix+name {
			text, err := tool.Execute(context.Background(), string(data))
			out := map[string]any{}
			_ = json.Unmarshal([]byte(text), &out)
			return out, err
		}
	}
	t.Fatalf("no tool %s", name)
	return nil, nil
}

func (p *twinPipeline) launched() common.Message {
	select {
	case m := <-p.wire.Channel:
		return m
	case <-time.After(200 * time.Millisecond):
		return nil
	}
}

func TestAgentActionNeedsThePerson(t *testing.T) {
	n, _, p, ask := twinAgent(t)
	ask("eva")
	// "never" in its settings does not count for an agent: the action is costly
	out, err := callTwin(t, n, "run-action", map[string]any{"action": "wind", "values": `{"direction": 90}`})
	if err != nil || out["launched"] != false {
		t.Fatalf("%v %v", out, err)
	}
	if p.launched() != nil {
		t.Fatal("launched without the person")
	}
	card := n.pendingCards[0]
	if strings.Contains(fmt.Sprint(out), card.Id) {
		t.Error("the model knows the id of the card")
	}
	if card.Title != "wind" || card.Effects[0] != "costly" || card.EstimatedTime != "2 h" || card.Values[0] != (proposalValue{"direction", "90", "°"}) {
		t.Errorf("%+v", card)
	}
	log := logger.NewLogger()
	yes := proposalAnswer{Confirm: card.Id, Accept: true}
	// another user, an invented id, one of another agent
	if r := n.answerProposal("ada", "", yes, log); r["ok"] != false {
		t.Errorf("another user confirmed it: %v", r)
	}
	if r := n.answerProposal("eva", "", proposalAnswer{Confirm: newProposalId(time.Now()), Accept: true}, log); r != nil {
		t.Errorf("%v", r)
	}
	if p.launched() != nil {
		t.Fatal("launched")
	}
	r := n.answerProposal("eva", "", yes, log)
	if r["ok"] != true || r["runId"] == "" {
		t.Fatalf("%v", r)
	}
	msg := p.launched()
	if msg == nil {
		t.Fatal("not launched")
	}
	about, _ := msg.GetPayload()["action"].(map[string]any)
	if fmt.Sprint(msg.GetPayload()["direction"]) != "90" || about["by"] != "eva" || about["via"] != "agent" || msg.GetSender().User != "eva" {
		t.Errorf("%v", msg.GetPayload())
	}
	// once
	if r := n.answerProposal("eva", "", yes, log); r["ok"] != false || !strings.Contains(fmt.Sprint(r["error"]), "already") {
		t.Errorf("%v", r)
	}
	if p.launched() != nil {
		t.Error("launched twice")
	}
}

func TestAgentActionRoles(t *testing.T) {
	n, m, p, ask := twinAgent(t)
	ask("vic")
	if _, err := callTwin(t, n, "run-action", map[string]any{"action": "wind"}); err == nil || len(n.pendingCards) != 0 {
		t.Errorf("a Viewer asked for an action of an Editor: %v", err)
	}
	// without effects nor confirmation, for a Viewer: at once
	if out, err := callTwin(t, n, "run-action", map[string]any{"action": "refresh"}); err != nil || out["ok"] != true {
		t.Errorf("%v %v", out, err)
	}
	if _, err := callTwin(t, n, "calculate-fem-model", map[string]any{"name": "frame"}); err == nil {
		t.Error("a Viewer calculates")
	}
	if _, err := callTwin(t, n, "read-tab", map[string]any{"tab": "Main"}); err == nil {
		t.Error("a Viewer reads the pipeline")
	}
	if len(m.jobs) != 0 {
		t.Error(m.jobs)
	}
	// without a verified user, nothing is launched
	ask("")
	for name, args := range map[string]map[string]any{"run-action": {"action": "refresh"}, "calculate-fem-model": {"name": "frame"}} {
		if _, err := callTwin(t, n, name, args); err == nil {
			t.Errorf("%s without a user", name)
		}
	}
	// the role is that of the moment of the press
	ask("eva")
	if _, err := callTwin(t, n, "run-action", map[string]any{"action": "wind"}); err != nil {
		t.Fatal(err)
	}
	m.roles["eva"] = "Viewer"
	if r := n.answerProposal("eva", "", proposalAnswer{n.pendingCards[0].Id, true}, logger.NewLogger()); r["ok"] != false || p.launched() != nil {
		t.Errorf("%v", r)
	}
}

func TestAgentActionErrorsAndRejection(t *testing.T) {
	n, _, p, ask := twinAgent(t)
	ask("eva")
	for _, args := range []map[string]any{
		{"action": "nothing"}, {"action": "wind", "values": `{"direction": 400}`}, {"action": "wind", "values": `{"speed": 4}`},
		{"action": "wind", "values": "270"}, {"action": "wind", "slide": "../x"},
	} {
		if _, err := callTwin(t, n, "run-action", args); err == nil {
			t.Errorf("accepted %v", args)
		}
	}
	if len(n.pendingCards) != 0 {
		t.Error("cards of what is wrong")
	}
	if _, err := callTwin(t, n, "run-action", map[string]any{"action": "wind"}); err != nil {
		t.Fatal(err)
	}
	id := n.pendingCards[0].Id
	if r := n.answerProposal("eva", "", proposalAnswer{id, false}, logger.NewLogger()); r["rejected"] != true {
		t.Errorf("%v", r)
	}
	if r := n.answerProposal("eva", "", proposalAnswer{id, true}, logger.NewLogger()); r["ok"] != false || p.launched() != nil {
		t.Errorf("launched after rejecting it: %v", r)
	}
	// at most some in an answer, and in an hour
	ask("eva")
	for i := range maxProposalsOfPrompt + 1 {
		_, err := callTwin(t, n, "run-action", map[string]any{"action": "wind"})
		if (err == nil) != (i < maxProposalsOfPrompt) {
			t.Errorf("%d: %v", i, err)
		}
	}
	made := 1 + maxProposalsOfPrompt
	for {
		ask("eva")
		if _, err := callTwin(t, n, "run-action", map[string]any{"action": "wind"}); err != nil {
			break
		}
		if made++; made > maxProposalsPerHour {
			t.Fatal("no limit in an hour")
		}
	}
	if made != maxProposalsPerHour {
		t.Errorf("%d in an hour", made)
	}
}

func TestProposalExpires(t *testing.T) {
	now := time.Now()
	p := &agentProposal{User: "eva", Card: proposalCard{Expires: now.Add(proposalTTL).UnixMilli()}}
	if _, why := p.take("eva", now.Add(proposalTTL-time.Second)); why != "" {
		t.Error(why)
	}
	if _, why := p.take("eva", now.Add(proposalTTL)); !strings.Contains(why, "expired") {
		t.Error(why)
	}
	id := newProposalId(now)
	if proposalOver(id, now.Add(proposalTTL+proposalKept-time.Minute)) || !proposalOver(id, now.Add(proposalTTL+proposalKept+time.Minute)) {
		t.Error("when it is removed")
	}
	for _, other := range []string{"rate eva", "job p1_x", "p_x", "pepe", ""} {
		if proposalOver(other, now) {
			t.Errorf("%q removed", other)
		}
	}
}

const twinModels = `[{"id": "m1", "name": "frame", "title": "The frame", "madeBy": "", "draft": null, "run": null, "version": {"version": 3, "state": "ready",
	"problems": [], "error": "", "summary": {"nodes": 5, "parameters": {"wind": {"default": 1000, "unit": "N/m", "min": 0, "max": 5000}, "gust": {"default": {"t": [0, 1], "v": [0, 1]}}}}}}]`

func TestAgentCalculatesFemModel(t *testing.T) {
	n, m, _, ask := twinAgent(t)
	m.answers["/fem_models/g/d"] = twinModels
	ask("eva")
	for _, args := range []map[string]any{{"name": "roof"}, {"name": "frame", "values": `{"snow": 1}`}, {"name": "frame", "values": `{"wind": 9000}`},
		{"name": "frame", "values": `{"wind": [1, 2]}`}, {"name": "frame", "values": `{"gust": 3}`}} {
		if _, err := callTwin(t, n, "calculate-fem-model", args); err == nil {
			t.Errorf("accepted %v", args)
		}
	}
	if _, err := callTwin(t, n, "calculate-fem-model", map[string]any{"name": "frame", "values": `{"wind": 1200}`, "slide": "s1"}); err != nil {
		t.Fatal(err)
	}
	if len(m.jobs) != 0 {
		t.Fatal("sent without the person")
	}
	card := n.pendingCards[0]
	if want := []proposalValue{{"version", "3", ""}, {"gust", "a table in time", ""}, {"wind", "1200", "N/m"}}; fmt.Sprint(card.Values) != fmt.Sprint(want) {
		t.Errorf("%v", card.Values)
	}
	r := n.answerProposal("eva", "", proposalAnswer{card.Id, true}, logger.NewLogger())
	if r["jobId"] != "fj_confirmed12" || len(m.jobs) != 1 {
		t.Fatalf("%v %v", r, m.jobs)
	}
	j := m.jobs[0]
	if j["userName"] != "eva" || j["source"] != "agent" || j["slide"] != "s1" || j["fem"] != "frame" ||
		fmt.Sprint(j["femModel"]) != "map[name:frame version:3]" || fmt.Sprint(j["parameters"]) != "map[wind:1200]" {
		t.Errorf("%v", j)
	}
	if last, err := n.lastFemJob(context.Background()); err != nil || last != "fj_confirmed12" {
		t.Errorf("%q %v", last, err)
	}
}

func TestAgentModelWaitsForThePerson(t *testing.T) {
	n, m, _, ask := twinAgent(t)
	ask("eva")
	model := map[string]any{"problem": "structural", "nodes": []any{1, 2}}
	if out, err := n.submitFemJob(context.Background(), model, "solve", 600); err != nil || out["launched"] != false || len(m.jobs) != 0 {
		t.Fatalf("%v %v %v", out, err, m.jobs)
	}
	// one too large for the KV waits in memory
	noise := make([]any, 200000)
	for i := range noise {
		noise[i] = float64(i*7919%1000003) / 999983
	}
	large := maps.Clone(model)
	large["nodes"] = noise
	if _, err := n.submitFemJob(context.Background(), large, "solve", 0); err != nil {
		t.Fatal(err)
	}
	if len(n.largeJobs) != 1 {
		t.Fatal("not in memory")
	}
	for i, card := range n.pendingCards {
		if r := n.answerProposal("eva", "", proposalAnswer{card.Id, true}, logger.NewLogger()); r["ok"] != true {
			t.Errorf("%d: %v", i, r)
		}
	}
	if len(m.jobs) != 2 || m.jobs[0]["maxSeconds"] != 600.0 || len(m.jobs[1]["model"].(map[string]any)["nodes"].([]any)) != len(noise) || len(n.largeJobs) != 0 {
		t.Errorf("%d jobs", len(m.jobs))
	}
}

func TestTwinOverviewByRole(t *testing.T) {
	n, m, _, ask := twinAgent(t)
	m.answers["/fem_models/g/d"] = twinModels
	m.answers["/viewer_layout/g/d"] = `{"layout": {"slides": [{"id": "s1", "title": "Site", "tag": "Site", "panels": [{"type": "text"}, {"type": "text"}]}]}}`
	m.answers["/digital_twin_pipeline/g/d"] = `{"tabs": [{"tabUid": "t1", "name": "Main", "class": "Operate", "enabled": true, "nodes": [
		{"nodeUid": "n1", "name": "Ask", "type": "HttpRequest", "settings": "{\"url\": \"https://x\", \"apiToken\": \"abc123\", \"headers\": [{\"key\": \"Authorization\", \"value\": \"Bearer abc123\"}]}", "wires": [[{"nodeEndUid": "n2"}]]},
		{"nodeUid": "n2", "name": "Say", "type": "Function", "settings": "{\"code\": \"` + strings.Repeat("x", 500) + `\"}", "wires": []}]}]}`
	ask("eva")
	out, err := callTwin(t, n, "overview", nil)
	if err != nil || len(out["slides"].([]any)) != 1 || len(out["fem_models"].([]any)) != 1 || len(out["pipeline_tabs"].([]any)) != 1 || len(out["actions"].([]any)) != 2 || out["not_read"] != nil {
		t.Fatalf("%v %v", out, err)
	}
	tab, err := callTwin(t, n, "read-tab", map[string]any{"tab": "main"})
	if text := fmt.Sprint(tab); err != nil || strings.Contains(text, "abc123") || !strings.Contains(text, "https://x") || !strings.Contains(text, "[Say]") || strings.Contains(text, strings.Repeat("x", 300)) {
		t.Errorf("%v %v", tab, err)
	}
	if node, err := callTwin(t, n, "read-tab", map[string]any{"tab": "Main", "node": "say"}); err != nil || !strings.Contains(fmt.Sprint(node), strings.Repeat("x", 500)) {
		t.Errorf("%v %v", node, err)
	}
	ask("vic")
	out, err = callTwin(t, n, "overview", nil)
	if err != nil || out["pipeline_tabs"] != nil || out["actions"].([]any)[1].(map[string]any)["this_user_may_launch_it"] != false {
		t.Errorf("%v %v", out, err)
	}
	ask("")
	if out, err = callTwin(t, n, "overview", nil); err != nil || out["slides"] == nil {
		t.Errorf("%v %v", out, err)
	}
}

func TestChatConfirm(t *testing.T) {
	for _, p := range []map[string]any{nil, {}, {"confirm": true}, {"confirm": ""}, {"message": "confirm"}} {
		if isChatConfirm(p) {
			t.Error(p)
		}
	}
	if !isChatConfirm(map[string]any{"confirm": "p1_x", "accept": false}) {
		t.Error("an answer")
	}
	// what pipelines knows is not taken from a request
	r, err := readActionRequest([]byte(`{"name": "wind", "by": "ada", "approvedBy": "ada", "question": "x", "via": "agent"}`))
	if err != nil || r.ApprovedBy != "" || r.Question != "" || r.Via != "" {
		t.Errorf("%+v %v", r, err)
	}
}

func TestTwinOverviewOfManyActions(t *testing.T) {
	n, m, p, ask := twinAgent(t)
	m.answers["/fem_models/g/d"] = "[]"
	for i := range 120 {
		cfg, err := parseActionConfig(map[string]any{"actionName": fmt.Sprintf("calc_%d", i), "description": strings.Repeat("It calculates. ", 20),
			"parameters": []any{map[string]any{"name": "load", "type": "number", "default": 1.0}}})
		if err != nil {
			t.Fatal(err)
		}
		p.nodes = append(p.nodes, &ActionNode{BaseNode: BaseNode{NodeUid: cfg.Name, status: common.NodeStatusRunning}, cfg: cfg})
	}
	ask("eva")
	out, err := callTwin(t, n, "overview", nil)
	if err != nil || len(out["actions"].([]any)) != 122 || out["note"] == nil {
		t.Fatalf("%v %v", out, err)
	}
	if one, err := callTwin(t, n, "overview", map[string]any{"action": "calc_7"}); err != nil || len(one["parameters"].([]any)) != 1 {
		t.Errorf("%v %v", one, err)
	}
}

// A role that the group made (docs/pestanas_pipeline.md §9): its actions are those it names, also those of an Editor but never
// those of an administrator, and it sees only its slides.
func TestGroupRoles(t *testing.T) {
	wind := actionConfig{Name: "wind", MinRole: "Editor"}
	look := actionConfig{Name: "look", MinRole: "Viewer"}
	stop := actionConfig{Name: "stop", MinRole: "Admin"}
	with := func(actions []string) common.MemberRole {
		return common.MemberRole{Role: "Viewer", Group: &common.GroupRole{Name: "Operator", Permissions: common.RolePermissions{Actions: actions}}}
	}
	for _, c := range []struct {
		who              common.MemberRole
		wind, look, stop bool
	}{
		{common.MemberRole{}, false, false, false},
		{common.MemberRole{Role: "Viewer"}, false, true, false},
		{common.MemberRole{Role: "Editor"}, true, true, false},
		{common.MemberRole{Role: "Admin"}, true, true, true},
		{with(nil), false, true, false},
		{with([]string{}), false, false, false},
		{with([]string{"wind", "stop"}), true, false, false},
	} {
		if wind.allows(c.who) != c.wind || look.allows(c.who) != c.look || stop.allows(c.who) != c.stop {
			t.Errorf("%+v: %v %v %v", c.who, wind.allows(c.who), look.allows(c.who), stop.allows(c.who))
		}
	}

	n, m, _, ask := twinAgent(t)
	m.groupRoles = map[string]*common.GroupRole{"vic": {Name: "Operator", Permissions: common.RolePermissions{SlideTags: []string{"Operation"}, Chat: true, Actions: []string{"wind"}}}}
	m.answers["/viewer_layout/g/d"] = `{"layout": {"slides": [{"id": "s1", "title": "One", "tag": "Operation"}, {"id": "s2", "title": "Hidden", "tag": "Other"}]}}`
	m.answers["/fem_models/g/d"] = `[{"id": "m1", "name": "frame", "version": {"version": 1, "state": "ready"}}]`
	ask("vic")
	out, err := callTwin(t, n, "overview", nil)
	if text := fmt.Sprint(out); err != nil || !strings.Contains(text, "One") || strings.Contains(text, "Hidden") || strings.Contains(text, "frame") || !strings.Contains(text, "Operator") {
		t.Errorf("%v %v", out, err)
	}
	if _, err := callTwin(t, n, "read-fem-model", map[string]any{"name": "frame"}); err == nil || !strings.Contains(err.Error(), "does not see") {
		t.Errorf("a FEM model: %v", err)
	}
	if _, err := callTwin(t, n, "run-action", map[string]any{"action": "refresh"}); err == nil {
		t.Error("an action that its role does not name")
	}
	if _, err := callTwin(t, n, "run-action", map[string]any{"action": "wind"}); err != nil || len(n.pendingCards) != 1 {
		t.Errorf("the action of its role: %v", err)
	}
	ask("eva")
	if out, _ := callTwin(t, n, "overview", nil); !strings.Contains(fmt.Sprint(out), "Hidden") {
		t.Errorf("an Editor: %v", out)
	}
}

// A role that starts from Editor: the agent reads and proposes only what it lets in the tabs of each class.
func TestEditorRoles(t *testing.T) {
	n, m, ask := tabAgent(t)
	m.answers["/viewer_layout/g/d"] = `{"layout": {"slides": []}}`
	m.answers["/fem_models/g/d"] = `[{"id": "m1", "name": "frame", "version": {"version": 1, "state": "ready"}}]`
	set := func(view, operate string, fem bool) {
		m.groupRoles = map[string]*common.GroupRole{"eva": {Name: "Builder", Permissions: common.RolePermissions{Chat: true, Simulators: true, FemModels: true,
			ViewTabs: view, OperateTabs: operate, FemModelsEdit: fem}}}
		ask("eva")
	}
	propose := func(args map[string]any) string {
		args["nodes"] = `[{"name": "a", "type": "Comment"}]`
		if _, err := callTwin(t, n, "propose-tab", args); err != nil {
			return err.Error()
		}
		return ""
	}
	refused := func(what, got, why string) {
		t.Helper()
		if !strings.Contains(got, why) || why == "" && got != "" {
			t.Errorf("%s: %q, want %q", what, got, why)
		}
	}

	set("edit", "see", false)
	if out, err := callTwin(t, n, "overview", nil); err != nil || !strings.Contains(fmt.Sprint(out["pipeline_tabs"]), "this_user_may_change_it:false") {
		t.Errorf("%v %v", out, err)
	}
	if _, err := callTwin(t, n, "read-tab", map[string]any{"tab": "Motions"}); err != nil {
		t.Errorf("it sees the Operate tab: %v", err)
	}
	refused("the Operate tab", propose(map[string]any{"tab": "Motions"}), "cannot change the Operate tabs")
	refused("the Operate tab as a View one", propose(map[string]any{"tab": "Motions", "class": "View"}), "cannot change the Operate tabs")
	refused("a new Operate tab", propose(map[string]any{"name": "X", "class": "Operate"}), "cannot change the Operate tabs")
	refused("a new View tab", propose(map[string]any{"name": "X"}), "")
	if _, err := callTwin(t, n, "propose-fem-change", map[string]any{"name": "frame", "changes": `[{"op": "remove", "path": "/a"}]`}); err == nil || !strings.Contains(err.Error(), "cannot change a FEM model") {
		t.Errorf("a FEM model: %v", err)
	}
	if _, err := callTwin(t, n, "calculate-fem-model", map[string]any{"name": "frame"}); err == nil || !strings.Contains(err.Error(), "send calculations") {
		t.Errorf("a calculation: %v", err)
	}

	set("see", "hidden", true)
	if out, _ := callTwin(t, n, "overview", nil); strings.Contains(fmt.Sprint(out), "Motions") {
		t.Errorf("the hidden tab: %v", out)
	}
	if _, err := callTwin(t, n, "read-tab", map[string]any{"tab": "Motions"}); err == nil || !strings.Contains(err.Error(), "there is no tab") {
		t.Errorf("the hidden tab: %v", err)
	}
	refused("any tab", propose(map[string]any{"name": "X"}), "cannot change the pipeline")
	if _, err := callTwin(t, n, "calculate-fem-model", map[string]any{"name": "frame"}); err != nil {
		t.Errorf("a calculation: %v", err)
	}
	set("hidden", "hidden", false)
	if _, err := callTwin(t, n, "read-tab", map[string]any{"tab": "Motions"}); err == nil || !strings.Contains(err.Error(), "only an Editor") {
		t.Errorf("no tabs: %v", err)
	}
}
