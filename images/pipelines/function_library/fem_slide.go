package function_library

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/dop251/goja"
	"github.com/osi4iot/fem_go_lib/results"

	"pipelines/common"
	"pipelines/utils"
)

// fem.SaveToSlide: a FEM model of the node's digital twin that its pipeline
// replaces in a slide of the Viewer, over its scene (admin_api slideFemModel.ts):
// {fem: "<name>"}, by default common.DefaultFemModel. Only in slides whose 3D
// Model panel an Editor marked. The Viewer is told with a dtm2sim message, and
// loads the new model if it shows that slide.

// What a slide admits, of the glb and its results. These are always saved as Parquet files, some ten times smaller than
// their JSON, which the viewers read from the bucket. (The same in admin_api slideFemModelValidation.ts; a variable for
// the tests)
var slideModelMaxBytes int64 = 2 << 30

const (
	// a slide is saved once in this time in the long run, whatever the replica, and up to slideModelBurst times in a
	// row: somebody who changes a structure does not wait, and a script that saves with every message does
	slideModelInterval = time.Minute
	slideModelBurst    = 10
	// an update that does not fit in the message is not sent: the viewers load the model
	slideUpdateMaxBytes = 900_000
	// after an error it can be tried again sooner
	slideModelRetry = 10 * time.Second
)

