"""Builds the Riverside estate twin: viewer_config.json, pipeline.yml and viewer_data.zip, from the Function nodes of
nodes/. It first runs those nodes through a session with the platform's go.fem and geo (runner/, which stops on what
is wrong). The twin reads its data when the pipeline runs (the terrain of the IGN, the forecast of Open-Meteo): the zip
carries no models nor geo sets.

    python3 build.py

Run it after changing a node or this file. Needs Go, and the pipelines' tokenizers (CGO_LDFLAGS, as for
images/pipelines).
"""

import json
import math
import os
import random
import string
import subprocess
import zipfile
from datetime import datetime, timezone

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
PIPELINES = os.path.normpath(os.path.join(HERE, "../../images/pipelines"))
TITLE = "Riverside estate"
SITE = "site"
WAREHOUSE_SLIDE = "warehouse"
BUILDINGS_SLIDE = "buildings"
LOADS_SLIDE = "loads"
# an industrial estate beside the Barranco del Poyo (Paiporta, Valencia); approximate, to check on the map
CENTER = (-0.4170, 39.4280)
WAREHOUSE = (-0.4185, 39.4268)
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


def warehouse_geojson():
    return {"type": "FeatureCollection", "features": [{
        "type": "Feature", "properties": {"name": "Warehouse", "height": HEIGHT},
        "geometry": {"type": "Polygon", "coordinates": [warehouse_footprint()]}}]}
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


