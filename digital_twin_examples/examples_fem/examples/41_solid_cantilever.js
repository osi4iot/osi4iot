/*---
title: "Solids: TETRA4, TETRA10 and HEXA8"
category: Solids
shows: "fem.Brick, the 3D continuum, face loads on a boundary, locking of linear solids in bending"
benchmark: "Timoshenko beam: P·L³/(3EI) + P·L/(κ·G·A)"
simulator:
  type: {label: Element, options: [TETRA10, HEXA8, TETRA4]}
  nx: {label: Cells along the length, units: "-", min: 4, max: 24, default: 10, step: 1}
  nyz: {label: Cells across, units: "-", min: 1, max: 4, default: 2, step: 1}
  F: {label: Load F, units: kN, min: 10, max: 200, default: 50, step: 10}
about: |
  A steel cantilever 2 m long, 0.2 × 0.3 m, meshed by `fem.Brick` with bricks (HEXA8) or with tetrahedra of 4 or 10
  nodes (each cell cut into 6). Its end face is loaded by `{"boundary": "right", "qz": …}`, per unit area of the
  faces whose nodes are all on that side.

  **Benchmark.** The Timoshenko beam with κ = 5/6.

  **Try:** TETRA10 is within a few per cent with 2 cells across; HEXA8 locks in shear as it bends, and TETRA4 much
  more. They need many more cells.
---*/
function example(p, fem) {
    const L = 2, b = 0.2, h = 0.3, F = p.F * 1e3, E = 210e9, nu = 0.3, G = E / (2 * (1 + nu)), n = Math.round(p.nyz);
    const model = {
        ...fem.Brick({ lx: L, ly: b, lz: h, nx: Math.round(p.nx), ny: n, nz: Math.max(n, 1), elemType: p.type }),
        problem: "structural",
        materials: { steel: { E: E, nu: nu } },
        supports: [{ nodes: "left", fix: "fixed" }],
        loads: [{ boundary: "right", qz: -F / (b * h) }],
    };
    const I = (b * h ** 3) / 12, target = (F * L ** 3) / (3 * E * I) + (F * L) / ((5 / 6) * G * b * h);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Tip deflection", v: -r.summary.max.uz.value * 1000, unit: "mm", target: target * 1000, ref: "Timoshenko beam", tol: p.type === "TETRA10" ? 0.03 : 0.5 },
                { q: "Largest von Mises", v: r.summary.max.vonMises.value / 1e6, unit: "MPa", ref: "M·(h/2)/I = " + ((F * L * h) / 2 / I / 1e6).toFixed(1) },
                { q: "Elements", v: model.elements.length },
            ],
        }),
    };
}
