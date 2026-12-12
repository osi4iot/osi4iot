/*---
title: Plasticity of the continuum (von Mises)
category: Plasticity
shows: "J2 plasticity of 2D elements with linear hardening, plastic strain, the incompressible plastic flow"
benchmark: "εp = (σ − fy)/H; the strip contracts across by ν·σ/E + εp/2"
simulator:
  s: {label: Stress σ/fy, units: "-", min: 0.5, max: 2, default: 1.2, step: 0.05}
  H: {label: Hardening H, units: GPa, min: 0.5, max: 20, default: 2, step: 0.5}
  fy: {label: Yield strength fy, units: MPa, min: 200, max: 500, default: 250, step: 5}
about: |
  A steel strip pulled along its length past its yield strength. `"plasticity": {"fy": …, "hardening": H}` in
  `properties` makes the elements elastoplastic with von Mises' yield surface (radial return, Simo & Hughes). The
  static analysis follows it incrementally.

  **Benchmark.** Uniaxial stress: the plastic strain is (σ − fy)/H. The plastic flow keeps the volume, so the strip
  contracts across by half of it, plus ν times the elastic strain. In the 3D model choose `Plastic_Strain`.

  **Load and animation.** The simulator sets the stress at the end, σ/fy. The bar over the 3D model plays the
  path from no load to it in 20 steps (`"increments": 20`, `"animation": true` in the options of the 3D view):
  `Von_Mises` grows to fy, and from there the strip stretches plastically.
---*/
function example(p, fem) {
    const E = 2e11, nu = 0.3, fy = p.fy * 1e6, H = p.H * 1e9, t = 0.01, b = 0.1, L = 1, sigma = p.s * fy;
    const model = {
        ...fem.Rect({ lx: L, ly: b, nx: 8, ny: 2, elemType: "QU04" }),
        problem: "structural",
        materials: { steel: { E: E, nu: nu } }, sections: { s: { t: t } },
        properties: [{ elements: "all", plasticity: { fy: fy, hardening: H } }],
        supports: [{ nodes: "left", fix: ["ux"] }, { nodes: 0, fix: ["uy"] }],
        loads: [{ boundary: "right", qx: sigma * t }],
        analysis: { type: "static", increments: 20 },
    };
    const ep = Math.max(0, sigma - fy) / H;
    return {
        model: model,
        view: { animation: true },
        report: (r) => ({
            rows: [
                { q: "Plastic strain", v: r.plastic.maxPlasticStrain * 100, unit: "%", target: ep * 100, ref: "(σ − fy)/H", tol: 1e-5, abs: ep === 0 },
                { q: "Elongation", v: Math.max(...r.nodes.ux) * 1000, unit: "mm", target: L * (sigma / E + ep) * 1000, ref: "L·(σ/E + εp)", tol: 1e-5 },
                { q: "Contraction across", v: -Math.min(...r.nodes.uy) * 1000, unit: "mm", target: b * ((nu * sigma) / E + ep / 2) * 1000, ref: "b·(νσ/E + εp/2)", tol: 1e-5 },
            ],
        }),
    };
}
