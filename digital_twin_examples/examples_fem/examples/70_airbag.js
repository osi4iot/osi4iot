/*---
title: "Airbag: two flat discs become a sphere"
category: Membranes and cables
shows: "rubber MEMBRANE3 (neo-Hookean) inflated to a volume, from a flat envelope without any air, with symmetry; the whole inflation animated"
benchmark: "at large stretches the rubber is as a soap film: a sphere, with p = 2·μt/R and N = μt"
simulator:
  R: {label: "Air inside, as the radius of its sphere", units: m, min: 0.5, max: 1.2, default: 0.9, step: 0.05}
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
  Two flat discs of rubber, 60 cm across, joined along their edge and without any air between them: the envelope is
  flat. Air is pumped in, slowly (quasi-static), until they are a sphere of 1.8 m.

  **Symmetry.** Only an eighth is modelled, a quarter of the upper disc: `ux = 0` on x = 0, `uy = 0` on y = 0 and
  `uz = 0` along the edge, the seam with the lower disc. `"mirror": ["x", "y", "z"]` draws the whole balloon.

  **The rubber** is a neo-Hookean solid, `"model": "neo-Hookean"`, which can stretch to several times its length
  (here 3 times at the seam and 6 at the poles: see `Membrane_Stretch`). Its stress tends to the same tension in
  every direction, μt per width (μ = E/3), as in a soap film. That is why it ends as a sphere, although the discs
  were flat: with less air (move the slider to 0.5 m) it is still a cushion, flatter at the seam.

  **Inflated to a volume.** The pressure of a rubber balloon rises to a largest value and then falls while it goes on
  growing (the first breath is the hardest): with the pressure given there would be no equilibrium past the top, so
  the chamber has `V` instead of `p`, and the pressure is a result. `"increments"` gives the steps of the curve and
  of the animation: play it with the bar of the 3D model.

  **A real airbag** is of nylon, which hardly stretches: it ends as a wrinkled cushion, not as a sphere (the Mylar
  balloon: thickness 0.6 times its diameter, volume 1.22·a³), because no flat sheet covers a sphere without
  stretching.

  **Benchmark**: a sphere of thin rubber very stretched, p = 2·μt/R and N = μt·(1 − 1/λ⁶) ≈ μt.
---*/
function example(p, fem) {
    const a = 0.3, n = 12; // m; rings of the mesh
    const E = p.E * 1e6, t = p.t / 1000, R = p.R;
    const nodes = [], elements = [], seam = [];
    const ring = (i) => (i * (i + 1)) / 2; // the first node of ring i, which has i + 1
    for (let i = 0; i <= n; i++) {
        for (let k = 0; k <= i; k++) {
            const th = i ? (Math.PI / 2) * (k / i) : 0, r = (a * i) / n;
            if (i === n) seam.push(nodes.length);
            nodes.push([k === i ? 0 : r * Math.cos(th), r * Math.sin(th), 0]);
            if (i === n) continue;
            const now = ring(i) + k, next = ring(i + 1) + k;
            elements.push([now, next, next + 1]);
            if (k < i) elements.push([now, next + 1, now + 1]);
        }
    }
    const V = (4 / 3) * Math.PI * R ** 3;
    const model = {
        problem: "structural", elemType: "MEMBRANE3",
        nodes: nodes, elements: elements,
        materials: { rubber: { model: "neo-Hookean", E: E } }, sections: { wall: { t: t } },
        supports: [{ nodes: { x: 0 }, fix: ["ux"] }, { nodes: { y: 0 }, fix: ["uy"] }, { nodes: seam, fix: ["uz"] }],
        chambers: [{ name: "airbag", elements: "all", V: V / 8 }], // the volume of the eighth
        analysis: { type: "membrane", increments: 18 },
    };
    return {
        model: model,
        view: { mirror: ["x", "y", "z"], animation: { frames: 19, loop: false }, geometry: false,
                fields: ["Membrane_N1", "Membrane_Stretch", "Disp_Magnitude"] },
        report: (r) => {
            const mut = (E / 3) * t, air = r.chambers[0];
            let off = 0;
            nodes.forEach((x, i) => { off = Math.max(off, Math.abs(Math.hypot(x[0] + r.nodes.ux[i], x[1] + r.nodes.uy[i], x[2] + r.nodes.uz[i]) / R - 1)); });
            const mean = r.membranes.N1.reduce((s, x, i) => s + (x + r.membranes.N2[i]) / 2, 0) / r.membranes.N1.length;
            const big = R >= 2.9 * a; // stretched enough to be as a film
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
                        film: radius.map((x) => (x > 0.25 ? round((2 * mut) / x, 4) : null)) },
            };
        },
    };
}
