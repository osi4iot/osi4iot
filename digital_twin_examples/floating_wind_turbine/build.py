"""Builds the floating wind turbine twin: viewer_config.json, pipeline.yml and viewer_data.zip, from the Function nodes of
nodes/ and the scene of scenes/ (build_scene.py). It first runs those nodes through a session with the platform's go.fem
(runner/, which stops on what is wrong); the 3D model of the slide structure comes from there.

    python3 build.py

Run it after changing a node, the scene or this file. Needs Go, and the pipelines' tokenizers (CGO_LDFLAGS, as for
images/pipelines).
"""

import hashlib
import io
import json
import math
import os
import random
import string
import subprocess
import sys
import tempfile
import zipfile

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from pipeline_tabs import button_actions, names_of, pipeline_file, tab, with_actions  # noqa: E402
PIPELINES = os.path.normpath(os.path.join(HERE, "../../images/pipelines"))
TITLE = "Floating wind turbine"
CREATED = "2026-12-28T12:00:00Z"
PLACE = (-15.3323, 28.0599)  # off the east coast of Gran Canaria; also in nodes/weather.js

random.seed(20261228)


def uid():
    return "".join(random.choice(string.ascii_letters + string.digits) for _ in range(20))


class Literal(str):
    pass


yaml.add_representer(Literal, lambda dumper, data: dumper.represent_scalar("tag:yaml.org,2002:str", data, style="|"))


def read(*path):
    with open(os.path.join(HERE, *path), encoding="utf-8") as fh:
        return fh.read()


def node_script(name, common=True):
    """A Function node: its script, after the model of the platform (nodes/common.js)."""
    moves = read("nodes", "moves.js") if name in ("motion.js", "motion_simulated.js") else ""
    return Literal((read("nodes", "common.js") + "\n" if common else "") + moves + read("nodes", name))


def run_nodes(out):
    env = dict(os.environ, GOFLAGS=os.environ.get("GOFLAGS", "-mod=mod"))
    if not os.path.exists("/usr/local/lib/libtokenizers.a"):
        env.setdefault("CGO_LDFLAGS", "-L" + os.path.join(PIPELINES, "assets", "tokenizers_linux_amd64"))
    subprocess.run(["go", "run", ".", os.path.join(HERE, "nodes"), out], check=True, cwd=os.path.join(HERE, "runner"),
                   env=env, stdout=subprocess.DEVNULL)


def prose(text):
    """The text of a Markdown panel without the line breaks of this file: a paragraph or an item of a list in one line."""
    out = []
    for line in text.split("\n"):
        if out and line.strip() and out[-1].strip() and not line.startswith(("- ", "|", "#")) and not out[-1].startswith("|"):
            out[-1] += " " + line.strip()
        else:
            out.append(line)
    return "\n".join(out)


SYSTEM_PROMPT = """# OSI, the assistant of the floating wind turbine

You are OSI, the assistant of the digital twin of a floating wind turbine off the east coast of Gran Canaria, for its
operators and engineers. Always answer in the user's language, briefly, with units.

## The turbine
- The NREL 5 MW reference turbine (rotor of 126 m, hub at 90 m, rated wind 11.4 m/s, cut-in 3 m/s, cut-out 25 m/s) on the
  OC4 DeepCwind semisubmersible platform (draft 20 m, three columns, three mooring lines).
- Own periods of the platform: surge 107 s, pitch 25 s, heave 17 s. The tower bends at about 0.4 Hz.

## What the twin has
- Sensors with history (sensor_history): sensor_1 the wind (windSpeed m/s, windDirection °, where it comes from), sensor_2
  the waves (waveHeight, significant, m; wavePeriod s; waveDirection °), sensor_3 the turbine (power kW, rotorSpeed rpm,
  bladePitch °, yaw °), sensor_4 the position (drift m, heave m), sensor_5 the motion (lean °, acceleration at the hub
  m/s²), sensor_6 the strain at the foot of the tower (Eps_1 north, Eps_2 east, Eps_3 south, Eps_4 west, µε; steel,
  210 GPa: 100 µε are 21 MPa).
- The state and the alarms of the asset: asset_state. Alarms: lean, hub acceleration, wind, wave height, tower stress, and
  the storm in the forecast.
- The forecast of Open-Meteo on the map of the slide site (geo set forecast: wind_10m, wind_gusts_10m).
- The weather warnings of AEMET for the islands: coloured areas on the map of the slide site, and a line of its table. You have no
  tool to read them: send the user there.
- The slides: turbine (live, with a simulator of the weather), motions (the platform in a sea), structure (the worst moment
  of the tower in half an hour, with finite elements), site (forecast of power, waves and access), watch (alarms, fatigue
  and history), about.

## How to answer
- For the past or the present, read the sensors: never invent a value. For the forecast of the wind, load the skill geo-data
  and use the geo_data tools.
- A boat can come alongside with waves below 1.5 m.
- Unless real devices are connected the readings come from the model of the twin moved by the forecast: say so if asked
  whether they are measured. The model is linear and simplified: do not certify anything.
"""


