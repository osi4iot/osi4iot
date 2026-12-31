package flows_manager

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"pipelines/common"
	"pipelines/logger"
	"pipelines/message"
)

const testTwin = "dt1"

func testPipeline(t *testing.T, tabs []common.PipelineTab) *Pipeline {
	t.Helper()
	fm := &FlowsManager{
		log:                  logger.NewLogger(),
		ReplicaIndex:         1,
		Topics:               common.NewShardedSyncMap(4),
		AssetTopicsRef:       common.NewShardedSyncMap(4),
		DigitalTwinTopicsRef: common.NewShardedSyncMap(4),
		DigitalTwins:         common.NewShardedSyncMap(4),
		Orgs:                 common.NewShardedSyncMap(4),
		Groups:               common.NewShardedSyncMap(4),
		Assets:               common.NewShardedSyncMap(4),
	}
	for _, ref := range []string{"dtmlog", "state2sim"} {
		fm.DigitalTwinTopicsRef.Store(makeDigitalTwinTopicRefKey(testTwin, ref), &common.Topic{TopicType: ref, GroupUid: "g", TopicUid: ref})
	}
	p := &Pipeline{
		DigitalTwinId:     testTwin,
		Fm:                fm,
		NodesData:         map[string]*common.NodeData{},
		Wires:             map[string]*common.Wire{},
		Nodes:             map[string]common.Node{},
		NodeOutputWires:   map[string][][]*common.Wire{},
		NodeInputWires:    map[string][]*common.Wire{},
		NodeOutputByIndex: map[string][]*common.Wire{},
		tabStatus:         map[string]common.PipelineStatus{},
	}
	if problems := p.addTabs(context.Background(), tabs); len(problems) > 0 {
		t.Fatal(problems)
	}
	t.Cleanup(func() { p.stopNodes(context.Background(), p.getNodesSnapshot()) })
	return p
}

func testTabs(t *testing.T, text string) []common.PipelineTab {
	t.Helper()
	var tabs []common.PipelineTab
	if err := json.Unmarshal([]byte(text), &tabs); err != nil {
		t.Fatal(err)
	}
	return tabs
}

const (
	// a Link in that feeds a Link out to another tab
	tabA = `{"tabUid":"A","name":"A","class":"Operate","enabled":true,"nodes":[
		{"nodeUid":"a1","name":"a1","type":"LinkIn","settings":"{\"linkName\":\"start\"}","numOutputs":1,"wires":[[{"nodeEndUid":"a2"}]]},
		{"nodeUid":"a2","name":"a2","type":"LinkOut","settings":"{\"linkName\":\"go\"}","wires":[]}]}`
	tabB = `{"tabUid":"B","name":"B","class":"View","enabled":true,"nodes":[
		{"nodeUid":"b1","name":"b1","type":"LinkIn","settings":"{\"linkName\":\"go\"}","numOutputs":1,"wires":[[{"nodeEndUid":"b2"}]]},
		{"nodeUid":"b2","name":"b2","type":"Comment","settings":"{}","wires":[]}]}`
	tabBWithout = `{"tabUid":"B","name":"B","class":"View","enabled":false,"nodes":[]}`
)

// listen gives what comes out of a node
func listen(p *Pipeline, nodeUid string) chan common.Message {
	ch := make(chan common.Message, 10)
	p.mu.Lock()
	p.NodeOutputWires[nodeUid] = [][]*common.Wire{{&common.Wire{WireUid: "test", NodeIniUid: nodeUid, Channel: ch}}}
	p.mu.Unlock()
	return ch
}

func send(t *testing.T, p *Pipeline, nodeUid string, value int) {
	t.Helper()
	wires := p.GetNodeInputWires(nodeUid)
	if len(wires) != 1 {
		t.Fatalf("wires of %s: %v", nodeUid, wires)
	}
	wires[0].Channel <- message.NewMessage("topic", map[string]any{"value": value}, map[string]any{}, "", nil)
}

