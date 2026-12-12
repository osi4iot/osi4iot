#!/usr/bin/env python3
"""The PDFs of the classes (one Canvas frame per page, 16:9), for the students.

    python3 build_pdf.py            # both
    python3 build_pdf.py energy     # or thermo

Reads the viewer_data.zip of each class (the Canvas scene, the layout with its panels, the pipeline) and draws each
frame in SVG: the texts, the formulas, the lines and the shapes as they are in the Canvas (light, for printing), and
in the place of each panel a static picture with the default values of its simulator:
- the charts (xy, 3D surface, colour map) with the data the pipeline would publish (its Function nodes, taken from the
  zip's pipeline, run here: those of plain JavaScript with node, those that use go.fem with the fem_viewer of the class);
- the 3D models, with the result the frame talks about, seen from the front (they are 2D models);
- the simulators, as a table of their parameters.
The texts with live values ({{dtm2sim.…}}) carry those of the same calculations. Chrome (headless) prints it to PDF.
It needs google-chrome, node, Go and PyYAML; the platform's go.fem is read from ../../images/pipelines (fem_viewer).
"""
import base64
import html
import io
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import zipfile

import yaml

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PIPELINES = os.path.join(ROOT, "..", "images", "pipelines")

CLASSES = {
    "energy": {
        "dir": "class_potential_energy",
        "pdf": "Principle_of_minimum_total_potential_energy.pdf",
        "title": "Principle of minimum total potential energy",
        # the result each model is coloured with
        "fields": {"m-3d": "Von_Mises"},
    },
    "thermo": {
        "dir": "class_thermomechanical_problems",
        "pdf": "Thermomechanical_problems.pdf",
        "title": "Thermomechanical problems",
        "fields": {"a-3d": "Disp_Magnitude", "b-3d": "Stress_XX", "c-3d": "Stress_XX", "d-3d": "Temperature"},
    },
}

FIELD_NAMES = {
    "Von_Mises": ("σ von Mises", "MPa", 1e-6),
    "Stress_XX": ("σx", "MPa", 1e-6),
    "Stress_YY": ("σy", "MPa", 1e-6),
    "Disp_Magnitude": ("|u|", "mm", 1e3),
    "Temperature": ("T", "°C", 1),
}

FONT = "Nunito, 'Segoe UI', 'DejaVu Sans', sans-serif"
INK, MUTED, GRID = "#212529", "#495057", "#e9ecef"


def esc(s):
    return html.escape(str(s), quote=True)


def num(v, d=2):
    return f"{v:.{d}f}".replace("-", "−")


# ---------------------------------------------------------------- colour maps

def turbo(t):
    t = min(1.0, max(0.0, t))
    r = 0.13572138 + t * (4.61539260 + t * (-42.66032258 + t * (132.13108234 + t * (-152.94239396 + t * 59.28637943))))
    g = 0.09140261 + t * (2.19418839 + t * (4.84296658 + t * (-14.18503333 + t * (4.27729857 + t * 2.82956604))))
    b = 0.10667330 + t * (12.64194608 + t * (-60.58204836 + t * (110.36276771 + t * (-89.90310912 + t * 27.34824973))))
    return rgb(r, g, b)


VIRIDIS = [(0.267, 0.005, 0.329), (0.283, 0.141, 0.458), (0.254, 0.265, 0.530), (0.207, 0.372, 0.553),
           (0.164, 0.471, 0.558), (0.128, 0.567, 0.551), (0.135, 0.659, 0.518), (0.267, 0.749, 0.441),
           (0.478, 0.821, 0.318), (0.741, 0.873, 0.150), (0.993, 0.906, 0.144)]


def viridis(t):
    t = min(1.0, max(0.0, t)) * (len(VIRIDIS) - 1)
    i = min(int(t), len(VIRIDIS) - 2)
    f = t - i
    a, b = VIRIDIS[i], VIRIDIS[i + 1]
    return rgb(*[a[k] + (b[k] - a[k]) * f for k in range(3)])


def rgb(r, g, b):
    c = lambda v: max(0, min(255, int(round(v * 255))))
    return f"#{c(r):02x}{c(g):02x}{c(b):02x}"


def shade(color, f):
    """A colour made darker by the factor f (0..1)."""
    r, g, b = (int(color[i:i + 2], 16) / 255 for i in (1, 3, 5))
    return rgb(r * f, g * f, b * f)


# ---------------------------------------------------------------- data of the panels

def function_nodes(z):
    """The Function nodes of the zip's pipeline, in its order: [(name, script)]."""
    pipeline = yaml.safe_load(z.read("pipeline/pipeline.yml"))
    return [(n["name"], n["settings"]["onMessageScript"]) for n in pipeline["nodes"]
            if n.get("type") == "Function" and n.get("settings", {}).get("onMessageScript")]


def run_node(cls, src, payload):
    """The answer of a Function node to a simulator's message (None if it does not answer), and with go.fem its 3D
    model (glb, results)."""
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as fh:
        fh.write(src)
        path = fh.name
    try:
        return run_script(cls, path, src, payload)
    finally:
        os.unlink(path)