def pipeline():
    def node(name, type_, x, y, settings, wires=None, outputs=1):
        return {"name": name, "nodeUid": uid(), "type": type_, "x": x, "y": y, "numOutputs": outputs, "debug": "off",
                "settings": settings, "wires": [[{"nodeEndUid": u["nodeUid"]} for u in out] for out in (wires or [])]}

    def alarm(name, x, y, prop, warning, level, hysteresis, delay, units, description):
        return node(name, "Alarm", x, y, {
            "property": prop, "condition": "high", "warning": warning, "alarm": level, "hysteresis": hysteresis,
            "onDelaySeconds": delay, "offDelaySeconds": 60, "units": units, "description": description, "keyPath": "",
            "statusOutput": False, "updateAssetStatus": True, "latched": False})

    def inject(name, y, every, target):
        return node(name, "Inject", 40, y, {"repeat": "interval", "every": every, "injectionType": "Timestamp",
                                            "json": "{}"}, wires=[[target]])

    def publish(topic, x, y):
        return node(f"Publish {topic}", "Publish", x, y, {"publishTo": "Topic reference", "topic": topic}, outputs=0)

    def function(name, x, y, script, wires, common=True):
        return node(name, "Function", x, y, {"onMessageScript": node_script(script, common)}, wires=wires, outputs=len(wires))

    def simulator_of(x, y, targets):
        return node("Listen sim2dtm (simulators)", "Listen", x, y, {"listenTo": "Topic reference", "topic": "sim2dtm"}, wires=[targets])

    # View: the scene, live and with the weather of each one's simulator, and the slide motions
    show = publish("dtm2sim", 1000, 160)
    motion = function("Motion", 300, 60, "motion.js", [[show]])
    simulated = function("Motion of the simulator", 760, 200, "motion_simulated.js", [[show], []])
    again = node("Again and again", "Trigger", 540, 200, {
        "sendMode": "resend_every", "resendInterval": 0.25, "firstMessageType": "first_message", "handleMessagesBy": "all",
        "resetTriggerOption": "msg.payload.reset", "overrideDelay": False}, wires=[[simulated]])
    simulated["wires"][1].append({"nodeEndUid": again["nodeUid"]})
    scenario = function("Scenario", 300, 200, "scenario.js", [[again]])
    seakeeping = function("Waves and motions", 300, 320, "seakeeping.js", [[show]])
    motions_tab = [inject("Four times a second", 60, 0.25, motion), motion, simulator_of(40, 260, [scenario, seakeeping]),
                   scenario, again, simulated, seakeeping, show]
    # the weather and the response of the platform
    to_viewer = publish("dtm2sim", 800, 200)
    storm = alarm("Storm in the forecast", 800, 60, "payload.hsMax", 4, 6, 0.3, 0, "m",
                  "The highest significant wave of the next 48 h (Open-Meteo)")
    weather = function("Weather and response", 300, 60, "weather.js", [[to_viewer], [storm]])
    clock = inject("Every minute", 60, 60, weather)
    # the finite elements, with their button
    structure_out = publish("dtm2sim", 560, 60)
    structure = function("Structure", 300, 60, "structure.js", [[structure_out]])
    structure_tab = [*button_actions(node, STRUCTURE_FORMAT, structure, 40, 60, STRUCTURE_ACTIONS), structure, structure_out]
    # the devices: virtual until there are real ones
    devices = [publish(f"dev2pdb_{i}", 560, 480 + 60 * i) for i in (1, 2, 3, 4)]
    virtual = function("Virtual sensors", 300, 620, "virtual_sensors.js", [[d] for d in devices])
    ten = inject("Every 10 s", 620, 10, virtual)
    # the readings: to the database, to the alarms and to the fatigue
    database = node("Readings to the database", "IoTDb", 560, 800, {"paramOptions": "query_from_payload",
                                                                    "queryMode": "query_from_payload"}, wires=[[]])
    alarms = [
        alarm("Lean of the platform", 560, 860, "payload.lean", 6, 9, 0.5, 20, "°", "The lean of the tower: the thrust at the rated wind gives 3.8°"),
        alarm("Acceleration at the hub", 560, 920, "payload.acceleration", 1.5, 2.5, 0.2, 0, "m/s²", "What the drive train and the bearings feel"),
        alarm("Wind at the hub", 560, 980, "payload.windSpeed", 20, 25, 1, 30, "m/s", "The turbine stops above 25 m/s"),
        alarm("Height of the waves", 560, 1040, "payload.waveHeight", 4, 6, 0.2, 60, "m", "Significant wave height"),
        alarm("Stress at the foot of the tower", 560, 1100, "payload.towerStress", 180, 260, 10, 0, "MPa", "The greatest of the four gauges; the steel yields at 355 MPa"),
    ]
    fatigue_out = publish("dtm2sim", 1040, 1160)
    fatigue = function("Fatigue", 800, 1160, "fatigue.js", [[fatigue_out]])
    rainflow = node("Cycles of stress", "Rainflow", 560, 1160, {
        "field": "payload.stress", "scale": 1, "gate": 1, "binWidth": 5, "units": "MPa", "keyPath": "", "curveSource": "dnv",
        "dnvCategory": "D", "dnvEnvironment": "air", "scf": 1, "thickness": 27, "tRef": 25, "cutoff": 0, "dff": 1,
        "summaryEveryMinutes": 10, "designLifeYears": 20, "timePath": ""}, wires=[[fatigue]])
    # each alarm and the fatigue are in their own tab: a link takes them their readings
    links_out, links_in = [], []
    for i, target in enumerate([*alarms, rainflow]):
        link = {"linkName": target["name"]}
        links_out.append(node(f"To {target['name']}", "LinkOut", 560, 860 + 60 * i, link, outputs=0))
        links_in.append(node(target["name"], "LinkIn", 300, target["y"], link, wires=[[target]]))
    readings = function("Readings", 300, 860, "readings.js", [[database], *[[link] for link in links_out]])
    listen_devices = node("Listen the devices", "Listen", 40, 860, {"listenTo": "Topic reference", "topic": "all_dev2pdb"},
                          wires=[[readings]])
    # the wind of the map
    forecast = node("Forecast for the map (Open-Meteo)", "Weather", 40, 1260, {
        "source": "open-meteo", "area": "esp", "model": "best_match", "variables": ["wind_10m", "wind_gusts_10m"],
        "center": "point", "lon": PLACE[0], "lat": PLACE[1], "radiusKm": 60, "cells": 11, "hours": 48, "pastHours": 0,
        "everyMinutes": 60, "slide": "site", "set": "forecast"}, wires=[[]])
    # the warnings of AEMET, with the key of the account
    warnings = function("Warnings", 300, 1200, "warnings.js", [[to_viewer]])
    aemet = node("Warnings of AEMET", "Weather", 40, 1200, {
        "source": "aemet-warnings", "area": "65", "model": "best_match", "variables": ["wind_10m"],  # 65: the Canary Islands
        "center": "point", "lon": PLACE[0], "lat": PLACE[1], "radiusKm": 60, "cells": 11, "hours": 48, "pastHours": 0,
        "everyMinutes": 30, "slide": "", "set": "warnings"}, wires=[[warnings]])
    # the chat
    to_chat = publish("llm2sim", 560, 1340)
    agent = node("Turbine assistant", "AiAgent", 300, 1340, {
        "systemPrompt": Literal(SYSTEM_PROMPT), "llmModel": "eu.anthropic.claude-haiku-5-5", "llmTemperature": 0.2,
        "llmTopK": 40, "llmTopP": 0.95,
        "mcpServers": ["sensor_history", "asset_state", "geo_data", "current_date", "calculate_expression1"], "flowTools": [],
        "skills": ["platform:geo-data", "platform:viewer-ui-options", "platform:answer-format"],
        "imageModel": "eu.anthropic.claude-haiku-5-5"}, wires=[[to_chat]])
    listen_chat = node("Listen sim2llm (chat)", "Listen", 40, 1340, {"listenTo": "Topic reference", "topic": "sim2llm"},
                       wires=[[agent]])
    return pipeline_file([
        tab(uid(), "Motions", "View", motions_tab),
        tab(uid(), "Weather", "Operate", [clock, weather, storm, to_viewer, forecast, aemet, warnings]),
        tab(uid(), "Structure", "Operate", structure_tab),
        tab(uid(), "Acquisition", "Operate", [ten, virtual, *devices, listen_devices, readings, database, *links_out]),
        tab(uid(), "Fatigue and alarms", "Operate", [*links_in, *alarms, rainflow, fatigue, fatigue_out]),
        tab(uid(), "Assistant", "Operate", [listen_chat, agent, to_chat]),
    ])


