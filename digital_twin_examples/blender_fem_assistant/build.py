"""Builds viewer_data.zip: a digital twin whose chat assistant builds 3D geometry with Blender and structural FEM models
(from that geometry or from a description), with three slides: how it works, the workshop (an empty 3D Model panel
where the scenes are saved and the models shown) and an example already calculated (the steel table of
scenes/table.glb, made with Blender, and its FEM model, made by fem_table with the platform's go.fem as the assistant
would: fem_solver__from_scene, supports and loads, fem_solver__solve)."""
import hashlib
import json
import os
import random
import shutil
import string
import subprocess
import tempfile
import zipfile
from datetime import datetime, timezone

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
random.seed(20261208)
PIPELINES = os.path.abspath(os.path.join(HERE, "..", "..", "images", "pipelines"))
TITLE = "Blender and FEM Assistant"
TAG = "Blender and FEM"


def uid(n=20):
    return "".join(random.choice(string.ascii_letters + string.digits) for _ in range(n))


class Literal(str):
    pass


yaml.add_representer(Literal, lambda d, s: d.represent_scalar("tag:yaml.org,2002:str", s, style="|"))

# ---------------------------------------------------------------------------------------------------------------
# Pipeline: Listen sim2llm -> AI Agent (Blender + fem_solver) -> Publish llm2sim. The agent-facing text is in English
# (it answers in the user's language).

SYSTEM_PROMPT = """# OSI, the Blender and FEM assistant

You are OSI, the assistant of a digital twin that builds 3D geometry in Blender and structural finite element (FEM)
models, for engineers and university students. Always answer in the user's language, briefly, with units.

## Three kinds of requests
1. **Geometry only** ("model a table", "a pump with two pipes", a photo or drawing to model): load the skill
   blender-scenes and follow it. Build in Blender, show it with blender__preview and ask what to adjust. Save it in
   the slide (blender__save_scene_to_slide) only when the user asks to.
2. **FEM only** ("a simply supported beam of 6 m with 10 kN/m", "a frame of 5 x 3 m", or an attached sketch or
   statement of a structure: load the skill attachments, say what you read and wait for the user to confirm it): load the skill fem-modelling,
   write the model in SI units and solve it with fem_solver__solve. The model solved appears by itself, with all its
   results, in the 3D Model panel of the slide the user is viewing: do not save it, and do not ask the user to load it.
3. **From the geometry to FEM** ("calculate the structure of this scene", "now calculate the table"): load
   fem-modelling and call fem_solver__from_scene, which reads the scene of the slide the user is viewing (a scene of
   the conversation linked to that slide is saved there first). If the scene is only in Blender (never saved in a
   slide), ask the user whether to save it in the slide first. Then:
   - say how each object was taken (bars, plates, curved shells, rigid blocks, solids, ignored) and its section or
     thickness;
   - ask the materials and thicknesses still missing (missing) and call from_scene again with materials and
     thicknesses (m);
   - ask the supports and loads the user has not given, and solve with model_id and changes;
   - the result is drawn over the scene.

## Geometry that FEM can read
When the user builds something to calculate it later (or asks how to do it), build it so that from_scene reads it:
- Each structural part is its own object with a clear name (Leg_1, Top, Beam_A).
- Parts that work together touch or overlap a little: a leg reaches the underside of the top. A gap leaves them apart.
- Real thicknesses: a plate of 3 cm is a box 0.03 m thick. A surface without thickness needs one later (thicknesses).
- Material names that say what they are (Steel, Concrete_C30, Timber_C24): from_scene recognises them.
- What carries no load (a decoration, a box on a table): the custom property fem_role = "ignore". A thick part that
  must still be a plate: fem_role = "shell".
- The model on the ground (z = 0): the lowest nodes are the set "base", for the supports.

## Rules
- Do not invent results: without a call to a tool, give no numbers.
- If a datum is missing (section, material (its name is enough), supports, position or value of a load), ask and WAIT.
  Do not calculate with an assumed value.
- When the user changes a datum (load, material, section, supports, size), solve again at once with model_id "last"
  and changes. Ask only what is ambiguous and changes the result.
- A material said only by its name ("steel", "S275", "C30/37 concrete"): write it as text, without values of your
  own, and say which material was taken and its E. Properties of materials: the skill materials.
- Before answering, check the order of magnitude with a formula (P*L/4, q*L^2/8) and the equilibrium (reactions
  against loads, equilibriumError). If they do not match, find the mistake and do not answer with that model.
- Say how many bars, shells and supports the model calculated has.
- "Show me Von Mises", "the bending moment", "the deformed shape" of the model calculated: do not solve again. Answer
  with the JSON of the skill viewer-ui-options (femSimulationResult: Shell_Top_Von_Mises, Bending_Moment_Z, Disp_Z...).
- What the 3D Model panel of a slide shows (maxima, reactions, values at nodes): fem_solver__solve with model_id
  "shown", and changes for a variant (not drawn).
- If a tool fails, do not repeat the same call: fix the arguments or tell the user what happened.
- A question with an attachment (photo, drawing, document): load the skill attachments and follow it.
- Only the Editors and administrators of the group can save or open scenes of a slide: if a tool says so, tell the user.
- The calculations are linear and elastic: do not certify a structure.

## The slides
- start: how the assistant works and examples to try.
- table: an example already calculated: a steel table made in Blender (top Top, legs Leg_1 to Leg_4, rail Rail, a
  granite plinth Plinth on the top and a box Box with fem_role ignore) and its FEM model: legs fixed at the floor, its
  weight and 2 kN/m2 on the top. Answer questions about it with model_id "shown". Do not save new scenes in this slide
  unless the user asks: suggest the slide workshop.
- workshop: an empty 3D Model panel: save the scenes and show the models here.
"""

