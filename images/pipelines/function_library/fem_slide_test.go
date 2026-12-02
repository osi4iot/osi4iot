package function_library

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dop251/goja"

	"pipelines/common"
	"pipelines/utils"
)

// slideFake is what SaveToSlide has around it.
type slideFake struct {
	states map[string][]byte
	puts   []map[string]any
	scopes []string
	told   []string
	update map[string]any
	saved  bool
	err    error
	// another replica changes the key in the first attempt
	conflict func()
}

func slideVM(t *testing.T) (*goja.Runtime, *slideFake) {
	t.Helper()
	vm, f := femVM(t)
	k := &slideFake{states: map[string][]byte{}, saved: true}
	f.slideState = func(_ context.Context, scope string, change func(*slideModelState) bool) error {
		if c := k.conflict; c != nil {
			k.conflict = nil
			_, _, _ = changeSlideState(k.states[scope], change)
			c()
		}
		next, write, err := changeSlideState(k.states[scope], change)
		if write {
			k.states[scope] = next
		}
		return err
	}
	f.putSlide = func(_ context.Context, scope string, body map[string]any) (bool, error) {
		if k.err != nil {
			return false, k.err
		}
		k.puts, k.scopes = append(k.puts, body), append(k.scopes, scope)
		return k.saved, nil
	}
	f.notifySlide = func(scope, version string, update map[string]any) error {
		k.update = update
		k.told = append(k.told, scope+" "+version)
		return nil
	}
	if _, err := vm.RunString(femCantilever + `
	const x = fem.ToViewer(model);
	const y = fem.ToViewer({...model, loads: [{nodes: "end", fy: -20}]});
	const save = (e, o) => { const r = fem.SaveToSlide(e, o || {slide: "slide-1"}); return r.saved ? "saved" : r.reason; };`); err != nil {
		t.Fatal(err)
	}
	return vm, k
}

func run(t *testing.T, vm *goja.Runtime, script string) string {
	t.Helper()
	v, err := vm.RunString(script)
	if err != nil {
		t.Fatalf("%s: %v", script, err)
	}
	return v.String()
}

func (k *slideFake) state(scope string) (s slideModelState) {
	_ = json.Unmarshal(k.states[scope], &s)
	return
}

// full: its saves in a row are spent.
func (k *slideFake) full(scope string) {
	s := k.state(scope)
	s.Next = time.Now().Add(slideModelBurst * time.Minute).UnixMilli()
	k.states[scope], _ = json.Marshal(s)
}

func (k *slideFake) later(scope string) {
	s := k.state(scope)
	s.Next, s.Saved = 0, 0
	k.states[scope], _ = json.Marshal(s)
}

func TestSaveToSlide(t *testing.T) {
	vm, k := slideVM(t)
	if got := run(t, vm, "save(x)"); got != "saved" {
		t.Fatal(got)
	}
	version := k.puts[0]["version"].(string)
	if len(version) != 16 || len(k.told) != 1 || k.told[0] != "slide-1 "+version || k.state("slide-1").Version != version {
		t.Errorf("version %q, told %v, state %v", version, k.told, k.state("slide-1"))
	}
	if wait := time.Until(time.UnixMilli(k.state("slide-1").Next)); wait < 50*time.Second || wait > time.Minute {
		t.Errorf("the slide waits %v", wait)
	}
	// full: the same model, another one, and another slide
	k.full("slide-1")
	if got := run(t, vm, `[save(x), save(y), save(y, {slide: "slide-2"}), save(x, {slide: "slide-2:f_1"})].join()`); got != "unchanged,too soon,saved,saved" {
		t.Error(got)
	}
	k.later("slide-1")
	if got := run(t, vm, "save(y)"); got != "saved" {
		t.Error(got)
	}
	if strings.Join(k.scopes, " ") != "slide-1 slide-2 slide-2:f_1 slide-1" || k.puts[3]["version"] == version {
		t.Errorf("%v", k.scopes)
	}
	if k.puts[1]["version"] != k.puts[3]["version"] {
		t.Error("the version must only depend on the contents")
	}
	// the server says that the slide has it: the viewers are not told
	k.later("slide-1")
	k.saved = false
	if got := run(t, vm, "save(y)"); got != "unchanged" || len(k.told) != 4 {
		t.Errorf("%s, told %v", got, k.told)
	}
}

