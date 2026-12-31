/*---
title: Tension-only bracing
category: Trusses and bars
shows: "one-way trusses (only: tension), the active set, the unilateral result"
benchmark: "the working diagonal carries H·√2; the other one is slack"
live: {H: all}
simulator:
  H: {label: Lateral load H (sign = direction), units: kN, min: -50, max: 50, default: 10, step: 1}
about: |
  A square panel 3 × 3 m with two slender diagonals that would buckle at once in compression, so they work only in
  tension: `{"elements": [4, 5], "only": "tension"}`. The static analysis finds which ones work by an active set: it
  solves, takes out the diagonals in compression and solves again. `unilateral.slack` lists those taken out; their
  `N` is 0 and they add no stiffness.

  **Benchmark.** The panel is statically determinate with one diagonal: the one that pulls carries H·√2, and which
  one it is depends on the sign of H. Move the slider through zero to see the diagonals swap.
---*/
function example(p, fem) {
    const H = p.H * 1e3;
    const loads = [{ nodes: 3, fx: H }];
    const model = {
        problem: "structural", elemType: "TRUSS2D",
        nodes: [[0, 0], [3, 0], [3, 3], [0, 3]],
        elements: [[0, 3], [1, 2], [3, 2], [0, 1], [0, 2], [1, 3]],
        materials: { steel: { E: 2e11 } }, sections: { s: { A: 1e-3 } },
        properties: [{ elements: [4, 5], only: "tension" }],
        supports: [{ nodes: [0, 1], fix: "pinned" }],
        loads: loads,
    };
    return {
        model: model,
        view: {},
        report: (r) => {
            const working = H >= 0 ? 4 : 5;
            return {
                rows: [
                    { q: "Working diagonal (" + working + ")", v: r.elements.N[working][0] / 1000, unit: "kN", target: (Math.abs(H) * Math.SQRT2) / 1000, ref: "H·√2", tol: 1e-6 },
                    { q: "Slack diagonal (" + (9 - working) + ")", v: r.elements.N[9 - working][0] / 1000, unit: "kN", target: 0, ref: "only: tension", tol: 1e-9 },
                    { q: "Solutions of the active set", v: r.unilateral.iterations },
                ],
                text: "Slack: " + JSON.stringify(r.unilateral.slack),
            };
        },
    };
}
