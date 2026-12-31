package common

import "testing"

func TestParsePipelineTabs(t *testing.T) {
	tabs, err := ParsePipelineTabs(`[{"nodeUid":"a","type":"Listen"}]`)
	if err != nil || len(tabs) != 1 || tabs[0].Class != PipelineTabOperate || !tabs[0].Enabled || len(tabs[0].Nodes) != 1 {
		t.Fatalf("list of nodes: %v %v", tabs, err)
	}
	if tabs, err := ParsePipelineTabs(""); err != nil || len(tabs) != 0 {
		t.Fatalf("no pipeline: %v %v", tabs, err)
	}
	if _, err := ParsePipelineTabs("no json"); err == nil {
		t.Fatal("it is not a pipeline")
	}
	nodes, err := PipelineNodes(`{"version":2,"tabs":[
		{"tabUid":"v","class":"View","enabled":true,"nodes":[{"nodeUid":"a"}]},
		{"tabUid":"o","class":"Operate","enabled":false,"nodes":[{"nodeUid":"b"}]}]}`)
	if err != nil || len(nodes) != 1 || nodes[0].NodeUid != "a" {
		t.Fatalf("only the nodes of the enabled tabs run: %v %v", nodes, err)
	}
}
