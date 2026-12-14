/*---
title: Hertz contact of a cylinder
category: Contact and ground
shows: "contact between surfaces (dual mortar, frictionless) with large displacements: no penetration for any load, a graded mesh"
benchmark: "Hertz: a = √(4PR/(πE*)), p0 = 2P/(πa)"
simulator:
  P: {label: Load per length P, units: MN/m, min: 1, max: 100, default: 8, step: 1}
  E: {label: Young's modulus of the cylinder, units: GPa, min: 0.5, max: 5, default: 1, step: 0.1}
about: |
  A long cylinder of radius 1 m pressed on a stiff block, in plane strain. A quarter of the cylinder is modelled
  (x = 0 is a plane of symmetry), meshed finer towards the contact point. The contact is a pair of `contacts`: the
  slave is the curved side of the cylinder near the block, the master the top of the block. With `"method": "dual"` the
  pressures are unknowns of the problem, not those of a penalty: the nodes in contact have no gap, whatever the load is.

  **Large loads.** The cylinder flattens on the block, and points of its side that were far from it come down to touch
  it. `"geometry": "nonlinear"` looks for the contact in the shape that the bodies have at each moment, so nothing goes
  through: raise the load to its maximum to see it. With geometry linear the gap would be only that of the shape given,
  and with a large load the cylinder would cross the block (go.fem warns of it in `warnings`).

  **Benchmark** (Hertz, 1882; Johnson, *Contact Mechanics*, §4.3): the half width of the contact
  a = √(4PR/(πE*)) and the peak pressure p0 = 2P/(πa), with 1/E* = (1 − ν₁²)/E₁ + (1 − ν₂²)/E₂.
  `Contact_Pressure` in the 3D model shows the half ellipse. Hertz holds while the contact is small against the radius,
  a ≪ R: with the largest loads the results part from it, and it is Hertz that is no longer right.
---*/
function example(p, fem) {
    const R = 1, E = p.E * 1e9, nu = 0.3, Eb = 1e12, n = 30, P = p.P * 1e6;
    const estar = 1 / ((1 - nu * nu) / E + (1 - nu * nu) / Eb);
    const nodes = [], elements = [];
    // the quarter disc x ≥ 0, y ≤ 0 by the elliptical map of the square, finer towards (0, −R)
    for (let j = 0; j <= n; j++) {
        const v = 1 - Math.pow(1 - j / n, 2);
        for (let i = 0; i <= n; i++) {
            const u = Math.pow(i / n, 2);
            nodes.push([R * u * Math.sqrt(1 - (v * v) / 2), -R * v * Math.sqrt(1 - (u * u) / 2)]);
        }
    }
    const at = (i, j) => j * (n + 1) + i;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) elements.push([at(i, j + 1), at(i + 1, j + 1), at(i + 1, j), at(i, j)]);
    const nDisc = elements.length, start = nodes.length;
    const block = fem.Rect({ lx: 0.9, ly: 0.3, nx: 60, ny: 8, origin: [0, -R - 0.3] });
    block.nodes.forEach((c) => nodes.push(c));
    block.elements.forEach((e) => elements.push(e.map((k) => k + start)));
    const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
    const model = {
        problem: "structural", elemType: "QU04", planeType: "planeStrain",
        nodes: nodes, elements: elements,
        materials: { disc: { E: E, nu: nu }, block: { E: Eb, nu: nu } }, sections: { s: { t: 1 } },
        elementSets: { disc: range(0, nDisc), block: range(nDisc, elements.length) },
        properties: [{ elements: "disc", material: "disc" }, { elements: "block", material: "block" }],
        supports: [{ nodes: { x: 0 }, fix: ["ux"] }, { nodes: { y: -R - 0.3 }, fix: ["uy"] }],
        loads: [{ boundary: { y: 0 }, p: P / 2 / R }],
        contacts: [{ slave: { elements: "disc", boundary: { box: [[0, -R], [0.8, -0.6]] } }, master: { elements: "block", boundary: { y: -R } }, method: "dual" }],
        analysis: { type: "static", geometry: "nonlinear" },
    };
    const a = Math.sqrt((4 * P * R) / (Math.PI * estar)), p0 = (2 * P) / (Math.PI * a);
    return {
        model: model,
        view: {},
        report: (r) => {
            const pair = r.contact.pairs[0];
            let pc = 0;
            for (const c of pair.points) if (nodes[c.node][0] === 0) pc = c.pressure;
            // the half width from the half ellipse p = p0·√(1 − x²/a²) through the nodes pressed between 20 % and 95 % of p0
            const est = pair.points.filter((c) => c.pressure > 0.2 * pc && c.pressure < 0.95 * pc).map((c) => (nodes[c.node][0] + r.nodes.ux[c.node]) / Math.sqrt(1 - (c.pressure / pc) ** 2));
            // how far under the top of the block the lowest point of the cylinder is
            const y = (k) => nodes[k][1] + r.nodes.uy[k], top = range(start, nodes.length).filter((k) => Math.abs(nodes[k][1] + R) < 1e-12);
            const x = (k) => nodes[k][0] + r.nodes.ux[k];
            let through = 0;
            for (let k = 0; k < start; k++) for (let j = 0; j + 1 < top.length; j++) {
                const a = top[j], b = top[j + 1];
                if (x(k) >= x(a) && x(k) <= x(b)) through = Math.max(through, y(a) + ((y(b) - y(a)) * (x(k) - x(a))) / (x(b) - x(a)) - y(k));
            }
            const small = a < 0.25 * R, off = (row) => (small ? row : { q: row.q, v: row.v, unit: row.unit, ref: "Hertz: " + row.target.toPrecision(4) + " (only for a ≪ R)" });
            const aFit = est.reduce((s, v) => s + v, 0) / est.length;
            return {
                rows: [
                    off({ q: "Peak pressure p0", v: pc / 1e6, unit: "MPa", target: p0 / 1e6, ref: "Hertz: 2P/(πa)", tol: 0.05 }),
                    off({ q: "Half width a (the ellipse through the pressures)", v: aFit, unit: "m", target: a, ref: "Hertz: √(4PR/(πE*))", tol: 0.05 }),
                    { q: "Contact force", v: pair.force[1] / 1e6, unit: "MN/m", target: P / 2 / 1e6, ref: "P/2 (a half)", tol: 1e-6 },
                    { q: "Penetration", v: through * 1000, unit: "mm", target: 0, ref: "none", tol: 0.01, abs: true },
                ],
            };
        },
    };
}