# ----- the picture of the slide motions, in metres: x along the wind, the still water at y = 0 -----
def side_view():
    """The platform seen from the side, 3.5 px a metre; its reference point at (450, 560)."""
    s, x0, y0 = 3.5, 450, 560
    px = lambda x: round(x0 + s * x, 1)
    py = lambda z: round(y0 - s * z, 1)
    def rect(x, z0, z1, d, fill):
        return f'<rect x="{px(x - d / 2)}" y="{py(z1)}" width="{round(s * d, 1)}" height="{round(s * (z1 - z0), 1)}" fill="{fill}"/>'
    def line(a, b, w, stroke="#d9a900"):
        return f'<line x1="{px(a[0])}" y1="{py(a[1])}" x2="{px(b[0])}" y2="{py(b[1])}" stroke="{stroke}" stroke-width="{w}"/>'
    wave = " ".join(f"{'M' if i == 0 else 'L'}{-100 + 10 * i} {round(y0 + 1.2 * math.sin(i / 2.2), 1)}" for i in range(111))
    platform = [
        # pontoons and braces behind the columns
        line((-28.87, 10), (14.43, 10), 5.6), line((-28.87, -17), (14.43, -17), 5.6), line((-22.9, 9.1), (0, -16.2), 5.6),
        line((0, -16.2), (11.4, 9.1), 5.6),
        rect(-28.87, -14, 12, 12, "#f5c400"), rect(-28.87, -20, -14, 24, "#e0b000"),
        rect(14.43, -14, 12, 12, "#f5c400"), rect(14.43, -20, -14, 24, "#e0b000"),
        rect(0, -20, 10, 6.5, "#ffd21f"),
        f'<path d="M{px(-3.25)} {py(10)}L{px(-1.94)} {py(87.6)}L{px(1.94)} {py(87.6)}L{px(3.25)} {py(10)}Z" fill="#ffd21f"/>',
        # the nacelle, and the rotor seen from its side, against the wind
        f'<rect x="{px(-3.5)}" y="{py(92.2)}" width="{round(s * 14, 1)}" height="{round(s * 4.6, 1)}" rx="5" fill="#e9edf2"/>',
        f'<path d="M{px(-5)} {py(90)}L{px(-5.9)} {py(153)}L{px(-4.6)} {py(153)}L{px(-3.2)} {py(90)}L{px(-4.6)} {py(27)}L{px(-5.9)} {py(27)}Z" fill="#ffffff" stroke="#b8c0ca" stroke-width="1"/>',
        f'<circle cx="{px(-4.4)}" cy="{py(90)}" r="7" fill="#d7dde5"/>',
    ]
    chains = [f'<path d="M{px(-41)} {py(-14)}Q{px(-70)} {py(-36)} -40 662" fill="none" stroke="#3d4653" stroke-width="2.5"/>',
              f'<path d="M{px(26)} {py(-14)}Q{px(70)} {py(-36)} 940 662" fill="none" stroke="#3d4653" stroke-width="2.5"/>']
    arrows = "".join(f'<path d="M40 {y}h70m-12 -7l12 7l-12 7" fill="none" stroke="#5b8def" stroke-width="3"/>' for y in (120, 200, 280))
    label = lambda element, y, name: (f'<text x="700" y="{y}" fill="#51606f">{name}</text>'
                                      f'<text id="{element}" x="880" y="{y}" text-anchor="end" font-weight="700" fill="#1c2733">–</text>')
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 660" width="900" height="660" font-family="sans-serif" font-size="20">'
            '<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#cfe3f7"/>'
            '<stop offset="1" stop-color="#f4f9ff"/></linearGradient></defs>'
            '<rect width="900" height="660" fill="url(#sky)"/>' + arrows +
            f'<line x1="450" y1="20" x2="450" y2="560" stroke="#8794a3" stroke-width="1" stroke-dasharray="6 6"/>'
            '<g id="platform">' + "".join(chains + platform) + "</g>"
            f'<g id="water"><path d="{wave}L1000 760L-100 760Z" fill="#1b6f9c" fill-opacity="0.55"/>'
            f'<path d="{wave}" fill="none" stroke="#0e4c6e" stroke-width="2"/></g>'
            '<rect x="685" y="22" width="205" height="118" rx="8" fill="#ffffff" fill-opacity="0.85"/>' +
            label("lean", 50, "Lean") + label("drift", 76, "Drift") + label("heave", 102, "Heave") + label("eta", 128, "Water") + "</svg>\n")


