/*---
title: Plastic collapse of a plate
category: Plasticity
shows: "plasticity of shells (layered through the thickness), limit load"
benchmark: "Mp = (2/√3)·fy·b·t²/4 in plane strain (about 4 % less with 7 points across)"
simulator:
  t: {label: Thickness t, units: mm, min: 10, max: 80, default: 50, step: 5}
  fy: {label: Yield strength fy, units: MPa, min: 200, max: 500, default: 250, step: 5}
  L: {label: Length L, units: m, min: 0.5, max: 2, default: 1, step: 0.1}
  f: {label: Load M at the clamp / Mp, units: "-", min: 0.2, max: 1.2, default: 1.2, step: 0.05}
about: |
  A steel plate clamped at one end and pushed at the other, held so that it bends in plane strain (εy = 0, a strip of
  a wide plate). `"plasticity": {"fy": …}` makes the `SHELL3D` elastoplastic. There are seven points across the
  thickness, each with von Mises' law in plane stress. The static analysis with `collapse: true` goes to the limit
  load.

  **Benchmark.** The plastic moment of a section in plane strain is 2/√3 times fy·b·t²/4. The seven points take
  about 96 % of it, so the limit load comes out about 4 % low.

  **Load and animation.** The simulator sets the load by the moment it gives at the clamp, M/Mp. Below the limit the
  analysis goes up to it (the clamp yields from its faces in); past the limit it stops at the collapse
  (`collapse: true`). The bar over the 3D model plays the path (`"animation": true` in the options of the 3D view):
  choose `Plastic_Strain` or `Shell_Top_Von_Mises` to see the yielding spread from the clamp.
---*/
function example(p, fem) {
    const t = p.t / 1000, fy = p.fy * 1e6, L = p.L, b = 0.2;
    const Mp = ((fy * b * t * t) / 4) * (2 / Math.sqrt(3)), q = (p.f * Mp) / (b * L); // the load per length of the edge
    const model = {
        problem: "structural", mesh: { rect: { lx: L, ly: b, nx: 16, ny: 2, elemType: "SHELL3D" } },
        materials: { s: { E: 2e11, nu: 0 } }, sections: { plate: { t: t } },
        properties: [{ elements: "all", plasticity: { fy: fy } }],
        supports: [{ nodes: "all", fix: ["uy", "rx"] }, { nodes: { x: 0 }, fix: "fixed" }],
        loads: [{ boundary: { x: L }, qz: -q }],
        analysis: p.f >= 0.95 ? { type: "static", collapse: true } : { type: "static", increments: 20 },
    };
    return {
        model: model,
        view: { animation: true },
        report: (r) => {
            const ep = r.summary.max.plasticStrain ? r.summary.max.plasticStrain.value : 0;
            const rows = loose(p.f >= 0.95
                ? [{ q: "Limit moment at the clamp", v: (r.plastic.peakFactor * q * b * L) / 1000, unit: "kN·m", target: Mp / 1000, ref: "(2/√3)·fy·b·t²/4", tol: 0.05 }]
                : [{ q: "Moment at the clamp", v: (r.plastic.loadFactor * q * b * L) / 1000, unit: "kN·m", ref: "below the limit, Mp = " + (Mp / 1000).toPrecision(4) }]);
            rows.push({ q: "Largest plastic strain", v: ep * 100, unit: "%", ref: ep > 0 ? "" : "elastic (it yields from 2/3 of Mp)" });
            return { rows: rows };
        },
    };
}
