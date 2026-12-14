# Blender and FEM Assistant: 3D geometry and FEM models from the chat

A digital twin that is, above all, a chat. The assistant builds 3D geometry with **Blender**, saves it as the scene of
a slide and calculates **structures by finite elements**: described in the chat or taken from the scene, with the
results drawn over it.

## Before you start

- Images `pipelines`, `admin_api` and `frontend` built from this repository and **published together**.
- The **Blender service** on: `osi4iot service blender on` (amd64 nodes only).
- LLMs enabled in the organization and in the group, and the chat assistant enabled in the digital twin.
- Saving or opening scenes from the chat needs an **Editor or administrator** of the group.

## Setting it up

1. Create an asset from `assetTopicsRef.json` and `assetSensorsRef.json`, or use one you already have: the assistant
   uses no devices. Create a digital twin in it with the chat assistant enabled. The icon is `blender_fem.svg`.
2. In the Viewer: *Viewer data › Load files…* with `viewer_data.zip`, and load everything.
3. If the node **Blender and FEM assistant** does not start, open it and choose a language model (the pipeline leaves
   `eu.anthropic.claude-haiku-5-5`). Modelling from photos needs a model that reads images in *Image model*.

## The slides

| # | Slide | What it is |
|---|---|---|
| 1 | How it works | What the assistant does and sentences to try |
| 2 | Example: a table from Blender to FEM | An example already calculated: a steel table made with Blender and its FEM model over it |
| 3 | Workshop | An empty 3D panel: the scenes are saved and the FEM models shown here. It has *The pipeline can replace this 3D model* checked, so the Viewers see the models of the chat too |

## A 15-minute tour

| # | Where | Ask in the chat | What must happen |
|---|---|---|---|
| 1 | Example | *How far does the middle of the top go down?* | It answers with the model shown (`model_id` `shown`), without calculating it again |
| 2 | Example | *And with 5 kN/m²?* | It calculates it without changing the slide |
| 3 | Example | *Open the model of the slide in Blender and remove the box* | It opens the scene in Blender. The scene is linked, so the box leaves the panel when the answer ends (Editors only) |
| 4 | Workshop | *Model a table of 1.2 × 0.8 m and 75 cm high, with a 3 cm timber top and four steel legs of 4 × 4 cm* | A picture from Blender in the chat. The 3D panel stays empty |
| 5 | Workshop | *Make the legs black and show it from the front* | Another picture, from the front |
| 6 | Workshop | *Save it in the slide* | The table appears in the 3D panel |
| 7 | Workshop | *Make the top 4 cm* | The panel changes by itself when the answer ends, without saving again |
| 8 | Workshop | *Calculate its structure* | It says how it took each object (top a plate, legs bars) and asks the materials, supports and loads missing |
| 9 | Workshop | *Legs fixed to the floor, its weight and 2 kN/m² on the top* | It calculates, gives the reactions and the deflection, and the FEM model is drawn over the table |
| 10 | Workshop | *Show me the von Mises stress* | The 3D panel goes to `Shell_Top_Von_Mises`, without calculating again |
| 11 | Workshop | *And with legs of 3 × 3 cm?* | It calculates again and the model changes |
| 12 | Workshop | *Calculate a portal frame of 6 × 4 m with HEB 200 columns, an IPE 300 beam and 20 kN of wind* | FEM only: the frame appears in the panel, without Blender |
| 13 | Workshop | Attach a photo of an object: *model this in Blender* | It builds it with simple shapes, says what it assumed and shows the picture |
| 14 | Workshop | Attach a sketch of a structure with its dimensions, supports and loads: *calculate this structure* | It says what it read (nodes, bars, supports, loads) and waits for you to confirm it; then it calculates it without Blender |

## The table of the example

`scenes/table.glb` is the table that Blender 5.2 exported for the tests of `fem.FromScene` (its objects renamed in
English):
- a steel top (`Top`) of 1.6 × 0.9 m and 3 cm;
- four legs (`Leg_1`…`Leg_4`) of 5 × 5 cm and a rail (`Rail`) of 4 × 6 cm;
- a granite plinth (`Plinth`) on the top;
- a timber box (`Box`) with `fem_role = ignore`.

Its FEM model is made by `fem_table/` (`go run`, with the platform's `go.fem`) as the chat would make it:
1. `fem.FromScene` reads the scene: the top is a `SHELL3D` plate, the legs and the rail are `FRAME3D` bars, the plinth
   is a rigid block and the box is ignored.
2. The legs are fixed, with the own weight and 2 kN/m² on the top.
3. It is solved and exported to the viewer as the FEM model `fem` of the slide, with the model kept in the results so
   that the chat can ask about it.

Results: vertical reaction 7.24 kN (4.36 kN of weight plus 2.88 kN of live load), largest deflection 0.25 mm and
largest von Mises stress of the top 3.98 MPa.

If you ask the chat to calculate something else in the slide *Example*, its model goes apart, as the FEM model `chat`,
because the model `fem` of that slide was loaded by hand. To work, use *Workshop*.

## Changing it

Everything comes from `build.py`:
- the agent's system prompt, in English like all the text the agent reads (it answers in the user's language);
- the texts of the slides;
- the calculation of the table.

After a change:

```
python3 build.py
```

It writes `viewer_data.zip`, `viewer_config.json` and `pipeline.yml` again, and keeps a copy of the old zip in
`backups/` (not in git). It needs Go and the pipelines code of this repository (`../../images/pipelines`). The first
time, `go run` downloads the modules of the pipeline.

## The chat inside

`sim2llm → Blender and FEM assistant (AI Agent) → llm2sim`:
- **MCP:** `blender`, `fem_solver`, `fem_results` and `calculate_expression1`.
- **Skills:** `blender-scenes`, `fem-modelling`, `materials`, `attachments`, `viewer-ui-options` and `answer-format`.

**The Blender scene:**
- Each user has their own Blender scene in each conversation. It is kept in the bucket and deleted with the chat
  history.
- What it builds is not seen in the 3D panel until you ask to save it (`blender__save_scene_to_slide`).
- From then on the scene is linked to the slide, and each change is saved by itself when the answer ends.
- `blender__open_slide_model` does the opposite: it takes the model of the slide to Blender to change it.

**The FEM models:**
- `fem_solver__from_scene` takes the structure from the scene of the slide in sight.
- `fem_solver__solve` calculates, and the platform puts each model solved in the 3D panel by itself, over the scene. No
  flow of the pipeline is needed for it.

**So that FEM reads well what Blender models:**
- each structural part is an object with its name;
- the parts that work together touch;
- the thicknesses are real;
- the materials have a clear name (*Steel*, *Concrete_C30*, *Timber_C24*);
- what carries nothing has `fem_role = ignore`.

The agent knows it from its system prompt, and explains it if you ask.
