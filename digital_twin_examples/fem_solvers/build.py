"""Builds the FEM solvers twin: viewer_config.json, pipeline.yml and viewer_data.zip, from the Function nodes of
nodes/. It first runs them through a whole session with the platform's go.fem (runner/, which stops on what is wrong):
the models the pipeline solves with the default values are the 3D models of the zip.

    python3 build.py

Run it after changing a node or go.fem. Needs Go, and the pipelines' tokenizers (CGO_LDFLAGS, as for images/pipelines).
"""

import hashlib
import json
import os
import random
import string
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from pipeline_tabs import button_actions, names_of, pipeline_file, tab, with_actions  # noqa: E402
PIPELINES = os.path.normpath(os.path.join(HERE, "../../images/pipelines"))
TITLE = "FEM solvers"
SLIDE = "solvers"
SHELLS = "shells"
random.seed(20261217)


def uid(n=20):
    return "".join(random.choice(string.ascii_letters + string.digits) for _ in range(n))


class Literal(str):
    pass


yaml.add_representer(Literal, lambda d, s: d.represent_scalar("tag:yaml.org,2002:str", s, style="|"))


def node_script(name, slide=None):
    """slide: the one of a node that each slide has a copy of (server_status.js)."""
    with open(os.path.join(HERE, "nodes", name), encoding="utf-8") as fh:
        text = fh.read()
    if slide:
        mark = f'const SLIDE = "{SLIDE}";'
        assert text.count(mark) == 1, name
        text = text.replace(mark, f'const SLIDE = "{slide}";')
    return text


# the buttons of the simulators: the action that each one launches (its name, what it does and its settings)
BLOCK_ACTIONS = {
    "calc": ("solve_block_on_server", "Solve the block on the server. fem_runner solves the mesh and solver given and saves its results in "
             "the slide; the run is added to the table.", {"effects": ["costly", "changes"], "estimatedTime": "from seconds to minutes"}),
    "local": ("solve_block_in_pipeline", "Solve the block in the pipeline. Only for small meshes, by the skyline; its results are saved in "
              "the slide and the run is added to the table.", {"effects": ["changes"], "estimatedTime": "up to 10 s"}),
    "clear": ("clear_block_runs", "Clear the table of the block. Its runs are forgotten.", {"effects": ["changes"]}),
}
SHELL_ACTIONS = {
    "calc": ("solve_shells_on_server", "Solve the roof of shells on the server. fem_runner solves the mesh and solver given and saves its results in "
             "the slide; the run is added to the table.", {"effects": ["costly", "changes"], "estimatedTime": "from seconds to minutes"}),
    "local": ("solve_shells_in_pipeline", "Solve the roof of shells in the pipeline. Only for small meshes, by the skyline; its results are saved in "
              "the slide and the run is added to the table.", {"effects": ["changes"], "estimatedTime": "up to 10 s"}),
    "clear": ("clear_shells_runs", "Clear the table of the roof of shells. Its runs are forgotten.", {"effects": ["changes"]}),
}
SERVER = {"effects": ["costly", "changes"], "estimatedTime": "about a minute"}
BEAM_ACTIONS = {"calc": ("solve_beam", "Solve the beam on the server. fem_runner solves it and gives back its deflection, moments and "
                         "reactions, checked against the beam theory.", {"effects": ["costly"], "estimatedTime": "some seconds"})}
HALL_ACTIONS = {
    "calc": ("hall_study", "Calculate the study of the hall. fem_runner does 143 analyses of the inflated hall (pressure and winds) and "
             "saves the study in the slide, whose sliders then interpolate. The values of the sliders are not used.", SERVER),
    "live": ("hall_forget_study", "Forget the study of the hall. The sliders of the Editors solve it live again.", {"effects": ["changes"]}),
}
STRIP_ACTIONS = {
    "calc": ("strip_reduced_model", "Calculate the reduced model of the strip. fem_runner does 25 nonlinear analyses and saves the reduced "
             "model in the slide, whose sliders then follow it. The values of the sliders are not used.", SERVER),
    "live": ("strip_forget_model", "Forget the reduced model of the strip. The sliders of the Editors solve it live again.", {"effects": ["changes"]}),
}


def run_nodes(out):
    env = dict(os.environ, GOFLAGS=os.environ.get("GOFLAGS", "-mod=mod"))
    if not os.path.exists("/usr/local/lib/libtokenizers.a"):
        env.setdefault("CGO_LDFLAGS", "-L" + os.path.join(PIPELINES, "assets", "tokenizers_linux_amd64"))
    subprocess.run(["go", "run", ".", os.path.join(HERE, "nodes"), out], check=True, cwd=os.path.join(HERE, "runner"),
                   env=env)


