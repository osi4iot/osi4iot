"""Builds the Taxi fleet twin: viewer_config.json, pipeline.yml and viewer_data.zip, from the Function node of nodes/.
It first runs that node with Node.js, if there is one, through a session (Start, ticks, Stop), and stops on what is
wrong.

    python3 build.py

Run it after changing the node or this file. The twin needs, in its group, the subassets "Taxi 01" … "Taxi 06" under
the asset of the twin (README).
"""

import json
import os
import random
import shutil
import string
import subprocess
import zipfile
from datetime import datetime, timezone

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
TITLE = "Taxi fleet"
SLIDE = "fleet"
DEPOT = (-0.3610, 39.4640)


def uid():
    return "".join(random.choice(string.ascii_letters + string.digits) for _ in range(20))


class Literal(str):
    pass


yaml.add_representer(Literal, lambda dumper, data: dumper.represent_scalar("tag:yaml.org,2002:str", data, style="|"))


def node_script(name):
    with open(os.path.join(HERE, "nodes", name), encoding="utf-8") as fh:
        return fh.read()


CHECK = r"""
const fs = require("fs");
const assert = require("assert");
const KV = {};
const Go = () => ({ KvStore: () => ({ GetStringValue: (k) => KV[k] || "", SetValue: (k, v) => { KV[k] = v; },
                                       DeleteEntry: (k) => { delete KV[k]; } }) });
const process_ = new Function("Go", fs.readFileSync(process.argv[1], "utf8") + "\nreturn process;")(Go);
assert.strictEqual(process_({ payload: { timestamp: 1 } }), null, "nothing moves before Start");
let r = process_({ topic: "sim2dtm", payload: { $slide: "fleet", start: 1 } });
assert.strictEqual(r.length, 7, "the panel and one output a taxi");
assert.strictEqual(process_({ payload: { $slide: "other", start: 1 } }), null, "another slide");
KV.taxi_fleet_started = String(Date.now() - 600000);
r = process_({ topic: "inject", payload: {} });
for (const m of r.slice(1)) {
    const p = m.payload;
    assert.ok(/^Taxi 0[1-6]$/.test(p.assetDescription), p.assetDescription);
    assert.ok(Math.abs(p.latitude - 39.47) < 0.05 && Math.abs(p.longitude + 0.39) < 0.1, JSON.stringify(p));
}
process_({ topic: "sim2dtm", payload: { $slide: "fleet", stop: 1 } });
assert.strictEqual(process_({ payload: {} }), null, "nothing moves after Stop");
"""


def run_node():
    node = shutil.which("node")
    if not node:
        print("Node.js not found: the Function node was not run")
        return
    subprocess.run([node, "-e", CHECK, os.path.join(HERE, "nodes", "fleet.js")], check=True)


SYSTEM_PROMPT = """# OSI, the assistant of the taxi fleet

You are OSI, the assistant of the digital twin of a taxi company in Valencia, for its dispatchers. Always answer in the
user's language, briefly.

## What the twin has
- The asset of the twin is the company (its depot). Its taxis are its subassets in the asset graph of the group,
  arranged in folders (by default Electric and Hybrid). They have no digital twin of their own: this one follows
  them.
- The slide fleet: a Map panel with the depot and the taxis where they are, coloured by their folder, with the trail
  of the last hour; a simulator starts and stops the simulated taxis.

## How to answer
- Load the skill asset-graph for any question about which taxis there are, how they are organised or where one
  belongs, and answer with the asset_graph tools. Name a taxi by its uid when you pass it to another tool.
- "Where is Taxi 03?": asset_state__get-asset-state of that taxi gives its geolocation (latitude, longitude, at).
- "Which taxis are stopped?": compare their last positions and times (asset_state__list-asset-states).
- Never invent a position: say when a taxi has none yet, and that the taxis are simulated.
"""


