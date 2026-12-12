/*---
title: Gravity dam
category: 2D continuum
shows: "hydrostatic pressure on a boundary (level, fluid), gravity, a mesh mapped from fem.Rect, plane strain"
benchmark: "the water push γ·hw²/2 and the weight ρ·g·A are the reactions"
simulator:
  H: {label: Height H, units: m, min: 10, max: 60, default: 30, step: 1}
  hw: {label: Water level hw, units: m, min: 0, max: 60, default: 27, step: 1}
  B: {label: Base width B, units: m, min: 5, max: 50, default: 22, step: 1}
  bt: {label: Crest width, units: m, min: 2, max: 10, default: 4, step: 0.5}
about: |
  A concrete gravity dam, its upstream face vertical (x = 0). `fem.Rect` meshes a rectangle and the script maps it
  to the section of the dam. The water is
  `{"boundary": {"x": 0}, "hydrostatic": {"level": hw, "fluid": [−1, hw/2]}}`: p = γ·(hw − y) below the level,
  towards the dam, and only on the edges that face the point in the water. The weight is `gravity` on ρ = 2400.
  Plane strain: per metre of dam.

  **Benchmark.** The base takes the push of the water, γ·hw²/2, and the weight of the dam, ρ·g·(B + bt)·H/2.

  **Try:** `Stress_YY` at the heel: with the reservoir full the upstream toe loses its compression.
---*/
function example(p, fem) {
    const H = p.H, hw = Math.min(p.hw, p.H), B = p.B, bt = Math.min(p.bt, p.B), rho = 2400, g = 9.81, gamma = 9810;
    const mesh = fem.Rect({ lx: 1, ly: H, nx: 6, ny: 12, elemType: "QU08" });
    mesh.nodes = mesh.nodes.map((c) => [c[0] * (B - ((B - bt) * c[1]) / H), c[1]]);
    const model = {
        ...mesh,
        problem: "structural", planeType: "planeStrain",
        materials: { concrete: { E: 30e9, nu: 0.2, rho: rho } },
        supports: [{ nodes: { y: 0 }, fix: "fixed" }],
        loads: [{ gravity: [0, -g] }],
    };
    if (hw > 0) model.loads.push({ boundary: { x: 0 }, hydrostatic: { level: hw, gamma: gamma, fluid: [-1, hw / 2, 0] } });
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Horizontal reaction", v: -r.summary.reactions.fx / 1000, unit: "kN/m", target: (gamma * hw * hw) / 2 / 1000, ref: "γ·hw²/2", tol: 0.003, abs: hw === 0 },
                { q: "Vertical reaction", v: r.summary.reactions.fy / 1000, unit: "kN/m", target: (rho * g * ((B + bt) * H)) / 2 / 1000, ref: "ρ·g·A", tol: 1e-6 },
                { q: "Largest tension σyy", v: r.summary.range.syy.max.value / 1e6, unit: "MPa", ref: "the heel" },
            ],
        }),
    };
}
