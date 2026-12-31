# Digital twin examples

Digital twins ready to load in OSI4IOT (**Viewer data › Load files…** with their `viewer_data.zip`). Each folder has
its own README and the script that rebuilds it from its sources, using the platform's code in this repository
(`images/pipelines` for go.fem, `images/frontend/app` for the formulas).

| Folder | What it is |
|---|---|
| `examples_fem/` | 91 go.fem examples, one per slide, with simulators, benchmarks and a FEM and Blender chat assistant |
| `blender_fem_assistant/` | A chat assistant that builds Blender scenes and analyses them with go.fem (a table) |
| `fem_lab/` | A FEM lab: beam, frame, modes, plate, 3D solid, heat, earthquake, slab and water tank, live |
| `fem_solvers/` | Skyline, MUMPS and the iterative solver in `fem_runner`: one solid meshed ever finer, a table and a chart of the runs; and a shell (the roof of Scordelis and Lo) with the mesh to choose |
| `riverside_estate/` | An industrial estate beside a ravine on the Map panel: terrain, forecast, local wind, a flood simulator, alarms, a portal frame under the wind and a chat that reads the geo sets |
| `taxi_fleet/` | A taxi company and its six taxis as subassets in the asset graph: the Map panel follows them live with their trail, a simulator moves them, a chat that reads the graph |
| `floating_wind_turbine/` | A floating wind turbine (OC4 semisubmersible, NREL 5 MW) that moves live with the wind and waves of the forecast: motions, structure with go.fem, power forecast, alarms, fatigue and a chat |
| `class_dynamic_analysis/` | Class: dynamic analysis of a cart (1 DOF) and of a bar, on a Canvas |
| `class_potential_energy/` | Class: the principle of minimum total potential energy, bars and a cantilever |
| `class_thermomechanical_problems/` | Class: thermal strains, initial stresses and one-way thermomechanical coupling |
| `pdf_classes/` | Builds the students' PDFs of the classes from their `viewer_data.zip` |

The three classes are topics of a course: their assets are **conceptual** (without position, not on the map), in the
folders of the group that make the course, and the students open them from the **Contents** view of the home page
(docs/grafo_assets.md §18).

**As the file of an asset**: `asset_<example>.zip`, in the folder of each example, makes
its asset and its digital twin at once (Group admin › Assets management › *New asset* › *From file*). `python3 build_assets.py`
makes them again: run it after rebuilding a `viewer_data.zip`. That of `taxi_fleet` also makes its six taxis, in the folders Electric and Hybrid.

**Their pipelines have tabs** (docs/pestanas_pipeline.md): View, what is shown, whose simulators any role moves, each person its
own; Operate, what calculates, stores or watches. A View tab does not solve models: what calculates has a button, which launches
an **Action** node with the values of the simulator. `pipeline_tabs.py` writes the tabs and the actions. `taxi_fleet` and
`blender_fem_assistant` are one Operate tab.

`render_formulas.ts` draws LaTeX formulas as the platform's *Insert formula* does; the class builds use it.
Build outputs (`out/`, `backups/`) are not kept in git.
