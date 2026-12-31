# FEM solvers — `fem_runner` and the FEM Runner node, one slide for each type

Six slides, one for each way of using `fem_runner`, the service of the platform for long FEM calculations, through the
**FEM Runner** node:

| Slide | Type of the job | What it shows |
|---|---|---|
| *Solvers* | `viewer` | The same solid, a steel block clamped at its base with 100 kN across its top (a column of 1 × 1 × 4 m or a cube of 1 m), on ever finer meshes, by the three solvers of go.fem, each run in a table and a chart |
| *Shells* | `viewer` | The same with a shell, the roof of Scordelis and Lo |
| *Solve* | `solve` | A simply supported IPE beam: only the numbers, the result of `fem.Solve` in the end message, checked against the beam theory |
| *Parametric* | `parametric` | An inflated hall under its pressure and the wind: 143 nonlinear analyses, then the viewer interpolates between them |
| *Reduced* | `reduced` | A strip that bends and twists: 25 nonlinear analyses made into a reduced model, whose coefficients follow the sliders |
| *FEM JSON* | `viewer`, model in the node | A cantilever whose FEM model is written in the FEM Runner node, with values from the messages of a (simulated) load cell |

## Before you start

- Images `pipelines`, `admin_api`, `frontend` and `fem_runner` with go.fem **v0.15.0** or later (`analysis.solver`, and
  `fem.Estimate` in the Function nodes), published together.
- `fem_runner` deployed: `osi4iot service fem_runner on`. Its replica has 4 CPUs and 8 GB by default (CLI 2.0.11, fem_runner 2.0.4), and a job may take 80 % of that memory (about 6.5 GB).

- The solver `iterative` needs `fem_runner` **2.0.6** or later (go.fem v0.17.0), and `auto` takes it from **2.0.9** (v0.18.0).
- The panel *FEM runner logs* of the slide needs `admin_api` **2.0.4**, `frontend` **2.0.3** and `fem_runner` **2.0.5** or later:
  an older `admin_api` does not take the layout.
- The slide *FEM JSON* (the model written in the node, `payload.fem_runner_type`) needs `pipelines` **2.0.14** and
  `frontend` **2.0.7** or later: an older pipelines ignores the FEM JSON and refuses every message (no `payload.model`). The materials by name (`"S275"`) and the steel
  profiles (`{"profile": "IPE 300"}`) of the slides *Solve* and *FEM JSON* need go.fem v0.21.0 in `fem_runner`.

## Setting it up

1. Create an asset (any; the twin uses no devices) and a digital twin in it. The icon is `fem_solvers.svg`.
2. In the Viewer: *Viewer data › Load files…* with `viewer_data.zip`, and load everything.

## What to try

| Do this | What must happen |
|---|---|
| Start simulation; move the shape, n and the element | The panel under the 3D model gives nodes, equations, profile and the solver that `auto` would take, at once (`fem.Estimate`, nothing is solved) |
| TETRA10, n = 6, solver `skyline`, *Calculate on the server* | Accepted, calculating (the log of fem_runner), done: a row in *Runs*, a point in the chart, the mesh in 3D |
| The same with `mumps`, then n = 8 and 10 with each | MUMPS pulls ahead from n = 6: here (a PC) 1.8 s against 0.8 s at n = 6, 10.9 s against 2.4 s at n = 8 |
| `iterative`, n = 10, 14, 16 and 19 | Ahead of MUMPS in time and memory, the more the finer the mesh: here (a PC, 4 threads) n = 16 (418 k equations), which MUMPS cannot solve in 8 GB, takes 8 s and 2.6 GB; n = 19 (694 k), 13 s and 4.4 GB. The log tells the iterations, about 35, and what the multigrid keeps (1.1 GB with n = 20): the rest is the model, its matrices and its results |
| `auto`, n = 4 and 10 | The log says who solves and why: MUMPS or the skyline with fewer than 20 000 equations, the iterative solver with more; the table names it in *Solved by* |
| `iterative`, n = 24 | 1.38 M equations, 35 s and 8.6 GB with `fem_runner` 2.0.8 (13 GB before it): for a replica of 12 GB. In one of 8 GB the job fails and is not tried again |
| n = 12 with `skyline` | The job fails at once: the skyline needs about 5 GB. With `mumps` it is solved |
| n from 14 to 24 | The size is counted (no profile above 300 k equations: numbering the mesh takes too long for a Function). The server refuses a model that does not fit in its replica before solving it; MUMPS took 5.3 GB with TETRA10 n = 14 and 6.5 GB with TETRA4 n = 27. An exclusive pool with more memory solves larger ones |
| Shape `cube`, TETRA10, n = 19, each solver | As many equations as the column with n = 12 (173 k), but a larger profile. Here (a PC): column n = 12, skyline 2.5 GB of profile and 178 s, MUMPS 2.2 GB and 9.4 s; cube n = 19, skyline 4.4 GB and 615 s, MUMPS 3.0 GB and 14.8 s. Both need more than a replica of 4 GB. In the column MUMPS gains little memory (a slender solid is already well numbered by sections); in the cube the gap widens with n |
| n beyond what go.fem generates (500 000 nodes or elements) | The size panel says so and nothing is sent |
| *Solve in the pipeline* with n ≤ 6 | Solved by the skyline in the Function node itself and saved in 3D (green point); larger meshes are refused there |
| The panel *FEM runner logs* | *Logs*: the log of the calculation as it is written, with the memory MUMPS needs; *History*: the ended ones, each with its log |
| Slide *Shells*: *Solve in the pipeline* with n = 4, 8, 16 and 32 | The roof in 3D, and how far the middle of its free edge goes down: 0.3142 m with n = 8, 0.3033 with 16, 0.3012 with 32, against the 0.3024 m of the reference (finer meshes settle about 0.30) |
| Slide *Shells*: *Calculate on the server* with n = 100 and 200, `skyline` and `mumps` | Here (a PC, 4 threads): n = 100 (61 k equations), 5.5 s against 0.9 s; n = 200 (242 k), 82 s and 5.8 GB against 4 s and 2.1 GB |
| Slide *Shells*: n = 300, `mumps` | 542 k equations, 9 s and 4.5 GB. n = 400, the most this twin makes: 963 k equations, 24 s and 7.9 GB, for a replica of 12 GB (one of 8 GB gets to about n = 380, and to 320 before `fem_runner` 2.0.7) |
| *Clear the table* | The runs are forgotten |
| Slide *Solve*: L = 8 m, IPE 300, q = 10 kN/m, *Calculate on the server* | Accepted, calculating, solved: the result of `fem.Solve` came in the end message (about 23 kB). Deflection at mid-span 30.38 mm against 30.39 mm of 5qL⁴/384EI; moment 80.0 kN·m = qL²/8; reactions 40.0 kN; the charts of the deflection and of the moment along the beam |
| Slide *Solve*: IPE 240 and L = 12 m | Beyond L/250: the table says so |
| Slide *Parametric*: Start simulation, move the sliders | Each move solved live in the Function node (the membrane inflated, with the wind on its front or side) |
| Slide *Parametric*: *Calculate on the server* | A job of 143 analyses (17 MB): the panel tells how many are done; at the end the study is in the slide and the sliders only send `femResultsParameters` (the viewer interpolates, without solving). *Back to the live analysis* forgets it |
| Slide *Reduced*: Start simulation, move the sliders | Each move solved live, about 0.4 s |
| Slide *Reduced*: *Calculate on the server* | 25 nonlinear analyses; at the end the reduced model is in the slide and its `rom` in the twin's store: 11 fields, 0.06 % of error of the fields kept, 1.8 % of the interpolation leaving out each case. The sliders then send only `femResultsModalValues`, in about a millisecond. k = 2, T = 0: the deflection of the elastica, 0.4935·L |
| Slide *FEM JSON*: Start simulation, move the sliders | The message of the device in its panel (nested fields, an array, a key with a dot). A job at most every 2 s with the last values, the cantilever in 3D: IPE 300, 3 m, 10 kN gives 5.13 mm at the tip, P·L³/3EI |
| Slide *FEM JSON*: move a slider and back before 2 s | No job: the values are those of the last one (*Only when a value used by the FEM JSON changes*); `device.seq` changes with every message, but the FEM JSON does not read it |
| The FEM Runner node of the slide *FEM JSON*, tab *FEM JSON*: write `{{dev2pdb_9.x}}` | The editor says that `dev2pdb_9` is not a topic of the twin; deployed so, pipelines refuses the node |

