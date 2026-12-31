/*---
title: A cantilever rolled into a circle
category: Stability and large displacements
shows: "geometry nonlinear frames (co-rotational), large rotations, load steps"
benchmark: "tip at (EI/M)·sin θ, (EI/M)·(1 − cos θ), θ = M·L/EI"
live: {f: all}
simulator:
  f: {label: "M / (2π·EI/L)", units: "-", min: 0.05, max: 1, default: 0.5, step: 0.05}
  steps: {label: Load steps, units: "-", min: 4, max: 40, default: 20, step: 1}
charts:
  - title: Shape
    x: X
    xLabel: x (m)
    yLabel: y (m)
    series:
      - {y: Y, name: go.fem, style: scatter}
about: |
  A moment at the tip of a cantilever bends it with constant curvature M/EI: into an arc, and at M = 2π·EI/L into a
  full circle. Small displacements cannot follow it. `geometry: "nonlinear"` takes the rotations as they are
  (Crisfield's co-rotational beam), in `increments` load steps.

  **Benchmark.** The tip is at x = (EI/M)·sin θ and y = (EI/M)·(1 − cos θ), with θ = M·L/EI. The 10 elements are
  divided into 4 each.

  **Animation:** the bar over the 3D model plays the load steps, the cantilever curling up as the moment grows
  (`"animation": {"frames": 16}` in the options of the 3D view).
---*/
function example(p, fem) {
    const L = 3, E = 210e9, b = 0.05, I = b ** 4 / 12, EI = E * I, M = (p.f * 2 * Math.PI * EI) / L, th = (M * L) / EI;
    const model = {
        ...fem.Beam({ L: L, n: 10 }),
        problem: "structural",
        materials: { steel: { E: E } },
        sections: { s: { shape: { rect: [b, b] } } },
        supports: [{ nodes: "start", fix: "fixed" }],
        loads: [{ nodes: "end", mz: M }],
        analysis: { type: "static", geometry: "nonlinear", increments: Math.round(p.steps) },
    };
    return {
        model: model,
        view: { animation: { frames: 16 } },
        report: (r) => {
            const tip = 10, R = EI / M;
            return {
                rows: [
                    { q: "Tip x", v: L + r.nodes.ux[tip], unit: "m", target: R * Math.sin(th), ref: "(EI/M)·sin θ", tol: 0.005, abs: true },
                    { q: "Tip y", v: r.nodes.uy[tip], unit: "m", target: R * (1 - Math.cos(th)), ref: "(EI/M)·(1 − cos θ)", tol: 0.005, abs: true },
                    { q: "Tip rotation", v: (r.nodes.rz[tip] * 180) / Math.PI, unit: "°", target: (th * 180) / Math.PI, ref: "M·L/EI", tol: 0.001 },
                ],
                data: { X: model.nodes.map((c, i) => c[0] + r.nodes.ux[i]), Y: model.nodes.map((c, i) => r.nodes.uy[i]) },
            };
        },
    };
}
