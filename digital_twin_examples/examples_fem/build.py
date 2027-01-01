"""Builds the digital twin Examples_FEM: viewer_config.json, pipeline.yml and viewer_data.zip.

    python3 build.py              # everything
    python3 build.py beam cable   # run only those examples (to try them); writes nothing
    python3 build.py --check beam # also at the ends of their simulators (the whole build always does)

Each example is examples/NN_<slide>.js: a header (YAML between /*--- and ---*/: title, category, simulator, about,
charts, scene) and the code of its Function node, which prelude.js completes. runner/ runs every node with the platform's
go.fem at the simulator's defaults: its 3D model (saved in the slide), the model as JSON (its text panel) and its results
against their targets. The build stops if a target is missed, if a node takes more than 3.5 s (the platform stops a
function at 5 s) or if its live 3D update does not fit in a message (700 kB).
"""
import hashlib
import json
import math
import os
import random
import re
import shutil
import string
import subprocess
import sys
import tempfile
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import yaml

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from pipeline_tabs import action_settings, pipeline_file, tab, used, with_actions  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
PIPELINES = os.path.abspath(os.path.join(HERE, "..", "..", "images", "pipelines"))
TITLE = "Examples FEM"
# A Function node has 10 s on the platform, whose server solved about 1.6 times slower than the PC where the twin is
# built: an example (each slider at its ends too) must take at most this here. The live update is sent at each move.
MAX_MS, MAX_UPDATE = 6000, 700 * 1024
# the node of a View tab solves nothing: it answers in a moment, with the few results that it keeps
MAX_VIEW_MS, MAX_VIEW_SCRIPT = 300, 400 * 1024
# the functions of go.fem that a View tab may call
VIEW_FEM = json.load(open(os.path.join(HERE, "..", "..", "docs", "pipeline_node_classes.json")))["functions"]["fem"]
random.seed(20261211)


def uid(n=20):
    return "".join(random.choice(string.ascii_letters + string.digits) for _ in range(n))


class Literal(str):
    pass


yaml.add_representer(Literal, lambda d, s: d.represent_scalar("tag:yaml.org,2002:str", s, style="|"))


# ---------------------------------------------------------------------------------------------------------------
# The examples


LIVE_MARK = "const LIVE = null; // the analyses of the live sliders: build.py writes them here"  # runner/main.go has it too
PRECOMPUTED_MARK = "const PRECOMPUTED = null; // the results of a precomputed example: build.py writes them here"  # runner/main.go has it too


def read_examples():
    out = []
    prelude, live_js, view_js, precomputed_js, view_of_js, build_js, table_js = (
        open(f, encoding="utf-8").read().strip() for f in (
            "prelude.js", "live.js", "prelude_view.js", "prelude_precomputed.js", "prelude_view_of.js", "build_live.js", "table.js"))
    for name in sorted(os.listdir("examples")):
        if not name.endswith(".js"):
            continue
        text = open(os.path.join("examples", name), encoding="utf-8").read()
        m = re.match(r"\s*/\*---\n(.*?)\n---\*/\n(.*)", text, re.S)
        if not m:
            sys.exit(f"{name}: no header")
        meta = yaml.safe_load(m.group(1))
        slide = re.sub(r"^\d+_", "", name[:-3])
        meta["id"] = slide
        for s in [s for c in meta.get("charts") or [] for s in c["series"]]:  # what admin_api takes: it refuses the whole layout
            if s.get("style", "line") not in ("line", "scatter", "bar", "area") or len(s["name"]) > 40:
                sys.exit(f"{name}: the series {s['name']} has an unknown style or a name of more than 40 characters")
        meta["file"] = name
        code = m.group(2).strip()
        sliders_of(meta)
        spec = meta["liveSpec"]
        states = spec["sliders"] if spec and spec["mode"] == "loads" else None
        shared = live_js + "\n\n" if states else (
            "// the 3D model has no states: no slider of this example is answered in a View tab by adding up loads\n"
            "function withStates(p, fem, sliders) {\n    return example(p, fem);\n}\n\n")
        own = (f"const STATES = {json.dumps(states, ensure_ascii=False)}; // the sliders whose loads are states of the 3D model\n"
               f"const BUTTONS = {json.dumps(meta['buttons'])}; // the other buttons of the slide, by their action")
        meta["script"] = f'const SLIDE = "{slide}";\n{own}\n\n{code}\n\n{shared}{prelude}\n\n{table_js}\n'
        # the node of the View tab: only what it uses, as nothing that solves may be in it
        view = ((LIVE_MARK, f"{live_js}\n\n{view_js}") if spec else (PRECOMPUTED_MARK, precomputed_js) if meta.get("precomputed")
                else ("", view_of_js) if "function viewOf(" in code else None)
        if view:
            meta["viewScript"] = used(f'const SLIDE = "{slide}";\n{view[0]}\n\n{code}\n\n{view[1]}\n\n{table_js}\n')
        if spec:
            meta["buildScript"] = f'const SLIDE = "{slide}";\n\n{code}\n\n{live_js}\n\n{build_js}\n\n{table_js}\n'
        out.append(meta)
    return out


def action_name(key, slide):
    return f"{key}_{slide}"


