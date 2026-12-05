package nodes

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"

	"pipelines/common"
	"pipelines/llmagent"
	"pipelines/logger"
)

type sceneManager struct {
	common.Manager
	editors   map[string]bool
	saved     []string // slide|version|glb
	published []string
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
	tool := n.blenderTools()[0]
	if tool.Name() != "blender__save_scene_to_slide" {
		t.Fatal(tool.Name())
	}

	// a Viewer of the group: refused, nothing exported
	end := b.turn(context.Background(), llmagent.Prompt{UserName: "luis", Slide: "s1"})
	if _, err := tool.Execute(context.Background(), "{}"); err == nil || !strings.Contains(err.Error(), "editors and administrators") {
		t.Errorf("viewer: %v", err)
	}
	end()

	// an editor without a slide in sight
	end = b.turn(context.Background(), llmagent.Prompt{UserName: "ana"})
	if _, err := tool.Execute(context.Background(), "{}"); err == nil || !strings.Contains(err.Error(), "not viewing a slide") {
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
