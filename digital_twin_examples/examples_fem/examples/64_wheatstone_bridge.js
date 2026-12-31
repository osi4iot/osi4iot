/*---
title: A Wheatstone bridge (electrical)
category: Heat and electricity
shows: "the electrical problem: bars with conductivity σ, prescribed voltages, currents"
benchmark: "the current in the bridge by nodal analysis; 0 when R1/R2 = R3/R4"
live: {V: ends}
simulator:
  V: {label: Supply voltage, units: V, min: 1, max: 24, default: 10, step: 1}
  R4: {label: Resistance R4, units: Ω, min: 50, max: 200, default: 120, step: 5}
about: |
  Five resistors as bars: `problem: "electrical"`, one voltage per node. Each bar is 1 m of area 1 mm², and its
  material's conductivity σ gives its resistance R = L/(σ·A). The voltages are prescribed at the supply
  (`voltages`); `elements.I` is the current in each bar and the reaction the current that the supply gives.

  **Benchmark** (Kirchhoff): with R1 = R2 = R3 = 100 Ω and R5 = 50 Ω in the bridge, the two middle voltages solve a
  2 × 2 system; the bridge carries no current when R4 = 100 Ω (balanced). In the 3D model choose `Voltage`.
---*/
function example(p, fem) {
    const R = [100, 100, 100, p.R4, 50], A = 1e-6, Ls = [Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2, 2];
    const mats = {}, props = [];
    R.forEach((r, i) => { mats["r" + (i + 1)] = { sigma: Ls[i] / (r * A) }; props.push({ elements: i, material: "r" + (i + 1) }); });
    const model = {
        problem: "electrical", elemType: "BAR02",
        nodes: [[0, 0], [1, 1], [1, -1], [2, 0]],
        elements: [[0, 1], [0, 2], [1, 3], [2, 3], [1, 2]],
        materials: mats, sections: { wire: { A: A } }, properties: props,
        voltages: [{ nodes: 0, V: p.V }, { nodes: 3, V: 0 }],
    };
    // nodal analysis of B (1) and C (2)
    const g = R.map((r) => 1 / r);
    const a11 = g[0] + g[2] + g[4], a12 = -g[4], a22 = g[1] + g[3] + g[4], b1 = g[0] * p.V, b2 = g[1] * p.V, det = a11 * a22 - a12 * a12;
    const VB = (b1 * a22 - a12 * b2) / det, VC = (a11 * b2 - a12 * b1) / det;
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Voltage at B", v: r.nodes.V[1], unit: "V", target: VB, ref: "nodal analysis", tol: 1e-6 },
                { q: "Current in the bridge", v: Math.abs(r.elements.I[4]) * 1000, unit: "mA", target: (Math.abs(VB - VC) / R[4]) * 1000, ref: "(VB − VC)/R5", tol: 1e-6, abs: Math.abs(VB - VC) < 1e-9 },
                { q: "Current of the supply", v: Math.abs(r.reactions.I["0"]) * 1000, unit: "mA", target: ((p.V - VB) / R[0] + (p.V - VC) / R[1]) * 1000, ref: "Kirchhoff", tol: 1e-6 },
            ],
        }),
    };
}