SIMULATOR = {
    "shape": {"type": "list", "label": "Shape", "units": "", "options": ["column", "cube"], "defaultValue": "column"},
    "n": {"label": "Elements per side of the section", "units": "-", "minValue": 2, "maxValue": 48, "defaultValue": 6,
          "step": 1},
    "elemType": {"type": "list", "label": "Element", "units": "", "options": ["TETRA10", "HEXA8", "TETRA4"],
                 "defaultValue": "TETRA10"},
    "solver": {"type": "list", "label": "Solver", "units": "", "options": ["auto", "skyline", "mumps", "iterative"],
               "defaultValue": "auto"},
    "calc": {"type": "button", "label": "Calculate on the server"},
    "local": {"type": "button", "label": "Solve in the pipeline (small meshes)"},
    "clear": {"type": "button", "label": "Clear the table"},
}

ABOUT = """**Skyline, MUMPS or iterations?** The same solid, a steel block clamped at its base with 100 kN across its top, a column of
1 × 1 × 4 m or a cube of 1 m, meshed ever finer, solved by the three solvers of go.fem in `fem_runner`, the service of the platform for
long calculations.

- **Skyline**: go.fem's own L·D·Lᵀ, which keeps the matrix by columns down to its first value (the *profile*). Its cost
  grows as the square of the height of the columns: fine for bars, shells and small solids, slow and heavy for large
  solids.
- **MUMPS**: a sparse multifrontal solver (in `fem_runner` only, not in the pipelines or the browser), which keeps
  only the values that are not zero and orders the equations to create few. `auto` takes it from 10⁸ operations.
- **Iterative** (in `fem_runner` only): the conjugate gradient with a multigrid (AMGCL). It makes no factors, so its
  memory grows with the mesh: the one for large solids. Thin plates and slender pieces are for MUMPS. `auto` takes it for
  compact solids from 20 000 equations, as these, and the log says which solver it chose and why.

### Try it

1. Press **Start simulation**. The panel below the 3D model tells the size of the mesh chosen (without solving it).
2. TETRA10, n = 6, solver `skyline`: **Calculate on the server**. Then `mumps` and `iterative`, and again with n = 8 and 10. Each run
   comes to the table and the chart, and its results to the 3D model.
3. Larger meshes: the server refuses at once a model that does not fit in its replica (a job may take 80 % of its
   container, about 6.5 GB of the 8 GB by default). MUMPS took 5.3 GB with TETRA10 n = 14 (283 k equations) and n = 16
   does not fit, but `iterative` solves up to about n = 22 (1.07 M) in those 8 GB; an
   exclusive pool with more memory solves larger ones (`osi4iot service fem_pool`). The column goes up to n = 24 (1.4 M equations), the most go.fem generates.
4. **Shape** `cube`: the same with a cube (n = 19 has as many equations as the column with n = 12). In a slender column
   numbering by sections is almost the best there is, and MUMPS keeps about half the values of the profile; in a cube
   the skyline's profile grows faster (N^5/3 against N^4/3 for the nested dissection of MUMPS) and the gap widens with n.
5. **Solve in the pipeline**: the small meshes, by the skyline, in the Function node itself (10 s at most).

CPU and time are those of the whole job: reading the model, solving it and writing its results for the viewer.
`solver` is a key of `analysis` (`auto`, `skyline`, `mumps` or `iterative`)."""


SHELL_SIMULATOR = {
    "n": {"label": "Elements per side of the roof", "units": "-", "minValue": 4, "maxValue": 400, "defaultValue": 16,
          "step": 2},
    "solver": {"type": "list", "label": "Solver", "units": "", "options": ["auto", "skyline", "mumps"],
               "defaultValue": "auto"},
    "calc": {"type": "button", "label": "Calculate on the server"},
    "local": {"type": "button", "label": "Solve in the pipeline (small meshes)"},
    "clear": {"type": "button", "label": "Clear the table"},
}

