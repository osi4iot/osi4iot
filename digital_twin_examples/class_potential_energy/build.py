"""Builds viewer_data.zip: a digital twin that presents the Principle of minimum total potential energy (continuum
mechanics) on a Canvas, with two bar examples whose energy surfaces Pi(u) follow each frame's own simulator
(EA, L, P, q and kr). Its pipeline answers each simulator (sim2dtm -> dtm2sim) with the solution of its bar."""
import io
import json
import os
import random
import string
import sys
import zipfile
from datetime import datetime, timezone

import yaml

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from pipeline_tabs import action_settings, pipeline_file, tab, with_actions  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
random.seed(20261124)
OUT = "out"
FRONTEND = os.path.normpath(os.path.join(HERE, "..", "..", "images", "frontend", "app"))
RENDER = os.path.normpath(os.path.join(HERE, "..", "render_formulas.ts"))


def isolate_functions(nodes, literal):
    # Each Function node answers with a new message: the input is shared with the other nodes wired to the same
    # output, so it must not be changed. Its process(msg) becomes compute(msg), called with a copy.
    wrapper = ("\n\n// The output is always a new message: the input message is shared with the other nodes wired to the\n"
               "// same output, so it must not be changed (they would see this node's payload).\n"
               "function process(msg) {\n"
               "    return compute({ topic: msg.topic, payload: msg.payload });\n"
               "}\n")
    for n in nodes:
        script = n.get("settings", {}).get("onMessageScript")
        if n["type"] == "Function" and script and "function compute(" not in script:
            n["settings"]["onMessageScript"] = literal(script.replace("function process(msg) {", "function compute(msg) {", 1).rstrip("\n") + wrapper)


def uid(n=20):
    return "".join(random.choice(string.ascii_letters + string.digits) for _ in range(n))


class Literal(str):
    pass


yaml.add_representer(Literal, lambda d, s: d.represent_scalar("tag:yaml.org,2002:str", s, style="|"))

# ---------------------------------------------------------------------------------------------------------------
# Units of the whole presentation: EA kN, L m, P kN, q kN/m, kr kN/mm; displacements mm; energy J (= kN·mm).
# k = EA/L in kN/mm is EA/(1000 L).

DEFAULTS = {"EA": 2000, "L": 1, "P": 10, "q": 10, "kr": 2}


def param(label, units, lo, hi, default, step):
    return {"label": label, "units": units, "minValue": lo, "maxValue": hi, "defaultValue": default, "step": step}


FORMAT_1 = {
    "EA": param("Axial stiffness EA", "kN", 200, 5000, DEFAULTS["EA"], 50),
    "L": param("Element length L", "m", 0.5, 2, DEFAULTS["L"], 0.05),
    "P": param("Point load P", "kN", 0, 40, DEFAULTS["P"], 1),
    "q": param("Distributed load q", "kN/m", 0, 40, DEFAULTS["q"], 1),
}
FORMAT_2 = dict(FORMAT_1)
FORMAT_2["kr"] = param("Spring stiffness kr", "kN/mm", 0, 10, DEFAULTS["kr"], 0.05)

# Frame 12: a cantilever in plane stress, meshed with 3-node triangles (nodes/cantilever.js, go.fem)
CANTILEVER = {"t": 20, "h": 0.4, "L": 2, "E": 210, "q": 50}
FORMAT_3 = {
    "t": param("Thickness t", "mm", 5, 100, CANTILEVER["t"], 1),
    "h": param("Depth h", "m", 0.2, 1, CANTILEVER["h"], 0.05),
    "L": param("Length L", "m", 1, 5, CANTILEVER["L"], 0.1),
    "E": param("Young's modulus E", "GPa", 1, 210, CANTILEVER["E"], 1),
    "q": param("Distributed load q", "kN/m", 0, 100, CANTILEVER["q"], 1),
}

# ---------------------------------------------------------------------------------------------------------------
# Pipeline: Listen sim2dtm -> Bar solution -> Publish dtm2sim (the answer keeps the "$slide" of the message: it goes
# back to the frame of the canvas whose simulator sent it)

BARS = """// Principle of minimum total potential energy: the two bars of the presentation (sim2dtm -> dtm2sim).
// Each frame of the canvas has its own simulator; its message carries its scope ("$slide"), and the answer keeps
// it, so it goes back to that frame only.
// Units: EA kN, L m, P kN, q kN/m, kr kN/mm; displacements mm; energy J (kN·mm). k = EA/L = EA/(1000 L) kN/mm.
//   Example 1 (no kr): fixed at node 1, two elements of length L, q along the bar, P at node 3
//     Pi(u2,u3) = 1/2 k u2^2 + 1/2 k (u3-u2)^2 - qL u2 - (qL/2+P) u3
//   Example 2 (kr): a spring kr at node 1, one element of length L, q along it, P at node 2
//     Pi(u1,u2) = 1/2 kr u1^2 + 1/2 k (u2-u1)^2 - qL/2 u1 - (qL/2+P) u2   (no minimum when kr = 0)
function num(v, fallback) {
    const n = Number(v);
    return isFinite(n) ? n : fallback;
}

function round(v, d) {
    const k = Math.pow(10, d);
    return Math.round(v * k) / k;
}

// The bowl drawn: Pi only where Pi <= cap (the surfaces' formula is NaN above it: a hole), with
// cap = Pi* + depth and depth = 2 |Pi*| (the rim at +|Pi*|). With K = k [2 -1; -1 1] (example 1, and example 2 when
// kr = k), K^-1 = (1/k) [1 1; 1 2], the rim is an ellipse of half widths sqrt(2 depth / k) in the first
// displacement and sqrt(4 depth / k) in the second, around the minimum: the window of the axes (Data charts:
// range, in mm) holds it, with a margin m.
function bowl(cx, cy, piMin, k, m) {
    const depth = Math.max(2 * Math.abs(piMin), 0.5 * k);
    const hx = m * Math.sqrt((2 * depth) / k);
    const hy = m * Math.sqrt((4 * depth) / k);
    return {
        cap: round(piMin + depth, 4),
        window: { xMin: round(cx - hx, 3), xMax: round(cx + hx, 3), yMin: round(cy - hy, 3), yMax: round(cy + hy, 3) }
    };
}

function process(msg) {
    const p = msg.payload;
    const EA = Math.max(1, num(p.EA, 2000));
    const L = Math.max(0.01, num(p.L, 1));
    const P = Math.max(0, num(p.P, 10));
    const q = Math.max(0, num(p.q, 10));
    const k = EA / (1000 * L);
    const out = {}; // its keys depend on the example: the editor of the platform takes them added one by one
    Object.assign(out, { EA: EA, L: L, P: P, q: q, k: round(k, 6) });
    if (p.kr === undefined) {
        // Example 1: K = k [2 -1; -1 1], f = [qL; qL/2 + P]
        const f2 = q * L;
        const f3 = q * L / 2 + P;
        const u2 = (f2 + f3) / k;
        const u3 = u2 + f3 / k;
        out.example = 1;
        out.u2 = round(u2, 4);
        out.u3 = round(u3, 4);
        out.piMin = round(-0.5 * (f2 * u2 + f3 * u3), 3);
        out.detK = round(k * k, 6);
        // the nodes (x/L, u in mm): those of the exact solution
        out.fem = [{ xi: 0, u: 0 }, { xi: 1, u: out.u2 }, { xi: 2, u: out.u3 }];
        // the bowl around the minimum, as deep as twice |Pi*|: the same picture for any EA, L, P and q
        const b = bowl(u2, u3, out.piMin, k, 1.08);
        out.cap = b.cap;
        out.window = b.window;
        out.result = "u₂* = " + out.u2.toFixed(3) + " mm   ·   u₃* = " + out.u3.toFixed(3) + " mm   ·   Π* = " + out.piMin.toFixed(2) + " J";
    } else {
        // Example 2: K = [kr+k -k; -k k], det K = kr k, f = [qL/2; qL/2 + P]
        const kr = Math.max(0, num(p.kr, 0));
        const f1 = q * L / 2;
        const f2 = q * L / 2 + P;
        out.example = 2;
        out.kr = kr;
        out.detK = round(kr * k, 6);
        out.netForce = round(f1 + f2, 4);
        // NOT around the minimum: the bowl of a spring as stiff as the bar (kr = k), in a wider window. Lowering kr
        // the bowl drawn (Pi <= cap) deepens and stretches along u1 = u2 out of the window; with kr = 0 it is an
        // open channel that goes down without end
        const u1Ref = (f1 + f2) / k;
        const u2Ref = u1Ref + f2 / k;
        const b = bowl(u1Ref, u2Ref, -0.5 * (f1 * u1Ref + f2 * u2Ref), k, 1.8);
        out.cap = b.cap;
        out.window = b.window;
        if (kr > 1e-9) {
            const u1 = (f1 + f2) / kr;
            const u2 = u1 + f2 / k;
            out.hasMinimum = true;
            out.u1 = round(u1, 4);
            out.u2 = round(u2, 4);
            out.piMin = round(-0.5 * (f1 * u1 + f2 * u2), 3);
            out.result = "u₁* = " + out.u1.toFixed(3) + " mm   ·   u₂* = " + out.u2.toFixed(3) + " mm   ·   Π* = " + out.piMin.toFixed(2) + " J";
        } else if (Math.abs(f1 + f2) < 1e-9) {
            out.hasMinimum = false;
            out.result = "kr = 0 and qL + P = 0: K singular, a horizontal valley → infinitely many minima (no unique solution)";
        } else {
            out.hasMinimum = false;
            out.result = "kr = 0: K singular → Π is not bounded below: THERE IS NO MINIMUM (no equilibrium)";
        }
    }
    msg.payload = out;
    return msg;
}
"""


