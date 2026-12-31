/*---
title: Response spectrum combined with the loads, and the envelope
category: Dynamics
shows: "fem.ToViewer with superposition: an EC8 spectrum over the modes and the envelope of the combinations; a spectrum and an envelope by name in femResultsModalValues"
precomputed: true
benchmark: "the spectrum of the file against the analysis spectrum of fem.Solve; the envelope against the combinations one by one"
simulator:
  show: {label: What is shown, options: [one combination, envelope of all]}
  side: {label: Side, options: [largest (+), smallest (−)]}
  G: {label: Factor of G (dead load), min: 0, max: 1.5, default: 1, step: 0.05}
  Q: {label: Factor of Q (live load), min: 0, max: 1.5, default: 0.3, step: 0.05}
  W: {label: Factor of W (wind), min: -1.5, max: 1.5, default: 0, step: 0.05}
  E: {label: Factor of the earthquake (spectrum), min: 0, max: 2, default: 1, step: 0.05}
about: |
  A steel frame with a dead load G, a live load Q, wind W and an **earthquake given by its spectrum** (EN 1998-1, ground
  C). `fem.ToViewer(model, {superposition: {...}})` writes in one file the load cases, 4 vibration modes, the largest
  coefficient of each mode and, with `envelope: true`, the envelope of the combinations.

  - The spectrum gives the **largest response of each mode**, and not when it happens. The modes are combined in each point
    by a quadratic rule (CQC), so the result E **has no sign**: a combination with it has two values in each place, the
    loads **+ E** and the loads **− E**.
  - The **envelope** has the smallest and the largest value of each point over all the combinations, with both signs of E.

  The node only sends factors by name: `femResultsModalValues: {G: 1, Q: 0.3, EC8: 1}`. With a **negative factor** of the
  spectrum the 3D model shows the smallest values (− E). `{envelope: 1}` is the largest of the envelope, and `{envelope: -1}`
  the smallest.

  These values are extremes that happen at different instants in each point. The von Mises stress and the size of the
  displacement cannot be calculated from them, and the deformed shape is not one that the structure has at any instant.

  **Try:** G 1, Q 0.3 and E 1 with the diagram of Mz, and change the side.
---*/
function example(p, fem) {
    const bay = 6, h = 3.5, g = 9.81, floors = 3;
    const nodes = [], elements = [], columns = [], beams = [], at = (f, c) => 3 * f + c;
    for (let f = 0; f <= floors; f++) for (let c = 0; c < 3; c++) nodes.push([c * bay, f * h]);
    for (let f = 0; f < floors; f++) for (let c = 0; c < 3; c++) columns.push(elements.push([at(f, c), at(f + 1, c)]) - 1);
    for (let f = 1; f <= floors; f++) for (let c = 0; c < 2; c++) beams.push(elements.push([at(f, c), at(f, c + 1)]) - 1);
    const dead = 20e3, live = 12e3;
    const frame = {
        problem: "structural", elemType: "FRAME2D", nodes: nodes, elements: elements,
        materials: { steel: { E: 2.1e11, rho: 7850 } },
        sections: { HEB260: { A: 118e-4, Iz: 14920e-8, hy: 0.26, hz: 0.26 }, IPE400: { A: 84.5e-4, Iz: 23130e-8, hy: 0.4, hz: 0.18 } },
        properties: [{ elements: columns, section: "HEB260" }, { elements: beams, section: "IPE400" }],
        supports: [{ nodes: [0, 1, 2], fix: "fixed" }],
    };
    const masses = [{ elements: beams, mPerLength: (dead + 0.3 * live) / g }];
    const analysis = { type: "spectrum", modes: 4, spectrum: { ec8: { ag: 0.16 * g, ground: "C", q: 2 } } };
    const loads = [
        { elements: "all", gravity: [0, -g], case: "G" },
        { elements: beams, qy: -dead, case: "G" },
        { elements: beams, qy: -live, case: "Q" },
        { elements: columns.filter((e) => e % 3 === 0), qx: 4e3, case: "W" },
    ];
    const all = [
        { name: "seismic", label: "G + 0.3·Q ± E", factors: { G: 1, Q: 0.3, EC8: 1 } },
        { name: "ULS_live", label: "1.35·G + 1.5·Q + 0.9·W", factors: { G: 1.35, Q: 1.5, W: 0.9 } },
        { name: "ULS_wind", label: "G + 1.5·W", factors: { G: 1, W: 1.5 } },
        { name: "ULS_wind_back", label: "G − 1.5·W", factors: { G: 1, W: -1.5 } },
    ];
    const model = {
        ...frame, loads: loads,
        loadCases: { G: { type: "permanent", label: "Dead load" }, Q: { type: "variable", label: "Live load" }, W: { type: "variable", label: "Wind" } },
    };
    const view = {
        diagrams: ["N", "Vy", "Mz"],
        superposition: { dynamics: [{ name: "EC8", label: "EN 1998-1, 0.16 g, ground C, q = 2", analysis: analysis, masses: masses }], combinations: all, envelope: true, show: "seismic" },
    };
    let file = null; // what fem.ToViewer writes: the states of the 3D model of the slide
    const saved = () => (file = file || fem.ToViewer(model, view));
    return {
        model: model,
        view: view,
        report: () => {
            const x = saved(), meta = x.results.metadata, E = meta.spectra[0];
            const strip = x.results.meshResults.find((m) => m.name.endsWith("_Mz")).resultFields.Bending_Moment_Z.modalValues;
            const n = strip.Bending_Moment_Z__1.array.length, M = (id, i) => strip["Bending_Moment_Z__" + id].array[i];
            const id = (name) => meta.states.find((s) => s.name === name).id;
            // the rule of the spectrum in each point: √(Σᵢ Σⱼ ρᵢⱼ·pᵢ·pⱼ·Mᵢ·Mⱼ)
            const f = E.states.map((s) => meta.states[s - 1].frequency), peaks = E.directions[0].peaks, xi = E.damping;
            const rho = (a, b) => { const r = b / a; return (8 * xi * xi * (1 + r) * r ** 1.5) / ((1 - r * r) ** 2 + 4 * xi * xi * r * (1 + r) ** 2); };
            const w = f.map((a, i) => f.map((b, j) => rho(a, b) * peaks[i] * peaks[j]));
            const ids = { G: id("G"), Q: id("Q"), W: id("W") };
            let quake = 0, envelope = 0, one = 0;
            // the moments of each load and of the earthquake along the bars, that the node keeps (precomputedAt)
            const kept = { G: [], Q: [], W: [], E: [] };
            for (let i = 0; i < n; i++) {
                const m = E.states.map((s) => M(s, i));
                let sum = 0;
                for (let a = 0; a < m.length; a++) for (let b = 0; b < m.length; b++) sum += w[a][b] * m[a] * m[b];
                const e = Math.sqrt(Math.max(0, sum)), linear = (c) => (c.G || 0) * M(ids.G, i) + (c.Q || 0) * M(ids.Q, i) + (c.W || 0) * M(ids.W, i);
                quake = Math.max(quake, e);
                for (const c in ids) kept[c].push(digits(M(ids[c], i), 7));
                kept.E.push(digits(e, 7));
                for (const c of all) one = Math.max(one, Math.abs(linear(c.factors)) + (c.factors.EC8 || 0) * e);
                envelope = Math.max(envelope, Math.abs(M(meta.sequences[0].entries[0], i)), Math.abs(M(meta.sequences[0].entries[1], i)));
            }
            const r = x.dynamics.EC8, alone = fem.Solve({ ...frame, masses: masses, analysis: analysis });
            const top = Math.max(...alone.elements.Mz.map((m) => Math.max(...m.map(Math.abs))));
            return {
                rows: [
                    { q: "Largest moment of the earthquake", v: quake / 1e3, unit: "kN·m", target: top / 1e3, ref: "fem.Solve, analysis spectrum", tol: 1e-3 },
                    { q: "Largest moment of the envelope", v: envelope / 1e3, unit: "kN·m", target: one / 1e3, ref: "the combinations one by one", tol: 1e-4 },
                    { q: "Base shear of the earthquake", v: r.spectrum.baseShear.x / 1e3, unit: "kN" },
                    { q: "Mass of the modes", v: 100 * r.spectrum.massRatio.x, unit: "%" },
                ],
                text: "| Mode | T (s) | Sa (m/s²) | Base shear (kN) |\n|---|---|---|---|\n" + r.spectrum.modes.map((m) => "| " + [m.mode, m.period.toFixed(3), m.Sa.x.toFixed(2), (m.baseShear.x / 1e3).toFixed(1)].join(" | ") + " |").join("\n"),
                data: { kept: kept },
            };
        },
    };
}

// the sliders, without solving: the factors by name, and the moments added up here with those that were kept
function precomputedAt(pre, p) {
    const m = pre.data.kept, sign = p.side.startsWith("smallest") ? -1 : 1, whole = p.show.startsWith("envelope");
    const sent = whole ? { envelope: sign } : { G: p.G, Q: p.Q, W: p.W, EC8: sign * p.E };
    let low = 0, high = 0;
    for (let i = 0; i < m.G.length; i++) {
        const now = p.G * m.G[i] + p.Q * m.Q[i] + p.W * m.W[i], e = p.E * m.E[i];
        low = Math.min(low, now - e);
        high = Math.max(high, now + e);
    }
    return {
        status: "States of the file added up, nothing solved. Sent: `femResultsModalValues: " + JSON.stringify(sent) + "`",
        message: { femResultsModalValues: sent },
        rows: [
            { q: "Moment with these factors, smallest", v: low / 1e3, unit: "kN·m" },
            { q: "Moment with these factors, largest", v: high / 1e3, unit: "kN·m" },
        ].concat(pre.rows),
        data: { kept: undefined }, // (it stays in the node)
    };
}