SHELL_ABOUT = """**The roof of Scordelis and Lo**, the classic test of shell elements: a cylindrical vault (radius 25 m,
length 50 m, 80° of arc, 0.25 m thick) that rests on rigid diaphragms at its two curved ends, its straight edges free,
under its own weight. **n** is the number of elements per side: 2·n² triangles `SHELL3D`, of 6 degrees of freedom per
node.

### Try it

1. Press **Start simulation** and move **n**: the panel below the 3D model tells the size of the mesh.
2. **Solve in the pipeline** with n = 4, 8, 16, 32: it also tells how far the middle of a free edge goes down, against
   the 0.3024 m of the reference. n = 16 is already near; finer meshes settle about 0.30 m.
3. **Calculate on the server** with n = 100 and 200, solver `skyline` and then `mumps`: the same shell, with the CPU and
   the memory of each in the table and the chart.

4. Finer still, by `mumps`: n = 300 (542 k equations) takes about 4.5 GB, and n = 400 (963 k) 8 GB: it needs
   a replica of 12 GB. One of 8 GB gets to about n = 380.

A shell is a surface: its matrix fills in much less than that of a solid with the same equations, so MUMPS is at ease
with n = 200, 242 k equations: here (a PC, 4 threads) 4 s and 2.1 GB, against 82 s and 5.8 GB of the skyline. The iterative solver takes 3D solids only.

CPU and time are those of the whole job: reading the model, solving it and writing its results for the viewer."""


def shells_slide():
    s = SHELLS
    panels = [
        {"id": f"{s}-sim", "type": "simulator", "x": 0, "y": 0, "w": 3, "h": 12, "title": "Simulator: press Start simulation",
         "format": with_actions(SHELL_SIMULATOR, **names_of(SHELL_ACTIONS))},
        {"id": f"{s}-3d", "type": "model", "x": 3, "y": 0, "w": 6, "h": 7, "title": "3D model: the last mesh solved",
         "modelFromPipeline": True},
        {"id": f"{s}-res", "type": "markdown", "title": "This mesh and the server", "x": 3, "y": 7, "w": 3, "h": 5,
         "text": f"{{{{dtm2sim.{s}.size}}}}\n\n{{{{dtm2sim.{s}.server}}}}"},
        {"id": f"{s}-chart", "type": "dataChart", "x": 6, "y": 7, "w": 3, "h": 5, "title": "CPU against equations",
         "data": {"kind": "xy", "series": [
             {"source": "dtm2sim", "x": f"{s}.sky_eq", "y": f"{s}.sky_cpu", "name": "skyline (server)", "style": "scatter",
              "color": "#ff9830"},
             {"source": "dtm2sim", "x": f"{s}.mumps_eq", "y": f"{s}.mumps_cpu", "name": "MUMPS (server)",
              "style": "scatter", "color": "#5794f2"},
             {"source": "dtm2sim", "x": f"{s}.local_eq", "y": f"{s}.local_cpu", "name": "skyline (pipeline)",
              "style": "scatter", "color": "#73bf69"}],
             "xLabel": "equations", "yLabel": "CPU (s)", "legend": True, "rescale": True}},
        {"id": f"{s}-about", "type": "markdown", "title": "About this shell", "x": 9, "y": 0, "w": 3, "h": 4,
         "text": SHELL_ABOUT},
        {"id": f"{s}-runs", "type": "markdown", "title": "Runs", "x": 9, "y": 4, "w": 3, "h": 3,
         "text": f"{{{{dtm2sim.{s}.runs}}}}"},
        {"id": f"{s}-logs", "type": "femRunnerLogs", "title": "FEM runner logs", "x": 9, "y": 7, "w": 3, "h": 5},
    ]
    return {"id": s, "title": "Shells: the roof of Scordelis and Lo", "tag": "Shells", "panels": panels}


