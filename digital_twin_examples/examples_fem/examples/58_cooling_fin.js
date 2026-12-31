/*---
title: A cooling fin
category: Heat and electricity
shows: "thermal bars (BAR02) with lateral convection (perimeter P), a prescribed temperature, the heat through it"
benchmark: "T(L) = T∞ + (Tb − T∞)/cosh(mL); Q = √(hPkA)·(Tb − T∞)·tanh(mL)"
live: {Tb: ends}
simulator:
  L: {label: Length L, units: cm, min: 2, max: 30, default: 10, step: 1}
  d: {label: Diameter d, units: mm, min: 2, max: 20, default: 5, step: 0.5}
  k: {label: Conductivity k, units: W/(m·K), min: 15, max: 400, default: 200, step: 5}
  h: {label: Film coefficient h, units: W/(m²·K), min: 5, max: 200, default: 25, step: 5}
  Tb: {label: Base temperature, units: °C, min: 30, max: 200, default: 100, step: 5}
charts:
  - title: Temperature along the fin
    x: x
    xLabel: x (cm)
    yLabel: °C
    series:
      - {y: T, name: go.fem, style: scatter}
      - {y: Te, name: exact}
about: |
  A pin fin of diameter d sticking out of a hot wall into air at 20 °C. The bars conduct along their axis, and
  `{"elements": "all", "h": h, "Tinf": 20}` takes heat from their sides; the section gives the area A and the
  perimeter P (`shape: {circle: d}`). The base is held at Tb (`temperatures`); its reaction is the heat that goes
  into the fin. The tip is left adiabatic.

  **Benchmark** (Incropera, *Fundamentals of Heat and Mass Transfer*, §3.6): m = √(hP/(kA)),
  T(x) = T∞ + (Tb − T∞)·cosh(m(L − x))/cosh(mL), and the heat Q = √(hPkA)·(Tb − T∞)·tanh(mL).
---*/
function example(p, fem) {
    const L = p.L / 100, d = p.d / 1000, k = p.k, h = p.h, Tb = p.Tb, Ti = 20, n = 20;
    const A = (Math.PI * d * d) / 4, P = Math.PI * d, m = Math.sqrt((h * P) / (k * A));
    const model = {
        ...fem.Beam({ L: L, n: n, elemType: "BAR02" }),
        problem: "thermal",
        materials: { metal: { k: k } }, sections: { pin: { shape: { circle: d } } },
        temperatures: [{ nodes: "start", T: Tb }],
        loads: [{ elements: "all", h: h, Tinf: Ti }],
    };
    const exact = (x) => Ti + ((Tb - Ti) * Math.cosh(m * (L - x))) / Math.cosh(m * L);
    return {
        model: model,
        view: {},
        report: (r) => {
            const xs = model.nodes.map((c) => c[0]), order = xs.map((x, i) => i).sort((a, b) => xs[a] - xs[b]);
            const tip = order[order.length - 1];
            return {
                rows: [
                    { q: "Tip temperature", v: r.nodes.T[tip], unit: "°C", target: exact(L), ref: "T∞ + θb/cosh(mL)", tol: 0.002 },
                    { q: "Heat through the fin", v: r.reactions.Q["0"], unit: "W", target: Math.sqrt(h * P * k * A) * (Tb - Ti) * Math.tanh(m * L), ref: "√(hPkA)·θb·tanh(mL)", tol: 0.005 },
                    { q: "Efficiency", v: Math.tanh(m * L) / (m * L) * 100, unit: "%" },
                ],
                data: { x: order.map((i) => xs[i] * 100), T: order.map((i) => r.nodes.T[i]), Te: order.map((i) => exact(xs[i])) },
            };
        },
    };
}