COMMENT = ("Blender and FEM assistant: sim2llm -> AI Agent -> llm2sim. The agent builds geometry in Blender (MCP "
           "blender, one scene per user and conversation), saves it as the scene of the slide when asked, and calculates "
           "structures with fem_solver: described in the chat or taken from the scene (fem_solver__from_scene). Each "
           "model solved appears by itself, with its results, in the 3D Model panel of the slide in sight. Needs the "
           "Blender service on (osi4iot service blender on).")


def node(name, type_, x, y, settings, wires=None, outputs=1):
    return {"name": name, "nodeUid": uid(), "type": type_, "x": x, "y": y, "numOutputs": outputs, "debug": "off",
            "settings": settings, "wires": [[{"nodeEndUid": u} for u in out] for out in (wires or [])]}


publish = node("Publish llm2sim", "Publish", 650, 200, {"publishTo": "Topic reference", "topic": "llm2sim"}, outputs=0)
agent = node("Blender and FEM assistant", "AiAgent", 350, 200, {
    "systemPrompt": Literal(SYSTEM_PROMPT),
    "llmModel": "eu.anthropic.claude-haiku-5-5",
    "llmTemperature": 0.2,
    "llmTopK": 40,
    "llmTopP": 0.95,
    "mcpServers": ["calculate_expression1", "fem_results", "fem_solver", "blender"],
    "flowTools": [],
    "skills": ["platform:blender-scenes", "platform:fem-modelling", "platform:materials", "platform:attachments",
               "platform:viewer-ui-options", "platform:answer-format"],
    "imageModel": "eu.anthropic.claude-haiku-5-5",
}, wires=[[publish["nodeUid"]]])
listen = node("Listen sim2llm (chat)", "Listen", 40, 200, {"listenTo": "Topic reference", "topic": "sim2llm"},
              wires=[[agent["nodeUid"]]])
comment = node("Blender and FEM", "Comment", 40, 40, {"comment": COMMENT, "commentWidth": 640}, outputs=0)
pipeline = {"nodes": [comment, listen, agent, publish]}
pipeline_text = yaml.dump(pipeline, allow_unicode=True, sort_keys=False, width=120)

