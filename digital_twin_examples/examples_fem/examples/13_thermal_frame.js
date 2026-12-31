/*---
title: Temperature loads on frames
category: Beams and frames
shows: "dT (uniform change) and dTy (gradient across the depth) on frames, hy from the shape"
benchmark: "N = −E·A·α·ΔT (restrained), tip deflection α·ΔTy·L²/(2h) (free)"
live: {dT: load, dTy: load}
simulator:
  dT: {label: Uniform change ΔT, units: °C, min: -40, max: 60, default: 30, step: 1}
  dTy: {label: "Gradient ΔTy = T(top) − T(bottom)", units: °C, min: -40, max: 40, default: 20, step: 1}
  L: {label: Length L, units: m, min: 2, max: 10, default: 4, step: 0.5}
about: |
  Two steel bars of 0.1 × 0.2 m. The upper one is a cantilever, free to expand and to curl. The lower one is clamped
  at both ends and cannot. `{"elements": …, "dT": ΔT, "dTy": ΔTy}` is a change of temperature: uniform, and the
  difference across the depth along the local y (`hy` comes from `shape`). A frame bends with κ = α·ΔTy/h.

  **Benchmark.** The free bar lengthens by α·ΔT·L and its tip rises by α·ΔTy·L²/(2h), without any force. The
  restrained bar has N = −E·A·α·ΔT and a constant moment E·I·α·ΔTy/h.
---*/
function example(p, fem) {
    const L = p.L, E = 210e9, al = 1.2e-5, b = 0.1, h = 0.2, A = b * h, I = (b * h ** 3) / 12;
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 1.5], [L, 1.5], [0, 0], [L, 0]], elements: [[0, 1], [2, 3]],
        materials: { steel: { E: E, nu: 0.3, alpha: al } },
        sections: { s: { shape: { rect: [b, h] } } },
        supports: [{ nodes: [0, 2, 3], fix: "fixed" }],
        loads: [{ elements: "all", dT: p.dT, dTy: p.dTy }],
    };
    return {
        model: model,
        view: { diagrams: ["N", "Mz"] },
        report: (r) => ({
            rows: [
                { q: "Free bar: elongation", v: r.nodes.ux[1] * 1000, unit: "mm", target: al * p.dT * L * 1000, ref: "α·ΔT·L", tol: 1e-6 },
                { q: "Free bar: tip deflection", v: Math.abs(r.nodes.uy[1]) * 1000, unit: "mm", target: Math.abs((al * p.dTy * L * L) / (2 * h)) * 1000, ref: "α·ΔTy·L²/(2h)", tol: 1e-6 },
                { q: "Restrained bar: N", v: r.elements.N[1][0] / 1000, unit: "kN", target: (-E * A * al * p.dT) / 1000, ref: "−E·A·α·ΔT", tol: 1e-6 },
                { q: "Restrained bar: |M|", v: Math.abs(r.elements.Mz[1][0]) / 1000, unit: "kN·m", target: Math.abs((E * I * al * p.dTy) / h) / 1000, ref: "E·I·α·ΔTy/h", tol: 1e-6 },
            ],
        }),
    };
}