func receive(ch chan common.Message) any {
	select {
	case msg := <-ch:
		return msg.GetPayload()["value"]
	case <-time.After(500 * time.Millisecond):
		return nil
	}
}

func TestUpdateOneTab(t *testing.T) {
	ctx := context.Background()
	p := testPipeline(t, testTabs(t, "["+tabA+","+tabB+"]"))
	p.Start(ctx, false)
	if p.GetStatus() != common.PipelineStatusRunning || p.tabStatus["A"] != common.PipelineStatusRunning {
		t.Fatalf("status %v, tabs %v", p.GetStatus(), p.tabStatus)
	}

	// the link joins the tabs
	out := listen(p, "b1")
	send(t, p, "a2", 1)
	if got := receive(out); got != 1 {
		t.Fatalf("by the link: %v", got)
	}

	// B is made again: A does not notice it
	a1, a2, b1 := p.GetNode("a1"), p.GetNode("a2"), p.GetNode("b1")
	wire := p.GetNodeInputWires("a2")[0]
	p.UpdateTabs(ctx, testTabs(t, "["+tabA+","+tabB+"]"), []string{"B"})
	if p.GetNode("a1") != a1 || p.GetNode("a2") != a2 || p.GetNodeInputWires("a2")[0] != wire || !running(a2) {
		t.Fatal("the other tab has changed")
	}
	if p.GetNode("b1") == b1 || running(b1) || len(p.Wires) != 2 || len(p.Nodes) != 4 {
		t.Fatalf("B is not new: %d wires, %d nodes", len(p.Wires), len(p.Nodes))
	}
	out = listen(p, "b1")
	send(t, p, "a2", 2)
	if got := receive(out); got != 2 {
		t.Fatalf("by the link, to the new node: %v", got)
	}

	// B is stopped by itself, and started
	p.StopTabs(ctx, []string{"B"})
	if p.tabStatus["B"] != common.PipelineStatusStopped || p.GetStatus() != common.PipelineStatusRunning || !running(a2) {
		t.Fatalf("B stopped: %v, tabs %v", p.GetStatus(), p.tabStatus)
	}
	p.StartTabs(ctx, []string{"B"}, false)
	if p.tabStatus["B"] != common.PipelineStatusRunning {
		t.Fatalf("B started: tabs %v", p.tabStatus)
	}

	// disabled, it goes away
	p.UpdateTabs(ctx, testTabs(t, "["+tabA+","+tabBWithout+"]"), []string{"B"})
	if _, there := p.tabStatus["B"]; there || len(p.Nodes) != 2 || len(p.Wires) != 1 || !running(a2) {
		t.Fatalf("B disabled: %d nodes, %d wires, tabs %v", len(p.Nodes), len(p.Wires), p.tabStatus)
	}
}

func TestViewDoesNotLinkToOperate(t *testing.T) {
	view := `{"tabUid":"V","name":"V","class":"View","enabled":true,"nodes":[
		{"nodeUid":"v1","name":"v1","type":"LinkIn","settings":"{\"linkName\":\"x\"}","numOutputs":1,"wires":[[{"nodeEndUid":"v2"}]]},
		{"nodeUid":"v2","name":"v2","type":"LinkOut","settings":"{\"linkName\":\"start\"}","wires":[]}]}`
	p := testPipeline(t, testTabs(t, "["+tabA+","+view+"]"))
	p.Start(context.Background(), false)
	out := listen(p, "a1")
	send(t, p, "v2", 1)
	if got := receive(out); got != nil {
		t.Fatalf("it has been followed: %v", got)
	}
}

func TestTabsOfContext(t *testing.T) {
	if got := tabsOfContext(map[string]any{"tabs": []any{"a", "", 3, "b"}}); len(got) != 2 || got[1] != "b" {
		t.Fatalf("%v", got)
	}
	if got := tabsOfContext(map[string]any{}); got != nil {
		t.Fatalf("%v", got)
	}
}

func running(node common.Node) bool { return node.GetStatus() == common.NodeStatusRunning }