def simulator(**changes):
    ranges = {
        "windSpeed": {"label": "Wind at the hub", "units": "m/s", "minValue": 0, "maxValue": 35, "defaultValue": 11.4, "step": 0.2},
        "windDirection": {"label": "Wind from (0 north, 90 east)", "units": "°", "minValue": 0, "maxValue": 350, "defaultValue": 20, "step": 10},
        "waveHeight": {"label": "Significant wave height", "units": "m", "minValue": 0, "maxValue": 12, "defaultValue": 3, "step": 0.25},
        "wavePeriod": {"label": "Peak period of the waves", "units": "s", "minValue": 4, "maxValue": 20, "defaultValue": 10, "step": 0.5},
        "waveDirection": {"label": "Waves from", "units": "°", "minValue": 0, "maxValue": 350, "defaultValue": 10, "step": 10},
    }
    return {name: ranges[name] if spec is True else spec for name, spec in changes.items()}


def series(y, name, color, x="motions.play.t", style="line"):
    return {"source": "dtm2sim", "x": x, "y": y, "name": name, "style": style, "color": color}


def data_chart(id_, title, x, y, w, h, series_, x_label, y_label, **options):
    return {"id": id_, "type": "dataChart", "title": title, "x": x, "y": y, "w": w, "h": h,
            "data": {"kind": "xy", "series": series_, "xLabel": x_label, "yLabel": y_label, "legend": len(series_) > 1, "rescale": True, **options}}


