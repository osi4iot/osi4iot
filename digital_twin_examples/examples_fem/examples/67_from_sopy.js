/*---
title: A model of sopy_fem
category: Tools
shows: "fem.FromSopy: the models of sopy_fem (the Python teaching code) read as they are"
benchmark: "the results of sopy_fem itself (testdata/sopy/structural_TRUSS02): N = F·√2, ux = 0.19142·F/10"
live: {F: load}
simulator:
  F: {label: Horizontal load F, units: N, min: 1, max: 50, default: 10, step: 1}
about: |
  `sopy_fem` is the small Python FEM code of the course. Its JSON models (`ProblemType`, `Mesh`, `Materials`,
  `Constraints`, `Loads`…) are read by `fem.FromSopy(json)`, which gives the compact model, and also by `fem.Solve`
  directly. Its nodes count from 1, ours from 0. The model JSON panel shows the compact model that results.

  **Benchmark.** The tests of go.fem compare every displacement and reaction with the results of running sopy_fem
  on its examples. This one, its truss of two bars: the diagonal carries F·√2, the vertical −F, and the loaded node
  moves 0.19142 m for F = 10 (E = 20000, A = 0.01).
---*/
// tools is go.fem; in the View tab, without the functions that make or check a model (prelude_view.js)
function example(p, tools) {
    const sopy = {
        ProblemType: "Structural_Mechanics", AnalysisType: "StaticAnalysis",
        Mesh: {
            ElemType: "TRUSS02",
            Nodes: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 0 }],
            Elements: [{ Connectivities: [1, 2], MaterialId: 1 }, { Connectivities: [2, 3], MaterialId: 1 }],
        },
        Materials: [{ Young: 20000, Density: 7800, Area: 0.01 }],
        Constraints: [{ Node: 1, Activation: [1, 1], Values: [0, 0] }, { Node: 3, Activation: [1, 1], Values: [0, 0] }],
        Loads: { Point_Loads: [{ Node: 2, Values: [p.F, 0] }] },
    };
    const model = tools.FromSopy(sopy);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Force in the diagonal", v: r.elements.N[0][0], unit: "N", target: p.F * Math.SQRT2, ref: "F·√2 (sopy_fem)", tol: 1e-9 },
                { q: "Force in the vertical", v: r.elements.N[1][0], unit: "N", target: -p.F, ref: "−F (sopy_fem)", tol: 1e-9 },
                { q: "ux of the loaded node", v: r.nodes.ux[1], unit: "m", target: (0.19142135623730955 * p.F) / 10, ref: "sopy_fem", tol: 1e-9 },
            ],
        }),
    };
}
