/*---
title: A cube inflated into a sphere
category: Membranes and cables
shows: "a closed cube of rubber MEMBRANE3 (neo-Hookean) inflated to a volume: edges and corners disappear; symmetry, animation"
benchmark: "at large stretches the rubber is as a soap film: a sphere, with p = 2·μt/R and N = μt"
simulator:
  R: {label: "Air inside, as the radius of its sphere", units: m, min: 0.9, max: 2, default: 1.75, step: 0.05}
  E: {label: Modulus of the rubber E, units: MPa, min: 0.5, max: 3, default: 1, step: 0.1}
  t: {label: Thickness as cut t, units: mm, min: 0.5, max: 2, default: 1, step: 0.1}
charts:
  - title: Pressure during the inflation
    x: r
    xLabel: Radius of a sphere of that volume (m)
    yLabel: Pressure (Pa)
    series:
      - {y: p, name: go.fem}
      - {y: film, name: "Soap film: 2·μt/R"}
about: |
  A cube of rubber of 1 m, closed, with air pumped inside until it has the volume of a sphere of 3.5 m. Its faces
  bulge, its edges open and its corners, which were the points furthest from the centre, are the last to be lost: the
  cube ends as a sphere.

  **Why a sphere.** The rubber is neo-Hookean, `"model": "neo-Hookean"`. When it is stretched to several times its
  length its tension is the same at every point and in every direction, μt per width (μ = E/3), whatever the cube was
  like, and a wall with the same tension everywhere can only balance a pressure with the same curvature everywhere:
  the sphere, as a soap bubble. Try less air: at 0.9 m the corners are still 7 % out.

  **Symmetry.** An eighth of the cube is modelled, with three quarters of faces meeting at a corner, held across the
  planes x = 0, y = 0 and z = 0. `"mirror": ["x", "y", "z"]` draws the whole cube.

  **Inflated to a volume** (`V` in the chamber instead of `p`), as the pressure of a balloon falls once it is past a
  certain size; `"increments"` gives the steps of the curve and of the animation. Play it with the bar of the 3D
  model, and choose `Membrane_Stretch` to see where the rubber works most: the middle of the faces, while the corners
  stretch least.

  **Benchmark**: a sphere of thin rubber very stretched, p = 2·μt/R and N = μt·(1 − 1/λ⁶) ≈ μt.
---*/
function example(p, fem) {
    const a = 0.5, n = 8; // half the side (m); divisions of it
    const E = p.E * 1e6, t = p.t / 1000, R = p.R;
    const nodes = [], elements = [], id = {};
    const at = (x, y, z) => {
        const key = x + "," + y + "," + z;
        if (!(key in id)) { id[key] = nodes.length; nodes.push([(a * x) / n, (a * y) / n, (a * z) / n]); }
        return id[key];
    };
    for (const f of [(u, v) => at(u, v, n), (u, v) => at(n, u, v), (u, v) => at(v, n, u)]) { // z = a, x = a, y = a
        for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
                const A = f(i, j), B = f(i + 1, j), C = f(i + 1, j + 1), D = f(i, j + 1);
                if ((i + j) % 2) elements.push([A, B, C], [A, C, D]);
                else elements.push([A, B, D], [B, C, D]);
            }
        }
    }
    const V = (4 / 3) * Math.PI * R ** 3;
    const model = {
        problem: "structural", elemType: "MEMBRANE3",
        nodes: nodes, elements: elements,
        materials: { rubber: { model: "neo-Hookean", E: E } }, sections: { wall: { t: t } },
        supports: [{ nodes: { x: 0 }, fix: ["ux"] }, { nodes: { y: 0 }, fix: ["uy"] }, { nodes: { z: 0 }, fix: ["uz"] }],
        chambers: [{ name: "cube", elements: "all", V: V / 8 }], // the volume of the eighth
        analysis: { type: "membrane", increments: 10 },
    };
    return {
        model: model,
        view: { mirror: ["x", "y", "z"], animation: { frames: 11, loop: false }, geometry: false,
                fields: ["Membrane_N1", "Membrane_Stretch", "Disp_Magnitude"] },
        report: (r) => {
            const mut = (E / 3) * t, air = r.chambers[0];
            let off = 0;
            nodes.forEach((x, i) => { off = Math.max(off, Math.abs(Math.hypot(x[0] + r.nodes.ux[i], x[1] + r.nodes.uy[i], x[2] + r.nodes.uz[i]) / R - 1)); });
            const mean = r.membranes.N1.reduce((s, x, i) => s + (x + r.membranes.N2[i]) / 2, 0) / r.membranes.N1.length;
            const big = R >= 1.5; // stretched enough to be as a film
            const round = (x, k) => Number(x.toPrecision(k));
            const radius = air.path.V.map((v) => Math.cbrt((3 * 8 * v) / (4 * Math.PI)));
            return {
                rows: [
                    { q: "Furthest point from the sphere", v: 100 * off, unit: "% of R", target: big ? 0 : undefined, ref: big ? "a sphere" : "", abs: true, tol: 2 },
                    { q: "Pressure", v: air.p, unit: "Pa", target: big ? (2 * mut) / R : undefined, ref: big ? "2·μt/R" : "" },
                    { q: "Tension of the rubber (mean of N1 and N2)", v: mean, unit: "N/m", target: big ? mut : undefined, ref: big ? "μt" : "" },
                    { q: "Largest pressure on the way", v: Math.max(...air.path.p), unit: "Pa" },
                    { q: "Largest stretch", v: Math.max(...r.membranes.stretch), unit: "× its length" },
                    { q: "Volume of air", v: 8 * air.V, unit: "m³" },
                ],
                data: { r: radius.map((x) => round(x, 4)), p: air.path.p.map((x) => round(x, 4)),
                        film: radius.map((x) => round((2 * mut) / x, 4)) },
            };
        },
    };
}
