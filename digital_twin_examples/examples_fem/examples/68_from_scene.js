/*---
title: A structure from a 3D scene
category: Tools
shows: "fem.FromScene: bars, plates and rigid blocks idealised from the objects of a Blender scene, their materials by name"
benchmark: "Σ reactions = the weight of steel and granite + the load on the top"
scene: scene_table.glb
live: {q: load}
simulator:
  q: {label: Load on the top, units: kN/m², min: 0, max: 10, default: 2, step: 0.5}
  legs: {label: Feet, options: [fixed, pinned]}
  shell: {label: Mesh size of plates, units: cm, min: 8, max: 30, default: 15, step: 1}
about: |
  The scene of this slide was made in Blender: a steel top on four legs, a rail under it, a granite block on it and a
  wooden box marked `fem_role = ignore`. `fem.FromScene({slide})` reads it and decides what each object is: slender
  ones become bars (FRAME3D) with the section of their shape, flat ones plates (SHELL3D) at their mid-plane, compact
  ones rigid blocks; the bars reach the mid-plane of the plates they touch. The materials come from the names of the
  scene's materials (S275, granite…). It gives the model and a report of each object, and the example adds the
  supports, the weight and the load.

  The chat does the same with `fem_solver__from_scene`: *"calculate the structure of this scene"*.

  **Benchmark.** The vertical reactions add up to the weight (steel 1.6 × 0.9 × 0.03 top, four legs 50 × 50 mm
  0.765 m long, a rail 40 × 60 mm 1.5 m long, a granite block 0.25 × 0.25 × 0.1 m) plus the load on the top.
---*/
// tools is go.fem; in the View tab, without the functions that make or check a model (prelude_view.js)
function example(p, tools) {
    const sc = tools.FromScene({ slide: SLIDE }, { shellSize: p.shell / 100 });
    const model = sc.model;
    model.supports = [{ nodes: "base", fix: p.legs }];
    const shells = Object.keys(model.elementSets).filter((k) => k === "Top");
    const loads = loose([{ gravity: [0, 0, -9.81] }]); // made whole before it goes into the model (a Go object)
    if (p.q > 0) loads.push({ elements: shells[0], qz: -p.q * 1e3 });
    model.loads = loads;
    const weight = 9.81 * (7850 * (1.6 * 0.9 * 0.03 + 4 * 0.05 * 0.05 * 0.765 + 1.5 * 0.04 * 0.06) + 2700 * 0.25 * 0.25 * 0.1);
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Vertical reactions", v: r.summary.reactions.fz, unit: "N", target: weight + p.q * 1e3 * 1.6 * 0.9, ref: "weight + q·area", tol: 0.03 },
                { q: "Objects", v: sc.report.objects.map((o) => o.name + ": " + o.role).join(", ") },
                { q: "Largest deflection of the top", v: -Math.min(...r.nodes.uz) * 1000, unit: "mm" },
            ],
        }),
    };
}
