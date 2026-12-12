/*---
title: Hertz contact of a cylinder
category: Contact and ground
shows: "contact between surfaces (dual mortar, frictionless), the primal–dual active set, a graded mesh"
benchmark: "Hertz: a = √(4PR/(πE*)), p0 = 2P/(πa)"
simulator:
  P: {label: Load per length P, units: MN/m, min: 1, max: 20, default: 8, step: 0.5}
  E: {label: Young's modulus of the cylinder, units: GPa, min: 0.5, max: 5, default: 1, step: 0.1}
about: |
  A long cylinder of radius 1 m pressed on a stiff block, in plane strain. A quarter of the cylinder is modelled
  (x = 0 is a plane of symmetry), meshed finer towards the contact point. The contact is a pair of `contacts`: the
  slave is the curved side of the cylinder near the block, the master the top of the block. Without friction it is
  the exact dual mortar method: the nodes in contact are found by the active set and take the gap of the master
  exactly, without a penalty.

  **Benchmark** (Hertz, 1882; Johnson, *Contact Mechanics*, §4.3): the half width of the contact
  a = √(4PR/(πE*)) and the peak pressure p0 = 2P/(πa), with 1/E* = (1 − ν₁²)/E₁ + (1 − ν₂²)/E₂.
  `Contact_Pressure` in the 3D model shows the half ellipse.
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
    const block = fem.Rect({ lx: 0.6, ly: 0.3, nx: 48, ny: 12, origin: [0, -R - 0.3] });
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
        contacts: [{ slave: { elements: "disc", boundary: { box: [[0, -R], [0.3, -0.9]] } }, master: { elements: "block", boundary: { y: -R } } }],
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
            const est = pair.points.filter((c) => c.pressure > 0.2 * pc && c.pressure < 0.95 * pc).map((c) => nodes[c.node][0] / Math.sqrt(1 - (c.pressure / pc) ** 2));
            const aFit = est.reduce((s, v) => s + v, 0) / est.length;
            return {
                rows: [
                    { q: "Peak pressure p0", v: pc / 1e6, unit: "MPa", target: p0 / 1e6, ref: "Hertz: 2P/(πa)", tol: 0.03 },
                    { q: "Half width a (the ellipse through the pressures)", v: aFit, unit: "m", target: a, ref: "Hertz: √(4PR/(πE*))", tol: 0.03 },
                    { q: "Contact force", v: pair.force[1] / 1e6, unit: "MN/m", target: P / 2 / 1e6, ref: "P/2 (a half)", tol: 1e-6 },
                    { q: "Solutions of the active set", v: r.unilateral.iterations },
                ],
            };
        },
    };
}
