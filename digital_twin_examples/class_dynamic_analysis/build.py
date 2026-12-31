"""Builds viewer_data.zip of the class of dynamic analysis: one slide with a Canvas of 20 frames (canvas.json, its
formulas drawn here as the platform draws them), 35 panels (viewer_config.json, the pictures of pictures/), the simulator
format of the experiment and the pipeline (pipeline.yml with the scripts of nodes/). The 3D model of the bar and its FEM
results (frame 18) are taken from the viewer_data.zip there is.

    python3 build.py

Needs the frontend of this repository with its node_modules (../../images/frontend/app: pnpm install), for the formulas.
"""
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone

import yaml

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from pipeline_tabs import used  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
FRONTEND = os.path.normpath(os.path.join(HERE, "..", "..", "images", "frontend", "app"))
RENDER = os.path.normpath(os.path.join(HERE, "..", "render_formulas.ts"))
SLIDE = "dynamics"
MODEL_FRAME = "hakfO44bnIqkxBCA"  # frame 18, the experiment: the bar and its FEM results
SCRIPTS = {"Lessons (simulators of the frames)": "lessons_view.js", "Lessons with a button": "lessons_node.js",
           "The bar moves (each sample)": "sample_node.js",
           "Vibration analysis (last 20 s)": "analysis_node.js"}


class Loader(yaml.SafeLoader):
    pass


# YAML 1.1 reads off/on/yes/no as booleans: the pipeline's "debug: off" must stay a string
Loader.yaml_implicit_resolvers = {k: [r for r in v if r[0] != "tag:yaml.org,2002:bool"]
                                  for k, v in Loader.yaml_implicit_resolvers.items()}
Loader.add_implicit_resolver("tag:yaml.org,2002:bool", re.compile(r"^(?:true|false)$"), list("tf"))
yaml.add_representer(str, lambda d, v: d.represent_scalar("tag:yaml.org,2002:str", v, style="|" if "\n" in v else None))


def script_of(name):
    with open(os.path.join("nodes", name), encoding="utf-8") as fh:
        text = fh.read()
    if name != "lessons_view.js":
        return text
    # the lessons of the View tab: with only the functions of the others that they use
    with open(os.path.join("nodes", "lessons_node.js"), encoding="utf-8") as fh:
        shared = fh.read().split("// The lessons of the buttons")[0]
    return used(shared + "\n" + text)


def pipeline_text():
    with open("pipeline.yml", encoding="utf-8") as fh:
        p = yaml.load(fh, Loader=Loader)
    for n in [n for t in p["tabs"] for n in t["nodes"]]:
        if n["type"] == "Function":
            n["settings"]["onMessageScript"] = script_of(SCRIPTS[n["name"]])
    text = yaml.dump(p, allow_unicode=True, sort_keys=False, width=120)
    with open("pipeline.yml", "w", encoding="utf-8") as fh:
        fh.write(text)
    return text


def canvas_scene(now_ms):
    """canvas.json with its formulas drawn: the pictures in files, each image with its size."""
    with open("canvas.json", encoding="utf-8") as fh:
        scene = json.load(fh)
    tex = [e for e in scene["elements"] if e["type"] == "image" and "osi4iotTex" in (e.get("customData") or {})]
    with tempfile.TemporaryDirectory() as d:
        with open(f"{d}/in.json", "w", encoding="utf-8") as fh:
            json.dump([{"id": e["id"], **e["customData"]["osi4iotTex"]} for e in tex], fh, ensure_ascii=False)
        subprocess.run([f"{FRONTEND}/node_modules/.bin/tsx", RENDER, f"{d}/in.json", f"{d}/out.json"], check=True,
                       cwd=FRONTEND)
        with open(f"{d}/out.json", encoding="utf-8") as fh:
            out = json.load(fh)
    files = {}
    for e in tex:
        p = out[e["id"]]
        files[p["fileId"]] = {"mimeType": "image/svg+xml", "id": p["fileId"], "created": now_ms, "lastRetrieved": now_ms,
                              "dataURL": p["dataURL"], "version": 2}
        e.update(width=round(p["width"], 2), height=round(p["height"], 2), fileId=p["fileId"])
    scene["files"] = files
    return scene


def main():
    now = datetime.now(timezone.utc)
    with open("viewer_config.json", encoding="utf-8") as fh:
        config = json.load(fh)
    config["exportedAt"] = now.isoformat(timespec="milliseconds").replace("+00:00", "Z")
    with open("simulator_format.json", encoding="utf-8") as fh:
        simulator = json.load(fh)
    pipeline = pipeline_text()
    scene = canvas_scene(int(now.timestamp() * 1000))

    # the configuration: a zip of its own with the pictures of the panels
    cfg = io.BytesIO()
    with zipfile.ZipFile(cfg, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("viewer_config.json", json.dumps(config, ensure_ascii=False, indent=2))
        for name in sorted(os.listdir("pictures")):
            z.write(os.path.join("pictures", name), f"viewerImages/{name}")

    # the bar of the experiment and its results, from the zip there is
    model = {}
    with zipfile.ZipFile("viewer_data.zip") as old:
        for entry in old.namelist():
            m = re.match(rf"slides/[^/]+/frames/{MODEL_FRAME}/(models|fem)/(.+)$", entry)
            if m:
                model[(m.group(1), m.group(2).replace("barra_aluminio", "aluminium_bar"))] = old.read(entry)
    glb = next(n for (k, n) in model if k == "models")
    fem = [n for (k, n) in model if k == "fem"]

    manifest = {
        "format": "osi4iot-viewer-data",
        "version": 2,
        "digitalTwinUid": "",
        "description": config["source"]["description"],
        "created": config["exportedAt"],
        "parts": {
            "config": "viewer_config.zip",
            "slides": {f"{SLIDE}:{MODEL_FRAME}": {"model": glb, "fem": fem}, SLIDE: {"canvas": "scene.json"}},
            "simulator": "simulator_format.json",
            "pipeline": "pipeline.yml",
        },
    }
    if os.path.exists("viewer_data.zip"):
        os.makedirs("backups", exist_ok=True)
        shutil.copy("viewer_data.zip", f"backups/viewer_data_{datetime.now():%Y%m%d_%H%M%S}.zip")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("viewer_config.zip", cfg.getvalue())
        for (kind, name), data in model.items():
            z.writestr(f"slides/{SLIDE}/frames/{MODEL_FRAME}/{kind}/{name}", data)
        z.writestr(f"slides/{SLIDE}/canvas/scene.json", json.dumps(scene, ensure_ascii=False))
        z.writestr("simulator/simulator_format.json", json.dumps(simulator, ensure_ascii=False, indent=2))
        z.writestr("pipeline/pipeline.yml", pipeline)
        z.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
    with open("viewer_data.zip", "wb") as fh:
        fh.write(buffer.getvalue())
    print(f"ok: {len(scene['files'])} formulas, viewer_data.zip {len(buffer.getvalue()) / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