SYSTEM_PROMPT = """# OSI, the assistant of the Riverside estate

You are OSI, the assistant of the digital twin of an industrial estate beside the Barranco del Poyo (Paiporta,
Valencia), for its facility managers and engineers. Always answer in the user's language, briefly, with units.

## What the twin has
- The slide site: a Map panel with the terrain (geo set terrain, IGN MDT at 15 m), the forecast of Open-Meteo (geo set
  forecast: temperature_2m, precipitation, wind_10m, wind_gusts_10m), the wind adjusted to the terrain (geo set
  local_wind: wind_10m and wind_30m) and the last flood simulated (geo sets flood: depth and velocity in time;
  flood_max: max_depth, max_speed, arrival in hours). Its simulator sets a flood scenario (peak discharge of the
  ravine, duration, rain) and runs it.
- The slide warehouse: a portal frame of the warehouse solved under the peak of the local wind.
- The asset of the twin is the warehouse.

## How to answer
- Load the skill geo-data for any question about the weather, the wind, the terrain or the flood, and answer from the
  geo sets with the tools geo_data__list-geo-sets, geo_data__point-values and geo_data__area-summary. Never invent a
  value: if a set is missing, say which node makes it (the Weather node, the Raster node, the FEM Runner nodes).
- "Will the warehouse flood?", "how deep at the warehouse?": point-values of flood_max at the asset.
- "When is the worst wind?": point-values of local_wind (wind_10m) or forecast (wind_gusts_10m) at the asset.
- "How much of the estate is under water?": area-summary of flood_max, max_depth over a threshold.
- The current state and the alarms of the asset: asset_state; the history of the readings: sensor_history.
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

    publish = node("Publish dtm2sim", "Publish", 1200, 300, {"publishTo": "Topic reference", "topic": "dtm2sim"},
                   outputs=0)
    # the terrain, once at the start
    terrain = node("Terrain (IGN MDT)", "Raster", 40, 40, {
        "source": "ign-mdt", "url": "", "center": "point", "lon": CENTER[0], "lat": CENTER[1], "radiusKm": 1.5,
        "resolutionM": 15, "variable": "elevation", "units": "m", "atStart": True, "everyHours": 0, "slide": SITE,
        "set": "terrain"}, outputs=1)
    # the forecast, every hour; its wind over the terrain, and the warehouse under it
    gust_alarm = alarm("Gust in the forecast", 760, 160, "payload.gust", 17, 25, "m/s",
                       "The worst gust of the next 24 h (Open-Meteo)")
    rain_alarm = alarm("Rain in the forecast", 760, 240, "payload.rain24", 40, 90, "mm",
                       "The rain of the next 24 h (Open-Meteo)")
    pressure_alarm = alarm("Wind on the warehouse", 1200, 160, "payload.pressure", 0.6, 0.9, "kN/m²",
                           "The peak pressure of the local wind at the ridge")
    warehouse = node("Warehouse under the wind", "Function", 980, 80,
                     {"onMessageScript": Literal(node_script("warehouse_wind.js"))},
                     wires=[[publish["nodeUid"]], [pressure_alarm["nodeUid"]]], outputs=2)
    wind = node("FEM Runner: the local wind", "FemRunner", 760, 80, {
        "kind": "wind", "slide": SITE, "fem": "", "maxSeconds": 0, "onNew": "cancel", "progress": True,
        "modelSource": "message", "femJson": "", "minInterval": 0, "onlyOnChange": True, "terrainSet": "terrain",
        "terrainVariable": "elevation", "windSet": "local_wind", "roughness": 0.3, "windHeights": "10, 30",
        "layers": 15, "verticalWeight": 1, "windHours": 48},
        wires=[[warehouse["nodeUid"]]] * 3, outputs=3)
    # the wind around the warehouse and the buildings of OpenStreetMap (OpenFOAM, in fem_runner_cfd). The jobs wait for
    # their turn (queue): one cancelled loses the directions it had not ended, and the first one takes a while. Cases of
    # 600 000 cells and 500 iterations: some 20 min a direction, as many at once as the CPUs and the memory allow
    door_alarm = alarm("Wind at the door", 1200, 340, "payload.door", 8, 12, "m/s",
                       "The strongest mean wind at 1.75 m at the door of the warehouse (OpenFOAM)")
    cfd_report = node("Wind around the buildings", "Function", 980, 260,
                      {"onMessageScript": Literal(node_script("cfd_report.js"))},
                      wires=[[publish["nodeUid"]], [door_alarm["nodeUid"]]], outputs=2)
    cfd = node("FEM Runner: the wind around the buildings", "FemRunner", 760, 300, {
        "kind": "cfd_wind", "slide": BUILDINGS_SLIDE, "fem": "", "maxSeconds": 0, "onNew": "queue", "progress": True,
        "modelSource": "message", "femJson": "", "minInterval": 0, "onlyOnChange": True, "cfdSource": "osm",
        "cfdGeojson": json.dumps(warehouse_geojson()), "cfdOsmRadius": 250, "cfdSceneSlide": "", "cfdSceneLon": 0, "cfdSceneLat": 0,
        "cfdSceneBearing": 0, "cfdLon": WAREHOUSE[0], "cfdLat": WAREHOUSE[1], "cfdRadius": 150, "cfdResolution": 3,
        "cfdDirections": 12, "cfdHeights": "1.75, 10", "cfdRoughness": 0.3, "cfdCellSize": 1, "cfdMaxCells": 600000,
        "cfdIterations": 500, "cfdSet": "cfd_wind", "cfdHours": 24, "cfdLoadBuildings": "Warehouse"},
        wires=[[cfd_report["nodeUid"]]] * 3, outputs=3)
    forecast_fn = node("Forecast", "Function", 520, 160, {"onMessageScript": Literal(node_script("forecast.js"))},
                       wires=[[publish["nodeUid"]], [wind["nodeUid"], cfd["nodeUid"]],
                              [gust_alarm["nodeUid"], rain_alarm["nodeUid"]]],
                       outputs=3)
    weather = node("Forecast (Open-Meteo)", "Weather", 280, 160, {
        "source": "open-meteo", "area": "esp", "model": "best_match",
        "variables": ["temperature_2m", "precipitation", "wind_10m", "wind_gusts_10m"], "center": "point",
        "lon": CENTER[0], "lat": CENTER[1], "radiusKm": 10, "cells": 5, "hours": 48, "pastHours": 0,
        "everyMinutes": 60, "slide": SITE, "set": "forecast"}, wires=[[forecast_fn["nodeUid"]]])
    # the flood of the simulator
    water_alarm = alarm("Water at the warehouse", 1200, 520, "payload.depth", 0.1, 0.3, "m",
                        "The greatest depth at the warehouse in the last flood simulated")
    report = node("Flood report", "Function", 980, 440, {"onMessageScript": Literal(node_script("flood_report.js"))},
                  wires=[[publish["nodeUid"]], [water_alarm["nodeUid"]]], outputs=2)
    flood = node("FEM Runner: the flood", "FemRunner", 760, 440, {
        "kind": "flood", "slide": SITE, "fem": "", "maxSeconds": 0, "onNew": "cancel", "progress": True,
        "modelSource": "message", "femJson": "", "minInterval": 0, "onlyOnChange": False, "terrainSet": "terrain",
        "terrainVariable": "elevation", "floodSet": "flood", "manning": 0.05, "durationHours": 8,
        "outputMinutes": 15, "edges": "free"},
        wires=[[report["nodeUid"]]] * 3, outputs=3)
    scenario = node("Flood scenario", "Function", 520, 440, {"onMessageScript": Literal(node_script("flood_scenario.js"))},
                    wires=[[publish["nodeUid"]], [flood["nodeUid"]]], outputs=2)
    # the buttons of the slide buildings: a wind chosen, or the last forecast, around the buildings
    wind_scenario = node("Wind scenario", "Function", 520, 340,
                         {"onMessageScript": Literal(node_script("wind_scenario.js"))},
                         wires=[[publish["nodeUid"]], [cfd["nodeUid"]]], outputs=2)
    listen_sim = node("Listen sim2dtm (simulator)", "Listen", 280, 440, {"listenTo": "Topic reference", "topic": "sim2dtm"},
                      wires=[[scenario["nodeUid"], wind_scenario["nodeUid"]]])
    # the chat
    publish_llm = node("Publish llm2sim", "Publish", 760, 680, {"publishTo": "Topic reference", "topic": "llm2sim"},
                       outputs=0)
    agent = node("Riverside assistant", "AiAgent", 520, 680, {
        "systemPrompt": Literal(SYSTEM_PROMPT), "llmModel": "eu.anthropic.claude-haiku-5-5", "llmTemperature": 0.2,
        "llmTopK": 40, "llmTopP": 0.95, "mcpServers": ["geo_data", "asset_state", "sensor_history", "calculate_expression1"],
        "flowTools": [], "skills": ["platform:geo-data", "platform:viewer-ui-options", "platform:answer-format"],
        "imageModel": "eu.anthropic.claude-haiku-5-5"}, wires=[[publish_llm["nodeUid"]]])
    listen_llm = node("Listen sim2llm (chat)", "Listen", 280, 680, {"listenTo": "Topic reference", "topic": "sim2llm"},
                      wires=[[agent["nodeUid"]]])
    # the warehouse under the pressures of OpenFOAM: the simulator of the slide loads sends a box of shells and a wind
    # to a FEM Runner node of type viewer that places it on the warehouse and loads it (cfdLoads)
    loads_report = node("Warehouse loads report", "Function", 980, 560,
                        {"onMessageScript": Literal(node_script("loads_report.js"))}, wires=[[publish["nodeUid"]]])
    fem_loads = node("FEM Runner: the warehouse under OpenFOAM", "FemRunner", 760, 560, {
        "kind": "viewer", "slide": LOADS_SLIDE, "fem": "", "maxSeconds": 0, "onNew": "cancel", "progress": False,
        "modelSource": "message", "femJson": "", "minInterval": 0, "onlyOnChange": True, "cfdLoads": True,
        "cfdLoadLon": WAREHOUSE_SW[0], "cfdLoadLat": WAREHOUSE_SW[1], "cfdLoadBearing": 0, "cfdLoadZ": 0,
        "cfdLoadGust": 1.5, "cfdLoadInternal": 0.2, "cfdLoadElements": "", "cfdLoadKey": ""},
        wires=[[loads_report["nodeUid"]]] * 3, outputs=3)
    load_scenario = node("Warehouse loads scenario", "Function", 520, 560,
                         {"onMessageScript": Literal(node_script("load_scenario.js"))},
                         wires=[[publish["nodeUid"]], [fem_loads["nodeUid"]]], outputs=2)
    listen_sim["wires"][0].append({"nodeEndUid": load_scenario["nodeUid"]})
    nodes = [terrain, weather, forecast_fn, wind, warehouse, gust_alarm, rain_alarm, pressure_alarm, cfd, cfd_report,
             door_alarm, listen_sim, scenario, wind_scenario,
             flood, report, water_alarm, publish, listen_llm, agent, publish_llm, load_scenario, fem_loads, loads_report]
    return {"nodes": nodes}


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
}

ABOUT = """**An industrial estate beside a ravine.** A warehouse in an estate of Paiporta, beside the Barranco del Poyo,
which flooded the towns south of Valencia in October 2024 (the place is approximate). The twin gathers what the map
panel of the platform can do:

- **Terrain**: the MDT of the IGN around the estate, read by a Raster node when the pipeline starts.
- **Forecast**: Open-Meteo every hour (Weather node), with alarms on its gusts and its rain.
- **Local wind**: the forecast wind adjusted to the terrain by `fem_runner` (FEM Runner, type wind), and a portal
  frame of the warehouse solved under its strongest hour (slide **Warehouse**).
- **Wind around the buildings**: the same forecast around the warehouse and the buildings of OpenStreetMap, with
  OpenFOAM (FEM Runner, type cfd_wind; slide **Buildings**): the wakes and the corners at 1.75 m, a pedestrian.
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
over 0.3 kN/m² of dead load. The frame and its bending moments are drawn here.

A sketch to see the order of the effects, not a design."""


WIND_SIMULATOR = {
    "speed": {"label": "Wind at 10 m", "units": "m/s", "minValue": 2, "maxValue": 35, "defaultValue": 12, "step": 1},
    "direction": {"label": "From (0 north, 90 east, 270 west)", "units": "°", "minValue": 0, "maxValue": 350,
                  "defaultValue": 270, "step": 10},
    "calculate": {"type": "button", "label": "Calculate this wind"},
    "forecast": {"type": "button", "label": "Calculate the forecast"},
    "comfort": {"type": "button", "label": "Calculate the comfort"},
}

BUILDINGS_ABOUT = """**The wind around the buildings.** The FEM Runner node of type `cfd_wind` takes the buildings of
OpenStreetMap within 250 m of the warehouse and sends each forecast to `fem_runner_cfd`, which calculates the wind with
OpenFOAM (steady RANS, k-ω SST, an atmospheric boundary layer with z₀ = 0.3 m) for 12 directions, once: the first job
takes some 20 minutes a direction (600 000 cells, 500 iterations), as many at once as the CPUs and the memory of the
service allow, some 45 minutes in all with 8 CPUs; the next jobs only mix the two directions next to each hour's own,
in seconds. Each forecast of Open-Meteo sends a job by itself, and the simulator one when asked: a wind chosen, or the
last forecast again. The jobs wait for their turn, so that the first one ends; the panel *FEM runner logs* shows
OpenFOAM's log, the jobs waiting and, for the Editors, Cancel. The map shows the wind at 1.75 m (a pedestrian) and at
10 m in a square of 300 m around the warehouse, at the time of the bar: the wake behind each
building, the speed-up at the corners and in the passages.