def time_chart(id_, title, x, y, w, h, fields, **panel):
    colors = ["#3274d9", "#e8590c", "#37872d", "#8f3bb8"]
    return {"id": id_, "type": "chart", "title": title, "x": x, "y": y, "w": w, "h": h, "viz": "timeseries",
            "series": [{"sensor": s, "field": f, "agg": "last" if s.startswith("@") else "mean", "alias": name, "color": colors[i],
                        **({"axis": axis} if axis else {})} for i, (s, f, name, axis) in enumerate(fields)],
            "options": {"legend": {"showLegend": len(fields) > 1}},
            "fieldConfig": {"defaults": {"custom": {"lineWidth": 1, "showPoints": "never"}, "decimals": 2}}, **panel}


def text(id_, title, x, y, w, h, content):
    return {"id": id_, "type": "markdown", "title": title, "x": x, "y": y, "w": w, "h": h, "text": content}


def turbine_slide():
    return {"id": "turbine", "title": "The turbine, live", "tag": "Turbine", "panels": [
        {"id": "turbine-3d", "type": "model", "title": "Floating wind turbine", "x": 0, "y": 0, "w": 8, "h": 12},
        text("turbine-now", "Now", 8, 0, 4, 5, "{{dtm2sim.turbine.table}}\n\n{{dtm2sim.turbine.simulated}}"),
        {"id": "turbine-sim", "type": "simulator", "title": "Another weather", "x": 8, "y": 5, "w": 4, "h": 4,
         "format": simulator(windSpeed=True, windDirection=True, waveHeight=True, wavePeriod=True, waveDirection=True)},
        time_chart("turbine-lean", "Lean (°) and heave (m), live", 8, 9, 4, 3,
                   [("@live:dtm2sim", "lean", "Lean", None), ("@live:dtm2sim", "heave", "Heave", "right")], interval="raw", liveWindow=120),
    ]}


def motions_slide():
    bind = lambda element, path, action, **more: {"element": element, "topicRef": "dtm2sim", "path": f"motions.play.{path}",
                                                  "timePath": "motions.play.t", "action": action, **more}
    scale = lambda k: {"inMin": -100, "inMax": 100, "outMin": -100 * k, "outMax": 100 * k}
    bindings = [
        bind("platform", "lean", "rotate", cx=450, cy=560, **scale(1)),
        bind("platform", "drift", "translateX", **scale(3.5)), bind("platform", "heave", "translateY", **scale(-3.5)),
        bind("water", "eta", "translateY", **scale(-3.5)),
        bind("lean", "lean", "text", decimals=1, suffix="°"), bind("drift", "drift", "text", decimals=1, suffix=" m"),
        bind("heave", "heave", "text", decimals=2, suffix=" m"), bind("eta", "eta", "text", decimals=1, suffix=" m"),
    ]
    rao = "motions.rao.T"
    return {"id": "motions", "title": "The platform in a sea", "tag": "Motions", "panels": [
        {"id": "motions-view", "type": "picture", "title": "Two minutes at sea (press play)", "x": 0, "y": 0, "w": 6, "h": 8,
         "file": "side_view.svg", "fit": "contain", "bindings": bindings},
        {"id": "motions-sim", "type": "simulator", "title": "The sea", "x": 6, "y": 0, "w": 3, "h": 4,
         "format": simulator(windSpeed=True, waveHeight=True, wavePeriod=True)},
        text("motions-text", "In a storm of 3 h", 9, 0, 3, 4, "{{dtm2sim.motions.text}}"),
        data_chart("motions-rao", "Response to a wave of 1 m, by its period", 6, 4, 6, 4, [
            series("motions.rao.surge", "Surge (m)", "#3274d9", rao), series("motions.rao.heave", "Heave (m)", "#37872d", rao),
            series("motions.rao.pitch", "Pitch (°)", "#e8590c", rao), series("motions.rao.sea", "This sea (its energy)", "#9fb3c8", rao, "area"),
        ], "Period of the wave (s)", "per metre of wave", xMin=4, xMax=28),
        data_chart("motions-lean", "Lean", 0, 8, 4, 4, [series("motions.play.lean", "Lean", "#e8590c")], "t (s)", "°"),
        data_chart("motions-heave", "Heave and water", 4, 8, 4, 4, [
            series("motions.play.eta", "Water", "#9fb3c8"), series("motions.play.heave", "Heave", "#37872d")], "t (s)", "m"),
        data_chart("motions-drift", "Drift", 8, 8, 4, 4, [series("motions.play.drift", "Drift", "#3274d9")], "t (s)", "m"),
    ]}


