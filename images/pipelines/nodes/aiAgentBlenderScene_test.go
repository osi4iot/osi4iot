package nodes

import (
	"context"
	"encoding/base64"
	"os"
	"strings"
	"testing"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"

	"pipelines/common"
	"pipelines/llmagent"
	"pipelines/logger"
)

type sceneManager struct {
	common.Manager
	editors   map[string]bool
	saved     []string // slide|version|glb
	published []string
	images    []common.ChatChart
	files     map[string][2]string // the scenes of the slides: name, data
	removed   []string
}

func (m *sceneManager) SlideScene(_ context.Context, _, _ string, slide string) (string, []byte, error) {
	f := m.files[slide]
	return f[0], []byte(f[1]), nil
}

func (m *sceneManager) RemoveSlideScene(_ context.Context, _, _ string, slide string) (bool, error) {
	m.removed = append(m.removed, slide)
	return true, nil
}

func (m *sceneManager) CanOperateGroup(_ context.Context, _ string, login string) (bool, error) {
	return m.editors[login], nil
}

func (m *sceneManager) SaveSlideScene(_ context.Context, _, _ string, slide string, body map[string]any) (bool, error) {
	glb, _ := base64.StdEncoding.DecodeString(body["glb"].(string))
	m.saved = append(m.saved, slide+"|"+body["version"].(string)+"|"+string(glb))
	return true, nil
}

func (m *sceneManager) GetTopicByTopicRef(string, string, string) *common.Topic {
	return &common.Topic{TopicType: "dtm2sim", GroupUid: "g", TopicUid: "t"}
}

func (m *sceneManager) NatsPublish(subject string, data []byte) error {
	m.published = append(m.published, subject+" "+string(data))
	return nil
}

type scenePipeline struct{ common.Pipeline }

func (scenePipeline) GetGroupId() string       { return "3" }
func (scenePipeline) GetDigitalTwinId() string { return "7" }
func (scenePipeline) GetAssetId() string       { return "5" }

func TestBlenderSaveSceneToSlide(t *testing.T) {
	f := newFakeBlender(t)
	store := &memScenes{m: map[string][]byte{}}
	b, err := newBlenderTurns(func(context.Context) []string { return []string{f.addr()} }, store.scenes(), logger.NewLogger())
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	fm := &sceneManager{editors: map[string]bool{"ana": true}}
	n := &AiAgentNode{BaseNode: BaseNode{Fm: fm, Pipeline: scenePipeline{}}, blender: b}
	tool := blenderTool(t, n, "blender__save_scene_to_slide")

	// a Viewer of the group: refused, nothing exported
	end := b.turn(context.Background(), llmagent.Prompt{UserName: "luis", Slide: "s1"})
	if _, err := tool.Execute(context.Background(), "{}"); err == nil || !strings.Contains(err.Error(), "editors and administrators") {
		t.Errorf("viewer: %v", err)
	}
	end()

	// an editor without a slide in sight
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	if _, err := tool.Execute(context.Background(), "{}"); err == nil || !strings.Contains(err.Error(), "not viewing a 3D Model panel") {
		t.Errorf("no slide: %v", err)
	}
	end()

	// an editor on a slide, with an empty scene: nothing to save
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana", Slide: "s1"})
	if _, err := tool.Execute(context.Background(), "{}"); err == nil || !strings.Contains(err.Error(), "empty") {
		t.Errorf("empty: %v", err)
	}
	// built, then saved: the scene of her conversation, in her slide, and the viewers told
	call(t, b, "cube")
	out, err := tool.Execute(context.Background(), "{}")
	if err != nil || !strings.Contains(out, `"saved":true`) || !strings.Contains(out, `"slide":"s1"`) {
		t.Fatalf("%s %v", out, err)
	}
	end()
	if len(fm.saved) != 1 || !strings.HasPrefix(fm.saved[0], "s1|") || !strings.HasSuffix(fm.saved[0], "|glTFcube;") {
		t.Errorf("saved %v", fm.saved)
	}
	version := strings.Split(fm.saved[0], "|")[1]
	if len(fm.published) != 1 || !strings.Contains(fm.published[0], `"newSlideModel":{"scene":true,"slide":"s1","version":"`+version+`"}`) {
		t.Errorf("published %v", fm.published)
	}
}

func blenderTool(t *testing.T, n *AiAgentNode, name string) interfaces.Tool {
	t.Helper()
	for _, tool := range n.blenderTools() {
		if tool.Name() == name {
			return tool
		}
	}
	t.Fatalf("no tool %s", name)
	return nil
}

func (m *sceneManager) KeepAgentImage(_ string, image common.ChatChart) (string, error) {
	m.images = append(m.images, image)
	return "chart_0123456789abcdef01234567", nil
}

