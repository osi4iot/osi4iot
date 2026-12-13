/*---
title: "A strip that heats as it is pulled (two-way coupling)"
category: Heat and electricity
shows: "thermomechanical with coupling twoWay: the cooling of the elastic stretch (Kelvin) and the heat of the plastic flow (Taylor–Quinney); supports that follow motion"
benchmark: "pulled fast: ΔT = χ·∫σ·dεp/(ρc) − T0·α·σ/(ρc)"
simulator:
  strain: {label: Strain at the end, units: "%", min: 0.5, max: 6, default: 4, step: 0.5}
  time: {label: "Duration log10(t)", units: s, min: -2, max: 4, default: -1, step: 0.25}
  chi: {label: Plastic work into heat χ, units: "-", min: 0, max: 1, default: 0.9, step: 0.05}
  fy: {label: Yield strength fy, units: MPa, min: 200, max: 800, default: 400, step: 20}
charts:
  - title: Temperature at the middle
    x: e
    xLabel: Strain (%)
    yLabel: T (°C)
    series:
      - {y: T, name: go.fem}
      - {y: adiabatic, name: Without time to lose heat, style: scatter}
about: |
  Bend a paper clip back and forth and it gets hot. Here a steel strip, 100 mm long, is pulled past its yield strength,
  with its ends kept at 20 °C by the grips. With `"coupling": "twoWay"` the structure heats the body:

  - **elastic**: a metal cools as it is stretched, −T·α·Δσ (Kelvin). It is the small dip at the start of the curve;
  - **plastic**: a part χ of the plastic work turns into heat (Taylor and Quinney, about 0.9 in metals), `plasticHeat`.

  The supports with a value follow `"motion"`, a function from 0 to 1. The elastic heat goes by the absolute temperature:
  in °C give `"absoluteZero": -273.15`.

  **Benchmark.** Pulled fast (0.1 s) there is no time for the heat to leave, and each point keeps its own.

  **Try:** make it last: from some tens of seconds on, the grips carry the heat away, and at 10⁴ s the strip stays cold.
---*/
function example(p, fem) {
    const E = 2e11, al = 1.2e-5, rho = 7850, c = 480, k = 45, fy = p.fy * 1e6, H = 1e9, L = 0.1, T0 = 20, steps = 60;
    const time = Math.pow(10, p.time), strain = p.strain / 100;
    const model = {
        ...fem.Rect({ lx: L, ly: 0.02, nx: 20, ny: 3 }),
        problem: "thermomechanical",
        materials: { steel: { E: E, nu: 0.3, rho: rho, c: c, k: k, alpha: al, fy: fy } },
        sections: { s: { t: 0.002 } },
        properties: [{ elements: "all", material: "steel", section: "s", plasticity: { hardening: H } }],
        supports: [{ nodes: "left", fix: ["ux"] }, { nodes: "right", fix: { ux: strain * L } }, { nodes: 0, fix: ["uy"] }],
        temperatures: [{ nodes: "left", T: T0 }, { nodes: "right", T: T0 }],
        functions: { pull: { type: "table", t: [0, 0.1 * time, time], v: [0, Math.min(0.1, (1.2 * fy) / E / strain), 1] } },
        analysis: { type: "thermomechanical", coupling: "twoWay", plasticHeat: p.chi, motion: "pull", absoluteZero: -273.15, T0: T0, Tref: T0, dt: time / steps, steps: steps },
        output: { history: [{ nodes: { near: [L / 2, 0] }, fields: ["T"] }] },
    };
    const f = model.functions.pull;
    const move = (t) => (t <= f.t[1] ? (f.v[1] * t) / f.t[1] : f.v[1] + ((1 - f.v[1]) * (t - f.t[1])) / (f.t[2] - f.t[1])) * strain;
    const alone = (e) => { // the temperature of a point that loses no heat, by hand
        const s = Math.min(E * e, (fy + H * e) / (1 + H / E)), ep = e - s / E;
        return T0 + (p.chi * (fy * ep + (H * ep * ep) / 2) - (T0 + 273.15) * al * s) / (rho * c);
    };
    const fast = (k * time) / (rho * c * (L / 2) ** 2) < 0.02;
    return {
        model: model,
        view: {},
        report: (r) => {
            const T = r.history[0].values.map((v) => v[0]), e = r.time.map(move);
            return {
                rows: [
                    { q: "Temperature rise at the middle", v: T[T.length - 1] - T0, unit: "°C", target: fast ? alone(strain) - T0 : undefined, ref: fast ? "(χ·∫σ dεp − T0·α·σ)/(ρc)" : "slow: the grips carry heat away", tol: 0.02 },
                    { q: "Largest cooling while elastic", v: Math.min(...T) - T0, unit: "°C", ref: "−T0·α·fy/(ρc) = " + ((-(T0 + 273.15) * al * fy) / (rho * c)).toFixed(3) + " if fast" },
                    { q: "Largest plastic strain", v: 100 * r.plastic.maxPlasticStrain, unit: "%" },
                ],
                data: { e: e.map((x) => 100 * x), T: T, adiabatic: e.map(alone) },
            };
        },
    };
}
