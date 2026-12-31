/*---
title: Rigid offsets
category: Beams and frames
shows: "offset of frame ends (rigid arms to the faces of the columns), releases at the end of an offset"
benchmark: "beam hinged at the faces: M = q·Lc²/8 over the clear span Lc"
live: {q: load}
simulator:
  L: {label: Span between axes L, units: m, min: 3, max: 10, default: 6, step: 0.5}
  c: {label: Column width c, units: m, min: 0.2, max: 1.2, default: 0.6, step: 0.05}
  q: {label: Load on the beam q, units: kN/m, min: 0, max: 60, default: 30, step: 2}
  joint: {label: Beam to column, options: [hinged at the faces, rigid]}
about: |
  A portal whose columns are wide: the beam starts at their faces, not at their axes. `"offset": {"start": [c/2, 0],
  "end": [−c/2, 0]}` joins each end of the beam to its node by a rigid, massless arm. Length, loads and stations are
  those of the clear span. A release at an end with an offset is at the end of the arm (the face of the column).

  **Benchmark.** Hinged at the faces, the beam is simply supported over its clear span Lc = L − c: M = q·Lc²/8. Its
  shear q·Lc/2 reaches each column with the moment V·c/2 of the arm.

  The diagrams go on over the arms, inside the columns: hinged, the moment grows from 0 at the face to V·c/2 at the
  axis of the column, which is the moment at the top of the column.
---*/
function example(p, fem) {
    const L = p.L, c = p.c, q = p.q * 1e3, H = 4, Lc = L - c;
    const props = loose([
        { elements: [0, 2], section: "column" },
        { elements: 1, section: "beam", offset: { start: [c / 2, 0], end: [-c / 2, 0] } },
    ]);
    if (p.joint !== "rigid") props[1].releases = { start: ["rz"], end: ["rz"] };
    const model = {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [0, H], [L, H], [L, 0]], elements: [[0, 1], [1, 2], [2, 3]],
        materials: { concrete: { E: 3e10, nu: 0.2 } },
        sections: { column: { shape: { rect: [0.3, c] } }, beam: { shape: { rect: [0.3, 0.6] } } },
        properties: props,
        supports: [{ nodes: [0, 3], fix: "fixed" }],
        loads: [{ elements: 1, qy: -q }],
    };
    return {
        model: model,
        view: { diagrams: ["Mz"] },
        report: (r) => {
            const rows = [
                { q: "Length of the beam", v: r.elements.x[1][r.elements.x[1].length - 1], unit: "m", target: Lc, ref: "L − c", tol: 1e-9 },
                { q: "Midspan moment", v: Math.max(...r.elements.Mz[1]) / 1000, unit: "kN·m", target: p.joint !== "rigid" ? (q * Lc * Lc) / 8 / 1000 : undefined, ref: p.joint !== "rigid" ? "q·Lc²/8" : "", tol: 1e-6 },
                { q: "Moment at the top of the column", v: Math.abs(r.elements.Mz[0][r.elements.Mz[0].length - 1]) / 1000, unit: "kN·m", ref: p.joint !== "rigid" ? "≈ V·c/2 (shared with the base)" : "" },
            ];
            return { rows: rows };
        },
    };
}