def node(name, type_, x, y, settings, wires=None, outputs=1):
    return {"name": name, "nodeUid": uid(), "type": type_, "x": x, "y": y, "numOutputs": outputs, "debug": "off",
            "settings": settings, "wires": [[{"nodeEndUid": u} for u in out] for out in (wires or [])]}


comment = node("Minimum total potential energy", "Comment", 40, 20, {
    "comment": "Each frame of the canvas with an example has its own Simulator panel (EA, L, P, q; and kr in the "
               "second). Its values (sim2dtm, with the frame's scope in \"$slide\") are answered with the solution of "
               "its bar (dtm2sim, same scope): the minimum (u*, Pi*), det K and the nodes. The energy surfaces take "
               "their parameters from that answer.",
}, outputs=0)
pub = node("Publish dtm2sim (solution)", "Publish", 560, 120, {"publishTo": "Topic reference", "topic": "dtm2sim"}, outputs=0)
bars = node("Bar solution (minimum of Pi)", "Function", 300, 120, {"onMessageScript": Literal(BARS)}, [[pub["nodeUid"]]])
listen = node("Listen sim2dtm (simulators of the frames)", "Listen", 40, 120, {"listenTo": "Topic reference", "topic": "sim2dtm"}, [[bars["nodeUid"]]])
nodes = [comment, listen, bars, pub]
isolate_functions(nodes, Literal)
with open("nodes/cantilever.js", encoding="utf-8") as fh:
    CANTILEVER_JS = fh.read()
_own = random.Random("mensula")  # the seed of its node id (kept: the same node for the platform)
cantilever = {"name": "Cantilever in plane stress (TR03)", "nodeUid": "".join(_own.choice(string.ascii_letters + string.digits) for _ in range(20)),
              "type": "Function", "x": 300, "y": 220, "numOutputs": 1, "debug": "off",
              "settings": {"onMessageScript": Literal(CANTILEVER_JS)}, "wires": [[{"nodeEndUid": pub["nodeUid"]}]]}
# View: the bars, a formula that follows the sliders of each person. Operate: the cantilever, calculated with a button
cantilever["y"] = 160
to_page = node("Publish dtm2sim (cantilever)", "Publish", 640, 160, {"publishTo": "Topic reference", "topic": "dtm2sim"}, outputs=0)
cantilever["wires"] = [[{"nodeEndUid": to_page["nodeUid"]}]]
calculate = node("Calculate the cantilever", "Action", 40, 160, action_settings(
    "calculate_cantilever", "Calculates the cantilever in plane stress of frame 12 with the values given and shows it.", FORMAT_3),
    [[cantilever["nodeUid"]]])
FORMAT_3 = with_actions(FORMAT_3, "calculate_cantilever")
pipeline_text = (
    "# Principle of minimum total potential energy (OSI4IOT) — 2026-12-31\n"
    "# View: Listen sim2dtm (the Simulator of each frame) -> Bar solution -> Publish dtm2sim (back to that frame).\n"
    "# Operate: Calculate (the button of frame 12) -> Cantilever in plane stress -> Publish dtm2sim.\n"
    + yaml.dump(pipeline_file([tab(uid(), "Bars", "View", nodes),
                               tab(uid(), "Cantilever", "Operate", [calculate, cantilever, to_page])]),
                allow_unicode=True, sort_keys=False, width=110)
)

# ---------------------------------------------------------------------------------------------------------------
# Canvas: Excalidraw elements (clean lines), one frame per step

elements = []
seed_rng = random.Random(11)
NOW_MS = 1795000000000
FONT = 6  # Nunito (clean)
INK = "#1e1e1e"
MUTED = "#5c636a"
BLUE = "#1971c2"
GREEN = "#2f9e44"
AMBER = "#e8590c"
RED = "#e03131"
VIOLET = "#7048e8"
CARD = "#f1f3f5"


def base(type_, x, y, w, h, frame=None, **kw):
    e = {
        "id": uid(16), "type": type_, "x": x, "y": y, "width": w, "height": h, "angle": 0,
        "strokeColor": kw.pop("stroke", INK), "backgroundColor": kw.pop("bg", "transparent"),
        "fillStyle": "solid", "strokeWidth": kw.pop("strokeWidth", 2), "strokeStyle": kw.pop("strokeStyle", "solid"),
        "roughness": 0, "opacity": 100, "groupIds": [], "frameId": frame, "roundness": kw.pop("roundness", None),
        "seed": seed_rng.randint(1, 2**31 - 1), "version": 1, "versionNonce": seed_rng.randint(1, 2**31 - 1),
        "isDeleted": False, "boundElements": None, "updated": NOW_MS, "link": None, "locked": False,
    }
    e.update(kw)
    elements.append(e)
    return e


def text(x, y, value, size=28, frame=None, color=INK, align="left", width=None):
    lines = value.split("\n")
    w = width or max(len(line) for line in lines) * size * 0.55
    h = len(lines) * size * 1.25
    return base("text", x, y, w, h, frame, stroke=color, text=value, originalText=value, fontSize=size,
                fontFamily=FONT, textAlign=align, verticalAlign="top", containerId=None, autoResize=True, lineHeight=1.25)


# LaTeX: the formulas as the platform's Insert formula draws them (canvas/canvasFormula.ts, MathJax): pictures of the
# drawing that keep their LaTeX, color and size (customData.osi4iotTex), so they are edited in the platform (a double
# click while drawing, or Edit formula). Sized after they are drawn.
TEX = []
FILES = {}


