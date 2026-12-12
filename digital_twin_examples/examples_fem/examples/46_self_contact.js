/*---
title: Self contact
category: Contact and ground
shows: "self contact: one surface (all the free sides of a body) that touches itself, with friction"
benchmark: "the load goes through to the ground: Σ fy = q·b; the nodes that slip have shear μ·p"
simulator:
  q: {label: Pressure on top, units: MPa, min: 0.2, max: 2, default: 1, step: 0.1}
  mu: {label: Friction μ, units: "-", min: 0.1, max: 0.5, default: 0.3, step: 0.05}
  slide: {label: Drag of the top, units: m, min: 0, max: 1, default: 1, step: 0.1}
about: |
  The two blocks of the previous slide, now as one body whose surface (all its free sides) may touch itself:
  `{"self": {"elements": "all"}, "friction": μ}`. Each side is slave and master in turn, each with half the weight.
  The body is not told which sides meet; with `geometry: "nonlinear"` the pairs are found again as they move.

  Self contact is for parts that fold or close onto themselves: a seal, a buckled tube, a snap fit.

  **Benchmark.** The pressure goes through the interface to the ground: Σ fy = q times the width of the top. The
  nodes that slip carry the shear μ·p.
---*/
function example(p, fem) {
    const q = p.q * 1e6, mu = p.mu;
    const lower = fem.Rect({ lx: 3, ly: 0.5, nx: 12, ny: 2 });
    const upper = fem.Rect({ lx: 1, ly: 0.5, nx: 3, ny: 2, origin: [0, 0.5] });
    const n0 = lower.nodes.length;
    const model = {
        problem: "structural", elemType: "QU04", planeType: "planeStress",
        nodes: [...lower.nodes, ...upper.nodes],
        elements: [...lower.elements, ...upper.elements.map((el) => el.map((k) => k + n0))],
        materials: { m: { E: 1e9, nu: 0.3 } }, sections: { s: { t: 1 } },
        supports: [{ nodes: { y: 0 }, fix: ["ux", "uy"] }, { nodes: { y: 1 }, fix: { ux: p.slide } }],
        loads: [{ boundary: { y: 1 }, p: q }],
        contacts: [{ self: { elements: "all" }, friction: mu }],
        analysis: { type: "static", geometry: "nonlinear", increments: 8 },
    };
    return {
        model: model,
        view: {},
        report: (r) => {
            const c = r.contact.pairs[0];
            let worst = 0, slips = 0;
            for (const pt of c.points) if (pt.slip && pt.pressure > 0) { slips++; worst = Math.max(worst, Math.abs(pt.shear - mu * pt.pressure) / (mu * pt.pressure)); }
            return {
                rows: [
                    { q: "Vertical reaction", v: r.summary.reactions.fy / 1000, unit: "kN/m", target: q / 1000, ref: "q·b", tol: 2e-3 },
                    { q: "Points slipping", v: slips },
                    { q: "Largest |shear − μp| / μp of those", v: worst, target: 0, ref: "Coulomb", tol: 1e-5, abs: true },
                ],
            };
        },
    };
}
