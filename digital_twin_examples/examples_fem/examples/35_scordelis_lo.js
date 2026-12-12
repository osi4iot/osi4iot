/*---
title: Scordelis–Lo roof
category: Shells and plates
shows: "a curved shell mesh made in the script, symmetry supports with rotations, load per area (qz)"
benchmark: "vertical displacement at the middle of the free edge 0.3024 (MacNeal & Harder, 1985)"
simulator:
  n: {label: Elements per side (of a quarter), units: "-", min: 4, max: 12, default: 10, step: 1}
about: |
  A cylindrical roof on rigid end diaphragms, with free straight edges, under its own weight: the classic test of
  shell elements (MacNeal & Harder, *A proposed standard set of problems to test finite element accuracy*, 1985).
  R = 25, L = 50, angle 80°, t = 0.25, E = 4.32·10⁸, ν = 0, weight 90 per unit area, in consistent units (feet and
  pounds). A quarter is modelled. At the diaphragm uy and uz are held; on the planes of symmetry the displacement
  across them and the rotations in them.

  **Benchmark.** The free edge at midspan goes down by 0.3024. Coarse meshes of triangles are a little too stiff.
---*/
function example(p, fem) {
    const R = 25, L = 50, phi = (40 * Math.PI) / 180, n = Math.round(p.n);
    const nodes = [], elements = [];
    for (let j = 0; j <= n; j++)
        for (let i = 0; i <= n; i++) {
            const x = ((L / 2) * i) / n, f = (phi * j) / n;
            nodes.push([x, R * Math.sin(f), R * Math.cos(f)]);
        }
    const k = (i, j) => j * (n + 1) + i;
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
            elements.push([k(i, j), k(i + 1, j), k(i + 1, j + 1)]);
            elements.push([k(i, j), k(i + 1, j + 1), k(i, j + 1)]);
        }
    const model = {
        problem: "structural", elemType: "SHELL3D",
        nodes: nodes, elements: elements,
        materials: { m: { E: 4.32e8, nu: 0 } }, sections: { roof: { t: 0.25 } },
        supports: [
            { nodes: { x: 0 }, fix: ["uy", "uz"] },
            { nodes: { x: L / 2 }, fix: ["ux", "ry", "rz"] },
            { nodes: { y: 0 }, fix: ["uy", "rx", "rz"] },
        ],
        loads: [{ elements: "all", qz: -90 }],
    };
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [{ q: "Free edge at midspan, uz", v: -r.nodes.uz[k(n, n)], unit: "ft", target: 0.3024, ref: "MacNeal & Harder (1985)", tol: 0.03 }],
        }),
    };
}
