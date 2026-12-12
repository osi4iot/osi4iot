/*---
title: "Two contact methods: penalty and dual multipliers"
category: Contact and ground
shows: "the same contact with friction by the penalty and by dual Lagrange multipliers (method), large sliding, 2D"
benchmark: "the friction force μ·N, with N the load, once the roller slides"
simulator:
  method: {label: Method shown in the 3D model, options: [Dual multipliers, Penalty]}
  penalty: {label: Penalty (times E/h), units: "-", min: 1, max: 100, default: 10, step: 1}
  mu: {label: Friction coefficient μ, units: "-", min: 0.05, max: 0.6, default: 0.3, step: 0.05}
  N: {label: Load on the roller N, units: kN/m, min: 5, max: 30, default: 25, step: 1}
  drag: {label: Drag, units: m, min: 0.1, max: 0.8, default: 0.5, step: 0.05}
charts:
  - title: Friction force along the drag
    x: d
    xLabel: Drag (m)
    yLabel: Force (kN/m)
    series:
      - {x: d, y: Fdual, name: Dual multipliers}
      - {x: dPen, y: Fpen, name: Penalty}
      - {x: d, y: muN, name: "μ·N (Coulomb)"}
about: |
  A roller (half a ring), fixed against turning, is pressed on a soft block by a load N and then dragged along it. The
  model is solved twice, and the only difference is `"method"` in the pair of surfaces:

  - **`"penalty"`**: the surfaces push each other with a stiff spring, ε = penalty·E/h. Simple and general, but the
    roller always sinks a little into the block, and it creeps a little before it slides.
  - **`"dual"`**: the traction of each node is one more unknown (a Lagrange multiplier, interpolated by dual functions).
    The nodes in contact have no gap at all, those that stick do not move at all, and there is nothing to choose.

  **Benchmark** (Coulomb): where it slides, the shear is μ times the pressure at every node. The horizontal force is
  about 1 % below μ·N with both methods: the friction pulls the block sideways, the hollow under the roller is no
  longer symmetric, and the pressure on its slopes pushes back a little.

  **Try:** a penalty of 1 (look at the penetration) and one of 100 (Newton's method takes many more iterations).

  The soft block is the slave. With the stiff roller as the slave the dual method would ask for more nodes in exact
  contact than the straight sides of the block can follow, and the pressures would alternate from node to node.

  The dual method takes all the solids, in 2D and in 3D (next slide), and shells, static or
  transient, with `geometry: "nonlinear"`
  (M. Gitterle, TU München 2012; A. Popp, M. W. Gee and W. A. Wall, IJNME 79, 2009). The force at each step is `path[i].contact`.
---*/
function rollerModel(p, fem, method) {
    const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
    // the block, and half a ring of radius 0.5 m over x = 0.6, 4 mm into it so that it is held from the start
    const block = fem.Rect({ lx: 2.2, ly: 0.6, nx: 44, ny: 6 });
    const n0 = block.nodes.length, e0 = block.elements.length, na = 24, nr = 2, R = 0.5, t = 0.2;
    const nodes = [], elements = [];
    for (let j = 0; j <= nr; j++) {
        for (let i = 0; i <= na; i++) {
            const a = ((-40 + (80 * i) / na) * Math.PI) / 180, r = R - (t * j) / nr;
            nodes.push([0.6 + r * Math.sin(a), 0.596 + R - r * Math.cos(a)]);
            const k = n0 + j * (na + 1) + i;
            if (i < na && j < nr) elements.push([k, k + 1, k + na + 2, k + na + 1]);
        }
    }
    const inner = range(n0 + nr * (na + 1), n0 + nodes.length);
    const contact = { slave: { elements: "block", boundary: { y: 0.6 } }, master: { elements: "roller", boundary: range(n0, n0 + na + 1) }, friction: p.mu, method: method };
    if (method === "penalty") contact.penalty = p.penalty;
    return {
        problem: "structural", elemType: "QU04", planeType: "planeStrain",
        nodes: [...block.nodes, ...nodes], elements: [...block.elements, ...elements],
        elementSets: { block: range(0, e0), roller: range(e0, e0 + elements.length) },
        materials: { rubber: { E: 1e6, nu: 0.3 }, hard: { E: 1e8, nu: 0.3 } }, sections: { s: { t: 1 } },
        properties: [{ elements: "block", material: "rubber" }, { elements: "roller", material: "hard" }],
        // the load first (fixed), then the drag: the inner side of the roller moves along x, all of it the same
        supports: [{ nodes: { y: 0 }, fix: ["ux", "uy"] }, { nodes: inner, fix: { ux: p.drag } }],
        loads: [{ nodes: inner, fy: (-p.N * 1000) / inner.length, fixed: true }],
        contacts: [contact],
        analysis: { type: "static", geometry: "nonlinear", increments: 20 },
    };
}

function example(p, fem) {
    const shown = p.method === "Penalty" ? "penalty" : "dual";
    const model = rollerModel(p, fem, shown);
    return {
        model: model,
        view: { fields: ["Von_Mises", "Contact_Pressure"] },
        report: (r, fem) => {
            const other = fem.Solve(rollerModel(p, fem, shown === "dual" ? "penalty" : "dual"));
            const dual = shown === "dual" ? r : other, pen = shown === "dual" ? other : r;
            const round = (x, d) => Number(x.toFixed(d));
            const steps = (s) => s.path || []; // none: not even the load alone converged
            const curve = (s) => ({ d: [0, ...steps(s).map((x) => round(x.load * p.drag, 4))], F: [0, ...steps(s).map((x) => round(x.contact[0][0] / 1000, 4))] });
            const depth = (s) => Math.max(0, ...s.contact.pairs[0].points.map((x) => (x.pressure > 0 ? -x.gap : 0)));
            const a = curve(dual), b = curve(pen), mm = (x) => (x * 1000).toPrecision(2);
            const friction = (p.mu * p.N), F = (s) => s.contact.pairs[0].force[0] / 1000;
            const row = (q, f) => "| " + q + " | " + f(dual) + " | " + f(pen) + " |";
            return {
                rows: [
                    { q: "Friction force, dual", v: F(dual), unit: "kN/m", target: friction, ref: "μ·N (flat contact)", tol: 0.02 },
                    { q: "Friction force, penalty", v: F(pen), unit: "kN/m", target: friction, ref: "μ·N (flat contact)", tol: 0.02 },
                    { q: "Shear over pressure where it slides, dual", v: Math.max(...dual.contact.pairs[0].points.filter((x) => x.slip).map((x) => x.shear / x.pressure)), target: p.mu, ref: "Coulomb, μ", tol: 1e-6 },
                    { q: "Normal force, dual", v: -dual.contact.pairs[0].force[1] / 1000, unit: "kN/m", target: p.N, ref: "N", tol: 1e-6 },
                ],
                text: ["| | Dual multipliers | Penalty |", "|---|---|---|",
                    row("Penetration (mm)", (s) => (depth(s) < 1e-9 ? "0" : mm(depth(s)))),
                    row("Largest pressure (kPa)", (s) => (s.contact.pairs[0].maxPressure / 1000).toFixed(1)),
                    row("Nodes in contact / slipping", (s) => s.contact.pairs[0].active + " / " + (s.contact.pairs[0].slipping || 0)),
                    row("Newton's iterations", (s) => s.convergence.iterations + (s.convergence.converged ? "" : " (⚠️ not converged)")),
                ].join("\n"),
                data: { d: a.d, Fdual: a.F, dPen: b.d, Fpen: b.F, muN: a.d.map(() => round(friction, 4)) },
            };
        },
    };
}
