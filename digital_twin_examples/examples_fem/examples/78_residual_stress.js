/*---
title: "Residual stresses of a weld (hot plasticity)"
category: Heat and electricity
shows: "properties by tables of temperature (E, fy, alpha, k, c), plasticity in the thermomechanical analysis, residual stresses"
benchmark: "cold again, the seam is left in tension at its yield strength at 20 °C, in equilibrium with the compression beside it"
simulator:
  heat: {label: Heat given to the seam, units: J/mm³, min: 0.5, max: 10, default: 6, step: 0.5}
  w: {label: Half width of the seam, units: mm, min: 4, max: 20, default: 8, step: 4}
  fy: {label: Yield strength at 20 °C, units: MPa, min: 200, max: 500, default: 300, step: 10}
charts:
  - title: "Stress along the seam, across the plate"
    x: y
    xLabel: Distance to the seam (mm)
    yLabel: σx (MPa)
    series:
      - {y: hot, name: Hot}
      - {y: cold, name: Cold again (residual)}
about: |
  A seam is welded along the middle of a steel plate (a quarter of it is meshed: x = 0 and y = 0 are planes of symmetry).
  The seam receives its heat in 6 s, and then cools as the heat goes through the plate to its edge, kept at 20 °C. Nothing holds the plate, and no load is left
  at the end; yet it keeps stresses.

  **Why.** The hot seam wants to expand and the cold plate beside it does not let it: it yields in compression, the more
  easily since hot steel is weak. It is now too short, and as it cools it pulls until it yields again, in tension.

  The properties are tables by temperature, `"fy": [[20, 300e6], …]`, with the fall of strength and stiffness of EN
  1993-1-2. `"plasticity": true` takes `fy` at the temperature of each element.

  **Benchmark.** The equivalent stress of the cold seam is fy at 20 °C, and the tension of the seam and the compression
  beside it balance across the plate. With little heat the seam does not yield and nothing is left.

  **Try:** the bar over the 3D model plays the welding; look at `Stress_Sx` and `Temperature`.
---*/
function example(p, fem) {
    const L = 0.12, W = 0.06, nx = 10, ny = 15, w = p.w / 1000, fy = p.fy * 1e6, T0 = 20;
    const model = {
        ...fem.Rect({ lx: L, ly: W, nx: nx, ny: ny }),
        problem: "thermomechanical",
        materials: { steel: {
            E: [[20, 2.1e11], [100, 2.1e11], [500, 1.26e11], [600, 6.51e10], [800, 1.89e10], [1200, 2.1e9]], nu: 0.3, rho: 7850,
            fy: [[20, fy], [400, fy], [500, 0.78 * fy], [600, 0.47 * fy], [700, 0.23 * fy], [800, 0.11 * fy], [1200, 0.02 * fy]],
            alpha: [[20, 1.22e-5], [700, 1.45e-5], [1200, 1.4e-5]], k: [[20, 53], [800, 27], [1200, 27]], c: [[20, 440], [600, 760], [1200, 650]],
        } },
        sections: { s: { t: 0.01 } },
        properties: [{ elements: "all", material: "steel", section: "s", plasticity: { hardening: 1e8 } }],
        supports: [{ nodes: "left", fix: ["ux"] }, { nodes: "bottom", fix: ["uy"] }],
        functions: { arc: { type: "table", t: [0, 4, 6, 1000], v: [1, 1, 0, 0] } },
        temperatures: [{ nodes: "top", T: T0 }],
        analysis: { type: "thermomechanical", dt: 2, steps: 150, T0: T0, Tref: T0 },
        output: { fields: [4, 300], history: [{ nodes: 0, fields: ["T"] }] },
    };
    const seam = model.elements.map((e, i) => i).filter((i) => Math.max(...model.elements[i].map((n) => model.nodes[n][1])) <= w + 1e-9);
    model.loads = [{ elements: seam, qv: (p.heat * 1e9) / 5, function: "arc" }];
    return {
        model: model,
        view: {},
        report: (r) => {
            const line = model.nodes.map((n, i) => i).filter((i) => Math.abs(model.nodes[i][0]) < 1e-9).sort((i, j) => model.nodes[i][1] - model.nodes[j][1]);
            const at = (s) => line.map((i) => s.nodes.sxx[i] / 1e6);
            const hot = at(r.snapshots[0]), cold = at(r.snapshots[r.snapshots.length - 1]), end = r.snapshots[r.snapshots.length - 1];
            let pull = 0, push = 0; // the forces across the plate, with the nodal stresses
            for (let i = 1; i < line.length; i++) { const f = ((cold[i] + cold[i - 1]) / 2) * (W / ny) * 1000 * 10; if (f > 0) pull += f; else push -= f; }
            const yielded = r.plastic && r.plastic.maxPlasticStrain > 1.2 * (fy / 2.1e11);
            const T = r.history[0].values.map((v) => v[0]);
            return {
                rows: [
                    { q: "Highest temperature of the seam", v: Math.max(...T), unit: "°C" },
                    { q: "Equivalent stress of the cold seam", v: end.nodes.vonMises[0] / 1e6, unit: "MPa", target: yielded ? p.fy : undefined, ref: yielded ? "fy at 20 °C" : "it did not yield both ways", tol: 0.05 },
                    { q: "Residual stress along the seam", v: cold[0], unit: "MPa" },
                    { q: "Tension of half the plate", v: pull / 1000, unit: "kN", target: yielded ? push / 1000 : undefined, ref: "the compression beside it", tol: 0.08 },
                    { q: "Largest compression beside it", v: Math.min(...cold), unit: "MPa" },
                    { q: "Largest plastic strain", v: r.plastic ? 100 * r.plastic.maxPlasticStrain : 0, unit: "%" },
                ],
                data: { y: line.map((i) => model.nodes[i][1] * 1000), hot: hot, cold: cold },
            };
        },
    };
}
