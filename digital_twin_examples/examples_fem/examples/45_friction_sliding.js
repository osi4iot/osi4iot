/*---
title: Sliding with friction
category: Contact and ground
shows: "contact with Coulomb friction by the penalty, large sliding (geometry nonlinear), stick and slip"
benchmark: "the friction force μ·N once it slides"
simulator:
  mu: {label: Friction coefficient μ, units: "-", min: 0, max: 0.8, default: 0.3, step: 0.05}
  q: {label: Pressure on top, units: MPa, min: 0.2, max: 3, default: 1, step: 0.1}
  move: {label: Drag, options: [1 m (large sliding), 1 cm (small sliding)]}
about: |
  A block pressed on a longer one and dragged along it by its top. The pair has `"friction": μ`, so it goes by a
  penalty: each slave node takes p = ε·⟨−g⟩, and the tangential traction by the return mapping (stick within μ·p,
  slip at it). The load steps (`increments`) follow the path. Dragged a whole metre, the block slides over a new part
  of the lower one: `geometry: "nonlinear"` finds the facets met again at each iteration (large sliding).

  **Benchmark** (Coulomb): once the block slides, the friction force is μ·N, with N the pressure times its area.
  `contact.pairs[0].points` tells which nodes slip.
---*/
function example(p, fem) {
    const q = p.q * 1e6, mu = p.mu, large = p.move !== "1 cm (small sliding)";
    const lower = fem.Rect({ lx: 3, ly: 0.5, nx: 12, ny: 2 });
    const upper = fem.Rect({ lx: 1, ly: 0.5, nx: 3, ny: 2, origin: [0, 0.5] });
    const n0 = lower.nodes.length, e0 = lower.elements.length;
    const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
    const contact = loose({ slave: { elements: "upper", boundary: { y: 0.5 } }, master: { elements: "lower", boundary: { y: 0.5 } } });
    if (mu > 0) contact.friction = mu;
    const model = loose({
        problem: "structural", elemType: "QU04", planeType: "planeStress",
        nodes: [...lower.nodes, ...upper.nodes],
        elements: [...lower.elements, ...upper.elements.map((el) => el.map((k) => k + n0))],
        elementSets: { lower: range(0, e0), upper: range(e0, e0 + upper.elements.length) },
        materials: { m: { E: 1e9, nu: 0.3 } }, sections: { s: { t: 1 } },
        supports: [{ nodes: { y: 0 }, fix: ["ux", "uy"] }, { nodes: { y: 1 }, fix: { ux: large ? 1 : 0.01 } }],
        loads: [{ boundary: { y: 1 }, p: q }],
        contacts: [contact],
        analysis: { type: "static", increments: large ? 10 : 4 },
    });
    if (large) model.analysis.geometry = "nonlinear";
    return {
        model: model,
        view: {},
        report: (r) => {
            const c = r.contact.pairs[0];
            return {
                rows: [
                    { q: "Friction force", v: -c.force[0] / 1000, unit: "kN/m", target: (mu * q) / 1000, ref: "μ·N", tol: 2e-3, abs: mu === 0 },
                    { q: "Normal force", v: c.force[1] / 1000, unit: "kN/m", target: q / 1000, ref: "N", tol: 2e-3 },
                    { q: "Nodes slipping", v: c.slipping },
                    { q: "Nodes in contact", v: c.active },
                ],
            };
        },
    };
}
