package nodes

import (
	"context"
	"encoding/base64"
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
}

func (m *sceneManager) CanOperateGroup(_ context.Context, _ int, login string) (bool, error) {
	return m.editors[login], nil
}

func (m *sceneManager) SaveSlideScene(_ context.Context, _, _ int, slide string, body map[string]any) (bool, error) {
	glb, _ := base64.StdEncoding.DecodeString(body["glb"].(string))
	m.saved = append(m.saved, slide+"|"+body["version"].(string)+"|"+string(glb))
	return true, nil
}

func (m *sceneManager) GetTopicByTopicRef(int, int, string) *common.Topic {
	return &common.Topic{TopicType: "dtm2sim", GroupUid: "g", TopicUid: "t"}
}

func (m *sceneManager) NatsPublish(subject string, data []byte) error {
	m.published = append(m.published, subject+" "+string(data))
	return nil
}

type scenePipeline struct{ common.Pipeline }

func (scenePipeline) GetGroupId() int       { return 3 }
func (scenePipeline) GetDigitalTwinId() int { return 7 }
func (scenePipeline) GetAssetId() int       { return 5 }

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

func (m *sceneManager) KeepAgentImage(_ int, image common.ChatChart) (string, error) {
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
