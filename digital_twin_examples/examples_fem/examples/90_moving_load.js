/*---
title: A truck crossing a bridge (moving load)
category: Beams and frames
shows: "fem.ToViewer with superposition.moving: a load at 37 positions along the deck in one file; femResultsParameters moves it and femResultsModalValues gives the factors, without solving"
precomputed: true
benchmark: "the moment over the first pier, as the viewer interpolates it between two positions, against fem.Solve with the truck exactly there"
simulator:
  x: {label: Position of the front axle, units: m, min: 0, max: 72, default: 35, step: 0.5}
  T: {label: Factor of the truck, min: 0, max: 1.5, default: 1, step: 0.05}
  Q: {label: Factor of the lane load, min: 0, max: 1.5, default: 0, step: 0.05}
  G: {label: Factor of the dead load, min: 0, max: 1.5, default: 1, step: 0.05}
charts:
  - title: Moment over the first pier while the truck crosses
    x: xs
    xLabel: Front axle (m)
    yLabel: kN·m
    series:
      - {y: Ms, name: Truck alone, 37 positions}
      - {x: xNow, y: MNow, name: Now (truck alone), style: scatter}
about: |
  A continuous girder of three spans, 20 + 30 + 20 m, and a tandem of two axles of 300 kN, 1.2 m apart (the tandem
  of a lane of Eurocode 1, LM1), that crosses it. Each position of the truck is a whole analysis, but the structure is
  linear, so they are all solved once and saved in **one file**:

  ```js
  fem.ToViewer(model, { superposition: {
      moving: [{ name: "truck", parameter: "x_truck", units: "m", values: [0, 2, 4, …, 72],
                 path: [[0, 0], [70, 0]], loads: [{ fy: -300e3 }, { offset: -1.2, fy: -300e3 }] }],
      combinations: [{ name: "ULS", factors: { G: 1.35, Q: 1.35, truck: 1.35 } }],
      envelope: { combinations: ["ULS"] } } })
  ```

  - Each position is a **state** of the file, `truck_1` … `truck_37`, with the dead load G and the lane load Q.
  - `truck` is a **history** whose axis is the variable `x_truck`: which state acts at each position.
  - When you move a slider, the node **does not solve or send a model**. It sends where the truck is and the factors:
    `femResultsParameters: {x_truck: 35}` and `femResultsModalValues: {G: 1, Q: 0, truck: 1}`. Between two positions
    calculated (every 2 m) the viewer takes both in part.
  - The **envelope** (choose it in the FEM tab of the 3D model) is the least and the greatest moment of each section over
    all the positions of the truck, with the factors of ULS.

  **Benchmark.** The moment over the first pier from the positions around the truck, as the viewer interpolates them,
  against `fem.Solve` with the truck exactly where the slider says. At a position of the file they are the same.

  **Try:** move the truck from 0 to 72 m and look at `Bending_Moment_Z` over the piers: it changes sign when the truck
  passes the next span. Then show `envelope`.
---*/
const SPANS = [20, 30, 20], CELL = 2.5, AXLES = [{ fy: -300e3 }, { offset: -1.2, fy: -300e3 }];

function girder() {
    const length = SPANS.reduce((a, b) => a + b, 0), n = length / CELL;
    const nodes = [], elements = [];
    for (let i = 0; i <= n; i++) nodes.push([i * CELL, 0]);
    for (let i = 0; i < n; i++) elements.push([i, i + 1]);
    const piers = [0];
    for (const s of SPANS) piers.push(piers[piers.length - 1] + s / CELL);
    return {
        problem: "structural", elemType: "FRAME2D", nodes: nodes, elements: elements,
        materials: { concrete: { E: 35e9, rho: 2500 } },
        sections: { box: { A: 6.2, Iz: 3.9, hy: 2.2 } }, // a box girder 2.2 m deep
        supports: [{ nodes: 0, fix: { ux: 0, uy: 0 } }, { nodes: piers.slice(1), fix: { uy: 0 } }],
        length: length, pier: piers[1],
    };
}