*Calculate the comfort* takes the hourly wind of ERA5 at the warehouse over the last 10 years (Open-Meteo) and mixes
the same directions with it: how often the wind at each cell passes each speed, with the gusts from the turbulence of
OpenFOAM. The layer *Comfort at 1.75 m* shows the classes of Lawson: blue for sitting, green for standing, yellow for
strolling, orange for walking, red uncomfortable.

Lawson's criteria: above 5 m/s it is unpleasant to stand, above 10 m/s to walk. The *Wind at the door* alarm watches
the mean wind at 1.75 m a few metres south of the warehouse. The heights of OpenStreetMap are often missing (9 m then):
a sketch of the flow, not a study for a permit. It needs the service fem_runner_cfd (`osi4iot service fem_cfd on`)."""


LOADS_SIMULATOR = {
    "speed": {"label": "Wind at 10 m", "units": "m/s", "minValue": 5, "maxValue": 45, "defaultValue": 25, "step": 1},
    "direction": {"label": "From (0 north, 90 east, 270 west)", "units": "°", "minValue": 0, "maxValue": 330,
                  "defaultValue": 270, "step": 30},
    "gust": {"label": "Gust factor", "units": "", "minValue": 1, "maxValue": 2, "defaultValue": 1.5, "step": 0.1},
    "load": {"type": "button", "label": "Load the warehouse"},
}

LOADS_ABOUT = """**The warehouse under the wind of OpenFOAM.** The FEM Runner node of type `cfd_wind` of the slide
**Buildings** takes the warehouse as a box of 20 × 42 × 9 m (its GeoJSON, in place of the buildings of OpenStreetMap
under it) and keeps, with its cases, the pressure coefficient Cp at points about 2 m apart on its walls and roof, for
each of the 12 directions (`cfdLoadBuildings`). *Load the warehouse* sends a box of shells of the same size (concrete
25 cm thick, fixed at the ground) and the wind to a FEM Runner node with *Loads of the wind of OpenFOAM*: it places the
box by the longitude and latitude of its south-west corner, mixes the two directions next to the wind's own, and loads
each element with q · (Cp − 0.2), q = ½ ρ (gust · speed)², the inside of the warehouse at +0.2. The windward wall is
pushed, the others and the roof are pulled, most at the windward edge of the roof; the table gives q, the range of the
pressures and the force of the wind. A Function node does the same with `geo.CfdPressureLoads`.

