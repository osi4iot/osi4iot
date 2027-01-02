"""Builds the Riverside estate twin: viewer_config.json, pipeline.yml and viewer_data.zip, from the Function nodes of
nodes/. It first runs those nodes through a session with the platform's go.fem and geo (runner/, which stops on what
is wrong). The twin reads its data when the pipeline runs (the terrain of the IGN, the forecast of Open-Meteo): the zip
carries no models nor geo sets.

    python3 build.py

Run it after changing a node or this file. Needs Go, and the pipelines' tokenizers (CGO_LDFLAGS, as for
images/pipelines).
"""

import hashlib
import json
import math
import os
import random
import string
import struct
import subprocess
import sys
import zipfile
from datetime import datetime, timezone

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from pipeline_tabs import button_actions, names_of, pipeline_file, tab, with_actions  # noqa: E402
PIPELINES = os.path.normpath(os.path.join(HERE, "../../images/pipelines"))
TITLE = "Riverside estate"
SITE = "site"
WAREHOUSE_SLIDE = "warehouse"
BUILDINGS_SLIDE = "buildings"
LOADS_SLIDE = "loads"
YARD_SLIDE = "yard"
GEOMETRY_SLIDE = "geometry"
# CENTER: that of the terrain, with the Barranco del Poyo (Barranc de Xiva) coming in by its west edge. WAREHOUSE: the west
# end of the Polígon Industrial L'Estació (Paiporta, Valencia), where there is a real warehouse of 26 × 33 m, some 200 m
# from the ravine, with open ground to its east for the yard
CENTER = (-0.4170, 39.4280)
WAREHOUSE = (-0.41725, 39.43235)
# the warehouse as it is drawn and calculated: 20 m east to west (the span of the frame), 42 m south to north (7 bays of
# 6 m), 9 m high on average (8 m to the eaves, 10 m to the ridge); its south-west corner is the origin of the box of the
# slide loads
SPAN, LENGTH, HEIGHT = 20, 42, 9
_PHI = math.radians(WAREHOUSE[1])
_M_LAT = 111132.92 - 559.82 * math.cos(2 * _PHI) + 1.175 * math.cos(4 * _PHI)
_M_LON = 111412.84 * math.cos(_PHI) - 93.5 * math.cos(3 * _PHI)
WAREHOUSE_SW = (round(WAREHOUSE[0] - SPAN / 2 / _M_LON, 7), round(WAREHOUSE[1] - LENGTH / 2 / _M_LAT, 7))


def warehouse_footprint():
    lon, lat = WAREHOUSE_SW
    e, n = SPAN / _M_LON, LENGTH / _M_LAT
    return [[lon, lat], [round(lon + e, 7), lat], [round(lon + e, 7), round(lat + n, 7)], [lon, round(lat + n, 7)], [lon, lat]]


# the warehouse in the wind: 10 m to its ridge (the total height), a gabled roof of 2 m along its length (8 m to the eaves)
EAVES, RIDGE = 8, 10


def warehouse_geojson():
    return {"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {"name": "Warehouse", "height": RIDGE, "roof:shape": "gabled",
                                          "roof:height": RIDGE - EAVES},
        "geometry": {"type": "Polygon", "coordinates": [warehouse_footprint()]}}]}


# what the nodes FEM Results give of the frame and of the skin of the warehouse (runner/ takes them from the same reports)
FRAME_MODEL, LOADS_MODEL = "warehouse_frame", "warehouse_openfoam"
FRAME_VALUES = [
    {"name": "moment_kNm", "field": "Mz", "group": "", "statistic": "abs", "scale": 0.001, "check": "", "limit": ""},
    {"name": "drift_mm", "field": "ux", "group": "eaves", "statistic": "abs", "scale": 1000, "check": "<", "limit": 53.3},
    {"name": "west_foot_kN", "field": "reaction fy", "group": "west_foot", "statistic": "min", "scale": 0.001, "check": "", "limit": ""},
    {"name": "east_foot_kN", "field": "reaction fy", "group": "east_foot", "statistic": "min", "scale": 0.001, "check": "", "limit": ""},
]
LOADS_VALUES = [
    *({"name": f"{u}_mm", "field": u, "group": "", "statistic": "abs", "scale": 1000, "check": "", "limit": ""} for u in ("ux", "uy", "uz")),
    *({"name": f"{g}_MPa", "field": "vonMises", "group": g, "statistic": "max", "scale": 0.000001, "check": "", "limit": ""}
      for g in ("walls", "roof")),
]
# the yard: a 3D scene (scenes/yard.glb, the slide yard) placed 30 m east of the centre of the warehouse, its y axis to
# the north: two concrete tanks of 8 m across and 10 m high on the ground, and a steel canopy of 12 × 8 m, 1.5 m deep (trusses
# clad above and below), at 4.25 m on four columns, between them and the warehouse (whose east wall is at x = −20)
YARD = (round(WAREHOUSE[0] + 30 / _M_LON, 7), WAREHOUSE[1])
TANK_RADIUS, TANK_HEIGHT = 4, 10
TANKS = {"Tank A": (4, -10), "Tank B": (4, 10)}
CANOPY = (-18, -4, 4.25, -6, 4, 5.75)  # x0, y0, z0, x1, y1, z1


def cylinder(name, cx, cy, radius, height, sides=48):
    """A closed cylinder standing on z = 0, its triangles outwards: a closed body for OpenFOAM, a shell on its skin for
    fem.FromScene (fem_role surface)."""
    points = [[cx, cy, 0.0], [cx, cy, float(height)]]
    tris = []
    for k in range(sides):
        a = 2 * math.pi * k / sides
        x, y = cx + radius * math.cos(a), cy + radius * math.sin(a)
        points += [[round(x, 6), round(y, 6), 0.0], [round(x, 6), round(y, 6), float(height)]]
    for k in range(sides):
        b0, t0 = 2 + 2 * k, 3 + 2 * k
        b1, t1 = 2 + 2 * ((k + 1) % sides), 3 + 2 * ((k + 1) % sides)
        tris += [[b0, b1, t1], [b0, t1, t0], [0, b1, b0], [1, t0, t1]]
    return {"name": name, "points": points, "triangles": tris, "material": "Concrete", "extras": {"fem_role": "surface"}}


def block(name, x0, y0, z0, x1, y1, z1, extras=None):
    """A box, its triangles outwards."""
    points = [[x, y, z] for z in (z0, z1) for y in (y0, y1) for x in (x0, x1)]
    tris = [[0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4], [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2],
            [1, 3, 7], [1, 7, 5]]
    return {"name": name, "points": points, "triangles": tris, "material": "Steel", "extras": extras or {}}


def yard_objects():
    objects = [cylinder(name, x, y, TANK_RADIUS, TANK_HEIGHT) for name, (x, y) in TANKS.items()]
    x0, y0, z0, x1, y1, z1 = CANOPY
    # a shell for go.fem (its mid-plane), whatever its drawn depth
    objects.append(block("Canopy", x0, y0, z0, x1, y1, z1, {"fem_role": "shell"}))
    # the columns: too thin for the cells of OpenFOAM (cfd = ignore), bars for go.fem
    for k, (x, y) in enumerate([(x0 + 0.5, y0 + 0.5), (x1 - 0.5, y0 + 0.5), (x1 - 0.5, y1 - 0.5), (x0 + 0.5, y1 - 0.5)]):
        objects.append(block(f"Column {k + 1}", x - 0.15, y - 0.15, 0, x + 0.15, y + 0.15, z0, {"cfd": "ignore"}))
    return objects