function example(p, fem) {
    const g = girder(), length = g.length, pier = g.pier;
    delete g.length;
    delete g.pier;
    const model = {
        ...g,
        loads: [
            { elements: "all", gravity: [0, -9.81], case: "G" },
            { elements: "all", qy: -40e3, case: "G" }, // pavement, barriers
            { elements: "all", qy: -27e3, case: "Q" }, // 9 kN/m² on a lane 3 m wide
        ],
        loadCases: { G: { type: "permanent", label: "Dead load" }, Q: { type: "variable", label: "Lane load" } },
    };
    const values = [];
    for (let x = 0; x <= length + 2; x += 2) values.push(x);
    const view = {
        diagrams: ["Vy", "Mz"],
        superposition: {
            moving: [{ name: "truck", label: "Tandem 2 × 300 kN", parameter: "x_truck", units: "m", default: 35, values: values, path: [[0, 0], [length, 0]], loads: AXLES }],
            combinations: [{ name: "ULS", label: "1.35·G + 1.35·(Q + truck)", factors: { G: 1.35, Q: 1.35, truck: 1.35 } }],
            envelope: { combinations: ["ULS"] },
            show: "ULS",
        },
    };
    // the moment over the first pier with the truck at x, and the loads by their factors (fem.Solve: the truth)
    const momentAt = (x, f) => {
        const loads = [];
        for (const l of model.loads) {
            const k = f[l.case];
            if (!k) continue;
            const o = loose({ elements: l.elements });
            if (l.gravity) o.gravity = l.gravity.map((v) => v * k);
            else o.qy = l.qy * k;
            loads.push(o);
        }
        for (const a of AXLES) {
            const at = x + (a.offset || 0);
            if (f.truck && at >= 0 && at <= length) loads.push({ point: [at, 0], fy: a.fy * f.truck });
        }
        if (!loads.length) return 0;
        const r = fem.Solve({ ...g, loads: loads }, { results: ["elements"] });
        const mz = r.elements.Mz[pier - 1];
        return mz[mz.length - 1];
    };
    return {
        model: model,
        view: view,
        report: () => {
            // the influence line of the file: the truck alone at each of its positions
            const Ms = values.map((x) => digits(momentAt(x, { truck: 1 }) / 1e3, 8));
            // and the truth at each position of the slider, between them too, to compare with it
            const exact = [];
            for (let x = 0; x <= length + 2; x += 0.5) exact.push(digits(momentAt(x, { truck: 1 }) / 1e3, 8));
            return {
                rows: [
                    { q: "Positions of the truck in the file", v: values.length },
                    { q: "Largest sagging moment of the truck alone over the pier", v: Math.max(...Ms), unit: "kN·m" },
                    { q: "Largest hogging moment of the truck alone over the pier", v: Math.min(...Ms), unit: "kN·m" },
                ],
                data: { xs: values, Ms: Ms, kept: { exact: exact, G: momentAt(0, { G: 1 }) / 1e3, Q: momentAt(0, { Q: 1 }) / 1e3 } },
            };
        },
    };
}

// the sliders, without solving: where the truck is and the factors; the moment of the table, with the positions kept
function precomputedAt(pre, p) {
    const { xs, Ms, kept } = pre.data, factors = { G: p.G, Q: p.Q, truck: p.T };
    // what the viewer shows: the two positions around x, in part, and the other loads
    const i = Math.max(0, Math.min(xs.length - 2, Math.floor(p.x / 2))), w = Math.min(1, Math.max(0, (p.x - xs[i]) / 2));
    const still = p.G * kept.G + p.Q * kept.Q, truck = kept.exact[Math.round(2 * p.x)];
    return {
        status: "States of the file, nothing solved. Sent: `femResultsParameters: " + JSON.stringify({ x_truck: p.x }) + "` and `femResultsModalValues: " + JSON.stringify(factors) + "`",
        message: { femResultsModalValues: factors, femResultsParameters: { x_truck: p.x } },
        rows: [{ q: "Moment over the first pier, as the viewer shows it", v: still + p.T * ((1 - w) * Ms[i] + w * Ms[i + 1]), unit: "kN·m", target: still + p.T * truck, ref: "fem.Solve with the truck at " + p.x + " m", tol: 0.02 }].concat(pre.rows),
        data: { kept: undefined, xNow: [p.x], MNow: [truck] },
    };
}