def slide():
    s = SLIDE
    panels = [
        {"id": f"{s}-sim", "type": "simulator", "x": 0, "y": 0, "w": 3, "h": 12, "title": "Simulator: press Start simulation",
         "format": with_actions(SIMULATOR, **names_of(BLOCK_ACTIONS))},
        {"id": f"{s}-3d", "type": "model", "x": 3, "y": 0, "w": 6, "h": 7, "title": "3D model: the last mesh solved",
         "modelFromPipeline": True},
        {"id": f"{s}-res", "type": "markdown", "title": "This mesh and the server", "x": 3, "y": 7, "w": 3, "h": 5,
         "text": f"{{{{dtm2sim.{s}.size}}}}\n\n{{{{dtm2sim.{s}.server}}}}"},
        {"id": f"{s}-chart", "type": "dataChart", "x": 6, "y": 7, "w": 3, "h": 5, "title": "CPU against equations",
         "data": {"kind": "xy", "series": [
             {"source": "dtm2sim", "x": f"{s}.sky_eq", "y": f"{s}.sky_cpu", "name": "skyline (server)", "style": "scatter",
              "color": "#ff9830"},
             {"source": "dtm2sim", "x": f"{s}.mumps_eq", "y": f"{s}.mumps_cpu", "name": "MUMPS (server)",
              "style": "scatter", "color": "#5794f2"},
             {"source": "dtm2sim", "x": f"{s}.iter_eq", "y": f"{s}.iter_cpu", "name": "iterative (server)",
              "style": "scatter", "color": "#b877d9"},
             {"source": "dtm2sim", "x": f"{s}.local_eq", "y": f"{s}.local_cpu", "name": "skyline (pipeline)",
              "style": "scatter", "color": "#73bf69"}],
             "xLabel": "equations", "yLabel": "CPU (s)", "legend": True, "rescale": True}},
        {"id": f"{s}-about", "type": "markdown", "title": "About this twin", "x": 9, "y": 0, "w": 3, "h": 4, "text": ABOUT},
        {"id": f"{s}-runs", "type": "markdown", "title": "Runs", "x": 9, "y": 4, "w": 3, "h": 3,
         "text": f"{{{{dtm2sim.{s}.runs}}}}"},
        {"id": f"{s}-logs", "type": "femRunnerLogs", "title": "FEM runner logs", "x": 9, "y": 7, "w": 3, "h": 5},
    ]
    return {"id": s, "title": "Skyline, MUMPS and iterative", "tag": "Solvers", "panels": panels}


PROFILES = ["IPE 200", "IPE 240", "IPE 300", "IPE 360", "IPE 400", "IPE 450", "IPE 500"]

BEAM_SIMULATOR = {
    "L": {"label": "Span", "units": "m", "minValue": 2, "maxValue": 16, "defaultValue": 8, "step": 0.5},
    "profile": {"type": "list", "label": "Profile", "units": "", "options": PROFILES, "defaultValue": "IPE 300"},
    "q": {"label": "Uniform load", "units": "kN/m", "minValue": 0, "maxValue": 40, "defaultValue": 10, "step": 1},
    "calc": {"type": "button", "label": "Calculate on the server"},
}

BEAM_ABOUT = """**Only the numbers: type `solve`.** A simply supported steel beam (S275, an IPE profile) under a uniform load.
**Calculate on the server** sends the model to the FEM Runner node with `fem_runner_type: "solve"`: `fem_runner` solves it
and its end message brings back the whole result of `fem.Solve` in `payload.result` (up to 8 MB; larger ones stay in the
job's folder). Nothing goes to the 3D viewer.

The Function reads the deflection, the bending moments and the reactions from that result and checks them against the
beam theory: 5·q·L⁴/(384·E·I), q·L²/8 and q·L/2. This is what an agent, a report or a check of a design wants: the numbers
of a model too large for a Function node, without its drawing.

### The pipeline

```
Action "solve_beam" → Function "Beam (solve)" ─┬─ output 1 → Publish dtm2sim
       ▲                                       └─ output 2 → FEM Runner (Type solve)
       └──────── accepted, progress, end (payload.result) ────────┘
```"""

HALL_SIMULATOR = {
    "p": {"label": "Inner pressure", "units": "Pa", "minValue": 250, "maxValue": 500, "defaultValue": 300, "step": 25},
    "dir": {"type": "list", "label": "Wind", "units": "", "options": ["none", "front", "side"], "defaultValue": "none"},
    "w": {"label": "Wind pressure", "units": "Pa", "minValue": 0, "maxValue": 150, "defaultValue": 75, "step": 25},
    "calc": {"type": "button", "label": "Calculate on the server"},
    "live": {"type": "button", "label": "Back to the live analysis"},
}

HALL_ABOUT = """**A parametric study: type `parametric`.** An inflated hall, half a cylinder of 10 m radius closed by two
quarter spheres, a membrane of fabric under its inner pressure and the wind: each state is a nonlinear analysis that
does not add up with the others.

1. **Start simulation** and move the sliders: each move is solved **live**, in the Function node.
2. **Calculate on the server** sends the study, `{fem_runner_type: "parametric", study, points}`: 143 analyses (the
   pressure every 25 Pa, and each wind every 25 Pa) on a mesh twice as fine, made with `fem.Points(study)`. The panel tells
   how many are done.
3. When it ends, the study is in the slide: a slider then only sends `femResultsParameters: {p_int, w_front, w_side}` and
   the viewer interpolates between the analyses, without solving. **Back to the live analysis** forgets it.

The live analysis and the buttons are for Editors (tab *FEM Runner*, Operate). With the study in the slide anybody moves the
sliders, Viewers too, each person its own (tab *Hall (parametric)*, View).

The FEM Runner node has *Type* `parametric`, *Slide* `hall` (where the results go) and a new message **cancels** the
previous job."""

