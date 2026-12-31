"""Builds viewer_data.zip: a digital twin that presents thermal strains, initial stresses and one-way thermomechanical
coupling in the FEM (3-node triangles) on a Canvas, after slides 27 and 28 of the course's Introduction to the FEM, with four
simulators: three plates with a temperature change (nodes/plate.js) and the wall of a furnace that heats up
(nodes/wall.js), both solved with the platform's go.fem in its pipeline (sim2dtm -> dtm2sim)."""
import hashlib
import io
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

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from pipeline_tabs import action_settings, pipeline_file, tab, with_actions  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
random.seed(20261207)
OUT = "out"
SLIDE = "thermo"


def uid(n=20):
    return "".join(random.choice(string.ascii_letters + string.digits) for _ in range(n))


class Literal(str):
    pass


yaml.add_representer(Literal, lambda d, s: d.represent_scalar("tag:yaml.org,2002:str", s, style="|"))


def param(label, units, lo, hi, default, step):
    return {"label": label, "units": units, "minValue": lo, "maxValue": hi, "defaultValue": default, "step": step}


# ---------------------------------------------------------------------------------------------------------------
# The simulators: each one is told apart by its parameters (nodes/plate.js, nodes/wall.js)

CASE_A = {"dT": 50, "alpha": 12, "E": 210, "L": 2, "h": 0.4}
CASE_B = dict(CASE_A, support=0)
CASE_C = {"dTn": 100, "b": 0.4, "alpha": 12, "E": 210}
WALL = {"Th": 800, "e": 0.25, "hi": 25, "tshow": 6}

P_DT = param("Temperature change ΔT", "°C", -100, 300, 50, 5)
P_ALPHA = param("Expansion coefficient α", "10⁻⁶/°C", 1, 30, 12, 0.5)
P_E = param("Young's modulus E", "GPa", 1, 210, 210, 1)
P_L = param("Length L", "m", 0.5, 5, 2, 0.1)
P_H = param("Depth h", "m", 0.1, 1, 0.4, 0.05)
FORMAT_A = {"dT": P_DT, "alpha": P_ALPHA, "E": P_E, "L": P_L, "h": P_H}
FORMAT_B = dict(FORMAT_A, support=param("Supports: 0 sliders · 1 fixed ends", "", 0, 1, 0, 1))
FORMAT_C = {
    "dTn": param("ΔT of the core", "°C", -100, 300, 100, 5),
    "b": param("Side of the core b/L", "", 0.1, 0.8, 0.4, 0.1),
    "alpha": P_ALPHA,
    "E": P_E,
}
FORMAT_D = {
    "Th": param("Furnace temperature", "°C", 200, 1200, 800, 50),
    "e": param("Wall thickness e", "m", 0.1, 0.5, 0.25, 0.05),
    "hi": param("Inner convection hᵢ", "W/m²K", 5, 100, 25, 5),
    "tshow": param("Instant shown t", "h", 0, 48, 6, 0.5),
}

# ---------------------------------------------------------------------------------------------------------------
# Pipeline: Calculate (an Action per simulator) -> Plates (a, b, c) | Furnace wall -> Publish dtm2sim (the answer keeps the
# "$slide" of the message: it goes back to the frame of the canvas whose button was pressed). The nodes' process(msg) already
# answers with a new message.


def node(name, type_, x, y, settings, wires=None, outputs=1):
    return {"name": name, "nodeUid": uid(), "type": type_, "x": x, "y": y, "numOutputs": outputs, "debug": "off",
            "settings": settings, "wires": [[{"nodeEndUid": u} for u in out] for out in (wires or [])]}


def script(path):
    with open(path, encoding="utf-8") as fh:
        return Literal(fh.read())


comment = node("Thermomechanical problems", "Comment", 40, 20, {
    "comment": "Each simulator frame of the canvas has a button Calculate: an Action node, with the frame's scope in \"$slide\". "
               "Plates answers the three plates with a temperature change (a: dT, b: support, c: dTn) and Wall the "
               "wall of the furnace (Th), with go.fem; the answer (dtm2sim, same scope) carries the results and the "
               "3D model (femModelUpdate), for who pressed the button.",
}, outputs=0)
pub = node("Publish dtm2sim (results)", "Publish", 600, 120, {"publishTo": "Topic reference", "topic": "dtm2sim"}, outputs=0)
plates = node("Plates with ΔT (TR03, plane stress)", "Function", 300, 100, {"onMessageScript": script("nodes/plate.js")}, [[pub["nodeUid"]]])
wall_node = node("Furnace wall (one-way thermomechanical)", "Function", 300, 200, {"onMessageScript": script("nodes/wall.js")}, [[pub["nodeUid"]]])
# the button Calculate of each simulator launches its action
FORMATS = {"a": ("the determinate plate (case a)", FORMAT_A, plates), "b": ("the indeterminate plate (case b)", FORMAT_B, plates),
           "c": ("the plate with a hot core (case c)", FORMAT_C, plates), "wall": ("the wall of the furnace", FORMAT_D, wall_node)}
actions = [node(f"Calculate {what}", "Action", 40, 100 + 80 * i,
                action_settings(f"calculate_{key}", f"Calculates {what} with the values given and shows it.", fmt), [[to["nodeUid"]]])
           for i, (key, (what, fmt, to)) in enumerate(FORMATS.items())]
FORMAT_A, FORMAT_B, FORMAT_C, FORMAT_D = (with_actions(fmt, f"calculate_{key}") for key, (_, fmt, _) in FORMATS.items())
nodes = [comment, *actions, plates, wall_node, pub]
pipeline_text = (
    "# Thermomechanical problems (OSI4IOT) — 2026-12-31\n"
    "# Calculate (the button of the Simulator of each frame) -> Plates | Wall -> Publish dtm2sim (back to that frame).\n"
    + yaml.dump(pipeline_file([tab(uid(), "Calculate", "Operate", nodes)]), allow_unicode=True, sort_keys=False, width=110)
)

# ---------------------------------------------------------------------------------------------------------------
# Canvas: Excalidraw elements (clean lines), one frame per step

elements = []
seed_rng = random.Random(11)
NOW_MS = 1796600000000
FONT = 6  # Nunito (clean)
INK = "#1e1e1e"
MUTED = "#5c636a"
BLUE = "#1971c2"
GREEN = "#2f9e44"
AMBER = "#e8590c"
RED = "#e03131"
VIOLET = "#7048e8"
CARD = "#f1f3f5"
COLD = "#d0ebff"
HOT = "#ffc9c9"
WALLC = "#e9ecef"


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
# drawing that keep their LaTeX, color and size (customData.osi4iotTex), so they are edited in the platform.
TEX = []
FILES = {}
FRONTEND = os.path.normpath(os.path.join(HERE, "..", "..", "images", "frontend", "app"))
RENDER = os.path.normpath(os.path.join(HERE, "..", "render_formulas.ts"))


def tex(x, y, latex, size=28, frame=None, color=INK):
    e = base("image", x, y, 10, 10, frame, stroke="transparent", strokeWidth=1, fileId=None, status="saved", scale=[1, 1], crop=None,
             customData={"osi4iotTex": {"tex": latex, "color": color, "size": size}})
    TEX.append(e)
    return e


def render_tex():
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