def tex(x, y, latex, size=28, frame=None, color=INK):
    e = base("image", x, y, 10, 10, frame, stroke="transparent", strokeWidth=1, fileId=None, status="saved", scale=[1, 1], crop=None,
             customData={"osi4iotTex": {"tex": latex, "color": color, "size": size}})
    TEX.append(e)
    return e


def render_tex():
    import subprocess
    import tempfile
    items = [{"id": e["id"], **e["customData"]["osi4iotTex"]} for e in TEX]
    with tempfile.TemporaryDirectory() as d:
        with open(f"{d}/in.json", "w", encoding="utf-8") as fh:
            json.dump(items, fh, ensure_ascii=False)
        tsx = f"{FRONTEND}/node_modules/.bin/tsx"
        subprocess.run([tsx, RENDER, f"{d}/in.json", f"{d}/out.json"], check=True, cwd=FRONTEND)
        with open(f"{d}/out.json", encoding="utf-8") as fh:
            out = json.load(fh)
    for e in TEX:
        p = out[e["id"]]
        FILES[p["fileId"]] = {"mimeType": "image/svg+xml", "id": p["fileId"], "created": NOW_MS, "lastRetrieved": NOW_MS, "dataURL": p["dataURL"]}
        e.update(width=round(p["width"], 2), height=round(p["height"], 2), fileId=p["fileId"])


def rect(x, y, w, h, frame=None, stroke=INK, bg="transparent", rounded=True, **kw):
    return base("rectangle", x, y, w, h, frame, stroke=stroke, bg=bg, roundness={"type": 3} if rounded else None, **kw)


def ellipse(x, y, w, h, frame=None, stroke=INK, bg="transparent", **kw):
    return base("ellipse", x, y, w, h, frame, stroke=stroke, bg=bg, **kw)


def line(points, frame=None, stroke=INK, arrow=False, width=2, dashed=False, smooth=False):
    x0, y0 = points[0]
    rel = [[px - x0, py - y0] for px, py in points]
    xs = [p[0] for p in rel]
    ys = [p[1] for p in rel]
    kind = "arrow" if arrow else "line"
    return base(kind, x0, y0, max(xs) - min(xs), max(ys) - min(ys), frame, stroke=stroke, strokeWidth=width,
                strokeStyle="dashed" if dashed else "solid", roundness={"type": 2} if smooth else None,
                points=rel, lastCommittedPoint=None, startBinding=None, endBinding=None,
                startArrowhead=None, endArrowhead="arrow" if arrow else None, elbowed=False)


def card(x, y, w, h, frame, color, title, body, size=26):
    rect(x, y, w, h, frame, stroke=color, bg=CARD)
    text(x + 24, y + 18, title, 28, frame, color)
    tex(x + 24, y + 70, body, size, frame, INK)


FRAMES = []
FW, FH = 1600, 900


def frame(i, name):
    fid = uid(16)
    FRAMES.append((fid, i * (FW + 200), 0, name))
    return fid, i * (FW + 200), 0


def close_frames():
    # the frames after their children (as Excalidraw keeps them)
    for fid, x, y, name in FRAMES:
        e = base("frame", x, y, FW, FH, None, stroke="#adb5bd", strokeWidth=2, name=name)
        e["id"] = fid


def panel_el(panel_id, x, y, w, h, frame):
    # a panel of the layout drawn in the canvas (frontend canvas/canvasPanels.ts)
    return base("embeddable", x, y, w, h, frame, stroke="transparent", strokeWidth=0, link=f"osi4iot://panel/{panel_id}")


def title(f, X, Y, value, sub=None):
    text(X + 80, Y + 40, value, 52, f, INK)
    if sub:
        text(X + 82, Y + 112, sub, 26, f, MUTED)


# --- drawings of the bars

def node_circle(cx, cy, n, f):
    ellipse(cx - 22, cy - 22, 44, 44, f, stroke=INK, bg="#ffffff", strokeWidth=2)
    text(cx - 8, cy - 17, str(n), 26, f, INK, width=18)


def wall(x, cy, f):
    line([[x, cy - 70], [x, cy + 70]], f, width=4)
    for k in range(8):
        y0 = cy - 70 + k * 18
        line([[x, y0], [x - 22, y0 + 22]], f, width=2)


def q_arrows(x0, x1, cy, f, label_x):
    x = x0 + 30
    while x + 40 < x1 - 20:
        line([[x, cy - 34], [x + 40, cy - 34]], f, stroke=AMBER, arrow=True, width=2)
        x += 75
    tex(label_x, cy - 92, "q", 34, f, AMBER)


def p_arrow(x, cy, f):
    line([[x + 24, cy], [x + 170, cy]], f, stroke=RED, arrow=True, width=4)
    tex(x + 120, cy - 60, "P", 34, f, RED)


def dimension(x0, x1, y, label, f):
    line([[x0, y], [x1, y]], f, stroke=MUTED, width=2)
    for x in (x0, x1):
        line([[x, y - 18], [x, y + 18]], f, stroke=MUTED, width=2)
    tex((x0 + x1) / 2 - 8, y + 14, label, 28, f, MUTED)


def spring(x0, x1, cy, f):
    pts = [[x0, cy], [x0 + 20, cy]]
    n = 8
    span = (x1 - 20) - (x0 + 20)
    for k in range(1, n + 1):
        pts.append([x0 + 20 + span * (k - 0.5) / n, cy + (-16 if k % 2 else 16)])
    pts += [[x1 - 20, cy], [x1, cy]]
    line(pts, f, stroke=VIOLET, width=3)


# 1 Title
f, X, Y = frame(0, "1 Cover")
text(X + 80, Y + 170, "The principle of minimum\ntotal potential energy", 76, f, INK)
text(X + 84, Y + 390, "Continuum mechanics · from the continuum to the finite element method", 30, f, MUTED)
text(X + 84, Y + 450, "Two bar examples with surfaces Π(u) and a cantilever in plane stress, interactive", 30, f, BLUE)
# a bowl and a ball at its bottom
bowl = [[X + 1000 + t, Y + 780 - 0.0028 * (260 ** 2 - (t - 260) ** 2)] for t in range(0, 521, 20)]
bowl = [[px, 2 * (Y + 780) - py - 189 * 2 + 189] for px, py in bowl]
line(bowl, f, stroke=BLUE, width=4, smooth=True)
ellipse(X + 1240, Y + 752, 40, 40, f, stroke=RED, bg=RED)
line([[X + 980, Y + 830], [X + 1540, Y + 830]], f, stroke=MUTED, arrow=True)
line([[X + 990, Y + 840], [X + 990, Y + 560]], f, stroke=MUTED, arrow=True)
tex(X + 1520, Y + 838, r"u", 30, f, MUTED)
tex(X + 950, Y + 548, r"\Pi", 34, f, MUTED)
tex(X + 1290, Y + 758, r"\mathbf u^*:\ \text{equilibrium}", 26, f, RED)
text(X + 84, Y + 800, "Move on with ◀ ▶, the arrows or PageUp / PageDown", 24, f, MUTED)

