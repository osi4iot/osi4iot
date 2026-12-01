package nodes

import (
	"context"
	"testing"

	"github.com/dop251/goja"

	"pipelines/common"
	"pipelines/message"
)

type femManager struct{ common.Manager }

func (femManager) GetFunctionsTimeout() int { return 5000 }

// A Function node whose script calculates with go.fem: from the message to the
// message it returns.
func TestFunctionWithFem(t *testing.T) {
	n := &FuncNode{BaseNode: BaseNode{Fm: femManager{}, Ctx: context.Background()}, vmPool: make(chan *goja.Runtime, 1)}
	vm := goja.New()
	n.setupJSGlobals(vm, nil)
	if _, err := vm.RunString(`function process(msg) {
		const fem = Go().Fem();
		const r = fem.Solve({...fem.Beam({L: 4, n: 2}), problem: "structural", materials: {m: {E: 1000, rho: 3}},
			sections: {s: {A: 100, Iz: 2}}, supports: [{nodes: "start", fix: "fixed"}], loads: [{nodes: "end", fy: msg.payload.force}],
			functions: {f: {type: "table", dt: 0.1, v: msg.payload.history}},
			analysis: {type: "transient", dt: 0.1, steps: 20, initial: "static"}, output: {history: [{nodes: "end", fields: ["uy"]}]}});
		msg.payload = {uy: r.history[0].values[20][0], result: r};
		return msg;
	}`); err != nil {
		t.Fatal(err)
	}
	n.vmPool <- vm
	in := message.NewMessage("topic", map[string]any{"force": -10.0, "history": []any{0.0, 1.0}}, nil, "", nil)
	out, err := n.processGojaFunc(in, nil)
	if err != nil {
		t.Fatal(err)
	}
	p := out.(common.Message).GetPayload()
	want := -10 * 64 / 6000.0
	if v, ok := p["uy"].(float64); !ok || v > want*0.999 || v < want*1.001 {
		t.Errorf("uy = %v, want %g", p["uy"], want)
	}
	if r, ok := p["result"].(map[string]any); !ok || r["analysis"] != "transient" {
		t.Errorf("the result is not plain data: %T", p["result"])
	}
}