def line(points, frame=None, stroke=INK, arrow=False, width=2, dashed=False, smooth=False, both=False):
    x0, y0 = points[0]
    rel = [[px - x0, py - y0] for px, py in points]
    xs = [p[0] for p in rel]
    ys = [p[1] for p in rel]
    kind = "arrow" if arrow else "line"
    return base(kind, x0, y0, max(xs) - min(xs), max(ys) - min(ys), frame, stroke=stroke, strokeWidth=width,
                strokeStyle="dashed" if dashed else "solid", roundness={"type": 2} if smooth else None,
                points=rel, lastCommittedPoint=None, startBinding=None, endBinding=None,
                startArrowhead="arrow" if both else None, endArrowhead="arrow" if arrow else None, elbowed=False)


def card(x, y, w, h, frame, color, title_, body=None, size=26):
    rect(x, y, w, h, frame, stroke=color, bg=CARD)
    text(x + 24, y + 16, title_, 26, frame, color)
    if body:
        tex(x + 24, y + 62, body, size, frame, INK)


def bullets(x, y, items, frame, size=22, color=INK, gap=None):
    gap = gap or size * 1.25 * 1.1
    for k, item in enumerate(items):
        text(x, y + k * gap, "•  " + item, size, frame, color)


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
    return base("embeddable", x, y, w, h, frame, stroke="transparent", strokeWidth=2, link=f"osi4iot://panel/{panel_id}",
                customData={"osi4iotPanel": panel_id})


def title(f, X, Y, value, sub=None):
    text(X + 80, Y + 40, value, 48, f, INK)
    if sub:
        text(X + 82, Y + 108, sub, 24, f, MUTED)


# --- drawings

def pin(x, y, f, color=INK):
    # fixed support under the point (x, y)
    line([[x, y], [x - 18, y + 30], [x + 18, y + 30], [x, y]], f, stroke=color, width=2)
    line([[x - 28, y + 30], [x + 28, y + 30]], f, stroke=color, width=3)
    for k in range(5):
        line([[x - 24 + k * 12, y + 30], [x - 32 + k * 12, y + 40]], f, stroke=color, width=1)


def roller(x, y, f, color=INK):
    # roller support under (x, y): free along x
    line([[x, y], [x - 18, y + 26], [x + 18, y + 26], [x, y]], f, stroke=color, width=2)
    ellipse(x - 14, y + 27, 9, 9, f, stroke=color)
    ellipse(x + 5, y + 27, 9, 9, f, stroke=color)
    line([[x - 28, y + 38], [x + 28, y + 38]], f, stroke=color, width=3)


def wall(x, y0, y1, f, side=-1):
    # a hatched wall at x, from y0 to y1; side -1: the hatch on the left
    line([[x, y0], [x, y1]], f, width=4)
    n = int((y1 - y0) / 18)
    for k in range(n):
        yy = y0 + 6 + k * 18
        line([[x, yy], [x + side * 20, yy + 16]], f, width=1)


def arrow(x0, y0, x1, y1, f, color=RED, width=3):
    line([[x0, y0], [x1, y1]], f, stroke=color, arrow=True, width=width)


def box(x, y, w, h, f, color, title_, formula=None, size=24):
    rect(x, y, w, h, f, stroke=color, bg=CARD)
    text(x + 18, y + 12, title_, 22, f, color)
    if formula:
        tex(x + 18, y + 50, formula, size, f, INK)


# ===============================================================================================================
# 1 Title
f, X, Y = frame(0, "1 Title")
text(X + 80, Y + 170, "Thermomechanical problems\nin the finite element method", 68, f, INK)
text(X + 84, Y + 360, "Thermal strains, initial stresses and thermal → mechanical coupling", 30, f, MUTED)
text(X + 84, Y + 420, "Three plates with a ΔT and the wall of a furnace that heats up, interactive (go.fem, 3-node triangles)", 26, f, BLUE)
# a cold plate with a hot core that pushes outwards
rect(X + 1040, Y + 520, 300, 300, f, stroke=INK, bg=COLD, rounded=False, strokeWidth=3)
rect(X + 1130, Y + 610, 120, 120, f, stroke=RED, bg=HOT, rounded=False, strokeWidth=3)
for dx, dy in ((0, -1), (0, 1), (-1, 0), (1, 0)):
    cx, cy = X + 1190 + dx * 60, Y + 670 + dy * 60
    arrow(cx, cy, cx + dx * 45, cy + dy * 45, f, RED, 3)
tex(X + 1162, Y + 652, r"T_1", 30, f, RED)
tex(X + 1052, Y + 532, r"T_0<T_1", 26, f, BLUE)
tex(X + 1370, Y + 560, r"\boldsymbol\varepsilon^0=\alpha\,\Delta T", 30, f, RED)
tex(X + 1370, Y + 640, r"\boldsymbol\sigma\neq\mathbf 0", 30, f, INK)
tex(X + 1370, Y + 700, r"\mathbf R=\mathbf 0", 30, f, INK)
pin(X + 1040, Y + 820, f)
roller(X + 1340, Y + 820, f)
text(X + 84, Y + 800, "Move on with ◀ ▶, the arrow keys or PageUp / PageDown", 24, f, MUTED)

# 2 Starting point: slides 27 and 28
f, X, Y = frame(1, "2 Starting point")
title(f, X, Y, "Starting point: slides 27 and 28", "Introduction to the FEM · two-dimensional solids · stiffness matrix")
tex(X + 80, Y + 175, r"\iint_{A^{(e)}}\mathbf B^{T}\boldsymbol\sigma\,t\,dA-\iint_{A^{(e)}}\mathbf N^{T}\mathbf b\,t\,dA-\oint_{l^{(e)}}\mathbf N^{T}\mathbf t\,t\,ds=\mathbf q^{(e)}", 30, f, INK)
text(X + 80, Y + 262, "The constitutive law with initial strains and stresses:", 26, f, MUTED)
tex(X + 80, Y + 310, r"\boldsymbol\sigma=\mathbf D\left(\boldsymbol\varepsilon-\boldsymbol\varepsilon^{0}\right)+\boldsymbol\sigma^{0}=\mathbf D\,\mathbf B\,\mathbf a^{(e)}-\mathbf D\,\boldsymbol\varepsilon^{0}+\boldsymbol\sigma^{0}", 36, f, BLUE)
text(X + 80, Y + 400, "Substituting σ: D B a gives the stiffness; ε⁰ and σ⁰ go to the forces:", 26, f, MUTED)
tex(X + 80, Y + 450, r"\mathbf K^{(e)}\mathbf a^{(e)}-\mathbf f^{(e)}=\mathbf q^{(e)},\qquad\mathbf K^{(e)}=\iint_{A^{(e)}}\mathbf B^{T}\mathbf D\,\mathbf B\,t\,dA", 32, f, INK)
tex(X + 80, Y + 540, r"\mathbf f^{(e)}=\mathbf f^{(e)}_{\varepsilon}+\mathbf f^{(e)}_{\sigma}+\mathbf f^{(e)}_{b}+\mathbf f^{(e)}_{t}", 32, f, INK)
card(X + 80, Y + 615, 700, 125, f, AMBER, "Initial strains", r"\mathbf f^{(e)}_{\varepsilon}=\iint_{A^{(e)}}\mathbf B^{T}\mathbf D\,\boldsymbol\varepsilon^{0}\,t\,dA", 26)
card(X + 820, Y + 615, 700, 125, f, VIOLET, "Initial stresses", r"\mathbf f^{(e)}_{\sigma}=-\iint_{A^{(e)}}\mathbf B^{T}\boldsymbol\sigma^{0}\,t\,dA", 26)
tex(X + 80, Y + 775, r"\mathbf f^{(e)}_{b}=\iint_{A^{(e)}}\mathbf N^{T}\mathbf b\,t\,dA,\qquad\mathbf f^{(e)}_{t}=\oint_{l^{(e)}}\mathbf N^{T}\mathbf t\,t\,ds,\qquad\mathbf q^{(e)}=[U_1,V_1,U_2,V_2,U_3,V_3]^{T}", 24, f, MUTED)
text(X + 1000, Y + 440, "ε⁰: free strain of the material, without\nstresses (thermal, shrinkage…)\nσ⁰: stress that exists without loads\n(residual, prestress, ground…)\nK does not change: only new forces", 22, f, INK, width=520)

