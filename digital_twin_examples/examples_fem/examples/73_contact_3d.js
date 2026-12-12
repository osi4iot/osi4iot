/*---
title: "Contact in 3D: a half ring dragged askew, two methods"
category: Contact and ground
shows: "contact with friction between solids in 3D, large sliding in any direction, by dual multipliers and by the penalty"
benchmark: "the friction force: its size μ·N and its direction, against the drag"
simulator:
  method: {label: Method shown in the 3D model, options: [Dual multipliers, Penalty]}
  penalty: {label: Penalty (times E/h), units: "-", min: 1, max: 20, default: 10, step: 1}
  mu: {label: Friction coefficient μ, units: "-", min: 0.05, max: 0.5, default: 0.3, step: 0.05}
  N: {label: Load on the ring N, units: kN, min: 2, max: 7, default: 5, step: 0.5}
  angle: {label: Direction of the drag, units: "°", min: 0, max: 60, default: 30, step: 5}
  drag: {label: Drag, units: m, min: 0.1, max: 0.5, default: 0.4, step: 0.05}
charts:
  - title: Friction force against the drag
    x: d
    xLabel: Drag (m)
    yLabel: Force (kN)
    series:
      - {x: d, y: Fdual, name: Dual multipliers}
      - {x: dPen, y: Fpen, name: Penalty}
      - {x: d, y: muN, name: "μ·N (Coulomb)"}
about: |
  A half ring is pressed on a soft block by a load N and then dragged over it, askew to its axis. Both are solids in 3D
  (`HEXA8`), their meshes do not match, and the ring slides over several elements of the block. As in the slide before
  (2D), the model is solved twice, and the only difference is `"method"` in the pair of surfaces.

  **Benchmark** (Coulomb): the friction force is μ·N and goes against the drag, whatever its direction. In 3D the
  friction of each node is a vector in the tangent plane, cut to the length μ·p: nothing tells it where to point. The
  few per cent of difference are the hollow under the ring, whose slopes push back a little, on a mesh this coarse.

  - **`"dual"`**: the faces of both surfaces are cut against each other, and the pressure is integrated on the polygons
    they share. The nodes in contact do not go into the block at all.
  - **`"penalty"`**: stiff springs of ε = penalty·E/h. The ring sinks a little into the block.

  **Try:** turn the drag (the force turns with it), and a penalty of 1 (look at the penetration).

  The ring is the slave: its mesh is the finer and more curved one. A stiff slave with a mesh
  much finer than this asks the dual method for more nodes in exact contact than the flat faces of the
  block can follow, and it converges badly.

  The dual method takes all the solids and shells (`SHELL3D`), static or transient, with
  `geometry: "nonlinear"` (A. Popp,
  M. Gitterle, M. W. Gee and W. A. Wall, IJNME 83, 2010).
---*/
function ringModel(p, fem, method) {
    const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
    // the block, and a half ring of radius 0.4 m and 0.3 m wide, 5 mm into it so that it is held from the start
    const H = 0.25, block = fem.Brick({ lx: 1.5, ly: 1, lz: H, nx: 12, ny: 8, nz: 1 });
    const n0 = block.nodes.length, e0 = block.elements.length, na = 10, nw = 2, nr = 1, R = 0.4, t = 0.12;
    const nodes = [], elements = [], id = (i, j, k) => n0 + (k * (nw + 1) + j) * (na + 1) + i;
    for (let k = 0; k <= nr; k++) {
        for (let j = 0; j <= nw; j++) {
            for (let i = 0; i <= na; i++) {
                const a = ((-50 + (100 * i) / na) * Math.PI) / 180, r = R - (t * k) / nr;
                nodes.push([0.45 + r * Math.sin(a), 0.2 + (0.3 * j) / nw, H - 0.005 + R - r * Math.cos(a)]);
                if (i < na && j < nw && k < nr) {
                    const face = (k) => [id(i, j, k), id(i + 1, j, k), id(i + 1, j + 1, k), id(i, j + 1, k)];
                    elements.push([...face(k), ...face(k + 1)]);
                }
            }
        }
    }
    const layer = (na + 1) * (nw + 1), inner = range(n0 + nr * layer, n0 + nodes.length), a = (p.angle * Math.PI) / 180;
    const contact = { slave: { elements: "ring", boundary: range(n0, n0 + layer) }, master: { elements: "block", boundary: { z: H } }, friction: p.mu, method: method };
    if (method === "penalty") contact.penalty = p.penalty;
    return {
        problem: "structural", elemType: "HEXA8",
        nodes: [...block.nodes, ...nodes], elements: [...block.elements, ...elements],
        elementSets: { block: range(0, e0), ring: range(e0, e0 + elements.length) },
        materials: { rubber: { E: 1e6, nu: 0.3 }, hard: { E: 4e7, nu: 0.3 } },
        properties: [{ elements: "block", material: "rubber" }, { elements: "ring", material: "hard" }],
        // the load first (fixed), then the drag: the inner side of the ring moves askew, all of it the same
        supports: [{ nodes: { z: 0 }, fix: ["ux", "uy", "uz"] }, { nodes: inner, fix: { ux: p.drag * Math.cos(a), uy: p.drag * Math.sin(a) } }],
        loads: [{ nodes: inner, fz: (-p.N * 1000) / inner.length, fixed: true }],
        contacts: [contact],
        analysis: { type: "static", geometry: "nonlinear", increments: 6 },
    };
}

