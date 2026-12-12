/*---
title: Vibration of a plate
category: Dynamics
shows: "modes of SHELL3D, the animation of a mode of a plate"
benchmark: "f_mn = (π/2)·(m²/a² + n²/b²)·√(D/(ρt)) (simply supported)"
simulator:
  a: {label: Side a, units: m, min: 0.5, max: 2, default: 1, step: 0.1}
  b: {label: Side b, units: m, min: 0.5, max: 2, default: 0.8, step: 0.1}
  t: {label: Thickness t, units: mm, min: 2, max: 20, default: 5, step: 0.5}
  mode: {label: Mode shown, units: "-", min: 1, max: 4, default: 1, step: 1}
about: |
  A simply supported steel plate: its edges hold the deflection and two corners hold it in its plane. The modal
  analysis gives its modes, and the 3D model plays the one chosen: m half-waves along x and n along y.

  **Benchmark** (Leissa, *Vibration of Plates*, NASA SP-160, 1969): f_mn = (π/2)·(m²/a² + n²/b²)·√(D/(ρt)), with
  D = E·t³/(12(1 − ν²)). The table compares the four lowest: the DKT triangles are a little stiff, more so in the
  higher modes.
---*/
function example(p, fem) {
    const a = p.a, b = p.b, t = p.t / 1000, E = 210e9, nu = 0.3, rho = 7850, D = (E * t ** 3) / (12 * (1 - nu * nu));
    const nx = Math.max(6, Math.round(16 * a / Math.max(a, b))), ny = Math.max(6, Math.round(16 * b / Math.max(a, b)));
    const model = {
        ...fem.Rect({ lx: a, ly: b, nx: nx, ny: ny, elemType: "SHELL3D" }),
        problem: "structural",
        materials: { steel: { E: E, nu: nu, rho: rho } }, sections: { plate: { t: t } },
        supports: [{ nodes: { union: [{ union: ["left", "right"] }, { union: ["bottom", "top"] }] }, fix: ["uz"] }, { nodes: "bl", fix: ["ux", "uy"] }, { nodes: "br", fix: ["uy"] }],
        analysis: { type: "modal", modes: 4 },
    };
    const list = [];
    for (let m = 1; m <= 5; m++) for (let n = 1; n <= 5; n++) list.push({ f: (Math.PI / 2) * (m * m / (a * a) + n * n / (b * b)) * Math.sqrt(D / (rho * t)), mn: m + "," + n });
    list.sort((x, y) => x.f - y.f);
    return {
        model: model,
        view: { animation: { mode: Math.round(p.mode) } },
        report: (r) => ({
            rows: r.modes.slice(0, 4).map((md, k) => ({ q: "f" + (k + 1) + " (m, n = " + list[k].mn + ")", v: md.f, unit: "Hz", target: list[k].f, ref: "Leissa (1969)", tol: 0.04 })),
        }),
    };
}