// the preview: the picture kept for the answer (as a chart), the check for the agent
func TestBlenderPreview(t *testing.T) {
	f := newFakeBlender(t)
	store := &memScenes{m: map[string][]byte{}}
	b, err := newBlenderTurns(func(context.Context) []string { return []string{f.addr()} }, store.scenes(), logger.NewLogger())
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	fm := &sceneManager{}
	n := &AiAgentNode{BaseNode: BaseNode{Fm: fm, Pipeline: scenePipeline{}}, blender: b}
	tool := blenderTool(t, n, "blender__preview")
	end := b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	defer end()
	if _, err := tool.Execute(context.Background(), `{"view":"side"}`); err == nil {
		t.Error("a view that does not exist")
	}
	if _, err := tool.Execute(context.Background(), "{}"); err == nil || !strings.Contains(err.Error(), "no visible objects") {
		t.Errorf("empty: %v", err)
	}
	call(t, b, "cube")
	out, err := tool.Execute(context.Background(), `{"view":"top","title":"Pórtico"}`)
	if err != nil || !strings.Contains(out, `"chart_id":"chart_0123456789abcdef01234567"`) || !strings.Contains(out, `"check":{"floating":[]}`) {
		t.Fatalf("%s %v", out, err)
	}
	if len(fm.images) != 1 || fm.images[0].MimeType != "image/jpeg" || fm.images[0].Title != "Pórtico" || string(fm.images[0].Data) != "JPEGcube;" {
		t.Errorf("images %+v", fm.images)
	}
	if !strings.Contains(f.executed[len(f.executed)-1], `VIEW = "top"`) {
		t.Error("the view is not in the code")
	}
	// the picture goes with the answer, as the charts
	if ids := chartIDs([]llmagent.ToolCall{{ToolName: "blender__preview", Result: out}}); len(ids) != 1 {
		t.Errorf("chart ids %v", ids)
	}
}

// A scene saved in a slide, or the model of a slide opened, is linked to it: the changes of each answer reach the slide
// at its end, and an empty scene leaves it without one.
func TestBlenderLinkedScene(t *testing.T) {
	f := newFakeBlender(t)
	store := &memScenes{m: map[string][]byte{}}
	b, err := newBlenderTurns(func(context.Context) []string { return []string{f.addr()} }, store.scenes(), logger.NewLogger())
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	fm := &sceneManager{editors: map[string]bool{"ana": true, "eva": true}, files: map[string][2]string{"s2": {"bomba.glb", "PUMP"}}}
	n := &AiAgentNode{BaseNode: BaseNode{Fm: fm, Pipeline: scenePipeline{}}, blender: b}
	b.beforeEnd = n.blenderBeforeEnd(logger.NewLogger())
	save, open := blenderTool(t, n, "blender__save_scene_to_slide"), blenderTool(t, n, "blender__open_slide_model")

	// saved in s1: once (the end of the answer finds nothing new)
	end := b.turn(context.Background(), llmagent.Prompt{UserName: "ana", Slide: "s1"})
	call(t, b, "cube")
	if out, err := save.Execute(context.Background(), "{}"); err != nil || !strings.Contains(out, `"linked":true`) {
		t.Fatalf("%s %v", out, err)
	}
	end()
	if len(fm.saved) != 1 || len(fm.published) != 1 {
		t.Fatalf("saved %v, published %v", fm.saved, fm.published)
	}

	// a change in the next answer, wherever she is: saved in s1 by itself
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	call(t, b, "sphere")
	end()
	if len(fm.saved) != 2 || !strings.HasPrefix(fm.saved[1], "s1|") || !strings.HasSuffix(fm.saved[1], "|glTFcube;sphere;") || len(fm.published) != 2 {
		t.Fatalf("saved %v, published %v", fm.saved, fm.published)
	}
	// an answer that only looks at the scene saves nothing
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	if _, err := b.execute(context.Background(), b.current(), blenderExport(false)); err != nil {
		t.Fatal(err)
	}
	end()
	if len(fm.saved) != 2 {
		t.Errorf("saved again %v", fm.saved)
	}

	// emptied: the slide is left without its scene, and the viewers told
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	call(t, b, "wipe")
	end()
	if len(fm.removed) != 1 || fm.removed[0] != "s1" || !strings.Contains(fm.published[len(fm.published)-1], `"newSlideModel":{"removed":true,"scene":true,"slide":"s1"}`) {
		t.Fatalf("removed %v, published %v", fm.removed, fm.published)
	}

	// the model of s2 opened (the empty scene of s1 is replaced at once): linked to s2, nothing saved until it changes
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana", Slide: "s2"})
	out, err := open.Execute(context.Background(), "{}")
	if err != nil || !strings.Contains(out, `"model":"bomba.glb"`) || f.scene != "PUMP" {
		t.Fatalf("%s %v (scene %q)", out, err, f.scene)
	}
	end()
	if len(fm.saved) != 2 || len(fm.removed) != 1 {
		t.Errorf("saved %v, removed %v", fm.saved, fm.removed)
	}
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	call(t, b, "valve")
	end()
	if len(fm.saved) != 3 || !strings.HasPrefix(fm.saved[2], "s2|") || !strings.HasSuffix(fm.saved[2], "|glTFPUMPvalve;") {
		t.Errorf("saved %v", fm.saved)
	}

	// objects saved in no slide are not discarded without replace
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "eva", Slide: "s2"})
	call(t, b, "cone")
	if _, err := open.Execute(context.Background(), "{}"); err == nil || !strings.Contains(err.Error(), "replace true") {
		t.Errorf("unsaved objects: %v", err)
	}
	if _, err := open.Execute(context.Background(), `{"replace":true}`); err != nil || f.scene != "PUMP" {
		t.Errorf("replace: %v (scene %q)", err, f.scene)
	}
	end()

	// a Viewer of the group cannot open it
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "luis", Slide: "s2"})
	if _, err := open.Execute(context.Background(), "{}"); err == nil || !strings.Contains(err.Error(), "editors and administrators") {
		t.Errorf("viewer: %v", err)
	}
	end()
}