It needs the cases with pressures: press *Calculate this wind* in **Buildings** once (some 45 minutes the first time).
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
             "variable": "wind_10m", "color": "#ffffff", "opacity": 0.9, "particles": 1500, "speed": 1},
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
             "variable": "wind_1_75m", "color": "#ffffff", "opacity": 0.9, "particles": 2000, "speed": 1},
            {"id": "roofs", "type": "field", "title": "Wind at 10 m", "set": "cfd_wind", "variable": "wind_10m",
             "colormap": "turbo", "opacity": 0.55, "units": "m/s", "hidden": True},
            # the classes of Lawson, 1 sitting to 5 uncomfortable (Calculate the comfort)
            {"id": "comfort", "type": "field", "title": "Comfort at 1.75 m (Lawson: 1 sitting … 5 uncomfortable)",
             "set": "cfd_comfort", "variable": "comfort_1_75m", "colormap": "comfort", "opacity": 0.6, "min": 1,
             "max": 5, "hidden": True},
            {"id": "assets", "type": "assets", "title": "Assets", "scope": "twin", "color": "#e8590c"},
        ],
        "time": {"follow": "live"},
    }


def buildings_slide():
    s = BUILDINGS_SLIDE
    return {"id": s, "title": "The wind around the buildings", "tag": "Buildings", "panels": [
        {"id": f"{s}-map", "type": "map", "title": "Wind around the warehouse (OpenFOAM)", "x": 0, "y": 0, "w": 8,
         "h": 8, "map": buildings_map()},
        # OpenFOAM's log while it runs, the jobs waiting and Cancel for the Editors.
        {"id": f"{s}-logs", "type": "femRunnerLogs", "title": "FEM runner logs", "x": 0, "y": 8, "w": 8, "h": 4},
        {"id": f"{s}-sim", "type": "simulator", "x": 8, "y": 0, "w": 4, "h": 4, "title": "A wind to calculate",
         "format": WIND_SIMULATOR},
        {"id": f"{s}-cfd", "type": "markdown", "title": "The wind at the door", "x": 8, "y": 4, "w": 4, "h": 4,
         "text": f"{{{{dtm2sim.{s}.cfd}}}}"},
        {"id": f"{s}-about", "type": "markdown", "title": "How it is calculated", "x": 8, "y": 8, "w": 4, "h": 4,
         "text": prose(BUILDINGS_ABOUT)},
    ]}


def site_slide():
    s = SITE
    return {"id": s, "title": "The estate: forecast, wind and flood", "tag": "Site", "panels": [
        {"id": f"{s}-sim", "type": "simulator", "x": 0, "y": 0, "w": 3, "h": 7, "title": "Flood scenario",
         "format": SIMULATOR},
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
        {"id": f"{s}-sim", "type": "simulator", "x": 8, "y": 0, "w": 4, "h": 4, "title": "A wind on the warehouse",
         "format": LOADS_SIMULATOR},
        {"id": f"{s}-loads", "type": "markdown", "title": "The loads", "x": 8, "y": 4, "w": 4, "h": 4,
         "text": f"{{{{dtm2sim.{s}.state}}}}\n\n{{{{dtm2sim.{s}.loads}}}}"},
        {"id": f"{s}-about", "type": "markdown", "title": "How it is loaded", "x": 8, "y": 8, "w": 4, "h": 4,
         "text": prose(LOADS_ABOUT)},
    ]}


def main():
    run_nodes()
    config = {
        "format": "osi4iot-viewer-config",
        "version": 1,
        "exportedAt": "2026-12-23T12:00:00.000Z",
        "source": {"description": TITLE},
        "layout": {"version": 2, "time": {"from": "now-6h", "to": "now", "refresh": "1m"}, "simulatorPlaced": True,
                   "slides": [site_slide(), warehouse_slide(), buildings_slide(), loads_slide()]},
    }
    pipeline_text = yaml.dump(pipeline(), allow_unicode=True, sort_keys=False, width=120)
    config_text = json.dumps(config, ensure_ascii=False, indent=2)
    manifest = {
        "format": "osi4iot-viewer-data",
        "version": 3,
        "digitalTwinUid": "",
        "description": TITLE,
        "created": datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc).isoformat().replace("+00:00", "Z"),
        "parts": {"config": "viewer_config.json", "slides": {}, "pipeline": "pipeline.yml"},
    }
    with open(os.path.join(HERE, "pipeline.yml"), "w", encoding="utf-8") as fh:
        fh.write(pipeline_text)
    with open(os.path.join(HERE, "viewer_config.json"), "w", encoding="utf-8") as fh:
        fh.write(config_text + "\n")
    with zipfile.ZipFile(os.path.join(HERE, "viewer_data.zip"), "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("viewer_config.json", config_text)
        z.writestr("pipeline/pipeline.yml", pipeline_text)
        z.writestr("manifest.json", json.dumps(manifest, indent=2))
    print("viewer_config.json, pipeline.yml and viewer_data.zip written")


if __name__ == "__main__":
    main()
