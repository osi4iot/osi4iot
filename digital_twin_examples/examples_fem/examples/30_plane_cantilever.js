/*---
title: "2D elements: a cantilever in plane stress"
category: 2D continuum
shows: "TR03, TR06, QU04, QU08, QU09 in plane stress; locking of the linear elements in bending"
benchmark: "Timoshenko beam: P·L³/(3EI) + P·L/(κ·G·A), κ = 5/6"
live: {P: load}
simulator:
  type: {label: Element, options: [QU08, QU09, TR06, QU04, TR03]}
  nx: {label: Elements along the length, units: "-", min: 2, max: 40, default: 16, step: 2}
  ny: {label: Elements across the depth, units: "-", min: 1, max: 8, default: 4, step: 1}
  P: {label: Load P, units: kN, min: 10, max: 500, default: 100, step: 10}
about: |
  A wall 2 m long, 0.5 m deep and 0.1 m thick, clamped on its left side and loaded by a shear P on its right side.
  `fem.Rect` meshes it with any of the 2D elements: corners counter-clockwise, then the middles of the sides. A load
  on a `boundary` is per unit length of the edge.

  **Benchmark.** A Timoshenko beam: P·L³/(3EI) + P·L/(κ·G·A). The clamped edge of the wall is a little stiffer
  than a beam's root, so a fine mesh of quadratic elements comes within about 2 %.

  **Try:** QU04 and TR03 with one element across the depth lock in bending: they are far too stiff. The quadratic
  elements (QU08, QU09, TR06) are close with few.
---*/
function example(p, fem) {
    const L = 2, h = 0.5, t = 0.1, E = 30e9, nu = 0.2, G = E / (2 * (1 + nu)), P = p.P * 1e3;
    const model = {
        ...fem.Rect({ lx: L, ly: h, nx: Math.round(p.nx), ny: Math.round(p.ny), elemType: p.type }),
        problem: "structural", planeType: "planeStress",
        materials: { concrete: { E: E, nu: nu } }, sections: { wall: { t: t } },
        supports: [{ nodes: "left", fix: ["ux", "uy"] }],
        loads: [{ boundary: "right", qy: -P / h }],
    };
    const I = (t * h ** 3) / 12, A = t * h;
    const target = (P * L ** 3) / (3 * E * I) + (P * L) / ((5 / 6) * G * A);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Tip deflection", v: -r.summary.max.uy.value * 1000, unit: "mm", target: target * 1000, ref: "Timoshenko beam", tol: 0.03 },
                { q: "Largest σxx", v: Math.abs(r.summary.max.sxx.value) / 1e6, unit: "MPa", ref: "M·(h/2)/I = " + (((P * L * h) / 2 / I) / 1e6).toFixed(1) },
                { q: "Nodes", v: model.nodes.length },
            ],
        }),
    };
}