def run_script(cls, path, src, payload):
    if "Go()" not in src:
        runner = ("const vm=require('vm');const fs=require('fs');"
                  "const src=fs.readFileSync(process.argv[1],'utf8');const p=JSON.parse(process.argv[2]);"
                  "const out=vm.runInNewContext(src+'\\n;JSON.stringify(process({topic:\"sim2dtm\",payload:P}))',{P:p});"
                  "console.log(out);")
        r = subprocess.run(["node", "-e", runner, path, json.dumps(payload)], capture_output=True, text=True, check=True)
        answer = json.loads(r.stdout)
        return (answer, None) if answer else (None, None)
    with tempfile.TemporaryDirectory() as d:
        with open(f"{d}/payload.json", "w") as fh:
            json.dump(payload, fh)
        env = dict(os.environ, GOFLAGS="-mod=mod", CGO_LDFLAGS="-L" + os.path.join(PIPELINES, "assets", "tokenizers_linux_amd64"))
        r = subprocess.run(["go", "run", ".", path, f"{d}/payload.json", d], cwd=os.path.join(ROOT, cls["dir"], "fem_viewer"),
                           env=env, capture_output=True, text=True)
        if r.returncode != 0:
            if "does not answer" in r.stderr:
                return None, None
            raise RuntimeError(f"{path}: {r.stderr}")
        answer = json.load(open(f"{d}/answer.json"))
        return answer, (open(f"{d}/model.glb", "rb").read(), json.load(open(f"{d}/results.json")))


def at_path(obj, path):
    """A value of the payload by its path (a.b.c; a.*.b gives the list of b of each element of a)."""
    parts = path.split(".")
    def go(o, i):
        if i == len(parts):
            return o
        p = parts[i]
        if p == "*":
            return [go(x, i + 1) for x in (o or [])]
        if isinstance(o, dict) and p in o:
            return go(o[p], i + 1)
        if isinstance(o, list) and p.isdigit() and int(p) < len(o):
            return go(o[int(p)], i + 1)
        return None
    return go(obj, 0)


def evaluator(expression):
    code = compile(expression.replace("^", "**"), "<formula>", "eval")
    env = {k: getattr(math, k) for k in ("sqrt", "sin", "cos", "tan", "exp", "log", "log10", "atan", "asin", "acos", "pi", "e")}
    env["abs"] = abs
    def f(**names):
        try:
            return eval(code, {"__builtins__": {}}, dict(env, **names))
        except (ZeroDivisionError, ValueError, OverflowError):
            return float("nan")
    return f


def params_of(spec, payload):
    out = {}
    for p in spec.get("params", []):
        v = p.get("value")
        if p.get("topicRef") and payload is not None:
            live = at_path(payload, p["path"])
            if isinstance(live, (int, float)):
                v = live
        out[p["name"]] = v
    return out


def window_of(spec, payload):
    w = {k: spec.get(k) for k in ("xMin", "xMax", "yMin", "yMax")}
    if spec.get("range") and payload is not None:
        live = at_path(payload, spec["range"]["path"])
        if isinstance(live, dict):
            w.update({k: v for k, v in live.items() if isinstance(v, (int, float))})
    return w


# ---------------------------------------------------------------- charts

def nice_ticks(lo, hi, n=5):
    if not (math.isfinite(lo) and math.isfinite(hi)):
        return [], 0
    if hi - lo < 1e-12:
        lo, hi = lo - 1, hi + 1
    raw = (hi - lo) / n
    mag = 10 ** math.floor(math.log10(raw))
    step = min((s * mag for s in (1, 2, 2.5, 5, 10) if s * mag >= raw), default=10 * mag)
    first = math.ceil(lo / step - 1e-9) * step
    ticks, t = [], first
    while t <= hi + 1e-9 * step:
        ticks.append(0.0 if abs(t) < step * 1e-9 else t)
        t += step
    digits = max(0, -int(math.floor(math.log10(step) + 1e-9)))
    if step / 10 ** math.floor(math.log10(step)) == 2.5:
        digits += 1
    return ticks, digits


def padded(lo, hi):
    if hi - lo < 1e-12:
        return lo - 1, hi + 1
    m = 0.05 * (hi - lo)
    return lo - m, hi + m


def axes(w, h, xr, yr, x_label, y_label, left=70, right=18, top=14, bottom=52):
    """The frame of a chart: grid, ticks and labels; returns (svg, to_screen)."""
    pw, ph = w - left - right, h - top - bottom
    sx = lambda x: left + (x - xr[0]) / (xr[1] - xr[0]) * pw
    sy = lambda y: top + ph - (y - yr[0]) / (yr[1] - yr[0]) * ph
    out = []
    xt, xd = nice_ticks(*xr)
    yt, yd = nice_ticks(*yr)
    for t in xt:
        out.append(f'<line x1="{sx(t):.1f}" y1="{top}" x2="{sx(t):.1f}" y2="{top + ph}" stroke="{GRID}"/>')
        out.append(f'<text x="{sx(t):.1f}" y="{top + ph + 18}" font-size="13" fill="{MUTED}" text-anchor="middle">{esc(num(t, xd))}</text>')
    for t in yt:
        out.append(f'<line x1="{left}" y1="{sy(t):.1f}" x2="{left + pw}" y2="{sy(t):.1f}" stroke="{GRID}"/>')
        out.append(f'<text x="{left - 8}" y="{sy(t) + 4:.1f}" font-size="13" fill="{MUTED}" text-anchor="end">{esc(num(t, yd))}</text>')
    out.append(f'<rect x="{left}" y="{top}" width="{pw}" height="{ph}" fill="none" stroke="#adb5bd"/>')
    out.append(f'<text x="{left + pw / 2}" y="{h - 10}" font-size="14" fill="{INK}" text-anchor="middle">{esc(x_label or "")}</text>')
    out.append(f'<text transform="translate(16 {top + ph / 2}) rotate(-90)" font-size="14" fill="{INK}" text-anchor="middle">{esc(y_label or "")}</text>')
    return "\n".join(out), sx, sy


