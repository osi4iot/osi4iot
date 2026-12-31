/*---
title: 3D building frame with slabs
category: Beams and frames
shows: "fem.Frame (FRAME3D columns and beams, SHELL3D slabs), gravity, loads per area on the slabs, wind on the levels, fem.Check"
benchmark: "equilibrium: the reactions balance the weight, the live load and the wind"
live: {live: load, wind: load}
simulator:
  storeys: {label: Storeys, units: "-", min: 1, max: 3, default: 3, step: 1}
  lx: {label: Span along x, units: m, min: 4, max: 7, default: 6, step: 0.5}
  ly: {label: Span along y, units: m, min: 3, max: 6, default: 5, step: 0.5}
  live: {label: Live load on the slabs, units: kN/m², min: 0, max: 10, default: 3, step: 0.5}
  wind: {label: Wind at each level, units: kN, min: 0, max: 100, default: 30, step: 5}
  slab: {label: Slab thickness, units: cm, min: 12, max: 35, default: 20, step: 1}
about: |
  `fem.Frame({x, y, z, slabs})` makes a building: columns and beams of `FRAME3D` (one element per member), and a
  slab of `SHELL3D` on each storey that shares the nodes of its beams. It names the sets `base`, `level1`…, `columns`,
  `beams` and `slabs`. Its own weight is `gravity` on concrete C30/37 from the table. The live load is `qz` per m² on
  the slabs, and the wind is a force at each level.

  **Checks.** `fem.Check` compares the model with what was meant: its size, the number of bars and the total load.
  The reactions must balance the loads: the vertical one is the weight plus the live load, and the horizontal one is
  the wind.

  **Try:** `Shell_Mx'` on the slabs, `Bending_Moment_Z` on the frames, `Disp_X` for the sway under the wind.
---*/
// tools is go.fem; in the View tab, without the functions that make or check a model (prelude_view.js)
function example(p, tools) {
    const ns = p.storeys, t = p.slab / 100;
    const mesh = tools.Frame({ x: [p.lx], y: [p.ly], z: Array(ns).fill(3.2), slabs: { t: t, cell: 3 } });
    const loads = loose([{ gravity: [0, 0, -9.81] }, { elements: "slabs", qz: -p.live * 1e3 }]);
    for (let s = 1; s <= ns; s++) loads.push({ nodes: "level" + s, fx: (p.wind * 1e3) / 4 });
    const model = {
        ...mesh,
        problem: "structural",
        materials: { concrete: "C30/37" },
        sections: { ...(mesh.sections || {}), column: { shape: { rect: [0.4, 0.4] } }, beam: { shape: { rect: [0.3, 0.5] } } },
        properties: [...(mesh.properties || []), { elements: "columns", section: "column" }, { elements: "beams", section: "beam" }],
        supports: [{ nodes: "base", fix: "fixed" }],
        loads: loads,
    };
    return {
        model: model,
        view: { diagrams: ["N", "My", "Mz"], fields: ["Axial_Force", "Bending_Moment_Y", "Bending_Moment_Z", "Shell_Mx'", "Shell_My'"] },
        report: (r) => {
            const area = p.lx * p.ly;
            const live = p.live * 1e3 * area * ns;
            const check = tools.Check(model, { size: [p.lx, p.ly, ns * 3.2], bars: 4 * ns + 4 * ns });
            return {
                rows: [
                    { q: "Vertical reaction", v: r.summary.reactions.fz / 1000, unit: "kN", target: -r.summary.applied.fz / 1000, ref: "Σ loads (weight + live)", tol: 1e-6 },
                    { q: "… of which live load", v: live / 1000, unit: "kN", ref: "q·area·storeys" },
                    { q: "Horizontal reaction", v: -r.summary.reactions.fx / 1000, unit: "kN", target: (p.wind * ns), ref: "Σ wind", tol: 1e-6 },
                    { q: "Sway at the top", v: Math.max(...r.nodes.ux) * 1000, unit: "mm", ref: "h/500 = " + ((ns * 3.2) / 0.5).toFixed(1) + " mm" },
                    { q: "Elements", v: model.elements.length },
                ],
                text: check.length ? "**fem.Check:** " + check.map((c) => c.message).join("; ") : "**fem.Check:** the model is the structure expected.",
            };
        },
    };
}