# 3 When do they appear
f, X, Y = frame(2, "3 When they appear")
title(f, X, Y, "When do ε⁰ and σ⁰ appear?", "Common situations in engineering")
rect(X + 80, Y + 170, 700, 520, f, stroke=AMBER, bg=CARD)
text(X + 104, Y + 186, "Initial strains ε⁰", 28, f, AMBER)
bullets(X + 104, Y + 250, [
    "Temperature changes: bridges, rails, steam\n    pipes, furnaces, engines, turbines",
    "Shrinkage of concrete as it sets; swelling\n    with moisture (timber, clays)",
    "Non-uniform cooling of welds and of cast or\n    rolled parts",
    "Electronics: boards and chips of materials\n    with different α (bimetals, solder joints)",
    "Fabrication errors: a bar made shorter or\n    longer than planned",
], f, 22, gap=84)
rect(X + 820, Y + 170, 700, 520, f, stroke=VIOLET, bg=CARD)
text(X + 844, Y + 186, "Initial stresses σ⁰", 28, f, VIOLET)
bullets(X + 844, Y + 250, [
    "Residual stresses of welding, rolling,\n    quenching or machining",
    "Pre- and post-tensioned concrete; tensioned\n    cables and stays",
    "Stresses in the ground before digging a tunnel\n    or a foundation (geostatic σ⁰)",
    "Press fits: shrink rings, bearings, rims",
    "Staged construction: each stage starts from\n    the stresses of the one before",
], f, 22, gap=84)
text(X + 80, Y + 720, "The key idea: ε⁰ only produces stresses if something prevents the solid from deforming so,", 26, f, BLUE)
text(X + 80, Y + 760, "  the supports (indeterminate structure) or the solid itself (incompatible ε⁰, e.g. a non-uniform ΔT).", 26, f, BLUE)
text(X + 80, Y + 810, "σ⁰ produces strains if it is not in equilibrium by itself (when digging, when cutting a welded part…).", 22, f, MUTED)

# 4 The 3-node triangle
f, X, Y = frame(3, "4 3-node triangle")
title(f, X, Y, "ε⁰ and σ⁰ in the 3-node triangle", "B is constant in the element: the integrals are products")
tex(X + 80, Y + 170, r"\mathbf B=\frac{1}{2A}\begin{bmatrix}b_1&0&b_2&0&b_3&0\\0&c_1&0&c_2&0&c_3\\c_1&b_1&c_2&b_2&c_3&b_3\end{bmatrix},\quad b_i=y_j-y_k,\ \ c_i=x_k-x_j", 28, f, INK)
tex(X + 80, Y + 330, r"\boldsymbol\varepsilon^{0}=\alpha\,\Delta T\begin{bmatrix}1\\1\\0\end{bmatrix}\ \text{(plane stress)},\quad(1+\nu)\,\alpha\,\Delta T\begin{bmatrix}1\\1\\0\end{bmatrix}\ \text{(plane strain)},\quad\Delta T^{(e)}=\frac{\Delta T_1+\Delta T_2+\Delta T_3}{3}", 24, f, AMBER)
tex(X + 80, Y + 470, r"\mathbf f^{(e)}_{\varepsilon}=\mathbf B^{T}\mathbf D\,\boldsymbol\varepsilon^{0}\,t\,A,\qquad\mathbf f^{(e)}_{\sigma}=-\mathbf B^{T}\boldsymbol\sigma^{0}\,t\,A", 30, f, INK)
text(X + 80, Y + 545, "In plane stress, D ε⁰ = EαΔT/(1−ν) · [1 1 0]ᵀ, so:", 24, f, MUTED)
tex(X + 80, Y + 590, r"\mathbf f^{(e)}_{\varepsilon}=\frac{E\,\alpha\,\Delta T\,t}{2\,(1-\nu)}\,\big[\,b_1\ \ c_1\ \ b_2\ \ c_2\ \ b_3\ \ c_3\,\big]^{T}", 30, f, RED)
tex(X + 80, Y + 680, r"\textstyle\sum_i b_i=\sum_i c_i=0:\ \text{the three forces balance each other (zero resultant)}", 24, f, INK)
tex(X + 80, Y + 740, r"\boldsymbol\sigma^{(e)}=\mathbf D\left(\mathbf B\,\mathbf a^{(e)}-\boldsymbol\varepsilon^{0}\right)+\boldsymbol\sigma^{0}\quad\text{(constant in the element)}", 28, f, BLUE)
# the triangle with its forces f_eps (Delta T > 0): at each node, normal to the opposite side, outwards
tri = [(1140, 730), (1430, 700), (1270, 450)]  # screen coordinates (y down), counter-clockwise on the screen's math axes
pts = [[X + px, Y + py] for px, py in tri]
line(pts + [pts[0]], f, stroke=INK, width=3)
math = [(px, -py) for px, py in tri]
area2 = (math[1][0] - math[0][0]) * (math[2][1] - math[0][1]) - (math[2][0] - math[0][0]) * (math[1][1] - math[0][1])
for n in range(3):
    i, j, k = n, (n + 1) % 3, (n + 2) % 3
    if area2 < 0:
        j, k = k, j
    bi = math[j][1] - math[k][1]
    ci = math[k][0] - math[j][0]
    sx, sy = 0.4 * bi, -0.4 * ci
    x0, y0 = X + tri[i][0], Y + tri[i][1]
    arrow(x0, y0, x0 + sx, y0 + sy, f, RED, 3)
    ellipse(x0 - 9, y0 - 9, 18, 18, f, stroke=INK, bg="#ffffff")
tex(X + 1100, Y + 745, r"1", 24, f, INK)
tex(X + 1440, Y + 715, r"2", 24, f, INK)
tex(X + 1288, Y + 435, r"3", 24, f, INK)
tex(X + 1230, Y + 615, r"\Delta T>0", 24, f, RED)
text(X + 1020, Y + 830, "The element pushes its nodes outwards", 22, f, RED)

