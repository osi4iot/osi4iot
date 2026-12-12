/*---
title: Buckling with its own weight
category: Stability and large displacements
shows: "buckling with fixed loads (fixed: true): the weight is kept, the load on top is multiplied"
benchmark: "P + 0.3·q·L ≈ π²EI/(4L²) (Timoshenko & Gere)"
simulator:
  L: {label: Height L, units: m, min: 1, max: 8, default: 3, step: 0.25}
  b: {label: Side of the section, units: mm, min: 30, max: 120, default: 50, step: 5}
  rho: {label: Density ρ, units: kg/m³, min: 1000, max: 30000, default: 7850, step: 250}
  mode: {label: Buckling mode shown, options: ["1", "2"]}
about: |
  A flagpole clamped at its foot, with its own weight and a load on top. The weight is `{"gravity": [0, −9.81],
  "fixed": true}`: it is there at each factor as it is, while the load on top is multiplied. The factor then tells how
  much load the pole can carry on top while it holds its own weight.

  **Benchmark** (Timoshenko & Gere, *Theory of Elastic Stability*, §2.13): a distributed axial load q·L counts as
  about 0.3·q·L at the top, so P_cr ≈ π²EI/(4L²) − 0.3·q·L. A heavy material (raise ρ) leaves little for the top.

  **Animation:** the bar over the 3D model plays the buckling shape of the mode chosen in the simulator
  (`"animation": {"mode": n}` in the options of the 3D view), with its critical factor.
---*/
function example(p, fem) {
    const L = p.L, b = p.b / 1000, E = 210e9, I = b ** 4 / 12, q = p.rho * b * b * 9.81;
    const model = {
        ...fem.Beam({ L: L, n: 1, direction: [0, 1] }),
        problem: "structural",
        materials: { steel: { E: E, rho: p.rho } },
        sections: { s: { shape: { rect: [b, b] } } },
        supports: [{ nodes: "start", fix: "fixed" }],
        loads: [{ nodes: "end", fy: -1000 }, { gravity: [0, -9.81], fixed: true }],
        analysis: { type: "buckling", modes: 2, frameDivisions: 8 },
    };
    const target = (Math.PI ** 2 * E * I) / (4 * L * L) - 0.3 * q * L;
    return {
        model: model,
        view: { animation: { mode: Number(p.mode) || 1 } },
        report: (r) => ({
            rows: [
                { q: "Load on top that buckles it", v: r.summary.criticalFactor, unit: "kN", target: target / 1000, ref: "π²EI/4L² − 0.3qL", tol: 0.005 },
                { q: "Without the weight", v: (Math.PI ** 2 * E * I) / (4 * L * L) / 1000, unit: "kN", ref: "π²EI/(4L²)" },
                { q: "Weight of the pole", v: (q * L) / 1000, unit: "kN" },
            ],
        }),
    };
}
