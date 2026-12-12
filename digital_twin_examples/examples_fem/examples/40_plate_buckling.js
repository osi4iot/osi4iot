/*---
title: Buckling of a plate in compression
category: Shells and plates
shows: "buckling of SHELL3D (the geometric stiffness of the co-rotational shell), hard simple supports"
benchmark: "Ncr = k·π²·D/b², k = min over m of (m·b/a + a/(m·b))²"
simulator:
  ab: {label: Aspect ratio a/b, units: "-", min: 0.5, max: 3, default: 1, step: 0.1}
  t: {label: Thickness t, units: mm, min: 2, max: 20, default: 5, step: 0.5}
  n: {label: Elements across b, units: "-", min: 6, max: 16, default: 12, step: 1}
  mode: {label: Buckling mode shown, options: ["1", "2"]}
about: |
  A steel plate b = 1 m wide and a long, simply supported on its four edges, compressed along x. The edges hold the
  deflection and the rotation along them ("hard" simple supports: `rx` on the edges along y, `ry` on those along x).
  The buckling analysis gives the factor of the load and its shape: m half-waves along x.

  **Benchmark** (Bryan, 1891; Timoshenko & Gere §9.2): Ncr = k·π²·D/b² with k = min over m of (m·b/a + a/(m·b))²:
  4 for a square plate.

  **Animation:** the bar over the 3D model plays the buckling shape of the mode chosen in the simulator
  (`"animation": {"mode": n}` in the options of the 3D view), with its critical factor.
---*/
function example(p, fem) {
    const b = 1, a = p.ab * b, t = p.t / 1000, E = 210e9, nu = 0.3, D = (E * t ** 3) / (12 * (1 - nu * nu)), n = Math.round(p.n);
    const nx = Math.max(4, Math.round(n * p.ab));
    const model = {
        ...fem.Rect({ lx: a, ly: b, nx: nx, ny: n, elemType: "SHELL3D" }),
        problem: "structural",
        materials: { steel: { E: E, nu: nu } }, sections: { plate: { t: t } },
        supports: [
            { nodes: { union: ["left", "right"] }, fix: ["uz", "rx"] },
            { nodes: { union: ["bottom", "top"] }, fix: ["uz", "ry"] },
            { nodes: "left", fix: ["ux"] }, { nodes: "bl", fix: ["uy"] },
        ],
        loads: [{ boundary: "right", qx: -1000 }],
        analysis: { type: "buckling", modes: 2 },
    };
    let k = Infinity, mBest = 1;
    for (let m = 1; m <= 10; m++) { const km = Math.pow((m * b) / a + a / (m * b), 2); if (km < k) { k = km; mBest = m; } }
    return {
        model: model,
        view: { animation: { mode: Number(p.mode) || 1 } },
        report: (r) => ({
            rows: [
                { q: "Critical load Ncr", v: r.summary.criticalFactor, unit: "kN/m", target: (k * Math.PI ** 2 * D) / (b * b) / 1000, ref: "k·π²D/b²", tol: 0.03 },
                { q: "k", v: (r.summary.criticalFactor * 1000 * b * b) / (Math.PI ** 2 * D), target: k, ref: mBest + " half-wave(s)", tol: 0.03 },
                { q: "Critical stress", v: (r.summary.criticalFactor * 1000) / t / 1e6, unit: "MPa" },
            ],
        }),
    };
}