# 5 Assembly, stresses and the three cases
f, X, Y = frame(4, "5 Assembly and stresses")
title(f, X, Y, "Assembly, solution and stresses", "The forces of ε⁰ and σ⁰ are assembled like any other nodal force")
tex(X + 80, Y + 175, r"\mathbf K\,\mathbf a=\mathbf f_{ext}+\sum_e\left(\mathbf f^{(e)}_{\varepsilon}+\mathbf f^{(e)}_{\sigma}\right)\quad\Rightarrow\quad\boldsymbol\sigma^{(e)}=\mathbf D\left(\mathbf B\,\mathbf a^{(e)}-\boldsymbol\varepsilon^{0}\right)+\boldsymbol\sigma^{0}", 30, f, INK)
text(X + 80, Y + 255, "Reactions: R = K a − f in the rows of the fixed DOF. Beware: the stresses are NOT D B a.", 24, f, MUTED)
text(X + 80, Y + 300, "With a uniform ΔT and a single material, the forces f_ε of the elements cancel at the inner nodes:", 24, f, MUTED)
text(X + 80, Y + 336, "only the push of a “pressure” EαΔT·t/(1−ν) outwards is left on the boundary.", 24, f, MUTED)
box(X + 80, Y + 400, 460, 240, f, GREEN, "a) Uniform ΔT, determinate", r"\mathbf B\,\mathbf a=\boldsymbol\varepsilon^{0}\ \Rightarrow\ \boldsymbol\sigma=\mathbf 0,\ \ \mathbf R=\mathbf 0", 24)
text(X + 98, Y + 510, "The solid expands freely:\na displacement field compatible\nwith ε⁰ exists and the supports\ndo not prevent it.", 22, f, INK)
box(X + 570, Y + 400, 460, 240, f, RED, "b) Uniform ΔT, indeterminate", r"\boldsymbol\sigma\neq\mathbf 0,\ \ \mathbf R\neq\mathbf 0", 24)
text(X + 588, Y + 510, "The supports prevent the expansion.\nA bar between two walls:\nσx = −EαΔT, R = EαΔT·A\n(it does not depend on L).", 22, f, INK)
box(X + 1060, Y + 400, 460, 240, f, VIOLET, "c) Non-uniform ΔT, determinate", r"\mathbf R=\mathbf 0,\ \ \boldsymbol\sigma\neq\mathbf 0", 24)
text(X + 1078, Y + 510, "ε⁰ is not compatible: the parts\ndo not fit without deforming.\nSelf-equilibrated stresses:\nzero resultant on every cut.", 22, f, INK)
text(X + 80, Y + 680, "The three cases are in the simulators of frames 9, 10 and 11.", 26, f, BLUE)
tex(X + 80, Y + 740, r"\text{Energy: }\Pi=\tfrac12\mathbf a^{T}\mathbf K\,\mathbf a-\mathbf a^{T}\left(\mathbf f_{ext}+\mathbf f_{\varepsilon}+\mathbf f_{\sigma}\right)\ \text{with }U=\tfrac12\int(\boldsymbol\varepsilon-\boldsymbol\varepsilon^0)^{T}\mathbf D(\boldsymbol\varepsilon-\boldsymbol\varepsilon^0)\,dV+\int\boldsymbol\varepsilon^{T}\boldsymbol\sigma^0dV+\text{const}", 22, f, MUTED)

# 6 Transient heat conduction
f, X, Y = frame(5, "6 Transient thermal problem")
title(f, X, Y, "The transient thermal problem", "Heat conduction in the plane (T uniform across the thickness t)")
tex(X + 80, Y + 170, r"\rho\,c\,\frac{\partial T}{\partial t}-\nabla\cdot\left(k\,\nabla T\right)=Q\quad\text{in }\Omega,\qquad T(\mathbf x,0)=T_0(\mathbf x)", 34, f, BLUE)
tex(X + 80, Y + 260, r"T=\bar T\ \text{on }\Gamma_T,\qquad k\,\frac{\partial T}{\partial n}=\bar q\ \text{(inflow) on }\Gamma_q,\qquad -k\,\frac{\partial T}{\partial n}=h\,(T-T_\infty)\ \text{on }\Gamma_c", 26, f, INK)
text(X + 80, Y + 320, "Galerkin with T ≈ N Tᵉ (one DOF per node, the temperature) gives the system of differential equations:", 24, f, MUTED)
tex(X + 80, Y + 370, r"\mathbf C\,\dot{\mathbf T}+\mathbf K_T\,\mathbf T=\mathbf F", 44, f, RED)
tex(X + 80, Y + 470, r"\mathbf K_T^{(e)}=\iint\nabla\mathbf N^{T}k\,\nabla\mathbf N\,t\,dA+\oint_{\Gamma_c}h\,\mathbf N^{T}\mathbf N\,t\,ds", 26, f, INK)
tex(X + 80, Y + 560, r"\mathbf C^{(e)}=\iint\rho\,c\,\mathbf N^{T}\mathbf N\,t\,dA", 26, f, INK)
tex(X + 80, Y + 640, r"\mathbf F^{(e)}=\iint\mathbf N^{T}Q\,t\,dA+\oint_{\Gamma_q}\mathbf N^{T}\bar q\,t\,ds+\oint_{\Gamma_c}\mathbf N^{T}h\,T_\infty\,t\,ds", 26, f, INK)
text(X + 80, Y + 770, "It is the same scheme as in mechanics: K_T is a thermal “stiffness”, C a thermal “mass”", 24, f, MUTED)
text(X + 80, Y + 806, "(capacity) and F the forces. Steady state: Ṫ = 0 ⇒ K_T T = F.", 24, f, MUTED)
rect(X + 1010, Y + 420, 520, 300, f, stroke=GREEN, bg=CARD)
text(X + 1030, Y + 434, "3-node triangle", 26, f, GREEN)
tex(X + 1030, Y + 485, r"\mathbf K_T^{(e)}=\frac{k\,t}{4A}\left[b_ib_j+c_ic_j\right]", 26, f, INK)
tex(X + 1030, Y + 560, r"\mathbf C^{(e)}=\frac{\rho\,c\,t\,A}{12}\begin{bmatrix}2&1&1\\1&2&1\\1&1&2\end{bmatrix}", 24, f, INK)
tex(X + 1030, Y + 655, r"\text{side }l\text{ with convection: }\frac{h\,t\,l}{6}\begin{bmatrix}2&1\\1&2\end{bmatrix}", 22, f, INK)

# 7 Time integration
f, X, Y = frame(6, "7 Time integration")
title(f, X, Y, "Time integration: the θ method", "From the instant tₙ to tₙ₊₁ = tₙ + Δt")
tex(X + 80, Y + 175, r"\left(\mathbf C+\theta\,\Delta t\,\mathbf K_T\right)\mathbf T_{n+1}=\left(\mathbf C-(1-\theta)\,\Delta t\,\mathbf K_T\right)\mathbf T_n+\Delta t\left[\theta\,\mathbf F_{n+1}+(1-\theta)\,\mathbf F_n\right]", 30, f, BLUE)
box(X + 80, Y + 290, 460, 210, f, AMBER, "θ = 0 · explicit Euler")
text(X + 98, Y + 340, "With a diagonal C no system is\nsolved, but Δt must be smaller\nthan a critical Δt\n(conditionally stable).", 22, f, INK)
box(X + 570, Y + 290, 460, 210, f, VIOLET, "θ = ½ · Crank–Nicolson")
text(X + 588, Y + 340, "Unconditionally stable and second\norder, but with a large Δt it may\noscillate after sudden jumps of\ntemperature.", 22, f, INK)
box(X + 1060, Y + 290, 460, 210, f, GREEN, "θ = 1 · implicit Euler")
text(X + 1078, Y + 340, "Unconditionally stable and without\noscillations (first order). It is the\none the furnace wall uses\n(Δt = 30 min).", 22, f, INK)
text(X + 80, Y + 540, "A time scale: heat takes a time of the order of the following to cross a thickness e", 26, f, INK)
tex(X + 80, Y + 590, r"t_c\approx\frac{e^2}{a},\qquad a=\frac{k}{\rho\,c}\ \text{(diffusivity, m}^2\text{/s)}", 32, f, RED)
text(X + 80, Y + 690, "Refractory concrete (k = 1.2 W/mK, ρ = 2200 kg/m³, c = 1000 J/kgK): a = 5.5·10⁻⁷ m²/s.", 24, f, MUTED)
text(X + 80, Y + 730, "A 25 cm wall: t_c ≈ 0.25² / 5.5·10⁻⁷ ≈ 115 000 s ≈ 32 h. That is why 48 hours are simulated.", 24, f, MUTED)
text(X + 80, Y + 790, "A 10 cm wall: t_c ≈ 5 h. The time grows with the square of the thickness.", 24, f, BLUE)

