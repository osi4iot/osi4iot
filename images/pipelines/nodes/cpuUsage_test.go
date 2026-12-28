package nodes

import (
	"strings"
	"testing"

	"pipelines/common"
)

type cpuPipeline struct{ common.Pipeline }

func (cpuPipeline) GetDigitalTwinId() string  { return "7" }
func (cpuPipeline) GetDigitalTwinUid() string { return "dt7" }
func (cpuPipeline) GetOrgId() string          { return "1" }
func (cpuPipeline) GetGroupId() string        { return "3" }

func TestMeasuredCountsCPUNotWaiting(t *testing.T) {
	if _, ok := threadCPU(); !ok {
		t.Skip("no thread CPU clock")
	}
	cpuUsage.start.Do(func() {}) // no reports in the test
	heavy := &BaseNode{NodeUid: "n1", Name: "Heavy", Type: "Function", Pipeline: cpuPipeline{}, LogSubject: "dtmlog.Group_g3.Topic_t1"}
	idle := &BaseNode{NodeUid: "n2", Name: "Idle", Type: "Delay", Pipeline: cpuPipeline{}, LogSubject: "dtmlog.Group_g3.Topic_t1"}

	x := 0.0
	_ = heavy.measured(func() error {
		for i := range 30_000_000 {
			x += float64(i % 7)
		}
		return nil
	})
	_ = idle.measured(func() error {
		done := make(chan struct{})
		go func() { // waits, without using CPU in this thread
			for range 3 {
				_ = make([]byte, 1)
			}
			close(done)
		}()
		<-done
		return nil
	})
	_ = x

	cpuUsage.mu.Lock()
	tw := cpuUsage.twins["7"]
	cpuUsage.twins = map[string]*twinCPU{}
	cpuUsage.mu.Unlock()
	if tw == nil || tw.messages != 2 || tw.groupUid != "g3" || tw.digitalTwinUid != "dt7" {
		t.Fatalf("twin: %+v", tw)
	}
	h, i := tw.nodes["n1"].seconds, tw.nodes["n2"].seconds
	if h < 0.005 || i > h/10 {
		t.Errorf("heavy %.4f s, idle %.4f s", h, i)
	}
}

func TestCPUReports(t *testing.T) {
	a := &BaseNode{NodeUid: "a", Name: "Losa", Type: "Function"}
	b := &BaseNode{NodeUid: "b", Name: "Listen", Type: "Listen"}
	twins := map[string]*twinCPU{
		"1": {digitalTwinId: "1", digitalTwinUid: "busy", groupUid: "g", seconds: 75, messages: 300,
			nodes: map[string]*nodeCPU{"a": {node: a, seconds: 70, messages: 150}, "b": {node: b, seconds: 5, messages: 150}}},
		"2": {digitalTwinId: "2", digitalTwinUid: "calm", seconds: 6, messages: 10, nodes: map[string]*nodeCPU{"b": {node: b, seconds: 6, messages: 10}}},
		"3": {digitalTwinId: "3", digitalTwinUid: "none", nodes: map[string]*nodeCPU{}},
	}
	reports := cpuReports(twins, 60, 2)
	if len(reports) != 2 {
		t.Fatalf("%d reports", len(reports))
	}
	byUid := map[string]cpuReport{}
	for _, r := range reports {
		f := map[string]any{}
		for i := 0; i+1 < len(r.fields); i += 2 {
			f[r.fields[i].(string)] = r.fields[i+1]
		}
		byUid[f["digitalTwinUid"].(string)] = r
		if f["digitalTwinUid"] == "busy" {
			nodes := f["nodes"].([]map[string]any)
			if f["percent"] != 62.5 || f["cores"] != 2 || len(nodes) != 2 || nodes[0]["name"] != "Losa" || nodes[0]["cpuSeconds"] != 70.0 {
				t.Errorf("busy: %v", f)
			}
		}
	}
	busy, calm := byUid["busy"], byUid["calm"]
	if busy.heaviest != a || !strings.Contains(busy.warning, "62%") || !strings.Contains(busy.warning, `"Losa"`) {
		t.Errorf("busy warning: %q", busy.warning)
	}
	if calm.warning != "" || calm.heaviest != nil {
		t.Errorf("calm is not warned: %q", calm.warning)
	}
}