def xy_chart(data, payload, w, h):
    series = []
    for s in data["series"]:
        if s.get("source") == "@formula":
            fm = s["formula"]
            f = evaluator(fm["expression"])
            ps = params_of(fm, payload)
            win = window_of(fm, payload)
            n = int(fm.get("points", 100))
            xs = [win["xMin"] + (win["xMax"] - win["xMin"]) * i / (n - 1) for i in range(n)]
            pts = [(x, f(x=x, **ps)) for x in xs]
        else:
            xv, yv = at_path(payload, s["x"]), at_path(payload, s["y"])
            if not isinstance(xv, list):
                xv, yv = [xv], [yv]
            pts = [(a, b) for a, b in zip(xv, yv) if isinstance(a, (int, float)) and isinstance(b, (int, float))]
        pts = [(a, b) for a, b in pts if math.isfinite(a) and math.isfinite(b)]
        series.append((s, pts))
    allp = [p for _, pts in series for p in pts]
    if not allp:
        return f'<text x="{w / 2}" y="{h / 2}" text-anchor="middle" fill="{MUTED}">no data</text>'
    xr = padded(min(p[0] for p in allp), max(p[0] for p in allp))
    yr = padded(min(p[1] for p in allp), max(p[1] for p in allp))
    legend = data.get("legend", False)
    # the entries of the legend, in rows that fit the width
    entries, row, x = [], 0, 70
    for s, _ in series:
        width = 34 + 7.6 * len(s.get("name", ""))
        if x + width > w - 10 and x > 70:
            row, x = row + 1, 70
        entries.append((s, x, 16 + 22 * row))
        x += width + 14
    top = (34 + 22 * row) if legend else 14
    frame, sx, sy = axes(w, h, xr, yr, data.get("xLabel"), data.get("yLabel"), top=top)
    out = [frame]
    for s, pts in series:
        color = s.get("color", "#5794f2")
        if s.get("style") == "scatter" or len(pts) == 1:
            out += [f'<circle cx="{sx(a):.1f}" cy="{sy(b):.1f}" r="5" fill="{color}"/>' for a, b in pts]
        else:
            d = " ".join(f"{sx(a):.1f},{sy(b):.1f}" for a, b in pts)
            out.append(f'<polyline points="{d}" fill="none" stroke="{color}" stroke-width="2.5" stroke-linejoin="round"/>')
    if legend:
        for s, x, y in entries:
            color = s.get("color", "#5794f2")
            if s.get("style") == "scatter":
                out.append(f'<circle cx="{x + 9}" cy="{y}" r="5" fill="{color}"/>')
            else:
                out.append(f'<line x1="{x}" y1="{y}" x2="{x + 18}" y2="{y}" stroke="{color}" stroke-width="3"/>')
            out.append(f'<text x="{x + 24}" y="{y + 5}" font-size="14" fill="{INK}">{esc(s.get("name", ""))}</text>')
    return "\n".join(out)


def grid_of(spec, payload, steps):
    f = evaluator(spec["expression"])
    ps = params_of(spec, payload)
    win = window_of(spec, payload)
    cap = ps.get(spec["clipAbove"]) if spec.get("clipAbove") else None
    xs = [win["xMin"] + (win["xMax"] - win["xMin"]) * i / steps for i in range(steps + 1)]
    ys = [win["yMin"] + (win["yMax"] - win["yMin"]) * j / steps for j in range(steps + 1)]
    z = [[f(x=x, y=y, **ps) for x in xs] for y in ys]
    if cap is not None:
        z = [[v if v <= cap else float("nan") for v in row] for row in z]
    return xs, ys, z, cap


def clip_below(poly, cap):
    """The part of a polygon (i, j, z) with z <= cap."""
    out = []
    for k, p in enumerate(poly):
        q = poly[(k + 1) % len(poly)]
        if p[2] <= cap:
            out.append(p)
        if (p[2] - cap) * (q[2] - cap) < 0:
            t = (cap - p[2]) / (q[2] - p[2])
            out.append((p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), cap))
    return out


