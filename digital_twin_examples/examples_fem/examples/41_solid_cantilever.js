/*---
title: "Solids: tetrahedra, bricks, wedges and pyramids"
category: Solids
shows: "fem.Brick, the 3D continuum (TETRA4, TETRA10, HEXA8, WEDGE6, PYRA5), face loads on a boundary, locking in bending and the incompatible modes of the brick"
benchmark: "Timoshenko beam: P·L³/(3EI) + P·L/(κ·G·A)"
live: {F: load}
simulator:
  type: {label: Element, options: [TETRA10, HEXA8, HEXA8 without incompatible modes, WEDGE6, PYRA5, TETRA4]}
  nx: {label: Cells along the length, units: "-", min: 4, max: 24, default: 10, step: 1}
  nyz: {label: Cells across, units: "-", min: 1, max: 4, default: 2, step: 1}
  F: {label: Load F, units: kN, min: 10, max: 200, default: 50, step: 10}
about: |
  A steel cantilever 2 m long, 0.2 × 0.3 m, meshed by `fem.Brick` with bricks (HEXA8), tetrahedra of 4 or 10
  nodes (6 in each cell), wedges (WEDGE6, 2) or pyramids (PYRA5, 6). Its end face is loaded by `{"boundary": "right", "qz": …}`, per unit area of the
  faces whose nodes are all on that side.

  **Benchmark.** The Timoshenko beam with κ = 5/6.

  **Try:** TETRA10 is within a few per cent with 2 cells across. HEXA8 gives the beam with **one**: inside each brick there
  are nine incompatible modes, which let it bend. `"incompatibleModes": false` takes them out, and the classic brick
  locks in shear. WEDGE6 and PYRA5, for the meshes of other programs, are somewhat stiff, and TETRA4 far too much.
---*/
function example(p, fem) {
    const L = 2, b = 0.2, h = 0.3, F = p.F * 1e3, E = 210e9, nu = 0.3, G = E / (2 * (1 + nu)), n = Math.round(p.nyz);
    const type = p.type.split(" ")[0];
    const model = {
        ...fem.Brick({ lx: L, ly: b, lz: h, nx: Math.round(p.nx), ny: n, nz: Math.max(n, 1), elemType: type }),
        problem: "structural",
        materials: { steel: { E: E, nu: nu } },
        supports: [{ nodes: "left", fix: "fixed" }],
        loads: [{ boundary: "right", qz: -F / (b * h) }],
    };
    if (p.type !== type) model.properties = [{ elements: "all", material: "steel", incompatibleModes: false }];
    const I = (b * h ** 3) / 12, target = (F * L ** 3) / (3 * E * I) + (F * L) / ((5 / 6) * G * b * h);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Tip deflection", v: -r.summary.max.uz.value * 1000, unit: "mm", target: target * 1000, ref: "Timoshenko beam", tol: p.type === "TETRA10" || p.type === "HEXA8" ? 0.03 : 0.5 },
                { q: "Largest von Mises", v: r.summary.max.vonMises.value / 1e6, unit: "MPa", ref: "M·(h/2)/I = " + ((F * L * h) / 2 / I / 1e6).toFixed(1) },
                { q: "Elements", v: model.elements.length },
            ],
        }),
    };
}
