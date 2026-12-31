/*---
title: "Centrifugal stresses in a spinning disc (body of revolution)"
category: 2D continuum
shows: "planeType axisymmetric, the centrifugal load spin, hoop stresses, the section drawn turned around its axis (revolve)"
benchmark: "σθ(a) = ρω²/4·((3 + ν)·b² + (1 − ν)·a²) at the edge of the hole (Timoshenko)"
live: {rpm: speed}
simulator:
  rpm: {label: Speed, units: rpm, min: 500, max: 8000, default: 3000, step: 100}
  a: {label: Radius of the hole a, units: m, min: 0.02, max: 0.2, default: 0.1, step: 0.01}
  b: {label: Outer radius b, units: m, min: 0.3, max: 0.6, default: 0.4, step: 0.01}
  turn: {label: Draw it turned, options: ["270°", "360°", "180°"]}
charts:
  - title: Stresses along the radius
    x: x
    xLabel: r (m)
    yLabel: MPa
    series:
      - {y: hoop, name: σθ (hoop)}
      - {y: radial, name: σr (radial)}
      - {y: exact, name: σθ exact, style: scatter}
about: |
  **What it does.** A steel disc 20 mm thick with a hole, as a flywheel or a grinding wheel, turns at a constant speed
  (the red arrow over it). The centrifugal force pulls every part outwards: the disc grows a few hundredths of a
  millimetre and is stretched, most of all at the edge of the hole, where it would burst. The example finds that stress.
  The 3D model turns too, but slowly, once every few seconds: at its real speed nothing would be seen. **Rotation**, in
  the settings of the 3D model (**FEM**), stops it.

  **To see it**, in the settings of the 3D model (**FEM**): the result `Stress_Sz` (the hoop stress), and **Deformation**
  with a log scale of 3 (×1000), since at its true size the growth is too small to be seen. **Animation** plays it from
  rest. Then raise the speed.

  **The model.** `"planeType": "axisymmetric"` models only its section: x is the radius and y the axis. A mesh of a few
  elements takes the place of a solid, and the forces are those of the whole turn. `{"spin": ω}` in `loads` is the
  centrifugal force ρ·ω²·r.

  The circles stretch as they move out, which gives the **hoop** stress σθ (`szz` in the results, `Stress_Sz` in the 3D
  model). It is largest at the edge of the hole: twice, with a small hole, that of a disc without it.

  **Benchmark** (Timoshenko & Goodier, plane stress): σθ(a) and the radial displacement of the rim. The speed acts
  squared: at twice the speed, four times the stress.

  The 3D model draws the section turned around the axis (`revolve` in the options of the view).
---*/
function example(p, fem) {
    const E = 2.1e11, nu = 0.3, rho = 7850, h = 0.02, a = p.a, b = p.b, w = (p.rpm * 2 * Math.PI) / 60, k = rho * w * w;
    const model = {
        ...fem.Rect({ lx: b - a, ly: h, nx: 16, ny: 2, origin: [a, 0], elemType: "QU08" }),
        problem: "structural", planeType: "axisymmetric",
        materials: { steel: { E: E, nu: nu, rho: rho } },
        supports: [{ nodes: { near: [a, 0] }, fix: ["uy"] }],
        loads: [{ spin: w }],
    };
    const hoop = (r) => ((3 + nu) / 8) * k * (a * a + b * b + (a * a * b * b) / (r * r) - ((1 + 3 * nu) / (3 + nu)) * r * r);
    return {
        model: model,
        view: { revolve: parseInt(p.turn, 10) },
        report: (r) => {
            const mid = model.nodes.map((n, i) => [n[0], i]).filter(([, i]) => Math.abs(model.nodes[i][1] - h / 2) < 1e-9).sort((x, y) => x[0] - y[0]);
            const rim = mid[mid.length - 1][1];
            return {
                rows: [
                    { q: "Hoop stress at the hole", v: r.nodes.szz[mid[0][1]] / 1e6, unit: "MPa", target: hoop(a) / 1e6, ref: "ρω²/4·((3 + ν)b² + (1 − ν)a²)", tol: 0.01 },
                    { q: "The rim moves out", v: r.nodes.ux[rim] * 1000, unit: "mm", target: ((hoop(b) * b) / E) * 1000, ref: "σθ(b)·b/E", tol: 0.005 },
                    { q: "Speed of the rim", v: w * b, unit: "m/s" },
                    { q: "Largest von Mises", v: r.summary.max.vonMises.value / 1e6, unit: "MPa" },
                ],
                data: { x: mid.map((m) => m[0]), hoop: mid.map((m) => r.nodes.szz[m[1]] / 1e6), radial: mid.map((m) => r.nodes.sxx[m[1]] / 1e6), exact: mid.map((m) => hoop(m[0]) / 1e6) },
            };
        },
    };
}