def surface_chart(data, payload, w, h):
    spec = data["surface"]
    raw = dict(spec, clipAbove=None)
    xs, ys, z, _ = grid_of(raw, payload, 80)
    cap = params_of(spec, payload).get(spec["clipAbove"]) if spec.get("clipAbove") else None
    vals = [v for row in z for v in row if math.isfinite(v) and (cap is None or v <= cap)]
    zmin, zmax = min(vals), (cap if cap is not None else max(vals))
    n = len(xs) - 1
    az, el = math.radians(-50), math.radians(38)
    def project(i, j, v):
        X, Y = i / n - 0.5, j / n - 0.5
        Z = (v - zmin) / (zmax - zmin) * 0.55 - 0.275
        u = X * math.cos(az) - Y * math.sin(az)
        d = X * math.sin(az) + Y * math.cos(az)
        # (a height field: drawn from the farthest cells to the nearest, by their distance in plan)
        return u, Z * math.cos(el) + d * math.sin(el), d
    quads = []
    for j in range(n):
        for i in range(n):
            c = [(i, j, z[j][i]), (i + 1, j, z[j][i + 1]), (i + 1, j + 1, z[j + 1][i + 1]), (i, j + 1, z[j + 1][i])]
            if not all(math.isfinite(v[2]) for v in c):
                continue
            if cap is not None:
                c = clip_below(c, cap)
                if len(c) < 3:
                    continue
            p = [project(*v) for v in c]
            # a light from the viewer, a little from above: the shading tells the shape
            # the normal of the cell (from the slopes of the field) against the direction to the viewer
            zs = lambda v: (v - zmin) / (zmax - zmin) * 0.55
            gx = (zs(z[j][i + 1]) + zs(z[j + 1][i + 1]) - zs(z[j][i]) - zs(z[j + 1][i])) / 2 * n
            gy = (zs(z[j + 1][i]) + zs(z[j + 1][i + 1]) - zs(z[j][i]) - zs(z[j][i + 1])) / 2 * n
            nrm = (-gx, -gy, 1.0)
            view = (-math.cos(el) * math.sin(az), -math.cos(el) * math.cos(az), math.sin(el))
            light = abs(sum(a * b for a, b in zip(nrm, view))) / math.sqrt(gx * gx + gy * gy + 1)
            quads.append((sum(q[2] for q in p) / len(p), p, sum(v[2] for v in c) / len(c), 0.55 + 0.45 * light))
    # the floor and its axes, at zmin
    floor = [project(0, 0, zmin), project(n, 0, zmin), project(n, n, zmin), project(0, n, zmin)]
    top_ = [project(0, 0, zmax), project(n, 0, zmax), project(n, n, zmax), project(0, n, zmax)]
    pts = [q for _, p, _, _ in quads for q in p] + floor + top_
    us, vs = [p[0] for p in pts], [p[1] for p in pts]
    margin_l, margin_r, margin_t, margin_b = 70, 90, 20, 50
    scale = min((w - margin_l - margin_r) / (max(us) - min(us)), (h - margin_t - margin_b) / (max(vs) - min(vs)))
    ox = margin_l + ((w - margin_l - margin_r) - scale * (max(us) - min(us))) / 2 - scale * min(us)
    oy = margin_t + ((h - margin_t - margin_b) - scale * (max(vs) - min(vs))) / 2 + scale * max(vs)
    S = lambda p: (ox + scale * p[0], oy - scale * p[1])
    out = []
    poly = " ".join("%.1f,%.1f" % S(p) for p in floor)
    out.append(f'<polygon points="{poly}" fill="#f8f9fa" stroke="#adb5bd"/>')
    # grid lines on the floor
    xt, xd = nice_ticks(xs[0], xs[-1])
    yt, yd = nice_ticks(ys[0], ys[-1])
    fx = lambda x: (x - xs[0]) / (xs[-1] - xs[0]) * n
    fy = lambda y: (y - ys[0]) / (ys[-1] - ys[0]) * n
    for t in xt:
        a, b = S(project(fx(t), 0, zmin)), S(project(fx(t), n, zmin))
        out.append(f'<line x1="{a[0]:.1f}" y1="{a[1]:.1f}" x2="{b[0]:.1f}" y2="{b[1]:.1f}" stroke="{GRID}"/>')
        out.append(f'<text x="{a[0]:.1f}" y="{a[1] + 18:.1f}" font-size="12" fill="{MUTED}" text-anchor="middle">{esc(num(t, xd))}</text>')
    for t in yt:
        a, b = S(project(0, fy(t), zmin)), S(project(n, fy(t), zmin))
        out.append(f'<line x1="{a[0]:.1f}" y1="{a[1]:.1f}" x2="{b[0]:.1f}" y2="{b[1]:.1f}" stroke="{GRID}"/>')
        out.append(f'<text x="{b[0] + 6:.1f}" y="{b[1] + 12:.1f}" font-size="12" fill="{MUTED}">{esc(num(t, yd))}</text>')
    a, b = S(project(n / 2, 0, zmin)), S(project(n, n / 2, zmin))
    out.append(f'<text x="{a[0]:.1f}" y="{a[1] + 38:.1f}" font-size="14" fill="{INK}" text-anchor="middle">{esc(spec.get("xLabel", "x"))}</text>')
    out.append(f'<text x="{b[0] + 44:.1f}" y="{b[1] + 30:.1f}" font-size="14" fill="{INK}">{esc(spec.get("yLabel", "y"))}</text>')
    cmap = turbo if spec.get("colors") == "turbo" else viridis
    for _, p, v, light in sorted(quads, key=lambda q: -q[0]):
        c = shade(cmap((v - zmin) / (zmax - zmin)), light)
        poly = " ".join("%.1f,%.1f" % S(q) for q in p)
        out.append(f'<polygon points="{poly}" fill="{c}" stroke="{c}" stroke-width="0.3"/>')
    out.append(colorbar(w - 70, margin_t + 10, 16, h - margin_t - margin_b - 20, zmin, zmax, cmap, spec.get("zLabel", "")))
    return "\n".join(out)


def colorbar(x, y, bw, bh, lo, hi, cmap, label):
    out = []
    n = 40
    for k in range(n):
        out.append(f'<rect x="{x}" y="{y + bh * k / n:.1f}" width="{bw}" height="{bh / n + 0.6:.1f}" fill="{cmap(1 - (k + 0.5) / n)}"/>')
    out.append(f'<rect x="{x}" y="{y}" width="{bw}" height="{bh}" fill="none" stroke="#adb5bd"/>')
    ticks, d = nice_ticks(lo, hi, 4)
    for t in ticks:
        ty = y + bh * (1 - (t - lo) / (hi - lo))
        out.append(f'<text x="{x + bw + 5}" y="{ty + 4:.1f}" font-size="12" fill="{MUTED}">{esc(num(t, d))}</text>')
    out.append(f'<text x="{x + bw / 2}" y="{y - 8}" font-size="13" fill="{INK}" text-anchor="middle">{esc(label)}</text>')
    return "\n".join(out)


