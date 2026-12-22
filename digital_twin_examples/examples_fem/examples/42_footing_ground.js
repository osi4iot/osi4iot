/*---
title: Footing on the ground (one-way)
category: Contact and ground
shows: "ground supports on surfaces (springs on a boundary with k.n), unilateral ground, lift-off, Ground_Pressure"
benchmark: "p max = N/B·(1 + 6e/B) within the core; 2N/(3·(B/2 − e)) beyond B/6 (only pushing)"
simulator:
  N: {label: Load N, units: kN, min: 10, max: 500, default: 100, step: 10}
  e: {label: Eccentricity e, units: m, min: 0, max: 0.9, default: 0.6, step: 0.05}
  ground: {label: Ground, options: [only pushes, both ways]}
about: |
  A stiff concrete footing 2 m wide (per metre of length) on the ground. The ground is a spring per unit area under
  its base: `{"boundary": "bottom", "k": {"n": 10⁸}, "unilateral": true}`. Only pushing, the footing lifts off where
  the load is far from its centre, and the static analysis finds where by an active set. `surfaceSupports` gives the
  largest pressure and the force, and `Ground_Pressure` draws it.

  **Benchmark** (the classical design of footings): with e ≤ B/6 the pressure is a trapezoid, p = N/B·(1 + 6e/B) at
  the edge. Beyond it, a ground that only pushes carries a triangle 3·(B/2 − e) long, up to 2N/(3·(B/2 − e)). A
  ground that also pulls keeps the trapezoid.
---*/
function example(p, fem) {
    const B = 2, N = p.N * 1e3, e = p.e, oneway = p.ground === "only pushes";
    const spring = loose({ boundary: "bottom", k: { n: 1e8 } });
    if (oneway) spring.unilateral = true;
    const model = {
        ...fem.Rect({ lx: B, ly: 0.4, nx: 40, ny: 2 }),
        problem: "structural",
        materials: { concrete: { E: 1e14, nu: 0 } }, sections: { s: { t: 1 } },
        supports: [{ nodes: 0, fix: ["ux"] }],
        springs: [spring],
        loads: [{ nodes: { near: [B / 2 + e, 0.4] }, fy: -N }],
    };
    const lifted = oneway && e > B / 6;
    const pmax = lifted ? (2 * N) / (3 * (B / 2 - e)) : (N / B) * (1 + (6 * e) / B);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Largest ground pressure", v: r.surfaceSupports[0].maxPressure / 1000, unit: "kPa", target: pmax / 1000, ref: lifted ? "2N/(3(B/2 − e))" : "N/B·(1 + 6e/B)", tol: 0.03 },
                { q: "Ground force", v: Math.hypot(...r.surfaceSupports[0].force) / 1000, unit: "kN", target: N / 1000, ref: "N", tol: 1e-4 },
                { q: "Length pressed", v: lifted ? 3 * (B / 2 - e) : B, unit: "m", ref: "3(B/2 − e) or B" },
            ],
        }),
    };
}