def pipeline():
    def node(name, type_, x, y, settings, wires=None, outputs=1):
        return {"name": name, "nodeUid": uid(), "type": type_, "x": x, "y": y, "numOutputs": outputs, "debug": "off",
                "settings": settings, "wires": [[{"nodeEndUid": u} for u in out] for out in (wires or [])]}

    publish = node("Publish dtm2sim", "Publish", 760, 80, {"publishTo": "Topic reference", "topic": "dtm2sim"},
                   outputs=0)
    positions = node("Positions of the taxis", "AssetState", 760, 220, {
        "action": "Update geolocation of subassets", "setStateMode": "custom_state", "customState": "{}"}, outputs=0)
    fleet = node("Taxis (simulated)", "Function", 520, 160, {"onMessageScript": Literal(node_script("fleet.js"))},
                 wires=[[publish["nodeUid"]]] + [[positions["nodeUid"]]] * 6, outputs=7)
    tick = node("Every 5 s", "Inject", 280, 120, {"repeat": "interval", "every": 5, "injectionType": "Timestamp",
                                                  "json": "{}"}, wires=[[fleet["nodeUid"]]])
    listen_sim = node("Listen sim2dtm (simulator)", "Listen", 280, 200, {"listenTo": "Topic reference",
                                                                       "topic": "sim2dtm"},
                      wires=[[fleet["nodeUid"]]])
    # real taxis: their phones (Mobile geolocation sensors of each subasset) reach the same AssetState node
    listen_fleet = node("Listen the taxis' phones", "Listen", 280, 300, {"listenTo": "Geolocation of subassets",
                                                                       "topic": ""},
                        wires=[[positions["nodeUid"]]])
    # the chat
    publish_llm = node("Publish llm2sim", "Publish", 760, 440, {"publishTo": "Topic reference", "topic": "llm2sim"},
                       outputs=0)
    agent = node("Fleet assistant", "AiAgent", 520, 440, {
        "systemPrompt": Literal(SYSTEM_PROMPT), "llmModel": "eu.anthropic.claude-haiku-5-5", "llmTemperature": 0.2,
        "llmTopK": 40, "llmTopP": 0.95, "mcpServers": ["asset_graph", "asset_state", "sensor_history"],
        "flowTools": [], "skills": ["platform:asset-graph", "platform:answer-format"],
        "imageModel": "eu.anthropic.claude-haiku-5-5"}, wires=[[publish_llm["nodeUid"]]])
    listen_llm = node("Listen sim2llm (chat)", "Listen", 280, 440, {"listenTo": "Topic reference", "topic": "sim2llm"},
                      wires=[[agent["nodeUid"]]])
    return {"nodes": [tick, listen_sim, listen_fleet, fleet, positions, publish, listen_llm, agent, publish_llm]}


SIMULATOR = {
    "start": {"type": "button", "label": "Start the taxis"},
    "stop": {"type": "button", "label": "Stop the taxis"},
}

ABOUT = """**A taxi company and its fleet.** The asset of this twin is the company, at its depot; its six taxis are
subassets under it in the asset graph of the group (Group admin → Asset graph), in the folders Electric and Hybrid.
They have no digital twin of their own: this one follows them.

- **Start the taxis** sets five of them going round the old town, the port and the beach, and to the airport and back;
  the sixth stays parked at the depot. Every 5 s the node *Taxis (simulated)* sends their positions, by the names of
  their subassets, to an Asset state node with *Update geolocation of subassets*, which writes each one into the state
  of its taxi. **Stop the taxis** parks them: nothing moves by itself.
- **The map**: the depot, and the taxis live in the colour of their folder (the legend *Subassets* shows and hides
  them), with the trail of the last hour when the depot keeps the route (Edit asset → State history → *Keep the route
  of this asset and of its subassets*). A taxi that says nothing for 10 minutes is dimmed; a ring marks its base.
- **Real taxis**: give each taxi a Mobile geolocation sensor and open its mobile page on the driver's phone; the node
  *Listen the taxis' phones* (Listen, *Geolocation of subassets*) sends their positions to the same node.
- **Chat**: "which taxis are hybrid?", "where is Taxi 03?": the assistant reads the asset graph (MCP server
  `asset_graph`) and the states of the taxis."""


def map_options():
    return {
        "theme": "light",
        "view": {"center": [-0.395, 39.475], "zoom": 12, "bearing": 0, "pitch": 0},
        "layers": [
            {"id": "depot", "type": "assets", "title": "Depot", "scope": "twin", "color": "#e8590c"},
            {"id": "taxis", "type": "assets", "title": "Taxis", "scope": "subassets", "color": "#2f7cf6",
             "trailHours": 1},
        ],
    }


def fleet_slide():
    s = SLIDE
    return {"id": s, "title": "The fleet", "tag": "Fleet", "panels": [
        {"id": f"{s}-map", "type": "map", "title": "The taxis", "x": 0, "y": 0, "w": 8, "h": 12, "map": map_options()},
        {"id": f"{s}-sim", "type": "simulator", "x": 8, "y": 0, "w": 4, "h": 2, "title": "Simulated taxis",
         "format": SIMULATOR},
        {"id": f"{s}-status", "type": "markdown", "title": "The taxis now", "x": 8, "y": 2, "w": 4, "h": 5,
         "text": f"{{{{dtm2sim.{s}.status}}}}"},
        {"id": f"{s}-about", "type": "markdown", "title": "About this twin", "x": 8, "y": 7, "w": 4, "h": 5,
         "text": ABOUT},
    ]}


def main():
    run_node()
    config = {
        "format": "osi4iot-viewer-config",
        "version": 1,
        "exportedAt": "2026-12-24T12:00:00.000Z",
        "source": {"description": TITLE},
        "layout": {"version": 2, "time": {"from": "now-6h", "to": "now", "refresh": "1m"}, "simulatorPlaced": True,
                   "slides": [fleet_slide()]},
    }
    pipeline_text = yaml.dump(pipeline(), allow_unicode=True, sort_keys=False, width=120)
    config_text = json.dumps(config, ensure_ascii=False, indent=2)
    manifest = {
        "format": "osi4iot-viewer-data",
        "version": 3,
        "digitalTwinUid": "",
        "description": TITLE,
        "created": datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc).isoformat().replace("+00:00", "Z"),
        "parts": {"config": "viewer_config.json", "pipeline": "pipeline.yml"},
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
