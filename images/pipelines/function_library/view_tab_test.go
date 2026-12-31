package function_library

import (
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/dop251/goja"
	"github.com/nats-io/nats.go/jetstream"

	"pipelines/common"
	"pipelines/logger"
	nats_pkg "pipelines/nats"
)

type viewNode struct {
	kvNode
	person string
}

func (*viewNode) GetTabUid() string   { return "tab1" }
func (n *viewNode) GetPerson() string { return n.person }

func viewVM(t *testing.T, node *viewNode, viewTab string) (*goja.Runtime, map[string][]byte) {
	t.Helper()
	values := map[string][]byte{}
	var kv jetstream.KeyValue = memoryKV{values: values}
	manager := kvManager{store: nats_pkg.NewKVStore(kv, logger.NewLogger())}
	vm := goja.New()
	for _, f := range GetJSFunctions(vm, node, manager, logger.NewLogger(), viewTab) {
		_ = vm.Set(f.Name, f.Func)
	}
	return vm, values
}

// Every function of the library that is not in the list throws in a View tab, and the others are those of an Operate one.
func TestViewLibrary(t *testing.T) {
	vm, values := viewVM(t, &viewNode{}, "Motions")
	g := newGolang(libraryNode{}, libraryManager{}, nil)
	for pkg, instance := range g.All() {
		names := exported(reflect.TypeOf(instance))
		for _, name := range common.ViewFunctions[pkg] {
			if name != "*" && !slices.Contains(names, name) {
				t.Errorf("%s.%s is in the list, but not in the library", pkg, name)
			}
		}
		typ := reflect.TypeOf(instance)
		for i := range typ.NumMethod() {
			name := typ.Method(i).Name
			if common.ViewFunctionAllowed(pkg, name) {
				if v, err := vm.RunString(`typeof Go().All().` + pkg + `.` + name); err != nil || v.String() != "function" {
					t.Errorf("%s.%s: %v, %v", pkg, name, v, err)
				}
				continue
			}
			for _, call := range []string{"Go().All()." + pkg, "Go()." + packageAccessors[pkg] + "()"} {
				_, err := vm.RunString(call + "." + name + "()")
				if err == nil || !strings.Contains(err.Error(), pkg+"."+name+` is not allowed in the View tab "Motions"`) {
					t.Errorf("%s.%s(): %v", call, name, err)
				}
			}
		}
	}
	methods := exported(reflect.TypeOf(g))
	for pkg := range g.All() {
		if !slices.Contains(methods, packageAccessors[pkg]) {
			t.Errorf("%s: Go() has no %s", pkg, packageAccessors[pkg])
		}
	}
	if len(methods) != len(packageAccessors)+1 {
		t.Errorf("Go() has %v, and a View tab gives %v", methods, packageAccessors)
	}
	// those that solve a model
	for _, name := range []string{"Solve", "ViewerUpdate", "ToViewer", "ParametricModel", "ReducedModel", "FromScene", "SaveToSlide"} {
		if common.ViewFunctionAllowed("fem", name) {
			t.Errorf("fem.%s is allowed", name)
		}
	}
	// what is allowed works, also the properties
	v, err := vm.RunString(`const all = Go().All(); all.tabStore.SetValue("k", {a: [1, 2]}); all.tabStore.SetValue("t", "x");
		[all.tabStore.GetObjectValue("k").a.length, all.tabStore.ListKeys().join("+"), all.kvStore.GetStringValue("none"),
		 all.fem.Points({parameters: [{name: "p", default: 1}], families: [{name: "f", grid: {p: [1, 2]}}]}).length].join()`)
	if err != nil || v.String() != "2,k+t,,2" {
		t.Errorf("%v, %v", v, err)
	}
	if len(values) != 1 {
		t.Errorf("written: %v", values)
	}
}

// Each person that simulates has its own values, apart from the common ones; 1 MB at most.
func TestTabStoreOfEachPerson(t *testing.T) {
	node := &viewNode{}
	vm, _ := viewVM(t, node, "")
	run := func(script string) string {
		t.Helper()
		v, err := vm.RunString(script)
		if err != nil {
			t.Fatal(err)
		}
		return v.String()
	}
	run(`const s = Go().TabStore(); s.SetValue("n", 1)`)
	ana := (&common.Sender{User: "ana", Source: common.SenderSourceNats, Simulation: true, Window: "w1"}).Person()
	node.person = ana
	if got := run(`s.GetNumberValue("n") + "/" + s.ExistsKey("n")`); got != "0/false" {
		t.Errorf("ana sees %s", got)
	}
	run(`s.SetValue("n", 2); s.SetValue("b", true)`)
	node.person = (&common.Sender{User: "ana", Source: common.SenderSourceNats, Simulation: true, Window: "w2"}).Person()
	if got := run(`s.GetNumberValue("n")`); got != "0" {
		t.Errorf("the other window of ana sees %s", got)
	}
	node.person = ana
	if got := run(`s.DeleteEntry("n"); s.GetNumberValue("n") + "/" + s.GetBooleanValue("b")`); got != "0/true" {
		t.Errorf("ana sees %s", got)
	}
	if got := run(`let e = ""; try { s.SetValue("big", "x".repeat(1100000)) } catch (err) { e = String(err) } e + s.ExistsKey("big")`); !strings.Contains(got, "1 MB at most") || !strings.HasSuffix(got, "false") {
		t.Errorf("too big: %.200s", got)
	}
	run(`s.DeleteAllEntries()`)
	node.person = ""
	if got := run(`s.GetNumberValue("n")`); got != "1" {
		t.Errorf("the common value is %s", got)
	}
}
