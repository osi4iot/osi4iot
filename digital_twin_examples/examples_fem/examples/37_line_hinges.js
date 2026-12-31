/*---
title: Line hinges in slabs
category: Shells and plates
shows: "lineHinges: shells turning freely (or through k per metre) about a line"
benchmark: "hinged strip: clamp moment q·a²·b; Σ reactions q·2a·b"
live: {q: load}
simulator:
  a: {label: Distance to the hinge a, units: m, min: 1, max: 4, default: 2, step: 0.25}
  q: {label: Load q, units: kPa, min: 1, max: 30, default: 10, step: 1}
  logk: {label: "Stiffness of the line log10(k)", units: "N·m/rad/m", min: 3, max: 9, default: 3, step: 0.25}
  kind: {label: Line, options: [hinge, semi-rigid]}
about: |
  A slab strip clamped at x = 0 and on a line support at x = 2a, with a line hinge across it at x = a:
  `"lineHinges": [{"nodes": {"x": a}}]`. The shells on each side of the line turn freely about it; with `k` they
  are joined by a rotational stiffness per metre of line. `hinges` gives the rotation of each node of the line.

  **Benchmark.** Hinged, the strip is statically determinate: the hinge passes the shear q·a/2 per metre to the
  cantilever part, whose clamp takes M = q·a² per metre (q·a²·b in all). A stiff line joins the two parts back into
  a propped cantilever.
---*/
function example(p, fem) {
    const a = p.a, b = 1, q = p.q * 1e3, k = Math.pow(10, p.logk);
    const line = loose({ nodes: { x: a } });
    if (p.kind === "semi-rigid") line.k = k;
    const model = {
        ...fem.Rect({ lx: 2 * a, ly: b, nx: 8, ny: 2, elemType: "SHELL3D" }),
        problem: "structural",
        materials: { concrete: { E: 3e10, nu: 0 } }, sections: { slab: { t: 0.2 } },
        lineHinges: [line],
        supports: [{ nodes: "left", fix: "fixed" }, { nodes: "right", fix: ["uz"] }, { nodes: "all", fix: ["ux", "uy", "rz"] }],
        loads: [{ elements: "all", qz: -q }],
    };
    const sum = (o) => {
        let total = 0;
        for (const v of Object.values(o || {})) total += Number(v);
        return total;
    };
    return {
        model: model,
        view: {},
        report: (r) => ({
            rows: [
                { q: "Vertical reactions", v: sum(r.reactions.fz) / 1000, unit: "kN", target: (q * 2 * a * b) / 1000, ref: "q·2a·b", tol: 1e-6 },
                { q: "Clamp moment", v: Math.abs(sum(r.reactions.my)) / 1000, unit: "kN·m", target: p.kind === "hinge" ? (q * a * a * b) / 1000 : undefined, ref: p.kind === "hinge" ? "q·a²·b" : "", tol: 1e-6 },
                { q: "Rotation across the hinge", v: r.hinges.length ? Math.abs(r.hinges[0].rotation.rx) * 1000 : 0, unit: "mrad" },
            ],
        }),
    };
}
