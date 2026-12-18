# FEM solvers — skyline, MUMPS and the iterative solver in `fem_runner`

Two slides. The first one solves the same solid, a steel block clamped at its base with 100 kN across its top (a column of
1 × 1 × 4 m or a cube of 1 m), on ever finer meshes, by the three solvers of go.fem in `fem_runner`, and keeps each run in a table and a chart. The second one, *Shells*, does the same with a shell, the roof of Scordelis and Lo, with the number of elements of its mesh to choose.

## Before you start

- Images `pipelines`, `admin_api`, `frontend` and `fem_runner` with go.fem **v0.15.0** or later (`analysis.solver`, and
  `fem.Estimate` in the Function nodes), published together.
- `fem_runner` deployed: `osi4iot service fem_runner on`. Its replica has 4 CPUs and 8 GB by default (CLI 2.0.11, fem_runner 2.0.4), and a job may take 80 % of that memory (about 6.5 GB).

- The solver `iterative` needs `fem_runner` **2.0.6** or later (go.fem v0.17.0), and `auto` takes it from **2.0.9** (v0.18.0).
- The panel *FEM runner logs* of the slide needs `admin_api` **2.0.4**, `frontend` **2.0.3** and `fem_runner` **2.0.5** or later:
  an older `admin_api` does not take the layout.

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

CPU, time and memory are those of the whole job (reading the model, solving it, writing its results for the viewer),
as the FEM Runner node gives them.

## How it is made

- `nodes/benchmark.js` — the Function of the slide: the model (`"mesh": {"brick": …}` with `analysis.solver`), its size,
  and the job of its second output (kind `viewer`, saved in the slide).
- `nodes/shells.js` — the Function of the slide *Shells*: it makes the mesh of the roof (2·n² triangles `SHELL3D`, n from 4
  to 400), its size and its job. `iterative` is not offered: it takes 3D solids only.
- `nodes/server_status.js` — after the FEM Runner node (`onNew: queue`): what it says, and the run added to the twin's
  store (`solver_runs`); it asks the slide's node to draw the table again. Each slide has its copy: `build.py` writes its name in it.
- `build.py` — runs both nodes through a whole session with the platform's go.fem (`runner/`) and writes
  `viewer_config.json`, `pipeline.yml` and `viewer_data.zip` (its 3D model is the one the pipeline solves with the
  default values). Run it after changing a node or go.fem:

      python3 build.py