# 8 One-way coupling
f, X, Y = frame(7, "8 One-way coupling")
title(f, X, Y, "One-way thermomechanical coupling", "The temperature deforms the structure; the deformation does not change the temperature")
BW, BH, BY = 330, 150, Y + 230
bx = [X + 80, X + 460, X + 840, X + 1220]
box(bx[0], BY, BW, BH, f, RED, "1 · Thermal problem", r"\mathbf C\,\dot{\mathbf T}+\mathbf K_T\mathbf T=\mathbf F", 26)
box(bx[1], BY, BW, BH, f, AMBER, "2 · Initial strain", r"\Delta T=T_{n+1}-T_{ref},\ \boldsymbol\varepsilon^0=\alpha\Delta T", 22)
box(bx[2], BY, BW, BH, f, BLUE, "3 · Mechanical problem", r"\mathbf K\,\mathbf a=\mathbf f_{ext}+\mathbf f_{\varepsilon}", 26)
box(bx[3], BY, BW, BH, f, GREEN, "4 · Stresses", r"\boldsymbol\sigma=\mathbf D(\mathbf B\mathbf a-\boldsymbol\varepsilon^0)", 24)
for k in range(3):
    arrow(bx[k] + BW + 6, BY + BH / 2, bx[k + 1] - 6, BY + BH / 2, f, INK, 3)
# the loop over the steps
line([[bx[3] + BW / 2, BY + BH + 6], [bx[3] + BW / 2, BY + BH + 60], [bx[0] + BW / 2, BY + BH + 60], [bx[0] + BW / 2, BY + BH + 8]], f, stroke=MUTED, arrow=True, width=2)
text(X + 640, BY + BH + 70, "next step: n → n + 1", 22, f, MUTED)
# the neglected way back
line([[bx[2] + BW / 2, BY - 8], [bx[2] + BW / 2, BY - 40], [bx[0] + BW / 2, BY - 40], [bx[0] + BW / 2, BY - 8]], f, stroke=RED, arrow=True, width=2, dashed=True)
text(X + 520, BY - 76, "u, σ → T: neglected", 22, f, RED)
text(X + 80, Y + 500, "Why one way is enough", 28, f, INK)
bullets(X + 80, Y + 545, [
    "The heat generated by elastic deformation is negligible next to the heat that comes by conduction.",
    "The displacements are small: the geometry and the contacts of the thermal problem do not change.",
    "k, c, h do not depend on the stresses. Same mesh: the nodal ΔT goes straight into f_ε.",
    "Quasi-static: T changes in minutes or hours and the structure vibrates in milliseconds ⇒ K a = f, no inertia.",
    "K and C + θΔt K_T are factorized only once for all the steps.",
], f, 22, gap=40)
text(X + 80, Y + 760, "When it is NOT enough (two-way coupling)", 28, f, VIOLET)
text(X + 80, Y + 800, "Friction and plasticity that generate heat, contacts that open or close (the conductance changes),", 22, f, INK)
text(X + 80, Y + 832, "large deformations, thermoelastic damping in microsystems.", 22, f, INK)


# --- the simulator frames

def results_header(f, X, Y, title_, line1, line2, ys=(24, 82, 118)):
    text(X + 60, Y + ys[0], title_, 40, f, INK)
    text(X + 62, Y + ys[1], line1, 24, f, BLUE, width=1480)
    text(X + 62, Y + ys[2], line2, 22, f, MUTED, width=1480)


def scale_elements(first, x0, y0, nx0, ny0, sx, sy):
    # moves and scales the elements drawn since elements[first]: (x0, y0) goes to (nx0, ny0)
    for e in elements[first:]:
        e["x"] = round(nx0 + sx * (e["x"] - x0), 2)
        e["y"] = round(ny0 + sy * (e["y"] - y0), 2)
        if e["type"] in ("line", "arrow"):
            e["points"] = [[round(px * sx, 2), round(py * sy, 2)] for px, py in e["points"]]
        e["width"] = round(e["width"] * sx, 2)
        e["height"] = round(e["height"] * sy, 2)


def plate_drawing(f, x, y, w, h, supports):
    rect(x, y, w, h, f, stroke=INK, bg=COLD, rounded=False, strokeWidth=2)
    if supports == "iso":
        pin(x, y + h, f)
        roller(x + w, y + h, f)
    elif supports == "walls":
        wall(x, y - 30, y + h + 30, f, -1)
        wall(x + w, y - 30, y + h + 30, f, 1)


# 9 Case a
f, X, Y = frame(8, "9 Case a · determinate, uniform ΔT")
F9 = f
results_header(f, X, Y, "Case a · statically determinate supports and uniform ΔT",
               "ΔL = {{dtm2sim.plate.dLfem|3}} mm (αΔT·L = {{dtm2sim.plate.dLtheory|3}} mm)  ·  Δh = {{dtm2sim.plate.dhfem|3}} mm "
               "(αΔT·h = {{dtm2sim.plate.dhtheory|3}} mm)  ·  σ: from {{dtm2sim.plate.sMin|2}} to {{dtm2sim.plate.sMax|2}} MPa",
               "Largest reaction = {{dtm2sim.plate.Rmax|3}} kN  ·  {{dtm2sim.plate.elements}} triangles · {{dtm2sim.plate.dof}} DOF · t = 10 cm · Choose the values and press Calculate",
               ys=(5, 56, 89))
# the layout of this frame as retouched by hand in the platform (export of 2026-12-07 15:30)
panel_el("a-3d", X + 57.78, Y + 130, 903.33, 527.78, f)
panel_el("a-simulator", X + 986.67, Y + 143.33, 548.89, 501.11, f)
first = len(elements)
plate_drawing(f, X + 100, Y + 660, 360, 110, "iso")
rect(X + 88, Y + 640, 384, 130, f, stroke=RED, rounded=False, strokeWidth=2, strokeStyle="dashed")
arrow(X + 470, Y + 715, X + 520, Y + 715, f, RED, 2)
arrow(X + 280, Y + 660, X + 280, Y + 620, f, RED, 2)
scale_elements(first, X + 100, Y + 660, X + 135.36, Y + 719.91, 0.854965, 0.856078)
text(X + 90, Y + 859, "Pin at A, roller at B: 3 reactions, determinate", 20, f, MUTED)
tex(X + 597.78, Y + 706.89, r"\mathbf B\,\mathbf a=\boldsymbol\varepsilon^{0}\ \Rightarrow\ \boldsymbol\sigma=\mathbf D\left(\mathbf B\,\mathbf a-\boldsymbol\varepsilon^{0}\right)=\mathbf 0", 28, f, GREEN)
text(X + 597.78, Y + 749.89, "The forces f_ε balance each other: the supports have nothing to hold.", 22, f, INK)
text(X + 597.78, Y + 797.89, "The solid just expands: ΔL = αΔT·L and Δh = αΔT·h, without stresses.", 22, f, INK)
text(X + 594.44, Y + 844.44, "Colours of the 3D: ±1 Pa scale. The stresses are zero (only numerical noise).", 22, f, MUTED)