STRIP_SIMULATOR = {
    "k": {"label": "Load at the end, P·L²/EI", "units": "", "minValue": 0, "maxValue": 5, "defaultValue": 3.2, "step": 0.05},
    "T": {"label": "Torque at the end", "units": "N·m", "minValue": 0, "maxValue": 6, "defaultValue": 2.2, "step": 0.1},
    "calc": {"type": "button", "label": "Calculate on the server"},
    "live": {"type": "button", "label": "Back to the live analysis"},
}

STRIP_ABOUT = """**A reduced order model: type `reduced`.** An aluminium strip of 500 × 50 × 2 mm, held at one end, with a load
and a torque at the other. It bends by up to 70 % of its length and twists: a nonlinear analysis, whose results of the
load and of the torque do not add up.

1. **Start simulation** and move the sliders: each move is solved **live**, in the Function node (about 0.4 s).
2. **Calculate on the server** sends 25 cases (5 loads × 5 torques), `{fem_runner_type: "reduced", cases}`. `fem_runner`
   solves them and keeps the few fields that, added up, give all of them (proper orthogonal decomposition), saved in
   the slide. Its end message brings the `rom` in `payload.result`; the Function keeps it in the twin's store.
3. From then on a slider only sends the coefficients of those fields, `fem.ReducedCoefficients(rom, {k, T})`, as
   `femResultsModalValues`, and the viewer adds them up: nothing is solved, and the message has some 200 bytes.

The live analysis and the buttons are for Editors (tab *FEM Runner*, Operate). With the reduced model in the slide anybody
moves the sliders, Viewers too, each person its own (tab *Strip (reduced)*, View).

The table tells how good it is: the error of the fields kept, and that of the interpolation, leaving out each case in
turn. Try k = 2 with T = 0, the elastica, whose deflection is 0.4935·L."""

CANTILEVER_SIMULATOR = {
    "span": {"label": "Span", "units": "m", "minValue": 1, "maxValue": 6, "defaultValue": 3, "step": 0.5},
    "profile": {"type": "list", "label": "Profile", "units": "", "options": PROFILES, "defaultValue": "IPE 300"},
    "F": {"label": "Load at the tip", "units": "kN", "minValue": 0, "maxValue": 50, "defaultValue": 10, "step": 1},
    "angle": {"label": "Angle of the load from the vertical", "units": "°", "minValue": -90, "maxValue": 90,
              "defaultValue": 0, "step": 5},
}


def cantilever_about(template):
    return f"""**The model written in the node: FEM JSON.** A steel cantilever with a load at its tip, whose values come from the
messages of a device. Here the Function *Load cell (simulated)* plays the device: it turns the sliders into the message a
load cell would send, with nested fields, an array and a key with a dot (the panel shows it). The **FEM Runner** node has
*Model* **FEM JSON in the node** and this model in its **FEM JSON** tab:

```json
{template.strip()}
```

- `{{{{sim2dtm.loads.0.fz|-10000}}}}`: the field `fz` of the first item of `loads` of the last message of the topic
  `sim2dtm`, or −10000 while it has sent none. Any topic reference of the twin (`dev2pdb_1`, `dtm2pdb_2`…) or `payload`.
- `{{{{sim2dtm/beam/span.m|3}}}}`: a JSON Pointer, for the key `span.m`, which has a dot.
- `"IPE {{{{sim2dtm.beam.profile|300}}}}"`: inside a text it is written in it; alone, it is the value itself (a number
  stays a number).
- `.items.*.x` would give the list of the `x` of every item.

Move the sliders: the node sends a job (type `viewer`, slide `cantilever`) **at most every 2 s** (*Minimum interval*),
with the last values, and **only when one of the values used changes**: `device.seq` changes with every message but is
not in the FEM JSON."""