def heatmap_chart(data, payload, w, h):
    spec = data["surface"]
    xs, ys, z, cap = grid_of(spec, payload, 140)
    vals = [v for row in z for v in row if math.isfinite(v)]
    zmin, zmax = min(vals), (cap if cap is not None else max(vals))
    cmap = turbo if spec.get("colors", "turbo") == "turbo" else viridis
    frame, sx, sy = axes(w - 80, h, (xs[0], xs[-1]), (ys[0], ys[-1]), spec.get("xLabel"), spec.get("yLabel"))
    out = [frame]  # its grid under the colours
    n = len(xs) - 1
    for j in range(n + 1):
        for i in range(n + 1):
            v = z[j][i]
            if not math.isfinite(v):
                continue
            x0 = sx(xs[max(i - 1, 0)] / 2 + xs[i] / 2) if i else sx(xs[0])
            x1 = sx(xs[min(i + 1, n)] / 2 + xs[i] / 2) if i < n else sx(xs[n])
            y0 = sy(ys[min(j + 1, n)] / 2 + ys[j] / 2) if j < n else sy(ys[n])
            y1 = sy(ys[max(j - 1, 0)] / 2 + ys[j] / 2) if j else sy(ys[0])
            c = cmap((v - zmin) / (zmax - zmin))
            out.append(f'<rect x="{x0:.1f}" y="{y0:.1f}" width="{x1 - x0 + 0.4:.1f}" height="{y1 - y0 + 0.4:.1f}" fill="{c}"/>')
    if spec.get("contours"):
        levels = int(spec.get("contourLevels", 10))
        for k in range(1, levels + 1):
            lv = zmin + (zmax - zmin) * k / (levels + 1)
            for a, b in contour_segments(xs, ys, z, lv):
                out.append(f'<line x1="{sx(a[0]):.1f}" y1="{sy(a[1]):.1f}" x2="{sx(b[0]):.1f}" y2="{sy(b[1]):.1f}" stroke="#212529" stroke-opacity="0.55" stroke-width="1"/>')
    out.append(f'<rect x="{sx(xs[0]):.1f}" y="{sy(ys[-1]):.1f}" width="{sx(xs[-1]) - sx(xs[0]):.1f}" height="{sy(ys[0]) - sy(ys[-1]):.1f}" fill="none" stroke="#adb5bd"/>')
    out.append(colorbar(w - 60, 24, 16, h - 90, zmin, zmax, cmap, spec.get("zLabel", "")))
    return "\n".join(out)


def contour_segments(xs, ys, z, lv):
    segs = []
    for j in range(len(ys) - 1):
        for i in range(len(xs) - 1):
            c = [(xs[i], ys[j], z[j][i]), (xs[i + 1], ys[j], z[j][i + 1]), (xs[i + 1], ys[j + 1], z[j + 1][i + 1]), (xs[i], ys[j + 1], z[j + 1][i])]
            if not all(math.isfinite(p[2]) for p in c):
                continue
            cuts = []
            for k in range(4):
                p, q = c[k], c[(k + 1) % 4]
                if (p[2] - lv) * (q[2] - lv) < 0:
                    t = (lv - p[2]) / (q[2] - p[2])
                    cuts.append((p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])))
            if len(cuts) == 2:
                segs.append((cuts[0], cuts[1]))
            elif len(cuts) == 4:
                segs += [(cuts[0], cuts[1]), (cuts[2], cuts[3])]
    return segs


# ---------------------------------------------------------------- the FEM models

def glb_meshes(glb):
    n = struct.unpack_from("<I", glb, 12)[0]
    js = json.loads(glb[20:20 + n])
    off = 20 + n + 8
    def acc(i):
        a = js["accessors"][i]
        bv = js["bufferViews"][a["bufferView"]]
        start = off + bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        fmt = {5126: "f", 5125: "I", 5123: "H"}[a["componentType"]]
        comp = {"SCALAR": 1, "VEC3": 3}[a["type"]]
        flat = struct.unpack_from("<" + fmt * (a["count"] * comp), glb, start)
        return [flat[k:k + comp] for k in range(0, len(flat), comp)] if comp > 1 else list(flat)
    out = {}
    for m in js["meshes"]:
        for p in m["primitives"]:
            pos = acc(p["attributes"]["POSITION"])
            idx = acc(p["indices"]) if "indices" in p else list(range(len(pos)))
            out[m["name"]] = (pos, idx)
    return out