# 2 Total potential energy
f, X, Y = frame(1, "2 Total potential energy")
title(f, X, Y, "Total potential energy of an elastic solid")
tex(X + 82, Y + 118, r"\text{Solid }\Omega\text{ with boundary }\Gamma=\Gamma_u\cup\Gamma_t:\ \text{displacements prescribed on }\Gamma_u,\ \text{tractions }\bar{\mathbf t}\text{ on }\Gamma_t,\ \text{body forces }\mathbf b", 26, f, MUTED)
tex(X + 80, Y + 210, r"\Pi[\mathbf u]=U[\mathbf u]-W[\mathbf u]", 56, f, BLUE)
card(X + 80, Y + 330, 900, 170, f, GREEN, "Strain energy",
     r"U[\mathbf u]=\frac12\int_\Omega\boldsymbol\sigma:\boldsymbol\varepsilon\,d\Omega=\frac12\int_\Omega\boldsymbol\varepsilon:\mathbb C:\boldsymbol\varepsilon\,d\Omega,\qquad\boldsymbol\varepsilon=\tfrac12\left(\nabla\mathbf u+\nabla\mathbf u^{T}\right)")
card(X + 80, Y + 530, 900, 170, f, AMBER, "Potential of the loads (they do not depend on u)",
     r"W[\mathbf u]=\int_\Omega\mathbf b\cdot\mathbf u\,d\Omega+\int_{\Gamma_t}\bar{\mathbf t}\cdot\mathbf u\,d\Gamma")
tex(X + 80, Y + 735, r"\text{Kinematically admissible field: }\mathbf u\text{ continuous, with finite energy and }\mathbf u=\bar{\mathbf u}\text{ on }\Gamma_u", 26, f, INK)
tex(X + 80, Y + 785, r"\Pi\text{ is a functional: it gives a number (J) to each admissible field}", 26, f, INK)
# the solid
ellipse(X + 1080, Y + 300, 420, 300, f, stroke=INK, bg="#e7f5ff", strokeWidth=3)
for k in range(7):
    line([[X + 1080 + 6, Y + 380 + k * 22], [X + 1060, Y + 396 + k * 22]], f, width=2)
line([[X + 1086, Y + 370], [X + 1086, Y + 530]], f, width=4)
tex(X + 1005, Y + 436, r"\Gamma_u", 32, f, INK)
for k in range(4):
    line([[X + 1460 + k * 6, Y + 340 + k * 60], [X + 1540 + k * 6, Y + 320 + k * 60]], f, stroke=AMBER, arrow=True, width=3)
tex(X + 1440, Y + 262, r"\bar{\mathbf t}\ (\Gamma_t)", 30, f, AMBER)
line([[X + 1290, Y + 420], [X + 1290, Y + 520]], f, stroke=GREEN, arrow=True, width=3)
tex(X + 1305, Y + 462, r"\mathbf b", 32, f, GREEN)
tex(X + 1250, Y + 352, r"\Omega", 42, f, INK)

# 3 The principle
f, X, Y = frame(2, "3 The principle")
title(f, X, Y, "The principle of minimum total potential energy")
rect(X + 80, Y + 145, 1440, 165, f, stroke=BLUE, bg="#e7f5ff")
text(X + 110, Y + 170, "Of all the kinematically admissible fields, the one that satisfies equilibrium\n"
                        "makes the total potential energy stationary; if the material is elastic\n"
                        "and stable, it is a minimum.", 30, f, INK)
text(X + 80, Y + 335, "First variation", 30, f, GREEN)
tex(X + 110, Y + 380, r"\delta\Pi=\int_\Omega\boldsymbol\sigma:\delta\boldsymbol\varepsilon\,d\Omega-\int_\Omega\mathbf b\cdot\delta\mathbf u\,d\Omega-\int_{\Gamma_t}\bar{\mathbf t}\cdot\delta\mathbf u\,d\Gamma=0\quad\Longleftrightarrow\quad\text{Virtual Work}", 28, f, INK)
tex(X + 110, Y + 455, r"\Longrightarrow\quad\nabla\cdot\boldsymbol\sigma+\mathbf b=\mathbf 0\ \text{ in }\Omega,\qquad\boldsymbol\sigma\,\mathbf n=\bar{\mathbf t}\ \text{ on }\Gamma_t\qquad\text{(Euler–Lagrange: equilibrium)}", 28, f, INK)
text(X + 80, Y + 515, "Second variation", 30, f, AMBER)
tex(X + 110, Y + 560, r"\delta^2\Pi=\int_\Omega\delta\boldsymbol\varepsilon:\mathbb C:\delta\boldsymbol\varepsilon\,d\Omega>0\quad(\mathbb C\ \text{positive definite})\quad\Longrightarrow\quad\text{minimum}", 28, f, INK)
tex(X + 110, Y + 625, r"\text{Unique if }\Gamma_u\text{ prevents the rigid body motions (otherwise }\delta\boldsymbol\varepsilon=\mathbf 0\text{ with }\delta\mathbf u\neq\mathbf 0)", 26, f, INK)
text(X + 80, Y + 680, "At equilibrium (Clapeyron)", 30, f, VIOLET)
tex(X + 110, Y + 725, r"U[\mathbf u^*]=\tfrac12W[\mathbf u^*]\quad\Longrightarrow\quad\Pi[\mathbf u^*]=-U[\mathbf u^*]=-\tfrac12W[\mathbf u^*]<0", 28, f, INK)
text(X + 80, Y + 800, "It is the basis of the displacement FEM: Π is minimised in a space of finite dimension.", 24, f, MUTED)

# 4 Bars and finite elements
f, X, Y = frame(3, "4 Bar and finite elements")
title(f, X, Y, "A bar in tension and finite elements")
tex(X + 82, Y + 112, r"\varepsilon=\frac{du}{dx},\qquad N=EA\,\frac{du}{dx}", 26, f, MUTED)
tex(X + 80, Y + 190, r"\Pi[u]=\int_0^{\ell}\tfrac12\,EA\,(u')^2\,dx-\int_0^{\ell}q\,u\,dx-\sum_i P_i\,u(x_i)", 40, f, BLUE)
card(X + 80, Y + 310, 700, 250, f, GREEN, "Linear element of length L",
     r"\begin{gathered}u(x)=N_1(x)\,u_i+N_2(x)\,u_j\\[6pt]\mathbf k_e=\frac{EA}{L}\begin{bmatrix}1&-1\\-1&1\end{bmatrix},\qquad\mathbf f_e=\frac{qL}{2}\begin{bmatrix}1\\1\end{bmatrix}\end{gathered}")
card(X + 820, Y + 310, 700, 250, f, AMBER, "Assembling",
     r"\begin{gathered}\Pi(\mathbf u)=\tfrac12\,\mathbf u^{T}\mathbf K\,\mathbf u-\mathbf f^{T}\mathbf u\\[6pt]\text{a quadratic function of the}\\\text{nodal displacements }\mathbf u\end{gathered}")
tex(X + 80, Y + 600, r"\frac{\partial\Pi}{\partial\mathbf u}=\mathbf K\,\mathbf u-\mathbf f=\mathbf 0\quad\Longrightarrow\quad\mathbf K\,\mathbf u=\mathbf f", 40, f, INK)
tex(X + 80, Y + 700, r"\nabla^2\Pi=\mathbf K:\quad\Pi\ \text{has a unique minimum}\iff\mathbf K\ \text{positive definite (eigenvalues}>0)", 30, f, RED)
text(X + 80, Y + 785, "With two unknowns, Π(u) is a surface: its shape tells whether there is equilibrium and whether it is unique.", 26, f, MUTED)

# 5 Example 1: the problem
f, X, Y = frame(4, "5 Example 1 · The problem")
title(f, X, Y, "Example 1 · A fixed bar with two elements")
X0, CY = X + 220, Y + 280
wall(X0 - 22, CY, f)
line([[X0, CY], [X0 + 800, CY]], f, width=6)
q_arrows(X0, X0 + 800, CY, f, X0 + 390)
for n, dx in ((1, 0), (2, 400), (3, 800)):
    node_circle(X0 + dx, CY, n, f)