def beam_slide():
    s = "beam"
    panels = [
        {"id": f"{s}-sim", "type": "simulator", "x": 0, "y": 0, "w": 3, "h": 12, "title": "Simulator: press Start simulation",
         "format": with_actions(BEAM_SIMULATOR, **names_of(BEAM_ACTIONS))},
        {"id": f"{s}-res", "type": "markdown", "title": "The result of fem.Solve, from the server", "x": 3, "y": 0, "w": 6, "h": 5,
         "text": f"{{{{dtm2sim.{s}.server}}}}\n\n{{{{dtm2sim.{s}.result}}}}"},
        {"id": f"{s}-w", "type": "dataChart", "x": 3, "y": 5, "w": 3, "h": 7, "title": "Deflection",
         "data": {"kind": "xy", "series": [{"source": "dtm2sim", "x": f"{s}.x", "y": f"{s}.w", "name": "deflection (mm)",
                                            "color": "#5794f2"}],
                  "xLabel": "x (m)", "yLabel": "mm", "legend": False, "rescale": True}},
        {"id": f"{s}-m", "type": "dataChart", "x": 6, "y": 5, "w": 3, "h": 7, "title": "Bending moment",
         "data": {"kind": "xy", "series": [{"source": "dtm2sim", "x": f"{s}.mx", "y": f"{s}.m", "name": "|Mz| (kN·m)",
                                            "color": "#ff9830"}],
                  "xLabel": "x (m)", "yLabel": "kN·m", "legend": False, "rescale": True}},
        {"id": f"{s}-about", "type": "markdown", "title": "About this slide", "x": 9, "y": 0, "w": 3, "h": 7, "text": BEAM_ABOUT},
        {"id": f"{s}-logs", "type": "femRunnerLogs", "title": "FEM runner logs", "x": 9, "y": 7, "w": 3, "h": 5},
    ]
    return {"id": s, "title": "Only the numbers: solve", "tag": "Solve", "panels": panels}


def model_slide(s, title, tag, simulator, about, texts):
    panels = [
        {"id": f"{s}-sim", "type": "simulator", "x": 0, "y": 0, "w": 3, "h": 12, "title": "Simulator: press Start simulation",
         "format": simulator},
        {"id": f"{s}-3d", "type": "model", "x": 3, "y": 0, "w": 6, "h": 8, "title": "3D model", "modelFromPipeline": True},
        {"id": f"{s}-res", "type": "markdown", "title": "The server", "x": 3, "y": 8, "w": 6, "h": 4,
         "text": "\n\n".join(f"{{{{dtm2sim.{s}.{t}}}}}" for t in texts)},
        {"id": f"{s}-about", "type": "markdown", "title": "About this slide", "x": 9, "y": 0, "w": 3, "h": 7, "text": about},
        {"id": f"{s}-logs", "type": "femRunnerLogs", "title": "FEM runner logs", "x": 9, "y": 7, "w": 3, "h": 5},
    ]
    return {"id": s, "title": title, "tag": tag, "panels": panels}


def cantilever_template():
    with open(os.path.join(HERE, "nodes", "cantilever.fem.json"), encoding="utf-8") as fh:
        return fh.read()


