/*---
title: Natural frequencies of a cantilever
category: Dynamics
shows: "modal analysis, consistent and lumped mass, effective modal mass, the animation of a mode"
benchmark: "f = λ²/(2πL²)·√(EI/ρA), λ = 1.8751, 4.6941, 7.8548"
simulator:
  L: {label: Length L, units: m, min: 0.2, max: 2, default: 0.8, step: 0.05}
  h: {label: Thickness h, units: mm, min: 1, max: 20, default: 3, step: 0.5}
  mode: {label: Mode shown, units: "-", min: 1, max: 3, default: 1, step: 1}
  mass: {label: Mass, options: [consistent, lumped]}
about: |
  An aluminium ruler 40 mm wide clamped at one end. `"analysis": {"type": "modal", "modes": 3}` gives its
  frequencies, periods, participation factors and effective masses. The ruler is 4 elements, each divided into 4.
  The 3D model plays the chosen mode by itself (`{animation: {mode}}` in the options of the viewer).

  **Benchmark** (Euler–Bernoulli; Blevins, *Formulas for Natural Frequency and Mode Shape*): f = λ²/(2πL²)·√(EI/ρA)
  with λ = 1.8751, 4.6941 and 7.8548. The lumped mass gives somewhat lower frequencies.
---*/
function example(p, fem) {
    const L = p.L, b = 0.04, h = p.h / 1000, E = 69e9, rho = 2700, mode = Math.round(p.mode);
    const model = {
        ...fem.Beam({ L: L, n: 4 }),
        problem: "structural",
        materials: { aluminium: { E: E, rho: rho } },
        sections: { s: { shape: { rect: [b, h] } } },
        supports: [{ nodes: "start", fix: "fixed" }],
        analysis: { type: "modal", modes: 3, mass: p.mass },
    };
    const c = Math.sqrt((E * b * h ** 3) / 12 / (rho * b * h)) / (2 * Math.PI * L * L);
    const lam = [1.875104, 4.694091, 7.854757];
    return {
        model: model,
        view: { animation: { mode: mode } },
        report: (r) => ({
            rows: lam.map((l, k) => ({ q: "f" + (k + 1), v: r.modes[k].f, unit: "Hz", target: l * l * c, ref: "Euler–Bernoulli", tol: p.mass === "lumped" ? 0.05 : 0.002 }))
                .concat([{ q: "Effective mass of mode 1", v: r.modes[0].effectiveMassRatio.y * 100, unit: "%", target: 61.3, ref: "0.613 (Blevins)", tol: 0.01 }]),
        }),
    };
}