p_arrow(X0 + 800, CY, f)
dimension(X0, X0 + 400, CY + 90, "L", f)
dimension(X0 + 400, X0 + 800, CY + 90, "L", f)
tex(X0 + 1000, CY - 18, r"EA=\text{const}", 32, f, INK)
tex(X + 80, Y + 440, r"u_1=0\ \text{(fixed end)},\qquad k=\frac{EA}{L}", 28, f, MUTED)
tex(X + 80, Y + 505, r"\Pi(u_2,u_3)=\tfrac12\,k\,u_2^2+\tfrac12\,k\,(u_3-u_2)^2-qL\,u_2-\left(\tfrac{qL}{2}+P\right)u_3", 36, f, BLUE)
tex(X + 80, Y + 575, r"\mathbf K=k\begin{bmatrix}2&-1\\-1&1\end{bmatrix},\qquad\mathbf f=\begin{bmatrix}qL\\qL/2+P\end{bmatrix},\qquad\det\mathbf K=k^2>0\ \Longrightarrow\ \text{elliptic paraboloid}", 28, f, INK)
tex(X + 80, Y + 680, r"u_2^*=\frac{PL+\frac32\,qL^2}{EA},\qquad u_3^*=\frac{2PL+2qL^2}{EA},\qquad\Pi^*=-\tfrac12\,\mathbf f^{T}\mathbf u^*", 30, f, GREEN)
tex(X + 80, Y + 775, r"\text{At the nodes they equal the exact solution}\quad u(x)=\frac{(P+2qL)\,x-q\,x^2/2}{EA}", 26, f, INK)
text(X + 80, Y + 850, "Units: EA in kN, L in m, P in kN, q in kN/m;  u in mm;  Π in J (= kN·mm)", 22, f, MUTED)
F5 = f

# 6 Example 1: the surface
f, X, Y = frame(5, "6 Example 1 · The surface")
F6 = f
text(X + 60, Y + 24, "Example 1 · Π(u₂, u₃): a single minimum", 44, f, INK)
text(X + 62, Y + 90, "{{dtm2sim.result}}", 26, f, BLUE, width=1450)
text(X + 1080, Y + 44, "Start simulation and move the parameters", 22, f, MUTED)
panel_el("ex1-surface", X + 60, Y + 140, 880, 730, f)
panel_el("ex1-simulator", X + 970, Y + 140, 570, 420, f)
panel_el("ex1-exact", X + 970, Y + 580, 570, 290, f)

# 7 Example 2: the problem
f, X, Y = frame(6, "7 Example 2 · The problem")
title(f, X, Y, "Example 2 · A bar held by a spring kr")
X0, CY = X + 380, Y + 280
wall(X0 - 190, CY, f)
spring(X0 - 190, X0 - 22, CY, f)
tex(X0 - 140, CY - 80, r"k_r", 34, f, VIOLET)
line([[X0, CY], [X0 + 600, CY]], f, width=6)
q_arrows(X0, X0 + 600, CY, f, X0 + 290)
node_circle(X0, CY, 1, f)
node_circle(X0 + 600, CY, 2, f)
p_arrow(X0 + 600, CY, f)
dimension(X0, X0 + 600, CY + 90, "L", f)
tex(X0 + 860, CY - 18, r"EA=\text{const}", 32, f, INK)
tex(X + 80, Y + 450, r"\Pi(u_1,u_2)=\tfrac12\,k_r\,u_1^2+\tfrac12\,k\,(u_2-u_1)^2-\tfrac{qL}{2}\,u_1-\left(\tfrac{qL}{2}+P\right)u_2", 36, f, BLUE)
tex(X + 80, Y + 525, r"\mathbf K=\begin{bmatrix}k_r+k&-k\\-k&k\end{bmatrix},\qquad\mathbf f=\begin{bmatrix}qL/2\\qL/2+P\end{bmatrix},\qquad\det\mathbf K=k_r\,k", 28, f, INK)
tex(X + 80, Y + 630, r"k_r>0:\quad u_1^*=\frac{qL+P}{k_r},\qquad u_2^*=u_1^*+\frac{(qL/2+P)\,L}{EA}", 30, f, GREEN)
tex(X + 80, Y + 730, r"k_r\to0:\ u_1^*\to\infty;\qquad k_r=0:\ \det\mathbf K=0\ \Longrightarrow\ \text{is there a minimum?}", 30, f, RED)
text(X + 80, Y + 830, "Units: EA in kN, L in m, P in kN, q in kN/m, kr in kN/mm;  u in mm;  Π in J (= kN·mm)", 22, f, MUTED)

# 8 Example 2: the surface
f, X, Y = frame(7, "8 Example 2 · The surface")
F8 = f
text(X + 60, Y + 24, "Example 2 · Π(u₁, u₂): lower kr down to 0", 44, f, INK)
text(X + 62, Y + 90, "{{dtm2sim.result}}   ·   det K = {{dtm2sim.detK|3}}", 26, f, BLUE, width=1450)
text(X + 1080, Y + 44, "Start simulation and lower kr down to 0", 22, f, MUTED)
panel_el("ex2-surface", X + 60, Y + 140, 880, 730, f)
panel_el("ex2-simulator", X + 970, Y + 140, 570, 470, f)
panel_el("ex2-valley", X + 970, Y + 630, 570, 240, f)

# 9 kr -> 0
f, X, Y = frame(8, "9 When kr tends to 0")
F9 = f
title(f, X, Y, "When kr → 0: the surface loses its minimum")
panel_el("ex2-contours-kr", X + 80, Y + 130, 700, 430, f)
panel_el("ex2-contours-0", X + 820, Y + 130, 700, 430, f)
for k, line_tex in enumerate([
    r"\bullet\ \ \mathbf K\ \text{is singular: its null vector }(1,1)\text{ is the rigid body motion}",
    r"\bullet\ \ \text{Along }u_1=u_2=t:\quad\Pi(t,t)=\tfrac12\,k_r\,t^2-(qL+P)\,t",
    r"\bullet\ \ k_r=0\ \text{ and }\ qL+P>0:\ \ \Pi\ \text{decreases without limit}\ \rightarrow\ \text{no minimum (unbalanced loads)}",
    r"\bullet\ \ k_r=0\ \text{ and }\ qL+P=0:\ \ \text{a horizontal valley}\ \rightarrow\ \text{infinitely many minima (no uniqueness)}",
]):
    tex(X + 80, Y + 590 + k * 48, line_tex, 26, f, INK)
text(X + 80, Y + 800, "The closed contours (ellipses) open up: the valley tilts and the minimum goes to infinity.", 26, f, RED)

