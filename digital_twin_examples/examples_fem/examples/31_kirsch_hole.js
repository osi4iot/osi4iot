/*---
title: Plate with a hole (Kirsch)
category: 2D continuum
shows: "a mapped QU08 mesh made in the script, symmetry supports, stress concentration"
benchmark: "Kt = 3 (Kirsch); finite width Kt = (2 + (1 − d/W)³)/(1 − d/W) (Heywood)"
live: {s: load}
simulator:
  a: {label: Hole radius a / half width, units: "-", min: 0.05, max: 0.5, default: 0.1, step: 0.01}
  s: {label: Applied stress σ, units: MPa, min: 10, max: 200, default: 100, step: 10}
  nr: {label: Elements radially, units: "-", min: 4, max: 20, default: 10, step: 1}
about: |
  A square plate with a circular hole, pulled along x. A quarter of it is modelled: x = 0 and y = 0 are planes of
  symmetry. The script makes its mesh of QU08 elements: rings from the hole to the outside, finer near the hole,
  with the middle nodes of the sides.

  **Benchmark.** In an infinite plate the stress at the side of the hole is 3σ (Kirsch, 1898). In a plate of width W,
  Heywood's formula (*Peterson's Stress Concentration Factors*) gives the gross Kt = (2 + (1 − d/W)³)/(1 − d/W).
  `Stress_Sx` in the 3D model shows the peak at the top of the hole.
---*/
function example(p, fem) {
    const W = 1, a = p.a * W, t = 0.01, s = p.s * 1e6, nr = Math.round(p.nr), nt = 8;
    // a grid (2nr+1) × (4nt+1): i radial, j along the outside from (W, 0) to the corner (W, W) and to (0, W)
    const nodes = [], id = {};
    for (let j = 0; j <= 4 * nt; j++) {
        const u = j / (2 * nt); // 0..2 along the outside
        const out = u <= 1 ? [W, W * u] : [W * (2 - u), W];
        const th = (u * Math.PI) / 4;
        const inn = [a * Math.cos(th), a * Math.sin(th)];
        for (let i = 0; i <= 2 * nr; i++) {
            if (i % 2 && j % 2) continue; // no middle node in QU08
            const g = Math.pow(i / (2 * nr), 1.6);
            id[i + "," + j] = nodes.length;
            nodes.push([inn[0] + g * (out[0] - inn[0]), inn[1] + g * (out[1] - inn[1])]);
        }
    }
    const n = (i, j) => id[i + "," + j];
    const elements = [];
    for (let J = 0; J < 2 * nt; J++)
        for (let I = 0; I < nr; I++) {
            const i = 2 * I, j = 2 * J;
            elements.push([n(i, j), n(i + 2, j), n(i + 2, j + 2), n(i, j + 2), n(i + 1, j), n(i + 2, j + 1), n(i + 1, j + 2), n(i, j + 1)]);
        }
    const model = {
        problem: "structural", elemType: "QU08", planeType: "planeStress",
        nodes: nodes, elements: elements,
        materials: { steel: { E: 210e9, nu: 0.3 } }, sections: { plate: { t: t } },
        supports: [{ nodes: { x: 0 }, fix: ["ux"] }, { nodes: { y: 0 }, fix: ["uy"] }],
        loads: [{ boundary: { x: W }, qx: s * t }],
    };
    const dW = a / W; // d over the whole width 2W
    const Kt = (2 + Math.pow(1 - dW, 3)) / (1 - dW);
    return {
        model: model,
        view: {},
        report: (r) => {
            const top = n(0, 4 * nt);
            return {
                rows: [
                    { q: "σxx at the top of the hole", v: r.nodes.sxx[top] / 1e6, unit: "MPa", target: (Kt * s) / 1e6, ref: "Heywood (Kirsch: 3σ)", tol: 0.03 },
                    { q: "Kt", v: r.nodes.sxx[top] / s, target: Kt, ref: "(2 + (1 − d/W)³)/(1 − d/W)", tol: 0.03 },
                    { q: "σyy at the side of the hole (x = a)", v: r.nodes.syy[n(0, 0)] / 1e6, unit: "MPa", ref: "−σ (Kirsch)" },
                ],
            };
        },
    };
}