STRUCTURE_FORMAT = simulator(windSpeed=True, waveHeight=True, wavePeriod=True, direction={
    "label": "Wind and waves from", "units": "°", "minValue": 0, "maxValue": 350, "defaultValue": 0, "step": 10},
    calculate={"type": "button", "label": "Calculate"})
STRUCTURE_ACTIONS = {"calculate": (
    "calculate_structure", "Calculate the structure at its worst moment. The worst moment of the tower in half an hour of the wind and the "
    "waves given, in a finite element model of the tower and the platform: forces, stresses and frequency; its results are saved in "
    "the slide.", {"effects": ["changes"], "estimatedTime": "some seconds"})}


def structure_slide():
    return {"id": "structure", "title": "The structure at its worst moment", "tag": "Structure", "panels": [
        {"id": "structure-3d", "type": "model", "title": "Tower and platform (finite elements)", "x": 0, "y": 0, "w": 8, "h": 12,
         "modelFromPipeline": True},
        {"id": "structure-sim", "type": "simulator", "title": "The weather", "x": 8, "y": 0, "w": 4, "h": 5,
         "format": with_actions(STRUCTURE_FORMAT, **names_of(STRUCTURE_ACTIONS))},
        text("structure-text", "The structure", 8, 5, 4, 7, "{{dtm2sim.structure.text}}"),
    ]}


def footprint():
    """The columns and the mooring lines on the map: to the north, the south-east and the south-west, 837.6 m."""
    phi = math.radians(PLACE[1])
    lon = lambda e: round(PLACE[0] + e / (111412.84 * math.cos(phi)), 6)
    lat = lambda n: round(PLACE[1] + n / 110800, 6)
    lines = [{"type": "Feature", "properties": {"name": f"Mooring line {k + 1}"}, "geometry": {"type": "LineString", "coordinates": [
        [lon(r * math.sin(a)), lat(r * math.cos(a))] for r in (40.868, 837.6)]}} for k, a in enumerate(math.radians(120 * i) for i in range(3))]
    return {"type": "FeatureCollection", "features": lines}


def site_slide():
    return {"id": "site", "title": "The site: the next two days", "tag": "Site", "panels": [
        {"id": "site-map", "type": "map", "title": "Off the east coast of Gran Canaria", "x": 0, "y": 0, "w": 7, "h": 12, "map": {
            "basemap": "gran_canaria",  # map.txt
            "theme": "dark", "view": {"center": list(PLACE), "zoom": 9.5, "bearing": 0, "pitch": 0},
            "layers": [
                {"id": "gusts", "type": "field", "title": "Gusts at 10 m", "set": "forecast", "variable": "wind_gusts_10m",
                 "colormap": "turbo", "opacity": 0.35, "units": "m/s"},
                {"id": "wind", "type": "vectors", "title": "Wind at 10 m", "set": "forecast", "variable": "wind_10m",
                 "color": "#ffffff", "colormap": "turbo", "opacity": 0.9, "particles": 1500, "speed": 1},
                {"id": "warnings", "type": "geojson", "title": "Warnings of AEMET", "topicRef": "dtm2sim", "path": "site.warnings",
                 "color": "#f5c400", "opacity": 0.3, "label": "label"},
                {"id": "mooring", "type": "geojson", "title": "Mooring lines", "geojson": json.dumps(footprint()),
                 "color": "#e8590c", "opacity": 0.9, "label": "name"},
                {"id": "assets", "type": "assets", "title": "Assets", "scope": "twin", "color": "#e8590c"},
            ], "time": {"follow": "live"}}},
        text("site-text", "Energy and access", 7, 0, 5, 4, "{{dtm2sim.site.text}}"),
        data_chart("site-power", "Power", 7, 4, 5, 4, [series("site.power", "Power", "#37872d", "site.h", "area")], "hours from now", "MW",
                   yMin=0, yMax=5.5),
        data_chart("site-waves", "Waves", 7, 8, 5, 4, [series("site.hs", "Significant height", "#3274d9", "site.h"),
                                                       series("site.limit", "Access by boat", "#e02f44", "site.h")], "hours from now", "m"),
    ]}


