/*---
title: Load cases and combinations (EN 1990)
category: Beams and frames
shows: "loadCases, combinations by rule (ULS), envelope with the governing combination"
benchmark: "hogging moment over the middle support (w1 + w2)·L²/16"
simulator:
  L: {label: Each span L, units: m, min: 3, max: 10, default: 5, step: 0.5}
  G: {label: Dead load G, units: kN/m, min: 0, max: 30, default: 10, step: 1}
  Q: {label: Live load Q (each span apart), units: kN/m, min: 0, max: 40, default: 20, step: 1}
  show: {label: 3D model shows, options: [worst over the support, worst in the spans, 1.35·G alone]}
charts:
  - title: Envelope of Mz (ULS)
    x: x
    xLabel: x (m)
    yLabel: kN·m
    series:
      - {y: Mmax, name: max, style: area}
      - {y: Mmin, name: min, style: area}
about: |
  A beam of two spans. The dead load **G** is on both spans; the live load is two cases, **Q1** on the first span and
  **Q2** on the second, because a live load may be on either span alone. `"combinations": [{"rule": "ULS"}]` makes
  the combinations of EN 1990 (6.10): G × 1.35 or 1.0, with each variable leading (1.5) and the other accompanying
  (1.5·ψ0 = 1.05) or absent. That gives 10 combinations. Each one is analysed, and `envelope` gives the least and
  greatest value of every field and which combination gives it.

  **Benchmark.** Two equal spans under w1 and w2: the moment over the middle support is (w1 + w2)·L²/16. Its
  minimum is with w1 = 1.35·G + 1.5·Q and w2 = 1.35·G + 1.05·Q.

  The 3D model shows one combination, `"analysis": {"combination": name}`: the one that governs the moment over the
  support or in the spans (found by a first analysis of all of them), or the dead load alone. The chart shows the
  envelope of all of them.
---*/
function example(p, fem) {
    const L = p.L, G = p.G * 1e3, Q = p.Q * 1e3;
    const model = {
        ...fem.Beam({ L: 2 * L, n: 2 }),
        problem: "structural",
        materials: { steel: { E: 210e9 } },
        sections: { HEB240: { A: 106e-4, Iz: 11260e-8 } },
        supports: [{ nodes: "start", fix: "pinned" }, { nodes: [1, 2], fix: ["uy"] }],
        loads: [
            { elements: [0, 1], qy: -G, case: "G" },
            { elements: 0, qy: -Q, case: "Q1" },
            { elements: 1, qy: -Q, case: "Q2" },
        ],
        loadCases: { G: { type: "permanent" }, Q1: { type: "variable" }, Q2: { type: "variable" } },
        combinations: [{ rule: "ULS" }],
    };
    // the combination the 3D model shows: the worst one for the moment over the support or in the spans
    const all = fem.Solve(model), env = all.envelope.elements.Mz, over = env.min[0].length - 1;
    let shown = all.combinations[env.minBy[0][over]].name;
    if (p.show === "worst in the spans") {
        let best = -Infinity;
        for (let e = 0; e < 2; e++) env.max[e].forEach((m, i) => { if (m > best) { best = m; shown = all.combinations[env.maxBy[e][i]].name; } });
    } else if (p.show === "1.35·G alone") {
        shown = all.combinations.find((c) => Object.keys(c.factors).every((k) => k === "G" || !c.factors[k]) && c.factors.G > 1).name;
    }
    model.analysis = { combination: shown };
    return {
        model: model,
        view: { diagrams: ["Mz"] },
        report: (r) => {
            const Mz = r.envelope.elements.Mz, over = Mz.min[0].length - 1;
            const by = r.combinations[Mz.minBy[0][over]];
            const w1 = 1.35 * G + 1.5 * Q, w2 = 1.35 * G + 1.05 * Q;
            const x = [], Mmax = [], Mmin = [];
            for (let e = 0; e < 2; e++) r.elements.x[e].forEach((xi, i) => { x.push(xi + e * L); Mmax.push(Mz.max[e][i] / 1000); Mmin.push(Mz.min[e][i] / 1000); });
            const sum = (f) => Object.keys(f).filter((k) => f[k]).map((k) => Number(f[k].toPrecision(6)) + "·" + k).join(" + "), expr = sum(by.factors);
            return {
                rows: [
                    { q: "Combinations", v: r.combinations.length, target: 10, ref: "EN 1990 (6.10), 2 variables", tol: 0 },
                    { q: "Envelope: hogging moment over the support", v: -Mz.min[0][over] / 1000, unit: "kN·m", target: ((w1 + w2) * L * L) / 16 / 1000, ref: "(w1 + w2)·L²/16", tol: 1e-6 },
                    { q: "Largest sagging moment", v: Math.max(...Mz.max[0], ...Mz.max[1]) / 1000, unit: "kN·m", ref: "envelope" },
                ],
                text: "Governing combination over the support: **" + by.name + "** = " + expr + "\n\nThe 3D model shows **" + shown + "** = " + sum(r.combinations.find((c) => c.name === shown).factors),
                data: { x: x, Mmax: Mmax, Mmin: Mmin },
            };
        },
    };
}