func TestSaveToSlideVersionHasTheResults(t *testing.T) {
	vm, k := slideVM(t)
	run(t, vm, `save(x); const z = JSON.parse(JSON.stringify(x)); z.results.metadata.resultFields[0].maxValue += 1; save(z, {slide: "b"})`)
	if k.puts[0]["version"] == k.puts[1]["version"] {
		t.Error("the same version with other results")
	}
}

func TestSaveToSlideFailure(t *testing.T) {
	vm, k := slideVM(t)
	k.err = errors.New("the panel does not accept models")
	if got := run(t, vm, `try { save(x) } catch (e) { e.name + ": " + e.message }`); got != "FemError: the panel does not accept models" {
		t.Error(got)
	}
	s := k.state("slide-1")
	if wait := time.Until(time.UnixMilli(s.Next)); wait > slideModelRetry || wait < 5*time.Second || s.Version != "" || len(k.told) != 0 {
		t.Errorf("wait %v, %v, told %v", wait, s, k.told)
	}
	k.err = nil
	k.later("slide-1")
	if got := run(t, vm, "save(x)"); got != "saved" {
		t.Error(got)
	}
}

// Another replica takes the minute between the read and the write.
func TestSaveToSlideReplicas(t *testing.T) {
	vm, k := slideVM(t)
	k.conflict = func() {
		k.states["slide-1"], _ = json.Marshal(slideModelState{Next: time.Now().Add(slideModelBurst * time.Minute).UnixMilli(), Version: "other"})
	}
	if got := run(t, vm, "save(x)"); got != "too soon" || len(k.puts) != 0 {
		t.Errorf("%s, %d saved", got, len(k.puts))
	}
	// and the other way round: free again when it is computed again
	k.states["slide-1"], _ = json.Marshal(slideModelState{Next: time.Now().Add(slideModelBurst * time.Minute).UnixMilli()})
	k.conflict = func() { delete(k.states, "slide-1") }
	if got := run(t, vm, "save(x)"); got != "saved" {
		t.Error(got)
	}
	// what cannot be read does not stop it
	k.states["slide-1"] = []byte("x")
	if got := run(t, vm, "save(y)"); got != "saved" {
		t.Error(got)
	}
}

func TestSaveToSlideArguments(t *testing.T) {
	vm, k := slideVM(t)
	big := base64.StdEncoding.EncodeToString(make([]byte, slideModelMaxBytes+1))
	_ = vm.Set("big", big)
	for script, want := range map[string]string{
		`save()`:                                   "fem.ToViewer",
		`save({glb: x.glb})`:                       "fem.ToViewer",
		`save({glb: "%", results: {}})`:            "base64",
		`fem.SaveToSlide(x)`:                       "needs the slide",
		`save(x, {slide: ""})`:                     "needs the slide",
		`save(x, {slide: "../x"})`:                 "needs the slide",
		`save(x, {slide: "a:b:c"})`:                "needs the slide",
		`save(x, {slide: "a?b=1"})`:                "needs the slide",
		`save(x, {slide: "a", twin: 3})`:           `no option "twin"`,
		`save({glb: big, results: {}})`:            "20 MB",
		`new (class { m() { save(x, 3) } })().m()`: "needs the slide",
	} {
		got := run(t, vm, "try { "+script+`; "no error" } catch (e) { e.message }`)
		if !strings.Contains(got, want) {
			t.Errorf("%s: %s", script, got)
		}
	}
	if len(k.puts) != 0 || len(k.states) != 0 {
		t.Error("something was saved")
	}
	// out of a digital twin
	vm2, _ := femVM(t)
	if got := run(t, vm2, femCantilever+`try { fem.SaveToSlide(fem.ToViewer(model), {slide: "a"}); "no error" } catch (e) { e.message }`); !strings.Contains(got, "only for the nodes") {
		t.Error(got)
	}
}

