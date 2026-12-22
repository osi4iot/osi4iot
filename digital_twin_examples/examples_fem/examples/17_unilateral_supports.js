/*---
title: Supports that only push
category: Trusses and bars
shows: "unilateral supports (\"+\"), lift-off and its gap"
benchmark: "the far end lifts off qL⁴/(24EI); the loaded span is simply supported"
simulator:
  L: {label: Each span L, units: m, min: 2, max: 8, default: 4, step: 0.5}
  q1: {label: Load on span 1, units: kN/m, min: 0, max: 30, default: 10, step: 1}
  q2: {label: Load on span 2, units: kN/m, min: 0, max: 30, default: 0, step: 1}
about: |
  A beam of two spans on three supports. The end ones only push up: `{"fix": ["uy"], "unilateral": "+"}`. With the
  first span loaded and the second one empty, a support that holds both ways would pull down qL/16 at the far end.
  This one cannot, so the end lifts off and the first span behaves as simply supported. `unilateral.lifted` gives the
  node and its gap.

  **Benchmark.** The lifted end rises by the slope of a simply supported span times L: q·L⁴/(24EI). The first
  reaction is qL/2. Load the second span enough and the end comes back down.
---*/
function example(p, fem) {
    const L = p.L, q1 = p.q1 * 1e3, q2 = p.q2 * 1e3, E = 2e11, I = 1e-4;
    const loads = [];
    if (q1) loads.push({ elements: 0, qy: -q1 });
    if (q2) loads.push({ elements: 1, qy: -q2 });
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [L, 0], [2 * L, 0]], elements: [[0, 1], [1, 2]],
        materials: { steel: { E: E } }, sections: { s: { A: 0.01, Iz: I } },
        supports: [{ nodes: [0, 2], fix: ["uy"], unilateral: "+" }, { nodes: 1, fix: "pinned" }],
        loads: loads,
    };
    return {
        model: model,
        view: { diagrams: ["Mz"] },
        report: (r) => {
            const lifted = r.unilateral.lifted || [];
            const rows = loose([{ q: "Supports lifted off", v: lifted.length }]);
            if (q2 === 0 && q1 > 0) {
                rows.push({ q: "Gap at the far end", v: lifted.length ? lifted[0].gap * 1000 : 0, unit: "mm", target: ((q1 * L ** 4) / (24 * E * I)) * 1000, ref: "qL⁴/(24EI)", tol: 1e-6 });
                rows.push({ q: "First reaction", v: r.reactions.fy["0"] / 1000, unit: "kN", target: (q1 * L) / 2 / 1000, ref: "qL/2", tol: 1e-6 });
            } else {
                rows.push({ q: "Reaction at the far end", v: (r.reactions.fy["2"] || 0) / 1000, unit: "kN", ref: "≥ 0: it only pushes" });
            }
            return { rows: rows };
        },
    };
}
