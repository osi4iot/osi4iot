package nodes

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"regexp"
	"strings"

	"github.com/Ingenimax/agent-sdk-go/pkg/interfaces"

	"pipelines/logger"
)

// The Blender scene of a conversation linked to a slide: after it is saved in a slide (blender__save_scene_to_slide)
// or the model of a slide is opened in it (blender__open_slide_model), the changes asked in the chat reach the slide
// by themselves: at the end of each answer that used Blender, if the scene changed, it is saved in that slide again
// (or the slide is left without a scene, if the scene was emptied), and the open viewers load it. The link is a text
// datablock of the .blend (not exported to glTF): {"slide": <scope>, "version": <of the glb saved or opened; "": none>}.

const (
	blenderOpenSlideTool = blenderServer + "__open_slide_model"
	blenderLinkName      = ".osi4iot_slide"
	// the size of a slide's scene that Blender opens (admin_api SLIDE_SCENE_MAX_BYTES)
	blenderOpenMaxBytes = 50 << 20
	// it goes to Blender in pieces: the add-on takes requests of up to 10 MiB (the piece in base64, with the code)
	blenderOpenChunk = 4 << 20
)

// blenderExportCode exports the scene as a binary glTF: Z up in Blender, Y up in glTF; the modifiers applied; the
// custom properties of the objects as extras (type "sensor" and sensorRef link an object to a sensor of the asset, as
// in the models uploaded). It gives the link too; __ONLY_LINKED__: export only if the scene is linked to a slide.
const blenderExportCode = `import bpy, base64, json, os, tempfile
text = bpy.data.texts.get("` + blenderLinkName + `")
try:
    link = json.loads(text.as_string()) if text else None
except ValueError:
    link = None
link = link if isinstance(link, dict) else None
objects = [o.name for o in bpy.context.scene.objects]
result = {"objects": len(objects), "link": link}
if objects and (link or not __ONLY_LINKED__):
    path = os.path.join(tempfile.mkdtemp(), "scene.glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_extras=True, export_apply=True)
    with open(path, "rb") as f:
        result["glb"] = base64.b64encode(f.read()).decode("ascii")
    os.remove(path)
`

func blenderExport(onlyLinked bool) string {
	return strings.Replace(blenderExportCode, "__ONLY_LINKED__", map[bool]string{true: "True", false: "False"}[onlyLinked], 1)
}

// blenderLinkCode links the scene to a slide (the marker osi4iot_link_set is for the tests)
func blenderLinkCode(slide, version string) string {
	link, _ := json.Marshal(map[string]string{"slide": slide, "version": version})
	return fmt.Sprintf(`import bpy, json  # osi4iot_link_set
text = bpy.data.texts.get(%[1]q) or bpy.data.texts.new(%[1]q)
text.clear()
text.write(%[2]s)
text.use_fake_user = True
result = {}
`, blenderLinkName, pyString(string(link)))
}

// blenderClearCode empties the scene, unless it has objects not linked to any slide and replace is false
const blenderClearCode = `import bpy  # osi4iot_clear
text = bpy.data.texts.get("` + blenderLinkName + `")
objects = len(bpy.context.scene.objects)
if objects and not text and not __REPLACE__:
    result = {"refused": objects}
else:
    bpy.ops.wm.read_homefile(use_empty=True, use_factory_startup=True)
    result = {"cleared": objects}
`

// blenderChunkCode writes a piece of a file in the temporary folder of the turn's Blender
func blenderChunkCode(fileName string, piece []byte, first bool) string {
	mode := map[bool]string{true: "wb", false: "ab"}[first]
	return fmt.Sprintf(`import base64, os, tempfile  # osi4iot_chunk
with open(os.path.join(tempfile.gettempdir(), %s), %q) as f:
    f.write(base64.b64decode(%s))
result = {}
`, pyString(fileName), mode, pyString(base64.StdEncoding.EncodeToString(piece)))
}

// blenderImportCode opens that glTF file in the (empty) scene
func blenderImportCode(fileName string) string {
	return fmt.Sprintf(`import bpy, os, tempfile  # osi4iot_import
path = os.path.join(tempfile.gettempdir(), %s)
try:
    bpy.ops.import_scene.gltf(filepath=path)
finally:
    os.remove(path)
names = [o.name for o in bpy.context.scene.objects]
result = {"objects": len(names), "names": names[:60]}
`, pyString(fileName))
}

// pyString is a Python string literal (JSON's are valid Python)
func pyString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

type blenderLink struct {
	Slide   string `json:"slide"`
	Version string `json:"version"`
}

