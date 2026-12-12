/*---
title: Harmonic base motion and fem.Amplification
category: Dynamics
shows: "harmonic analysis with a base acceleration, fem.Amplification (one degree of freedom)"
benchmark: "relative amplitude (A/ωn²)·D(β, ξ), D = 1/√((1 − β²)² + (2ξβ)²)"
simulator:
  m: {label: Mass on top, units: t, min: 1, max: 20, default: 5, step: 1}
  A: {label: Base acceleration amplitude, units: m/s², min: 0.1, max: 5, default: 1, step: 0.1}
  xi: {label: Damping ratio ξ, units: "%", min: 1, max: 30, default: 5, step: 1}
charts:
  - title: Amplitude against frequency
    x: f
    xLabel: f (Hz)
    yLabel: mm
    series:
      - {y: u, name: go.fem, style: scatter}
      - {y: exact, name: fem.Amplification}
about: |
  A mass on a slender column, its own mass negligible: one degree of freedom. The ground shakes sideways with an
  acceleration A·sin(2πft): `"base": {"direction": "x", "acceleration": A}` in a harmonic analysis. The response is
  relative to the base. `fem.Amplification(β, ξ)` gives the dynamic factor D and the phase of one degree of freedom.

  **Benchmark** (Chopra, *Dynamics of Structures*, §3.2): the relative amplitude is (A/ωn²)·D(β, ξ), β = f/fn, and
  at resonance D = 1/(2ξ).
---*/
function example(p, fem) {
    const H = 6, m = p.m * 1000, A = p.A, xi = p.xi / 100, E = 2.1e11, d = 0.3, tw = 0.01;
    const I = (Math.PI / 64) * (d ** 4 - (d - 2 * tw) ** 4), k = (3 * E * I) / H ** 3, wn = Math.sqrt(k / m), fn = wn / (2 * Math.PI);
    const freqs = [];
    for (let i = 1; i <= 60; i++) freqs.push((fn * 3 * i) / 60);
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [0, H]], elements: [[0, 1]],
        materials: { steel: { E: E, rho: 1e-6 } },
        sections: { tube: { shape: { tube: [d, tw] } } },
        supports: [{ nodes: 0, fix: "fixed" }],
        masses: [{ nodes: 1, m: m }],
        analysis: { type: "harmonic", method: "modal", modes: 2, frequencies: freqs, base: { direction: "x", acceleration: A }, damping: { ratio: xi } },
        output: { history: [{ nodes: 1, fields: ["ux"] }] },
    };
    return {
        model: model,
        view: {},
        report: (r, fem) => {
            const u = r.history[0].amplitude.map((a) => a[0] * 1000);
            const exact = freqs.map((f) => ((A / (wn * wn)) * fem.Amplification(f / fn, xi).D) * 1000);
            return {
                rows: [
                    { q: "Natural frequency", v: fn, unit: "Hz" },
                    { q: "Amplitude at resonance", v: u[19], unit: "mm", target: exact[19], ref: "(A/ωn²)/(2ξ)", tol: 1e-4 },
                    { q: "Amplitude at 2·fn", v: u[39], unit: "mm", target: exact[39], ref: "(A/ωn²)·D(2, ξ)", tol: 1e-4 },
                    { q: "D at resonance", v: fem.Amplification(1, xi).D, target: 1 / (2 * xi), ref: "1/(2ξ)", tol: 1e-9 },
                ],
                data: { f: freqs, u: u, exact: exact },
            };
        },
    };
}
