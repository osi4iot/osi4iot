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
         "format": SHELL_SIMULATOR},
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
         "format": SIMULATOR},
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
    listen = node("Listen sim2dtm (simulator)", "Listen", 40, 160, {"listenTo": "Topic reference", "topic": "sim2dtm"},
                  wires=[[bench["nodeUid"], shells["nodeUid"]]])
    intro = node(TITLE, "Comment", 40, 40, {"comment": (
        "The simulator publishes n, the element and the solver on sim2dtm. 'Solver benchmark' tells the size of the "
        "mesh and, with the button, sends it to the FEM Runner node (its second output), which has fem_runner solve it "
        "and save its results in the slide. 'Server status' tells what the node says and adds each run to the table "
        "(the twin's store, key solver_runs). The slide of the shells has the same nodes below."), "commentWidth": 640}, outputs=0)
    return {"nodes": [intro, listen, bench, runner, status, publish, shells, shells_runner, shells_status]}


def main():
    with tempfile.TemporaryDirectory() as out:
        run_nodes(out)
        models = {}
        for name, prefix in ((SLIDE, ""), (SHELLS, "shells_")):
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
                   "slides": [slide(), shells_slide()]},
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
