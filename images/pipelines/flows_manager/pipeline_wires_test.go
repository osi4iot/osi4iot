package flows_manager

import (
	"testing"

	"pipelines/common"
)

// Removing the only wire of an output leaves it empty in its place: the next outputs keep their index.
func TestRemoveWireKeepsOutputIndices(t *testing.T) {
	p := &Pipeline{NodeOutputWires: map[string][][]*common.Wire{}, NodeInputWires: map[string][]*common.Wire{}}
	w0 := &common.Wire{WireUid: "w0", NodeIniUid: "a", NodeEndUid: "b", NiniOutputIndex: 0}
	w1 := &common.Wire{WireUid: "w1", NodeIniUid: "a", NodeEndUid: "c", NiniOutputIndex: 1}
	p.updatePipelineNodeWireIndicesUnsafe(w0, true)
	p.updatePipelineNodeWireIndicesUnsafe(w1, true)
	p.updatePipelineNodeWireIndicesUnsafe(w0, false)
	out := p.NodeOutputWires["a"]
	if len(out) != 2 || len(out[0]) != 0 || len(out[1]) != 1 || out[1][0].WireUid != "w1" {
		t.Fatalf("outputs after removing w0: %v", out)
	}
	if len(p.NodeInputWires["b"]) != 0 || len(p.NodeInputWires["c"]) != 1 {
		t.Fatalf("inputs: %v", p.NodeInputWires)
	}
}
