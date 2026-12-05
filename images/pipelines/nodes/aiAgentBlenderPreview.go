package nodes

import (
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"

	"pipelines/common"
)

// The preview of the Blender scene of the conversation: a picture rendered in the Blender of the turn (Workbench,
// aiAgentBlenderPreview.py) and shown to the user with the answer, below its text, as the charts (answerCharts). The
// agent does not see it (the tools return text): it gets instead a check of the scene (overall size, objects below
// the ground or floating, boxes that overlap) and the user says what to adjust.

const blenderPreviewTool = blenderServer + "__preview"

//go:embed aiAgentBlenderPreview.py
var blenderPreviewCode string

var blenderPreviewViews = []string{"iso", "front", "back", "left", "right", "top"}

// what the agent is told about the picture
const blenderPreviewNote = "The picture is shown to the user with your answer, below its text; you do not see it. " +
	"check, from the boxes of the objects, lists what may be wrong: floating (touching neither the ground nor another " +
	"object), below_ground, box_overlaps (a part fitted into another one is fine) and the overall size; fix what is " +
	"not intended before you describe the scene, and ask the user what to adjust. Do not link the picture or describe " +
	"how to open it."

type blenderPreview struct{ n *AiAgentNode }

func (t *blenderPreview) Name() string        { return blenderPreviewTool }
func (t *blenderPreview) DisplayName() string { return t.Name() }
func (t *blenderPreview) Internal() bool      { return false }
func (t *blenderPreview) Description() string {
	return "Renders a picture of the Blender scene of this conversation, shown to the user with your answer (you do not see " +
		"it), and returns a check of the scene: its size, the objects below the ground or floating, and those whose boxes " +
		"overlap. Call it after building or changing the scene, so that the user can see it and ask for adjustments."
}
func (t *blenderPreview) Parameters() map[string]interfaces.ParameterSpec {
	views := make([]any, len(blenderPreviewViews))
	for i, v := range blenderPreviewViews {
		views[i] = v
	}
	return map[string]interfaces.ParameterSpec{
		"view":  {Type: "string", Enum: views, Description: "Where the camera looks from: iso (default), front (-Y), back, left, right or top."},
		"title": {Type: "string", Description: "Title of the picture, in the user's language."},
	}
}
func (t *blenderPreview) Run(ctx context.Context, input string) (string, error) {
	return t.Execute(ctx, input)
}

func (t *blenderPreview) Execute(ctx context.Context, input string) (string, error) {
	var args struct {
		View  string `json:"view"`
		Title string `json:"title"`
	}
	if strings.TrimSpace(input) != "" {
		if err := json.Unmarshal([]byte(input), &args); err != nil {
			return "", fmt.Errorf("invalid arguments for %s: %v", blenderPreviewTool, err)
		}
	}
	out, err := t.n.previewBlenderScene(ctx, args.View, args.Title)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(out)
	return string(data), err
}

func (n *AiAgentNode) previewBlenderScene(ctx context.Context, view, title string) (map[string]any, error) {
	if view == "" {
		view = "iso"
	}
	if !slices.Contains(blenderPreviewViews, view) {
		return nil, fmt.Errorf("view must be one of %s", strings.Join(blenderPreviewViews, ", "))
	}
	title = strings.TrimSpace(title)
	if title == "" {
		title = "Blender scene"
	}
	if utf8.RuneCountInString(title) > 120 {
		title = string([]rune(title)[:120])
	}
	t := n.blender.current()
	if t == nil {
		return nil, errors.New("Blender is only available while answering a question")
	}
	ctx, cancel := context.WithTimeout(ctx, blenderSaveTimeout)
	defer cancel()
	code := strings.Replace(blenderPreviewCode, "__VIEW__", strconv.Quote(view), 1)
	res, err := n.blender.execute(ctx, t, code)
	if err != nil {
		return nil, err
	}
	jpeg64, _ := res["jpeg"].(string)
	if jpeg64 == "" {
		return nil, errors.New("the Blender scene has no visible objects: there is nothing to show")
	}
	jpeg, err := base64.StdEncoding.DecodeString(jpeg64)
	if err != nil {
		return nil, fmt.Errorf("the picture of Blender: %w", err)
	}
	if len(jpeg) > maxAnswerChartBytes {
		return nil, fmt.Errorf("the picture has %d KB: the chat takes %d KB", len(jpeg)>>10, maxAnswerChartBytes>>10)
	}
	id, err := n.Fm.KeepAgentImage(n.Pipeline.GetDigitalTwinId(), common.ChatChart{Title: title, MimeType: "image/jpeg", Data: jpeg})
	if err != nil {
		return nil, fmt.Errorf("the picture could not be kept: %w", err)
	}
	return map[string]any{"chart_id": id, "title": title, "view": view, "objects": res["objects"], "check": res["check"], "note": blenderPreviewNote}, nil
}
