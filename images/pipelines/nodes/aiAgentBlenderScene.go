package nodes

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"pipelines/common"
	"strings"
	"time"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"

	"pipelines/utils"
)

// The tool that puts the Blender scene of the conversation in the digital twin's Viewer: exported as a binary glTF in
// the Blender of the turn, saved by admin_api as the scene of the slide the user is viewing (slideScene.ts), and the
// open viewers are told (newSlideModel with scene, on dtm2sim), so they load it. Only for the editors and
// administrators of the group, as uploading a model from the Viewer. The scene is then linked to the slide: the changes
// of the next answers are saved there by themselves (aiAgentBlenderLink.go).

const (
	blenderSaveSceneTool = blenderServer + "__save_scene_to_slide"
	blenderSaveTimeout   = 3 * time.Minute
)

type blenderSaveScene struct{ n *AiAgentNode }

func (t *blenderSaveScene) Name() string        { return blenderSaveSceneTool }
func (t *blenderSaveScene) DisplayName() string { return t.Name() }
func (t *blenderSaveScene) Internal() bool      { return false }
func (t *blenderSaveScene) Description() string {
	return "Saves the Blender scene of this conversation as the 3D model (the scene) of the slide the user is viewing in " +
		"the digital twin's Viewer, replacing the one it has; the Viewer shows it at once. Call it only when the user asks " +
		"to save the scene or put it in the slide; only the editors and administrators of the group can. The scene is then " +
		"linked to that slide: the changes of the next answers are saved there by themselves (no need to call it again for " +
		"that slide). Objects keep their " +
		"names and materials; their custom properties become glTF extras (type \"sensor\" with sensorRef links an object to " +
		"a sensor of the asset). Blender is Z up and in metres. For how to build scenes for the Viewer, load the skill blender-scenes."
}
func (t *blenderSaveScene) Parameters() map[string]interfaces.ParameterSpec {
	return map[string]interfaces.ParameterSpec{}
}
func (t *blenderSaveScene) Run(ctx context.Context, input string) (string, error) {
	return t.Execute(ctx, input)
}

func (t *blenderSaveScene) Execute(ctx context.Context, _ string) (string, error) {
	out, err := t.n.saveBlenderScene(ctx)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(out)
	return string(data), err
}

func (n *AiAgentNode) blenderTools() []interfaces.Tool {
	if n.blender == nil {
		return nil
	}
	return []interfaces.Tool{&blenderPreview{n: n}, &blenderSaveScene{n: n}, &blenderOpenSlide{n: n}}
}

func (n *AiAgentNode) saveBlenderScene(ctx context.Context) (map[string]any, error) {
	t := n.blender.current()
	if t == nil {
		return nil, errors.New("Blender is only available while answering a question")
	}
	if t.slide == "" {
		return nil, errors.New("the user is not viewing a 3D Model panel of the digital twin's Viewer: ask them to open the slide (or the frame of its canvas) with the 3D Model panel where the scene goes")
	}
	p := n.Pipeline
	if why := viewerActionRefusal(ctx, n.Fm, p.GetGroupId(), t.user); why != "" {
		return nil, fmt.Errorf("the scene of a slide cannot be changed: %s", why)
	}
	ctx, cancel := context.WithTimeout(ctx, blenderSaveTimeout)
	defer cancel()
	res, err := n.blender.execute(ctx, t, blenderExport(false))
	if err != nil {
		return nil, err
	}
	glb64, _ := res["glb"].(string)
	if glb64 == "" {
		return nil, errors.New("the Blender scene is empty: there is nothing to save")
	}
	glb, err := base64.StdEncoding.DecodeString(glb64)
	if err != nil {
		return nil, fmt.Errorf("the export of Blender: %w", err)
	}
	version := glbVersion(glb)
	saved, err := n.Fm.SaveSlideScene(ctx, p.GetGroupId(), p.GetDigitalTwinId(), t.slide, map[string]any{"version": version, "glb": glb64})
	if err != nil {
		return nil, fmt.Errorf("the scene was not saved: %s", strings.TrimSpace(err.Error()))
	}
	out := map[string]any{"saved": saved, "slide": t.slide, "objects": res["objects"], "size_kb": len(glb) / 1024, "linked": true}
	if _, err := n.blender.execute(ctx, t, blenderLinkCode(t.slide, version)); err != nil {
		out["linked"] = false
	}
	if !saved {
		out["reason"] = "the slide already has this scene"
		return out, nil
	}
	if err := n.notifySlideScene(t.slide, version); err != nil {
		out["note"] = "saved, but the open viewers were not told: the user sees it when the slide is opened again"
	}
	return out, nil
}

// notifySlideScene tells the open viewers of the digital twin: {"newSlideModel": {slide, version, scene: true}}; version
// "": the slide was left without a scene ({slide, scene: true, removed: true})
func (n *AiAgentNode) notifySlideScene(slide, version string) error {
	return notifySlideScene(n.Fm, n.Pipeline.GetAssetId(), n.Pipeline.GetDigitalTwinId(), slide, version)
}

func notifySlideScene(fm common.Manager, assetId, digitalTwinId, slide, version string) error {
	topic := fm.GetTopicByTopicRef(assetId, digitalTwinId, "dtm2sim")
	if topic == nil {
		return errors.New("the digital twin has no topic dtm2sim")
	}
	notice := map[string]any{"slide": slide, "version": version, "scene": true}
	if version == "" {
		notice = map[string]any{"slide": slide, "scene": true, "removed": true}
	}
	msg, err := json.Marshal(map[string]any{"newSlideModel": notice})
	if err != nil {
		return err
	}
	return fm.NatsPublish(utils.TopicToNatsSubject(topic.TopicType, topic.GroupUid, topic.TopicUid), msg)
}
