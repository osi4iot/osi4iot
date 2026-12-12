/*---
title: Heating in time
category: Heat and electricity
shows: "thermalTransient (θ-method), initial temperature T0, a temperature that jumps, the animation of the temperature"
benchmark: "a semi-infinite body: T = T0 + (T1 − T0)·erfc(x/(2√(α·t)))"
simulator:
  t: {label: Time t, units: s, min: 60, max: 1800, default: 600, step: 60}
  k: {label: Conductivity k, units: W/(m·K), min: 10, max: 400, default: 50, step: 10}
  T1: {label: Temperature of the end, units: °C, min: 50, max: 500, default: 100, step: 10}
charts:
  - title: Temperature along the bar at t
    x: x
    xLabel: x (cm)
    yLabel: °C
    series:
      - {y: T, name: go.fem, style: scatter}
      - {y: Te, name: exact}
about: |
  A steel bar 0.5 m long at 20 °C whose end is suddenly brought to T1. `"type": "thermalTransient"` integrates
  C·Ṫ + K·T = Q in time with the θ-method (θ = 1, backward Euler, by default), from `T0`. The 3D model plays the
  temperature in time (`{animation: {frames: 12}}`).

  **Benchmark** (Carslaw & Jaeger, *Conduction of Heat in Solids*, §2.5): while the heat has not reached the far
  end, the bar is a semi-infinite body: T = T0 + (T1 − T0)·erfc(x/(2√(α·t))), with α = k/(ρ·c).
---*/
function erfc(x) { // Abramowitz & Stegun 7.1.26 (error below 1.5·10⁻⁷)
    const t = 1 / (1 + 0.3275911 * x);
    return t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
}
function example(p, fem) {
    const k = p.k, rho = 7850, c = 460, L = 0.5, n = 40, T0 = 20, T1 = p.T1, steps = 120, dt = p.t / steps;
    const model = {
        ...fem.Beam({ L: L, n: n, elemType: "BAR02" }),
        problem: "thermal",
        materials: { steel: { k: k, rho: rho, c: c } }, sections: { s: { A: 1e-4 } },
        temperatures: [{ nodes: "start", T: T1 }],
        analysis: { type: "thermalTransient", dt: dt, steps: steps, T0: T0, theta: 0.5 },
        output: { every: 6, fields: "last" },
    };
    const al = k / (rho * c), exact = (x) => T0 + (T1 - T0) * erfc(x / (2 * Math.sqrt(al * p.t)));
    const x1 = Math.min(0.5, 2 * Math.sqrt(al * p.t) * 0.5);
    return {
        model: model,
        view: { animation: { frames: 12 } },
        report: (r) => {
            const s = r.snapshots[r.snapshots.length - 1], xs = model.nodes.map((c2) => c2[0]);
            const order = xs.map((x, i) => i).sort((a, b) => xs[a] - xs[b]).filter((i) => xs[i] <= 0.3);
            const near = order.reduce((b, i) => (Math.abs(xs[i] - x1) < Math.abs(xs[b] - x1) ? i : b), order[0]);
            return {
                rows: [
                    { q: "T at x = " + (xs[near] * 100).toFixed(1) + " cm", v: s.nodes.T[near], unit: "°C", target: exact(xs[near]), ref: "erfc (semi-infinite body)", tol: 0.01 },
                    { q: "Depth reached √(αt)", v: Math.sqrt(al * p.t) * 100, unit: "cm" },
                ],
                data: { x: order.map((i) => xs[i] * 100), T: order.map((i) => s.nodes.T[i]), Te: order.map((i) => exact(xs[i])) },
            };
        },
    };
}