def sliders_of(meta):
    """What each slider does, from the header: `live` names those that a View tab answers, without solving anything,
        load   the load of a linear structure: its results are added up
        speed  a load with its square (a speed of rotation)
        ends   the response is linear in it: analysed at its two ends
        all    analysed at each position of the slider
    The others change the structure, the mesh or the analysis: they go with the button Calculate, an action of an Operate
    tab. liveSpec is what build_live.js takes; calculate, whether the slide has that button; buttons, its other ones."""
    sim, live = meta.get("simulator") or {}, meta.get("live") or {}
    for key in live:
        assert key in sim and "options" not in sim[key] and not sim[key].get("button"), f"{meta['id']}: live {key}"
    meta["buttons"] = {action_name(k, meta["id"]): k for k, s in sim.items() if s.get("button")}
    others = [k for k, s in sim.items() if k not in live and not s.get("button")]
    meta["calculate"] = not meta.get("precomputed") and (not live or bool(others))
    meta["liveSpec"] = None
    if not live:
        return
    loads = [how in ("load", "speed") for how in live.values()]
    assert all(loads) or not any(loads), f"{meta['id']}: loads and grids together"
    sliders = []
    for key, how in live.items():
        s = sim[key]
        item = {"name": key, "label": s["label"], "units": s.get("units", "")}
        if how in ("load", "speed"):
            item["ref"] = s["max"] if abs(s["max"]) >= abs(s["min"]) else s["min"]
            if how == "speed":
                item["power"] = 2
        elif how == "ends":
            item["grid"] = [s["min"], s["max"]]
        else:
            assert how == "all", f"{meta['id']}: live {key}: {how}"
            item["grid"] = positions(s)
        sliders.append(item)
    fmt = simulator_format(sim)
    meta["liveSpec"] = {"mode": "loads" if all(loads) else "grid", "sliders": sliders, "first": meta.get("liveFirst", ""),
                        "others": [{"name": k, "label": sim[k]["label"], "value": fmt[k]["defaultValue"]} for k in others]}


def positions(s):
    """The values of a slider."""
    n = round((s["max"] - s["min"]) / s["step"])
    return [round(s["min"] + i * s["step"], 10) for i in range(n)] + [s["max"]]


def live_checks(meta):
    """Where the live sliders are compared with a direct analysis: four places among those analysed, their ends and all at
    their largest."""
    sim, base = meta["simulator"], defaults(meta)
    keys = [s["name"] for s in meta["liveSpec"]["sliders"]]
    rnd = random.Random(meta["id"])
    out = [{**base, **{k: rnd.choice(positions(sim[k])) for k in keys}} for _ in range(4)]
    out += [{**base, k: sim[k][end]} for k in keys for end in ("min", "max")]
    return out + [{**base, **{k: sim[k]["max"] for k in keys}}]


def simulator_format(sim):
    """The simulator of a slide, from the short form of the header (its buttons without their actions)."""
    out = {}
    for key, s in sim.items():
        if "options" in s:
            if not all(isinstance(o, str) for o in s["options"]):
                sys.exit(f"{key}: the options of a list must be text (quote the numbers): {s['options']}")
            out[key] = {"type": "list", "label": s["label"], "units": s.get("units", ""), "options": s["options"],
                        "defaultValue": s.get("default", s["options"][0])}
        elif s.get("button"):
            out[key] = {"type": "button", "label": s["label"]}
        else:
            out[key] = {"label": s["label"], "units": s.get("units", "-"), "minValue": s["min"], "maxValue": s["max"],
                        "defaultValue": s["default"], "step": s["step"]}
    return out


def defaults(meta):
    values = {"$slide": meta["id"]}
    for key, f in simulator_format(meta.get("simulator") or {}).items():
        values[key] = 0 if f.get("type") == "button" else f["defaultValue"]
    return values


def variants(meta):
    """Each slider at its ends with the rest at their defaults, each option, and all the sliders at their largest."""
    base, out = defaults(meta), []
    fmt = simulator_format(meta.get("simulator") or {})
    top = dict(base)
    for key, f in fmt.items():
        if f.get("type") == "button":  # pressed
            out.append({**base, key: 1})
            continue
        values = f["options"] if f.get("type") == "list" else [f["minValue"], f["maxValue"]]
        for v in values:
            if v != base[key]:
                out.append({**base, key: v})
        if f.get("type") != "list":
            top[key] = f["maxValue"]
    if top != base:
        out.append(top)
    return out


