/*---
title: Heat through a wall
category: Heat and electricity
shows: "thermal problem in 2D, convection on boundaries (h, Tinf), heat flux"
benchmark: "q = (Tin − Tout)/(1/h_in + L/k + 1/h_out)"
live: {Tin: ends, Tout: ends}
simulator:
  L: {label: Thickness L, units: cm, min: 5, max: 50, default: 20, step: 1}
  k: {label: Conductivity k, units: W/(m·K), min: 0.03, max: 3, default: 1.5, step: 0.01}
  hin: {label: Inner film coefficient, units: W/(m²·K), min: 2, max: 30, default: 8, step: 1}
  hout: {label: Outer film coefficient, units: W/(m²·K), min: 5, max: 50, default: 25, step: 1}
  Tin: {label: Inside, units: °C, min: 10, max: 30, default: 20, step: 1}
  Tout: {label: Outside, units: °C, min: -20, max: 40, default: 0, step: 1}
about: |
  A slice of a wall between a room and the outside. `problem: "thermal"`: one temperature per node. The air on each
  side is a convection, `{"boundary": "left", "h": h, "Tinf": T}`: a heat flux h·(T − T∞) leaving the body. The
  result has the temperatures, the fluxes (`Heat_Flux_X` in the 3D model) and, in the summary, the heat through the
  boundaries.

  **Benchmark.** One-dimensional conduction through three resistances in series:
  q = (Tin − Tout)/(1/h_in + L/k + 1/h_out), and the U-value 1/(Σ resistances).
---*/
function example(p, fem) {
    const L = p.L / 100, k = p.k;
    const model = {
        ...fem.Rect({ lx: L, ly: 0.1, nx: 8, ny: 2 }),
        problem: "thermal",
        materials: { wall: { k: k } }, sections: { s: { t: 1 } },
        loads: [{ boundary: "left", h: p.hin, Tinf: p.Tin }, { boundary: "right", h: p.hout, Tinf: p.Tout }],
    };
    const R = 1 / p.hin + L / k + 1 / p.hout, q = (p.Tin - p.Tout) / R;
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Heat flux", v: r.nodes.qx[0], unit: "W/m²", target: q, ref: "ΔT/ΣR", tol: 1e-6, abs: Math.abs(q) < 1e-9 },
                { q: "Inner surface", v: r.nodes.T[0], unit: "°C", target: p.Tin - q / p.hin, ref: "Tin − q/h_in", tol: 1e-6 },
                { q: "U-value", v: 1 / R, unit: "W/(m²·K)" },
            ],
        }),
    };
}
