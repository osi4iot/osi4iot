/*---
title: Radiation and convection
category: Heat and electricity
shows: "radiation to the surroundings (emissivity, Tsur, absoluteZero), a nonlinear thermal problem solved by Newton"
benchmark: "q = h·(T − T∞) + ε·σ·(T⁴ − Tsur⁴) solved for T"
simulator:
  q: {label: Heat flux in, units: W/m², min: 100, max: 20000, default: 2000, step: 100}
  eps: {label: Emissivity ε, units: "-", min: 0.05, max: 1, default: 0.8, step: 0.05}
  h: {label: Convection h, units: W/(m²·K), min: 1, max: 50, default: 10, step: 1}
  T: {label: Air and surroundings, units: °C, min: -20, max: 40, default: 20, step: 1}
about: |
  A copper plate heated on one face by a flux q (`{"boundary": "left", "q": q}`) and cooled on the other by the air
  and by radiation: `{"boundary": "right", "h": h, "Tinf": T, "emissivity": ε, "Tsur": T}`. Radiation needs absolute
  temperatures: `"absoluteZero": −273.15` says the model is in °C. It makes the problem nonlinear: the static analysis
  is solved by Newton–Raphson, and `convergence` tells how.

  **Benchmark.** The plate conducts so well that it is at one temperature: the flux in leaves by the other face,
  q = h·(T − T∞) + ε·σ·((T + 273.15)⁴ − (Tsur + 273.15)⁴), which the table solves for T by Newton's method.
---*/
function example(p, fem) {
    const sigma = 5.670374419e-8, K0 = 273.15;
    const model = {
        ...fem.Rect({ lx: 0.01, ly: 0.1, nx: 2, ny: 4 }),
        problem: "thermal",
        materials: { copper: { k: 400 } }, sections: { s: { t: 1 } },
        loads: [{ boundary: "left", q: p.q }, { boundary: "right", h: p.h, Tinf: p.T, emissivity: p.eps, Tsur: p.T }],
        analysis: { type: "static", absoluteZero: -K0 },
    };
    let T = p.T + 10;
    for (let i = 0; i < 100; i++) {
        const f = p.h * (T - p.T) + p.eps * sigma * ((T + K0) ** 4 - (p.T + K0) ** 4) - p.q;
        const df = p.h + 4 * p.eps * sigma * (T + K0) ** 3;
        T -= f / df;
    }
    return {
        model: model,
        view: {},
        report: (r) => {
            const right = model.nodes.map((c, i) => i).filter((i) => model.nodes[i][0] > 0.009);
            const Tr = right.reduce((s, i) => s + r.nodes.T[i], 0) / right.length;
            return {
                rows: [
                    { q: "Temperature of the cooled face", v: Tr, unit: "°C", target: T, ref: "energy balance", tol: 1e-4 },
                    { q: "… of it radiated", v: (100 * p.eps * sigma * ((T + K0) ** 4 - (p.T + K0) ** 4)) / p.q, unit: "%" },
                    { q: "Newton iterations", v: r.convergence ? r.convergence.iterations : 0 },
                ],
            };
        },
    };
}
