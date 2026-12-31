/*---
title: Space truss (tripod)
category: Trusses and bars
shows: "TRUSS3D, a space structure from joints and bars, reactions in 3D"
benchmark: "the leg forces from the equilibrium of the apex (3 × 3 system)"
live: {Fz: load, Fx: load}
simulator:
  h: {label: Height h, units: m, min: 1, max: 8, default: 4, step: 0.25}
  r: {label: Radius of the feet, units: m, min: 0.5, max: 5, default: 2, step: 0.1}
  Fz: {label: Vertical load, units: kN, min: -100, max: 0, default: -50, step: 5}
  Fx: {label: Horizontal load, units: kN, min: -30, max: 30, default: 10, step: 1}
about: |
  Three legs from the apex to feet on a circle. Each leg is a TRUSS3D bar, which carries an axial force only. The
  apex is in equilibrium under the load and the three forces, so they are those of a 3 × 3 system, which the table
  solves by Cramer's rule.

  **Try:** a large horizontal load puts one leg in tension. The reactions at the feet are along the legs.
---*/
function example(p, fem) {
    const h = p.h, R = p.r, F = [p.Fx * 1e3, 0, p.Fz * 1e3];
    const feet = [90, 210, 330].map((d) => [R * Math.cos((d * Math.PI) / 180), R * Math.sin((d * Math.PI) / 180), 0]);
    const model = {
        problem: "structural", elemType: "TRUSS3D",
        nodes: [[0, 0, h], ...feet], elements: [[0, 1], [0, 2], [0, 3]],
        materials: { steel: { E: 210e9 } },
        sections: { leg: { shape: { tube: [0.08, 0.004] } } },
        supports: [{ nodes: [1, 2, 3], fix: "pinned" }],
        loads: [{ nodes: 0, fx: F[0], fz: F[2] }],
    };
    // Σ N_i·e_i = −F, e_i the unit vector from the apex to foot i (a leg in tension pulls the apex towards its foot)
    const e = feet.map((f) => { const v = [f[0], f[1], f[2] - h], l = Math.hypot(...v); return v.map((c) => c / l); });
    const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const A = [0, 1, 2].map((row) => [0, 1, 2].map((col) => e[col][row]));
    const D = det(A), N = [0, 1, 2].map((k) => det(A.map((row, i) => row.map((v, j) => (j === k ? -F[i] : v)))) / D);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: loose(N.map((Nk, k) => ({ q: "Leg " + (k + 1), v: r.elements.N[k][0] / 1000, unit: "kN", target: Nk / 1000, ref: "equilibrium of the apex", tol: 1e-6 })))
                .concat([{ q: "Apex displacement", v: Math.hypot(r.nodes.ux[0], r.nodes.uy[0], r.nodes.uz[0]) * 1000, unit: "mm" }]),
        }),
    };
}