def model_chart(model, field, w, h):
    glb, results = model
    meshes = glb_meshes(glb)
    mesh = next(m for m in results["meshResults"] if not m.get("symbols") and not m.get("diagram"))
    pos, idx = meshes[mesh["name"]]
    conn = mesh["elemConnectivities"]["array"]
    rf = mesh["resultFields"][field]
    key = next(iter(rf["modalValues"]))
    values = rf["modalValues"][key]["array"]
    name, unit, factor = FIELD_NAMES.get(field, (field, "", 1))
    vertex = [values[conn[v] - 1] * factor for v in range(len(pos))]
    lo, hi = min(vertex), max(vertex)
    # an almost uniform field is shown uniform: a scale of ±10 % around it (the rest is numerical noise)
    if hi - lo < 0.02 * max(abs(lo), abs(hi)) or hi - lo < 1e-9:
        mid, half = (lo + hi) / 2, max(0.1 * abs((lo + hi) / 2), 1e-6, (hi - lo) / 2)
        lo, hi = mid - half, mid + half
    symbols = [(m["symbols"], meshes[m["name"]]) for m in results["meshResults"] if m.get("symbols") in ("loads", "supports")]
    allp = list(pos) + [p for _, (ps, _) in symbols for p in ps]
    xs, ys = [p[0] for p in allp], [p[1] for p in allp]
    left, right, top, bottom = 16, 110, 16, 16
    scale = min((w - left - right) / (max(xs) - min(xs)), (h - top - bottom) / (max(ys) - min(ys)))
    ox = left + ((w - left - right) - scale * (max(xs) - min(xs))) / 2 - scale * min(xs)
    oy = top + ((h - top - bottom) - scale * (max(ys) - min(ys))) / 2 + scale * max(ys)
    S = lambda p: "%.1f,%.1f" % (ox + scale * p[0], oy - scale * p[1])
    out = []
    edge = "#495057" if len(idx) < 3 * 3000 else "none"
    for k in range(0, len(idx) - 2, 3):
        a, b, c = idx[k], idx[k + 1], idx[k + 2]
        v = (vertex[a] + vertex[b] + vertex[c]) / 3
        col = turbo((v - lo) / (hi - lo))
        out.append(f'<polygon points="{S(pos[a])} {S(pos[b])} {S(pos[c])}" fill="{col}" stroke="{col}" stroke-width="0.5"/>')
    if edge != "none":
        for k in range(0, len(idx) - 2, 3):
            a, b, c = idx[k], idx[k + 1], idx[k + 2]
            out.append(f'<polygon points="{S(pos[a])} {S(pos[b])} {S(pos[c])}" fill="none" stroke="{edge}" stroke-opacity="0.25" stroke-width="0.4"/>')
    for kind, (ps, ix) in symbols:
        col = {"loads": "#e8504f", "supports": "#7d9bff"}[kind]
        for k in range(0, len(ix) - 2, 3):
            out.append(f'<polygon points="{S(ps[ix[k]])} {S(ps[ix[k + 1]])} {S(ps[ix[k + 2]])}" fill="{col}" stroke="{col}" stroke-width="0.3"/>')
    out.append(colorbar(w - 80, 34, 16, h - 60, lo, hi, turbo, f"{name} ({unit})"))
    return "\n".join(out), f"{name} ({unit})"


# ---------------------------------------------------------------- the panels

def simulator_panel(fmt, w, h):
    keys = list(fmt.keys())
    row = min(78, (h - 10) / max(1, len(keys)))
    out = []
    for i, k in enumerate(keys):
        p = fmt[k]
        y = 8 + i * row
        v = p.get("defaultValue", 0)
        units = p.get("units", "")
        step = p.get("step", 1)
        d = max(0, -int(math.floor(math.log10(step)))) if step and step < 1 else 0
        out.append(f'<text x="10" y="{y + 20:.1f}" font-size="16" fill="{INK}">{esc(p.get("label", k))}</text>')
        out.append(f'<text x="{w - 10}" y="{y + 20:.1f}" font-size="16" font-weight="700" fill="{INK}" text-anchor="end">{esc(num(v, d))} {esc(units)}</text>')
        lo, hi = p.get("minValue", 0), p.get("maxValue", 1)
        t = (v - lo) / (hi - lo) if hi > lo else 0
        x0, x1, ty = 10, w - 10, y + 38
        out.append(f'<line x1="{x0}" y1="{ty:.1f}" x2="{x1}" y2="{ty:.1f}" stroke="#dee2e6" stroke-width="4" stroke-linecap="round"/>')
        out.append(f'<line x1="{x0}" y1="{ty:.1f}" x2="{x0 + t * (x1 - x0):.1f}" y2="{ty:.1f}" stroke="#3b82f6" stroke-width="4" stroke-linecap="round"/>')
        out.append(f'<circle cx="{x0 + t * (x1 - x0):.1f}" cy="{ty:.1f}" r="7" fill="#3b82f6" stroke="#ffffff" stroke-width="2"/>')
        out.append(f'<text x="{x0}" y="{ty + 18:.1f}" font-size="12" fill="{MUTED}">{esc(num(lo, d))}</text>')
        out.append(f'<text x="{x1}" y="{ty + 18:.1f}" font-size="12" fill="{MUTED}" text-anchor="end">{esc(num(hi, d))}</text>')
    return "\n".join(out)


def panel_svg(panel, x, y, w, h, payload, model, field):
    head = 38
    note = ""
    cw, ch = w - 16, h - head - 12
    if panel["type"] == "simulator":
        body = simulator_panel(panel.get("format", {}), cw, ch)
        note = "default values"
    elif panel["type"] == "model":
        if model is None:
            body = f'<text x="{cw / 2}" y="{ch / 2}" text-anchor="middle" fill="{MUTED}">no model</text>'
        else:
            body, label = model_chart(model, field, cw, ch)
            note = "colour: " + label
    else:
        data = panel["data"]
        kind = data.get("kind", "xy")
        body = {"xy": xy_chart, "surface": surface_chart, "heatmap": heatmap_chart}[kind](data, payload, cw, ch)
    out = [f'<g transform="translate({x:.2f} {y:.2f})" font-family="{esc(FONT)}">',
           f'<rect x="0.5" y="0.5" width="{w - 1:.1f}" height="{h - 1:.1f}" rx="10" fill="#ffffff" stroke="#ced4da"/>',
           f'<text x="14" y="25" font-size="16" font-weight="700" fill="{INK}">{esc(panel.get("title", ""))}</text>']
    if note:
        out.append(f'<text x="{w - 14:.1f}" y="25" font-size="13" fill="{MUTED}" text-anchor="end">{esc(note)}</text>')
    out += [f'<line x1="1" y1="{head}" x2="{w - 1:.1f}" y2="{head}" stroke="#e9ecef"/>',
            f'<svg x="8" y="{head + 6}" width="{cw:.1f}" height="{ch:.1f}" overflow="hidden">{body}</svg>', "</g>"]
    return "\n".join(out)