# ---------------------------------------------------------------------------------------------------------------
# The example: the table of the scene, calculated (fem_table)

with tempfile.TemporaryDirectory() as d:
    env = dict(os.environ, GOFLAGS="-mod=mod")
    if not os.path.exists("/usr/local/lib/libtokenizers.a"):
        env["CGO_LDFLAGS"] = "-L" + os.path.join(PIPELINES, "assets", "tokenizers_linux_amd64")
    subprocess.run(["go", "run", ".", os.path.abspath("scenes/table.glb"), d], check=True,
                   cwd=os.path.join(HERE, "fem_table"), env=env)
    with open(f"{d}/model.glb", "rb") as fh:
        fem_glb = fh.read()
    with open(f"{d}/results.json", "rb") as fh:
        fem_results = fh.read()
    with open(f"{d}/summary.json") as fh:
        summary = json.load(fh)
    with open(f"{d}/results.json") as fh:
        fields = {f["resultName"]: f for f in json.load(fh)["metadata"]["resultFields"]}
FEM_NAME = "fem_" + hashlib.sha256(fem_glb + fem_results).hexdigest()[:16]
with open("scenes/table.glb", "rb") as fh:
    scene_glb = fh.read()
SCENE_NAME = "blender_" + hashlib.sha256(scene_glb).hexdigest()[:16] + ".glb"

fz = summary["reactions"]["fz"]
disp = max(abs(fields["Disp_Z"]["minValue"]), abs(fields["Disp_Z"]["maxValue"]))
vm = fields["Shell_Top_Von_Mises"]["maxValue"]
mz = max(abs(fields["Bending_Moment_Z"]["minValue"]), abs(fields["Bending_Moment_Z"]["maxValue"]))
assert abs(fz - 7238.7) < 5, fz  # 4.36 kN of weight + 2 kN/m2 x 1.6 x 0.9 m


def num(x, digits=2):
    return f"{x:.{digits}f}"


# ---------------------------------------------------------------------------------------------------------------
# The viewer: three slides


def markdown(pid, title, x, y, w, h, text):
    return {"id": pid, "type": "markdown", "title": title, "x": x, "y": y, "w": w, "h": h, "text": text}


START = [
    markdown("start-1", "An assistant for Blender and FEM", 0, 0, 6, 12, """## Talk to the chat

Open the **chat** and ask in plain language. The assistant does three things:

**1. Geometry with Blender.** Describe a part, a piece of furniture, a machine or a structure, or **attach a picture** (a photo, a sketch, a drawing) and ask *model this in Blender*. It builds it in Blender and shows you a picture. Ask for changes (*thicker legs*, *a timber top*) until you like it, and then *save it in the slide*.

**2. From the geometry to FEM.** With a scene in the slide, ask *calculate the structure of this scene*. It tells you how it took each object (bars, plates, rigid blocks, solids), asks the materials, thicknesses, supports and loads that are missing, and draws the results **over the scene**.

**3. A FEM model directly.** Without Blender: describe a structure with its data (*a simply supported beam of 6 m, IPE 200, with 10 kN/m*), or **attach a picture** of it (the sketch or the statement of a problem, with its dimensions, supports and loads) and ask *calculate this structure*. It first tells you what it read and waits for you to confirm it. It calculates it with the platform's finite element solver, and the model appears by itself in the 3D panel, with all its results.

## Before you start

- The chat works on the slide in sight: go to **Example** to see a table already calculated, or to **Workshop** to create.
- Blender has its own scene, one per user and conversation: what you build does not appear in the 3D panel until you save it. From then on, each change you ask for is saved by itself when the answer ends.
- Saving scenes is for the Editors and administrators of the group."""),
    markdown("start-2", "The slides", 6, 0, 6, 4, """| Slide | What for |
|---|---|
| How it works | This one: what the assistant does and what to ask |
| Example: a table from Blender to FEM | A table made with Blender, calculated over its scene |
| Workshop | An empty 3D panel: save your scenes here and see the FEM models |"""),
    markdown("start-3", "Try it in the chat", 6, 4, 6, 8, """In **Example**: *how far does the middle of the top go down?*, *what is the reaction of each leg?*

In **Workshop**:

1. *Model a table of 1.2 × 0.8 m and 75 cm high, with a 3 cm timber top and four steel legs of 4 × 4 cm.*
2. *Make the legs black and show it from the front.*
3. *Save it in the slide.*
4. *Calculate its structure: legs fixed to the floor, its weight and 2 kN/m² on the top.*
5. *Show me the von Mises stress of the top.*
6. *And with legs of 3 × 3 cm?*
7. *Calculate a portal frame of 6 × 4 m with HEB 200 columns, an IPE 300 beam and 20 kN of wind.* (FEM only)
8. Attach a photo of an object: *model this in Blender*.
9. Attach a sketch of a structure with its dimensions, supports and loads: *calculate this structure*."""),
]

