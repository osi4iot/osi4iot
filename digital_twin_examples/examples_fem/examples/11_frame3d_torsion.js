/*---
title: 3D frame in bending and torsion
category: Beams and frames
shows: "FRAME3D, torsion (G·J), the local axes of the bars"
benchmark: "δ = P·a³/3EI + P·b³/3EI + P·b²·a/GJ"
live: {P: load}
simulator:
  a: {label: First arm a, units: m, min: 0.5, max: 4, default: 2, step: 0.1}
  b: {label: Second arm b, units: m, min: 0.5, max: 4, default: 1.5, step: 0.1}
  d: {label: Diameter d, units: mm, min: 40, max: 200, default: 100, step: 5}
  P: {label: Load P, units: kN, min: 0, max: 20, default: 5, step: 0.5}
about: |
  An L-shaped bar in a horizontal plane, clamped at one end and loaded down at the other. The second arm bends; the
  first one bends and twists, because the load acts at a distance b from its axis. The section is a round bar
  (`shape: {circle: d}`), whose J = π·d⁴/32 is exact. G = E/(2(1 + ν)).

  **Benchmark** (Castigliano): the tip goes down by P·a³/3EI + P·b³/3EI + P·b²·a/GJ. The twist of the first arm
  turns the second arm as a rigid body.

  **Try:** `Torsion` (`T`) and `Bending_Moment_Z` in the 3D model. A thinner bar twists much more than it bends.
---*/
function example(p, fem) {
    const a = p.a, b = p.b, d = p.d / 1000, P = p.P * 1e3, E = 2.1e11, nu = 0.3, G = E / (2 * (1 + nu));
    const model = {
        problem: "structural", elemType: "FRAME3D",
        nodes: [[0, 0, 0], [a, 0, 0], [a, b, 0]], elements: [[0, 1], [1, 2]],
        materials: { steel: { E: E, nu: nu } },
        sections: { bar: { shape: { circle: d } } },
        supports: [{ nodes: 0, fix: "fixed" }],
        loads: [{ nodes: 2, fz: -P }],
    };
    const I = (Math.PI * d ** 4) / 64, J = (Math.PI * d ** 4) / 32;
    const parts = [(P * a ** 3) / (3 * E * I), (P * b ** 3) / (3 * E * I), (P * b * b * a) / (G * J)];
    const delta = parts[0] + parts[1] + parts[2];
    return {
        model: model,
        view: { diagrams: ["T", "Mz", "My"] },
        report: (r) => ({
            rows: [
                { q: "Tip deflection", v: -r.nodes.uz[2] * 1000, unit: "mm", target: delta * 1000, ref: "Castigliano", tol: 1e-6 },
                { q: "Share of the torsion", v: (100 * parts[2]) / delta, unit: "%" },
                { q: "Torque in the first arm", v: Math.abs(r.elements.T[0][0]) / 1000, unit: "kN·m", target: (P * b) / 1000, ref: "P·b", tol: 1e-6 },
                { q: "Moment at the clamp", v: Math.hypot(r.reactions.mx["0"], r.reactions.my["0"]) / 1000, unit: "kN·m", target: Math.hypot(P * a, P * b) / 1000, ref: "√((Pa)² + (Pb)²)", tol: 1e-6 },
            ],
        }),
    };
}