# 10 Case b
f, X, Y = frame(9, "10 Case b · indeterminate, uniform ΔT")
F10 = f
results_header(f, X, Y, "Case b · statically indeterminate supports and uniform ΔT",
               "σx centre = {{dtm2sim.plate.sxxC|1}} MPa (−EαΔT = {{dtm2sim.plate.sTheory|1}} MPa)  ·  R at each end = {{dtm2sim.plate.Rleft|0}} kN "
               "(EαΔT·h·t = {{dtm2sim.plate.RleftTheory|0}} kN)",
               "σ von Mises max = {{dtm2sim.plate.vonMises|1}} MPa  ·  Δh = {{dtm2sim.plate.dhfem|3}} mm  ·  {{dtm2sim.plate.elements}} triangles · "
               "{{dtm2sim.plate.dof}} DOF")
panel_el("b-3d", X + 60, Y + 160, 900, 420, f)
panel_el("b-simulator", X + 990, Y + 160, 550, 420, f)
panel_el("b-cut", X + 990, Y + 600, 550, 270, f)
plate_drawing(f, X + 110, Y + 660, 280, 100, "walls")
arrow(X + 150, Y + 710, X + 118, Y + 710, f, RED, 3)
arrow(X + 350, Y + 710, X + 382, Y + 710, f, RED, 3)
tex(X + 228, Y + 690, r"\Delta T", 24, f, RED)
text(X + 90, Y + 810, "Supports = 0: sliders (ux = 0)\nSupports = 1: fixed ends", 20, f, MUTED)
tex(X + 450, Y + 620, r"\varepsilon_x=0\ \Rightarrow\ \sigma_x=-E\,\alpha\,\Delta T", 26, f, RED)
text(X + 450, Y + 680, "It does not depend on L: a long bar and a\nshort one take the same. Steel, ΔT = 50 °C:\nσx = 126 MPa of compression.", 20, f, INK)
text(X + 450, Y + 770, "Sliders: the depth grows (1+ν)αΔT·h.\nFixed: peaks at the corners; away from\nthem σx → −EαΔT (Saint-Venant).", 18, f, MUTED)

# 11 Case c
f, X, Y = frame(10, "11 Case c · determinate, non-uniform ΔT")
F11 = f
results_header(f, X, Y, "Case c · statically determinate supports and a hotter core",
               "R max = {{dtm2sim.plate.Rmax|3}} kN · σ centre = {{dtm2sim.plate.sxxC|1}} MPa · "
               "σ max (tension) = {{dtm2sim.plate.sMax|1}} MPa · N at x = L/2: {{dtm2sim.plate.resultant|1}} kN of {{dtm2sim.plate.tension|0}} kN in tension",
               "A 1 × 1 m plate, 10 cm thick · σ von Mises max = {{dtm2sim.plate.vonMises|1}} MPa · "
               "{{dtm2sim.plate.elements}} triangles · {{dtm2sim.plate.dof}} DOF")
panel_el("c-3d", X + 60, Y + 160, 900, 420, f)
panel_el("c-simulator", X + 990, Y + 160, 550, 420, f)
panel_el("c-cut", X + 990, Y + 600, 550, 270, f)
rect(X + 100, Y + 620, 200, 200, f, stroke=INK, bg=COLD, rounded=False, strokeWidth=2)
rect(X + 160, Y + 680, 80, 80, f, stroke=RED, bg=HOT, rounded=False, strokeWidth=2)
pin(X + 100, Y + 820, f)
roller(X + 300, Y + 820, f)
line([[X + 200, Y + 610], [X + 200, Y + 830]], f, stroke=VIOLET, width=2, dashed=True)
text(X + 206, Y + 596, "cut", 18, f, VIOLET)
tex(X + 186, Y + 706, r"\Delta T", 20, f, RED)
text(X + 360, Y + 620, "The core wants to expand and the cold ring prevents it:", 22, f, INK)
text(X + 360, Y + 656, "the core in compression and the ring in (hoop) tension.", 22, f, INK)
tex(X + 360, Y + 700, r"\textstyle\sum\mathbf f_{\varepsilon}=\mathbf 0\ \Rightarrow\ \mathbf R=\mathbf 0,\qquad N=\int\sigma_x\,t\,dy=0\ \text{on every cut}", 24, f, VIOLET)
text(X + 360, Y + 750, "The stresses exist without loads or reactions: they are\nself-equilibrated (like the residual ones of welding).", 22, f, INK)
text(X + 360, Y + 818, "Reference: a circular core in an infinite plate, σ = −EαΔT/2.", 18, f, MUTED)

# 12 The furnace wall: the model
f, X, Y = frame(11, "12 Furnace wall · the model")
title(f, X, Y, "A real case: the wall of a furnace that heats up", "Refractory concrete · plane strain (the wall is long) · one-way coupling")
# the sketch: the furnace (hot gas), the wall, the outside air
rect(X + 80, Y + 200, 260, 520, f, stroke=RED, bg=HOT, rounded=False, strokeWidth=2)
text(X + 104, Y + 220, "Furnace", 28, f, RED)
tex(X + 104, Y + 270, r"T_h(t)", 30, f, RED)
rect(X + 340, Y + 200, 200, 520, f, stroke=INK, bg=WALLC, rounded=False, strokeWidth=3)
text(X + 400, Y + 440, "wall", 26, f, INK)
text(X + 580, Y + 220, "Air", 28, f, BLUE)
tex(X + 580, Y + 270, r"20\,^\circ\mathrm C", 28, f, BLUE)
for k in range(4):
    yy = Y + 330 + k * 100
    line([[X + 250, yy], [X + 290, yy - 14], [X + 330, yy]], f, stroke=RED, arrow=True, width=2, smooth=True)
    line([[X + 552, yy], [X + 592, yy - 14], [X + 632, yy]], f, stroke=BLUE, arrow=True, width=2, smooth=True)
line([[X + 340, Y + 790], [X + 540, Y + 790]], f, stroke=MUTED, width=2, both=True, arrow=True)
tex(X + 430, Y + 800, r"e", 26, f, MUTED)
pin(X + 340, Y + 720, f)
roller(X + 540, Y + 720, f)
tex(X + 330, Y + 160, r"x=0", 22, f, RED)
tex(X + 520, Y + 160, r"x=e", 22, f, BLUE)
# the data
tex(X + 720, Y + 180, r"\text{Furnace face: }-k\,\frac{\partial T}{\partial n}=h_i\,\big(T-T_h(t)\big),\quad T_h:\ 20\,^\circ\mathrm C\nearrow T_h\text{ in 2 h}", 22, f, RED)
tex(X + 720, Y + 240, r"\text{Outer face: }h_e=10\ \mathrm{W/m^2K},\ T_\infty=20\,^\circ\mathrm C;\ \text{top and bottom, adiabatic}", 22, f, BLUE)
tex(X + 720, Y + 300, r"k=1.2\ \tfrac{\mathrm W}{\mathrm{mK}},\ \rho=2200\ \tfrac{\mathrm{kg}}{\mathrm m^3},\ c=1000\ \tfrac{\mathrm J}{\mathrm{kgK}},\ E=25\ \mathrm{GPa},\ \nu=0.2,\ \alpha=8\cdot10^{-6}\ \tfrac{1}{^\circ\mathrm C}", 22, f, INK)
text(X + 720, Y + 360, "A piece 4e high with determinate supports: it can lengthen and bend", 22, f, MUTED)
text(X + 720, Y + 392, "freely. A cross mesh of 16 × 64 cells; 96 steps of 30 min (48 h).", 22, f, MUTED)
text(X + 720, Y + 450, "Free-plate theory: only the non-linear part of T(x) gives σ", 24, f, INK)
tex(X + 720, Y + 495, r"\sigma_y(x)=-\frac{E\,\alpha}{1-\nu}\left[T(x)-\bar T-\frac{12\,(x-e/2)}{e^3}\int_0^e T(\xi)\,(\xi-e/2)\,d\xi\right]", 28, f, GREEN)
text(X + 720, Y + 600, "The uniform part lengthens the wall, the linear part bends it: no σ.", 22, f, INK)
text(X + 720, Y + 634, "Heating: hot face in compression, the inside in tension (cracks).\nIn steady state T is linear and σy → 0: the transient is the danger.", 22, f, INK)
tex(X + 720, Y + 712, r"\text{Plane strain }(\varepsilon_z=0):\ \sigma_z=\nu\,(\sigma_x+\sigma_y)-E\,\alpha\,\Delta T", 24, f, VIOLET)
text(X + 720, Y + 762, "Along the wall the expansion is prevented (case b): very large", 22, f, VIOLET)
text(X + 720, Y + 794, "compressions. That is why furnaces and linings have expansion joints.", 22, f, VIOLET)