def watch_slide():
    return {"id": "watch", "title": "Watch", "tag": "Watch", "panels": [
        {"id": "watch-alarms", "type": "alarms", "title": "Alarms", "x": 0, "y": 0, "w": 5, "h": 6},
        text("watch-fatigue", "Fatigue of the tower", 5, 0, 4, 6, "{{dtm2sim.fatigue.text}}"),
        data_chart("watch-cycles", "Cycles of today", 9, 0, 3, 6, [series("fatigue.cycles", "Cycles", "#8f3bb8", "fatigue.range", "bar")],
                   "Range (MPa)", "cycles", yLog=False),
        time_chart("watch-power", "Wind (m/s) and power (kW)", 0, 6, 4, 6,
                   [("sensor_1", "windSpeed", "Wind", None), ("sensor_3", "power", "Power", "right")]),
        time_chart("watch-motion", "Lean (°) and waves (m)", 4, 6, 4, 6,
                   [("sensor_5", "lean", "Lean", None), ("sensor_2", "waveHeight", "Waves", "right")]),
        time_chart("watch-strain", "Strain at the foot of the tower (µε)", 8, 6, 4, 6,
                   [("sensor_6", f"Eps_{i + 1}", name, None) for i, name in enumerate(("North", "East", "South", "West"))]),
    ]}


ABOUT = """**The OC4 DeepCwind semisubmersible with the NREL 5 MW turbine**, two reference designs for research, placed off
the east coast of Gran Canaria. The geometry, masses, hydrostatics and moorings are those of NREL/TP-5000-60601 (Robertson et
al., 2014).

| | |
|---|---|
| Rotor and hub | 126 m, at 90 m |
| Rated power | 5 MW from 11.4 m/s |
| Platform | 13 473 t with its ballast, draft 20 m |
| Columns | 12 m (24 m at their base), at 28.87 m from the axis |
| Displaced water | 13 917 m³ |
| Moorings | 3 catenary lines of 835.5 m |

**Where the data come from.** Every half hour the pipeline asks Open-Meteo for the wind and the waves here. The twin
calculates how the platform answers them, moves the scene and writes what its sensors would read every 10 s (*Virtual sensors*).
With real devices, disconnect that node from the topic of each one and let them publish the same fields: with a station and a
buoy (`dev2pdb_1`) the twin moves with what they measure.

**The warnings.** Every half hour it also asks AEMET for its weather warnings in the Canary Islands, which the map of *The site*
draws with the colour of their level. It needs the key of AEMET of the account (Account admin → Providers).

**The simulators.** *Another weather*, in the first slide, moves the scene with that weather while its switch is on.
*Calculate*, in the structure, is the only finite element analysis and runs only with its button."""

METHOD = """**Motion.** Three motions (surge, heave, pitch) in the plane of the waves and in that of the wind, added up. The mass of
the water that moves along is that of the report at infinite frequency; the waves pull by Morison and Froude-Krylov on each
column; the drag is made linear for each sea. It gives the own periods published for this platform: about 107 s in surge, 17 s
in heave and 25 s in pitch. The sea is a JONSWAP spectrum of 40 waves, and the wind one of Kaimal with 10 % of turbulence.

**Structure.** The worst moment of the tower in half an hour of that motion is taken to a model of bars (FRAME3D, go.fem) of
the tower, the columns, the pontoons and the braces, with the thrust, the weight, the inertia and the push of the water in
balance.

**Fatigue.** The cycles of the south gauge are counted (rainflow) and compared with the curve D of DNV-RP-C203.

**What it is not.** A model to see and to understand, not to certify:
- The thrust is an approximation of the curve of the turbine, steady: no controller, no bending of the blades or of the tower
  in the live motion.
- The columns are taken as slender: below 6 s of period the waves see them too large.
- The moorings are linear; the drift with much wind is really somewhat smaller.
- The design is for 200 m of water: check the depth here.
- Open-Meteo does not give the peak period at this place: it is taken as 1.2 times the mean one.
- The report says that pontoons of these walls are too slender at full scale: a real one would have them larger, and
  stiffeners in the columns, which are not checked."""


