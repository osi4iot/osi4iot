/*---
title: Bars in tension (BAR02, BAR03)
category: Trusses and bars
shows: "1D bars of 2 and 3 nodes, distributed axial load qx, a hanging bar under its weight"
benchmark: "u(L) = P·L/EA + q·L²/(2EA); N(0) = P + q·L"
live: {P: load, q: load}
simulator:
  L: {label: Length L, units: m, min: 1, max: 100, default: 20, step: 1}
  P: {label: Load at the end P, units: kN, min: 0, max: 100, default: 20, step: 1}
  q: {label: Axial load per length q, units: kN/m, min: 0, max: 10, default: 2, step: 0.1}
  n: {label: Elements, units: "-", min: 1, max: 20, default: 2, step: 1}
  type: {label: Element, options: [BAR03, BAR02]}
charts:
  - title: Displacement along the bar
    x: x
    xLabel: x (m)
    yLabel: mm
    series:
      - {y: u, name: go.fem, style: scatter}
      - {y: exact, name: exact}
about: |
  A bar fixed at x = 0, pulled by P at its end and by q along it (the weight of a hanging cable, say). `BAR02` is
  linear and `BAR03` quadratic (nodes: end, end, middle). Both are exact at the nodes for this load; between them
  BAR03 follows the parabola of the displacement and BAR02 a straight line.

  **Benchmark.** u(x) = (P + q·L)·x/EA − q·x²/(2EA): at the end P·L/EA + q·L²/(2EA). N(0) = P + q·L.

  **Try:** one BAR03 is already exact; BAR02 needs several.
---*/
function example(p, fem) {
    const L = p.L, P = p.P * 1e3, q = p.q * 1e3, EA = 210e9 * 5e-4, n = Math.round(p.n);
    const model = {
        ...fem.Beam({ L: L, n: n, elemType: p.type }),
        problem: "structural",
        materials: { steel: { E: 210e9 } },
        sections: { s: { A: 5e-4 } },
        supports: [{ nodes: "start", fix: "fixed" }],
        loads: [{ nodes: "end", fx: P }, { elements: "all", qx: q }],
    };
    const exact = (x) => ((P + q * L) * x - (q * x * x) / 2) / EA;
    return {
        model: model,
        view: {},
        report: (r) => {
            const xs = model.nodes.map((c) => c[0]);
            const order = xs.map((x, i) => i).sort((a, b) => xs[a] - xs[b]);
            const end = order[order.length - 1];
            return {
                rows: [
                    { q: "Displacement of the end", v: r.nodes.ux[end] * 1000, unit: "mm", target: exact(L) * 1000, ref: "PL/EA + qL²/2EA", tol: 1e-6 },
                    { q: "Axial force at the root", v: Math.max(...r.elements.N.map((e) => Math.max(...e))) / 1000, unit: "kN", target: (P + q * L) / 1000, ref: "P + qL", tol: 1e-6 },
                ],
                data: { x: order.map((i) => xs[i]), u: order.map((i) => r.nodes.ux[i] * 1000), exact: order.map((i) => exact(xs[i]) * 1000) },
            };
        },
    };
}
