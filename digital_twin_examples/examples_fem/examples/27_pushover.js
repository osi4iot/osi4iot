/*---
title: Pushover of a portal frame
category: Plasticity
shows: "pushover (a target displacement), fixed gravity loads, the capacity curve, P-Δ with geometry nonlinear"
benchmark: "sway mechanism: base shear 4·Mp/h"
simulator:
  h: {label: Height h, units: m, min: 2.5, max: 6, default: 4, step: 0.25}
  Mp: {label: Plastic moment Mp, units: kN·m, min: 50, max: 300, default: 100, step: 10}
  G: {label: Gravity load on the beam, units: kN, min: 0, max: 120, default: 60, step: 10}
  geometry: {label: Geometry, options: [linear, nonlinear (P-Δ)]}
  target: {label: Push the top to, units: cm, min: 1, max: 30, default: 15, step: 1}
charts:
  - title: Capacity curve
    x: d
    xLabel: top displacement (mm)
    yLabel: base shear (kN)
    series:
      - {y: V, name: go.fem}
about: |
  A portal clamped at its feet with plastic hinges at the ends of its members and in the middle of the beam. Its
  gravity load is applied first and kept (`"fixed": true`); then the lateral load grows until the top moves as far as
  the simulator says (15 cm: `"pushover": {"node": 1, "dof": "ux", "target": 0.15}`). `path` is the capacity curve.

  The gravity load is a point load in the middle of the beam: past 8·Mp/6 it would collapse the beam by itself.

  **Benchmark.** The sway mechanism, four hinges at the ends of the columns, forms at a base shear of 4·Mp/h. With
  `geometry: "nonlinear"` the weight on the swayed frame (P-Δ) makes the curve fall after its peak.

  **Animation:** the bar over the 3D model plays the push from the start to the target (`"animation": true` in the
  options of the 3D view), with the lateral load factor (× 10 kN) and the bending moment: the hinges appear one by
  one until the frame sways as a mechanism. A small target stops it before the mechanism.
---*/
function example(p, fem) {
    const h = p.h, Mp = p.Mp * 1e3, H = 10e3, nl = p.geometry !== "linear";
    const model = loose({
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [0, h], [6, h], [6, 0]], elements: [[0, 1], [1, 2], [2, 3]],
        materials: { steel: { E: 2e11 } }, sections: { s: { A: 0.01, Iz: 1e-4 } },
        properties: [{ elements: "all", plasticHinges: { Mp: Mp } }, { elements: 1, plasticHinges: { at: [0, 0.5, 1], Mp: Mp } }],
        supports: [{ nodes: [0, 3], fix: "fixed" }],
        loads: [{ nodes: 1, fx: H }],
        analysis: { type: "static", pushover: { node: 1, dof: "ux", target: p.target / 100 } },
    });
    if (p.G > 0) model.loads.push({ elements: 1, fy: -p.G * 1e3, at: 0.5, fixed: true });
    if (nl) model.analysis.geometry = "nonlinear";
    return {
        model: model,
        view: { diagrams: ["Mz"], animation: true },
        report: (r) => ({
            rows: [
                // the sway mechanism, if the push went far enough to form it
                (nl || r.plastic.pushover.peakBaseShear < 0.97 * (4 * Mp) / h)
                    ? { q: "Peak base shear", v: r.plastic.pushover.peakBaseShear / 1000, unit: "kN", ref: nl ? "falls with P-Δ" : "below 4·Mp/h = " + ((4 * Mp) / h / 1000).toFixed(1) + ": push further" }
                    : { q: "Peak base shear", v: r.plastic.pushover.peakBaseShear / 1000, unit: "kN", target: (4 * Mp) / h / 1000, ref: "4·Mp/h", tol: 3e-3 },
                { q: "Hinges yielded", v: r.plastic.yielded },
                { q: "Target reached", v: r.plastic.pushover.reached ? 1 : 0, target: 1, ref: p.target + " cm", tol: 0 },
            ],
            data: { d: r.path.map((s) => s.value * 1000), V: r.path.map((s) => (s.load * H) / 1000) },
        }),
    };
}