type slideNode struct{ femNode }

func (slideNode) GetAssetId() int       { return 3 }
func (slideNode) GetDigitalTwinId() int { return 7 }
func (slideNode) GetGroupId() int       { return 2 }

type slideManager struct {
	common.Manager
	subject, msg string
	ids          []int
	slide        string
}

func (*slideManager) GetFunctionsTimeout() int { return 5000 }
func (m *slideManager) GetTopicByTopicRef(asset, twin int, ref string) *common.Topic {
	if asset != 3 || twin != 7 || ref != "dtm2sim" {
		return nil
	}
	return &common.Topic{TopicType: "dtm2sim", GroupUid: "g", TopicUid: "t"}
}
func (m *slideManager) NatsPublish(subject string, msg []byte) error {
	m.subject, m.msg = subject, string(msg)
	return nil
}
func (m *slideManager) SaveSlideFemModel(_ context.Context, group, twin int, slide string, _ map[string]any) (bool, error) {
	m.ids, m.slide = []int{group, twin}, slide
	return true, nil
}

// It is always the digital twin of the node.
func TestSaveToSlideTwin(t *testing.T) {
	m := &slideManager{}
	f := NewFem(slideNode{}, m)
	if err := f.notifySlide("a:b", "v", nil); err != nil {
		t.Fatal(err)
	}
	if m.subject != "dtm2sim.Group_g.Topic_t" || m.msg != `{"newSlideModel":{"slide":"a:b","version":"v"}}` {
		t.Errorf("%s %s", m.subject, m.msg)
	}
	if ok, err := f.putSlide(context.Background(), "a:b", nil); !ok || err != nil || m.ids[0] != 2 || m.ids[1] != 7 || m.slide != "a:b" {
		t.Errorf("%v %v %v", ok, err, m)
	}
}

