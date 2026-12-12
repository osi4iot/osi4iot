package nodes

import (
	"context"
	"strings"
	"testing"

	"github.com/dop251/goja"

	"pipelines/common"
	"pipelines/logger"
	"pipelines/message"
)

// A recursion without end is an error of its message, which tells it and where, and the node goes on: its VM is not
// lost.
func TestFunctionRecursionWithoutEnd(t *testing.T) {
	n := &FuncNode{BaseNode: BaseNode{Fm: femManager{}, Ctx: context.Background()}, vmPool: make(chan *goja.Runtime, 1)}
	log := logger.NewLogger()
	vm := goja.New()
	n.setupJSGlobals(vm, log)
	if _, err := vm.RunString(`
		function deep(k) { return k <= 0 ? 0 : 1 + deep(k - 1); }
		function process(msg) {
			msg.payload = {depth: deep(msg.payload.depth)};
			return msg;
		}`); err != nil {
		t.Fatal(err)
	}
	n.vmPool <- vm
	run := func(depth float64) (any, error) {
		return n.processGojaFunc(message.NewMessage("topic", map[string]any{"depth": depth}, nil, "", nil), log)
	}
	if _, err := run(1e9); err == nil || !strings.Contains(err.Error(), "more than 10000 deep") || !strings.Contains(err.Error(), "at deep") {
		t.Fatalf("a recursion without end: %v", err)
	}
	// a deep one within the bound still runs, on the same VM
	out, err := run(maxCallStack / 2)
	if err != nil {
		t.Fatal(err)
	}
	if d := out.(common.Message).GetPayload()["depth"]; d != int64(maxCallStack/2) {
		t.Errorf("depth %v (%T)", d, d)
	}
}
