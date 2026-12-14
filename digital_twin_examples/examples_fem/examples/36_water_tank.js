/*---
title: Rectangular water tank
category: Shells and plates
shows: "fem.Box (shells, normals out of the box), hydrostatic pressure on shells (level, fluid), shell moments"
benchmark: "the reactions carry the weight of the water γ·lx·ly·hw"
simulator:
  lx: {label: Length lx, units: m, min: 2, max: 8, default: 4, step: 0.5}
  ly: {label: Width ly, units: m, min: 2, max: 6, default: 3, step: 0.5}
  lz: {label: Height lz, units: m, min: 1, max: 4, default: 2.5, step: 0.25}
  hw: {label: Water level, units: m, min: 0.2, max: 4, default: 2, step: 0.1}
  t: {label: Wall thickness, units: cm, min: 10, max: 40, default: 20, step: 1}
about: |
  An open tank: `fem.Box({…, faces: ["bottom", "front", "back", "left", "right"]})` makes its floor and walls of
  `SHELL3D`, sharing the nodes of their edges, with their normals out of the box. The water is
  `{"elements": …, "hydrostatic": {"level": hw, "fluid": [centre]}}`: it pushes away from a point inside the liquid,
  whatever the normals. The floor rests on the ground, held vertically at every node.

  **Benchmark.** The vertical reactions are the weight of the water, γ·lx·ly·hw. The pushes on the walls balance
  each other, so the horizontal reactions are 0. `Shell_My'` shows the bending of the walls at their foot.
---*/
function example(p, fem) {
    const lx = p.lx, ly = p.ly, lz = p.lz, hw = Math.min(p.hw, p.lz), gamma = 9810;
    const box = fem.Box({ lx: lx, ly: ly, lz: lz, cell: Math.max(0.5, (lx + ly + lz) / 16), faces: ["bottom", "front", "back", "left", "right"] });
    const fluid = [lx / 2, ly / 2, hw / 2];
    const model = {
        ...box,
        problem: "structural",
        materials: { concrete: { E: 30e9, nu: 0.2 } }, sections: { wall: { t: p.t / 100 } },
        supports: [{ nodes: { z: 0 }, fix: ["uz"] }, { nodes: { near: [0, 0, 0] }, fix: ["ux", "uy"] }, { nodes: { near: [lx, 0, 0] }, fix: ["uy"] }],
        loads: [{ elements: "bottom", hydrostatic: { level: hw, gamma: gamma, fluid: fluid } }, { elements: "walls", hydrostatic: { level: hw, gamma: gamma, fluid: fluid } }],
    };
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Vertical reaction", v: r.summary.reactions.fz / 1000, unit: "kN", target: (gamma * lx * ly * hw) / 1000, ref: "γ·lx·ly·hw", tol: 1e-6 },
                { q: "Horizontal reaction", v: Math.hypot(r.summary.reactions.fx, r.summary.reactions.fy) / 1000, unit: "kN", target: 0, ref: "balanced", tol: 1e-6, abs: true },
                { q: "Largest outward deflection of a wall", v: Math.max(...r.nodes.uy.map(Math.abs)) * 1000, unit: "mm" },
            ],
        }),
    };
}