func TestHttpPutWithJwt(t *testing.T) {
	status, answer := 200, `{"saved":true}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "PUT" || r.Header.Get("Authorization") != "Bearer tok" {
			t.Errorf("%s %v", r.Method, r.Header)
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	}))
	defer srv.Close()
	put := func() string {
		b, err := utils.HttpPutWithJwt(context.Background(), srv.URL, map[string]any{"a": 1}, "tok")
		if err != nil {
			return err.Error()
		}
		return string(b)
	}
	if got := put(); got != answer {
		t.Error(got)
	}
	status, answer = 403, `{"message":"no","status":403}`
	if got := put(); got != "no" {
		t.Error(got)
	}
	status, answer = 502, `<html>`
	if got := put(); !strings.Contains(got, "502") {
		t.Error(got)
	}
}

func TestSaveToSlideVersionHasTheModel(t *testing.T) {
	vm, k := slideVM(t)
	run(t, vm, `save(x); save({...x, glb: "AAAA"}, {slide: "b"})`)
	if k.puts[0]["version"] == k.puts[1]["version"] {
		t.Error("the same version with another model")
	}
}

// After an error it is not known what the slide has.
func TestSaveToSlideForgetsTheVersion(t *testing.T) {
	vm, k := slideVM(t)
	run(t, vm, "save(x)")
	k.later("slide-1")
	k.err = errors.New("no")
	_ = run(t, vm, `try { save(y) } catch (e) {} ""`)
	k.err = nil
	if got := run(t, vm, `save(x)`); got != "saved" {
		t.Error(got)
	}
}

// A save that took more than a minute does not write over that of another replica.
func TestSaveToSlideLate(t *testing.T) {
	vm, k := slideVM(t)
	other, _ := json.Marshal(slideModelState{Next: time.Now().Add(2 * time.Minute).UnixMilli(), Version: "other"})
	f := vm.Get("fem").Export().(*Fem)
	f.putSlide = func(context.Context, string, map[string]any) (bool, error) {
		k.states["slide-1"] = other
		return true, nil
	}
	if got := run(t, vm, "save(x)"); got != "saved" || string(k.states["slide-1"]) != string(other) {
		t.Errorf("%s, %s", got, k.states["slide-1"])
	}
}

// Several saves in a row, and then one each minute.
func TestSaveToSlideBurst(t *testing.T) {
	vm, k := slideVM(t)
	got := run(t, vm, `const out = []; for (let i = 1; i <= 12; i++) out.push(save(fem.ToViewer({...model, loads: [{nodes: "end", fy: -100 - i}]}))); out.join()`)
	if got != strings.Repeat("saved,", 10)+"too soon,too soon" || len(k.told) != 10 {
		t.Error(got)
	}
	s := k.state("slide-1")
	s.Next -= time.Minute.Milliseconds()
	k.states["slide-1"], _ = json.Marshal(s)
	if got := run(t, vm, `[save(x), save(x), save(y)].join()`); got != "saved,unchanged,too soon" {
		t.Error(got)
	}
	// a failure takes less than a save
	k.later("slide-1")
	k.err = errors.New("no")
	_ = run(t, vm, `for (let i = 0; i < 12; i++) try { save(x) } catch (e) {} ""`)
	if wait := time.Until(time.UnixMilli(k.state("slide-1").Next)); wait > 125*time.Second || wait < 110*time.Second {
		t.Error(wait)
	}
}

// With an update the viewers change without loading the model.
func TestSaveToSlideUpdate(t *testing.T) {
	vm, k := slideVM(t)
	if got := run(t, vm, `save(x, {slide: "a", update: fem.ViewerUpdate(model)})`); got != "saved" || k.update["version"] != 1.0 {
		t.Error(got, k.update)
	}
	if got := run(t, vm, `try { save(x, {slide: "b", update: 3}) } catch (e) { e.message }`); !strings.Contains(got, "fem.ViewerUpdate") {
		t.Error(got)
	}
	m := &slideManager{}
	f := NewFem(slideNode{}, m)
	if err := f.notifySlide("a", "v", map[string]any{"version": 1}); err != nil || m.msg != `{"femModelUpdate":{"version":1},"newSlideModel":{"slide":"a","version":"v"}}` {
		t.Error(m.msg, err)
	}
	if err := f.notifySlide("a", "v", map[string]any{"meshes": strings.Repeat("x", slideUpdateMaxBytes)}); err != nil || m.msg != `{"newSlideModel":{"slide":"a","version":"v"}}` {
		t.Error(len(m.msg), err)
	}
}

// When the model of a slide is removed (admin_api tells the pipelines), the same
// model is saved again, not taken as unchanged; the saves left stay.
func TestSaveToSlideAfterTheModelIsRemoved(t *testing.T) {
	vm, k := slideVM(t)
	if got := run(t, vm, "[save(x), save(x)].join()"); got != "saved,unchanged" {
		t.Fatal(got)
	}
	next := k.state("slide-1").Next
	forgotten, write, err := common.ForgetFemSlideVersion(k.states["slide-1"])
	if !write || err != nil {
		t.Fatal(write, err)
	}
	k.states["slide-1"] = forgotten
	if s := k.state("slide-1"); s.Version != "" || s.Next != next {
		t.Errorf("%+v", s)
	}
	if got := run(t, vm, "save(x)"); got != "saved" || len(k.told) != 2 {
		t.Error(got, k.told)
	}
	// a state without a version is not written again
	if _, write, _ := common.ForgetFemSlideVersion([]byte(`{"next":5}`)); write {
		t.Error("written")
	}
	if _, write, _ := common.ForgetFemSlideVersion(nil); write {
		t.Error("written")
	}
}

func TestFemSlideKey(t *testing.T) {
	if got := common.FemSlideKey("h", "dt1", "slide-1:f_2"); got != "org_h.dt_dt1.femslide.slide-1/f_2" {
		t.Error(got)
	}
}
