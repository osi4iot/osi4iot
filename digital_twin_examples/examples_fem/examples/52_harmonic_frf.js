/*---
title: Frequency response (harmonic)
category: Dynamics
shows: "harmonic analysis by modal superposition, damping ratio, the FRF"
benchmark: "the resonance at f1 = 1.8751²/(2πL²)·√(EI/ρA); peak ≈ static/(2ξ)"
simulator:
  xi: {label: Damping ratio ξ, units: "%", min: 0.5, max: 10, default: 2, step: 0.5}
  modes: {label: Modes summed, options: ["4", "1", "2", "8"]}
  F: {label: Force amplitude, units: kN, min: 0.1, max: 5, default: 1, step: 0.1}
charts:
  - title: Amplitude of the tip
    x: f
    xLabel: f (Hz)
    yLabel: mm
    series:
      - {y: A, name: "|uy| at the tip"}
about: |
  A steel cantilever 4 m long, 0.1 × 0.2 m, shaken at its tip by a force F·sin(2πft).
  `"type": "harmonic"` gives the amplitude and phase of the response at each frequency, from 1 to 30 Hz; the
  load is the amplitude. `method: "modal"` sums the modes asked for (the 3D viewer needs it; `direct` solves
  (K − ω²M + iωC)·U = F at each frequency, for scripts that do not draw it).

  **Benchmark.** The response peaks at the first natural frequency (Euler–Bernoulli). There the first mode is
  amplified by 1/(2ξ) over its static response (about 97 % of the static tip deflection).
---*/
function example(p, fem) {
    const L = 4, b = 0.1, h = 0.2, E = 210e9, rho = 7850, F = p.F * 1e3, xi = p.xi / 100;
    const model = {
        ...fem.Beam({ L: L, n: 4 }),
        problem: "structural",
        materials: { steel: { E: E, rho: rho } },
        sections: { s: { shape: { rect: [b, h] } } },
        supports: [{ nodes: "start", fix: "fixed" }],
        loads: [{ nodes: "end", fy: F }],
        analysis: { type: "harmonic", method: "modal", modes: Number(p.modes), frequencies: { from: 1, to: 30, steps: 290 }, damping: { ratio: xi } },
        output: { history: [{ nodes: "end", fields: ["uy"] }] },
    };
    const I = (b * h ** 3) / 12, f1 = (1.875104 ** 2 / (2 * Math.PI * L * L)) * Math.sqrt((E * I) / (rho * b * h)), st = (F * L ** 3) / (3 * E * I);
    return {
        model: model,
        view: {},
        report: (r) => {
            const amp = r.history[0].amplitude.map((a) => a[0] * 1000), peak = Math.max(...amp);
            return {
                rows: [
                    { q: "Frequency of the peak", v: r.summary.peaks[0].frequency, unit: "Hz", target: f1, ref: "f1 (grid of 0.1 Hz)", tol: 0.01 },
                    { q: "Peak amplitude", v: peak, unit: "mm", target: (0.97 * st * 1000) / (2 * xi), ref: "≈ 0.97·static/(2ξ)", tol: 0.05 },
                    { q: "Static deflection", v: st * 1000, unit: "mm" },
                ],
                data: { f: r.frequencies, A: amp },
            };
        },
    };
}
