/*---
title: Heat generated inside
category: Heat and electricity
shows: "heat generation per volume (qv), prescribed temperatures on a boundary, quadratic elements (exact)"
benchmark: "Tmax = T0 + qv·L²/(8k)"
live: {qv: ends, T0: ends}
simulator:
  qv: {label: Heat generated qv, units: kW/m³, min: 1, max: 1000, default: 100, step: 10}
  L: {label: Thickness L, units: cm, min: 1, max: 50, default: 10, step: 1}
  k: {label: Conductivity k, units: W/(m·K), min: 0.5, max: 50, default: 5, step: 0.5}
  T0: {label: Faces at, units: °C, min: 0, max: 100, default: 20, step: 5}
about: |
  A plate that makes heat inside (a nuclear fuel plate, concrete setting, a resistive heater): `{"elements": "all",
  "qv": qv}`, W per m³. Both faces are kept at T0 (`temperatures`). The temperature is a parabola across it, which
  the QU08 elements represent exactly.

  **Benchmark.** T(x) = T0 + qv·x·(L − x)/(2k): in the middle T0 + qv·L²/(8k). Each face takes half the heat,
  qv·L/2 per m².
---*/
function example(p, fem) {
    const L = p.L / 100, qv = p.qv * 1e3, k = p.k;
    const model = {
        ...fem.Rect({ lx: L, ly: L / 4, nx: 4, ny: 1, elemType: "QU08" }),
        problem: "thermal",
        materials: { m: { k: k } }, sections: { s: { t: 1 } },
        temperatures: [{ nodes: { union: ["left", "right"] }, T: p.T0 }],
        loads: [{ elements: "all", qv: qv }],
    };
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Highest temperature", v: r.summary.max.T.value, unit: "°C", target: p.T0 + (qv * L * L) / (8 * k), ref: "T0 + qv·L²/(8k)", tol: 1e-6 },
                { q: "Heat out of each face", v: Math.abs(r.nodes.qx[0]), unit: "W/m²", target: (qv * L) / 2, ref: "qv·L/2", tol: 1e-3 },
            ],
        }),
    };
}