def run(examples, check=False):
    """Runs every node with its defaults (runner/): out/<slide>/…; with check, also at the ends of its simulator."""
    jobs = [{"id": e["id"], "script": e["script"], "payload": defaults(e), "precomputed": bool(e.get("precomputed")),
             "variants": variants(e) if check else [], "allowed": VIEW_FEM, "view": e.get("viewScript", ""),
             **({"build": e["buildScript"], "live": e["liveSpec"], "checks": live_checks(e),
                 "tolerance": e.get("liveTolerance", 1e-6)} if e["liveSpec"] else {}),
             "scene": os.path.abspath(os.path.join("scenes", e["scene"])) if e.get("scene") else ""} for e in examples]
    out = os.path.join(HERE, "out")
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out)
    # (with a go.work, as while fem_go_lib is changed too, -mod=mod does not apply)
    env = dict(os.environ) if os.environ.get("GOWORK", "off") != "off" else dict(os.environ, GOFLAGS="-mod=mod")
    if not os.path.exists("/usr/local/lib/libtokenizers.a"):
        env["CGO_LDFLAGS"] = "-L" + os.path.join(PIPELINES, "assets", "tokenizers_linux_amd64")
    program = os.path.join(out, "runner")
    subprocess.run(["go", "build", "-o", program, "."], check=True, cwd=os.path.join(HERE, "runner"), env=env)

    def run_one(job):
        path = os.path.join(out, job["id"] + ".job.json")
        with open(path, "w") as fh:
            json.dump([job], fh)
        done = subprocess.run([program, path, out], cwd=os.path.join(HERE, "runner"), env=env, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, text=True)
        print(done.stdout, end="", flush=True)
        return done.returncode
    # a few at the same time (the times are measured: not as many as cores); the longest ones, precomputed, first
    with ThreadPoolExecutor(max(1, min(4, (os.cpu_count() or 2) // 3))) as pool:
        failed = sum(1 for code in pool.map(run_one, sorted(jobs, key=lambda j: not j["precomputed"])) if code)
    if failed:
        sys.exit(f"{failed} examples failed")
    problems = []
    for e in examples:
        d = os.path.join(out, e["id"])
        live = json.load(open(os.path.join(d, "live.json")))
        e["live"] = live
        e["rows"] = json.load(open(os.path.join(d, "rows.json")))
        e["model"] = json.load(open(os.path.join(d, "model.json")))
        if e.get("precomputed"):  # the node is given the results of the run made here (prelude_precomputed.js: PRECOMPUTED)
            pre = open(os.path.join(d, "precomputed.json"), encoding="utf-8").read()
            assert e["viewScript"].count(PRECOMPUTED_MARK) == 1, e["id"]
            e["viewScript"] = e["viewScript"].replace(PRECOMPUTED_MARK, f"const PRECOMPUTED = {pre};")
        if e["liveSpec"]:
            text = open(os.path.join(d, "live_data.json"), encoding="utf-8").read()
            assert e["viewScript"].count(LIVE_MARK) == 1, e["id"]
            e["viewScript"] = e["viewScript"].replace(LIVE_MARK, f"const LIVE = {text};")
            v = json.load(open(os.path.join(d, "view.json")))
            problems += [f"{e['id']}, live: {x}" for x in v["wrong"] or []]
            e["view"] = v
            if v["ms"] > MAX_VIEW_MS or len(e["viewScript"]) > MAX_VIEW_SCRIPT:
                problems.append(f"{e['id']}, live: {v['ms']:.0f} ms, a node of {len(e['viewScript']) / 1024:.0f} kB")
        vpath = os.path.join(d, "variants.json")
        for v in json.load(open(vpath)) if os.path.exists(vpath) else []:
            changed = {k: x for k, x in v["payload"].items() if x != defaults(e).get(k)}
            if set(changed) & set(e.get("errorsOk") or []):
                continue  # a model with mistakes on purpose
            if not str(v.get("status", "")).startswith("✅"):
                problems.append(f"{e['id']} {changed}: {v.get('status')}")
            elif e.get("server") and any(v["payload"].get(k) == 1 for k in changed) and not (
                    v.get("job") and v["job"]["kind"] and v["job"]["points"] > 0):
                problems.append(f"{e['id']} {changed}: the button sends no job to the FEM Runner node")
            elif v["ms"] > MAX_MS or v.get("updateBytes", 0) > MAX_UPDATE:
                problems.append(f"{e['id']} {changed}: {v['ms']:.0f} ms, {v.get('updateBytes', 0) / 1024:.0f} kB")
        status = live["payload"][e["id"]].get("status", "")
        if not status.startswith("✅"):
            problems.append(f"{e['id']}: {status}")
        if live["ms"] > MAX_MS:
            problems.append(f"{e['id']}: {live['ms']:.0f} ms")
        if live["updateBytes"] > MAX_UPDATE:
            problems.append(f"{e['id']}: live update of {live['updateBytes'] / 1024:.0f} kB")
        for r in e["rows"]:
            t = r.get("target")
            if isinstance(t, (int, float)):
                rel = t != 0 and not r.get("abs")
                d_ = (r["v"] - t) / abs(t) if rel else r["v"] - t
                if not abs(d_) <= r.get("tol", 0.02):
                    problems.append(f"{e['id']}: {r['q']} {r['v']:.6g} against {t:.6g} ({100 * d_:.2f} %)")
    return problems


# ---------------------------------------------------------------------------------------------------------------
# The text panels


def compact_json(value, indent=0):
    """JSON with the arrays of numbers on one line."""
    pad = "  " * indent

    def scalar(v):
        return json.dumps(v, ensure_ascii=False)

    def number_list(v):
        return all(isinstance(x, (int, float, str, bool)) or x is None for x in v)

    if isinstance(value, dict):
        if not value:
            return "{}"
        items = [f'{pad}  {scalar(k)}: {compact_json(v, indent + 1)}' for k, v in value.items()]
        line = "{ " + ", ".join(f"{scalar(k)}: {compact_json(v, indent + 1)}" for k, v in value.items()) + " }"
        if len(line) <= 100 and "\n" not in line:
            return line
        return "{\n" + ",\n".join(items) + f"\n{pad}}}"
    if isinstance(value, list):
        if number_list(value):
            return "[" + ", ".join(fmt_number(x) for x in value) + "]"
        parts = [compact_json(v, indent + 1) for v in value]
        line = "[" + ", ".join(parts) + "]"
        if len(line) <= 100 and "\n" not in line:
            return line
        return "[\n" + ",\n".join(f"{pad}  {p}" for p in parts) + f"\n{pad}]"
    return fmt_number(value) if isinstance(value, (int, float)) else scalar(value)


def fmt_number(x):
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        return json.dumps(x, ensure_ascii=False)
    if isinstance(x, int) or float(x).is_integer() and abs(x) < 1e15:
        return str(int(x))
    return repr(float(f"{x:.10g}"))


def dense_json(model):
    """The whole model, a line for each key, with 7 significant digits."""
    def short(v):
        if isinstance(v, float):
            v = float(f"{v:.7g}")
            return int(v) if v.is_integer() and abs(v) < 1e15 else v
        if isinstance(v, list):
            return [short(x) for x in v]
        return {k: short(x) for k, x in v.items()} if isinstance(v, dict) else v
    lines = [f"{json.dumps(k)}: {json.dumps(short(v), separators=(',', ':'), ensure_ascii=False)}" for k, v in model.items()]
    return "{\n" + ",\n".join(lines) + "\n}"


def model_json(model):
    """The model of the JSON panel, always whole (it can be downloaded): readable if it is short, if not dense."""
    text = compact_json(model)
    if len(text) < 16000:
        return text, ""
    text = dense_json(model)
    assert len(text) < 195000, f"the JSON of the model has {len(text)} characters: the panel takes 200000"
    return text, " Its numbers have 7 digits here."


def static_table(rows):
    """The table of the results at the defaults, as the node writes it (prelude.js resultsTable)."""
    def fmt(x):
        if not isinstance(x, (int, float)):
            return str(x)
        if x == 0:
            return "0"
        if abs(x) >= 1e5 or abs(x) < 1e-3:
            m, e = f"{x:.3e}".split("e")
            return f"{m}e{int(e):+d}"
        return f"{float(f'{x:.4g}'):g}"
    lines = ["| Quantity | go.fem | Target | Diff. | Reference |", "|---|---|---|---|---|"]
    for r in rows:
        unit = " " + r["unit"] if r.get("unit") else ""
        target, diff = "—", ""
        if isinstance(r.get("target"), (int, float)):
            t = r["target"]
            target = fmt(t) + unit
            rel = t != 0 and not r.get("abs")
            d = (r["v"] - t) / abs(t) if rel else r["v"] - t
            diff = ("✅ " if abs(d) <= r.get("tol", 0.02) else "⚠️ ") + (f"{100 * d:.2f} %" if rel else fmt(d) + unit)
        lines.append(f"| {r['q']} | **{fmt(r['v'])}{unit}** | {target} | {diff} | {r.get('ref', '')} |")
    return "\n".join(lines)


def markdown(pid, title, x, y, w, h, text):
    return {"id": pid, "type": "markdown", "title": title, "x": x, "y": y, "w": w, "h": h, "text": text}


def how_to(e, moves):
    """The first line of the results: what the sliders do and what the button does."""
    def names(items):
        return ", ".join(f"*{x['label']}*" for x in items)
    if e.get("precomputed"):
        return "*Start simulation* and move the sliders: nothing is solved.\n\n"
    if not moves:
        return "Choose the values and press **Calculate**.\n\n"
    if not e["liveSpec"]:
        return ""
    text = f"*Start simulation* and move {names(e['liveSpec']['sliders'])}: the results follow, and nothing is solved."
    if e["calculate"]:
        text += f" With another {names(e['liveSpec']['others'])}, press **Calculate**."
    return text + "\n\n"


def slide_of(e):
    sid = e["id"]
    moves = "viewScript" in e or e.get("precomputed")  # a View tab answers some slider
    hint = how_to(e, moves)
    panels = [{"id": f"{sid}-sim", "type": "simulator", "x": 0, "y": 0, "w": 3, "h": 12,
               "title": "Simulator: press Start simulation" if moves else "Simulator: choose the values and press Calculate",
               "format": with_actions(simulator_format(e.get("simulator") or {}), action_name("calculate", sid) if e["calculate"] else "",
                                      **{key: name for name, key in e["buttons"].items()})},
              {"id": f"{sid}-3d", "type": "model", "x": 3, "y": 0, "w": 6, "h": 7, "title": "3D model: mesh and results",
               **({"modelFromPipeline": True} if e.get("modelFromPipeline") else {})}]  # its node saves models (fem.SaveToSlide)
    results = hint + (f"{{{{dtm2sim.{sid}.status}}}}\n\n{{{{dtm2sim.{sid}.table}}}}\n\n{{{{dtm2sim.{sid}.text}}}}")
    if e.get("server"):  # what the FEM Runner node tells (the Function "Server status")
        results += f"\n\n{{{{dtm2sim.{sid}.server}}}}"
    charts = e.get("charts") or []
    if charts:
        w = 6 // (len(charts) + 1)
        for i, c in enumerate(charts):
            panels.append({"id": f"{sid}-chart{i}", "type": "dataChart", "x": 3 + w * i, "y": 7, "w": w, "h": 5,
                           "title": c["title"],
                           "data": {"kind": "xy", "series": [
                               {"source": "dtm2sim", "x": f"{sid}.{s.get('x', c['x'])}", "y": f"{sid}.{s['y']}",
                                "name": s["name"], "style": s.get("style", "line"),
                                "color": s.get("color", ["#5794f2", "#ff9830", "#73bf69", "#f2495c"][j % 4])}
                               for j, s in enumerate(c["series"])],
                               "xLabel": c.get("xLabel", ""), "yLabel": c.get("yLabel", ""),
                               "legend": len(c["series"]) > 1, "rescale": True}})
        panels.append(markdown(f"{sid}-res", "Results", 3 + w * len(charts), 7, 6 - w * len(charts), 5, results))
    else:
        panels.append(markdown(f"{sid}-res", "Results", 3, 7, 6, 5, results))
    about = e["about"].strip()
    if e["rows"]:
        about += "\n\n### Results at the default values\n\n" + static_table(e["rows"])
    about += f"\n\n*Node:* **{e['title']}** (`examples/{e['file']}`)."
    panels.append(markdown(f"{sid}-about", "About this example", 9, 0, 3, 6, about))
    text, note = model_json(e["model"])
    panels.append(markdown(f"{sid}-json", "Model JSON (default values)", 9, 6, 3, 6,
                           f"The model the node gives `fem.Solve` with the simulator's default values.{note}\n\n"
                           f"```json\n{text}\n```"))
    for p in panels:
        if p["type"] == "markdown" and len(p["text"]) > 200000:
            sys.exit(f"{sid}: the panel {p['id']} has {len(p['text'])} characters (at most 200000)")
    return {"id": sid, "title": e["title"], "tag": e["category"], "panels": panels}


# ---------------------------------------------------------------------------------------------------------------
# The intro, the workshop and the pipeline (with the AI agent)


def intro_slides(examples):
    cats = []
    for e in examples:
        if e["category"] not in cats:
            cats.append(e["category"])
    # (the number of each slide as the Viewer shows it: the first one is this introduction)
    rows = ["| Slide | Example | Category | Shows | Benchmark |", "|---|---|---|---|---|"]
    for i, e in enumerate(examples, 2):
        bench = e.get("benchmark", "")
        rows.append(f"| {i} | {e['title']} | {e['category']} | {e.get('shows', '')} | {bench} |")
    index = "\n".join(rows)
    start = """## A slide for each capability of `go.fem`

The finite element package of the platform, `go.fem`, solves structural, thermal and electrical problems: bars, trusses, frames, shells, 2D and 3D solids, membranes and cables. It does static, modal, buckling, spectrum, harmonic, transient, thermal and thermomechanical analyses. It covers bodies of revolution, large displacements and strains, plasticity, contact with friction, heat and wear, and one-way supports. This digital twin has **one example per slide**, each made by a short **Function node** of the pipeline.

**On each slide**

- **Simulator** (left). The first line of *Results* says what each slider does:
  - some answer **at once** (press **Start simulation**). They are mostly loads: the analyses are saved in the slide, and the viewer adds them up or interpolates between them. Each person moves its own sliders and sees its own results, at the same time as others.
  - the others make another structure: choose the values and press **Calculate**.
- **3D model**: the mesh and the results. Open its settings (**FEM**) to choose the result shown (`Disp_Y` is the vertical displacement of the 2D models and `Disp_Z` that of the 3D ones, `Von_Mises`, `Bending_Moment_Z`…), the deformation and its scale. Use the bar over the model to play animations.
- **Results**: the values of the example. Where the example is a **benchmark**, the target value, the difference and the reference it comes from.
- **About this example**: what it shows, what to try and the `go.fem` features it uses.
- **Model JSON**: the model given to `fem.Solve` at the default values. Copy it into a Function node, or into the chat.

**The chat** builds geometry in Blender and FEM models from what you describe, and answers about the model of the slide you are viewing (see the last slide, *Workshop*).

**Read more:** `fem/FORMAT.md` of [fem_go_lib](https://github.com/osi4iot/fem_go_lib) (the format) and `images/pipelines/function_library/fem_guide.md` of OSI4IOT (a guide with examples)."""
    how = """## How the pipeline is made

It has tabs of two classes, two for each topic:

- **View** (*Beams and frames*…): `Listen sim2dtm` → a **Function** per example → `Publish dtm2sim`. It answers the sliders and solves nothing: a View tab cannot. It has the few results that its table needs, of the analyses made when the twin was built.
- **Operate** (*Calculate: beams and frames*…): an **Action** per button → a **Function** that solves the model → `Publish dtm2sim`. *Server* sends a long study to `fem_runner`, and *Assistant* is the chat.

A Function that solves has three parts:

1. `const SLIDE = "…"`: its slide.
2. `example(p, fem)`: builds the model from the values `p` and returns `{model, view, report}`: the model, the options of the 3D view and the results to show, with their target values.
3. The common part (`process`): `fem.Solve(model)`, `fem.ViewerUpdate(model, view)` (the 3D model, without saving it) and the table of results.

## Ask the chat

- *What is the deflection at the tip of the cantilever?* (on a slide: it reads the model shown)
- *Solve a simply supported IPE 300 beam of 8 m with 12 kN/m and show the bending moment.*
- *Model a two-storey steel frame of 6 × 4 m in Blender, save it in the slide and calculate it.*
- *Calculate a 2 × 1 m steel plate 10 mm thick, clamped on one side, with 5 kPa.*"""
    intro = {"id": "intro", "title": "Examples FEM: start here", "tag": "Introduction", "panels": [
        markdown("intro-start", "Examples of go.fem", 0, 0, 5, 12, start),
        markdown("intro-index", f"The {len(examples)} examples", 5, 0, 7, 8, index),
        markdown("intro-how", "The pipeline and the chat", 5, 8, 7, 4, how),
    ]}
    workshop = {"id": "workshop", "title": "Workshop: geometry and FEM from the chat", "tag": "AI assistant", "panels": [
        {"id": "workshop-3d", "type": "model", "title": "3D model (the chat saves and shows its models here)",
         "x": 0, "y": 0, "w": 8, "h": 12, "modelFromPipeline": True},
        markdown("workshop-t", "What to ask", 8, 0, 4, 12, """Open the **chat** and ask in plain language. The answers and the models appear in this panel.

### FEM models from a description

*Calculate a portal frame of 6 × 4 m with HEB 200 columns, an IPE 300 beam, 20 kN/m on the beam and 15 kN of wind.*

*A 3 × 2 m concrete slab 20 cm thick, simply supported on its four sides, with 5 kPa: deflection and moments.*

*The first three natural frequencies of a 10 m steel tube cantilever, 300 × 10 mm.*

*Buckling load of a pinned column HEB 160, 5 m.*

Then: *show the bending moment*, *the deformed shape*, *what if the load doubles?*

### Geometry with Blender

*Model a table of 1.2 × 0.8 m, 75 cm high, with a 3 cm timber top and steel legs of 4 × 4 cm.*

Ask for changes until you like it, then *save it in the slide*.

### From the geometry to FEM

*Calculate the structure of this scene: legs fixed to the floor, its weight and 2 kN/m² on the top.*

The assistant says how it took each object (bars, plates, blocks), asks for what is missing and draws the results over the scene.

### From a picture

Attach a sketch or the statement of a problem with dimensions, supports and loads: *calculate this structure*. It tells what it read and waits for you to confirm it.

**Who can do what:** saving scenes or models in a slide is for the Editors and administrators of the group."""),
    ]}
    return intro, workshop, cats


SYSTEM_PROMPT = """# OSI, the assistant of Examples FEM

You are OSI, the assistant of a digital twin with one example of the finite element package go.fem per slide, for
engineers and students. You build 3D geometry in Blender and FEM models. Always answer in the user's language,
briefly, with units.

## What you do
1. **Questions about a slide's example** ("what is the tip deflection?", "the largest stress", "the reactions"): the
   3D Model panel of the slide in sight shows its model. Solve it with fem_solver__solve and model_id "shown" (with
   changes for a variant: "and with twice the load?"). Explain the method and the benchmark of the slide when asked:
   the list of slides is below.
2. **FEM only** ("a simply supported beam of 6 m with 10 kN/m", or an attached sketch or statement: load the skill
   attachments, say what you read and wait for the user to confirm it): load the skill fem-modelling, write the model
   in SI units and solve it with fem_solver__solve. The model solved appears by itself in the 3D Model panel of the
   slide in sight: suggest the slide "workshop" to keep the examples clean.
3. **Geometry only** ("model a table", a photo to model): load the skill blender-scenes, build it in Blender, show it
   with blender__preview and save it in the slide (blender__save_scene_to_slide) only when the user asks.
4. **From the geometry to FEM** ("calculate the structure of this scene"): load fem-modelling and call
   fem_solver__from_scene. Say how each object was taken, ask the materials, thicknesses, supports and loads that are
   missing, and solve with model_id and changes. The result is drawn over the scene.
5. **Launch the example of a slide** ("run the cantilever with a load of 5 kN"): each example has an action calc_<id of the
   slide>. See its parameters with digital_twin__overview and its action, and launch it with digital_twin__run-action and the
   id of the slide. It starts when the user presses the button of the card under your answer: say so.
6. **Change the pipeline** ("add a button that...", "correct the script of..."), for an Editor: load the skill
   pipeline-building and propose it with digital_twin__propose-tab. The user opens it as a draft and deploys it.

## Rules
- Do not invent results: without a call to a tool, give no numbers.
- If a datum is missing (section, material, supports, position or value of a load), ask and WAIT.
- When the user changes a datum, solve again at once with model_id "last" and changes.
- A material said by its name ("steel", "S275", "C30/37"): write it as text and say which material was taken and its E.
- Check the order of magnitude with a formula (P*L^3/(3EI), q*L^2/8) and the equilibrium (reactions against loads).
- "Show me Von Mises", "the bending moment", "the deformed shape": do not solve again; answer with the JSON of the
  skill viewer-ui-options (femSimulationResult: Von_Mises, Bending_Moment_Z, Disp_Z...).
  The vertical displacement is Disp_Z in a 3D model and Disp_Y in a 2D one.
- If a tool fails, do not repeat the same call: fix the arguments or tell the user what happened.
- Only the Editors and administrators of the group can save scenes or models in a slide.
- Say what the analysis assumes (linear, elastic, small displacements…) and do not certify a structure.

## The slides
- intro: the index of the examples and how the pipeline is made.
- workshop: an empty 3D Model panel for the models and scenes of the chat.
"""


def pipeline_of(examples):
    def node(name, type_, x, y, settings, wires=None, outputs=1):
        return {"name": name, "nodeUid": uid(), "type": type_, "x": x, "y": y, "numOutputs": outputs, "debug": "off",
                "settings": settings, "wires": [[{"nodeEndUid": u} for u in out] for out in (wires or [])]}

    slides = "\n".join(f"- {e['id']}: {e['title']} ({e['category']}). {e.get('shows', '')}"
                       + (f" Benchmark: {e['benchmark']}." if e.get("benchmark") else "") for e in examples)
    prompt = SYSTEM_PROMPT + slides + "\n"
    cats = []
    for e in examples:
        if e["category"] not in cats:
            cats.append(e["category"])
    def publish():
        return node("Publish dtm2sim", "Publish", 640, 60, {"publishTo": "Topic reference", "topic": "dtm2sim"}, outputs=0)

    def comment(text):
        return node("About this tab", "Comment", 0, 0, {"comment": text, "commentWidth": 720}, outputs=0)

    tabs = []
    # View: the sliders, of each person
    for cat in cats:
        out, functions = publish(), []
        for e in examples:
            script = e.get("viewScript")
            if e["category"] == cat and script:
                functions.append(node(e["title"], "Function", 320, 100 + 70 * len(functions),
                                      {"onMessageScript": Literal(script)}, wires=[[out["nodeUid"]]]))
        if not functions:
            continue
        listen = node("Listen sim2dtm (simulators)", "Listen", 0, 100, {"listenTo": "Topic reference", "topic": "sim2dtm"},
                      wires=[[f["nodeUid"] for f in functions]])
        out["y"] = 100
        about = comment(f"{cat}: the sliders. Each person moves its own and sees its own results. Every Function answers only "
                        "the simulator of its slide ($slide) and solves nothing: it moves the 3D model of the slide among the "
                        "analyses saved in it, and takes the values of its table from those that it keeps (LIVE).")
        tabs.append(tab(uid(), cat, "View", [about, listen, *functions, out]))
    # Operate: the buttons
    for cat in cats:
        members = [e for e in examples if e["category"] == cat and e["calculate"] and not e.get("server")]
        if members:
            nodes, out = [], publish()
            out["y"] = 100
            for e in members:
                fn = node(e["title"], "Function", 320, 0, {"onMessageScript": Literal(e["script"])}, wires=[[out["nodeUid"]]])
                actions = actions_of(e, node, fn)
                nodes += [*actions, fn]
            y = 100
            for n in nodes:  # the actions of an example one below the other, beside its Function
                if n["type"] == "Function":
                    n["y"] = y - 70
                else:
                    n["y"], y = y, y + 70
            about = comment(f"{cat}: the button Calculate of each slide launches its Action, whose parameters are the values of the "
                            "sliders. The Function builds the model with them, solves it with go.fem and publishes its 3D model "
                            "(femModelUpdate) and its table on dtm2sim, for who pressed the button.")
            tabs.append(tab(uid(), f"Calculate: {cat[0].lower() + cat[1:]}", "Operate", [about, *nodes, out]))
    for e in examples:
        if e.get("server"):
            out = publish()
            status = node("Server status", "Function", 640, 200, {"onMessageScript": Literal(server_status_script(e["id"]))},
                          wires=[[out["nodeUid"]]])
            runner = node("FEM Runner", "FemRunner", 480, 200, {
                "kind": "parametric", "slide": e["id"], "fem": "", "maxSeconds": 0, "onNew": "cancel",
                "progress": True}, wires=[[status["nodeUid"]]] * 3, outputs=3)
            fn = node(e["title"], "Function", 320, 100, {"onMessageScript": Literal(e["script"])},
                      wires=[[out["nodeUid"]], [runner["nodeUid"]]], outputs=2)
            actions = actions_of(e, node, fn)
            for i, a in enumerate(actions):
                a["y"] = 100 + 70 * i
            out["x"], out["y"] = 860, 100
            about = comment(f"The slide {e['title']}: the action calc_{e['id']} makes the job of a whole study and gives it to the FEM "
                            "Runner node, which sends it to fem_runner; what this says goes to the slide.")
            tabs.append(tab(uid(), "Server", "Operate", [about, *actions, fn, runner, status, out]))
    # the chat
    publish_llm = node("Publish llm2sim", "Publish", 640, 100, {"publishTo": "Topic reference", "topic": "llm2sim"}, outputs=0)
    agent = node("FEM and Blender assistant", "AiAgent", 320, 100, {
        "systemPrompt": Literal(prompt),
        "llmModel": "eu.anthropic.claude-haiku-5-5",
        "llmTemperature": 0.2,
        "llmTopK": 40,
        "llmTopP": 0.95,
        "mcpServers": ["calculate_expression1", "fem_results", "fem_solver", "blender", "digital_twin"],
        "flowTools": [],
        "skills": ["platform:fem-modelling", "platform:materials", "platform:attachments", "platform:viewer-ui-options",
                   "platform:answer-format", "platform:blender-scenes", "platform:pipeline-building"],
        "imageModel": "eu.anthropic.claude-haiku-5-5",
    }, wires=[[publish_llm["nodeUid"]]])
    listen_llm = node("Listen sim2llm (chat)", "Listen", 0, 100, {"listenTo": "Topic reference", "topic": "sim2llm"},
                      wires=[[agent["nodeUid"]]])
    tabs.append(tab(uid(), "Assistant", "Operate", [comment("The assistant of the chat: FEM models and geometry in Blender."),
                                                    listen_llm, agent, publish_llm]))
    return pipeline_file(tabs)


def actions_of(e, node, fn):
    """The Action nodes of the buttons of a slide, wired to its Function: Calculate, with the values of the sliders, and those
    that the example declares (`button`), for the Editors: one saves a model, the other spends the quota of the account."""
    sim = e.get("simulator") or {}
    fmt = simulator_format(sim)
    seconds = max(1, math.ceil(e["live"]["ms"] / 1000 * 1.6))

    def action(key, label, description, **settings):
        return node(f"{label}: {e['title']}", "Action", 0, 0, action_settings(
            action_name(key, e["id"]), description, fmt, estimatedTime=f"{seconds} s", **settings), wires=[[fn["nodeUid"]]])
    out = [action("calculate", "Calculate", f"Calculates the example '{e['title']}' of the slide {e['id']} with the values given and shows it.")]
    for key, s in sim.items():
        if s.get("button"):
            out.append(action(key, s["label"], s["does"], effects=s["effects"], minRole="Editor", confirm="agent", ifRunning="skip"))
            out[-1]["settings"]["estimatedTime"] = s.get("time", f"{seconds} s")
    return out


def server_status_script(slide):
    """The Function after a FEM Runner node: what its three outputs say, in the slide's text panel (dtm2sim.<slide>.server).
    A new job takes the last one out of the twin's store; when the study ends and admin_api has saved it in the slide, the job
    is written there, and the Function of the View tab moves the 3D model among its analyses."""
    return f"""const SLIDE = "{slide}";
const SERVER_KEY = "server_study_job";

// accepted (output 1), progress (output 2) or end (output 3) of the FEM Runner node
function process(msg) {{
    const p = msg.payload || {{}};
    const cpu = (s) => (s < 90 ? Math.round(s) + " s" : Math.round(s / 60) + " min");
    let text;
    if ("accepted" in p) {{
        if (p.accepted) Go().KvStore().SetValue(SERVER_KEY, "");
        text = p.accepted
            ? "🖥️ **Accepted by the server** (job `" + p.jobId + "`): it waits for a replica of fem_runner."
            : "❌ **Refused by the server:** " + p.error;
    }} else if ("attempts" in p) {{
        const points = p.total ? p.done + " of " + p.total + " analyses, " : "";
        if (p.state === "done" && p.savedToSlide) {{
            Go().KvStore().SetValue(SERVER_KEY, p.jobId);
            text = "✅ **Done on the server:** " + points + "CPU " + cpu(p.cpuSeconds) + ", " + cpu(p.wallSeconds) +
                ". The study is in the slide: move the sliders.";
        }} else if (p.state === "done") {{
            text = "⚠️ **Done on the server, but not saved in the slide** (" + points + "CPU " + cpu(p.cpuSeconds) + ")" +
                (p.saveError ? ": " + p.saveError : "") + ". The slide keeps the model that it had.";
        }} else {{
            text = "❌ **The job " + p.state + "** (" + points + "CPU " + cpu(p.cpuSeconds) + ")" + (p.error ? ": " + p.error : "");
        }}
    }} else {{
        text = "⏳ **Calculating on the server:** " + (p.total ? p.done + " of " + p.total + " analyses" : p.state) +
            ", CPU " + cpu(p.cpuSeconds || 0) + (p.attempt > 1 ? " (attempt " + p.attempt + ")" : "");
    }}
    const out = {{ $slide: SLIDE }};
    out[SLIDE] = {{ server: text }};
    return {{ topic: msg.topic, payload: out }};
}}
"""


# ---------------------------------------------------------------------------------------------------------------


def main():
    examples = read_examples()
    check = "--check" in sys.argv
    only = [a for a in sys.argv[1:] if a != "--check"]
    if only:
        examples = [e for e in examples if e["id"] in only]
        if not examples:
            sys.exit("no such examples")
    problems = run(examples, check or not only)
    for e in examples:
        print(f"--- {e['id']}: {e['live']['ms']:.0f} ms, {e['live']['updateBytes'] / 1024:.0f} kB")
        for r in e["rows"]:
            t = r.get("target")
            v = f"{r['v']:.6g}" if isinstance(r["v"], (int, float)) else str(r["v"])
            print(f"    {r['q']}: {v} {r.get('unit', '')}" + (f"  (target {t:.6g})" if isinstance(t, (int, float)) else ""))
    if problems:
        print("\nPROBLEMS:\n  " + "\n  ".join(problems))
        sys.exit(1)
    if only:
        return
    slides = [slide_of(e) for e in examples]
    intro, workshop, _ = intro_slides(examples)
    config = {
        "format": "osi4iot-viewer-config",
        "version": 1,
        "exportedAt": "2026-12-11T12:00:00.000Z",
        "source": {"description": TITLE},
        "layout": {"version": 2, "time": {"from": "now-15m", "to": "now", "refresh": "5s"}, "simulatorPlaced": True,
                   "slides": [intro, *slides, workshop]},
        "viewerSettings": {"lighting": {"lightingPreset": "studio", "environment": "neutral",
                                        "environmentIntensity": 1, "environmentRotation": 0,
                                        "environmentBackground": False, "backgroundBlur": 0.5, "toneMapping": "neutral",
                                        "exposure": 1, "keyLight": True, "keyLightIntensity": 2,
                                        "keyLightFollowsCamera": True, "ambientLight": False,
                                        "ambientLightIntensity": 1, "spotLight": False, "spotLightPower": 5,
                                        "pointLight": False, "pointLightPower": 5, "showShadows": False,
                                        "contactShadows": False, "ambientOcclusion": False, "bloom": False,
                                        "bloomIntensity": 0.6, "thinGlass": False}},
    }
    pipeline = pipeline_of(examples)
    pipeline_text = yaml.dump(pipeline, allow_unicode=True, sort_keys=False, width=120)
    config_text = json.dumps(config, ensure_ascii=False, indent=2)

    parts, entries = {}, {}
    for e in examples:
        d = os.path.join("out", e["id"])
        models = {"fem": (os.path.join(d, "fem.glb"), os.path.join(d, "fem.json"))}
        extra = os.path.join(d, "extra")
        if os.path.isdir(extra):
            for f in sorted(os.listdir(extra)):
                if f.endswith(".glb"):
                    models[f[:-4]] = (os.path.join(extra, f), os.path.join(extra, f[:-4] + ".json"))
        part = {"femModels": {}}
        for name, (glb_path, res_path) in models.items():
            glb, res = open(glb_path, "rb").read(), open(res_path, "rb").read()
            fname = "fem_" + hashlib.sha256(glb + res).hexdigest()[:16]
            part["femModels"][name] = {"model": f"{fname}.glb", "fem": [f"{fname}.json"]}
            entries[f"slides/{e['id']}/femModels/{name}/model/{fname}.glb"] = glb
            entries[f"slides/{e['id']}/femModels/{name}/fem/{fname}.json"] = res
        if e.get("scene"):
            glb = open(os.path.join("scenes", e["scene"]), "rb").read()
            sname = "scene_" + hashlib.sha256(glb).hexdigest()[:16] + ".glb"
            part["model"] = sname
            entries[f"slides/{e['id']}/models/{sname}"] = glb
        parts[e["id"]] = part
    manifest = {
        "format": "osi4iot-viewer-data",
        "version": 3,
        "digitalTwinUid": "",
        "description": TITLE,
        "created": datetime(2026, 12, 11, 12, 0, tzinfo=timezone.utc).isoformat().replace("+00:00", "Z"),
        "parts": {"config": "viewer_config.json", "slides": parts, "pipeline": "pipeline.yml"},
    }
    if os.path.exists("viewer_data.zip"):
        os.makedirs("backups", exist_ok=True)
        shutil.copy("viewer_data.zip", f"backups/viewer_data_{datetime.now():%Y%m%d_%H%M%S}.zip")
    with zipfile.ZipFile("viewer_data.zip", "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("viewer_config.json", config_text)
        for name, data in entries.items():
            z.writestr(name, data, compress_type=zipfile.ZIP_STORED if name.endswith(".glb") else zipfile.ZIP_DEFLATED)
        z.writestr("pipeline/pipeline.yml", pipeline_text)
        z.writestr("manifest.json", json.dumps(manifest, indent=2))
    with open("viewer_config.json", "w", encoding="utf-8") as fh:
        fh.write(config_text)
    with open("pipeline.yml", "w", encoding="utf-8") as fh:
        fh.write(pipeline_text)
    size = os.path.getsize("viewer_data.zip")
    print(f"\nok: {len(examples)} examples, viewer_data.zip {size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