# 10 Conclusions
f, X, Y = frame(12, "13 Conclusions")
title(f, X, Y, "Conclusions")
for k, line_tex in enumerate([
    r"\bullet\ \ \text{Equilibrium minimises the total potential energy among the admissible fields}",
    r"\bullet\ \ \delta\Pi=0\ \text{ is the Principle of Virtual Work; }\ \delta^2\Pi>0\text{: it is a minimum}",
    r"\bullet\ \ \text{Discretised: }\ \Pi(\mathbf u)=\tfrac12\,\mathbf u^{T}\mathbf K\,\mathbf u-\mathbf f^{T}\mathbf u\ \text{ and its minimum is the solution of }\ \mathbf K\,\mathbf u=\mathbf f",
    r"\bullet\ \ \text{The stiffness matrix is the Hessian of }\Pi\text{: its shape is that of the surface}",
    r"\bullet\ \ \text{Without enough boundary conditions }\mathbf K\text{ is singular: no minimum (or not unique)}",
    r"\bullet\ \ \text{At the minimum: }\ \Pi^*=-U^*=-\tfrac12\,W^*",
    r"\bullet\ \ \text{In 2D it is the same: }\ K_{ir}=\dfrac{\partial^2\Pi}{\partial a_i\,\partial a_r}=\int_A B_{ki}\,D_{kl}\,B_{lr}\,t\,dA\ \text{ (the Hessian of }\Pi(\mathbf a))",
]):
    tex(X + 80, Y + 160 + k * 96, line_tex, 32, f, INK)

# --- Frames 10 to 12: two-dimensional solids in plane stress (drawn after the conclusions, so that the elements of
# frames 1 to 10 keep their ids; the canvas orders the frames by their names)

# 10 Pi in Voigt notation
f, X, Y = frame(9, "10 2D solids · Voigt notation")
title(f, X, Y, "Two-dimensional solids: Π in Voigt notation", "Stresses and strains as vectors of 3 components; summation over repeated indices")
card(X + 80, Y + 170, 700, 250, f, GREEN, "Voigt vectors",
     r"\begin{gathered}\boldsymbol\varepsilon=\begin{bmatrix}\varepsilon_x\\\varepsilon_y\\\gamma_{xy}\end{bmatrix}=\begin{bmatrix}\partial_x&0\\0&\partial_y\\\partial_y&\partial_x\end{bmatrix}\begin{bmatrix}u\\v\end{bmatrix},\qquad\boldsymbol\sigma=\begin{bmatrix}\sigma_x\\\sigma_y\\\tau_{xy}\end{bmatrix}\end{gathered}", 24)
card(X + 820, Y + 170, 700, 250, f, AMBER, "Plane stress: σ = D ε",
     r"\mathbf D=\frac{E}{1-\nu^2}\begin{bmatrix}1&\nu&0\\\nu&1&0\\0&0&\frac{1-\nu}{2}\end{bmatrix},\qquad D_{kl}=D_{lk}", 24)
tex(X + 80, Y + 450, r"\sigma_z=\tau_{xz}=\tau_{yz}=0,\qquad d\Omega=t\,dA,\qquad d\Gamma=t\,ds\qquad(t:\ \text{thickness})", 26, f, MUTED)
text(X + 80, Y + 510, "Total potential energy", 30, f, BLUE)
tex(X + 110, Y + 560, r"\Pi=U-W=\int_A\tfrac12\,\boldsymbol\varepsilon^{T}\mathbf D\,\boldsymbol\varepsilon\;t\,dA-\int_A\mathbf u^{T}\mathbf b\;t\,dA-\int_{\Gamma_t}\mathbf u^{T}\bar{\mathbf t}\;t\,ds", 34, f, BLUE)
text(X + 80, Y + 665, "With indices (k, l = 1…3 Voigt components; j = 1, 2 directions)", 30, f, VIOLET)
tex(X + 110, Y + 715, r"\Pi=\int_A\tfrac12\,\varepsilon_k\,D_{kl}\,\varepsilon_l\;t\,dA-\int_A u_j\,b_j\;t\,dA-\int_{\Gamma_t}u_j\,\bar t_j\;t\,ds", 34, f, INK)

# 11 From dPi/da_i to K a = f
f, X, Y = frame(10, "11 2D solids · derivative with respect to a")
title(f, X, Y, "Differentiating Π with respect to nodal displacements")
tex(X + 80, Y + 140, r"\mathbf u=\mathbf N\,\mathbf a\ \Rightarrow\ u_j=N_{jp}\,a_p,\qquad\boldsymbol\varepsilon=\mathbf B\,\mathbf a\ \Rightarrow\ \varepsilon_k=B_{kp}\,a_p\qquad(\mathbf a:\ \text{displacements of the nodes})", 28, f, MUTED)
tex(X + 80, Y + 205, r"U=\int_A\tfrac12\,\varepsilon_k\,D_{kl}\,\varepsilon_l\,t\,dA=\int_A\tfrac12\,B_{kp}\,a_p\,D_{kl}\,B_{lr}\,a_r\,t\,dA", 32, f, BLUE)
tex(X + 80, Y + 290, r"\frac{\partial U}{\partial a_i}=\int_A\tfrac12\left(B_{ki}\,D_{kl}\,B_{lr}\,a_r+B_{kp}\,a_p\,D_{kl}\,B_{li}\right)t\,dA=\underbrace{\int_A B_{ki}\,D_{kl}\,B_{lr}\,t\,dA}_{K_{ir}}\;a_r", 30, f, INK)
tex(X + 80, Y + 420, r"\frac{\partial W}{\partial a_i}=\underbrace{\int_A N_{ji}\,b_j\,t\,dA+\int_{\Gamma_t}N_{ji}\,\bar t_j\,t\,ds}_{f_i}\qquad\left(\frac{\partial a_p}{\partial a_i}=\delta_{pi},\ \ D_{kl}=D_{lk}\right)", 28, f, INK)
card(X + 80, Y + 565, 760, 200, f, GREEN, "The minimum of Π",
     r"\begin{gathered}\frac{\partial\Pi}{\partial a_i}=K_{ir}\,a_r-f_i=0\ \Longrightarrow\ \mathbf K\,\mathbf a=\mathbf f\\[6pt]\mathbf K=\int_A\mathbf B^{T}\mathbf D\,\mathbf B\,t\,dA,\quad\mathbf f=\int_A\mathbf N^{T}\mathbf b\,t\,dA+\int_{\Gamma_t}\mathbf N^{T}\bar{\mathbf t}\,t\,ds\end{gathered}", 24)
text(X + 80, Y + 785, "3-node triangle (CST): linear N, constant B", 28, f, VIOLET)
tex(X + 80, Y + 828, r"\mathbf K_e=t\,A_e\,\mathbf B^{T}\mathbf D\,\mathbf B\quad(6\times6),\qquad\mathbf a_e=[a_1\ \ldots\ a_6]^{T}", 28, f, BLUE)
# the triangle and its six degrees of freedom a1 ... a6
TX, TY = X + 1150, Y + 830
corners = [(TX, TY), (TX + 280, TY - 40), (TX + 100, TY - 200)]
line(corners + [corners[0]], f, stroke=INK, width=3)
for n, (cx, cy) in enumerate(corners, 1):
    line([[cx, cy], [cx + 70, cy]], f, stroke=RED, arrow=True, width=2)
    line([[cx, cy], [cx, cy - 70]], f, stroke=RED, arrow=True, width=2)
    node_circle(cx, cy, n, f)
    tex(cx + 74, cy - 14, f"a_{{{2 * n - 1}}}", 24, f, RED)
    tex(cx + 8, cy - 100, f"a_{{{2 * n}}}", 24, f, RED)

# 12 The cantilever in plane stress (simulator)
f, X, Y = frame(11, "12 2D solids · cantilever")
F12 = f
text(X + 60, Y + 24, "A fixed cantilever in plane stress · 3-node triangles", 40, f, INK)
text(X + 62, Y + 82, "δ = {{dtm2sim.cantilever.deflection|3}} mm  (beam: {{dtm2sim.cantilever.beamT|3}} mm, {{dtm2sim.cantilever.error|1}} %)   ·   "
     "Π* = {{dtm2sim.cantilever.Pi|2}} J   ·   |u*| = {{dtm2sim.cantilever.U|2}} mm   ·   σvm max = {{dtm2sim.cantilever.vonMises|1}} MPa",
     24, f, BLUE, width=1480)