# 13 The furnace wall: the simulator
f, X, Y = frame(12, "13 Furnace wall · simulator")
F13 = f
results_header(f, X, Y, "Wall of a furnace that heats up · transient thermomechanical",
               "t = {{dtm2sim.wall.tshow}} h · T: furnace face {{dtm2sim.wall.TinV|0}} °C, outer {{dtm2sim.wall.ToutV|0}} °C · "
               "σy: furnace face {{dtm2sim.wall.sInV|1}} MPa (theory {{dtm2sim.wall.theoryInV|1}}), max {{dtm2sim.wall.sMaxV|1}} MPa",
               "{{dtm2sim.wall.elements}} triangles · {{dtm2sim.wall.dof}} DOF (T, u, v) · {{dtm2sim.wall.steps}} steps · {{dtm2sim.wall.ms|0}} ms · "
               "in the 3D: Temperature, Stress_Sy, Stress_Sz")
panel_el("d-3d", X + 60, Y + 160, 900, 390, f)
panel_el("d-simulator", X + 990, Y + 160, 550, 390, f)
panel_el("d-profiles", X + 60, Y + 570, 440, 300, f)
panel_el("d-stresses", X + 520, Y + 570, 440, 300, f)
panel_el("d-history", X + 990, Y + 570, 550, 300, f)

# 14 Conclusions
f, X, Y = frame(13, "14 Conclusions")
title(f, X, Y, "Conclusions")
CONC = [
    (r"\mathbf f_{\varepsilon}=\iint\mathbf B^{T}\mathbf D\,\boldsymbol\varepsilon^{0}\,t\,dA,\quad\mathbf f_{\sigma}=-\iint\mathbf B^{T}\boldsymbol\sigma^{0}\,t\,dA:\ \text{new nodal forces; }\mathbf K\text{ does not change}", BLUE),
    (r"\boldsymbol\sigma=\mathbf D\left(\mathbf B\,\mathbf a-\boldsymbol\varepsilon^{0}\right)+\boldsymbol\sigma^{0}:\ \text{the stresses are not }\mathbf D\,\mathbf B\,\mathbf a", BLUE),
    (r"\text{a) }\Delta T\text{ uniform and determinate: the solid just expands, }\boldsymbol\sigma=\mathbf 0,\ \mathbf R=\mathbf 0", GREEN),
    (r"\text{b) Indeterminate: reactions and stresses; fixed ends }\sigma_x=-E\,\alpha\,\Delta T\text{ (independent of }L)", RED),
    (r"\text{c) }\Delta T\text{ non-uniform: self-equilibrated stresses although }\mathbf R=\mathbf 0", VIOLET),
    (r"\mathbf C\,\dot{\mathbf T}+\mathbf K_T\,\mathbf T=\mathbf F\ \text{with the }\theta\text{ method};\ \text{characteristic time }t_c\approx e^2\rho c/k", AMBER),
    (r"\text{One-way: at each step }\mathbf T\to\Delta T\to\mathbf f_{\varepsilon}\to\mathbf K\,\mathbf a=\mathbf f\to\boldsymbol\sigma;\ \text{wall: hot face in compression, inside in tension}", INK),
]
for k, (latex, color) in enumerate(CONC):
    tex(X + 80, Y + 150 + k * 100, latex, 26, f, color)

close_frames()
render_tex()

scene = {
    "type": "excalidraw",
    "version": 2,
    "source": "osi4iot",
    "elements": elements,
    "appState": {"viewBackgroundColor": "#ffffff", "theme": "dark"},
    "files": FILES,
}

# ---------------------------------------------------------------------------------------------------------------
# Viewer configuration: one slide with the canvas; the panels of the simulators in their frames (frame: their scope)


def data_chart(id_, title_, x, y, w, h, data, frame_):
    return {"id": id_, "type": "dataChart", "title": title_, "x": x, "y": y, "w": w, "h": h, "data": data, "frame": frame_}


def sim(id_, title_, fmt, y, frame_):
    return {"id": id_, "type": "simulator", "title": title_ + ": press Calculate", "x": 24, "y": y, "w": 12, "h": 14, "format": fmt, "frame": frame_}


def model(id_, title_, y, frame_):
    return {"id": id_, "type": "model", "title": title_, "x": 1, "y": y, "w": 22, "h": 14, "frame": frame_}


def cut(id_, title_, y, frame_, xlabel):
    return data_chart(id_, title_, 37, y, 11, 9, {
        "kind": "xy",
        "series": [
            {"source": "dtm2sim", "x": "plate.cut.s", "y": "plate.cut.sxx", "name": "σx", "style": "line", "color": "#f2495c"},
            {"source": "dtm2sim", "x": "plate.cut.s", "y": "plate.cut.syy", "name": "σy", "style": "line", "color": "#5794f2"},
        ],
        "xLabel": xlabel, "yLabel": "σ (MPa)", "legend": True, "rescale": True}, frame_)