Each button launches an **Action** node (`solve_block_on_server`, `hall_study`…), of Editors, with its history in the node.

CPU, time and memory are those of the whole job (reading the model, solving it, writing its results for the viewer),
as the FEM Runner node gives them.

## Tabs of the pipeline

| Tab | Class | What it has |
|---|---|---|
| *Hall (parametric)*, *Strip (reduced)* | View | The sliders over what the server calculated: any role, each person its own |
| *Solver benchmark* | Operate | The block and the shells, with their FEM Runner nodes |
| *FEM Runner* | Operate | A slide for each other type of the node: their buttons and the live analyses, for Editors |

## How it is made

- `nodes/benchmark.js` — the Function of the slide: the model (`"mesh": {"brick": …}` with `analysis.solver`), its size,
  and the job of its second output (kind `viewer`, saved in the slide).
- `nodes/shells.js` — the Function of the slide *Shells*: it makes the mesh of the roof (2·n² triangles `SHELL3D`, n from 4
  to 400), its size and its job. `iterative` is not offered: it takes 3D solids only.
- `nodes/server_status.js` — after the FEM Runner node (`onNew: queue`): what it says, and the run added to the twin's
  store (`solver_runs`); it asks the slide's node to draw the table again. Each slide has its copy: `build.py` writes its name in it.
- `nodes/beam.js`, `nodes/hall.js`, `nodes/strip.js` — the Functions of the slides *Solve*, *Parametric* and *Reduced*:
  the model live (except the beam), the job of their second output (`fem_runner_type` `solve`, `parametric` with
  `fem.Points`, `reduced` with its cases), and what their FEM Runner node says, which comes back to them: the result of
  `fem.Solve`, the end of the study, the `rom` kept in the twin's store.
- `nodes/hall_view.js`, `nodes/strip_view.js` — the sliders of those two slides once the server left its study or its reduced
  model in them: they read the twin's store and send only parameters or coefficients. They are in **View** tabs, so a Viewer
  moves them too, and each person sees its own.
- `nodes/gauge.js` and `nodes/cantilever.fem.json` — the slide *FEM JSON*: the Function that plays a load cell, and the
  model of the FEM Runner node (*Model*: FEM JSON in the node; *Minimum interval* 2 s; *Only when a value changes*).
- `build.py` — runs the nodes through a whole session with the platform's go.fem (`runner/`; the server's part, `fem.Solve` of the beam and
  `fem.ReducedModel` of the strip, too, and the FEM JSON is filled with the code of the FEM Runner node,
  `pipelines/nodes/femjson`) and writes
  `viewer_config.json`, `pipeline.yml` and `viewer_data.zip` (its 3D model is the one the pipeline solves with the
  default values). Run it after changing a node or go.fem:

      python3 build.py
