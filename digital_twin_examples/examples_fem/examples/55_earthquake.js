/*---
title: Earthquake time history
category: Dynamics
shows: "transient analysis with base acceleration (an accelerogram as a table function), Rayleigh damping from ratios, fem.SdofDuhamel"
benchmark: "the portal as one degree of freedom: fem.SdofDuhamel (exact for piecewise linear ground motion)"
simulator:
  pga: {label: Peak ground acceleration, units: g, min: 0.05, max: 0.5, default: 0.3, step: 0.05}
  fg: {label: Frequency of the ground motion, units: Hz, min: 0.5, max: 6, default: 1.5, step: 0.1}
  m: {label: Mass of the floor, units: t, min: 5, max: 100, default: 30, step: 5}
  xi: {label: Damping ratio ξ, units: "%", min: 1, max: 10, default: 5, step: 0.5}
charts:
  - title: Relative displacement of the floor
    x: t
    xLabel: t (s)
    yLabel: mm
    series:
      - {y: u, name: go.fem (Newmark)}
      - {y: us, name: fem.SdofDuhamel}
about: |
  A portal with a stiff floor of mass m on two columns, shaken by a synthetic accelerogram: a sine of frequency fg
  under a bell-shaped envelope, 10 s at 0.02 s. The accelerogram is a `table` function, and
  `"base": {"direction": "x", "function": "quake", "scale": 9.81}` turns it into m/s². The damping ratio becomes a
  Rayleigh damping that gives ξ at the first mode. The response is relative to the ground.

  **Benchmark.** The portal is one degree of freedom with k = 2·12EI/h³: `fem.SdofDuhamel({m, k, xi, dt, ag})`
  integrates it exactly. Newmark with dt = 0.01 s agrees within about a per cent.

  **Try:** put fg near the natural frequency of the portal (the table gives it): resonance.
---*/
function example(p, fem) {
    const h = 3, span = 5, m = p.m * 1000, E = 2.1e11, Ic = 5696e-8, xi = p.xi / 100, dtg = 0.02, n = 500;
    const ag = [];
    for (let i = 0; i < n; i++) ag.push(p.pga * Math.sin(2 * Math.PI * p.fg * i * dtg) * Math.exp(-((i - 200) ** 2) / 8000));
    const k = (2 * 12 * E * Ic) / h ** 3, fn = Math.sqrt(k / m) / (2 * Math.PI);
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [0, h], [span, h], [span, 0]], elements: [[0, 1], [1, 2], [2, 3]],
        materials: { steel: { E: E, rho: 1e-6 } },
        sections: { column: { A: 78.1e-4, Iz: Ic }, floor: { A: 10, Iz: 1 } },
        properties: [{ elements: [0, 2], section: "column" }, { elements: 1, section: "floor" }],
        supports: [{ nodes: [0, 3], fix: "fixed" }],
        masses: [{ nodes: [1, 2], m: m / 2 }],
        functions: { quake: { type: "table", dt: dtg, v: ag } },
        analysis: { type: "transient", dt: 0.01, steps: 1000, base: { direction: "x", function: "quake", scale: 9.81 }, damping: { ratio: xi, f1: fn, f2: 10 * fn } },
        output: { every: 2, history: [{ nodes: 1, fields: ["ux"] }] },
    };
    return {
        model: model,
        view: {},
        report: (r) => {
            const sd = fem.SdofDuhamel({ m: m, k: k, xi: xi, dt: dtg, ag: ag.map((a) => a * 9.81) });
            const peakS = Math.max(...sd.u.map(Math.abs)), hh = r.history[0], peak = Math.max(Math.abs(hh.max[0]), Math.abs(hh.min[0]));
            const us = r.time.map((t) => { const i = Math.min(sd.u.length - 1, Math.round(t / dtg)); return sd.u[i] * 1000; });
            const sign = Math.sign(hh.values[50][0] || 1) === Math.sign(us[50] || 1) ? 1 : -1;
            return {
                rows: [
                    { q: "Peak drift of the floor", v: peak * 1000, unit: "mm", target: peakS * 1000, ref: "fem.SdofDuhamel", tol: 0.02 },
                    { q: "Natural frequency", v: fn, unit: "Hz" },
                    { q: "Peak base shear", v: k * peak / 1000, unit: "kN" },
                ],
                data: { t: r.time, u: hh.values.map((v) => v[0] * 1000), us: us.map((u) => sign * u) },
            };
        },
    };
}
