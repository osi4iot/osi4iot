/*---
title: "A gap that closes with the heat (thermal contact)"
category: Contact and ground
shows: "conductance of a contact by its pressure, thermomechanical analysis with contact: the heat moves the bodies and their contact lets the heat through"
benchmark: "p = E/(2L)·(α·L·(Th − Tc) − gap); q = (Th − Tc)/(2L/k + 1/h(p))"
simulator:
  Th: {label: Hot end, units: °C, min: 40, max: 300, default: 200, step: 10}
  gap: {label: Gap, units: mm, min: 0.05, max: 1, default: 0.3, step: 0.05}
  h0: {label: Conductance at a light touch, units: "W/(m²·K)", min: 100, max: 5000, default: 500, step: 100}
  h1: {label: Conductance at 50 MPa, units: "W/(m²·K)", min: 5000, max: 50000, default: 10000, step: 1000}
charts:
  - title: Temperature along the two bars at the end
    x: x
    xLabel: x (m)
    yLabel: T (°C)
    series:
      - {y: T, name: go.fem}
about: |
  Two copper bars, 0.2 m each, with a small gap between them. The left one is heated at its end: it grows, closes the gap
  and touches the cold one, and only then does the heat go through. The harder they press, the better it goes.

  The pair of surfaces has `"conductance": [[0, h0], [50e6, h1]]`: the heat per unit area and degree, by the pressure.
  The temperature **jumps** at the contact; the jump falls as the pressure grows.

  **Benchmark.** In the steady state the mean temperatures of the two bars do not depend on the conductance, so the
  pressure is that of the expansion that does not fit, p = E/(2L)·(αL(Th − Tc) − gap), and the heat flux is that of three
  resistances in series. If the gap stays open no heat goes: the left bar ends at Th, all of it.

  **Try:** a gap of 0.7 mm: it never closes. Play the animation with `Temperature`.
---*/
function example(p, fem) {
    const E = 1.1e11, al = 1.7e-5, k = 390, L = 0.2, b = 0.04, Tc = 20, gap = p.gap / 1000, nx = 20, ny = 4;
    const A = fem.Rect({ lx: L, ly: b, nx: nx, ny: ny }), B = fem.Rect({ lx: L, ly: b, nx: nx, ny: ny, origin: [L + gap, 0] });
    const n0 = A.nodes.length, range = (a, c) => Array.from({ length: c - a }, (_, i) => a + i);
    const model = {
        problem: "thermomechanical", elemType: "QU04",
        nodes: [...A.nodes, ...B.nodes], elements: [...A.elements, ...B.elements.map((e) => e.map((n) => n + n0))],
        elementSets: { hot: range(0, nx * ny), cold: range(nx * ny, 2 * nx * ny) },
        materials: { copper: { E: E, nu: 0.34, rho: 8900, c: 385, k: k, alpha: al } },
        sections: { s: { t: b } },
        supports: [{ nodes: { x: 0 }, fix: ["ux"] }, { nodes: { x: 2 * L + gap }, fix: ["ux"] }, { nodes: { y: 0 }, fix: ["uy"] }],
        temperatures: [{ nodes: { x: 0 }, T: p.Th }, { nodes: { x: 2 * L + gap }, T: Tc }],
        contacts: [{ slave: { elements: "cold", boundary: { x: L + gap } }, master: { elements: "hot", boundary: { x: L } }, conductance: [[0, p.h0], [5e7, p.h1]] }],
        analysis: { type: "thermomechanical", dt: 40, steps: 50, T0: Tc, Tref: Tc },
        output: { fields: "last", history: [{ nodes: { near: [L, 0] }, fields: ["T"] }] },
    };
    const press = (E / (2 * L)) * (al * L * (p.Th - Tc) - gap), closed = press > 0;
    const h = p.h0 + ((p.h1 - p.h0) * Math.min(press, 5e7)) / 5e7, q = closed ? (p.Th - Tc) / ((2 * L) / k + 1 / h) : 0;
    return {
        model: model,
        view: {},
        report: (r) => {
            const T = r.snapshots[r.snapshots.length - 1].nodes.T, pair = r.contact.pairs[0];
            const low = model.nodes.map((n, i) => i).filter((i) => model.nodes[i][1] === 0);
            const force = Math.abs(pair.force[0]) / (b * b), here = T[low.find((i) => Math.abs(model.nodes[i][0] - L) < 1e-9)];
            return {
                rows: [
                    { q: "Pressure of the contact", v: force / 1e6, unit: "MPa", target: closed ? press / 1e6 : 0, ref: closed ? "E/(2L)·(αL(Th − Tc) − gap)" : "the gap stays open", tol: 0.02 },
                    { q: "Heat through it", v: ((k * (p.Th - here)) / L) / 1000, unit: "kW/m²", target: q / 1000, ref: closed ? "(Th − Tc)/(2L/k + 1/h(p))" : "none", tol: closed ? 0.02 : 1 },
                    { q: "Jump of temperature", v: here - T[low.find((i) => Math.abs(model.nodes[i][0] - L - gap) < 1e-9)], unit: "°C", target: closed ? q / h : undefined, ref: closed ? "q/h(p)" : "", tol: 0.03 },
                ],
                data: { x: low.map((i) => model.nodes[i][0]), T: low.map((i) => T[i]) },
            };
        },
    };
}
