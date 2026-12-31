/*---
title: Deep beams (Timoshenko)
category: Beams and frames
shows: "shearDeformation: Timoshenko frames, shear areas from shape"
benchmark: "P·L³/(3EI) + P·L/(G·Av), Av = 5/6·b·h"
live: {P: load}
simulator:
  L: {label: Span L, units: m, min: 0.5, max: 6, default: 2, step: 0.1}
  h: {label: Depth h, units: m, min: 0.1, max: 1.5, default: 0.6, step: 0.05}
  P: {label: Tip load P, units: kN, min: 10, max: 500, default: 100, step: 10}
  shear: {label: Shear deformation, options: ["yes", "no"]}
about: |
  A concrete cantilever 0.3 m wide. With `"analysis": {"shearDeformation": true}` the frames are Timoshenko beams:
  the shear area comes from `shape` (5/6 of a rectangle), and the deflection adds P·L/(G·Av) to the bending part.
  It is exact with any number of elements.

  **Try:** at L/h = 10 the shear adds about 1 %. At L/h = 2 (a deep beam) it adds about 30 %. The shear also changes
  the frequencies (rotary inertia) and the buckling loads (Engesser).
---*/
function example(p, fem) {
    const L = p.L, b = 0.3, h = p.h, P = p.P * 1e3, E = 3e10, G = 1.25e10;
    const shear = p.shear !== "no";
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [L, 0]], elements: [[0, 1]],
        materials: { concrete: { E: E, G: G, nu: 0.2 } },
        sections: { s: { shape: { rect: [b, h] } } },
        supports: [{ nodes: 0, fix: "fixed" }],
        loads: [{ nodes: 1, fy: -P }],
        analysis: { type: "static", shearDeformation: shear },
    };
    const I = (b * h ** 3) / 12, Av = (5 / 6) * b * h;
    const bend = (P * L ** 3) / (3 * E * I), sh = (P * L) / (G * Av);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Tip deflection", v: -r.nodes.uy[1] * 1000, unit: "mm", target: (bend + (shear ? sh : 0)) * 1000, ref: shear ? "PL³/3EI + PL/(G·Av)" : "PL³/3EI", tol: 1e-6 },
                { q: "Share of the shear", v: (100 * sh) / (bend + sh), unit: "%", ref: "Timoshenko's beam" },
                { q: "L/h", v: L / h },
            ],
        }),
    };
}
