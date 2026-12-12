/*---
title: Support settlement
category: Beams and frames
shows: "prescribed displacements (fix: {uy: value}), reactions of a statically indeterminate beam"
benchmark: "M = 6EIΔ/L² (both ends clamped), 3EIΔ/L² (propped)"
simulator:
  L: {label: Span L, units: m, min: 2, max: 12, default: 6, step: 0.5}
  d: {label: Settlement Δ of the right end, units: mm, min: 0, max: 50, default: 10, step: 1}
  left: {label: Left end, options: [clamped, pinned]}
about: |
  The right support of a beam clamped at both ends goes down by Δ (`"fix": {"uy": -Δ, "rz": 0}`). A statically
  determinate beam would follow it without forces. This one bends, and the settlement gives end moments and shears
  of its own.

  **Benchmark** (slope–deflection): clamped at both ends, M = 6EIΔ/L² at each end and V = 12EIΔ/L³; with the left end
  pinned, M = 3EIΔ/L² at the right end and V = 3EIΔ/L³.

  **Try:** a stiffer beam takes more moment from the same settlement. The reactions are the only loads.
---*/
function example(p, fem) {
    const L = p.L, d = p.d / 1000, E = 210e9, I = 8356e-8, EI = E * I;
    const clamped = p.left !== "pinned";
    const model = {
        ...fem.Beam({ L: L, n: 2 }),
        problem: "structural",
        materials: { steel: { E: E } },
        sections: { IPE300: { A: 53.8e-4, Iz: I } },
        supports: [{ nodes: "start", fix: clamped ? "fixed" : "pinned" }, { nodes: "end", fix: { ux: 0, uy: -d, rz: 0 } }],
    };
    return {
        model: model,
        view: { diagrams: ["Mz", "Vy"] },
        report: (r) => {
            const M = Math.abs(r.reactions.mz["2"]), V = Math.abs(r.reactions.fy["2"]);
            return {
                rows: [
                    { q: "Moment at the right end", v: M / 1000, unit: "kN·m", target: ((clamped ? 6 : 3) * EI * d) / (L * L) / 1000, ref: clamped ? "6EIΔ/L²" : "3EIΔ/L²", tol: 1e-6 },
                    { q: "Shear", v: V / 1000, unit: "kN", target: ((clamped ? 12 : 3) * EI * d) / L ** 3 / 1000, ref: clamped ? "12EIΔ/L³" : "3EIΔ/L³", tol: 1e-6 },
                ],
            };
        },
    };
}
