/*---
title: Shear building
category: Dynamics
shows: "modal analysis of a frame with point masses, rigid beams, lumped mass"
benchmark: "ωj = 2·√(k/m)·sin((2j − 1)·π/(2(2n + 1))) for n equal storeys"
simulator:
  n: {label: Storeys n, units: "-", min: 1, max: 6, default: 3, step: 1}
  m: {label: Mass of each floor, units: t, min: 5, max: 100, default: 20, step: 5}
  h: {label: Storey height, units: m, min: 2.5, max: 5, default: 3, step: 0.25}
  mode: {label: Mode shown, units: "-", min: 1, max: 3, default: 1, step: 1}
about: |
  A frame of n storeys with stiff floors: each storey is a spring k = 2·12EI/h³ (two columns clamped at both ends)
  under a mass m. The floors are beams with a large inertia and the columns do not shorten (a large area: the
  idealisation of a shear building), the masses are `masses` at their nodes, and the columns
  are nearly massless.

  **Benchmark** (Clough & Penzien, *Dynamics of Structures*): a chain of n equal masses and springs, fixed at its foot
  and free at its top, vibrates at ωj = 2·√(k/m)·sin((2j − 1)·π/(2(2n + 1))).
---*/
function example(p, fem) {
    const n = Math.round(p.n), m = p.m * 1000, h = p.h, E = 2.1e11, Ic = 8356e-8, span = 6;
    const nodes = [], elements = [], props = [];
    for (let s = 0; s <= n; s++) nodes.push([0, s * h], [span, s * h]);
    for (let s = 0; s < n; s++) {
        elements.push([2 * s, 2 * s + 2], [2 * s + 1, 2 * s + 3]);
        elements.push([2 * s + 2, 2 * s + 3]);
    }
    const beams = elements.map((e, i) => i).filter((i) => i % 3 === 2), columns = elements.map((e, i) => i).filter((i) => i % 3 !== 2);
    const floors = [];
    for (let s = 1; s <= n; s++) floors.push(2 * s, 2 * s + 1);
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: nodes, elements: elements,
        materials: { steel: { E: E, rho: 1e-6 } },
        sections: { column: { A: 1, Iz: Ic }, floor: { A: 10, Iz: 1e4 * Ic } },
        properties: [{ elements: columns, section: "column" }, { elements: beams, section: "floor" }],
        supports: [{ nodes: [0, 1], fix: "fixed" }],
        masses: [{ nodes: floors, m: m / 2 }],
        analysis: { type: "modal", modes: Math.min(n, 3), mass: "lumped" },
    };
    const k = (2 * 12 * E * Ic) / h ** 3;
    const f = (j) => (2 * Math.sqrt(k / m) * Math.sin(((2 * j - 1) * Math.PI) / (2 * (2 * n + 1)))) / (2 * Math.PI);
    return {
        model: model,
        view: { animation: { mode: Math.min(Math.round(p.mode), n) } },
        report: (r) => ({
            rows: r.modes.slice(0, Math.min(n, 3)).map((md, j) => ({ q: "f" + (j + 1), v: md.f, unit: "Hz", target: f(j + 1), ref: "chain of springs and masses", tol: 0.003 })),
        }),
    };
}