PROFILE_COLORS = ["#fade2a", "#ff9830", "#f2495c", "#b877d9", "#5794f2", "#73bf69"]
panels = [
    model("a-3d", "Case a · determinate plate with uniform ΔT", 0, F9),
    sim("a-simulator", "Case a: ΔT, α, E, L, h", FORMAT_A, 0, F9),
    model("b-3d", "Case b · indeterminate plate with uniform ΔT", 15, F10),
    sim("b-simulator", "Case b: ΔT, α, E, L, h, supports", FORMAT_B, 15, F10),
    cut("b-cut", "Stresses at mid-height", 15, F10, "x (m)"),
    model("c-3d", "Case c · hot core, determinate supports", 30, F11),
    sim("c-simulator", "Case c: ΔT of the core, b/L, α, E", FORMAT_C, 30, F11),
    cut("c-cut", "Stresses on the vertical cut x = L/2", 30, F11, "y (m)"),
    model("d-3d", "Furnace wall at the instant t", 34, F13),
    sim("d-simulator", "Wall: furnace T, e, hᵢ, t", FORMAT_D, 34, F13),
    data_chart("d-profiles", "T(x) across the wall", 1, 38, 12, 10, {
        "kind": "xy",
        "series": [{"source": "dtm2sim", "x": "wall.x", "y": f"wall.T{h}", "name": f"{h} h", "style": "line", "color": c}
                   for h, c in zip([1, 3, 6, 12, 24, 48], PROFILE_COLORS)],
        "xLabel": "x (cm) from the furnace face", "yLabel": "T (°C)", "legend": True, "rescale": True}, F13),
    data_chart("d-stresses", "σy(x) at mid-height at the instant t", 13, 38, 12, 10, {
        "kind": "xy",
        "series": [
            {"source": "dtm2sim", "x": "wall.x", "y": "wall.syy", "name": "FEM", "style": "line", "color": "#f2495c"},
            {"source": "dtm2sim", "x": "wall.x", "y": "wall.theory", "name": "free plate", "style": "scatter", "color": "#73bf69"},
        ],
        "xLabel": "x (cm)", "yLabel": "σy (MPa)", "legend": True, "rescale": True}, F13),
    data_chart("d-history", "Temperatures in time", 25, 38, 12, 10, {
        "kind": "xy",
        "series": [
            {"source": "dtm2sim", "x": "wall.t", "y": "wall.Tin", "name": "furnace face", "style": "line", "color": "#f2495c"},
            {"source": "dtm2sim", "x": "wall.t", "y": "wall.Tmid", "name": "centre", "style": "line", "color": "#ff9830"},
            {"source": "dtm2sim", "x": "wall.t", "y": "wall.Tout", "name": "outer face", "style": "line", "color": "#5794f2"},
            {"source": "dtm2sim", "x": "wall.tshowX", "y": "wall.tshowY", "name": "instant t", "style": "line", "color": "#8e8e8e"},
        ],
        "xLabel": "t (h)", "yLabel": "T (°C)", "legend": True, "rescale": True}, F13),
]

slide = {"id": SLIDE, "title": "Thermomechanical problems", "tag": "Finite element method", "canvas": {"style": "clean"},
         "panels": panels}
config = {
    "format": "osi4iot-viewer-config",
    "version": 1,
    "exportedAt": "2026-12-07T12:00:00.000Z",
    "source": {"description": "Class: thermomechanical problems"},
    "layout": {"version": 2, "time": {"from": "now-15m", "to": "now", "refresh": "5s"}, "simulatorPlaced": True, "slides": [slide]},
    # the lighting chosen in the platform (export of 2026-12-07 15:30)
    "viewerSettings": {"lighting": {"lightingPreset": "studio", "environment": "neutral", "environmentIntensity": 1, "environmentRotation": 0, "environmentBackground": False, "backgroundBlur": 0.5, "toneMapping": "neutral", "exposure": 1, "keyLight": True, "keyLightIntensity": 2, "keyLightFollowsCamera": True, "ambientLight": False, "ambientLightIntensity": 1, "spotLight": False, "spotLightPower": 5, "pointLight": False, "pointLightPower": 5, "showShadows": False, "contactShadows": True, "ambientOcclusion": False, "bloom": False, "bloomIntensity": 0.6, "thinGlass": False}},
}

# ---------------------------------------------------------------------------------------------------------------
# The initial 3D models of the simulator frames, as fem.SaveToSlide saves them (fem_<version>.glb and .json): made by
# fem_viewer (go run, with the platform's go.fem) with the default values of each simulator. What their buttons
# calculate (fem.ViewerUpdate) replaces them for who pressed them.


def initial_model(script_path, payload):
    with tempfile.TemporaryDirectory() as d:
        with open(f"{d}/payload.json", "w") as fh:
            json.dump(payload, fh)
        env = dict(os.environ, GOFLAGS="-mod=mod")
        subprocess.run(["go", "run", ".", os.path.abspath(script_path), f"{d}/payload.json", d], check=True,
                       cwd=os.path.join(HERE, "fem_viewer"), env=env)
        with open(f"{d}/model.glb", "rb") as fh:
            glb = fh.read()
        with open(f"{d}/results.json", "rb") as fh:
            results = fh.read()
    version = hashlib.sha256(glb + results).hexdigest()[:16]
    return f"fem_{version}", glb, results


MODELS = []
for frame_id, path, payload in ((F9, "nodes/plate.js", CASE_A), (F10, "nodes/plate.js", CASE_B),
                                (F11, "nodes/plate.js", CASE_C), (F13, "nodes/wall.js", WALL)):
    name, glb, results = initial_model(path, dict(payload, **{"$slide": f"{SLIDE}:{frame_id}"}))
    MODELS.append((frame_id, name, glb, results))

manifest = {
    "format": "osi4iot-viewer-data",
    "version": 2,
    "digitalTwinUid": "",
    "description": "Class: thermomechanical problems",
    "created": datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc).isoformat().replace("+00:00", "Z"),
    "parts": {
        "config": "viewer_config.zip",
        "slides": {SLIDE: {"canvas": "scene.json"},
                   **{f"{SLIDE}:{fid}": {"model": f"{name}.glb", "fem": [f"{name}.json"]} for fid, name, _, _ in MODELS}},
        "simulator": "simulator_format.json",
        "pipeline": "pipeline.yml",
    },
}

pkg = io.BytesIO()
with zipfile.ZipFile(pkg, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("viewer_config.json", json.dumps(config, ensure_ascii=False, indent=2))

os.makedirs(OUT, exist_ok=True)
with zipfile.ZipFile("viewer_data.zip", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("viewer_config.zip", pkg.getvalue(), compress_type=zipfile.ZIP_STORED)
    z.writestr(f"slides/{SLIDE}/canvas/scene.json", json.dumps(scene, ensure_ascii=False))
    for fid, name, glb, results in MODELS:
        z.writestr(f"slides/{SLIDE}/frames/{fid}/models/{name}.glb", glb, compress_type=zipfile.ZIP_STORED)
        z.writestr(f"slides/{SLIDE}/frames/{fid}/fem/{name}.json", results)
    z.writestr("simulator/simulator_format.json", json.dumps(FORMAT_A, ensure_ascii=False, indent=2))
    z.writestr("pipeline/pipeline.yml", pipeline_text)
    z.writestr("manifest.json", json.dumps(manifest, indent=2))

with open(f"{OUT}/viewer_config.json", "w", encoding="utf-8") as fh:
    json.dump(config, fh, ensure_ascii=False, indent=2)
with open(f"{OUT}/scene.json", "w", encoding="utf-8") as fh:
    json.dump(scene, fh, ensure_ascii=False)
with open(f"{OUT}/pipeline.yml", "w", encoding="utf-8") as fh:
    fh.write(pipeline_text)

# what sticks out of its frame (the width of the texts is estimated)
frames_by_id = {fid: (x, y) for fid, x, y, _ in FRAMES}
for e in elements:
    fid = e.get("frameId")
    if fid and e["type"] != "frame":
        fx, fy = frames_by_id[fid]
        if e["x"] + e["width"] > fx + FW - 20 or e["y"] + e["height"] > fy + FH - 10:
            label = e.get("text") or e.get("customData", {}).get("osi4iotTex", {}).get("tex", e["type"])
            print(f"  outside its frame ({e['x'] + e['width'] - fx:.0f}, {e['y'] + e['height'] - fy:.0f}):", str(label)[:70].replace("\n", " "))
print("ok", len(elements), "elements,", len(FRAMES), "frames,", len(panels), "panels,", len(MODELS), "models")