WORKSHOP = [
    {"id": "workshop-3d", "type": "model", "title": "3D model", "x": 0, "y": 0, "w": 8, "h": 12, "modelFromPipeline": True},
    markdown("workshop-t", "Three things to do here", 8, 0, 4, 12, """Open the **chat** and ask. The result appears in the 3D panel of this slide.

### 1. Geometry with Blender

*Model a table of 1.2 × 0.8 m and 75 cm high, with a 3 cm timber top and steel legs of 4 × 4 cm.*

Or **attach a picture** (photo, sketch, drawing): *model this in Blender*. It tells you the sizes it assumed.

- Each answer brings a **picture**: ask for changes until you like it.
- *Save it in the slide* and it appears in the panel. From then on, each change you ask for is saved by itself.
- To change a model that is already here: *open it in Blender*.

### 2. From that geometry to FEM

With the scene in the panel: *calculate the structure of this scene*.

- It tells you how it took each object (bars, plates, blocks) and asks materials, thicknesses, supports and loads.
- The FEM model is drawn **over the scene**.

So that it reads it well: each part an object with a name; the parts that work together touch; real thicknesses; materials with a clear name (*Steel*, *Timber_C24*); what carries nothing, marked to be **ignored**.

### 3. A FEM model directly

Without Blender: *calculate a portal frame of 6 × 4 m, HEB 200 columns, an IPE 300 beam and 20 kN of wind*.

Or **attach a picture** of the structure (a sketch or a statement with dimensions, supports and loads): *calculate this structure*. It tells you what it read and waits for you to confirm it.

- It asks what is missing and calculates it. The model appears in the panel with all its results.

### After 2 or 3

*Show me the bending moment*, *the deformed shape*, *and with twice the load?*. Or choose the result in the settings of the 3D panel (**FEM**).

**Who can do what:** saving or opening scenes, the Editors and administrators of the group. The FEM models are shown to everybody."""),
]

TABLE = [
    {"id": "table-3d", "type": "model", "title": "Steel table", "x": 0, "y": 0, "w": 8, "h": 12},
    markdown("table-t", "The table, calculated", 8, 0, 4, 12, f"""A scene made with **Blender** and, over it, its **FEM** model, as the chat would make it.

**How it read the scene** (`fem_solver__from_scene`)

| Object | In the model |
|---|---|
| Top, 1.6 × 0.9 m, 3 cm | `SHELL3D` plate, 156 triangles |
| Leg_1…4, 5 × 5 cm | `FRAME3D` bars |
| Rail, 4 × 6 cm | `FRAME3D` bar |
| Granite plinth | Rigid block: only its weight |
| Box | Ignored (`fem_role = ignore`) |

Materials by their name in Blender: *Steel* → S275, *Granite* → granite.

**Why does the rail look apart from the top?** It is fixed under the top and works with it as a stiffener (a T section): it shares its nodes, in the mid-plane of the top, and reaches its real axis by a **rigid offset of 4.5 cm** (half the top + half the rail). The viewer draws the top without thickness in its mid-plane and the bar on its axis: the strip between them is that offset, not a gap. That is why the rail also takes load from the top.

**The calculation:** legs fixed to the floor, own weight and 2 kN/m² on the top.

- Vertical reaction: **{num(fz / 1000)} kN** = 4.36 kN of weight + 2.88 kN of live load.
- Largest deflection: **{num(disp * 1000)} mm**.
- Largest von Mises stress of the top: **{num(vm / 1e6)} MPa**; largest moment in the bars: **{num(mz, 0)} N·m**.

**See it:** in the settings of the 3D panel, **FEM**, choose `Disp_Z`, `Shell_Top_Von_Mises` or `Bending_Moment_Z`, and turn the deformation on.

**Ask the chat:** *how far does the middle of the top go down?*, *what is the reaction of each leg?*, *and with 5 kN/m²?* (it calculates it without changing this slide)."""),
]

