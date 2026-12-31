# FEM Lab — a digital twin to understand `go.fem`

Nine slides with a simulator, each with **its own short, commented Function node**, and a chat that calculates, draws
and saves in 3D the structures you describe.

## Before you start

- Images `pipelines`, `admin_api` and `frontend` built from this repository and **published together**.
- For the chat: LLMs enabled in the organization and in the group, and the chat assistant enabled in the digital twin.

## Setting it up

1. Create an asset from `assetTopicsRef.json` and `assetSensorsRef.json` (or use one you already have: the laboratory
   uses no devices) and a digital twin in it, with the chat assistant enabled. The icon is `fem_lab.svg`.
2. In the Viewer: *Viewer data › Load files…* with `viewer_data.zip`, and load everything.
3. If the node **FEM assistant** does not start, open it and choose a language model.

## A 15-minute tour

In each slide with a simulator, choose the values and press **Calculate**: the result is for who pressed it, so a whole class
can work at once, Viewers too. The options (supports, edges, bases) are drop-down lists. *Save in 3D* saves the model in
the slide, for everyone, and only the Editors can. In the table, "move" a slider means to change it and press *Calculate*.

| # | Slide | Do this | What must happen |
|---|---|---|---|
| 1 | Beam | Nothing: the initial values | Deflection −15.238 mm, equal to the formula; stress 60 MPa |
| 2 | Beam | *Model with mistakes*: yes | The list of `fem.Validate`: which field is wrong |
| 3 | Beam | Change the depth and press the button *Save in 3D* | "✅ saved", and the 3D panel loads the new model by itself |
| 4 | Beam | Press *Save in 3D* many times in a row, moving a slider in between | After 10 saves in a row, `too soon`; `unchanged` if the model is the same |
| 5 | Frame | Choose `Bending_Moment_Z` in the settings of the 3D panel and move the wind W one way and the other | The bars become lines, and the diagram and its legend change with each calculation, without saving |
| 5b | Beam | Choose `Bending_Moment_Z` and double F; then, in FEM, move *Log diagram scale* and *Bar size in diagrams* | The strip doubles its height. With *Save sizes in the slide* (Editors) the sizes stay for everybody |
| 6 | Modes | Turn the deformation on in the 3D panel; *Show* = 2 and move the phase | The model moves with mode 2, saving nothing |
| 7 | Modes | *Show* = 0 and move the instant | The 3D follows the impact. f₁ = 2.11 Hz |
| 7b | Modes | With *Deformation* on, press ▶ on the bar over the 3D panel | The impact plays by itself, in 6 s and in a loop; the bar changes the instant and the speed |
| 8 | Plate | Elements per side from 24 to 4 | The error grows |
| 8b | Solid | The initial values; then *Elements in the depth* from 1 to 6 | With 4, the deflection is 21 % smaller than the beam's; with 6, 11 %: the 4-node tetrahedron is stiff in bending (the convergence curve). In 3D, `Stress_Sx`: tension at the top, compression at the bottom |
| 9 | Heat | Conductivity and hours | The flux matches U·ΔT |
| 9b | Heat | Choose `Temperature` and press ▶ on the bar of the 3D panel | The wall goes from 20 °C to its steady state, hour by hour (31 instants); the colours keep the scale of the whole animation |
| 10 | Earthquake | Frequency of the ground towards 3.56 Hz | Resonance; frame and 1 DOF almost equal |
| 10b | Slab | Move *Foundation* from 4 to 10 with the wind at 20 kN | The moment at the foot of the columns goes from almost 0 to that of the fixed case (the curve); in 3D, `Bending_Moment_Y` in the columns and `Shell_Top_Von_Mises` in the slab |
| 10c | Water tank | The initial values; then lower *Subgrade modulus K* from 50 to 5 | Weight of the water = reaction of the ground (580.8 kN); the settlement goes from 0.96 to 7.5 mm (almost 8 times and not 10: the bottom bends too). In 3D, `Shell_My'` in the walls |
| 10d | Chat | *Calculate this water tank* with the picture of the statement | It asks (or says) the values of L4, t2, h1 and E3, and uses `box`, `hydrostatic` and the ground in x, y, z |
| 11 | Chat | The questions of the slide *How it works* | Results, charts and the model in *Chat in 3D* |
| 12 | Any with a 3D scene | Add a slide with a scene (a glb, or made with Blender from the chat) and ask *calculate the structure of this scene* | It says how it took each object (bars, shells, blocks), asks materials, thicknesses, supports and loads, and draws the result over the scene of that slide |

## How to read the code

Open a Function node (or its copy in `nodes/`). They all follow the same steps:

1. **It is launched by the buttons of its slide**, each one an Action node: `p.action.name` is `calculate_beam` or `save_beam`,
   and `p` has the values of the sliders.
