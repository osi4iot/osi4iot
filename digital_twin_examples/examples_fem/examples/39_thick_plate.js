/*---
title: Thick plates (DKMT)
category: Shells and plates
shows: "shearDeformation on shells: the DKMT of Katili, the DKT as its thin limit"
benchmark: "a plate strip as a Timoshenko beam: P·L³/(3EI) + P·L/(κ·G·A)"
simulator:
  Lt: {label: Span over thickness L/t, units: "-", min: 1.5, max: 50, default: 4, step: 0.5}
  shear: {label: Shear deformation, options: ["yes", "no"]}
about: |
  A cantilever plate strip 1 m wide, its span L = 2 m and its thickness L/(L/t), with a line load at its tip.
  `"analysis": {"shearDeformation": true}` makes the shells thick: the DKMT (Katili, 1993) adds the transverse
  shear deformation; without it they are the DKT, thin. ν = 0, so that the strip bends as a beam.

  **Benchmark.** The strip is a Timoshenko beam: P·L³/(3EI) + P·L/(κ·G·A) with κ = 5/6. Below L/t ≈ 10 the shear
  part matters: 3 % at L/t = 5, 20 % at L/t = 2.
---*/
function example(p, fem) {
    const L = 2, b = 1, t = L / p.Lt, E = 2e11, G = E / 2, P = 1e5;
    const model = {
        ...fem.Rect({ lx: L, ly: b, nx: 16, ny: 4, elemType: "SHELL3D" }),
        problem: "structural",
        materials: { steel: { E: E, nu: 0 } }, sections: { plate: { t: t } },
        supports: [{ nodes: "left", fix: "fixed" }],
        loads: [{ boundary: "right", qz: -P / b }],
        analysis: { type: "static", shearDeformation: p.shear === "yes" },
    };
    const I = (b * t ** 3) / 12, A = b * t, bend = (P * L ** 3) / (3 * E * I), sh = (P * L) / ((5 / 6) * G * A);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Tip deflection", v: -r.summary.max.uz.value * 1000, unit: "mm", target: (bend + (p.shear === "yes" ? sh : 0)) * 1000, ref: p.shear === "yes" ? "Timoshenko beam" : "Euler–Bernoulli beam", tol: 0.02 },
                { q: "Share of the shear", v: (100 * sh) / (bend + sh), unit: "%" },
                { q: "Thickness", v: t * 1000, unit: "mm" },
            ],
        }),
    };
}