def pipeline():
    def node(name, type_, x, y, settings, wires=None, outputs=1):
        return {"name": name, "nodeUid": uid(), "type": type_, "x": x, "y": y, "numOutputs": outputs, "debug": "off",
                "settings": settings, "wires": [[{"nodeEndUid": u} for u in out] for out in (wires or [])]}

    publish = node("Publish dtm2sim", "Publish", 1000, 160, {"publishTo": "Topic reference", "topic": "dtm2sim"},
                   outputs=0)
    bench = node("Solver benchmark", "Function", 320, 160, {"onMessageScript": Literal(node_script("benchmark.js"))},
                 outputs=2)
    status = node("Server status", "Function", 720, 320, {"onMessageScript": Literal(node_script("server_status.js"))},
                  wires=[[publish["nodeUid"]], [bench["nodeUid"]]], outputs=2)
    runner = node("FEM Runner: the block", "FemRunner", 480, 320, {
        "kind": "viewer", "slide": SLIDE, "fem": "", "maxSeconds": 0, "onNew": "queue", "progress": True},
        wires=[[status["nodeUid"]]] * 3, outputs=3)
    bench["wires"] = [[{"nodeEndUid": publish["nodeUid"]}], [{"nodeEndUid": runner["nodeUid"]}]]
    # the slide of the shells: the same nodes
    shells = node("Shell benchmark", "Function", 320, 520, {"onMessageScript": Literal(node_script("shells.js"))},
                  outputs=2)
    shells_status = node("Server status (shells)", "Function", 720, 680, {
        "onMessageScript": Literal(node_script("server_status.js", SHELLS))},
        wires=[[publish["nodeUid"]], [shells["nodeUid"]]], outputs=2)
    shells_runner = node("FEM Runner: the shell", "FemRunner", 480, 680, {
        "kind": "viewer", "slide": SHELLS, "fem": "", "maxSeconds": 0, "onNew": "queue", "progress": True},
        wires=[[shells_status["nodeUid"]]] * 3, outputs=3)
    shells["wires"] = [[{"nodeEndUid": publish["nodeUid"]}], [{"nodeEndUid": shells_runner["nodeUid"]}]]
    publish_types = node("Publish dtm2sim", "Publish", 1000, 880, {"publishTo": "Topic reference", "topic": "dtm2sim"}, outputs=0)
    # the other types: the Function of the slide gets back the messages of its FEM Runner node
    def typed(name, script, y, runner_name, settings):
        fn = node(name, "Function", 320, y, {"onMessageScript": Literal(node_script(script))}, outputs=2)
        fr = node(runner_name, "FemRunner", 480, y + 160, dict({"fem": "", "maxSeconds": 0, "onNew": "cancel", "progress": True,
                                                               "modelSource": "message"}, **settings),
                  wires=[[fn["nodeUid"]]] * 3, outputs=3)
        fn["wires"] = [[{"nodeEndUid": publish_types["nodeUid"]}], [{"nodeEndUid": fr["nodeUid"]}]]
        return fn, fr
    beam, beam_runner = typed("Beam (solve)", "beam.js", 880, "FEM Runner: solve", {"kind": "solve", "slide": ""})
    hall, hall_runner = typed("Hall (parametric)", "hall.js", 1240, "FEM Runner: parametric", {"kind": "parametric", "slide": "hall"})
    strip, strip_runner = typed("Strip (reduced)", "strip.js", 1600, "FEM Runner: reduced", {"kind": "reduced", "slide": "strip"})
    # the FEM JSON in the node: the Function plays a load cell, and the FEM Runner node has the model
    with open(os.path.join(HERE, "nodes", "cantilever.fem.json"), encoding="utf-8") as fh:
        template = fh.read()
    gauge = node("Load cell (simulated)", "Function", 320, 1960, {"onMessageScript": Literal(node_script("gauge.js"))},
                 outputs=2)
    cant_status = node("Server status (cantilever)", "Function", 720, 2120, {
        "onMessageScript": Literal(node_script("server_status.js", "cantilever"))},
        wires=[[publish_types["nodeUid"]]], outputs=1)
    cant_runner = node("FEM Runner: FEM JSON", "FemRunner", 480, 2120, {
        "kind": "viewer", "slide": "cantilever", "fem": "", "maxSeconds": 0, "onNew": "cancel", "progress": False,
        "modelSource": "node", "femJson": Literal(template), "minInterval": 2, "onlyOnChange": True},
        wires=[[cant_status["nodeUid"]]] * 3, outputs=3)
    gauge["wires"] = [[{"nodeEndUid": publish_types["nodeUid"]}], [{"nodeEndUid": cant_runner["nodeUid"]}]]
    def listen(x, y, *targets):
        return node("Listen sim2dtm (simulator)", "Listen", x, y, {"listenTo": "Topic reference", "topic": "sim2dtm"},
                    wires=[[t["nodeUid"] for t in targets]])

    # View: the sliders of what the server left in the slides
    def view(name, script):
        out = node("Publish dtm2sim", "Publish", 600, 60, {"publishTo": "Topic reference", "topic": "dtm2sim"}, outputs=0)
        fn = node(name, "Function", 320, 60, {"onMessageScript": Literal(node_script(script))}, wires=[[out["nodeUid"]]])
        return [listen(40, 60, fn), fn, out]
    intro = node(TITLE, "Comment", 40, 40, {"comment": (
        "The simulator publishes its values on sim2dtm; each slide has its Function, which ignores the messages of the "
        "others. The View tabs have the sliders of what the server left in the slides: each person moves its own. "
        "Each button launches its Action node, with the values of the sliders. "
        "'Solver benchmark' tells the size of the mesh and, with the button, sends it to the FEM Runner node "
        "(its second output), which has fem_runner solve it and save its results in the slide. 'Server status' tells "
        "what the node says and adds each run to the table (the twin's store, key solver_runs). Below, the slide of the "
        "shells has the same nodes; the tab FEM Runner has one slide for each other type of the FEM Runner node: solve, parametric and "
        "reduced (their Function gets back the messages of the node), and a model written in the node (FEM JSON), whose "
        "values come from the messages of a load cell."), "commentWidth": 640}, outputs=0)
    return pipeline_file([
        tab(uid(), "Hall (parametric)", "View", view("Hall (interpolated)", "hall_view.js")),
        tab(uid(), "Strip (reduced)", "View", view("Strip (its reduced model)", "strip_view.js")),
        tab(uid(), "Solver benchmark", "Operate", [intro, listen(40, 160, bench, shells),
                                                   *button_actions(node, SIMULATOR, bench, 40, 240, BLOCK_ACTIONS),
                                                   *button_actions(node, SHELL_SIMULATOR, shells, 40, 480, SHELL_ACTIONS), bench, runner, status, publish, shells,
                                                   shells_runner, shells_status]),
        tab(uid(), "FEM Runner", "Operate", [listen(40, 880, beam, hall, strip, gauge),
                                             *button_actions(node, BEAM_SIMULATOR, beam, 40, 960, BEAM_ACTIONS),
                                             *button_actions(node, HALL_SIMULATOR, hall, 40, 1240, HALL_ACTIONS),
                                             *button_actions(node, STRIP_SIMULATOR, strip, 40, 1600, STRIP_ACTIONS), beam, beam_runner, hall, hall_runner,
                                             strip, strip_runner, gauge, cant_runner, cant_status, publish_types]),
    ])


