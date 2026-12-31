/*---
title: Inclined supports
category: Beams and frames
shows: "supports in local axes (angle), localReactions"
benchmark: "R = P/(2·cos α) across the plane"
live: {P: load}
simulator:
  L: {label: Span L, units: m, min: 2, max: 10, default: 4, step: 0.5}
  P: {label: Midspan load P, units: kN, min: 0, max: 100, default: 10, step: 1}
  angle: {label: Angle of the plane α, units: deg, min: 0, max: 60, default: 30, step: 1}
about: |
  A beam pinned at its left end. Its right end is on a roller that slides on a plane at α:
  `{"nodes": "end", "fix": ["uy"], "angle": α}` holds the node across that plane. The reaction is normal to the
  plane, so it has a horizontal part, and the pin takes it back. `localReactions` gives the reaction along the local
  axes held.

  **Benchmark.** By statics the roller pushes R = P/(2·cos α) across its plane. The pin takes R·sin α horizontally.
  The end moves only along the plane.
---*/
function example(p, fem) {
    const L = p.L, P = p.P * 1e3, a = (p.angle * Math.PI) / 180;
    const model = {
        ...fem.Beam({ L: L, n: 2 }),
        problem: "structural",
        materials: { steel: { E: 2e11, nu: 0.3 } },
        sections: { s: { A: 0.01, Iz: 4e-5 } },
        supports: [{ nodes: "start", fix: "pinned" }, { nodes: "end", fix: ["uy"], angle: p.angle }],
        loads: [{ nodes: 1, fy: -P }],
    };
    const R = P / (2 * Math.cos(a));
    return {
        model: model,
        view: { diagrams: ["N", "Mz"] },
        report: (r) => ({
            rows: [
                { q: "Reaction across the plane", v: r.localReactions.fy["2"] / 1000, unit: "kN", target: R / 1000, ref: "P/(2·cos α)", tol: 1e-6 },
                { q: "Horizontal reaction of the pin", v: r.reactions.fx["0"] / 1000, unit: "kN", target: (R * Math.sin(a)) / 1000, ref: "R·sin α", tol: 1e-6 },
                { q: "Axial force of the beam", v: r.elements.N[0][0] / 1000, unit: "kN", ref: "compression by the roller" },
            ],
        }),
    };
}
