/*---
title: Hinges and semi-rigid connections
category: Beams and frames
shows: "releases of frame ends: hinges and rotational springs ({rz: k}), the hinges result"
benchmark: "end moment qL²/12 / (1 + 2EI/(kL))"
live: {q: load}
simulator:
  L: {label: Span L, units: m, min: 3, max: 12, default: 6, step: 0.5}
  q: {label: Load q, units: kN/m, min: 0, max: 50, default: 20, step: 1}
  logk: {label: "Connection stiffness log10(k)", units: "N·m/rad", min: 5, max: 10, default: 7.5, step: 0.1}
  kind: {label: Ends, options: [semi-rigid, hinged, rigid]}
charts:
  - title: Bending moment
    x: x
    xLabel: x (m)
    yLabel: kN·m
    series:
      - {y: M, name: Mz (kN·m), style: area}
about: |
  A beam clamped at both ends through its connections: `"releases": {"start": {"rz": k}, "end": {"rz": k}}`. A
  release with a number is a rotational spring of k N·m/rad, and a list (`["rz"]`) is a hinge. The end turns
  relative to its node, and `hinges` gives that rotation and the moment of each spring.

  **Benchmark.** The end moment falls from qL²/12 (rigid) towards 0 (hinged) as 1/(1 + 2EI/(kL)), and the midspan
  moment rises to qL²/8. In the 3D model a ring marks each released end, labelled with its stiffness.
---*/
function example(p, fem) {
    const L = p.L, q = p.q * 1e3, k = Math.pow(10, p.logk), E = 210e9, I = 8356e-8, EI = E * I;
    const props = [];
    if (p.kind === "semi-rigid") props.push({ elements: 0, releases: { start: { rz: k }, end: { rz: k } } });
    if (p.kind === "hinged") props.push({ elements: 0, releases: { start: ["rz"], end: ["rz"] } });
    const model = {
        ...fem.Beam({ L: L, n: 1 }),
        problem: "structural",
        materials: { steel: { E: E } },
        sections: { IPE300: { A: 53.8e-4, Iz: I } },
        properties: props.length ? props : undefined,
        supports: [{ nodes: "start", fix: "fixed" }, { nodes: "end", fix: "fixed" }],
        loads: [{ elements: 0, qy: -q }],
    };
    if (!props.length) delete model.properties;
    const target = p.kind === "rigid" ? (q * L * L) / 12 : p.kind === "hinged" ? 0 : (q * L * L) / 12 / (1 + (2 * EI) / (k * L));
    return {
        model: model,
        view: { diagrams: ["Mz"] },
        report: (r) => {
            const Mend = Math.abs(r.reactions.mz["0"]);
            const rows = loose([
                { q: "End moment", v: Mend / 1000, unit: "kN·m", target: target / 1000, ref: p.kind === "semi-rigid" ? "qL²/12 / (1 + 2EI/kL)" : p.kind === "rigid" ? "qL²/12" : "hinge", tol: 1e-6 },
                { q: "Midspan moment", v: Math.max(...r.elements.Mz[0]) / 1000, unit: "kN·m", target: ((q * L * L) / 8 - target) / 1000, ref: "qL²/8 − M_end", tol: 1e-6 },
            ]);
            if (r.hinges && r.hinges.length) rows.push({ q: "Rotation of the left connection", v: r.hinges[0].rotation.rz * 1000, unit: "mrad", ref: "hinges[0].rotation" });
            return { rows: rows, data: { x: r.elements.x[0], M: r.elements.Mz[0].map((m) => m / 1000) } };
        },
    };
}
