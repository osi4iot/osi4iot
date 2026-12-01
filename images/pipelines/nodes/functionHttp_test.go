package nodes

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dop251/goja"

	"pipelines/common"
	"pipelines/logger"
	"pipelines/message"
)

type httpManager struct {
	common.Manager
	timeout int
}

func (httpManager) GetFunctionHttpClient() *http.Client { return http.DefaultClient }
func (m httpManager) GetFunctionsTimeout() int          { return m.timeout }

// A request of a script ends with the time of its function, and when the node
// stops: not only its JavaScript.
func TestFunctionHttpContext(t *testing.T) {
	cancelled := make(chan struct{}, 10)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "fast") {
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		_, _ = io.Copy(io.Discard, r.Body)
		select {
		case <-r.Context().Done():
			cancelled <- struct{}{}
		case <-time.After(5 * time.Second):
		}
	}))
	defer srv.Close()
	log := logger.NewLogger()
	setup := func(timeout int, call string) (*FuncNode, *goja.Runtime, context.CancelFunc) {
		ctx, cancel := context.WithCancel(context.Background())
		n := &FuncNode{BaseNode: BaseNode{Fm: httpManager{timeout: timeout}, Ctx: ctx}, vmPool: make(chan *goja.Runtime, 1)}
		vm := goja.New()
		n.setupJSGlobals(vm, log)
		_ = vm.Set("base", srv.URL+"/")
		if _, err := vm.RunString(`const { http } = Go().All(); function process(msg) { msg.payload = {r: ` + call + `}; return msg; }`); err != nil {
			t.Fatal(err)
		}
		n.vmPool <- vm
		return n, vm, cancel
	}
	process := func(n *FuncNode) (any, error, time.Duration) {
		start := time.Now()
		out, err := n.processGojaFunc(message.NewMessage("topic", map[string]any{"u": "x"}, nil, "", nil), log)
		return out, err, time.Since(start)
	}
	for _, call := range []string{`http.Get(base + "slow")`, `http.GetWithJwt(base + "slow", "t")`, `http.Post(base + "slow", {})`,
		`http.PostWithJwt(base + "slow", {}, "t")`, `http.Patch(base + "slow", {})`, `http.PatchWithJwt(base + "slow", {}, "t")`,
		`http.Delete(base + "slow")`, `http.DeleteWithJwt(base + "slow", "t")`} {
		n, _, cancel := setup(200, call)
		if _, _, d := process(n); d < 150*time.Millisecond || d > time.Second {
			t.Errorf("%s ended after %v", call, d)
		}
		cancel()
	}
	// the node stops
	n, _, cancel := setup(10000, `http.GetWithJwt(base + "slow", "t")`)
	time.AfterFunc(100*time.Millisecond, cancel)
	if _, _, d := process(n); d > time.Second {
		t.Errorf("the request went on for %v after the node stopped", d)
	}
	select {
	case <-cancelled:
	case <-time.After(2 * time.Second):
		t.Error("the server did not see the end of the request")
	}
	// each message has all its time again, and the script without a message has that of the node
	n, vm, cancel := setup(400, `http.Get(base + "fast")`)
	defer cancel()
	for range 4 {
		out, err, _ := process(n)
		if err != nil || out.(common.Message).GetPayload()["r"] == nil {
			t.Fatalf("%v, %v", out, err)
		}
		time.Sleep(150 * time.Millisecond)
	}
	if v, err := vm.RunString(`http.GetWithJwt(base + "fast", "t").ok`); err != nil || !v.ToBoolean() {
		t.Errorf("%v, %v", v, err)
	}
	if entry, _ := n.scripts.Load(vm); entry.(*scriptNode).GetRunContext() != n.Ctx {
		t.Error("the context of a message stays after it")
	}
}