# ---------------------------------------------------------------- the canvas

ASC, DESC = 1.011, -0.353  # Nunito, as the canvas measures it


def live_text(text, payload):
    def sub(m):
        path, digits = m.group(1), m.group(2)
        if payload is None or not path.startswith("dtm2sim."):
            return "–"
        v = at_path(payload, path[len("dtm2sim."):])
        if v is None:
            return "–"
        if isinstance(v, (int, float)) and digits is not None:
            return num(v, int(digits))
        if isinstance(v, float):
            return f"{v:g}"
        return str(v)
    return re.sub(r"\{\{\s*([^}|]+?)\s*(?:\|(\d+))?\s*\}\}", sub, text)


def dash(e):
    sw = e.get("strokeWidth", 2)
    return {"dashed": f' stroke-dasharray="{8} {8 + sw}"', "dotted": f' stroke-dasharray="1.5 {6 + sw}"'}.get(e.get("strokeStyle"), "")


def arrowhead(kind, tip, prev, sw, color):
    dx, dy = tip[0] - prev[0], tip[1] - prev[1]
    length = math.hypot(dx, dy)
    if length == 0 or not kind:
        return ""
    ux, uy = dx / length, dy / length
    size = min(25 + sw, 0.5 * length) if kind in ("arrow", "triangle") else 10
    ang = math.radians(20 if kind == "arrow" else 25)
    def side(s):
        ca, sa = math.cos(s * ang), math.sin(s * ang)
        return (tip[0] - size * (ux * ca - uy * sa), tip[1] - size * (uy * ca + ux * sa))
    a, b = side(1), side(-1)
    if kind == "arrow":
        return f'<polyline points="{a[0]:.1f},{a[1]:.1f} {tip[0]:.1f},{tip[1]:.1f} {b[0]:.1f},{b[1]:.1f}" fill="none" stroke="{color}" stroke-width="{sw}" stroke-linecap="round" stroke-linejoin="round"/>'
    if kind == "triangle":
        return f'<polygon points="{a[0]:.1f},{a[1]:.1f} {tip[0]:.1f},{tip[1]:.1f} {b[0]:.1f},{b[1]:.1f}" fill="{color}" stroke="{color}" stroke-width="{sw}"/>'
    if kind == "bar":
        return f'<line x1="{tip[0] - 8 * uy:.1f}" y1="{tip[1] + 8 * ux:.1f}" x2="{tip[0] + 8 * uy:.1f}" y2="{tip[1] - 8 * ux:.1f}" stroke="{color}" stroke-width="{sw}"/>'
    return f'<circle cx="{tip[0]:.1f}" cy="{tip[1]:.1f}" r="{3 + sw}" fill="{color}"/>'


def element_svg(e, files, payload, panels, models, fields):
    t = e["type"]
    x, y, w, h = e["x"], e["y"], e.get("width", 0), e.get("height", 0)
    stroke = e.get("strokeColor", "#1e1e1e")
    fill = e.get("backgroundColor", "transparent")
    fill = "none" if fill == "transparent" else fill
    stroke_attr = "none" if stroke == "transparent" else stroke
    sw = e.get("strokeWidth", 2)
    out = ""
    if t == "text":
        fs = e["fontSize"]
        lh = fs * e.get("lineHeight", 1.25)
        base = fs * ASC + (lh - fs * (ASC - DESC)) / 2
        align = e.get("textAlign", "left")
        anchor, ax = {"left": ("start", x), "center": ("middle", x + w / 2), "right": ("end", x + w)}[align]
        lines = live_text(e["text"], payload).split("\n")
        spans = "".join(f'<tspan x="{ax:.2f}" y="{y + base + i * lh:.2f}">{esc(l) if l else " "}</tspan>' for i, l in enumerate(lines))
        out = f'<text font-family="{esc(FONT)}" font-size="{fs}" fill="{stroke}" text-anchor="{anchor}" xml:space="preserve">{spans}</text>'
    elif t == "image":
        f = files.get(e.get("fileId"))
        if f:
            out = f'<image href="{f["dataURL"]}" x="{x}" y="{y}" width="{w}" height="{h}" preserveAspectRatio="none"/>'
    elif t in ("line", "arrow"):
        pts = [(x + p[0], y + p[1]) for p in e["points"]]
        d = " ".join(f"{p[0]:.2f},{p[1]:.2f}" for p in pts)
        closed = t == "line" and len(pts) > 2 and math.dist(pts[0], pts[-1]) < 1 and fill != "none"
        if closed:
            out = f'<polygon points="{d}" fill="{fill}" stroke="{stroke_attr}" stroke-width="{sw}"{dash(e)} stroke-linejoin="round"/>'
        else:
            out = f'<polyline points="{d}" fill="none" stroke="{stroke_attr}" stroke-width="{sw}"{dash(e)} stroke-linecap="round" stroke-linejoin="round"/>'
        if t == "arrow" and len(pts) >= 2:
            out += arrowhead(e.get("endArrowhead"), pts[-1], pts[-2], sw, stroke)
            out += arrowhead(e.get("startArrowhead"), pts[0], pts[1], sw, stroke)
    elif t == "rectangle":
        r = 0
        if e.get("roundness"):
            m = min(w, h)
            r = (m * 0.25 if m <= 128 else 32) if e["roundness"].get("type") == 3 else m * 0.25
        out = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r:.1f}" fill="{fill}" stroke="{stroke_attr}" stroke-width="{sw}"{dash(e)}/>'
    elif t == "ellipse":
        out = f'<ellipse cx="{x + w / 2}" cy="{y + h / 2}" rx="{w / 2}" ry="{h / 2}" fill="{fill}" stroke="{stroke_attr}" stroke-width="{sw}"{dash(e)}/>'
    elif t == "embeddable":
        pid = (e.get("link") or "").rsplit("/", 1)[-1]
        if pid in panels:
            return panel_svg(panels[pid], x, y, w, h, payload, models.get(pid), fields.get(pid))
    if not out:
        return ""
    attrs = ""
    if e.get("opacity", 100) < 100:
        attrs += f' opacity="{e["opacity"] / 100}"'
    if e.get("angle"):
        attrs += f' transform="rotate({math.degrees(e["angle"]):.3f} {x + w / 2:.2f} {y + h / 2:.2f})"'
    return f"<g{attrs}>{out}</g>" if attrs else out