func linkOf(res map[string]any) *blenderLink {
	m, ok := res["link"].(map[string]any)
	if !ok {
		return nil
	}
	slide, _ := m["slide"].(string)
	version, _ := m["version"].(string)
	if !slideIdPattern.MatchString(slide) {
		return nil
	}
	return &blenderLink{Slide: slide, Version: version}
}

// glbVersion is the version of a scene saved: its file is blender_<version>.glb (admin_api sceneFileName)
func glbVersion(glb []byte) string {
	sum := sha256.Sum256(glb)
	return hex.EncodeToString(sum[:])[:16]
}

// syncLinkedScene saves the scene in the slide it is linked to, if it changed since it was saved or opened there; an
// empty scene leaves the slide without one. What it did ("": nothing).
func (n *AiAgentNode) syncLinkedScene(ctx context.Context, user string, run blenderRun) (string, error) {
	res, err := run(ctx, blenderExport(true))
	if err != nil {
		return "", err
	}
	link := linkOf(res)
	if link == nil {
		return "", nil
	}
	glb64, _ := res["glb"].(string)
	var glb []byte
	if glb64 != "" {
		if glb, err = base64.StdEncoding.DecodeString(glb64); err != nil {
			return "", fmt.Errorf("the export of Blender: %w", err)
		}
	}
	version := ""
	if len(glb) > 0 {
		version = glbVersion(glb)
	}
	if version == link.Version {
		return "", nil
	}
	p := n.Pipeline
	if why := viewerActionRefusal(ctx, n.Fm, p.GetGroupId(), user); why != "" {
		return "", fmt.Errorf("the scene of the slide %s was not changed: %s", link.Slide, why)
	}
	did := ""
	if version == "" {
		removed, err := n.Fm.RemoveSlideScene(ctx, p.GetGroupId(), p.GetDigitalTwinId(), link.Slide)
		if err != nil {
			return "", fmt.Errorf("the slide %s was not left without its scene: %s", link.Slide, strings.TrimSpace(err.Error()))
		}
		if removed {
			_ = n.notifySlideScene(link.Slide, "")
			did = "removed the scene of the slide " + link.Slide
		}
	} else {
		saved, err := n.Fm.SaveSlideScene(ctx, p.GetGroupId(), p.GetDigitalTwinId(), link.Slide, map[string]any{"version": version, "glb": glb64})
		if err != nil {
			return "", fmt.Errorf("the scene was not saved in the slide %s: %s", link.Slide, strings.TrimSpace(err.Error()))
		}
		if saved {
			_ = n.notifySlideScene(link.Slide, version)
			did = "saved the scene in the slide " + link.Slide
		}
	}
	if _, err := run(ctx, blenderLinkCode(link.Slide, version)); err != nil {
		return did, err
	}
	return did, nil
}

// blenderBeforeEnd is blenderTurns.beforeEnd: the changes of the answer reach the slide linked
func (n *AiAgentNode) blenderBeforeEnd(log *logger.Logger) func(ctx context.Context, t *blenderTurn, run blenderRun) {
	return func(ctx context.Context, t *blenderTurn, run blenderRun) {
		did, err := n.syncLinkedScene(ctx, t.user, run)
		switch {
		case err != nil:
			log.Warnf("AiAgentNode %s: the Blender scene of %s: %v", n.NodeUid, t.user, err)
		case did != "":
			log.Infof("AiAgentNode %s: the Blender scene of %s: %s", n.NodeUid, t.user, did)
		}
	}
}

// ---- the tool that opens the model of a slide

type blenderOpenSlide struct{ n *AiAgentNode }

func (t *blenderOpenSlide) Name() string        { return blenderOpenSlideTool }
func (t *blenderOpenSlide) DisplayName() string { return t.Name() }
func (t *blenderOpenSlide) Internal() bool      { return false }
func (t *blenderOpenSlide) Description() string {
	return "Opens in the Blender scene of this conversation the 3D model (the scene) of the slide the user is viewing in " +
		"the digital twin's Viewer, to change it: whether it was built here or uploaded. It replaces the scene of the " +
		"conversation (a scene linked to a slide is saved there first) and links it to that slide: from then on, at the " +
		"end of each answer, the changes are saved in the slide by themselves and the Viewer shows them (an empty scene " +
		"leaves the slide without a model). A slide without a model is linked with an empty scene. Only the editors and " +
		"administrators of the group can. The FEM models over the scene are not opened. If the scene has objects not " +
		"saved in any slide it refuses: ask the user whether to discard them, then call it with replace true."
}
func (t *blenderOpenSlide) Parameters() map[string]interfaces.ParameterSpec {
	return map[string]interfaces.ParameterSpec{
		"replace": {Type: "boolean", Description: "Discard the objects of the scene not saved in any slide (only after the user agreed)", Required: false},
	}
}
func (t *blenderOpenSlide) Run(ctx context.Context, input string) (string, error) {
	return t.Execute(ctx, input)
}

