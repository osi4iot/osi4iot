/*---
title: A load applied suddenly (Newmark)
category: Dynamics
shows: "transient analysis, Newmark (direct) or modal superposition (Duhamel), Rayleigh damping, time functions"
benchmark: "peak = static·(1 + e^(−πξ/√(1 − ξ²))): twice the static without damping"
simulator:
  F: {label: Load F, units: kN, min: 1, max: 50, default: 10, step: 1}
  xi: {label: Damping ratio ξ, units: "%", min: 0, max: 20, default: 0, step: 1}
  rise: {label: Rise time / period, units: "-", min: 0, max: 2, default: 0, step: 0.1}
  method: {label: Method, options: [direct, modal]}
charts:
  - title: Displacement of the top
    x: t
    xLabel: t (s)
    yLabel: mm
    series:
      - {y: u, name: go.fem}
about: |
  A mass on a column, loaded at once (or along a ramp) by F and kept. The load takes a time function
  (`{"type": "ramp", "t0": 0, "t1": …}`); without one it acts from t = 0. `method: "direct"` is Newmark's average
  acceleration on the whole structure, with Rayleigh damping `{"rayleigh": {"alpha": 2ξωn}}`; `modal` integrates
  each mode exactly (Duhamel's recurrence) with the ratio ξ. `output.history` keeps the top displacement.

  **Benchmark** (Chopra §4.3): a step load gives a peak of static·(1 + e^(−πξ/√(1 − ξ²))), twice the static
  without damping. A slow rise (a ramp longer than the period) approaches the static response.
---*/
function example(p, fem) {
    const H = 6, m = 5000, F = p.F * 1e3, xi = p.xi / 100, E = 2.1e11, d = 0.3, tw = 0.01;
    const I = (Math.PI / 64) * (d ** 4 - (d - 2 * tw) ** 4), k = (3 * E * I) / H ** 3, wn = Math.sqrt(k / m), T = (2 * Math.PI) / wn;
    const dt = T / 50, steps = Math.round((3 * T + p.rise * T) / dt);
    const load = loose({ nodes: 1, fx: F });
    const model = loose({
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [0, H]], elements: [[0, 1]],
        materials: { steel: { E: E, rho: 1e-6 } },
        sections: { tube: { shape: { tube: [d, tw] } } },
        supports: [{ nodes: 0, fix: "fixed" }],
        masses: [{ nodes: 1, m: m }],
        loads: [load],
        analysis: { type: "transient", method: p.method, dt: dt, steps: steps },
        output: { history: [{ nodes: 1, fields: ["ux"] }] },
    });
    if (p.rise > 0) { load.function = "ramp"; model.functions = { ramp: { type: "ramp", t0: 0, t1: p.rise * T } }; }
    if (p.method === "modal") { model.analysis.modes = 2; if (xi > 0) model.analysis.damping = { ratio: xi }; }
    else if (xi > 0) model.analysis.damping = { rayleigh: { alpha: 2 * xi * wn, beta: 0 } };
    const st = F / k;
    return {
        model: model,
        view: {},
        report: (r) => {
            const h = r.history[0];
            return {
                rows: [
                    { q: "Peak displacement", v: h.max[0] * 1000, unit: "mm", target: p.rise === 0 ? st * (1 + Math.exp((-Math.PI * xi) / Math.sqrt(1 - xi * xi))) * 1000 : undefined, ref: p.rise === 0 ? "static·(1 + e^(−πξ/√(1−ξ²)))" : "", tol: 0.005 },
                    { q: "Static displacement", v: st * 1000, unit: "mm" },
                    { q: "Dynamic factor", v: h.max[0] / st },
                    { q: "Period", v: T, unit: "s" },
                ],
                data: { t: r.time, u: h.values.map((v) => v[0] * 1000) },
            };
        },
    };
}