# ---------------------------------------------------------------- one class

def panels_of(layout):
    found = {}
    def walk(o):
        if isinstance(o, dict):
            if isinstance(o.get("id"), str) and o.get("type") in ("dataChart", "simulator", "model", "text", "image"):
                found[o["id"]] = o
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    walk(layout)
    return found


def build(name):
    cls = CLASSES[name]
    folder = os.path.join(ROOT, cls["dir"])
    z = zipfile.ZipFile(os.path.join(folder, "viewer_data.zip"))
    scene_path = next(n for n in z.namelist() if n.endswith("canvas/scene.json"))
    slide = scene_path.split("/")[1]
    scene = json.loads(z.read(scene_path))
    inner = zipfile.ZipFile(io.BytesIO(z.read("viewer_config.zip")))
    config = json.loads(inner.read(next(n for n in inner.namelist() if n.endswith(".json"))))
    panels = panels_of(config)
    elements = [e for e in scene["elements"] if not e.get("isDeleted")]
    frames = [e for e in elements if e["type"] == "frame"]
    frames.sort(key=lambda f: int(re.match(r"\s*(\d+)", f.get("name") or "0").group(1)) if re.match(r"\s*\d+", f.get("name") or "") else 0)
    files = scene.get("files", {})
    nodes = function_nodes(z)
    pages = []
    for f in frames:
        inside = [e for e in elements if e.get("frameId") == f["id"] and e["type"] != "frame"]
        sims = [panels[p] for p in ((e.get("link") or "").rsplit("/", 1)[-1] for e in inside if e["type"] == "embeddable") if p in panels and panels[p]["type"] == "simulator"]
        payload, models = None, {}
        if sims:
            values = {k: v.get("defaultValue") for k, v in sims[0].get("format", {}).items()}
            values["$slide"] = f"{slide}:{f['id']}"
            for node_name, script in nodes:
                answer, model = run_node(cls, script, values)
                if answer is not None:
                    payload = answer.get("payload", answer)
                    for e in inside:
                        pid = (e.get("link") or "").rsplit("/", 1)[-1]
                        if pid in panels and panels[pid]["type"] == "model" and model is not None:
                            models[pid] = model
                    break
            print(f"  {f.get('name')}: {'data of ' + node_name if payload is not None else 'no node answers'}")
        fx, fy, fw, fh = f["x"], f["y"], f["width"], f["height"]
        body = "\n".join(element_svg(e, files, payload, panels, models, cls["fields"]) for e in inside)
        clip = f"clip-{len(pages)}"
        pages.append(f'<section><svg xmlns="http://www.w3.org/2000/svg" viewBox="{fx} {fy} {fw} {fh}" width="1600" height="900">'
                     f'<defs><clipPath id="{clip}"><rect x="{fx}" y="{fy}" width="{fw}" height="{fh}"/></clipPath></defs>'
                     f'<rect x="{fx}" y="{fy}" width="{fw}" height="{fh}" fill="#ffffff"/>'
                     f'<g clip-path="url(#{clip})">{body}</g></svg></section>')
    fonts = os.path.join(HERE, "fonts")
    doc = f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>{esc(cls['title'])}</title><style>
@font-face {{ font-family: Nunito; src: url("file://{fonts}/Nunito-latin.woff2") format("woff2"); font-weight: 100 900;
  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD; }}
@font-face {{ font-family: Nunito; src: url("file://{fonts}/Nunito-latin-ext.woff2") format("woff2"); font-weight: 100 900;
  unicode-range: U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF; }}
@page {{ size: 1600px 900px; margin: 0; }}
html, body {{ margin: 0; padding: 0; }}
section {{ width: 1600px; height: 900px; overflow: hidden; break-after: page; }}
section:last-child {{ break-after: auto; }}
svg {{ display: block; }}
</style></head><body>
{chr(10).join(pages)}
</body></html>"""
    with tempfile.TemporaryDirectory() as d:
        page = os.path.join(d, "class.html")
        with open(page, "w", encoding="utf-8") as fh:
            fh.write(doc)
        pdf = os.path.join(folder, cls["pdf"])
        subprocess.run(["google-chrome", "--headless=new", "--disable-gpu", "--no-pdf-header-footer", "--allow-file-access-from-files",
                        "--virtual-time-budget=10000", f"--print-to-pdf={pdf}", "file://" + page],
                       check=True, capture_output=True)
        if os.environ.get("KEEP_HTML"):
            shutil.copy(page, os.path.join(HERE, name + ".html"))
    print(f"{cls['dir']}/{cls['pdf']}: {len(pages)} pages")


if __name__ == "__main__":
    for name in sys.argv[1:] or list(CLASSES):
        build(name)