def main():
    with tempfile.TemporaryDirectory() as out:
        run_nodes(out)
        models = {}
        for name, prefix in ((SLIDE, ""), (SHELLS, "shells_"), ("hall", "hall_"), ("strip", "strip_"),
                             ("cantilever", "cantilever_")):
            with open(os.path.join(out, prefix + "model.glb"), "rb") as fh:
                glb = fh.read()
            with open(os.path.join(out, prefix + "results.json"), "rb") as fh:
                res = fh.read()
            models[name] = ("fem_" + hashlib.sha256(glb + res).hexdigest()[:16], glb, res)
    config = {
        "format": "osi4iot-viewer-config",
        "version": 1,
        "exportedAt": "2026-12-17T12:00:00.000Z",
        "source": {"description": TITLE},
        "layout": {"version": 2, "time": {"from": "now-15m", "to": "now", "refresh": "5s"}, "simulatorPlaced": True,
                   "slides": [slide(), shells_slide(), beam_slide(),
                              model_slide("hall", "A parametric study: parametric", "Parametric", with_actions(HALL_SIMULATOR, **names_of(HALL_ACTIONS)),
                                          HALL_ABOUT, ["view", "server"]),
                              model_slide("strip", "A reduced order model: reduced", "Reduced", with_actions(STRIP_SIMULATOR, **names_of(STRIP_ACTIONS)),
                                          STRIP_ABOUT, ["view", "server", "rom"]),
                              model_slide("cantilever", "The model written in the node: FEM JSON", "FEM JSON",
                                          CANTILEVER_SIMULATOR, cantilever_about(cantilever_template()),
                                          ["reading", "server"])]},
    }
    pipeline_text = yaml.dump(pipeline(), allow_unicode=True, sort_keys=False, width=120)
    config_text = json.dumps(config, ensure_ascii=False, indent=2)
    manifest = {
        "format": "osi4iot-viewer-data",
        "version": 3,
        "digitalTwinUid": "",
        "description": TITLE,
        "created": datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc).isoformat().replace("+00:00", "Z"),
        "parts": {"config": "viewer_config.json",
                  "slides": {name: {"femModels": {"fem": {"model": f"{fname}.glb", "fem": [f"{fname}.json"]}}}
                             for name, (fname, _, _) in models.items()},
                  "pipeline": "pipeline.yml"},
    }
    with zipfile.ZipFile(os.path.join(HERE, "viewer_data.zip"), "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("viewer_config.json", config_text)
        for name, (fname, glb, res) in models.items():
            z.writestr(f"slides/{name}/femModels/fem/model/{fname}.glb", glb, compress_type=zipfile.ZIP_STORED)
            z.writestr(f"slides/{name}/femModels/fem/fem/{fname}.json", res)
        z.writestr("pipeline/pipeline.yml", pipeline_text)
        z.writestr("manifest.json", json.dumps(manifest, indent=2))
    with open(os.path.join(HERE, "viewer_config.json"), "w", encoding="utf-8") as fh:
        fh.write(config_text)
    with open(os.path.join(HERE, "pipeline.yml"), "w", encoding="utf-8") as fh:
        fh.write(pipeline_text)
    print(f"ok: viewer_data.zip {os.path.getsize(os.path.join(HERE, 'viewer_data.zip')) / 1e6:.1f} MB")


if __name__ == "__main__":
    sys.exit(main())