func (t *blenderOpenSlide) Execute(ctx context.Context, input string) (string, error) {
	var args struct {
		Replace bool `json:"replace"`
	}
	if strings.TrimSpace(input) != "" {
		_ = json.Unmarshal([]byte(input), &args)
	}
	out, err := t.n.openSlideModel(ctx, args.Replace)
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(out)
	return string(data), err
}

var gltfFileName = regexp.MustCompile(`(?i)\.(glb|gltf)$`)

func (n *AiAgentNode) openSlideModel(ctx context.Context, replace bool) (map[string]any, error) {
	t := n.blender.current()
	if t == nil {
		return nil, errors.New("Blender is only available while answering a question")
	}
	if t.slide == "" {
		return nil, errors.New("the user is not viewing a 3D Model panel of the digital twin's Viewer: ask them to open the slide (or the frame of its canvas) whose model is to be changed")
	}
	p := n.Pipeline
	if why := viewerActionRefusal(ctx, n.Fm, p.GetGroupId(), t.user); why != "" {
		return nil, fmt.Errorf("the model of a slide cannot be changed: %s", why)
	}
	ctx, cancel := context.WithTimeout(ctx, blenderSaveTimeout)
	defer cancel()
	run := n.blender.run(t)
	// the scene linked to a slide keeps its changes there
	if _, err := n.syncLinkedScene(ctx, t.user, run); err != nil {
		return nil, fmt.Errorf("the scene open now could not be saved in its slide, so it was not replaced: %w", err)
	}
	fileName, data, err := n.Fm.SlideScene(ctx, p.GetGroupId(), p.GetDigitalTwinId(), t.slide)
	if err != nil {
		return nil, fmt.Errorf("the model of the slide could not be read: %s", strings.TrimSpace(err.Error()))
	}
	if fileName != "" && (!gltfFileName.MatchString(fileName) || len(data) == 0) {
		return nil, fmt.Errorf("the model of the slide (%s) is not a glTF file", path.Base(fileName))
	}
	if len(data) > blenderOpenMaxBytes {
		return nil, fmt.Errorf("the model of the slide has %d MB: Blender opens up to %d MB", len(data)>>20, blenderOpenMaxBytes>>20)
	}
	cleared, err := run(ctx, strings.Replace(blenderClearCode, "__REPLACE__", map[bool]string{true: "True", false: "False"}[replace], 1))
	if err != nil {
		return nil, err
	}
	if k, ok := cleared["refused"]; ok {
		return nil, fmt.Errorf("the scene has %v objects not saved in any slide: ask the user whether to discard them (then call again with replace true) or to save them first in a slide", k)
	}
	out := map[string]any{"slide": t.slide, "linked": true,
		"note": "From now on the changes of this scene are saved in the slide at the end of each answer, and the Viewer shows them."}
	version := ""
	if fileName == "" {
		out["model"] = "the slide has no model: the scene is empty"
	} else {
		name := "osi4iot_open" + strings.ToLower(path.Ext(fileName))
		for off := 0; off < len(data); off += blenderOpenChunk {
			if _, err := run(ctx, blenderChunkCode(name, data[off:min(off+blenderOpenChunk, len(data))], off == 0)); err != nil {
				return nil, fmt.Errorf("the model of the slide could not be sent to Blender: %w", err)
			}
		}
		res, err := run(ctx, blenderImportCode(name))
		if err != nil {
			return nil, fmt.Errorf("the model of the slide could not be opened in Blender: %w", err)
		}
		out["model"], out["objects"], out["names"] = path.Base(fileName), res["objects"], res["names"]
		// what it is now, as it would be saved: an answer that changes nothing saves nothing
		exp, err := run(ctx, blenderExport(false))
		if err != nil {
			return nil, err
		}
		if glb, _ := base64.StdEncoding.DecodeString(fmt.Sprint(exp["glb"])); len(glb) > 0 {
			version = glbVersion(glb)
		}
	}
	if _, err := run(ctx, blenderLinkCode(t.slide, version)); err != nil {
		return nil, err
	}
	return out, nil
}
