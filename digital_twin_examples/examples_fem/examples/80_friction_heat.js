/*---
title: "A brake pad: the heat of the friction"
category: Contact and ground
shows: "coupling twoWay with friction: half of its work heats each surface; large sliding, conductance between the surfaces"
benchmark: "the heat held by the two bodies is the work of the friction, μ·p·A·s"
simulator:
  press: {label: Pressure on the pad, units: MPa, min: 1, max: 20, default: 10, step: 1}
  mu: {label: Friction coefficient μ, units: "-", min: 0.1, max: 0.5, default: 0.4, step: 0.05}
  drag: {label: Distance, units: mm, min: 50, max: 200, default: 160, step: 10}
  v: {label: Speed, units: m/s, min: 0.5, max: 20, default: 4, step: 0.5}
charts:
  - title: Temperature along the rail at the end
    x: x
    xLabel: x (mm)
    yLabel: T (°C)
    series:
      - {y: T, name: Surface of the rail (°C)}
about: |
  A pad is pressed on a steel rail and dragged along it. The friction takes μ·p per unit area, and all that work turns
  into heat, half on each surface: `"coupling": "twoWay"` in the thermomechanical analysis. The pad, always rubbed,
  heats more than each point of the rail, which it crosses in an instant and leaves a warm trail behind it.

  `"geometry": "nonlinear"` lets it slide over many elements, the drag follows `"motion"`, and `"conductance"` is the
  heat that goes from one surface to the other by their temperatures.

  **Benchmark.** Nothing leaves the bodies, so the heat they hold, ∫ρ·c·(T − T0), is the work of the friction, μ·p·A·s,
  at any speed.

  **Try:** the faster, the hotter the surfaces (the heat has no time to go in), with the same heat in all. Play it with
  `Temperature`.
---*/
function example(p, fem) {
    const E = 2e11, rho = 7850, c = 480, k = 45, T0 = 20, b = 0.05, steps = 40;
    const s = p.drag / 1000, q = p.press * 1e6, time = s / p.v, range = (a, d) => Array.from({ length: d - a }, (_, i) => a + i);
    const H = 0.012, rail = fem.Rect({ lx: 0.28, ly: H, nx: 42, ny: 5 }), pad = fem.Rect({ lx: 0.05, ly: H, nx: 9, ny: 5 });
    const n0 = rail.nodes.length, e0 = rail.elements.length;
    const fine = (y) => H * (1 - Math.pow(1 - y / H, 2)); // finer by the surfaces that rub
    const nodes = [...rail.nodes.map(([x, y]) => [x, fine(y)]), ...pad.nodes.map(([x, y]) => [0.015 + x, 2 * H - fine(H - y)])];
    const model = {
        problem: "thermomechanical", elemType: "QU04", nodes: nodes,
        elements: [...rail.elements, ...pad.elements.map((e) => e.map((n) => n + n0))],
        elementSets: { rail: range(0, e0), pad: range(e0, e0 + pad.elements.length) },
        materials: { steel: { E: E, nu: 0.3, rho: rho, c: c, k: k, alpha: 1.2e-5 } },
        sections: { s: { t: b } },
        supports: [{ nodes: { y: 0 }, fix: "fixed" }, { nodes: { y: 2 * H }, fix: { ux: s } }],
        loads: [{ boundary: { y: 2 * H }, qy: -q * b }],
        functions: { drag: { type: "ramp", t1: time } },
        contacts: [{ slave: { elements: "pad", boundary: { y: H } }, master: { elements: "rail", boundary: { y: H } }, friction: p.mu, conductance: 2e4 }],
        analysis: { type: "thermomechanical", geometry: "nonlinear", coupling: "twoWay", motion: "drag", absoluteZero: -273.15, T0: T0, Tref: T0, dt: time / steps, steps: steps, mass: "lumped" },
        output: { fields: "last", history: [{ nodes: 0, fields: ["T"] }] },
    };
    return {
        model: model,
        view: {},
        report: (r) => {
            const T = r.snapshots[r.snapshots.length - 1].nodes.T;
            let heat = 0; // J: ρ·c·volume·(mean temperature of the element − T0)
            for (const e of model.elements) {
                const area = Math.abs(nodes[e[2]][0] - nodes[e[0]][0]) * Math.abs(nodes[e[2]][1] - nodes[e[0]][1]);
                heat += rho * c * area * b * (e.reduce((a, n) => a + T[n], 0) / 4 - T0);
            }
            const top = range(0, n0).filter((i) => Math.abs(nodes[i][1] - H) < 1e-9), pair = r.contact.pairs[0];
            return {
                rows: [
                    { q: "Heat in the two bodies", v: heat / 1000, unit: "kJ", target: (p.mu * q * 0.05 * b * s) / 1000, ref: "μ·p·A·s", tol: 0.03 },
                    { q: "Friction force", v: Math.abs(pair.force[0]) / 1000, unit: "kN", target: (p.mu * q * 0.05 * b) / 1000, ref: "μ·p·A", tol: 0.02 },
                    { q: "Hottest point of the pad", v: Math.max(...T.slice(n0)), unit: "°C" },
                    { q: "Hottest point of the rail", v: Math.max(...T.slice(0, n0)), unit: "°C" },
                ],
                data: { x: top.map((i) => nodes[i][0] * 1000), T: top.map((i) => T[i]) },
            };
        },
    };
}