function example(p, fem) {
    const shown = p.method === "Penalty" ? "penalty" : "dual";
    const model = ringModel(p, fem, shown);
    return {
        model: model,
        view: { fields: ["Von_Mises", "Contact_Pressure"] },
        report: (r, fem) => {
            const other = fem.Solve(ringModel(p, fem, shown === "dual" ? "penalty" : "dual"));
            const dual = shown === "dual" ? r : other, pen = shown === "dual" ? other : r;
            const a = (p.angle * Math.PI) / 180, round = (x, d) => Number(x.toFixed(d));
            const steps = (s) => s.path || []; // none: not even the load alone converged
            // the force on the ring against the drag, and the angle it makes with x
            const against = (f) => -(f[0] * Math.cos(a) + f[1] * Math.sin(a)) / 1000;
            const force = (s) => s.contact.pairs[0].force, size = (s) => Math.hypot(force(s)[0], force(s)[1]) / 1000;
            const angle = (s) => (Math.atan2(-force(s)[1], -force(s)[0]) * 180) / Math.PI;
            const curve = (s) => ({ d: [0, ...steps(s).map((x) => round(x.load * p.drag, 4))], F: [0, ...steps(s).map((x) => round(against(x.contact[0]), 4))] });
            const depth = (s) => Math.max(0, ...s.contact.pairs[0].points.map((x) => (x.pressure > 0 ? -x.gap : 0)));
            const A = curve(dual), B = curve(pen), friction = p.mu * p.N;
            const row = (q, f) => "| " + q + " | " + f(dual) + " | " + f(pen) + " |";
            return {
                rows: [
                    { q: "Friction force, dual", v: size(dual), unit: "kN", target: friction, ref: "μ·N (flat contact)", tol: 0.06 },
                    { q: "Friction force, penalty", v: size(pen), unit: "kN", target: friction, ref: "μ·N (flat contact)", tol: 0.06 },
                    { q: "Direction it pushes against, dual", v: angle(dual), unit: "°", target: p.angle, ref: "the drag", tol: 2.5, abs: true },
                    { q: "Shear over pressure where it slides, dual", v: Math.max(...dual.contact.pairs[0].points.filter((x) => x.slip).map((x) => x.shear / x.pressure)), target: p.mu, ref: "Coulomb, μ", tol: 1e-4 },
                    { q: "Normal force, dual", v: force(dual)[2] / 1000, unit: "kN", target: p.N, ref: "N", tol: 1e-4 },
                ],
                text: ["| | Dual multipliers | Penalty |", "|---|---|---|",
                    row("Penetration (mm)", (s) => (depth(s) < 1e-8 ? "0" : (depth(s) * 1000).toPrecision(2))),
                    row("Direction of the force (°)", (s) => angle(s).toFixed(1)),
                    row("Largest pressure (kPa)", (s) => (s.contact.pairs[0].maxPressure / 1000).toFixed(0)),
                    row("Nodes in contact / slipping", (s) => s.contact.pairs[0].active + " / " + (s.contact.pairs[0].slipping || 0)),
                    row("Newton's iterations", (s) => s.convergence.iterations + (s.convergence.converged ? "" : " (⚠️ not converged)")),
                ].join("\n"),
                data: { d: A.d, Fdual: A.F, dPen: B.d, Fpen: B.F, muN: A.d.map(() => round(friction, 4)) },
            };
        },
    };
}
