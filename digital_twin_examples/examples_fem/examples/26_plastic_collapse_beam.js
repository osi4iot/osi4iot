/*---
title: Plastic collapse of a clamped beam
category: Plasticity
shows: "plastic hinges of frames (plasticHinges with at), the sequence of yielding, collapse: true"
benchmark: "first hinges at 12·Mp/L², collapse at 16·Mp/L²"
simulator:
  L: {label: Span L, units: m, min: 2, max: 12, default: 6, step: 0.5}
  Mp: {label: Plastic moment Mp, units: kN·m, min: 20, max: 500, default: 100, step: 10}
  w: {label: Load w, units: kN/m, min: 5, max: 80, default: 40, step: 1}
charts:
  - title: Load against deflection
    x: d
    xLabel: largest deflection (mm)
    yLabel: w (kN/m)
    series:
      - {y: w, name: go.fem}
about: |
  A beam clamped at both ends with plastic hinges at the ends and in the middle:
  `"plasticHinges": {"at": [0, 0.5, 1], "Mp": …}`. Each hinge is rigid until its moment reaches Mp and then turns at
  it. The static analysis follows the hinges by arc length, and with `collapse: true` goes on to the mechanism.
  `plastic.sequence` gives the hinges in the order they yield, with the load factor of each.

  **Benchmark** (plastic analysis): the ends yield first, at w = 12·Mp/L², the elastic moment wL²/12. The beam then
  carries more until the middle yields too, at the collapse load w = 16·Mp/L².

  **The load w.** The 3D model is the beam under w: the static analysis goes up to it, so the moments grow with it
  until the ends reach Mp, stay there, and the middle catches up. Past the collapse load the path stops at the
  mechanism (a warning tells it). The benchmark comes from a second analysis of the same beam with `collapse: true`,
  and its path is the chart.

  **Animation:** the bar over the 3D model plays the path from no load to w (`"animation": true` in the options of
  the 3D view), with the bending moment: watch the ends stop at Mp while the middle grows.

  **Try:** in the 3D model, the cubes on the bar are the hinges, labelled with their order.
---*/
function example(p, fem) {
    const L = p.L, Mp = p.Mp * 1e3, w = p.w * 1e3;
    const model = {
        ...fem.Beam({ L: L, n: 1 }),
        problem: "structural",
        materials: { steel: { E: 2e11 } }, sections: { s: { A: 0.01, Iz: 1e-4 } },
        properties: [{ elements: 0, divisions: 12, plasticHinges: { at: [0, 0.5, 1], Mp: Mp } }],
        supports: [{ nodes: "start", fix: "fixed" }, { nodes: "end", fix: "fixed" }],
        loads: [{ elements: 0, qy: -w }],
        analysis: { type: "static", increments: 20 },
    };
    return {
        model: model,
        view: { diagrams: ["Mz"], animation: true },
        report: (r, fem) => {
            // the same beam to its collapse: the benchmark and the chart
            const c = fem.Solve({ ...model, analysis: { type: "static", collapse: true } });
            const seq = c.plastic.sequence, first = (seq[0].load * w) / 1000, collapse = (c.plastic.peakFactor * w) / 1000;
            const reached = r.plastic.loadFactor * p.w;
            const state = r.plastic.yielded === 0 ? "elastic" : r.plastic.mechanism ? "a mechanism: it collapsed" : r.plastic.yielded + " hinge(s) yielded";
            return {
                rows: [
                    { q: "First hinges", v: first, unit: "kN/m", target: (12 * Mp) / (L * L) / 1000, ref: "12·Mp/L²", tol: 2e-3 },
                    { q: "Collapse load", v: collapse, unit: "kN/m", target: (16 * Mp) / (L * L) / 1000, ref: "16·Mp/L²", tol: 2e-3 },
                    { q: "Hinges at collapse", v: c.plastic.yielded, target: 3, ref: "a mechanism", tol: 0 },
                    { q: "Load carried", v: reached, unit: "kN/m", ref: reached < p.w - 1e-6 ? "w is past the collapse load" : "w" },
                    { q: "Moment at the ends", v: Math.abs(r.elements.Mz[0][0]) / 1000, unit: "kN·m", ref: "Mp = " + p.Mp + " (w·L²/12 while elastic)" },
                    { q: "Moment in the middle", v: Math.abs(r.elements.Mz[0][(r.elements.Mz[0].length - 1) >> 1]) / 1000, unit: "kN·m", ref: "w·L²/24 while elastic" },
                ],
                text: "Under w = " + p.w + " kN/m: **" + state + "**. Sequence to collapse: " +
                    seq.map((s) => s.order + ". " + s.end + (s.at !== undefined ? " (" + s.at + ")" : "") + " at " + ((s.load * w) / 1000).toFixed(1) + " kN/m").join(" · "),
                data: { d: c.path.map((s) => Math.abs(s.value) * 1000), w: c.path.map((s) => (s.load * w) / 1000) },
            };
        },
    };
}
