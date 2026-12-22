package nodes

import (
	"testing"

	"pipelines/common"
	"pipelines/logger"
	"pipelines/message"
)

// A Function of two outputs whose second one has no wire: the pipeline knows one output only, and the Function still
// answers with one message per output (the first one goes on, the second one is dropped).
func TestFunctionOutputsWithoutWire(t *testing.T) {
	n := &FuncNode{}
	n.NumOutputs, n.NodeUid = 2, "f1"
	w := &common.Wire{Channel: make(chan common.Message, 2)}
	in := message.NewMessage("sim2dtm", map[string]any{}, nil, "", nil)
	first := message.NewMessage("dtm2sim", map[string]any{"a": 1}, nil, "", nil)
	second := message.NewMessage("sim2dtm", map[string]any{"b": 2}, nil, "", nil)
	if err := n.handleProcessedData([]common.Message{first, second}, in, [][]*common.Wire{{w}}, logger.NewLogger()); err != nil {
		t.Fatal(err)
	}
	if len(w.Channel) != 1 {
		t.Fatalf("%d messages on output 0", len(w.Channel))
	}
	if got := <-w.Channel; got.GetPayload()["a"] != 1 {
		t.Fatalf("output 0: %v", got.GetPayload())
	}
}
