/*---
title: Contact between meshes that do not match
category: Contact and ground
shows: "contacts with slave and master on boundaries of element sets, non-matching meshes, the patch test of the dual mortar"
benchmark: "the contact patch test: a uniform pressure goes through uniform"
simulator:
  p: {label: Pressure p, units: MPa, min: 0.1, max: 10, default: 1, step: 0.1}
  nl: {label: Elements of the lower block, units: "-", min: 1, max: 12, default: 4, step: 1}
  nu_: {label: Elements of the upper block, units: "-", min: 1, max: 12, default: 3, step: 1}
  type: {label: Elements, options: [QU04, QU08]}
about: |
  Two blocks one on the other, meshed independently, so that their nodes do not meet. The contact pair names each
  surface by its body and its boundary: `{"slave": {"elements": "upper", "boundary": {"y": 0.5}}, "master":
  {"elements": "lower", "boundary": {"y": 0.5}}}`. The dual mortar method passes the pressure through the interface
  as it is, whatever the meshes.

  **Benchmark** (the contact patch test, Taylor & Papadopoulos 1991; Popp et al. 2010): under a uniform pressure every
  slave node has the same pressure p, exactly. Try any two numbers of elements, linear or quadratic.
---*/
function example(p, fem) {
    const P = p.p * 1e6, t = p.type;
    const lower = fem.Rect({ lx: 1, ly: 0.5, nx: Math.round(p.nl), ny: 2, elemType: t });
    const upper = fem.Rect({ lx: 1, ly: 0.5, nx: Math.round(p.nu_), ny: 2, elemType: t, origin: [0, 0.5] });
    const n0 = lower.nodes.length, e0 = lower.elements.length;
    const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
    const model = {
        problem: "structural", elemType: t,
        nodes: [...lower.nodes, ...upper.nodes],
        elements: [...lower.elements, ...upper.elements.map((el) => el.map((k) => k + n0))],
        elementSets: { lower: range(0, e0), upper: range(e0, e0 + upper.elements.length) },
        materials: { m: { E: 1e9, nu: 0.3 } }, sections: { s: { t: 1 } },
        supports: [{ nodes: { y: 0 }, fix: ["uy"] }, { nodes: 0, fix: ["ux"] }, { nodes: { near: [0, 1] }, fix: ["ux"] }],
        loads: [{ boundary: { y: 1 }, p: P }],
        contacts: [{ slave: { elements: "upper", boundary: { y: 0.5 } }, master: { elements: "lower", boundary: { y: 0.5 } } }],
    };
    return {
        model: model,
        view: {},
        report: (r) => {
            const ps = r.contact.pairs[0].points.map((c) => c.pressure);
            return {
                rows: [
                    { q: "Largest contact pressure", v: Math.max(...ps) / 1e6, unit: "MPa", target: P / 1e6, ref: "patch test", tol: 1e-6 },
                    { q: "Smallest contact pressure", v: Math.min(...ps) / 1e6, unit: "MPa", target: P / 1e6, ref: "patch test", tol: 1e-6 },
                    { q: "Slave nodes", v: ps.length },
                ],
            };
        },
    };
}