text(X + 62, Y + 118, "{{dtm2sim.cantilever.elements}} triangles · {{dtm2sim.cantilever.dof}} DOF · Choose the values and press Calculate",
     22, f, MUTED, width=1100)
panel_el("m-3d", X + 60, Y + 160, 900, 400, f)
panel_el("m-energy", X + 60, Y + 580, 900, 290, f)
panel_el("m-simulator", X + 990, Y + 160, 550, 420, f)
tex(X + 990, Y + 600, r"P=q\,h,\qquad I=\frac{t\,h^3}{12},\qquad G=\frac{E}{2(1+\nu)},\qquad\nu=0.3", 22, f, MUTED)
tex(X + 990, Y + 660, r"\delta_{beam}=\frac{P\,L^3}{3EI}+\frac{P\,L}{\frac56\,G\,t\,h}", 26, f, INK)
tex(X + 990, Y + 750, r"\mathbf u=s\,\hat{\mathbf u},\ \ \hat{\mathbf u}=\frac{\mathbf u^*}{|\mathbf u^*|}:\quad\Pi(s)=\frac{W^*}{2}\Big(\frac{s}{|\mathbf u^*|}\Big)^2-W^*\,\frac{s}{|\mathbf u^*|}", 22, f, INK)
tex(X + 990, Y + 830, r"W^*=\mathbf f^{T}\mathbf u^*,\qquad\text{minimum at }s=|\mathbf u^*|:\ \Pi^*=-\tfrac12W^*", 22, f, GREEN)
close_frames()
render_tex()

# Adjustments made by hand in the platform (the export of 2026-11-25), kept here so that the build gives the same
# presentation: the ball of the title's bowl and its label (frame 1), the lines and arrows of the solid (frame 2).
ADJUSTED = {
    # the export of 2026-12-07: the card "The minimum of Π" of frame 11, a little larger
    "l6ax2zvAyM8wiAcy": {"width": 762.2222222222226, "height": 208.88888888888886},
    "RWBJG9encC4davDs": {"x": 1241.1111111111113, "y": 767.5555555555555, "width": 27.77777777777783, "height": 27.77777777777783},
    "ftHKrmUeUKjuZSib": {"x": 1282.2222222222224, "y": 790.2222222222222},
    **{i: {"x": 2879} for i in ("cVE4RLpMS3EDQnrV", "rLRwyyXevrSM1XYE", "Bo1xoUKutZkS8vjp", "ZWKAg2aYsWkbiPJX",
                                "ujzTp2xeuREAscXV", "4vpetpGJDHOzkXlf", "CwQa1QXA9GMrcYPJ", "wyrGEgb6Pam3UcsA")},
    "X9CIskvb51Yn0NPt": {"x": 3247.777777777778, "y": 344.4444444444444},
    "5DJRxqJeL969THfC": {"x": 3288.2222222222217, "y": 388.8888888888889},
    "TiWtku3TEO0cYQmC": {"x": 3303.1111111111113, "y": 430},
    "Gfw60RdRlfMvQNug": {"x": 3303.5555555555557, "y": 471.1111111111112},
}
_byid = {e["id"]: e for e in elements}
for _id, _vals in ADJUSTED.items():
    _byid[_id].update(_vals)

scene = {
    "type": "excalidraw",
    "version": 2,
    "source": "osi4iot",
    "elements": elements,
    "appState": {"viewBackgroundColor": "#ffffff", "theme": "dark"},
    "files": FILES,
}

# ---------------------------------------------------------------------------------------------------------------
# Viewer configuration: one slide with the canvas; the panels of the examples in their frames (frame: their scope)

D = DEFAULTS


def live(name, value=None):
    # a parameter of a formula: the value of its frame's answer (dtm2sim), the default until the first one
    return {"name": name, "value": D[name] if value is None else value, "topicRef": "dtm2sim", "path": name}


def bowl(cx, cy, pi_min, k, m):
    # as the pipeline's bowl(): the cap of the bowl drawn and the window that holds it
    depth = max(2 * abs(pi_min), 0.5 * k)
    hx = m * (2 * depth / k) ** 0.5
    hy = m * (4 * depth / k) ** 0.5
    return round(pi_min + depth, 4), {"xMin": round(cx - hx, 3), "xMax": round(cx + hx, 3), "yMin": round(cy - hy, 3), "yMax": round(cy + hy, 3)}


k0 = D["EA"] / (1000 * D["L"])
_f2, _f3 = D["q"] * D["L"], D["q"] * D["L"] / 2 + D["P"]
_u2 = (_f2 + _f3) / k0
_u3 = _u2 + _f3 / k0
CAP1, WIN1 = bowl(_u2, _u3, -0.5 * (_f2 * _u2 + _f3 * _u3), k0, 1.08)
_g1, _g2 = D["q"] * D["L"] / 2, D["q"] * D["L"] / 2 + D["P"]
_r1 = (_g1 + _g2) / k0
_r2 = _r1 + _g2 / k0
CAP2, WIN2 = bowl(_r1, _r2, -0.5 * (_g1 * _r1 + _g2 * _r2), k0, 1.8)
print("defaults", CAP1, WIN1, CAP2, WIN2)


def data_chart(id_, title_, x, y, w, h, data, frame_):
    return {"id": id_, "type": "dataChart", "title": title_, "x": x, "y": y, "w": w, "h": h, "data": data, "frame": frame_}


K = "EA/(1000*L)"
# the window of the axes: that of the answer of the frame (dtm2sim.window), the defaults' until it arrives
RANGE = {"topicRef": "dtm2sim", "path": "window"}
PI1 = f"0.5*{K}*x^2 + 0.5*{K}*(y-x)^2 - q*L*x - (q*L/2+P)*y"
PI2 = f"0.5*kr*x^2 + 0.5*{K}*(y-x)^2 - q*L/2*x - (q*L/2+P)*y"
# drawn only where Pi <= cap (clipAbove): the bowl with its rim, as a textbook drawing
EX1 = PI1
EX2 = PI2
SURF = {"steps": 150, "colors": "viridis", "wireframe": False, "opacity": 1, "zLabel": "Π (J)"}