// The link against a Blender service (BLENDER_E2E_ADDR, as TestBlenderTurnsWithTheService): a scene saved, opened
// again in another answer or opened from a slide's glTF, exports the same file, so an answer that changes nothing
// saves nothing.
func TestBlenderLinkWithTheService(t *testing.T) {
	addr := os.Getenv("BLENDER_E2E_ADDR")
	if addr == "" {
		t.Skip("BLENDER_E2E_ADDR not set")
	}
	store := &memScenes{m: map[string][]byte{}}
	b, err := newBlenderTurns(func(context.Context) []string { return []string{addr} }, store.scenes(), logger.NewLogger())
	if err != nil {
		t.Fatal(err)
	}
	defer b.close()
	fm := &sceneManager{editors: map[string]bool{"ana": true}, files: map[string][2]string{}}
	n := &AiAgentNode{BaseNode: BaseNode{Fm: fm, Pipeline: scenePipeline{}}, blender: b}
	b.beforeEnd = n.blenderBeforeEnd(logger.NewLogger())
	save, open := blenderTool(t, n, "blender__save_scene_to_slide"), blenderTool(t, n, "blender__open_slide_model")
	run := func(code string) map[string]any {
		t.Helper()
		out := call(t, b, code)
		if out["status"] != "ok" {
			t.Fatal(out)
		}
		return out
	}

	end := b.turn(context.Background(), llmagent.Prompt{UserName: "ana", Slide: "s1"})
	run("import bpy\nbpy.ops.mesh.primitive_cube_add(size=2, location=(0, 0, 1))\nbpy.context.active_object.name = 'Caja'\n" +
		"m = bpy.data.materials.new('Azul')\nm.diffuse_color = (0.1, 0.3, 0.8, 1)\nbpy.context.active_object.data.materials.append(m)\n" +
		"bpy.context.active_object['type'] = 'sensor'\nbpy.context.active_object['sensorRef'] = 'temp_1'\nresult = {}")
	if out, err := save.Execute(context.Background(), "{}"); err != nil {
		t.Fatalf("%s %v", out, err)
	}
	end()
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	run("import bpy\nresult = {'n': len(bpy.data.objects)}")
	end()
	if len(fm.saved) != 1 {
		t.Fatalf("an answer that changed nothing saved again: %d saves", len(fm.saved))
	}
	glb := strings.SplitN(fm.saved[0], "|", 3)[2]

	// that glb as the model of another slide: opened, it is not saved again either
	fm.files["s2"] = [2]string{"modelo.glb", glb}
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana", Slide: "s2"})
	out, err := open.Execute(context.Background(), "{}")
	if err != nil || !strings.Contains(out, `"Caja"`) {
		t.Fatalf("%s %v", out, err)
	}
	end()
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	props := run("import bpy\no = bpy.data.objects['Caja']\nresult = {'ref': o.get('sensorRef'), 'mat': o.active_material.name}")
	end()
	if len(fm.saved) != 1 {
		t.Fatalf("the model opened was saved without changes: %v", len(fm.saved))
	}
	if res, _ := props["result"].(map[string]any); res["ref"] != "temp_1" || res["mat"] != "Azul" {
		t.Errorf("after opening: %v", props)
	}
	// a change: saved in s2
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	run("import bpy\nbpy.data.objects['Caja'].scale = (2, 1, 1)\nresult = {}")
	end()
	if len(fm.saved) != 2 || !strings.HasPrefix(fm.saved[1], "s2|") {
		t.Errorf("saved %d, last %.40q", len(fm.saved), fm.saved[len(fm.saved)-1])
	}
}
