"""Rebuilds viewer_data.zip from the loose files of the laboratory: viewer_config.json, pipeline.yml and the 3D model of
each slide with a simulator, made again with the platform's go.fem as its node saves it (fem.SaveToSlide) with the
default values of its simulator. The models of the other slides (chat) are kept from the zip.

    python3 update_zip.py

Run it after changing a node, the configuration or go.fem (a model saved before a change of the FEM viewer may not take
the live updates of the new one). The nodes of pipeline.yml must be those of nodes/ (it stops if one differs).
"""

import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime, timezone

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
PIPELINES = os.path.normpath(os.path.join(HERE, "../../images/pipelines"))
ZIP = os.path.join(HERE, "viewer_data.zip")

# the Function node of each slide with a 3D model, by its name in pipeline.yml, and its copy in nodes/
NODES = {
    "beam": ("Beam", "beam.js"),
    "frame": ("Frame", "frame.js"),
    "modes": ("Modes and impact", "modes.js"),
    "plate": ("Plate", "plate.js"),
    "solid": ("3D solid", "solid.js"),
    "heat": ("Heat", "heat.js"),
    "slab": ("Slab on columns", "slab.js"),
    "tank": ("Water tank", "tank.js"),
}
CHECKED = {"Earthquake and 1 DOF": "earthquake.js"}


def defaults(panel, slide):
    """The values that a button of a simulator sends, the default ones."""
    values = {"$slide": slide}
    for key, f in panel["format"].items():
        if f.get("type") == "button":
            continue
        if f.get("type") == "list":
            values[key] = f.get("defaultValue", f["options"][0])
        else:
            values[key] = f["defaultValue"]
    return values


def model(script, payload):
    """fem_<version>, glb and results of what the node saves, as fem.SaveToSlide names them."""
    env = dict(os.environ, GOFLAGS="-mod=mod")
    env.setdefault("CGO_LDFLAGS", f"-L{PIPELINES}/assets/tokenizers_linux_amd64")
    with tempfile.TemporaryDirectory() as d:
        with open(f"{d}/payload.json", "w") as fh:
            json.dump(payload, fh)
        subprocess.run(["go", "run", ".", script, f"{d}/payload.json", d], check=True,
                       cwd=os.path.join(HERE, "fem_viewer"), env=env)
        with open(f"{d}/model.glb", "rb") as fh:
            glb = fh.read()
        with open(f"{d}/results.json", "rb") as fh:
            results = fh.read()
    return "fem_" + hashlib.sha256(glb + results).hexdigest()[:16], glb, results


def main():
    with open(os.path.join(HERE, "viewer_config.json"), encoding="utf-8") as fh:
        config = json.load(fh)
    with open(os.path.join(HERE, "pipeline.yml"), "rb") as fh:
        pipeline = fh.read()

    # the nodes of the pipeline are those of nodes/
    scripts = {n["name"]: n["settings"]["onMessageScript"] for t in yaml.safe_load(pipeline)["tabs"] for n in t["nodes"]
               if n["type"] == "Function"}
    for name, file in [*NODES.values(), *CHECKED.items()]:
        with open(os.path.join(HERE, "nodes", file), encoding="utf-8") as fh:
            if scripts.get(name, "").strip() != fh.read().strip():
                sys.exit(f"the node {name!r} of pipeline.yml is not nodes/{file}")

    old = zipfile.ZipFile(ZIP)
    old_manifest = json.loads(old.read("manifest.json"))
    slides_parts, entries = {}, {}
    simulators = {s["id"]: p for s in config["layout"]["slides"] for p in s["panels"] if p["type"] == "simulator"}
    for slide, (_, file) in NODES.items():
        name, glb, results = model(os.path.join(HERE, "nodes", file), defaults(simulators[slide], slide))
        slides_parts[slide] = {"model": f"{name}.glb", "fem": [f"{name}.json"]}
        entries[f"slides/{slide}/models/{name}.glb"] = glb
        entries[f"slides/{slide}/fem/{name}.json"] = results
        print(f"{slide}: {name} ({len(glb) + len(results)} bytes)")
    # the rest, as they were
    slide_ids = {s["id"] for s in config["layout"]["slides"]}
    for slide, part in old_manifest["parts"]["slides"].items():
        if slide in slides_parts or slide not in slide_ids:
            continue
        slides_parts[slide] = part
        for entry in old.namelist():
            if entry.startswith(f"slides/{slide}/"):
                entries[entry] = old.read(entry)
        print(f"{slide}: kept")

    now = datetime.now(timezone.utc)
    uid = config.get("source", {}).get("digitalTwinUid", "")
    config["exportedAt"] = now.isoformat(timespec="milliseconds").replace("+00:00", "Z")
    config_name = f"{uid}_viewer_config_{now:%Y-%m-%d}.json" if uid else "viewer_config.json"
    manifest = {
        "format": "osi4iot-viewer-data",
        "version": 2,
        "digitalTwinUid": uid,
        "description": config.get("source", {}).get("description", ""),
        "created": config["exportedAt"],
        "parts": {"config": config_name, "slides": dict(sorted(slides_parts.items())), "pipeline": "pipeline.yml"},
    }
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(config_name, json.dumps(config, ensure_ascii=False, indent=2))
        for entry, data in entries.items():
            z.writestr(entry, data)
        z.writestr("pipeline/pipeline.yml", pipeline)
        z.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False))
    old.close()
    with open(ZIP, "wb") as fh:
        fh.write(buffer.getvalue())
    print(f"viewer_data.zip: {len(buffer.getvalue())} bytes")


if __name__ == "__main__":
    main()
