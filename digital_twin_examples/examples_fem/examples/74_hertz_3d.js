/*---
title: "Hertz contact in 3D: a ball on a plane"
category: Contact and ground
shows: "contact of a curved solid in 3D by dual multipliers, a mesh graded to the contact, the two geometries (linear and nonlinear)"
benchmark: "Hertz: a = ∛(3PR/(4E*)), p0 = 3P/(2πa²)"
simulator:
  geometry: {label: Geometry, options: [Linear, Nonlinear]}
  P: {label: Load P, units: kN, min: 50, max: 1000, default: 400, step: 50}
  E: {label: Young's modulus of the ball, units: GPa, min: 0.5, max: 5, default: 1, step: 0.1}
charts:
  - title: Pressure on the print against the distance to its centre
    x: r
    xLabel: r (mm)
    yLabel: Pressure (MPa)
    series:
      - {x: r, y: p, name: go.fem}
      - {x: rH, y: pH, name: Hertz}
about: |
  A ball of radius 1 m is pressed on a rigid plane. With two planes of symmetry a quarter of its lower half is enough
  (`HEXA8`), with elements about a fifth of the radius of the print where it touches. The load comes by a plate that keeps its top flat.

  **Benchmark** (Hertz, 1882; Johnson, *Contact Mechanics*, §4.2): the print is a circle of radius a = ∛(3PR/(4E*)), and
  the pressure on it half an ellipsoid, p = p0·√(1 − r²/a²), p0 = 3P/(2πa²), with 1/E* = (1 − ν²)/E (the plane is rigid).
  Both grow with the cube root of the load: eight times the load, twice the print.

  The radius is measured without choosing which node is the last in contact: the mean of r² weighed by the forces of the
  nodes is 2a²/5 for Hertz's ellipsoid.

  - **Linear**: small displacements, the hypothesis of Hertz.
  - **Nonlinear**: large displacements, with `"method": "dual"`: the same exact contact, without a penalty, on the
    deformed shape. With light loads both agree; with heavy ones (a/R near 0.15) the ball flattens and they part.

  **Try:** the pressure in the 3D model (`Contact_Pressure`), and a load eight times larger. See the deformation at its
  true size (log scale 0, ×1). A larger scale multiplies the displacements but not the gap they close, so the ball is
  drawn inside the plane, though it only rests on it.
---*/
function example(p, fem) {
    const R = 1, E = p.E * 1e9, nu = 0.3, P = p.P * 1000, estar = E / (1 - nu * nu);
    const a = Math.cbrt((3 * P * R) / (4 * estar)), p0 = (3 * P) / (2 * Math.PI * a * a);
    // the surface of the ball in plan: a square core of m × m over the print, and rings from it to 75° of the pole
    const m = 6, rings = 5, layers = 7, core = (1.25 * a) / R, end = (75 * Math.PI) / 180;
    const plan = [], at = {}, faces = [];
    const add = (key, x, y) => { at[key] = plan.length; plan.push([x, y]); };
    for (let j = 0; j <= m; j++) for (let i = 0; i <= m; i++) add("c" + i + "," + j, (core * i) / m, (core * j) / m);
    const rim = (k) => (k <= m ? [m, k] : [2 * m - k, m]); // along the core's outer sides
    const ring = (g, k) => (g === 0 ? at["c" + rim(k)[0] + "," + rim(k)[1]] : at["r" + g + "," + k]);
    for (let g = 1; g <= rings; g++) {
        const t = (Math.pow(1.9, g) - 1) / (Math.pow(1.9, rings) - 1);
        for (let k = 0; k <= 2 * m; k++) {
            const [x, y] = plan[ring(0, k)], f = (k * Math.PI) / (4 * m);
            add("r" + g + "," + k, x + (end * Math.cos(f) - x) * t, y + (end * Math.sin(f) - y) * t);
        }
    }
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) faces.push([[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map((c) => at["c" + c[0] + "," + c[1]]));
    for (let g = 0; g < rings; g++) for (let k = 0; k < 2 * m; k++) faces.push([ring(g, k), ring(g + 1, k), ring(g + 1, k + 1), ring(g, k + 1)]);
    // from each point of the surface to the flat top, in layers finer towards the contact
    const nodes = [], elements = [], n = plan.length, q = 1.75;
    for (let l = 0; l <= layers; l++) {
        const w = (Math.pow(q, l) - 1) / (Math.pow(q, layers) - 1);
        for (const [x, y] of plan) {
            const th = Math.hypot(x, y), s = th > 0 ? (R * Math.sin(th)) / th : R, top = (0.8 * R) / end;
            nodes.push([x * (s + (top - s) * w), y * (s + (top - s) * w), R * (1 - Math.cos(th)) * (1 - w) + R * w]);
        }
        if (l < layers) for (const f of faces) elements.push([...f.map((k) => k + l * n), ...f.map((k) => k + (l + 1) * n)]);
    }
    const ball = elements.length, range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
    const first = nodes.length, W = 0.5;
    for (const z of [-0.06, 0]) nodes.push([0, 0, z], [W, 0, z], [W, W, z], [0, W, z]);
    elements.push(range(first, first + 8));
    const near = range(0, n).filter((k) => Math.hypot(...plan[k]) < 3 * core);
    const topArea = (2 * m * (0.8 * R) ** 2 * Math.sin(Math.PI / (4 * m))) / 2; // of the polygon of the top
    const model = {
        problem: "structural", elemType: "HEXA8", nodes: nodes, elements: elements,
        elementSets: { ball: range(0, ball), plane: [ball] },
        materials: { ball: { E: E, nu: nu }, plane: { E: 1000 * E, nu: nu } },
        properties: [{ elements: "ball", material: "ball" }, { elements: "plane", material: "plane" }],
        supports: [{ nodes: range(first, first + 8), fix: ["ux", "uy", "uz"] },
            { nodes: range(0, first).filter((k) => nodes[k][0] === 0), fix: ["ux"] }, { nodes: range(0, first).filter((k) => nodes[k][1] === 0), fix: ["uy"] }],
        loads: [{ boundary: { z: R }, p: P / 4 / topArea }],
        contacts: [{ slave: { elements: "ball", boundary: near }, master: { elements: "plane", boundary: { z: 0 } }, method: "dual" }],
        analysis: p.geometry === "Nonlinear" ? { type: "static", geometry: "nonlinear", increments: 2 } : { type: "static" },
    };
    return {
        model: model,
        view: { fields: ["Contact_Pressure", "Von_Mises"], animation: false },
        report: (r) => {
            const pair = r.contact.pairs[0], mm = (x) => Number((1000 * x).toFixed(3));
            // each node of the print: its distance to the centre, its pressure and its force (p by the area of its faces)
            const area = {};
            for (const f of faces) {
                const [c0, c1, c2, c3] = f.map((k) => nodes[k]);
                const s = Math.abs((c2[0] - c0[0]) * (c3[1] - c1[1]) - (c3[0] - c1[0]) * (c2[1] - c0[1])) / 2;
                for (const k of f) area[k] = (area[k] || 0) + s / 4;
            }
            const all = pair.points.map((c) => ({ r: Math.hypot(nodes[c.node][0], nodes[c.node][1]), p: c.pressure, f: c.pressure * area[c.node] })).sort((x, y) => x.r - y.r);
            const sum = all.reduce((s, c) => s + c.f, 0), second = all.reduce((s, c) => s + c.f * c.r * c.r, 0) / sum;
            const radius = Math.sqrt(2.5 * second), curve = Array.from({ length: 41 }, (_, i) => (i * a) / 40);
            return {
                rows: [
                    { q: "Radius of the print a", v: 1000 * radius, unit: "mm", target: 1000 * a, ref: "Hertz: ∛(3PR/(4E*))", tol: 0.03 },
                    { q: "Peak pressure p0", v: all[0].p / 1e6, unit: "MPa", target: p0 / 1e6, ref: "Hertz: 3P/(2πa²)", tol: 0.03 },
                    { q: "Contact force", v: (4 * Math.abs(pair.force[2])) / 1000, unit: "kN", target: p.P, ref: "P", tol: 1e-3 },
                    { q: "Nodes in contact (of a quarter)", v: pair.active },
                    { q: "a/R (Hertz takes it small)", v: a / R },
                ],
                data: { r: all.filter((c) => c.r < 1.3 * a).map((c) => mm(c.r)), p: all.filter((c) => c.r < 1.3 * a).map((c) => Number((c.p / 1e6).toFixed(4))),
                    rH: curve.map(mm), pH: curve.map((x) => Number(((p0 * Math.sqrt(Math.max(0, 1 - (x / a) ** 2))) / 1e6).toFixed(4))) },
            };
        },
    };
}
