/*---
title: Cantilever beam
category: Beams and frames
shows: fem.Beam, FRAME2D, point and distributed loads, Validate
errorsOk: [mistake]
benchmark: tip deflection P·L³/(3EI) + q·L⁴/(8EI)
live: {P: load, q: load}
simulator:
  L: {label: Length L, units: m, min: 1, max: 10, default: 4, step: 0.1}
  P: {label: Tip load P, units: kN, min: 0, max: 50, default: 10, step: 0.5}
  q: {label: Distributed load q, units: kN/m, min: 0, max: 20, default: 2, step: 0.5}
  h: {label: Depth h, units: mm, min: 100, max: 600, default: 300, step: 10}
  b: {label: Width b, units: mm, min: 50, max: 400, default: 150, step: 10}
  mistake: {label: A model with mistakes, options: ["no", "yes"]}
charts:
  - title: Deflection and bending moment
    x: x
    xLabel: x (m)
    yLabel: mm · kN·m
    series:
      - {y: v, name: deflection (mm)}
      - {y: M, name: Mz (kN·m), style: area}
about: |
  A steel cantilever of rectangular section (`shape: {rect: [b, h]}`, from which go.fem computes A and Iz) clamped at
  x = 0, with a load P at its tip and q along it. **fem.Beam** gives the mesh of a straight line and its node sets
  `start` and `end`.

  **Try:** *A model with mistakes* = yes: `fem.Validate` (and `fem.Solve`) names each wrong field (`materials.steel.E`,
  `supports[0].nodes`). In the 3D model choose `Bending_Moment_Z` or `Shear_Y`: the bars become lines and the
  diagrams grow with the loads; `Disp_Y` colours the deflection.

  The deflection between the nodes comes from the 4 sub-elements of each bar (`frameDivisions`); the end values of a
  static analysis are exact with any of them.
---*/
function example(p, fem) {
    const E = 210e9, b = p.b / 1000, h = p.h / 1000, L = p.L, P = p.P * 1000, q = p.q * 1000;
    const model = {
        ...fem.Beam({ L: L, n: 4 }),
        problem: "structural",
        materials: { steel: { E: E, nu: 0.3, rho: 7850 } },
        sections: { rect: { shape: { rect: [b, h] } } },
        supports: [{ nodes: "start", fix: "fixed" }],
        loads: [{ nodes: "end", fy: -P }, { elements: "all", qy: -q }],
    };
    if (p.mistake === "yes") { // on purpose: a material without E and a node that does not exist
        model.materials = { steel: { nu: 0.3 } };
        model.supports = [{ nodes: 99, fix: "fixed" }];
    }
    const I = (b * h * h * h) / 12;
    return {
        model: model,
        view: { diagrams: ["Mz", "Vy"] },
        report: (r) => {
            const tip = r.nodes.uy[r.nodes.uy.length - 1];
            const x = [].concat(...r.elements.x), v = [].concat(...r.elements.uy), M = [].concat(...r.elements.Mz);
            return {
                rows: [
                    { q: "Tip deflection", v: -tip * 1000, unit: "mm", target: ((P * L ** 3) / (3 * E * I) + (q * L ** 4) / (8 * E * I)) * 1000, ref: "P·L³/3EI + q·L⁴/8EI", tol: 1e-6 },
                    { q: "Moment at the root", v: Math.abs(r.reactions.mz[0]) / 1000, unit: "kN·m", target: (P * L + (q * L * L) / 2) / 1000, ref: "P·L + q·L²/2", tol: 1e-6 },
                    { q: "Bending stress at the root", v: (Math.abs(r.reactions.mz[0]) * h) / 2 / I / 1e6, unit: "MPa", ref: "M·h/(2I)" },
                ],
                data: { x: x, v: v.map((u) => u * 1000), M: M.map((m) => m / 1000) },
            };
        },
    };
}