panels = [
    data_chart("ex1-surface", "Π(u₂, u₃) — example 1", 1, 1, 22, 22, {
        "kind": "surface",
        "surface": {"mode": "function", "expression": EX1, "params": [live("EA"), live("L"), live("P"), live("q"), live("cap", CAP1)],
                    **WIN1, "range": RANGE, "clipAbove": "cap", "xLabel": "u₂ (mm)", "yLabel": "u₃ (mm)", **SURF}}, F6),
    {"id": "ex1-simulator", "type": "simulator", "title": "Parameters of example 1", "x": 24, "y": 1, "w": 12, "h": 12,
     "format": FORMAT_1, "frame": F6},
    data_chart("ex1-exact", "u(x): exact solution and FEM nodes", 24, 14, 12, 9, {
        "kind": "xy",
        "series": [
            {"source": "@formula", "name": "Exact", "style": "line", "color": "#5794f2",
             "formula": {"expression": "1000*L*((P+2*q*L)*x - q*L*x^2/2)/EA", "params": [live("EA"), live("L"), live("P"), live("q")],
                         "xMin": 0, "xMax": 2, "points": 100}},
            {"source": "dtm2sim", "x": "fem.*.xi", "y": "fem.*.u", "name": "FEM (nodes)", "style": "line", "color": "#f2495c"},
        ],
        "xLabel": "x / L", "yLabel": "u (mm)", "legend": True}, F6),
    data_chart("ex2-surface", "Π(u₁, u₂) — example 2", 1, 24, 22, 22, {
        "kind": "surface",
        "surface": {"mode": "function", "expression": EX2, "params": [live("EA"), live("L"), live("P"), live("q"), live("kr"), live("cap", CAP2)],
                    **WIN2, "range": RANGE, "clipAbove": "cap", "xLabel": "u₁ (mm)", "yLabel": "u₂ (mm)", **SURF}}, F8),
    {"id": "ex2-simulator", "type": "simulator", "title": "Parameters of example 2", "x": 24, "y": 24, "w": 12, "h": 12,
     "format": FORMAT_2, "frame": F8},
    data_chart("ex2-valley", "Π along the bottom of the valley, u₂ = u₁ + (qL/2+P)/k", 24, 37, 12, 9, {
        "kind": "xy",
        "series": [
            {"source": "@formula", "name": "Π(u₁) in the valley", "style": "line", "color": "#b877d9",
             "formula": {"expression": f"0.5*kr*x^2 - (q*L+P)*x - (q*L/2+P)^2/(2*{K})",
                         "params": [live("EA"), live("L"), live("P"), live("q"), live("kr")], "xMin": WIN2["xMin"], "xMax": WIN2["xMax"], "range": RANGE, "points": 160}},
        ],
        "xLabel": "u₁ (mm)", "yLabel": "Π (J)", "legend": False}, F8),
]


def fixed(name, value):
    return {"name": name, "value": value}


for pid, kr_value, x in (("ex2-contours-kr", 2, 37), ("ex2-contours-0", 0, 42)):
    label = "kr = 2 kN/mm: a minimum" if kr_value else "kr = 0: no minimum"
    panels.append(data_chart(pid, f"Π with {label}", x, 1, 5, 6, {
        "kind": "heatmap",
        "surface": {"mode": "function", "expression": EX2,
                    "params": [fixed("EA", 2000), fixed("L", 1), fixed("P", 10), fixed("q", 10), fixed("kr", kr_value), fixed("cap", CAP2)],
                    **WIN2, "steps": 100, "clipAbove": "cap", "xLabel": "u₁ (mm)", "yLabel": "u₂ (mm)",
                    "zLabel": "Π (J)", "colors": "turbo",
                    # the open contours of kr = 0 (added in the platform)
                    **({} if kr_value else {"contours": True, "contourLevels": 12})}}, F9))

panels += [
    {"id": "m-simulator", "type": "simulator", "title": "Cantilever: press Calculate", "x": 37, "y": 8, "w": 11, "h": 14,
     "format": FORMAT_3, "frame": F12},
    {"id": "m-3d", "type": "model", "title": "Cantilever · plane stress (TR03)", "x": 1, "y": 34, "w": 22, "h": 14, "frame": F12},
    data_chart("m-energy", "Π along the solution: u = s·u*/|u*|", 24, 34, 12, 14, {
        "kind": "xy",
        "series": [
            {"source": "dtm2sim", "x": "cantilever.s", "y": "cantilever.pis", "name": "Π(s)", "style": "line", "color": "#5794f2"},
            {"source": "dtm2sim", "x": "cantilever.sMin", "y": "cantilever.piMin", "name": "minimum: |u*|, Π*", "style": "scatter", "color": "#f2495c"},
        ],
        "xLabel": "|u| (mm)", "yLabel": "Π (J)", "legend": True, "rescale": True}, F12),
]

slide = {"id": "energy", "title": "Total potential energy", "tag": "Continuum mechanics", "canvas": {"style": "clean"},
         "panels": panels}
config = {
    "format": "osi4iot-viewer-config",
    "version": 1,
    "exportedAt": "2026-11-24T22:00:00.000Z",
    "source": {"description": "Principle of minimum total potential energy"},
    "layout": {"version": 2, "time": {"from": "now-15m", "to": "now", "refresh": "5s"}, "simulatorPlaced": True, "slides": [slide]},
}

# ---------------------------------------------------------------------------------------------------------------
# The zip of all the viewer data

pkg = io.BytesIO()
with zipfile.ZipFile(pkg, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("viewer_config.json", json.dumps(config, ensure_ascii=False, indent=2))

# The initial 3D model of frame 12, as fem.SaveToSlide saves it (fem_<version>.glb and .json): made by fem_viewer
# (go run, with the platform's go.fem) with the default values of its simulator. What its button calculates (fem.ViewerUpdate)
# replaces it for who pressed it.
def cantilever_model():
    import hashlib
    import subprocess
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        with open(f"{d}/payload.json", "w") as fh:
            json.dump(CANTILEVER, fh)
        env = dict(os.environ, GOFLAGS="-mod=mod")
        subprocess.run(["go", "run", ".", os.path.abspath("nodes/cantilever.js"), f"{d}/payload.json", d], check=True,
                       cwd=os.path.join(HERE, "fem_viewer"), env=env)
        with open(f"{d}/model.glb", "rb") as fh:
            glb = fh.read()
        with open(f"{d}/results.json", "rb") as fh:
            results = fh.read()
    version = hashlib.sha256(glb + results).hexdigest()[:16]
    return f"fem_{version}", glb, results


MODEL_NAME, MODEL_GLB, MODEL_RESULTS = cantilever_model()
SCOPE12 = f"energy:{F12}"
FOLDER12 = f"slides/energy/frames/{F12}"

manifest = {
    "format": "osi4iot-viewer-data",
    "version": 2,
    "digitalTwinUid": "",
    "description": "Principle of minimum total potential energy",
    "created": datetime(2026, 11, 24, 22, 0, tzinfo=timezone.utc).isoformat().replace("+00:00", "Z"),
    "parts": {
        "config": "viewer_config.zip",
        "slides": {"energy": {"canvas": "scene.json"},
                   SCOPE12: {"model": f"{MODEL_NAME}.glb", "fem": [f"{MODEL_NAME}.json"]}},
        "simulator": "simulator_format.json",
        "pipeline": "pipeline.yml",
    },
}

os.makedirs(OUT, exist_ok=True)
with zipfile.ZipFile("viewer_data.zip", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("viewer_config.zip", pkg.getvalue(), compress_type=zipfile.ZIP_STORED)
    z.writestr("slides/energy/canvas/scene.json", json.dumps(scene, ensure_ascii=False))
    z.writestr(f"{FOLDER12}/models/{MODEL_NAME}.glb", MODEL_GLB, compress_type=zipfile.ZIP_STORED)
    z.writestr(f"{FOLDER12}/fem/{MODEL_NAME}.json", MODEL_RESULTS)
    z.writestr("simulator/simulator_format.json", json.dumps(FORMAT_2, indent=2))
    z.writestr("pipeline/pipeline.yml", pipeline_text)
    z.writestr("manifest.json", json.dumps(manifest, indent=2))

with open(f"{OUT}/viewer_config.json", "w", encoding="utf-8") as fh:
    json.dump(config, fh, ensure_ascii=False, indent=2)
with open(f"{OUT}/scene.json", "w", encoding="utf-8") as fh:
    json.dump(scene, fh, ensure_ascii=False)
with open(f"{OUT}/pipeline.yml", "w", encoding="utf-8") as fh:
    fh.write(pipeline_text)
with open(f"{OUT}/bars.js", "w", encoding="utf-8") as fh:
    fh.write(str(bars["settings"]["onMessageScript"]))
print("ok", len(elements), "elements,", len(FRAMES), "frames,", len(panels), "panels")
