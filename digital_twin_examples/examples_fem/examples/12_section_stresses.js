/*---
title: Stresses in cross sections
category: Beams and frames
shows: "fem.SectionStresses: normal, shear and von Mises stresses inside sections of the bars, saved as FEM models of their own"
benchmark: "σ = N/A + M·(h/2)/I at the bottom of the beam"
simulator:
  q: {label: Load on the beam q, units: kN/m, min: 0, max: 60, default: 20, step: 2}
  H: {label: Lateral load H, units: kN, min: 0, max: 60, default: 15, step: 1}
  h: {label: Depth of the beam, units: m, min: 0.3, max: 0.9, default: 0.5, step: 0.05}
about: |
  A portal of rectangular concrete sections. `fem.SectionStresses(model, [{element, at, name}], {name, scale})`
  draws the stresses inside cross sections: the base of the left column (**A**) and the middle of the beam (**B**).
  It shows the normal stress σ = N/A − Mz·y/Iz + My·z/Iy, the shear stress and von Mises. The sections are saved in
  the slide as FEM models of their own (`cuts--A`, `cuts--B`), each with its legend. Choose `Normal_Stress` in each
  of them.

  **Benchmark.** At the bottom of the beam, in the middle, σ = N/A + M·(h/2)/I with the forces of the frame.

  The sections are drawn with the default values. The frame and the table follow the simulator.
---*/
function portal(p) {
    return {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [0, 3], [5, 3], [5, 0]], elements: [[0, 1], [1, 2], [2, 3]],
        materials: { concrete: { E: 3e10, nu: 0.2 } },
        sections: { column: { shape: { rect: [0.3, 0.4] } }, beam: { shape: { rect: [0.3, p.h] } } },
        properties: [{ elements: [0, 2], section: "column" }, { elements: 1, section: "beam" }],
        supports: [{ nodes: { y: 0 }, fix: "fixed" }],
        loads: [{ elements: 1, qy: -p.q * 1e3 }, { nodes: 1, fx: p.H * 1e3 }],
    };
}
function example(p, fem) {
    const model = portal(p);
    const cuts = [{ element: 0, at: 0, name: "A" }, { element: 1, at: 0.5, name: "B" }];
    return {
        model: model,
        view: { diagrams: ["Mz", "N"] },
        // the sections saved in the slide (build.py), each one a FEM model of its own: cuts--A, cuts--B
        extra: () => {
            const out = {};
            for (const part of fem.SectionStresses(model, cuts, { name: "cuts", scale: 2 }).parts) out["cuts--" + part.name] = part;
            return out;
        },
        report: () => {
            const s = fem.SectionStresses(model, cuts, { name: "cuts", scale: 2 }).sections;
            const B = s[1], A = 0.3 * p.h, I = (0.3 * p.h ** 3) / 12;
            return {
                rows: [
                    { q: "B: σ at the bottom", v: B.sigmaMax / 1e6, unit: "MPa", target: (B.N / A + (B.Mz * p.h) / 2 / I) / 1e6, ref: "N/A + M·(h/2)/I", tol: 1e-6 },
                    { q: "B: τ max", v: B.tauMax / 1e6, unit: "MPa", ref: "3V/(2A) = " + ((1.5 * Math.abs(B.Vy)) / A / 1e6).toFixed(3) },
                    { q: "A: σ min", v: s[0].sigmaMin / 1e6, unit: "MPa" },
                    { q: "A: σ max", v: s[0].sigmaMax / 1e6, unit: "MPa" },
                    { q: "A: von Mises max", v: s[0].vonMisesMax / 1e6, unit: "MPa" },
                ],
            };
        },
    };
}
