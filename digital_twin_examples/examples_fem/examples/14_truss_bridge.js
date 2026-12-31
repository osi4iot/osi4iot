/*---
title: Pratt truss bridge
category: Trusses and bars
shows: "fem.Truss (joints and bars), TRUSS2D, axial forces"
benchmark: "method of sections: top chord at midspan −M/h, end diagonal −R/sin θ"
live: {P: load}
simulator:
  n: {label: Panels (even), units: "-", min: 4, max: 16, default: 8, step: 2}
  L: {label: Span L, units: m, min: 10, max: 60, default: 30, step: 1}
  h: {label: Depth h, units: m, min: 1, max: 8, default: 4, step: 0.25}
  P: {label: Load at each bottom joint P, units: kN, min: 0, max: 200, default: 50, step: 5}
about: |
  `fem.Truss({nodes, bars})` makes the mesh from the joints and the bars. In a Pratt truss the verticals are in
  compression and the diagonals, sloping down towards the middle, in tension. The bars are steel tubes of TRUSS2D:
  pinned joints and axial forces only (`elements.N`, `Axial_Force` in the 3D model).

  **Benchmark** (Ritter's method of sections). A cut through the middle panel: the top chord carries −M/h, with M
  the moment of a simply supported beam at the joint below it. The end diagonal carries the reaction R:
  N = −R/sin θ.

  **Try:** deeper trusses have smaller chord forces. `Disp_Y` shows the deflection.
---*/
function example(p, fem) {
    const n = Math.max(4, 2 * Math.round(p.n / 2)), L = p.L, h = p.h, P = p.P * 1e3, a = L / n;
    const joints = [], bars = [];
    for (let i = 0; i <= n; i++) joints.push([i * a, 0]); // bottom 0..n
    for (let i = 1; i < n; i++) joints.push([i * a, h]); // top: node n + i
    const top = (i) => n + i;
    for (let i = 0; i < n; i++) bars.push([i, i + 1]);
    for (let i = 1; i < n - 1; i++) bars.push([top(i), top(i + 1)]);
    for (let i = 1; i < n; i++) bars.push([i, top(i)]);
    bars.push([0, top(1)], [n, top(n - 1)]);
    for (let i = 1; i < n / 2; i++) bars.push([top(i), i + 1]);
    for (let i = n / 2 + 1; i < n; i++) bars.push([top(i), i - 1]);
    const bottom = [];
    for (let i = 1; i < n; i++) bottom.push(i);
    const model = {
        ...fem.Truss({ nodes: joints, bars: bars, elemType: "TRUSS2D" }),
        problem: "structural",
        materials: { steel: { E: 210e9 } },
        sections: { tube: { shape: { tube: [0.2, 0.01] } } },
        supports: [{ nodes: 0, fix: "pinned" }, { nodes: n, fix: "rollerX" }],
        loads: [{ nodes: bottom, fy: -P }],
    };
    const R = ((n - 1) * P) / 2;
    let M = (R * L) / 2;
    for (let i = 1; i < n / 2; i++) M -= P * (L / 2 - i * a);
    const sin = h / Math.hypot(h, a);
    const chordMid = n - 1 + (n / 2 - 1); // the top chord from top(n/2 - 1) to top(n/2)
    return {
        model: model,
        view: {},
        report: (r) => {
            const N = r.elements.N.map((e) => e[0]);
            const endDiag = N[n + (n - 2) + (n - 1)];
            return {
                rows: [
                    { q: "Top chord at midspan", v: N[chordMid] / 1000, unit: "kN", target: -M / h / 1000, ref: "−M/h (Ritter)", tol: 1e-6 },
                    { q: "End diagonal", v: endDiag / 1000, unit: "kN", target: -R / sin / 1000, ref: "−R/sin θ", tol: 1e-6 },
                    { q: "Largest tension", v: Math.max(...N) / 1000, unit: "kN" },
                    { q: "Midspan deflection", v: -r.nodes.uy[n / 2] * 1000, unit: "mm", ref: "L/600 = " + ((L / 600) * 1000).toFixed(0) + " mm" },
                ],
            };
        },
    };
}
