/*---
title: Thermal stresses in time (thermomechanical)
category: Heat and electricity
shows: "the thermomechanical problem: heat first at each step, then the structure with ΔT = T − Tref; quasiStatic or dynamic"
benchmark: "at the end the bar is at the air's temperature: N = −E·A·α·(T∞ − Tref)"
simulator:
  Tinf: {label: Air temperature, units: °C, min: 20, max: 200, default: 50, step: 5}
  h: {label: Film coefficient h, units: W/(m²·K), min: 5, max: 200, default: 50, step: 5}
  mech: {label: Mechanics, options: [quasiStatic, dynamic]}
charts:
  - title: Temperature and axial force in time
    x: t
    xLabel: t (min)
    yLabel: °C · kN/100
    series:
      - {y: T, name: T (°C)}
      - {y: N, name: "N (kN/100)"}
about: |
  A steel bar of 0.1 × 0.1 m clamped at both ends and heated by the air around it. `problem: "thermomechanical"`
  solves at each step the heat (convection on the sides of the bars, `h` and `Tinf`) and then the structure with
  ΔT = T − Tref: the bar cannot expand, so it is compressed. `mechanics: "dynamic"` adds the inertia (Newmark).

  **Benchmark.** When the bar has reached the air's temperature, N = −E·A·α·(T∞ − Tref). Its time constant is
  ρ·c·A/(h·P), here ρ·c·0.025/h.
---*/
function example(p, fem) {
    const E = 210e9, al = 1.2e-5, A = 0.01;
    const tau = (7850 * 460 * 0.025) / p.h, dt = Math.max(10, Math.round(tau / 60)), steps = Math.min(600, Math.ceil((6 * tau) / dt));
    const model = {
        ...fem.Beam({ L: 2, n: 1 }),
        problem: "thermomechanical",
        materials: { steel: { E: E, alpha: al, k: 50, rho: 7850, c: 460 } },
        sections: { s: { shape: { rect: [0.1, 0.1] } } },
        supports: [{ nodes: "all", fix: "fixed" }],
        loads: [{ elements: "all", h: p.h, Tinf: p.Tinf }],
        analysis: { type: "thermomechanical", dt: dt, steps: steps, T0: 20, Tref: 20, mechanics: p.mech },
        output: { every: Math.max(1, Math.round(steps / 60)), history: [{ nodes: 0, fields: ["T"] }, { elements: 0, fields: ["N"] }] },
    };
    return {
        model: model,
        view: {},
        report: (r) => {
            const T = r.history.find((h) => h.field === "T"), N = r.history.find((h) => h.field === "N");
            const last = N.values[N.values.length - 1][0];
            return {
                rows: [
                    { q: "Axial force at the end", v: last / 1000, unit: "kN", target: (-E * A * al * (p.Tinf - 20)) / 1000, ref: "−E·A·α·(T∞ − Tref)", tol: 0.01, abs: p.Tinf === 20 },
                    { q: "Temperature at the end", v: T.values[T.values.length - 1][0], unit: "°C", target: p.Tinf, ref: "T∞", tol: 0.005 },
                    { q: "Time constant", v: tau / 60, unit: "min" },
                ],
                data: { t: r.time.map((t) => t / 60), T: T.values.map((v) => v[0]), N: N.values.map((v) => v[0] / 1e5) },
            };
        },
    };
}
