/*---
title: Thick cylinder under pressure (Lamé)
category: 2D continuum
shows: "plane strain, a polar QU08 mesh, pressure on a named boundary set"
benchmark: "Lamé: σθ(a) = p·(a² + b²)/(b² − a²), u(a) in plane strain"
live: {p: load}
simulator:
  a: {label: Inner radius a, units: m, min: 0.05, max: 0.8, default: 0.2, step: 0.01}
  b: {label: Outer radius b, units: m, min: 0.1, max: 1.5, default: 0.4, step: 0.01}
  p: {label: Internal pressure p, units: MPa, min: 1, max: 200, default: 50, step: 1}
about: |
  A long thick tube under internal pressure: plane strain (`"planeType": "planeStrain"`, results per metre of length).
  A quarter of its section is modelled, with symmetry on the axes. The mesh is polar, with the inner edge in the set
  `inner`; the pressure is `{"boundary": "inner", "p": p}`, positive towards the element.

  **Benchmark** (Lamé, 1852): the hoop stress at the bore σθ = p·(a² + b²)/(b² − a²), and the radial displacement
  u = (1 + ν)·p·a²/(E·(b² − a²))·((1 − 2ν)·a + b²/a).
---*/
function example(p, fem) {
    const a = Math.min(p.a, p.b - 0.02), b = p.b, P = p.p * 1e6, E = 210e9, nu = 0.3, nr = 8, nt = 12;
    const nodes = [], id = {}, inner = [];
    for (let j = 0; j <= 2 * nt; j++)
        for (let i = 0; i <= 2 * nr; i++) {
            if (i % 2 && j % 2) continue;
            const r = a + ((b - a) * i) / (2 * nr), th = (Math.PI / 2) * (j / (2 * nt));
            id[i + "," + j] = nodes.length;
            if (i === 0) inner.push(nodes.length);
            nodes.push([r * Math.cos(th), r * Math.sin(th)]);
        }
    const n = (i, j) => id[i + "," + j];
    const elements = [];
    for (let J = 0; J < nt; J++)
        for (let I = 0; I < nr; I++) {
            const i = 2 * I, j = 2 * J;
            elements.push([n(i, j), n(i + 2, j), n(i + 2, j + 2), n(i, j + 2), n(i + 1, j), n(i + 2, j + 1), n(i + 1, j + 2), n(i, j + 1)]);
        }
    const model = {
        problem: "structural", elemType: "QU08", planeType: "planeStrain",
        nodes: nodes, elements: elements, sets: { inner: inner },
        materials: { steel: { E: E, nu: nu } },
        supports: [{ nodes: { x: 0 }, fix: ["ux"] }, { nodes: { y: 0 }, fix: ["uy"] }],
        loads: [{ boundary: "inner", p: P }],
    };
    const st = (P * (a * a + b * b)) / (b * b - a * a);
    const u = (((1 + nu) * P * a * a) / (E * (b * b - a * a))) * ((1 - 2 * nu) * a + (b * b) / a);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Hoop stress at the bore", v: r.nodes.syy[n(0, 0)] / 1e6, unit: "MPa", target: st / 1e6, ref: "Lamé", tol: 0.01 },
                { q: "Radial displacement of the bore", v: r.nodes.ux[n(0, 0)] * 1e3, unit: "mm", target: u * 1e3, ref: "Lamé, plane strain", tol: 0.002 },
                { q: "Hoop stress outside", v: r.nodes.syy[n(2 * nr, 0)] / 1e6, unit: "MPa", target: ((2 * P * a * a) / (b * b - a * a)) / 1e6, ref: "2pa²/(b² − a²)", tol: 0.01 },
                { q: "Axial stress σzz", v: r.nodes.szz[n(0, 0)] / 1e6, unit: "MPa", target: ((2 * nu * P * a * a) / (b * b - a * a)) / 1e6, ref: "ν·(σr + σθ)", tol: 0.04 },
            ],
        }),
    };
}