2. **The model is an object:** a mesh + `problem`, `materials`, `sections`, `supports` and `loads`.
3. **`fem.Solve(model)`**, and from its result it takes what it needs.
4. **It returns a message** with a key (`beam`, `frame`…) that the panels read: `dtm2sim.beam.maxDeflection`.
5. When asked, **`fem.SaveToSlide(fem.ToViewer(model), { slide })`**.

Start with `beam.js`, then `frame.js` and `modes.js`.

| Function | Where |
|---|---|
| `Beam`, `Validate`, `Solve` | `beam.js` |
| `ViewerUpdate` (live 3D) | `beam.js`, `frame.js`, `modes.js`, `plate.js`, `solid.js`, `heat.js`, `slab.js`, `tank.js` |
| Nodes and bars by hand, reactions, diagrams in 3D | `frame.js` |
| `modal`, `transient`, `ToViewer`, `ViewerCoordinates` | `modes.js` |
| `Rect`, `SHELL3D` shells | `plate.js` |
| `TETRA4` solids with the mesh by hand, loads on faces (`boundary`) | `solid.js` |
| Heat, `thermalTransient`, `dT` | `heat.js` |
| A mixed `SHELL3D` + `FRAME3D` mesh, elastic supports (`springs`), `springReactions` | `slab.js` |
| `Box` (a box of shells with an opening), a `hydrostatic` load, elastic ground in x, y, z | `tank.js` |
| Earthquake, `SdofDuhamel`, `SdofNewmark`, `Amplification` | `earthquake.js` |
| Animations in 3D (`animation` in the options of `ToViewer`) | `modes.js` (the impact), `heat.js` (the transient) |
| Keeping between messages what does not change with the slider that moves (a cache in a variable outside `calculate`) | `slab.js` (the curve against the foundation), `solid.js` (the convergence) |
| Asking `fem.Solve` only for the results that are read (`{ results: ["nodes.uz", "reactions"] }`): passing the whole result to the script costs almost as much as solving | `slab.js`, `solid.js`, `tank.js`, `plate.js` |

## The chat inside

`sim2llm → FEM assistant (AI Agent) → llm2sim`. The agent calculates with **`fem_solver`**, and the platform puts each
model solved, with all its results, in the 3D panel of the slide in sight by itself: no flow of the pipeline is needed
for it.

- In the slides with a simulator it goes apart, as the FEM model `chat` (and its sections `chat-sections`), so as not
  to overwrite the simulator's. In the others it is the model of the slide, and if the structure is the same with other
  data it changes without loading it again.
- A modal or transient analysis is animated (▶ on the bar of the 3D panel).
- If whoever asks is an Editor or administrator of the group, the model is saved in any 3D panel; for a Viewer, the
  panel needs the option *The pipeline can replace this 3D model*. 10 models can be saved in a row, and then one a
  minute.
- From any slide with a 3D scene, also one made with Blender, the agent takes its structure
  (`fem_solver__from_scene`): it asks the materials and thicknesses it does not know (`thicknesses`, e.g. that of a
  Blender surface without thickness), then supports and loads, and the result stays over the scene.
- If you ask for the stresses of a section ("how does the middle section of the beam work?"), the agent calculates them
  (`sections` of `fem_solver__solve`, a point of the bar) and gives you their values. Only if you ask to see them ("show
  them to me in the 3D model") does it draw them (`draw_sections`) in the same slide, each as a FEM model of its own
  (`sections--<section>`, or `sections` if there is one): beside its bar, on the side opposite to the bending moment
  diagram, with a small 3D legend next to it. In *Other FEM models* of the FEM settings you choose `Normal_Stress`,
  `Shear_Stress` or `Von_Mises` for each, and in *Placement in the scene* you move it (also with the gizmo), with its
  legend. They stay in the variants; when you ask for a new model, or "remove the sections", they go away.

The agent tells `fem_solver` what the user has described: size, number of bars, total load and position of the point
and distributed loads (`expected_…`). A model that does not match it is refused (`fem.Check`). The columns and beams
are made by `mesh.frame` (`fem.Frame`), and `summary.structure` says what has been calculated.

If you give the material only by its name ("steel", "C30/37"), it takes those of the materials table (skill
`materials`) and tells you; "concrete" alone is C25/30, "steel" S275, "timber" C24… You can also ask about their
properties. The **Stop** button of the chat stops the question being answered.

## Updating the zip

`viewer_data.zip` is made again with `python3 update_zip.py` from `viewer_config.json`, `pipeline.yml` and `nodes/`:
it calculates again with the platform's `go.fem` (`fem_viewer/`, which reads `../../images/pipelines`) the 3D model
each slide saves with the initial values of its simulator, and keeps the chat's. Do it after changing a node, the
configuration or `go.fem`: a model saved before a change of the FEM viewer may not take the live updates of the new
one. The nodes of `pipeline.yml` must be those of `nodes/` (it stops otherwise).

## Not here

`fem.FromSopy`, the harmonic analysis (`harmonic`) and the `thermomechanical` problem have no slide. You can ask the
chat for both analyses; `FromSopy` is in `images/pipelines/function_library/fem_guide.md`.
