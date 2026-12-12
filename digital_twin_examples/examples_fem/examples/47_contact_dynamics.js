/*---
title: A block that slides to a stop
category: Contact and ground
shows: "contact in the transient analysis (geometry nonlinear, energy-conserving), friction, initial velocity, dissipated energy"
benchmark: "it stops after v0²/(2μg), having dissipated ½·m·v0²"
simulator:
  v0: {label: Initial speed v0, units: m/s, min: 0.5, max: 2, default: 2, step: 0.1}
  mu: {label: Friction μ, units: "-", min: 0.3, max: 0.8, default: 0.4, step: 0.05}
charts:
  - title: Position of the block
    x: t
    xLabel: t (s)
    yLabel: x (m)
    series:
      - {y: x, name: go.fem, style: scatter}
      - {x: te, y: xe, name: exact}
about: |
  A block thrown along a floor (another body) under its own weight. `initial` gives its nodes the speed v0; the
  analysis is `transient` with `geometry: "nonlinear"`, the energy-conserving scheme. The contact acts at mid-step
  and its work goes into `energy.dissipated`. A little stiffness damping (`rayleigh.beta`) calms the vibrations that
  the penalty and the friction excite.

  **Benchmark.** Friction decelerates it at μ·g: x(t) = v0·t − μ·g·t²/2, and it stops after v0²/(2μg), having
  dissipated its kinetic energy ½·m·v0² (m = 500 kg per metre).
---*/
function example(p, fem) {
    const v0 = p.v0, mu = p.mu, g = 9.81, dt = 0.04;
    const tStop = v0 / (mu * g), steps = Math.ceil((1.25 * tStop) / dt);
    const lower = fem.Rect({ lx: 3, ly: 0.5, nx: 12, ny: 2 });
    const upper = fem.Rect({ lx: 1, ly: 0.5, nx: 3, ny: 2, origin: [0, 0.5] });
    const n0 = lower.nodes.length, e0 = lower.elements.length;
    const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
    const model = {
        problem: "structural", elemType: "QU04", planeType: "planeStress",
        nodes: [...lower.nodes, ...upper.nodes],
        elements: [...lower.elements, ...upper.elements.map((el) => el.map((k) => k + n0))],
        elementSets: { lower: range(0, e0), upper: range(e0, e0 + upper.elements.length) },
        materials: { m: { E: 1e8, nu: 0.3, rho: 1000 } }, sections: { s: { t: 1 } },
        supports: [{ nodes: { y: 0 }, fix: ["ux", "uy"] }],
        loads: [{ gravity: [0, -g] }],
        initial: [{ nodes: range(n0, n0 + upper.nodes.length), v: { ux: v0 } }],
        contacts: [{ slave: { elements: "upper", boundary: { y: 0.5 } }, master: { elements: "lower", boundary: { y: 0.5 } }, friction: mu }],
        analysis: { type: "transient", geometry: "nonlinear", dt: dt, steps: steps, damping: { rayleigh: { alpha: 0, beta: 1e-3 } } },
        output: { every: 1, history: [{ nodes: n0, fields: ["ux"] }], fields: "last" },
    };
    const te = [], xe = [];
    for (let i = 0; i <= 50; i++) { const t = (1.25 * tStop * i) / 50, s = Math.min(t, tStop); te.push(t); xe.push(v0 * s - (mu * g * s * s) / 2); }
    return {
        model: model,
        view: { animation: { frames: 30 } },
        report: (r) => {
            const v = r.history[0].values, e = r.energy;
            return {
                rows: [
                    { q: "Distance to stop", v: v[v.length - 1][0], unit: "m", target: (v0 * v0) / (2 * mu * g), ref: "v0²/(2μg)", tol: 0.01 },
                    { q: "Energy dissipated", v: e.dissipated[e.dissipated.length - 1] / 1000, unit: "kJ/m", target: (0.5 * 500 * v0 * v0) / 1000, ref: "½·m·v0²", tol: 0.03 },
                    { q: "Energy balance", v: e.balance, ref: "≈ 10⁻⁸: nothing lost" },
                ],
                data: { t: r.time, x: v.map((row) => row[0]), te: te, xe: xe },
            };
        },
    };
}