// the scope of a model: a slide, or a frame of its canvas
var slideScope = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}(:[A-Za-z0-9_-]{1,40})?$`)

// slideTarget is where SaveToSlide saves: a FEM model of a scope.
type slideTarget struct {
	Scope string
	Fem   string
}

// slideModelState is what the KV of the digital twin keeps of a slide.
type slideModelState struct {
	// when all the saves in a row are available again (Unix ms): each save takes one slideModelInterval of it
	Next int64 `json:"next"`
	// the version saved last
	Version string `json:"version"`
	// when (Unix ms)
	Saved int64 `json:"saved,omitempty"`
	// saved by an AI agent (ShowSolved), which may replace it; not by a Function node
	Agent bool `json:"agent,omitempty"`
}

// modifySlideState changes it atomically: pipelines has several replicas. Each FEM model of a slide has its own.
func (f *Fem) modifySlideState(ctx context.Context, t slideTarget, change func(*slideModelState) bool) error {
	if f.fm == nil || f.node == nil {
		return errors.New("fem.SaveToSlide is only for the nodes of a digital twin")
	}
	kv := f.fm.GetDigitalTwinKvStore(f.node.GetDigitalTwinId())
	if kv == nil {
		return errors.New("the state of the digital twin is not available")
	}
	key := common.FemSlideKey(f.node.GetOrgHash(), f.node.GetDigitalTwinUid(), t.Scope, t.Fem)
	_, err := kv.Modify(ctx, key, func(current []byte) ([]byte, bool, error) {
		return changeSlideState(current, change)
	})
	return err
}

func changeSlideState(current []byte, change func(*slideModelState) bool) ([]byte, bool, error) {
	var s slideModelState
	// what cannot be read is written again
	_ = json.Unmarshal(current, &s)
	if !change(&s) {
		return nil, false, nil
	}
	next, err := json.Marshal(s)
	return next, err == nil, err
}

// saveToSlide saves the export in a slide; the reason is why it was not saved.
func (f *Fem) saveToSlide(ctx context.Context, export, options any) (version, reason string, err error) {
	x, _ := export.(map[string]any)
	glb64, _ := x["glb"].(string)
	results, _ := x["results"].(map[string]any)
	if glb64 == "" || results == nil {
		return "", "", errors.New("fem.SaveToSlide needs what fem.ToViewer returns")
	}
	o, _ := options.(map[string]any)
	scope, _ := o["slide"].(string)
	if !slideScope.MatchString(scope) {
		return "", "", errors.New(`fem.SaveToSlide needs the slide: {slide: "<slide id>"}, or "<slide id>:<frame id>" in a canvas`)
	}
	target := slideTarget{Scope: scope, Fem: common.DefaultFemModel}
	if o["fem"] != nil {
		name, _ := o["fem"].(string)
		if !common.FemModelName.MatchString(name) {
			return "", "", errors.New(`fem.SaveToSlide: fem is the name of the FEM model of the slide: letters, digits, _ and -, at most 40 ("fem" by default)`)
		}
		target.Fem = name
	}
	update, _ := o["update"].(map[string]any)
	if o["update"] != nil && update == nil {
		return "", "", errors.New("fem.SaveToSlide: update must be what fem.ViewerUpdate returns")
	}
	for name := range o {
		if name != "slide" && name != "update" && name != "fem" {
			return "", "", fmt.Errorf("fem.SaveToSlide has no option %q", name)
		}
	}
	data, err := json.Marshal(results)
	if err != nil {
		return "", "", err
	}
	return f.saveModel(ctx, target, glb64, data, update, false)
}

// saveModel saves a model and its results (JSON) as a FEM model of a slide; agent: an AI agent saves it.
func (f *Fem) saveModel(ctx context.Context, target slideTarget, glb64 string, data []byte, update map[string]any, agent bool) (version, reason string, err error) {
	glb, err := base64.StdEncoding.DecodeString(glb64)
	if err != nil {
		return "", "", errors.New("fem.SaveToSlide needs a glb in base64, as fem.ToViewer returns it")
	}
	h := sha256.New()
	h.Write(glb)
	h.Write(data)
	version = hex.EncodeToString(h.Sum(nil))[:16]

	now := time.Now().UnixMilli()
	var claim int64
	if err := f.slideState(ctx, target, func(s *slideModelState) bool {
		// it may be computed again: the key changed meanwhile
		reason = ""
		if s.Version == version && now-s.Saved < slideModelInterval.Milliseconds() {
			reason = "unchanged"
			return false
		}
		if s.Next-now > (slideModelBurst-1)*slideModelInterval.Milliseconds() {
			reason = "too soon"
			return false
		}
		claim = max(s.Next, now) + slideModelInterval.Milliseconds()
		s.Next = claim
		return true
	}); err != nil {
		return "", "", err
	}
	if reason != "" {
		return version, reason, nil
	}
	settle := func(change func(*slideModelState)) error {
		// also when the script was stopped meanwhile
		c, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer cancel()
		return f.slideState(c, target, func(s *slideModelState) bool {
			if s.Next != claim {
				return false // another save came after this one
			}
			change(s)
			return true
		})
	}

	saved, err := f.saveFiles(ctx, target, version, glb, data)
	if err != nil {
		_ = settle(func(s *slideModelState) {
			// a failure takes less
			s.Next -= (slideModelInterval - slideModelRetry).Milliseconds()
			s.Version = ""
		})
		return "", "", err
	}
	if err := settle(func(s *slideModelState) { s.Version, s.Saved, s.Agent = version, now, agent }); err != nil && f.node != nil {
		f.node.HandleWarn("fem.SaveToSlide: " + err.Error())
	}
	if !saved {
		return version, "unchanged", nil
	}
	if err := f.notifySlide(target, version, update); err != nil && f.node != nil {
		f.node.HandleWarn("fem.SaveToSlide: the model is saved, but the Viewer was not told: " + err.Error())
	}
	return version, "", nil
}

// saveFiles writes the model and its results, converted to Parquet, and saves them in the slide.
func (f *Fem) saveFiles(ctx context.Context, target slideTarget, version string, glb, data []byte) (bool, error) {
	dir, err := os.MkdirTemp("", "femslide_")
	if err != nil {
		return false, err
	}
	defer os.RemoveAll(dir)
	set, err := results.WriteFemResultsSet(data, "fem_"+version+".zip", dir)
	if err != nil {
		return false, fmt.Errorf("the results could not be converted: %w", err)
	}
	if info, err := os.Stat(filepath.Join(dir, results.FemResultsZipFile)); err != nil {
		return false, err
	} else if n := int64(len(glb)) + info.Size(); n > slideModelMaxBytes {
		return false, fmt.Errorf("the model and its results have %.1f MB, compressed: a slide admits %d MB", float64(n)/(1<<20), slideModelMaxBytes>>20)
	}
	if err := os.WriteFile(filepath.Join(dir, common.SlideFemModelFile), glb, 0o600); err != nil {
		return false, err
	}
	return f.putSlide(ctx, target, common.SlideFemFiles{Version: version, Dir: dir, Set: set})
}

func (f *Fem) putSlideModel(ctx context.Context, t slideTarget, files common.SlideFemFiles) (bool, error) {
	return f.fm.SaveSlideFemModel(ctx, f.node.GetGroupId(), f.node.GetDigitalTwinId(), t.Scope, t.Fem, files)
}

func (f *Fem) removeSlideModel(ctx context.Context, t slideTarget) (bool, error) {
	return f.fm.RemoveSlideFemModel(ctx, f.node.GetGroupId(), f.node.GetDigitalTwinId(), t.Scope, t.Fem)
}

// notifySlideModel tells the viewers that are open: {"newSlideModel": {slide, fem, version}}, or
// {"newSlideModel": {slide, fem, removed: true}} when version is "".
func (f *Fem) notifySlideModel(t slideTarget, version string, update map[string]any) error {
	topic := f.fm.GetTopicByTopicRef(f.node.GetAssetId(), f.node.GetDigitalTwinId(), "dtm2sim")
	if topic == nil {
		return errors.New("the digital twin has no topic dtm2sim")
	}
	notice := map[string]any{"slide": t.Scope, "fem": t.Fem, "version": version}
	if version == "" {
		notice = map[string]any{"slide": t.Scope, "fem": t.Fem, "removed": true}
	}
	content := map[string]any{"newSlideModel": notice}
	msg, err := json.Marshal(content)
	if err != nil {
		return err
	}
	if update != nil {
		content["femModelUpdate"] = update
		if whole, err := json.Marshal(content); err == nil && len(whole) <= slideUpdateMaxBytes {
			msg = whole
		}
	}
	return f.fm.NatsPublish(utils.TopicToNatsSubject(topic.TopicType, topic.GroupUid, topic.TopicUid), msg)
}

// saveParts saves the sections of SectionStresses, each one as a FEM model of its own: <fem>--<section> when there are
// several, <fem> when there is one. The sections of <fem> saved before that are not among them are removed.
func (f *Fem) saveParts(ctx context.Context, parts []any, options any) (map[string]any, error) {
	o, _ := options.(map[string]any)
	if o["update"] != nil {
		return nil, errors.New("fem.SaveToSlide: the sections of fem.SectionStresses go without update")
	}
	base, _ := o["fem"].(string)
	if base == "" {
		base = common.DefaultFemModel
	}
	if !common.FemModelName.MatchString(base) {
		return nil, errors.New(`fem.SaveToSlide: fem is the name of the FEM model of the slide: letters, digits, _ and -, at most 40 ("fem" by default)`)
	}
	var names []string
	for i, item := range parts {
		part, _ := item.(map[string]any)
		name := base
		if len(parts) > 1 {
			section, _ := part["name"].(string)
			if section == "" {
				section = fmt.Sprint(i + 1)
			}
			name = common.SectionModelName(base, section)
			if !common.FemModelName.MatchString(name) {
				return nil, fmt.Errorf("fem.SaveToSlide: the FEM model of the section %q would be %q, longer than 40 characters: give the sections or fem shorter names", section, name)
			}
		}
		names = append(names, name)
	}
	models := []any{}
	saved := false
	for i, item := range parts {
		opts := map[string]any{"slide": o["slide"], "fem": names[i]}
		version, reason, err := f.saveToSlide(ctx, item, opts)
		if err != nil {
			return nil, fmt.Errorf("the section %s: %w", names[i], err)
		}
		saved = saved || reason == ""
		m := map[string]any{"fem": names[i], "saved": reason == "", "version": version}
		if reason != "" {
			m["reason"] = reason
		}
		models = append(models, m)
	}
	// the sections that are no longer asked for go, and the model of all the sections of before
	scope, _ := o["slide"].(string)
	existing, err := f.listSlide(ctx, scope)
	if err != nil {
		return nil, err
	}
	removed := []any{}
	for _, name := range existing {
		if slices.Contains(names, name) || name != base && !strings.HasPrefix(name, base+common.SectionSeparator) {
			continue
		}
		if ok, err := f.removeFromSlide(ctx, map[string]any{"slide": scope, "fem": name}); err != nil {
			return nil, err
		} else if ok {
			removed = append(removed, name)
		}
	}
	return map[string]any{"saved": saved, "models": models, "removed": removed}, nil
}

func (f *Fem) slideFemModels(ctx context.Context, scope string) ([]string, error) {
	return f.fm.SlideFemModels(ctx, f.node.GetGroupId(), f.node.GetDigitalTwinId(), scope)
}

// removeFromSlide removes a FEM model of a slide, which the pipeline saved: false if it had none of that name.
func (f *Fem) removeFromSlide(ctx context.Context, options any) (bool, error) {
	o, _ := options.(map[string]any)
	scope, _ := o["slide"].(string)
	if !slideScope.MatchString(scope) {
		return false, errors.New(`fem.RemoveFromSlide needs the slide: {slide: "<slide id>", fem: "<name>"}`)
	}
	name, _ := o["fem"].(string)
	if !common.FemModelName.MatchString(name) {
		return false, errors.New(`fem.RemoveFromSlide needs the name of the FEM model: {slide, fem: "<name>"} (letters, digits, _ and -, at most 40)`)
	}
	for k := range o {
		if k != "slide" && k != "fem" {
			return false, fmt.Errorf("fem.RemoveFromSlide has no option %q", k)
		}
	}
	target := slideTarget{Scope: scope, Fem: name}
	removed, err := f.removeSlide(ctx, target)
	if err != nil || !removed {
		return false, err
	}
	// the same model can be saved again at once; the saves in a row are not given back
	if err := f.slideState(ctx, target, func(s *slideModelState) bool {
		if s.Version == "" {
			return false
		}
		s.Version, s.Saved = "", 0
		return true
	}); err != nil && f.node != nil {
		f.node.HandleWarn("fem.RemoveFromSlide: " + err.Error())
	}
	if err := f.notifySlide(target, "", nil); err != nil && f.node != nil {
		f.node.HandleWarn("fem.RemoveFromSlide: the model is removed, but the Viewer was not told: " + err.Error())
	}
	return true, nil
}

// RemoveFromSlide removes a FEM model, with its results, from a slide of the Viewer of this digital twin, with the
// same permission as SaveToSlide: fem.RemoveFromSlide({slide, fem}) returns {removed}, false when the slide had no FEM
// model of that name. The viewers that show the slide take it away by themselves.
func (f *Fem) RemoveFromSlide(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	ctx, cancel := f.context()
	defer cancel()
	removed, err := f.removeWithSections(ctx, argument(call, vm, 0))
	if err != nil {
		throwFem(vm, err)
	}
	return plainValue(vm, map[string]any{"removed": removed})
}

// removeWithSections removes a FEM model of a slide and its sections, saved as FEM models of their own (saveParts).
func (f *Fem) removeWithSections(ctx context.Context, o any) (bool, error) {
	removed, err := f.removeFromSlide(ctx, o)
	if err != nil {
		return false, err
	}
	opts, _ := o.(map[string]any)
	scope, _ := opts["slide"].(string)
	base, _ := opts["fem"].(string)
	existing, err := f.listSlide(ctx, scope)
	if err != nil {
		return false, err
	}
	for _, name := range existing {
		if strings.HasPrefix(name, base+common.SectionSeparator) {
			ok, err := f.removeFromSlide(ctx, map[string]any{"slide": scope, "fem": name})
			if err != nil {
				return false, err
			}
			removed = removed || ok
		}
	}
	return removed, nil
}

// SaveToSlide saves what ToViewer returns as a FEM model, with its results, of a
// slide of the Viewer of this digital twin: fem.SaveToSlide(export, {slide, fem, update}) returns
// {saved: true, version} or {saved: false, reason: "unchanged" or "too soon", version}. With update (what
// ViewerUpdate returns), the viewers that show a model like it change without loading it.
func (f *Fem) SaveToSlide(call goja.FunctionCall, vm *goja.Runtime) goja.Value {
	ctx, cancel := f.context()
	defer cancel()
	export, options := argument(call, vm, 0), argument(call, vm, 1)
	// the sections of SectionStresses: each one a FEM model
	if x, _ := export.(map[string]any); x != nil {
		if parts, _ := x["parts"].([]any); len(parts) > 0 {
			out, err := f.saveParts(ctx, parts, options)
			if err != nil {
				throwFem(vm, err)
			}
			return plainValue(vm, out)
		}
	}
	version, reason, err := f.saveToSlide(ctx, export, options)
	if err != nil {
		throwFem(vm, err)
	}
	out := map[string]any{"saved": reason == "", "version": version}
	if reason != "" {
		out["reason"] = reason
	}
	return plainValue(vm, out)
}