def about_slide():
    return {"id": "about", "title": "About this twin", "tag": "About", "panels": [
        text("about-text", "The turbine and its data", 0, 0, 6, 12, prose(ABOUT)),
        text("about-method", "How it is calculated", 6, 0, 6, 12, prose(METHOD)),
    ]}


ICON = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
        '<path fill="#e2a900" d="M247 190h18l9 190h-36z"/>'
        '<path fill="#f0b90b" d="M128 340h52v84h-52zM332 340h52v84h-52zM180 356h152v14H180z"/>'
        '<g fill="#5b7894"><path d="M249 160 236 40q3-22 20-26 12 12 10 34l-3 112z"/>'
        '<path d="M249 160 236 40q3-22 20-26 12 12 10 34l-3 112z" transform="rotate(120 256 176)"/>'
        '<path d="M249 160 236 40q3-22 20-26 12 12 10 34l-3 112z" transform="rotate(240 256 176)"/></g>'
        '<circle cx="256" cy="176" r="19" fill="#34495e"/>'
        '<path fill="#2f86c1" d="M24 404q29-26 58 0t58 0 58 0 58 0 58 0 58 0 58 0 58 0v74q0 14-14 14H38q-14 0-14-14z"/></svg>\n')


def write(name, content):
    os.makedirs(os.path.dirname(os.path.join(HERE, name)), exist_ok=True)
    with open(os.path.join(HERE, name), "w", encoding="utf-8") as fh:
        fh.write(content)


def main():
    write("pictures/side_view.svg", side_view())
    write("floating_wind_turbine.svg", ICON)
    with tempfile.TemporaryDirectory() as out:
        run_nodes(out)
        with open(os.path.join(out, "model.glb"), "rb") as fh:
            fem = fh.read()
        with open(os.path.join(out, "results.json"), "rb") as fh:
            results = fh.read()
    with open(os.path.join(HERE, "scenes", "turbine.glb"), "rb") as fh:
        scene = fh.read()
    config = {
        "format": "osi4iot-viewer-config", "version": 1, "exportedAt": CREATED.replace("Z", ".000Z"), "source": {"description": TITLE},
        "layout": {"version": 2, "time": {"from": "now-6h", "to": "now", "refresh": "30s"}, "simulatorPlaced": True, "slides": [
            turbine_slide(), motions_slide(), structure_slide(), site_slide(), watch_slide(), about_slide()]},
    }
    config_text = json.dumps(config, ensure_ascii=False, indent=2)
    pipeline_text = yaml.dump(pipeline(), allow_unicode=True, sort_keys=False, width=120)
    write("viewer_config.json", config_text + "\n")
    write("pipeline.yml", pipeline_text)

    stamp = (2026, 12, 28, 12, 0, 0)

    def add(z, name, data, stored=False):
        info = zipfile.ZipInfo(name, stamp)
        z.writestr(info, data, zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED)

    # the configuration goes in a zip of its own, with the pictures of the panels
    config_zip = io.BytesIO()
    with zipfile.ZipFile(config_zip, "w") as z:
        add(z, "viewer_config.json", config_text)
        add(z, "viewerImages/side_view.svg", side_view())
    scene_name = "turbine_" + hashlib.sha256(scene).hexdigest()[:16] + ".glb"
    fem_name = "fem_" + hashlib.sha256(fem + results).hexdigest()[:16]
    manifest = {
        "format": "osi4iot-viewer-data", "version": 3, "digitalTwinUid": "", "description": TITLE, "created": CREATED,
        "parts": {"config": "viewer_config.zip", "pipeline": "pipeline.yml", "slides": {
            "turbine": {"model": scene_name},
            "structure": {"femModels": {"fem": {"model": f"{fem_name}.glb", "fem": [f"{fem_name}.json"]}}}}},
    }
    with zipfile.ZipFile(os.path.join(HERE, "viewer_data.zip"), "w") as z:
        add(z, "viewer_config.zip", config_zip.getvalue(), stored=True)
        add(z, f"slides/turbine/models/{scene_name}", scene)
        add(z, f"slides/structure/femModels/fem/model/{fem_name}.glb", fem)
        add(z, f"slides/structure/femModels/fem/fem/{fem_name}.json", results)
        add(z, "pipeline/pipeline.yml", pipeline_text)
        add(z, "manifest.json", json.dumps(manifest, indent=2))
    print("viewer_config.json, pipeline.yml and viewer_data.zip written:", os.path.getsize(os.path.join(HERE, "viewer_data.zip")), "bytes")


if __name__ == "__main__":
    main()
