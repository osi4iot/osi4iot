/*---
title: A restrained plate heated
category: Heat and electricity
shows: "temperature changes at the nodes of the 2D continuum (dT), plane stress and plane strain"
benchmark: "σ = −E·α·ΔT/(1 − ν) (plane stress, held on all its sides)"
live: {dT: load}
simulator:
  dT: {label: Temperature change ΔT, units: °C, min: -50, max: 100, default: 40, step: 5}
  nu: {label: Poisson's ratio ν, units: "-", min: 0, max: 0.45, default: 0.3, step: 0.05}
  plane: {label: Plane, options: [planeStress, planeStrain]}
about: |
  A steel plate held on all its sides, heated uniformly: `{"nodes": "all", "dT": ΔT}`. The change of temperature is
  an initial strain α·ΔT that the supports do not let it take, so it is compressed in both directions.

  **Benchmark.** In plane stress σxx = σyy = −E·α·ΔT/(1 − ν). In plane strain (a slice of a long body, also held
  along its length) the initial strain is (1 + ν)·α·ΔT, and σ = −E·α·ΔT/(1 − 2ν).
---*/
function example(p, fem) {
    const E = 210e9, al = 1.2e-5, nu = p.nu;
    const model = {
        ...fem.Rect({ lx: 1, ly: 0.5, nx: 8, ny: 4 }),
        problem: "structural", planeType: p.plane,
        materials: { steel: { E: E, nu: nu, alpha: al } }, sections: { s: { t: 0.01 } },
        supports: [{ nodes: { union: [{ union: ["left", "right"] }, { union: ["bottom", "top"] }] }, fix: ["ux", "uy"] }],
        loads: [{ nodes: "all", dT: p.dT }],
    };
    const s = p.plane === "planeStress" ? (-E * al * p.dT) / (1 - nu) : (-E * al * p.dT) / (1 - 2 * nu);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "σxx", v: r.nodes.sxx[20] / 1e6, unit: "MPa", target: s / 1e6, ref: p.plane === "planeStress" ? "−EαΔT/(1 − ν)" : "−EαΔT/(1 − 2ν)", tol: 1e-6, abs: p.dT === 0 },
                { q: "σyy", v: r.nodes.syy[20] / 1e6, unit: "MPa", target: s / 1e6, ref: "the same", tol: 1e-6, abs: p.dT === 0 },
            ],
        }),
    };
}