slides = [
    {"id": "start", "title": "How it works", "tag": TAG, "panels": START},
    {"id": "table", "title": "Example: a table from Blender to FEM", "tag": TAG, "panels": TABLE},
    {"id": "workshop", "title": "Workshop", "tag": TAG, "panels": WORKSHOP},
]

config = {
    "format": "osi4iot-viewer-config",
    "version": 1,
    "exportedAt": "2026-12-08T12:00:00.000Z",
    "source": {"description": TITLE},
    "layout": {"version": 2, "time": {"from": "now-15m", "to": "now", "refresh": "5s"}, "simulatorPlaced": True,
               "slides": slides},
    "viewerSettings": {"lighting": {"lightingPreset": "studio", "environment": "neutral", "environmentIntensity": 1,
                                    "environmentRotation": 0, "environmentBackground": False, "backgroundBlur": 0.5,
                                    "toneMapping": "neutral", "exposure": 1, "keyLight": True, "keyLightIntensity": 2,
                                    "keyLightFollowsCamera": True, "ambientLight": False, "ambientLightIntensity": 1,
                                    "spotLight": False, "spotLightPower": 5, "pointLight": False, "pointLightPower": 5,
                                    "showShadows": False, "contactShadows": True, "ambientOcclusion": False,
                                    "bloom": False, "bloomIntensity": 0.6, "thinGlass": False}},
}

manifest = {
    "format": "osi4iot-viewer-data",
    "version": 3,
    "digitalTwinUid": "",
    "description": TITLE,
    "created": datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc).isoformat().replace("+00:00", "Z"),
    "parts": {
        "config": "viewer_config.json",
        "slides": {"table": {"model": SCENE_NAME,
                            "femModels": {"fem": {"model": f"{FEM_NAME}.glb", "fem": [f"{FEM_NAME}.json"]}}}},
        "pipeline": "pipeline.yml",
    },
}

config_text = json.dumps(config, ensure_ascii=False, indent=2)
if os.path.exists("viewer_data.zip"):
    os.makedirs("backups", exist_ok=True)
    shutil.copy("viewer_data.zip", f"backups/viewer_data_{datetime.now():%Y%m%d_%H%M%S}.zip")
with zipfile.ZipFile("viewer_data.zip", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("viewer_config.json", config_text)
    z.writestr(f"slides/table/models/{SCENE_NAME}", scene_glb, compress_type=zipfile.ZIP_STORED)
    z.writestr(f"slides/table/femModels/fem/model/{FEM_NAME}.glb", fem_glb, compress_type=zipfile.ZIP_STORED)
    z.writestr(f"slides/table/femModels/fem/fem/{FEM_NAME}.json", fem_results)
    z.writestr("pipeline/pipeline.yml", pipeline_text)
    z.writestr("manifest.json", json.dumps(manifest, indent=2))

with open("viewer_config.json", "w", encoding="utf-8") as fh:
    fh.write(config_text)
with open("pipeline.yml", "w", encoding="utf-8") as fh:
    fh.write(pipeline_text)
print(f"ok: reaction {fz:.1f} N, deflection {disp * 1000:.3f} mm, von Mises {vm / 1e6:.2f} MPa, Mz {mz:.0f} N·m")
