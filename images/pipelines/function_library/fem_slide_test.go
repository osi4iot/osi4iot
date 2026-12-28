package function_library

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/dop251/goja"
	"github.com/osi4iot/fem_go_lib/results"

	"pipelines/common"
	"pipelines/utils"
)

// slideFake is what SaveToSlide has around it.
type slideFake struct {
	states map[string][]byte
	puts   []slidePut
	scopes []string
	told   []string
	fems   []string
	update map[string]any
	saved  bool
	err    error
	// RemoveFromSlide: the FEM models the slide has ("slide|fem"), and those asked to be removed
	has     map[string]bool
	removed []string
	// the FEM models saved ("slide|fem"), which the slide lists
	saves map[string]bool
	// another replica changes the key in the first attempt
	conflict func()
}

// slidePut is a model saved: its version and what its folder had
type slidePut struct {
	version       string
	glb, zip      []byte
	manifest, set string
}

func slideVM(t *testing.T) (*goja.Runtime, *slideFake) {
	t.Helper()
	vm, _, k := slideFem(t)
	return vm, k
}

func slideFem(t *testing.T) (*goja.Runtime, *Fem, *slideFake) {
	t.Helper()
	vm, f := femVM(t)
	k := &slideFake{states: map[string][]byte{}, saved: true, has: map[string]bool{}, saves: map[string]bool{}}
	f.slideState = func(_ context.Context, target slideTarget, change func(*slideModelState) bool) error {
		// the states of the FEM model "fem" by their scope alone, those of the others with their name
		scope := target.Scope
		if target.Fem != common.DefaultFemModel {
			scope += "|" + target.Fem
		}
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
	f.putSlide = func(_ context.Context, target slideTarget, files common.SlideFemFiles) (bool, error) {
		if k.err != nil {
			return false, k.err
		}
		put := slidePut{version: files.Version}
		for path, to := range map[string]func([]byte){
			common.SlideFemModelFile:    func(b []byte) { put.glb = b },
			results.FemResultsZipFile:   func(b []byte) { put.zip = b },
			results.FemManifest:         func(b []byte) { put.manifest = string(b) },
			files.Set + "/mesh.parquet": func(b []byte) { put.set = files.Set },
		} {
			b, err := os.ReadFile(filepath.Join(files.Dir, path))
			if err != nil {
				return false, err
			}
			to(b)
		}
		k.puts, k.scopes = append(k.puts, put), append(k.scopes, target.Scope)
		k.fems = append(k.fems, target.Fem)
		k.saves[target.Scope+"|"+target.Fem] = true
		return k.saved, nil
	}
	f.listSlide = func(_ context.Context, scope string) ([]string, error) {
		var names []string
		for key := range k.saves {
			if s, name, _ := strings.Cut(key, "|"); s == scope {
				names = append(names, name)
			}
		}
		sort.Strings(names)
		return names, nil
	}
	f.removeSlide = func(_ context.Context, target slideTarget) (bool, error) {
		key := target.Scope + "|" + target.Fem
		k.removed = append(k.removed, key)
		had := k.has[key] || k.saves[key]
		delete(k.saves, key)
		return had, nil
	}
	f.notifySlide = func(target slideTarget, version string, update map[string]any) error {
		k.update = update
		k.told = append(k.told, target.Scope+" "+version)
		return nil
	}
	if _, err := vm.RunString(femCantilever + `
	const x = fem.ToViewer(model);
	const y = fem.ToViewer({...model, loads: [{nodes: "end", fy: -20}]});
	const save = (e, o) => { const r = fem.SaveToSlide(e, o || {slide: "slide-1"}); return r.saved ? "saved" : r.reason; };`); err != nil {
		t.Fatal(err)
	}
	return vm, f, k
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
	version := k.puts[0].version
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
	if strings.Join(k.scopes, " ") != "slide-1 slide-2 slide-2:f_1 slide-1" || k.puts[3].version == version {
		t.Errorf("%v", k.scopes)
	}
	if k.puts[1].version != k.puts[3].version {
		t.Error("the version must only depend on the contents")
	}
	// the server says that the slide has it: the viewers are not told
	k.later("slide-1")
	k.saved = false
	if got := run(t, vm, "save(y)"); got != "unchanged" || len(k.told) != 4 {
		t.Errorf("%s, told %v", got, k.told)
	}
}

// the results go as Parquet files, whatever their size, and in a .zip that can be converted again
func TestSaveToSlideParquet(t *testing.T) {
	vm, k := slideVM(t)
	if got := run(t, vm, "save(x)"); got != "saved" {
		t.Fatal(got)
	}
	put := k.puts[0]
	if glb := run(t, vm, "x.glb"); base64.StdEncoding.EncodeToString(put.glb) != glb {
		t.Error("another model")
	}
	name := "fem_" + put.version + ".zip"
	if !results.FemResultsManifestMatches([]byte(put.manifest), name, "") || results.FemResultsPath([]byte(put.manifest)) != put.set {
		t.Errorf("the manifest is not of %s, in %s", name, put.set)
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "x.zip")
	if err := os.WriteFile(path, put.zip, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := results.NewFemResultsProcessor(filepath.Join(dir, "out"), "x.zip", "today").Process(path, t.TempDir()); err != nil {
		t.Error(err)
	}
	// too large
	defer func(n int64) { slideModelMaxBytes = n }(slideModelMaxBytes)
	slideModelMaxBytes = int64(len(put.glb)+len(put.zip)) - 1
	if got := run(t, vm, `try { save(x, {slide: "slide-2"}) } catch (e) { e.message }`); !strings.Contains(got, "a slide admits") || len(k.puts) != 1 {
		t.Error(got)
	}
}

func TestSaveToSlideVersionHasTheResults(t *testing.T) {
	vm, k := slideVM(t)
	run(t, vm, `save(x); const z = JSON.parse(JSON.stringify(x)); z.results.metadata.resultFields[0].maxValue += 1; save(z, {slide: "b"})`)
	if k.puts[0].version == k.puts[1].version {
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

func (slideNode) GetAssetId() string       { return "3" }
func (slideNode) GetDigitalTwinId() string { return "7" }
func (slideNode) GetGroupId() string       { return "2" }

type slideManager struct {
	common.Manager
	subject, msg string
	ids          []string
	slide, fem   string
}

func (*slideManager) GetFunctionsTimeout() int { return 5000 }
func (m *slideManager) GetTopicByTopicRef(asset, twin string, ref string) *common.Topic {
	if asset != "3" || twin != "7" || ref != "dtm2sim" {
		return nil
	}
	return &common.Topic{TopicType: "dtm2sim", GroupUid: "g", TopicUid: "t"}
}
func (m *slideManager) NatsPublish(subject string, msg []byte) error {
	m.subject, m.msg = subject, string(msg)
	return nil
}
func (m *slideManager) SaveSlideFemModel(_ context.Context, group, twin string, slide, fem string, _ common.SlideFemFiles) (bool, error) {
	m.ids, m.slide, m.fem = []string{group, twin}, slide, fem
	return true, nil
}

// It is always the digital twin of the node.
func TestSaveToSlideTwin(t *testing.T) {
	m := &slideManager{}
	f := NewFem(slideNode{}, m)
	if err := f.notifySlide(slideTarget{"a:b", "portico"}, "v", nil); err != nil {
		t.Fatal(err)
	}
	if m.subject != "dtm2sim.Group_g.Topic_t" || m.msg != `{"newSlideModel":{"fem":"portico","slide":"a:b","version":"v"}}` {
		t.Errorf("%s %s", m.subject, m.msg)
	}
	if ok, err := f.putSlide(context.Background(), slideTarget{"a:b", "portico"}, common.SlideFemFiles{}); !ok || err != nil || m.ids[0] != "2" || m.ids[1] != "7" || m.slide != "a:b" || m.fem != "portico" {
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
	if k.puts[0].version == k.puts[1].version {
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
	f.putSlide = func(context.Context, slideTarget, common.SlideFemFiles) (bool, error) {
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
	if err := f.notifySlide(slideTarget{"a", "fem"}, "v", map[string]any{"version": 1}); err != nil || m.msg != `{"femModelUpdate":{"version":1},"newSlideModel":{"fem":"fem","slide":"a","version":"v"}}` {
		t.Error(m.msg, err)
	}
	if err := f.notifySlide(slideTarget{"a", "fem"}, "v", map[string]any{"meshes": strings.Repeat("x", slideUpdateMaxBytes)}); err != nil || m.msg != `{"newSlideModel":{"fem":"fem","slide":"a","version":"v"}}` {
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
	// the FEM model "fem" keeps the key of before several FEM models
	if got := common.FemSlideKey("h", "dt1", "slide-1:f_2", "fem"); got != "org_h.dt_dt1.femslide.slide-1/f_2" {
		t.Error(got)
	}
	if got := common.FemSlideKey("h", "dt1", "slide-1", "seccion_A"); got != "org_h.dt_dt1.femslide.slide-1.seccion_A" {
		t.Error(got)
	}
}

// Each FEM model of a slide is saved apart, with its own saves and version; "fem" by default.
func TestSaveToSlideFemModels(t *testing.T) {
	vm, k := slideVM(t)
	got := run(t, vm, `[save(x), save(x, {slide: "slide-1", fem: "seccion_A"}), save(x), save(x, {slide: "slide-1", fem: "seccion_A"})].join()`)
	if got != "saved,saved,unchanged,unchanged" {
		t.Error(got)
	}
	if strings.Join(k.fems, ",") != "fem,seccion_A" || k.state("slide-1").Version == "" || k.state("slide-1|seccion_A").Version == "" {
		t.Errorf("%v %v", k.fems, k.states)
	}
	for _, bad := range []string{`"a b"`, `""`, `3`, `"` + strings.Repeat("x", 41) + `"`} {
		if got := run(t, vm, `try { save(x, {slide: "slide-1", fem: `+bad+`}) } catch (e) { e.message }`); !strings.Contains(got, "name of the FEM model") {
			t.Error(bad, got)
		}
	}
}

// A FEM model saved by the pipeline is removed: the viewers are told, and it can be saved again at once.
func TestRemoveFromSlide(t *testing.T) {
	vm, k := slideVM(t)
	if got := run(t, vm, `save(x, {slide: "slide-1", fem: "sections"})`); got != "saved" {
		t.Fatal(got)
	}
	k.has["slide-1|sections"] = true
	if got := run(t, vm, `fem.RemoveFromSlide({slide: "slide-1", fem: "sections"}).removed`); got != "true" {
		t.Fatal(got)
	}
	if k.state("slide-1|sections").Version != "" || k.told[len(k.told)-1] != "slide-1 " {
		t.Errorf("%+v %v", k.state("slide-1|sections"), k.told)
	}
	if got := run(t, vm, `save(x, {slide: "slide-1", fem: "sections"})`); got != "saved" {
		t.Error("saved again:", got)
	}
	// none of that name: nothing is told
	told := len(k.told)
	if got := run(t, vm, `fem.RemoveFromSlide({slide: "slide-1", fem: "other"}).removed`); got != "false" || len(k.told) != told {
		t.Error(got, k.told)
	}
	for _, bad := range []string{`{slide: "slide-1"}`, `{fem: "a"}`, `{slide: "a/b", fem: "a"}`, `{slide: "s", fem: "a", update: 1}`} {
		if got := run(t, vm, `try { fem.RemoveFromSlide(`+bad+`); "" } catch (e) { e.message }`); !strings.Contains(got, "RemoveFromSlide") {
			t.Error(bad, got)
		}
	}
}

func TestRemoveFromSlideNotice(t *testing.T) {
	m := &slideManager{}
	f := NewFem(slideNode{}, m)
	if err := f.notifySlide(slideTarget{"a:b", "sections"}, "", nil); err != nil {
		t.Fatal(err)
	}
	if m.msg != `{"newSlideModel":{"fem":"sections","removed":true,"slide":"a:b"}}` {
		t.Error(m.msg)
	}
}

// The sections of SectionStresses: each one a FEM model of its own, <fem>--<section> (one alone: <fem>), and those of
// before that are no longer asked for go, with the model of all the sections of before.
func TestSaveSectionsToSlide(t *testing.T) {
	vm, k := slideVM(t)
	k.saves["slide-1|cuts"], k.saves["slide-1|cuts_other"], k.saves["slide-1|fem"] = true, true, true
	run(t, vm, `const portal = {problem: "structural", elemType: "FRAME2D", nodes: [[0, 0], [0, 3], [5, 3], [5, 0]], elements: [[0, 1], [1, 2], [2, 3]],
		materials: {m: {E: 210e9}}, sections: {s: {shape: {rect: [0.3, 0.5]}}}, supports: [{nodes: {y: 0}, fix: "fixed"}], loads: [{elements: 1, qy: -20000}]};
	const both = fem.SectionStresses(portal, [{element: 0, at: 0, name: "A"}, {element: 1, name: "B"}], {name: "cuts"});`)
	got := run(t, vm, `JSON.stringify(fem.SaveToSlide(both, {slide: "slide-1", fem: "cuts"}))`)
	var out struct {
		Saved   bool
		Models  []struct{ Fem string }
		Removed []string
	}
	if err := json.Unmarshal([]byte(got), &out); err != nil || !out.Saved || len(out.Models) != 2 {
		t.Fatalf("%s: %v", got, err)
	}
	if out.Models[0].Fem != "cuts--A" || out.Models[1].Fem != "cuts--B" || !reflect.DeepEqual(out.Removed, []string{"cuts"}) {
		t.Errorf("%s", got)
	}
	// each one is a model with its legend; another model, and one that only begins as them, stay
	for i, put := range k.puts {
		var manifest struct {
			Meshes []any
			Legend any
		}
		if err := json.Unmarshal([]byte(put.manifest), &manifest); err != nil || len(manifest.Meshes) != 1 || manifest.Legend == nil {
			t.Errorf("model %s: %v", k.fems[i], err)
		}
	}
	if !k.saves["slide-1|fem"] || !k.saves["slide-1|cuts_other"] {
		t.Error("another FEM model was removed")
	}
	// one section less: the other goes; one alone keeps the name of the model
	run(t, vm, `fem.SaveToSlide(fem.SectionStresses(portal, [{element: 1, name: "B"}, {element: 2, name: "C"}], {name: "cuts"}), {slide: "slide-1", fem: "cuts"})`)
	if k.saves["slide-1|cuts--A"] || !k.saves["slide-1|cuts--C"] {
		t.Errorf("sections saved: %v", k.saves)
	}
	run(t, vm, `fem.SaveToSlide(fem.SectionStresses(portal, {element: 1}, {name: "cuts"}), {slide: "slide-1", fem: "cuts"})`)
	if !k.saves["slide-1|cuts"] || k.saves["slide-1|cuts--B"] || k.saves["slide-1|cuts--C"] {
		t.Errorf("one section: %v", k.saves)
	}
	// RemoveFromSlide of the model takes its sections too
	run(t, vm, `fem.SaveToSlide(both, {slide: "slide-1", fem: "cuts"})`)
	if got := run(t, vm, `fem.RemoveFromSlide({slide: "slide-1", fem: "cuts"}).removed`); got != "true" {
		t.Error(got)
	}
	for key := range k.saves {
		if strings.HasPrefix(key, "slide-1|cuts") && key != "slide-1|cuts_other" {
			t.Errorf("%s stays", key)
		}
	}
	if !k.saves["slide-1|cuts_other"] {
		t.Error("RemoveFromSlide took a model whose name only begins as it")
	}
	for script, want := range map[string]string{
		`fem.SaveToSlide(both, {slide: "slide-1", fem: "a_name_of_thirty_eight_characters_xxxx"})`: "longer than 40",
		`fem.SaveToSlide(both, {slide: "slide-1", update: {}})`:                                    "without update",
		`fem.SaveToSlide(both, {slide: "slide-1", fem: "a b"})`:                                    "letters, digits",
	} {
		if got := run(t, vm, "try { "+script+`; "no error" } catch (e) { e.message }`); !strings.Contains(got, want) {
			t.Errorf("%s: %s", script, got)
		}
	}
}
