"""Builds the asset templates of the examples (docs/grafo_assets.md §21, stage G3d): one .zip per example in templates/,
to load in a platform with Organization admin › Asset templates › Load template (.zip).

    python3 build_templates.py            # every example
    python3 build_templates.py fem_lab    # some of them

Each .zip has a template.json (format osi4iot-asset-template: the name, nature and icon of the template and the
structure of its assets, from assetTopicsRef.json and assetSensorsRef.json when the example has them) and the
example's viewer_data.zip as it is: the browser reads it as the Viewer does and makes the template's digital twin from
it (frontend OrganizationAdminOptions/viewerDataTemplate.ts). Run it again after rebuilding an example's
viewer_data.zip. The examples only name predefined sensor templates, which every organization has.

The subassets and folders of an example (the taxis of taxi_fleet, with the icon of icons/taxi.svg) are in SUBTREES. What a
template cannot carry: the data its pipeline stores; an asset made with it starts empty of measurements. Its pipeline starts once the files are copied.
"""

import json
import os
import sys
import zipfile
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "templates")

# folder: (name of the template, at most 40 characters; nature; description of its twin)
EXAMPLES = {
    "examples_fem": ("FEM examples", "physical", "91 go.fem examples, one per slide"),
    "blender_fem_assistant": ("Blender and FEM assistant", "physical", "A chat that builds Blender scenes and analyses them with go.fem"),
    "fem_lab": ("FEM lab", "physical", "A FEM lab: beam, frame, modes, plate, 3D solid, heat, earthquake, slab and water tank"),
    "fem_solvers": ("FEM solvers", "physical", "The solvers of fem_runner on a solid and a shell"),
    "riverside_estate": ("Riverside estate", "physical", "An industrial estate beside a ravine on the Map panel"),
    "taxi_fleet": ("Taxi company", "physical", "A taxi company on the Map panel and its six taxis, its subassets"),
    "class_dynamic_analysis": ("Class: dynamic analysis", "conceptual", "Class: dynamic analysis of a cart and of a bar"),
    "class_potential_energy": ("Class: potential energy", "conceptual", "Class: the principle of minimum total potential energy"),
    "class_thermomechanical_problems": ("Class: thermomechanical problems", "conceptual", "Class: thermal strains and thermomechanical coupling"),
}

# the icon of the examples that have none of their own
DEFAULT_ICON = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
    '<path fill="#3274d9" d="M256 32 64 128v256l192 96 192-96V128zm0 46 140 70-140 70-140-70zM96 174l144 72v178L96 352zm320 0'
    'v178l-144 72V246z"/></svg>'
)


def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def icon_of(folder):
    svgs = sorted(f for f in os.listdir(folder) if f.lower().endswith(".svg"))
    if not svgs:
        return "-", DEFAULT_ICON
    with open(os.path.join(folder, svgs[0]), encoding="utf-8") as f:
        return svgs[0], f.read()


def structure_of(folder):
    """The topics and sensors of its assets, as in the files of Create asset (none: the defaults of Create asset)."""
    topics_path = os.path.join(folder, "assetTopicsRef.json")
    sensors_path = os.path.join(folder, "assetSensorsRef.json")
    if not os.path.exists(topics_path) or not os.path.exists(sensors_path):
        return {}
    topics = []
    for t in read_json(topics_path):
        topic = {k: t[k] for k in ("topicRef", "topicType", "description", "natsAccessControl") if k in t}
        schema = t.get("messageSchema", t.get("payloadJsonSchema"))
        if schema is not None and t.get("topicType") != "dev2pdb":
            topic["messageSchema"] = schema if isinstance(schema, str) else json.dumps(schema)
        topics.append(topic)
    sensors = []
    for s in read_json(sensors_path):
        sensor = {k: s[k] for k in ("sensorRef", "topicRef", "sensorType", "description") if k in s}
        measurements = s.get("measurements", s.get("payloadJsonSchema"))
        if measurements is not None:
            sensor["measurements"] = measurements if isinstance(measurements, str) else json.dumps(measurements)
        sensors.append(sensor)
    return {"topicsRef": topics, "sensorsRef": sensors, "devices": []}


def subasset_icon(*path):
    with open(os.path.join(HERE, *path), encoding="utf-8") as f:
        return f.read().strip()


# the subtree of an example's asset (stage G3e): folders and subassets, by example
SUBTREES = {
    "taxi_fleet": {
        "folders": [{"path": ["Electric"]}, {"path": ["Hybrid"]}],
        "subassets": [
            {"name": f"Taxi {i:02d}", "folder": ["Electric" if i in (1, 2, 5) else "Hybrid"], "template": "",
             "iconSvgString": subasset_icon("taxi_fleet", "icons", "taxi.svg"), "geolocationMode": "dynamic",
             "topicsRef": [], "sensorsRef": [], "devices": []}
            for i in range(1, 7)
        ],
    },
}


def build(name):
    folder = os.path.join(HERE, name)
    viewer_data = os.path.join(folder, "viewer_data.zip")
    if not os.path.exists(viewer_data):
        print(f"{name}: no viewer_data.zip, skipped")
        return
    title, nature, description = EXAMPLES[name]
    assert len(title) <= 40, title
    icon_name, icon = icon_of(folder)
    package = {
        "format": "osi4iot-asset-template",
        "version": 1,
        "source": f"digital_twin_examples/{name}",
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "template": {
            "type": title,
            "iconSvgFileName": icon_name,
            "iconSvgString": icon,
            "markerSvgFileName": "-",
            "markerSvgString": "",
            "geolocationMode": "static",
            "assetStateFormat": {},
            "nature": nature,
            "structure": {**{"topicsRef": [], "sensorsRef": [], "devices": []}, **structure_of(folder), **SUBTREES.get(name, {})},
        },
        "sensorTemplates": [],
        # its parts come from viewer_data.zip; these are the settings of its form
        "twin": {
            "description": description,
            "type": "Glb 3D model",
            "maxNumResFemFiles": 5,
            "pipelineRequiresGpu": False,
            "chatAssistantEnabled": False,
            "chatAssistantLanguage": "none",
            "savedFrom": name,
        },
        "files": [],
    }
    os.makedirs(OUT, exist_ok=True)
    target = os.path.join(OUT, f"asset_template_{name}.zip")
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("template.json", json.dumps(package, indent=2, ensure_ascii=False))
        # already compressed: stored
        z.write(viewer_data, "viewer_data.zip", compress_type=zipfile.ZIP_STORED)
    print(f"{name}: {os.path.relpath(target, HERE)} ({os.path.getsize(target) // 1024} kB)")


if __name__ == "__main__":
    names = sys.argv[1:] or list(EXAMPLES)
    for n in names:
        if n not in EXAMPLES:
            sys.exit(f"Unknown example: {n} ({', '.join(EXAMPLES)})")
        build(n)
