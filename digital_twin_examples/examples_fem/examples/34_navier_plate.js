/*---
title: Rectangular plate (Navier)
category: Shells and plates
shows: "SHELL3D (DKT) plates, simply supported or clamped edges, shell moments"
benchmark: "w = α·q·a⁴/D (Timoshenko & Woinowsky-Krieger, tables 8 and 35)"
live: {q: load}
simulator:
  a: {label: Side a, units: m, min: 0.5, max: 4, default: 1, step: 0.1}
  t: {label: Thickness t, units: mm, min: 5, max: 40, default: 10, step: 1}
  q: {label: Pressure q, units: kPa, min: 0.5, max: 20, default: 1, step: 0.5}
  edges: {label: Edges, options: [simply supported, clamped]}
  n: {label: Elements per side, units: "-", min: 4, max: 20, default: 16, step: 2}
about: |
  A square steel plate under a uniform pressure: `"p": −q` on the elements, along their normal. `fem.Rect` with
  `elemType: "SHELL3D"` makes the mesh of triangles (two per cell). The plate bends by the DKT (Batoz, Bathe and Ho),
  without shear deformation, a thin plate.

  **Benchmark** (Timoshenko & Woinowsky-Krieger, *Theory of Plates and Shells*): the deflection at the centre is
  w = α·q·a⁴/D, D = E·t³/(12(1 − ν²)), with α = 0.00406 simply supported and 0.00126 clamped.

  The clamped plate takes at most 12 elements per side, so that its live update fits in a message.
---*/
function example(p, fem) {
    let n = Math.round(p.n);
    const a = p.a, t = p.t / 1000, q = p.q * 1e3, E = 210e9, nu = 0.3, D = (E * t ** 3) / (12 * (1 - nu * nu));
    const ss = p.edges !== "clamped";
    if (!ss) n = Math.min(n, 12); // the moments of the reactions of a clamped edge make the live message large
    const edges = { union: [{ union: ["left", "right"] }, { union: ["bottom", "top"] }] };
    const model = {
        ...fem.Rect({ lx: a, ly: a, nx: n, ny: n, elemType: "SHELL3D" }),
        problem: "structural",
        materials: { steel: { E: E, nu: nu } }, sections: { plate: { t: t } },
        // the edges hold the deflection (and, clamped, everything); two corners hold the plate in its plane
        supports: ss ? [{ nodes: edges, fix: ["uz"] }, { nodes: "bl", fix: ["ux", "uy"] }, { nodes: "br", fix: ["uy"] }] : [{ nodes: edges, fix: "fixed" }],
        loads: [{ elements: "all", p: -q }],
    };
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Deflection at the centre", v: -r.summary.max.uz.value * 1000, unit: "mm", target: ((ss ? 0.00406 : 0.00126) * q * a ** 4) / D * 1000, ref: "Timoshenko & Woinowsky-Krieger", tol: 0.02 },
                { q: "Plate stiffness D", v: D / 1000, unit: "kN·m" },
            ],
        }),
    };
}
