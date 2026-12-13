/*---
title: "A round pin that wears flat (Archard)"
category: Contact and ground
shows: "wear of a contact (Archard), by the penalty or by dual multipliers; nodes.wear, maxWear and wornVolume; how the pressure spreads"
benchmark: "the volume worn is k·N·s, whatever the shape of the pressure"
simulator:
  N: {label: Load N, units: kN/m, min: 20, max: 200, default: 100, step: 10}
  s: {label: Distance, units: mm, min: 10, max: 100, default: 80, step: 5}
  k: {label: "Wear rate k (×10⁻¹⁰)", units: "m²/N", min: 0.5, max: 6, default: 5, step: 0.5}
  R: {label: Radius of the end of the pin, units: mm, min: 60, max: 300, default: 100, step: 10}
  method: {label: Contact, options: [Dual multipliers, Penalty]}
charts:
  - title: Pressure under the pin
    x: x
    xLabel: x (mm)
    yLabel: MPa
    series:
      - {y: p0, name: New}
      - {y: p1, name: Worn}
  - title: Depth worn
    x: x
    xLabel: x (mm)
    yLabel: mm
    series:
      - {y: worn, name: Wear, style: area}
about: |
  A plastic pin 20 mm wide with a round end is pressed on a steel plate and dragged along it. Archard's law says that each
  point loses a depth of k·p for each metre it slides: `"wear": k` in the pair of surfaces.

  New, the pin touches with its middle alone, with Hertz's high pressure. There it wears fastest, so it flattens, touches
  over more width, and the pressure spreads. That is the running-in of a bearing.

  **Benchmark.** The law is linear, so the volume worn is k·N·s whatever the pressure is like (here per metre of depth).

  The mesh of the analysis does not change: the depth worn is taken into the gap of the surfaces, and the 3D model
  draws the end of the pin without what it has lost (with **Deformation** on, log scale 0). The wear rate of this example is
  thousands of times that of a real plastic, so that it can be seen in a few centimetres.

  **Try:** the bar over the 3D model plays the drag, with `Contact_Pressure` or `Contact_Wear`.
---*/
function pinModel(p, fem, drag) {
    const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i), w = 0.02, h = 0.02, hp = 0.01, R = p.R / 1000;
    const plate = fem.Rect({ lx: 0.16, ly: hp, nx: 40, ny: 2 }), pin = fem.Rect({ lx: w, ly: h, nx: 16, ny: 8 });
    const n0 = plate.nodes.length, e0 = plate.elements.length;
    // the round end, pushed a hundredth of a millimetre into the plate so that it is held from the start
    const nodes = [...plate.nodes, ...pin.nodes.map(([x, y]) => [0.02 + x, hp - 1e-5 + y + (((x - w / 2) ** 2) / (2 * R)) * (1 - y / h)])];
    return {
        problem: "structural", elemType: "QU04", planeType: "planeStrain", nodes: nodes,
        elements: [...plate.elements, ...pin.elements.map((e) => e.map((n) => n + n0))],
        elementSets: { plate: range(0, e0), pin: range(e0, e0 + pin.elements.length) },
        sets: { end: range(n0, n0 + 17), top: range(nodes.length - 17, nodes.length) },
        materials: { steel: { E: 2e11, nu: 0.3 }, plastic: { E: 2e9, nu: 0.35 } }, sections: { s: { t: 1 } },
        properties: [{ elements: "plate", material: "steel" }, { elements: "pin", material: "plastic" }],
        supports: [{ nodes: { y: 0 }, fix: "fixed" }, { nodes: "top", fix: { ux: drag } }],
        loads: [{ boundary: "top", qy: (-p.N * 1000) / w, fixed: true }],
        contacts: [{ slave: { elements: "pin", boundary: "end" }, master: { elements: "plate", boundary: { y: hp } }, wear: p.k * 1e-10, method: p.method === "Penalty" ? "penalty" : "dual" }],
        analysis: { type: "static", geometry: "nonlinear", increments: 30 },
    };
}

function example(p, fem) {
    const s = p.s / 1000, model = pinModel(p, fem, s);
    return {
        model: model,
        view: { animation: { frames: 25 }, fields: ["Contact_Pressure", "Contact_Wear", "Von_Mises"] },
        report: (r, fem) => {
            const fresh = fem.Solve(pinModel(p, fem, 1e-6)), at = (x, f) => model.sets.end.map((n) => x.nodes[f][n]);
            const p0 = at(fresh, "contactPressure"), p1 = at(r, "contactPressure"), worn = at(r, "wear"), pair = r.contact.pairs[0];
            return {
                rows: [
                    { q: "Volume worn", v: pair.wornVolume * 1e6, unit: "mm³/mm", target: p.k * 1e-10 * p.N * 1000 * s * 1e6, ref: "k·N·s", tol: 0.02 },
                    { q: "Largest depth worn", v: pair.maxWear * 1000, unit: "mm" },
                    { q: "Largest pressure, new", v: Math.max(...p0) / 1e6, unit: "MPa" },
                    { q: "Largest pressure, worn", v: Math.max(...p1) / 1e6, unit: "MPa", ref: "even over the pin: " + (p.N / 20).toFixed(1) + " MPa" },
                    { q: "Nodes in contact", v: pair.active, ref: "new: " + fresh.contact.pairs[0].active },
                ],
                data: { x: model.sets.end.map((n) => (model.nodes[n][0] - 0.02) * 1000), p0: p0.map((v) => v / 1e6), p1: p1.map((v) => v / 1e6), worn: worn.map((v) => v * 1000) },
            };
        },
    };
}
