/*---
title: Euler buckling of columns
category: Stability and large displacements
shows: "linear buckling (eigenvalue), the four classical end conditions, buckling shapes"
benchmark: "Pcr = π²EI/(K·L)²: K = 1, 2, 0.699, 0.5"
simulator:
  L: {label: Length L, units: m, min: 1, max: 10, default: 4, step: 0.25}
  b: {label: Side of the square section, units: mm, min: 40, max: 200, default: 80, step: 5}
  ends: {label: Ends, options: [pinned–pinned, fixed–free, fixed–pinned, fixed–fixed]}
  mode: {label: Buckling mode shown, options: ["1", "2", "3"]}
about: |
  `"analysis": {"type": "buckling", "modes": 3}` gives the factors by which the loads must be multiplied for the
  column to buckle, and the shape of each one. The load given is 1 kN, so the factor is the critical load in kN.
  `frameDivisions: 8` divides each bar into 8 sub-elements, which puts Euler's loads within a fraction of a percent.

  **Benchmark** (Euler; Timoshenko & Gere, *Theory of Elastic Stability*): Pcr = π²EI/(K·L)², with the effective
  length factor K = 1 (pinned–pinned), 2 (fixed–free), 0.699 (fixed–pinned: 20.19·EI/L²) and 0.5 (fixed–fixed).

  **Try:** the second mode of the pinned column has two half-waves and 4 times the load.

  **Animation:** the bar over the 3D model plays the buckling shape of the mode chosen in the simulator
  (`"animation": {"mode": n}` in the options of the 3D view), with its critical factor.
---*/
function example(p, fem) {
    const L = p.L, b = p.b / 1000, E = 210e9, I = b ** 4 / 12;
    const sup = {
        "pinned–pinned": [{ nodes: "start", fix: "pinned" }, { nodes: "end", fix: ["ux"] }],
        "fixed–free": [{ nodes: "start", fix: "fixed" }],
        "fixed–pinned": [{ nodes: "start", fix: "fixed" }, { nodes: "end", fix: ["ux"] }],
        "fixed–fixed": [{ nodes: "start", fix: "fixed" }, { nodes: "end", fix: ["ux", "rz"] }],
    }[p.ends];
    const c = { "pinned–pinned": Math.PI ** 2, "fixed–free": Math.PI ** 2 / 4, "fixed–pinned": 4.493409 ** 2, "fixed–fixed": 4 * Math.PI ** 2 }[p.ends];
    const model = {
        ...fem.Beam({ L: L, n: 2, direction: [0, 1] }),
        problem: "structural",
        materials: { steel: { E: E } },
        sections: { s: { shape: { rect: [b, b] } } },
        supports: sup,
        loads: [{ nodes: "end", fy: -1000 }],
        analysis: { type: "buckling", modes: 3, frameDivisions: 8 },
    };
    return {
        model: model,
        view: { animation: { mode: Number(p.mode) || 1 } },
        report: (r) => ({
            rows: [
                { q: "Critical load (mode 1)", v: r.summary.criticalFactor, unit: "kN", target: (c * E * I) / (L * L) / 1000, ref: "Euler: π²EI/(KL)²", tol: 0.005 },
                { q: "Mode 2", v: r.buckling[1].factor, unit: "kN" },
                { q: "Critical stress", v: (r.summary.criticalFactor * 1000) / (b * b) / 1e6, unit: "MPa", ref: "> fy: the column yields first" },
            ],
        }),
    };
}
