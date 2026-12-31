/*---
title: Beam on elastic foundation (Winkler)
category: Beams and frames
shows: "springs on elements (Winkler foundation), springReactions, summary.springs"
benchmark: "Hetényi: w = P·λ/(2k), M = P/(4λ), λ = (k/4EI)^¼"
live: {P: load}
simulator:
  P: {label: Load P, units: kN, min: 10, max: 500, default: 100, step: 10}
  logk: {label: "Ground stiffness log10(k)", units: N/m², min: 6, max: 9, default: 7.7, step: 0.1}
  Iz: {label: Inertia Iz, units: cm⁴, min: 1000, max: 50000, default: 4000, step: 500}
charts:
  - title: Deflection along the beam
    x: x
    xLabel: x (m)
    yLabel: mm
    series:
      - {y: w, name: deflection}
about: |
  A long steel beam lying on the ground with a load in the middle. `springs` with `elements` is a Winkler foundation:
  k N/m per metre of beam (N/m²), integrated with the shapes of the frame. The beam is divided into enough
  sub-elements to follow the wave of its bending. The ground takes no axial load, so a support holds the beam
  along its axis.

  **Benchmark** (Hetényi, *Beams on Elastic Foundation*, 1946): an infinite beam deflects w = P·λ/(2k) under the
  load and bends M = P/(4λ), with λ = (k/4EI)^¼. The beam is 40 m long, which is long enough to behave as an
  infinite one.
---*/
function example(p, fem) {
    const P = p.P * 1e3, k = Math.pow(10, p.logk), E = 2e11, I = p.Iz * 1e-8, EI = E * I;
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [20, 0], [40, 0]], elements: [[0, 1], [1, 2]],
        materials: { steel: { E: E, nu: 0.3 } },
        sections: { s: { A: 0.01, Iz: I } },
        supports: [{ nodes: 1, fix: ["ux"] }],
        springs: [{ elements: "all", k: { uy: k } }],
        loads: [{ nodes: 1, fy: -P }],
    };
    const lambda = Math.pow(k / (4 * EI), 0.25);
    return {
        model: model,
        view: { diagrams: ["Mz"] },
        report: (r) => {
            const Mz = r.elements.Mz[0];
            const x = [].concat(r.elements.x[0], r.elements.x[1].map((s) => s + 20));
            const w = [].concat(r.elements.uy[0], r.elements.uy[1]).map((u) => u * 1000);
            return {
                rows: [
                    { q: "Deflection under the load", v: -r.nodes.uy[1] * 1000, unit: "mm", target: ((P * lambda) / (2 * k)) * 1000, ref: "Hetényi: Pλ/2k", tol: 0.01 },
                    { q: "Moment under the load", v: Mz[Mz.length - 1] / 1000, unit: "kN·m", target: P / (4 * lambda) / 1000, ref: "Hetényi: P/4λ", tol: 0.01 },
                    { q: "Ground reaction", v: r.summary.springs.fy / 1000, unit: "kN", target: P / 1000, ref: "equilibrium", tol: 1e-6 },
                    { q: "Length of the wave π/λ", v: Math.PI / lambda, unit: "m" },
                ],
                data: { x: x, w: w },
            };
        },
    };
}
