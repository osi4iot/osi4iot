/*---
title: "A mesh of bricks, wedges, pyramids and tetrahedra"
category: Solids
shows: "WEDGE6 and PYRA5, elemType by elements in properties: the mixed meshes of other programs"
benchmark: "in tension the stress is uniform, exactly F/A in every element: the patch test"
simulator:
  load: {label: Load, options: [Tension, Bending]}
  F: {label: Force F, units: kN, min: 10, max: 500, default: 100, step: 10}
  n: {label: Cells across, units: "-", min: 2, max: 4, default: 2, step: 1}
about: |
  The programs that mesh solids fill what they can with bricks and the rest with tetrahedra. A brick shows a quadrilateral
  and a tetrahedron a triangle, so they cannot meet face to face: the **pyramid** goes between them, with its base on the
  brick. The **wedge** is the brick cut in two.

  This steel bar of 1 × 0.2 × 0.2 m has the four, from the clamp: bricks (`HEXA8`), wedges (`WEDGE6`), a layer of
  pyramids (`PYRA5`) and tetrahedra (`TETRA4`). Each group has its `elemType` in `properties`.

  - `WEDGE6`: the triangle 0 1 2, and 3 4 5 over it.
  - `PYRA5`: the base 0 1 2 3, and the apex 4 on the side from which the base is counter-clockwise.

  **Benchmark.** In tension, free to contract, all the elements must have the same stress F/A: the patch test. In bending
  the bar comes out a little stiff, by the linear tetrahedra.
---*/
function mixedMesh(n) { // cells of the x axis by type; each cell of the last two zones has a node at its centre
    const L = 1, b = 0.2, nx = 5 * n, dx = L / nx, d = b / n, nodes = [], groups = { HEXA8: [], WEDGE6: [], PYRA5: [], TETRA4: [] };
    const id = (i, j, k) => (i * (n + 1) + j) * (n + 1) + k;
    for (let i = 0; i <= nx; i++) for (let j = 0; j <= n; j++) for (let k = 0; k <= n; k++) nodes.push([i * dx, j * d, k * d]);
    const zone = (i) => (i < 2 * n ? "HEXA8" : i < 3 * n ? "WEDGE6" : i === 3 * n ? "PYRA5" : "TETRA4");
    const minus = (a, c) => [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
    // the apex of a pyramid or a tetrahedron on the side from which its base is counter-clockwise
    const add = (typ, base, apex) => {
        const [o, u, v] = [nodes[base[0]], minus(nodes[base[1]], nodes[base[0]]), minus(nodes[base[2]], nodes[base[0]])], w = minus(nodes[apex], o);
        const up = (u[1] * v[2] - u[2] * v[1]) * w[0] + (u[2] * v[0] - u[0] * v[2]) * w[1] + (u[0] * v[1] - u[1] * v[0]) * w[2];
        groups[typ].push([...(up > 0 ? base : base.slice().reverse()), apex]);
    };
    for (let i = 0; i < nx; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) {
        const v = (a, c, e) => id(i + a, j + c, k + e), typ = zone(i);
        if (typ === "HEXA8") groups.HEXA8.push([v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 0), v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)]);
        else if (typ === "WEDGE6") {
            groups.WEDGE6.push([v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 0, 1), v(1, 0, 1), v(1, 1, 1)]);
            groups.WEDGE6.push([v(0, 0, 0), v(1, 1, 0), v(0, 1, 0), v(0, 0, 1), v(1, 1, 1), v(0, 1, 1)]);
        } else {
            const c = nodes.push([(i + 0.5) * dx, (j + 0.5) * d, (k + 0.5) * d]) - 1;
            const faces = [[v(0, 0, 0), v(0, 1, 0), v(0, 1, 1), v(0, 0, 1)], [v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)],
                [v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)], [v(0, 1, 0), v(1, 1, 0), v(1, 1, 1), v(0, 1, 1)],
                [v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 0)], [v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)]];
            faces.forEach((f, side) => {
                // quadrilaterals between pyramids and towards the wedges; triangles towards the tetrahedra, cut alike from both sides
                if (typ === "PYRA5" && side !== 1) add("PYRA5", f, c);
                else { add("TETRA4", [f[0], f[1], f[2]], c); add("TETRA4", [f[0], f[2], f[3]], c); }
            });
        }
    }
    return { nodes: nodes, groups: groups };
}

function example(p, fem) {
    const L = 1, b = 0.2, E = 2.1e11, nu = 0.3, F = p.F * 1000, A = b * b, mesh = mixedMesh(Math.round(p.n)), bend = p.load === "Bending";
    const elements = [], properties = [{ elements: "all", material: "steel" }], sets = {};
    for (const typ of Object.keys(mesh.groups)) {
        const from = elements.length;
        elements.push(...mesh.groups[typ]);
        sets[typ] = Array.from({ length: elements.length - from }, (_, i) => from + i);
        properties.push({ elements: typ, elemType: typ });
    }
    const model = {
        problem: "structural", elemType: "HEXA8", nodes: mesh.nodes, elements: elements, elementSets: sets, properties: properties,
        materials: { steel: { E: E, nu: nu } },
        supports: bend ? [{ nodes: { x: 0 }, fix: "fixed" }]
            : [{ nodes: { x: 0 }, fix: ["ux"] }, { nodes: { near: [0, 0, 0] }, fix: ["ux", "uy", "uz"] }, { nodes: { near: [0, b, 0] }, fix: ["ux", "uz"] }],
        loads: [bend ? { boundary: { x: L }, qz: -F / A } : { boundary: { x: L }, qx: F / A }],
    };
    const G = E / (2 * (1 + nu)), I = b ** 4 / 12, beam = (F * L ** 3) / (3 * E * I) + (F * L) / ((5 / 6) * G * A);
    return {
        model: model,
        view: {},
        report: (r) => {
            const s = r.nodes.sxx, ends = bend ? r.nodes.uz : r.nodes.ux, u = Math.max(...ends.map(Math.abs));
            return {
                rows: bend ? [
                    { q: "Tip deflection", v: u * 1000, unit: "mm", target: beam * 1000, ref: "Timoshenko beam", tol: 0.15 },
                ] : [
                    { q: "Smallest stress σx", v: Math.min(...s) / 1e6, unit: "MPa", target: F / A / 1e6, ref: "F/A", tol: 1e-8 },
                    { q: "Largest stress σx", v: Math.max(...s) / 1e6, unit: "MPa", target: F / A / 1e6, ref: "F/A", tol: 1e-8 },
                    { q: "Elongation", v: u * 1000, unit: "mm", target: ((F * L) / (E * A)) * 1000, ref: "F·L/(E·A)", tol: 1e-8 },
                ],
                text: "| Bricks | Wedges | Pyramids | Tetrahedra |\n|---|---|---|---|\n| " + Object.keys(mesh.groups).map((t) => mesh.groups[t].length).join(" | ") + " |",
            };
        },
    };
}