def glb(objects):
    """A binary glTF of the objects (in metres, z up: the glTF has y up, (x, z, −y)), one node and mesh each, with its
    extras."""
    materials = sorted({o["material"] for o in objects})
    doc = {"asset": {"version": "2.0", "generator": "riverside_estate/build.py"}, "scene": 0,
           "scenes": [{"nodes": list(range(len(objects)))}], "nodes": [], "meshes": [], "accessors": [],
           "bufferViews": [], "buffers": [],
           "materials": [{"name": m, "pbrMetallicRoughness": {"baseColorFactor": [0.72, 0.74, 0.78, 1],
                                                              "metallicFactor": 0.6, "roughnessFactor": 0.5}}
                         for m in materials]}
    data = bytearray()
    for k, o in enumerate(objects):
        pts = [(p[0], p[2], -p[1]) for p in o["points"]]
        off = len(data)
        for p in pts:
            data += struct.pack("<3f", *p)
        doc["bufferViews"].append({"buffer": 0, "byteOffset": off, "byteLength": len(data) - off, "target": 34962})
        doc["accessors"].append({"bufferView": len(doc["bufferViews"]) - 1, "componentType": 5126, "count": len(pts),
                                 "type": "VEC3", "min": [min(p[i] for p in pts) for i in range(3)],
                                 "max": [max(p[i] for p in pts) for i in range(3)]})
        off = len(data)
        for t in o["triangles"]:
            data += struct.pack("<3I", *t)
        doc["bufferViews"].append({"buffer": 0, "byteOffset": off, "byteLength": len(data) - off, "target": 34963})
        doc["accessors"].append({"bufferView": len(doc["bufferViews"]) - 1, "componentType": 5125,
                                 "count": 3 * len(o["triangles"]), "type": "SCALAR"})
        doc["meshes"].append({"name": o["name"], "primitives": [{
            "attributes": {"POSITION": len(doc["accessors"]) - 2}, "indices": len(doc["accessors"]) - 1,
            "material": materials.index(o["material"])}]})
        node = {"name": o["name"], "mesh": k}
        if o.get("extras"):
            node["extras"] = o["extras"]
        doc["nodes"].append(node)
    doc["buffers"].append({"byteLength": len(data)})
    text = json.dumps(doc, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    data += b"\0" * (-len(data) % 4)
    total = 12 + 8 + len(text) + 8 + len(data)
    return (struct.pack("<III", 0x46546C67, 2, total) + struct.pack("<II", len(text), 0x4E4F534A) + text +
            struct.pack("<II", len(data), 0x004E4942) + bytes(data))


def write_yard():
    data = glb(yard_objects())
    os.makedirs(os.path.join(HERE, "scenes"), exist_ok=True)
    with open(os.path.join(HERE, "scenes", "yard.glb"), "wb") as fh:
        fh.write(data)
    return data


random.seed(20261223)


def uid():
    return "".join(random.choice(string.ascii_letters + string.digits) for _ in range(20))


class Literal(str):
    pass


yaml.add_representer(Literal, lambda dumper, data: dumper.represent_scalar("tag:yaml.org,2002:str", data, style="|"))


def node_script(name):
    with open(os.path.join(HERE, "nodes", name), encoding="utf-8") as fh:
        return fh.read()


def run_nodes():
    env = dict(os.environ, GOFLAGS=os.environ.get("GOFLAGS", "-mod=mod"))
    if not os.path.exists("/usr/local/lib/libtokenizers.a"):
        env.setdefault("CGO_LDFLAGS", "-L" + os.path.join(PIPELINES, "assets", "tokenizers_linux_amd64"))
    subprocess.run(["go", "run", ".", os.path.join(HERE, "nodes")], check=True, cwd=os.path.join(HERE, "runner"),
                   env=env, stdout=subprocess.DEVNULL)


# the buttons of the simulators: the action that each one launches (its name, what it does and its settings)
SITE_ACTIONS = {
    "simulate": ("simulate_flood", "Simulate the flood. fem_runner simulates the flood of the ravine with the peak, the duration, the rain "
                 "and the hours given, and leaves it on the map (geo sets flood and flood_max).",
                 {"effects": ["costly", "changes"], "estimatedTime": "some minutes"}),
}
LOCAL_WIND_ACTIONS = {
    "wind": ("local_wind", "Calculate the local wind. The wind of the last forecast over the terrain (geo set local_wind), and the "
             "frame of the warehouse under its peak. The values of the sliders are not used.",
             {"effects": ["costly", "changes"], "estimatedTime": "about a minute"}),
}
OPENFOAM = {"effects": ["costly", "changes"], "estimatedTime": "seconds if its directions are calculated; hours the first time"}
WIND_ACTIONS = {
    "calculate": ("wind_around_buildings", "Calculate a wind around the buildings. The mean wind at 10 m given, by OpenFOAM: the wind "
                  "around the buildings on the map and the pressures on the warehouse and the yard.", OPENFOAM),
    "transient": ("transient_wind_les", "Calculate a wind in time (LES). The direction given, in time, by OpenFOAM: the pressures "
                  "along the time for the slide loads.", {"effects": ["costly", "changes"], "estimatedTime": "some hours"}),
    "forecast": ("forecast_around_buildings", "Calculate the forecast around the buildings. The winds of the last forecast, by "
                 "OpenFOAM. The values of the sliders are not used.", OPENFOAM),
    "comfort": ("pedestrian_comfort", "Calculate the comfort of the pedestrians. With the winds of ERA5 of the last 10 years and the "
                "directions of OpenFOAM. The values of the sliders are not used.", OPENFOAM),
}
GEOMETRY_ACTIONS = {
    "draw": ("draw_cfd_geometry", "Draw the geometry of the wind calculation. The buildings, the relief and the domain of the "
             "direction given, as OpenFOAM receives them.", {"effects": ["changes"], "estimatedTime": "up to two minutes"}),
    "mesh": ("draw_cfd_mesh", "Draw the mesh of OpenFOAM. OpenFOAM makes the mesh of the direction given and it is drawn; nothing is "
             "solved.", {"effects": ["costly", "changes"], "estimatedTime": "some minutes"}),
}
LOADS_ACTIONS = {
    "load": ("load_warehouse", "Load the warehouse with the wind. Its forces and displacements under the pressures of OpenFOAM with the "
             "wind and the gust factor given; it needs the wind around the buildings calculated.",
             {"effects": ["costly", "changes"], "estimatedTime": "about a minute"}),
    "play": ("play_pressures", "Play the pressures on the warehouse. Ten seconds of the transient calculation (LES) of the direction "
             "given, which has to be done before.", {"effects": ["costly", "changes"], "estimatedTime": "about a minute"}),
}
YARD_ACTIONS = {
    "load": ("load_yard", "Load the yard with the wind. The tanks and the canopy under the pressures of OpenFOAM with the wind and the "
             "gust factor given; it needs the wind around the buildings calculated.",
             {"effects": ["costly", "changes"], "estimatedTime": "about a minute"}),
}


SYSTEM_PROMPT = """# OSI, the assistant of the Riverside estate

You are OSI, the assistant of the digital twin of an industrial estate beside the Barranco del Poyo (Paiporta,
Valencia), for its facility managers and engineers. Always answer in the user's language, briefly, with units.

## What the twin has
- The slide site: a Map panel with the terrain (geo set terrain, IGN MDT at 15 m), the forecast of Open-Meteo (geo set
  forecast: temperature_2m, precipitation, wind_10m, wind_gusts_10m), the wind adjusted to the terrain (geo set
  local_wind: wind_10m and wind_30m) and the last flood simulated (geo sets flood: depth and velocity in time;
  flood_max: max_depth, max_speed, arrival in hours). Its simulator sets a flood scenario (peak discharge of the
  ravine, duration, rain) and runs it.
- The slide warehouse: a portal frame of the warehouse solved under the peak of the local wind (FEM model warehouse_frame).
- The asset of the twin is the warehouse.

## How to answer
- Load the skill geo-data for any question about the weather, the wind, the terrain or the flood, and answer from the
  geo sets with the tools geo_data__list-geo-sets, geo_data__point-values and geo_data__area-summary. Never invent a
  value: if a set is missing, say which node makes it (the Weather node, the Raster node, the FEM Runner nodes).
- "Will the warehouse flood?", "how deep at the warehouse?": point-values of flood_max at the asset.
- "When is the worst wind?": point-values of local_wind (wind_10m) or forecast (wind_gusts_10m) at the asset.
- "How much of the estate is under water?": area-summary of flood_max, max_depth over a threshold.
- The current state and the alarms of the asset: asset_state; the history of the readings: sensor_history.
- What the twin has, its FEM models and what was calculated: digital_twin__overview and digital_twin__read-fem-model.
- "Calculate the frame with 2 kN/m on the west wall": digital_twin__calculate-fem-model of warehouse_frame, whose parameters
  are in N/m. It is sent when the user presses the button of the card under your answer: say so, and never say that it is
  calculated before it is. The flood and the winds are launched with the buttons of their slides, not by you.
- "Use a stronger section in the frame", "warn me when the wind is over 80 km/h": changes to a FEM model or to the
  pipeline, for an Editor. Load the skill pipeline-building and propose them (digital_twin__propose-fem-change,
  digital_twin__propose-tab); the user opens them as a draft and decides. The model warehouse_frame is made by the pipeline:
  it is changed in its FEM Runner node, or duplicated in the tab FEM Models and the copy changed.
- The flood and the wind are simulations on a coarse terrain, and the frame is a sketch: do not certify anything.
"""


def prose(text):
    """The text of a Markdown panel without the line breaks of this file: the panel keeps each one, so a paragraph or
    an item of a list goes in one line."""
    out = []
    for line in text.split("\n"):
        if out and line.strip() and out[-1].strip() and not line.startswith("- "):
            out[-1] += " " + line.strip()
        else:
            out.append(line)
    return "\n".join(out)


def pipeline():
    def node(name, type_, x, y, settings, wires=None, outputs=1):
        return {"name": name, "nodeUid": uid(), "type": type_, "x": x, "y": y, "numOutputs": outputs, "debug": "off",
                "settings": settings, "wires": [[{"nodeEndUid": u} for u in out] for out in (wires or [])]}

    def alarm(name, x, y, prop, warning, level, units, description):
        return node(name, "Alarm", x, y, {
            "property": prop, "condition": "high", "warning": warning, "alarm": level, "hysteresis": 0,
            "onDelaySeconds": 0, "offDelaySeconds": 0, "units": units, "description": description, "keyPath": "",
            "statusOutput": False, "updateAssetStatus": True, "latched": False})

    # each tab has its own nodes to listen to the simulators and to send to the viewer
    def to_viewer(x, y):
        return node("Publish dtm2sim", "Publish", x, y, {"publishTo": "Topic reference", "topic": "dtm2sim"}, outputs=0)

    def simulators(x, y, *targets):
        return node("Listen sim2dtm (simulator)", "Listen", x, y, {"listenTo": "Topic reference", "topic": "sim2dtm"},
                    wires=[[t["nodeUid"] for t in targets]])

    # View: what the sliders have, to who moves them
    def view(name, script):
        out = to_viewer(560, 60)
        fn = node(name, "Function", 300, 60, {"onMessageScript": Literal(node_script(script))}, wires=[[out["nodeUid"]]])
        return [simulators(40, 60, fn), fn, out]

    publish_forecast, publish_cfd, publish_flood, publish_loads = (
        to_viewer(1200, 80), to_viewer(1200, 260), to_viewer(1200, 440), to_viewer(1200, 590))
    # the terrain, once at the start
    terrain = node("Terrain (IGN MDT)", "Raster", 40, 40, {
        "source": "ign-mdt", "url": "", "center": "point", "lon": CENTER[0], "lat": CENTER[1], "radiusKm": 1.5,
        "resolutionM": 15, "variable": "elevation", "units": "m", "atStart": True, "everyHours": 0, "slide": SITE,
        "set": "terrain"}, outputs=1)
    # the terrain of the wind around the buildings, finer, on their slide (the node cfd_wind reads it there)
    buildings_terrain = node("Terrain of the buildings (IGN MDT)", "Raster", 40, 300, {
        "source": "ign-mdt", "url": "", "center": "point", "lon": WAREHOUSE[0], "lat": WAREHOUSE[1], "radiusKm": 0.6,
        "resolutionM": 5, "variable": "elevation", "units": "m", "atStart": True, "everyHours": 0,
        "slide": BUILDINGS_SLIDE, "set": "terrain"}, outputs=1)
    # the forecast, every hour; its wind over the terrain (with the button of the slide site), and the warehouse under it
    gust_alarm = alarm("Gust in the forecast", 760, 160, "payload.gust", 17, 25, "m/s",
                       "The worst gust of the next 24 h (Open-Meteo)")
    rain_alarm = alarm("Rain in the forecast", 760, 240, "payload.rain24", 40, 90, "mm",
                       "The rain of the next 24 h (Open-Meteo)")
    pressure_alarm = alarm("Wind on the warehouse", 1200, 160, "payload.pressure", 0.6, 0.9, "kN/m²",
                           "The peak pressure of the local wind at the ridge")
    # its frame: the Function makes the model, FEM Runner calculates, draws and keeps it, and FEM Results reads what it gave
    frame_report = node("Frame report", "Function", 1640, 40, {"onMessageScript": Literal(node_script("frame_report.js"))},
                        wires=[[publish_forecast["nodeUid"]]])
    frame_results = node("FEM Results: the frame", "FemResults", 1420, 0,
                         {"source": "message", "model": "", "version": 0, "values": FRAME_VALUES},
                         wires=[[frame_report["nodeUid"]], []], outputs=2)
    frame = node("FEM Runner: the frame of the warehouse", "FemRunner", 1200, 0, {
        "kind": "viewer", "slide": WAREHOUSE_SLIDE, "fem": "", "maxSeconds": 0, "onNew": "cancel", "progress": False,
        "modelSource": "message", "keepModel": FRAME_MODEL, "femJson": "", "minInterval": 0, "onlyOnChange": False},
        wires=[[frame_report["nodeUid"]], [], [frame_report["nodeUid"], frame_results["nodeUid"]]], outputs=3)
    warehouse = node("Warehouse under the wind", "Function", 980, 80,
                     {"onMessageScript": Literal(node_script("warehouse_wind.js"))},
                     wires=[[publish_forecast["nodeUid"]], [pressure_alarm["nodeUid"]], [frame["nodeUid"]]], outputs=3)
    wind = node("FEM Runner: the local wind", "FemRunner", 760, 80, {
        "kind": "wind", "slide": SITE, "fem": "", "maxSeconds": 0, "onNew": "cancel", "progress": True,
        "modelSource": "message", "femJson": "", "minInterval": 0, "onlyOnChange": False, "terrainSet": "terrain",
        "terrainVariable": "elevation", "windSet": "local_wind", "roughness": 0.3, "windHeights": "10, 30",
        "layers": 15, "verticalWeight": 1, "windHours": 48},
        wires=[[warehouse["nodeUid"]]] * 3, outputs=3)
    # the wind around the warehouse and the buildings of OpenStreetMap (OpenFOAM, in fem_runner). The jobs wait for
    # their turn (queue): one cancelled loses the directions it had not ended, and the first one takes a while. Cases of
    # some 1.6 million cells (the most, 10 million, is only a limit) and 600 iterations, the mean of the last 300: over an hour a direction, as many
    # at once as the CPUs and the memory allow (3 with 16 GB). With 1000 that mean moved 0.008 of Cp, and up to 0.05 is steady
    door_alarm = alarm("Wind at the door", 1200, 340, "payload.door", 8, 12, "m/s",
                       "The strongest mean wind at 1.75 m at the door of the warehouse (OpenFOAM)")
    cfd_report = node("Wind around the buildings", "Function", 980, 260,
                      {"onMessageScript": Literal(node_script("cfd_report.js"))},
                      wires=[[publish_cfd["nodeUid"]], [door_alarm["nodeUid"]]], outputs=2)
    cfd = node("FEM Runner: the wind around the buildings", "FemRunner", 760, 300, {
        "kind": "cfd_wind", "slide": BUILDINGS_SLIDE, "fem": "", "maxSeconds": 0, "onNew": "queue", "progress": True,
        "modelSource": "message", "femJson": "", "minInterval": 0, "onlyOnChange": False, "cfdSource": "osm",
        "cfdGeojson": json.dumps(warehouse_geojson()), "cfdOsmRadius": 250, "cfdCatastro": True, "cfdModelSlide": GEOMETRY_SLIDE, "cfdSceneSlide": "", "cfdSceneLon": 0, "cfdSceneLat": 0,
        "cfdSceneBearing": 0, "cfdLon": WAREHOUSE[0], "cfdLat": WAREHOUSE[1], "cfdRadius": 150, "cfdResolution": 3,
        "cfdDirections": 12, "cfdHeights": "1.75, 10", "cfdRoughness": 0.3, "cfdCellSize": 1, "cfdMaxCells": 10000000,
        "cfdIterations": 600, "cfdSet": "cfd_wind", "cfdHours": 24, "cfdLoadBuildings": f"Warehouse, scene:{YARD_SLIDE}",
        # the relief of the IGN under the buildings, a paved estate, and the yard of the scene on it
        "cfdTerrainSet": "terrain", "cfdTerrainVariable": "elevation", "cfdGroundRoughness": 0.05,
        "cfdScenes": json.dumps([{"slide": YARD_SLIDE, "lon": YARD[0], "lat": YARD[1], "bearing": 0}])},
        wires=[[cfd_report["nodeUid"]]] * 3, outputs=3)
    # the forecast only informs and keeps itself: the calculations start with the buttons of the slides
    forecast_fn = node("Forecast", "Function", 520, 160, {"onMessageScript": Literal(node_script("forecast.js"))},
                       wires=[[publish_forecast["nodeUid"]], [gust_alarm["nodeUid"], rain_alarm["nodeUid"]]],
                       outputs=2)
    local_wind = node("Local wind scenario", "Function", 520, 80,
                      {"onMessageScript": Literal(node_script("local_wind.js"))},
                      wires=[[publish_forecast["nodeUid"]], [wind["nodeUid"]]], outputs=2)
    weather = node("Forecast (Open-Meteo)", "Weather", 280, 160, {
        "source": "open-meteo", "area": "esp", "model": "best_match",
        "variables": ["temperature_2m", "precipitation", "wind_10m", "wind_gusts_10m"], "center": "point",
        "lon": CENTER[0], "lat": CENTER[1], "radiusKm": 10, "cells": 5, "hours": 48, "pastHours": 0,
        "everyMinutes": 60, "slide": SITE, "set": "forecast"}, wires=[[forecast_fn["nodeUid"]]])
    # the flood of the simulator
    water_alarm = alarm("Water at the warehouse", 1200, 520, "payload.depth", 0.1, 0.3, "m",
                        "The greatest depth at the warehouse in the last flood simulated")
    report = node("Flood report", "Function", 980, 440, {"onMessageScript": Literal(node_script("flood_report.js"))},
                  wires=[[publish_flood["nodeUid"]], [water_alarm["nodeUid"]]], outputs=2)
    flood = node("FEM Runner: the flood", "FemRunner", 760, 440, {
        "kind": "flood", "slide": SITE, "fem": "", "maxSeconds": 0, "onNew": "cancel", "progress": True,
        "modelSource": "message", "femJson": "", "minInterval": 0, "onlyOnChange": False, "terrainSet": "terrain",
        "terrainVariable": "elevation", "floodSet": "flood", "manning": 0.05, "durationHours": 8,
        "outputMinutes": 15, "edges": "free"},
        wires=[[report["nodeUid"]]] * 3, outputs=3)
    scenario = node("Flood scenario", "Function", 520, 440, {"onMessageScript": Literal(node_script("flood_scenario.js"))},
                    wires=[[publish_flood["nodeUid"]], [flood["nodeUid"]]], outputs=2)
    # the buttons of the slide buildings: a wind chosen, or the last forecast, around the buildings
    wind_scenario = node("Wind scenario", "Function", 520, 340,
                         {"onMessageScript": Literal(node_script("wind_scenario.js"))},
                         wires=[[publish_cfd["nodeUid"]], [cfd["nodeUid"]]], outputs=2)
    # the chat
    publish_llm = node("Publish llm2sim", "Publish", 760, 680, {"publishTo": "Topic reference", "topic": "llm2sim"},
                       outputs=0)
    agent = node("Riverside assistant", "AiAgent", 520, 680, {
        "systemPrompt": Literal(SYSTEM_PROMPT), "llmModel": "eu.anthropic.claude-haiku-5-5", "llmTemperature": 0.2,
        "llmTopK": 40, "llmTopP": 0.95, "mcpServers": ["geo_data", "asset_state", "sensor_history", "calculate_expression1", "digital_twin"],
        "flowTools": [], "skills": ["platform:geo-data", "platform:viewer-ui-options", "platform:answer-format", "platform:pipeline-building"],
        "imageModel": "eu.anthropic.claude-haiku-5-5"}, wires=[[publish_llm["nodeUid"]]])
    listen_llm = node("Listen sim2llm (chat)", "Listen", 280, 680, {"listenTo": "Topic reference", "topic": "sim2llm"},
                      wires=[[agent["nodeUid"]]])
    # the warehouse under the pressures of OpenFOAM: the simulator of the slide loads sends a box of shells and a wind
    # to a FEM Runner node of type viewer that places it on the warehouse and loads it (cfdLoads)
    loads_report = node("Warehouse loads report", "Function", 980, 560,
                        {"onMessageScript": Literal(node_script("loads_report.js"))}, wires=[[publish_loads["nodeUid"]]])
    loads_results = node("FEM Results: the warehouse", "FemResults", 980, 500,
                         {"source": "message", "model": "", "version": 0, "values": LOADS_VALUES},
                         wires=[[loads_report["nodeUid"]], []], outputs=2)
    fem_loads = node("FEM Runner: the warehouse under OpenFOAM", "FemRunner", 760, 560, {
        "kind": "viewer", "slide": LOADS_SLIDE, "fem": "", "maxSeconds": 0, "onNew": "cancel", "progress": False,
        "modelSource": "message", "keepModel": LOADS_MODEL, "femJson": "", "minInterval": 0, "onlyOnChange": True, "cfdLoads": True,
        "cfdLoadLon": WAREHOUSE_SW[0], "cfdLoadLat": WAREHOUSE_SW[1], "cfdLoadBearing": 0, "cfdLoadZ": 0,
        "cfdLoadGust": 1.5, "cfdLoadInternal": 0.2, "cfdLoadElements": "", "cfdLoadKey": ""},
        wires=[[loads_report["nodeUid"]], [], [loads_report["nodeUid"], loads_results["nodeUid"]]], outputs=3)
    load_scenario = node("Warehouse loads scenario", "Function", 520, 560,
                         {"onMessageScript": Literal(node_script("load_scenario.js"))},
                         wires=[[publish_loads["nodeUid"]], [fem_loads["nodeUid"]]], outputs=2)
    # the tanks and the canopy of the scene of the yard under the same pressures: the simulator of the slide yard sends
    # their model of go.fem (fem.FromScene) to a FEM Runner node of type viewer placed as the scene (cfdLoadScene), whose
    # results are drawn over the scene (the FEM model "loads" of the slide)
    yard_report = node("Yard loads report", "Function", 980, 620,
                       {"onMessageScript": Literal(node_script("yard_report.js"))}, wires=[[publish_loads["nodeUid"]]])
    fem_yard = node("FEM Runner: the yard under OpenFOAM", "FemRunner", 760, 620, {
        "kind": "viewer", "slide": YARD_SLIDE, "fem": "loads", "maxSeconds": 0, "onNew": "cancel", "progress": False,
        "modelSource": "message", "femJson": "", "minInterval": 0, "onlyOnChange": True, "cfdLoads": True,
        "cfdLoadLon": YARD[0], "cfdLoadLat": YARD[1], "cfdLoadBearing": 0, "cfdLoadZ": 0, "cfdLoadGust": 1.5,
        "cfdLoadInternal": 0, "cfdLoadElements": "", "cfdLoadKey": "", "cfdLoadScene": YARD_SLIDE},
        wires=[[yard_report["nodeUid"]]] * 3, outputs=3)
    yard_scenario = node("Yard loads scenario", "Function", 520, 620,
                         {"onMessageScript": Literal(node_script("yard_scenario.js"))},
                         wires=[[publish_loads["nodeUid"]], [fem_yard["nodeUid"]]], outputs=2)
    return pipeline_file([
        tab(uid(), "Wind scenario", "View", view("Wind scenarios", "wind_view.js")),
        tab(uid(), "Flood scenario", "View", view("Flood scenario", "flood_view.js")),
        # the forecast and the local wind over the terrain, with the warehouse under it
        tab(uid(), "Forecast", "Operate", [terrain, weather, *button_actions(node, SIMULATOR, local_wind, 280, 80, LOCAL_WIND_ACTIONS), local_wind, forecast_fn, wind,
                                           warehouse, frame, frame_results, frame_report, gust_alarm, rain_alarm, pressure_alarm, publish_forecast]),
        tab(uid(), "Wind (CFD)", "Operate", [buildings_terrain,
                                             *button_actions(node, WIND_SIMULATOR, wind_scenario, 280, 340, WIND_ACTIONS),
                                             *button_actions(node, GEOMETRY_SIMULATOR, wind_scenario, 280, 580, GEOMETRY_ACTIONS), wind_scenario, cfd,
                                             cfd_report, door_alarm, publish_cfd]),
        tab(uid(), "Flood", "Operate", [*button_actions(node, SIMULATOR, scenario, 280, 440, SITE_ACTIONS), scenario, flood, report, water_alarm, publish_flood]),
        tab(uid(), "Warehouse and yard", "Operate", [
            *button_actions(node, LOADS_SIMULATOR, load_scenario, 280, 560, LOADS_ACTIONS),
            *button_actions(node, YARD_SIMULATOR, yard_scenario, 280, 680, YARD_ACTIONS), load_scenario, fem_loads, loads_results, loads_report, yard_scenario, fem_yard,
            yard_report, publish_loads]),
        tab(uid(), "Assistant", "Operate", [listen_llm, agent, publish_llm]),
    ])


SIMULATOR = {
    "peak": {"label": "Peak discharge of the ravine", "units": "m³/s", "minValue": 50, "maxValue": 2500,
             "defaultValue": 400, "step": 50},
    "duration": {"label": "Duration of the flood", "units": "h", "minValue": 2, "maxValue": 24, "defaultValue": 6,
                 "step": 1},
    "rain": {"label": "Rain over the estate", "units": "mm/h", "minValue": 0, "maxValue": 120, "defaultValue": 30,
             "step": 5},
    "simulated": {"label": "Hours to simulate", "units": "h", "minValue": 2, "maxValue": 24, "defaultValue": 8,
                  "step": 1},
    "simulate": {"type": "button", "label": "Simulate the flood"},
    "wind": {"type": "button", "label": "Calculate the local wind"},
}

ABOUT = """**An industrial estate beside a ravine.** A warehouse in an estate of Paiporta, beside the Barranco del Poyo,
which flooded the towns south of Valencia in October 2024 (the place is approximate). The twin gathers what the map
panel of the platform can do:

- **Terrain**: the MDT of the IGN around the estate, read by a Raster node when the pipeline starts.
- **Forecast**: Open-Meteo every hour (Weather node), with alarms on its gusts and its rain. It calculates nothing by
  itself: each calculation starts with its button.
- **Local wind**: *Calculate the local wind* sends the last forecast to `fem_runner` (FEM Runner, type wind), which
  adjusts its wind to the terrain, and a portal frame of the warehouse is solved under its strongest hour (slide
  **Warehouse**).
- **Wind around the buildings**: the same forecast around the warehouse, the buildings of OpenStreetMap and the tanks
  and canopy of a 3D scene, on the relief, with OpenFOAM (FEM Runner, type cfd_wind; slide **Buildings**): the wakes
  and the corners at 1.75 m, a pedestrian; its pressures load the warehouse (slide **Loads**) and the tanks and the
  canopy (slide **Yard**).
- **Flood**: the simulator sends a flood of the ravine and rain over the estate to `fem_runner` (type flood); the map
  shows its depth at the time of the bar (every 15 min from the moment it was simulated; play the bar to see it
  advance), or its greatest depth and the arrival of the water (layers hidden at first), and the report the water at
  the warehouse.
- **Chat**: ask about all of it ("will the warehouse flood?", "when is the strongest wind?"): the assistant reads the
  geo sets with the MCP server `geo_data`.

A demonstration on a coarse terrain (15 m): not a flood study."""

WAREHOUSE_ABOUT = """**The warehouse under the local wind.** A portal frame of 20 m of span, 8 m to the eaves and 10 m to
the ridge, frames every 6 m, IPE 400 columns and IPE 360 rafters, pinned at the feet. Each time the local wind is
calculated, the node *Warehouse under the wind* takes its strongest hour at the warehouse, turns it into a peak
pressure at the ridge (`geo.WindPressure`: the logarithmic profile with z₀ = 0.3 m and a gust factor of 1.7) and loads
the frame with the coefficients of EN 1991-1-4 for a roof at about 10°, rounded (walls +0.8 / −0.5, roof −0.9 / −0.5),
over 0.3 kN/m² of dead load. `fem_runner` solves it, and the node *FEM Results: the frame* gives the values of the table and checks the
drift. The frame and its bending moments are drawn here.

Its model is in the tab **FEM Models** (`warehouse_frame`, *Made by the pipeline*): its supports, its sections and its
loads, which are four parameters. Each wind is a calculation of the same version, and *Calculate* there takes other loads.

A sketch to see the order of the effects, not a design."""


WIND_SIMULATOR = {
    "speed": {"label": "Wind at 10 m", "units": "m/s", "minValue": 2, "maxValue": 35, "defaultValue": 12, "step": 1},
    "direction": {"label": "From (0 north, 90 east, 270 west)", "units": "°", "minValue": 0, "maxValue": 350,
                  "defaultValue": 270, "step": 10},
    "calculate": {"type": "button", "label": "Calculate this wind"},
    "transient": {"type": "button", "label": "Transient (LES), this wind"},
    "forecast": {"type": "button", "label": "Calculate the forecast"},
    "comfort": {"type": "button", "label": "Calculate the comfort"},
}

BUILDINGS_ABOUT = """**The wind around the buildings.** The FEM Runner node of type `cfd_wind` takes the buildings of
OpenStreetMap within 250 m of the warehouse (the warehouse itself with its gabled roof), the tanks and the canopy of
the scene of the slide **Yard**, and the relief of the IGN (5 m) under them, and sends the wind asked for to
`fem_runner`, which calculates the wind with OpenFOAM (steady RANS, k-ω SST, an atmospheric boundary layer with
z₀ = 0.3 m coming in, a paved ground of z₀ = 0.05 m among the buildings) for 12 directions, once: the first job
takes over an hour a direction (some 1.6 million cells, 600 iterations: the result is the mean of the last 300, as the wakes never stay still), as many at once as the CPUs and the memory
of the service allow: 3 with 16 GB, some six hours in all. A job may take four hours unless the platform allows more
(`osi4iot service fem_runner on --max-seconds-cfd 86400`); the directions done are kept. The next jobs only mix the two directions next to each hour's own,
in seconds. Nothing is calculated by itself: the simulator sends a job when asked, a wind chosen or the last forecast
of Open-Meteo. The jobs wait for their turn, so that the first one ends; the panel *FEM runner logs* shows
OpenFOAM's log, the jobs waiting and, for the Editors, Cancel. The map shows the wind at 1.75 m (a pedestrian) and at
10 m in a square of 300 m around the warehouse, at the time of the bar: the wake behind each
building, the speed-up at the corners and in the passages.

*Transient (LES), this wind* calculates only the direction of the wind chosen, in time and with its eddies (cells of 1.5 m
instead of 1 m, about five hours with 8 CPUs; with 1 m it would take about a day):
its mean wind replaces that of the map, and the slide **Loads** plays its pressures.

*Calculate the comfort* takes the hourly wind of ERA5 at the warehouse over the last 10 years (Open-Meteo) and mixes
the same directions with it: how often the wind at each cell passes each speed, with the gusts from the turbulence of
OpenFOAM. The layer *Comfort at 1.75 m* shows the classes of Lawson: blue for sitting, green for standing, yellow for
strolling, orange for walking, red uncomfortable.

Lawson's criteria: above 5 m/s it is unpleasant to stand, above 10 m/s to walk. The *Wind at the door* alarm watches
the mean wind at 1.75 m a few metres south of the warehouse. The heights of OpenStreetMap are often missing (9 m then):
a sketch of the flow, not a study for a permit. The group needs *Wind around buildings (OpenFOAM)* enabled, which an
administrator of its organization does in the settings of the group."""


LOADS_SIMULATOR = {
    "speed": {"label": "Wind at 10 m", "units": "m/s", "minValue": 5, "maxValue": 45, "defaultValue": 25, "step": 1},
    "direction": {"label": "From (0 north, 90 east, 270 west)", "units": "°", "minValue": 0, "maxValue": 330,
                  "defaultValue": 270, "step": 30},
    "gust": {"label": "Gust factor", "units": "", "minValue": 1, "maxValue": 2, "defaultValue": 1.5, "step": 0.1},
    "load": {"type": "button", "label": "Load the warehouse"},
    "play": {"type": "button", "label": "Play the pressures"},
}

LOADS_ABOUT = """**The warehouse under the wind of OpenFOAM.** The FEM Runner node of type `cfd_wind` of the slide
**Buildings** takes the warehouse as a building of 20 × 42 m (its GeoJSON, in place of the buildings of OpenStreetMap
under it), 8 m to the eaves and 10 m to its ridge (`roof:shape` gabled), and keeps, with its cases, the pressure
coefficient Cp at points about 2 m apart on its walls and roof, for each of the 12 directions (`cfdLoadBuildings`).
*Load the warehouse* sends a skin of shells of the same shape (concrete 25 cm thick, fixed at the ground) and the wind
to a FEM Runner node with *Loads of the wind of OpenFOAM*: it places the skin by the longitude and latitude of its
south-west corner, mixes the two directions next to the wind's own, and loads
each element with q · (Cp − 0.2), q = ½ ρ (gust · speed)², the inside of the warehouse at +0.2. The windward wall is
pushed (red arrows), the others and the roof are pulled (blue), most at the windward edge of the roof; the result
*Load_Pressure* shows the same as colours, and the table gives q, the range of the pressures and the force of the wind. A Function node does the same with `geo.CfdPressureLoads`.
What was calculated, with the load of each element, is in the tab **FEM Models** (`warehouse_openfoam`): a version for each wind, the last ten.

*Play the pressures* loads the skin with the pressures along the time, 10 s around the instant with the greatest force,
and draws each instant: choose *Load_Pressure* and press play in the bar. The speed is the mean one, without a gust
factor: the gusts are in the pressures. Each instant is an equilibrium of its own, without the inertia of the walls, and
the pressures along the time are not validated with a test.

It needs the cases with pressures: press *Calculate this wind* in **Buildings** once (some hours the first time); to
play them, *Transient (LES), this wind*, which calculates only its direction (some hours).
A sketch to see the order and the pattern of the loads, not a design."""


def map_options():
    warehouse = warehouse_geojson()
    pnoa = ("https://www.ign.es/wms-inspire/pnoa-ma?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=OI.OrthoimageCoverage"
            "&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/jpeg")
    return {
        "theme": "light",
        "view": {"center": list(CENTER), "zoom": 14, "bearing": 0, "pitch": 45},
        "layers": [
            {"id": "orthophoto", "type": "raster", "title": "Orthophoto PNOA", "url": pnoa, "tileSize": 256,
             "opacity": 1, "attribution": "PNOA © Instituto Geográfico Nacional (CC BY 4.0)"},
            {"id": "flood", "type": "flood", "title": "Flood: depth at the time of the bar", "set": "flood",
             "show": "depth", "opacity": 0.8, "minDepth": 0.1},
            {"id": "flood_max", "type": "flood", "title": "Flood: greatest depth", "set": "flood", "show": "max_depth",
             "opacity": 0.8, "minDepth": 0.1, "hidden": True},
            {"id": "arrival", "type": "flood", "title": "Flood: arrival of the water", "set": "flood",
             "show": "arrival", "opacity": 0.7, "minDepth": 0.1, "hidden": True},
            {"id": "rain", "type": "field", "title": "Rain (forecast)", "set": "forecast", "variable": "precipitation",
             "colormap": "rain", "opacity": 0.5, "units": "mm", "hidden": True},
            {"id": "wind_speed", "type": "field", "title": "Local wind at 10 m", "set": "local_wind",
             "variable": "wind_10m", "colormap": "turbo", "opacity": 0.45, "units": "m/s", "hidden": True},
            {"id": "wind", "type": "vectors", "title": "Local wind at 10 m (particles)", "set": "local_wind",
             "variable": "wind_10m", "color": "#ffffff", "colormap": "turbo", "opacity": 0.9, "particles": 1500,
             "speed": 1},
            {"id": "warehouse", "type": "geojson", "title": "Warehouse", "geojson": json.dumps(warehouse),
             "color": "#e8590c", "opacity": 0.5, "label": "name"},
            {"id": "assets", "type": "assets", "title": "Assets", "scope": "twin", "color": "#e8590c"},
        ],
        "time": {"follow": "live"},
        "terrain": {"set": "terrain", "variable": "elevation", "exaggeration": 1.5, "hillshade": True},
    }


def buildings_map():
    pnoa = ("https://www.ign.es/wms-inspire/pnoa-ma?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=OI.OrthoimageCoverage"
            "&STYLES=&CRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256&FORMAT=image/jpeg")
    return {
        "theme": "light",
        "view": {"center": list(WAREHOUSE), "zoom": 16.5, "bearing": 0, "pitch": 30},
        "layers": [
            {"id": "orthophoto", "type": "raster", "title": "Orthophoto PNOA", "url": pnoa, "tileSize": 256,
             "opacity": 1, "attribution": "PNOA © Instituto Geográfico Nacional (CC BY 4.0)"},
            {"id": "pedestrian", "type": "field", "title": "Wind at 1.75 m (a pedestrian)", "set": "cfd_wind",
             "variable": "wind_1_75m", "colormap": "turbo", "opacity": 0.55, "units": "m/s"},
            {"id": "pedestrian_vectors", "type": "vectors", "title": "Wind at 1.75 m (particles)", "set": "cfd_wind",
             "variable": "wind_1_75m", "color": "#ffffff", "colormap": "turbo", "opacity": 0.9, "particles": 2000,
             "speed": 1},
            {"id": "roofs", "type": "field", "title": "Wind at 10 m", "set": "cfd_wind", "variable": "wind_10m",
             "colormap": "turbo", "opacity": 0.55, "units": "m/s", "hidden": True},
            # the classes of Lawson, 1 sitting to 5 uncomfortable (Calculate the comfort)
            {"id": "comfort", "type": "field", "title": "Comfort at 1.75 m (Lawson: 1 sitting … 5 uncomfortable)",
             "set": "cfd_comfort", "variable": "comfort_1_75m", "colormap": "comfort", "opacity": 0.6, "min": 1,
             "max": 5, "hidden": True},
            {"id": "assets", "type": "assets", "title": "Assets", "scope": "twin", "color": "#e8590c"},
        ],
        "time": {"follow": "live"},
        "terrain": {"set": "terrain", "variable": "elevation", "exaggeration": 1, "hillshade": True},
    }


def buildings_slide():
    s = BUILDINGS_SLIDE
    return {"id": s, "title": "The wind around the buildings", "tag": "Buildings", "panels": [
        {"id": f"{s}-map", "type": "map", "title": "Wind around the warehouse (OpenFOAM)", "x": 0, "y": 0, "w": 8,
         "h": 8, "map": buildings_map()},
        # OpenFOAM's log while it runs, the jobs waiting and Cancel for the Editors.
        {"id": f"{s}-logs", "type": "femRunnerLogs", "title": "FEM runner logs", "x": 0, "y": 8, "w": 8, "h": 4},
        {"id": f"{s}-sim", "type": "simulator", "x": 8, "y": 0, "w": 4, "h": 6, "title": "A wind to calculate",
         "format": with_actions(WIND_SIMULATOR, **names_of(WIND_ACTIONS))},
        {"id": f"{s}-cfd", "type": "markdown", "title": "The wind at the door", "x": 8, "y": 6, "w": 4, "h": 3,
         "text": f"{{{{dtm2sim.{s}.cfd}}}}"},
        {"id": f"{s}-about", "type": "markdown", "title": "How it is calculated", "x": 8, "y": 9, "w": 4, "h": 3,
         "text": prose(BUILDINGS_ABOUT)},
    ]}


GEOMETRY_SIMULATOR = {
    "direction": {"label": "Domain of the wind from (0 north, 90 east, 270 west)", "units": "°", "minValue": 0,
                  "maxValue": 330, "defaultValue": 270, "step": 30},
    "draw": {"type": "button", "label": "Draw the geometry"},
    "mesh": {"type": "button", "label": "Draw the mesh of OpenFOAM"},
}

GEOMETRY_ABOUT = """**What is calculated.** The 3D model is the geometry that OpenFOAM receives: the buildings with their
roofs, the tanks and the canopy of the slide **Yard** and the relief of the IGN, in metres from the warehouse. *Draw the
geometry* leaves it here without calculating anything, and each wind that is calculated draws it again. Look at it before
sending the first wind of the slide **Buildings**, which takes hours.

The footprints are those of OpenStreetMap, which here does not say how high its buildings are. The heights come from the
floors that the Spanish Catastro has of each building, 3 m each, or 8 m for an industrial hall of one floor: the mean of its
parts, by area. The buildings that OpenStreetMap lacks are added from the Catastro too. In red, what is analysed: the
warehouse, the tanks and the canopy, whose pressures load the slides **Loads** and **Yard**. The others are in collections
by where their height comes from, which the settings of the 3D model hide or make transparent (Generic). Choose a building
to see its name, its height and its collection.

The box is the domain, the air that is calculated: the wind enters by the blue face and leaves by the orange one, and
slips along the sides and the top. Each of the 12 directions has its own, turned with the wind: choose one and draw it
again. The opacity of its collection (Generic) fades its walls and their mesh, to see the buildings.

*Draw the mesh of OpenFOAM* takes some minutes more: OpenFOAM makes the mesh of that direction as in its calculation, without
calculating the wind, and its real cells take the place of the geometry: their faces on the buildings, the ground and
the box. It shows how each building is resolved, and which ones are smaller than the cells and are lost. Where the size of
the cells halves, four small faces meet a large one: OpenFOAM works with cells of any number of faces, so it needs no
transition elements. While a wind is being calculated it may wait for its end.

The grid button of each collection shows or hides its mesh. In the geometry they are the triangles that describe each
surface, not cells, and on the walls of the box the cells that OpenFOAM starts with.

Heights: Dirección General del Catastro. Buildings: © OpenStreetMap contributors (ODbL)."""


def geometry_slide():
    s = GEOMETRY_SLIDE
    return {"id": s, "title": "The geometry of the calculation", "tag": "Geometry", "panels": [
        {"id": f"{s}-3d", "type": "model", "title": "What OpenFOAM receives", "x": 0, "y": 0, "w": 8, "h": 12},
        {"id": f"{s}-sim", "type": "simulator", "x": 8, "y": 0, "w": 4, "h": 4, "title": "Geometry and mesh",
         "format": with_actions(GEOMETRY_SIMULATOR, **names_of(GEOMETRY_ACTIONS))},
        {"id": f"{s}-heights", "type": "markdown", "title": "What is drawn", "x": 8, "y": 4, "w": 4, "h": 4,
         "text": f"{{{{dtm2sim.{s}.mesh}}}}\n\n{{{{dtm2sim.{s}.state}}}}"},
        {"id": f"{s}-about", "type": "markdown", "title": "What it is", "x": 8, "y": 8, "w": 4, "h": 4,
         "text": prose(GEOMETRY_ABOUT)},
    ]}


def site_slide():
    s = SITE
    return {"id": s, "title": "The estate: forecast, wind and flood", "tag": "Site", "panels": [
        {"id": f"{s}-sim", "type": "simulator", "x": 0, "y": 0, "w": 3, "h": 7, "title": "Flood scenario",
         "format": with_actions(SIMULATOR, **names_of({**SITE_ACTIONS, **LOCAL_WIND_ACTIONS}))},
        {"id": f"{s}-flood", "type": "markdown", "title": "The flood", "x": 0, "y": 7, "w": 3, "h": 5,
         "text": f"{{{{dtm2sim.{s}.flood}}}}"},
        {"id": f"{s}-map", "type": "map", "title": "The estate", "x": 3, "y": 0, "w": 6, "h": 12, "map": map_options()},
        {"id": f"{s}-forecast", "type": "markdown", "title": "Forecast", "x": 9, "y": 0, "w": 3, "h": 4,
         "text": f"{{{{dtm2sim.{s}.forecast}}}}"},
        {"id": f"{s}-wind", "type": "markdown", "title": "Local wind", "x": 9, "y": 4, "w": 3, "h": 3,
         "text": f"{{{{dtm2sim.{s}.wind}}}}"},
        {"id": f"{s}-about", "type": "markdown", "title": "About this twin", "x": 9, "y": 7, "w": 3, "h": 5,
         "text": prose(ABOUT)},
    ]}


def warehouse_slide():
    s = WAREHOUSE_SLIDE
    return {"id": s, "title": "The warehouse under the wind", "tag": "Warehouse", "panels": [
        {"id": f"{s}-3d", "type": "model", "title": "Portal frame", "x": 0, "y": 0, "w": 8, "h": 12,
         "modelFromPipeline": True},
        {"id": f"{s}-frame", "type": "markdown", "title": "The frame under the peak wind", "x": 8, "y": 0, "w": 4,
         "h": 6, "text": f"{{{{dtm2sim.{s}.wind}}}}\n\n{{{{dtm2sim.{s}.frame}}}}"},
        {"id": f"{s}-about", "type": "markdown", "title": "How it is loaded", "x": 8, "y": 6, "w": 4, "h": 6,
         "text": prose(WAREHOUSE_ABOUT)},
    ]}


def loads_slide():
    s = LOADS_SLIDE
    return {"id": s, "title": "The warehouse under the wind of OpenFOAM", "tag": "Loads", "panels": [
        {"id": f"{s}-3d", "type": "model", "title": "The warehouse as a box of shells", "x": 0, "y": 0, "w": 8,
         "h": 12, "modelFromPipeline": True},
        {"id": f"{s}-sim", "type": "simulator", "x": 8, "y": 0, "w": 4, "h": 6, "title": "A wind on the warehouse",
         "format": with_actions(LOADS_SIMULATOR, **names_of(LOADS_ACTIONS))},
        {"id": f"{s}-loads", "type": "markdown", "title": "The loads", "x": 8, "y": 6, "w": 4, "h": 3,
         "text": f"{{{{dtm2sim.{s}.state}}}}\n\n{{{{dtm2sim.{s}.results}}}}\n\n{{{{dtm2sim.{s}.loads}}}}"},
        {"id": f"{s}-about", "type": "markdown", "title": "How it is loaded", "x": 8, "y": 9, "w": 4, "h": 3,
         "text": prose(LOADS_ABOUT)},
    ]}


YARD_SIMULATOR = {
    "speed": {"label": "Wind at 10 m", "units": "m/s", "minValue": 5, "maxValue": 45, "defaultValue": 25, "step": 1},
    "direction": {"label": "From (0 north, 90 east, 270 west)", "units": "°", "minValue": 0, "maxValue": 330,
                  "defaultValue": 270, "step": 30},
    "gust": {"label": "Gust factor", "units": "", "minValue": 1, "maxValue": 2, "defaultValue": 1.5, "step": 0.1},
    "load": {"type": "button", "label": "Load the yard"},
}

YARD_ABOUT = """**The yard under the wind of OpenFOAM.** The 3D scene of this slide (a glb, in metres with z up) has two
concrete tanks of 8 m across and 10 m high and a canopy of 12 × 8 m on four columns. The FEM Runner node of type
`cfd_wind` of the slide **Buildings** places it 30 m east of the centre of the warehouse, its y axis to the north
(`cfdScenes`), each object standing on the terrain of the IGN, and keeps the pressure coefficients on the tanks and the
canopy, both of its sides (`scene:yard` in `cfdLoadBuildings`); the columns are too thin for its cells of 1 m and stay
out of the wind (`cfd = ignore` in their extras).

*Load the yard* idealises the scene as a structure with `fem.FromScene` (each tank a shell of 25 cm of concrete on its
skin, drawn as a closed cylinder with the role `surface`; the canopy a steel shell of 12 mm at its mid-plane; the
columns bars; fixed where they stand) and sends it to a FEM Runner node with *Loads of the wind of
OpenFOAM* and *Scene of the model* = yard: placed where the scene is in the wind, each tank takes the pressures of its
own surface at its height, and the canopy the difference of those of its two sides. The results are drawn over the
scene.

It needs the cases with pressures: press *Calculate this wind* in **Buildings** once after loading this twin. A sketch
to see the order and the pattern of the loads, not a design."""


def yard_slide():
    s = YARD_SLIDE
    return {"id": s, "title": "The tanks and the canopy under the wind of OpenFOAM", "tag": "Yard", "panels": [
        {"id": f"{s}-3d", "type": "model", "title": "The yard: its scene and its structure under the wind", "x": 0,
         "y": 0, "w": 8, "h": 12, "modelFromPipeline": True},
        {"id": f"{s}-sim", "type": "simulator", "x": 8, "y": 0, "w": 4, "h": 6, "title": "A wind on the yard",
         "format": with_actions(YARD_SIMULATOR, **names_of(YARD_ACTIONS))},
        {"id": f"{s}-loads", "type": "markdown", "title": "The loads", "x": 8, "y": 6, "w": 4, "h": 3,
         "text": f"{{{{dtm2sim.{s}.state}}}}\n\n{{{{dtm2sim.{s}.loads}}}}"},
        {"id": f"{s}-about", "type": "markdown", "title": "How it is loaded", "x": 8, "y": 9, "w": 4, "h": 3,
         "text": prose(YARD_ABOUT)},
    ]}


def check_models(slides):
    """The platform refuses the model of a FEM Runner node (viewer) whose slide does not take those of the pipeline."""
    takes = {s["id"] for s in slides for p in s["panels"] if p["type"] == "model" and p.get("modelFromPipeline")}

    def walk(x):
        if isinstance(x, dict):
            if x.get("kind") == "viewer" and x.get("slide") not in takes:
                raise SystemExit(f"the 3D panel of the slide {x.get('slide')} needs modelFromPipeline")
            x = x.values()
        for v in x if not isinstance(x, (str, int, float, type(None))) else ():
            walk(v)

    walk(pipeline())


def main():
    yard = write_yard()
    run_nodes()
    config = {
        "format": "osi4iot-viewer-config",
        "version": 1,
        "exportedAt": "2026-12-23T12:00:00.000Z",
        "source": {"description": TITLE},
        "layout": {"version": 2, "time": {"from": "now-6h", "to": "now", "refresh": "1m"}, "simulatorPlaced": True,
                   "slides": [site_slide(), warehouse_slide(), geometry_slide(), buildings_slide(), loads_slide(),
                                                                   yard_slide()]},
    }
    check_models(config["layout"]["slides"])
    pipeline_text = yaml.dump(pipeline(), allow_unicode=True, sort_keys=False, width=120)
    config_text = json.dumps(config, ensure_ascii=False, indent=2)
    yard_name = "yard_" + hashlib.sha256(yard).hexdigest()[:16] + ".glb"
    manifest = {
        "format": "osi4iot-viewer-data",
        "version": 3,
        "digitalTwinUid": "",
        "description": TITLE,
        "created": datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc).isoformat().replace("+00:00", "Z"),
        "parts": {"config": "viewer_config.json", "slides": {YARD_SLIDE: {"model": yard_name}},
                  "pipeline": "pipeline.yml"},
    }
    with open(os.path.join(HERE, "pipeline.yml"), "w", encoding="utf-8") as fh:
        fh.write(pipeline_text)
    with open(os.path.join(HERE, "viewer_config.json"), "w", encoding="utf-8") as fh:
        fh.write(config_text + "\n")
    with zipfile.ZipFile(os.path.join(HERE, "viewer_data.zip"), "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("viewer_config.json", config_text)
        z.writestr("pipeline/pipeline.yml", pipeline_text)
        z.writestr(f"slides/{YARD_SLIDE}/models/{yard_name}", yard, compress_type=zipfile.ZIP_STORED)
        z.writestr("manifest.json", json.dumps(manifest, indent=2))
    print("viewer_config.json, pipeline.yml and viewer_data.zip written")


if __name__ == "__main__":
    main()
