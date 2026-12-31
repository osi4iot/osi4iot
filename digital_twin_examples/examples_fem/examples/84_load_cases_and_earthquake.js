/*---
title: Load cases and an earthquake, added up in the viewer
category: Dynamics
shows: "fem.ToViewer with superposition: load cases, vibration modes and the history of an earthquake in one file; femResultsModalValues and femResultsHistory by name"
precomputed: true
benchmark: "each combination against fem.Solve of all its loads together; the earthquake against the direct transient (Newmark)"
simulator:
  G: {label: Factor of G (dead load), min: 0, max: 1.5, default: 1, step: 0.05}
  Q: {label: Factor of Q (live load), min: 0, max: 1.5, default: 0.3, step: 0.05}
  S: {label: Factor of S (snow), min: 0, max: 1.5, default: 0, step: 0.05}
  T: {label: Factor of T (beams +25 °C), min: -1.5, max: 1.5, default: 0, step: 0.05}
  W: {label: Factor of W (wind), min: -1.5, max: 1.5, default: 0, step: 0.05}
  E: {label: Factor of the earthquake (0 without it), min: 0, max: 2, default: 1, step: 0.05}
charts:
  - title: Drift of the roof in the combination
    x: t
    xLabel: t (s)
    yLabel: mm
    series:
      - {y: u, name: "sum of states (3 modes + correction)"}
      - {y: ud, name: "direct transient (Newmark)"}
about: |
  A steel frame of two bays and three storeys under **five load cases** (dead load G, live load Q, snow S, temperature
  T and wind W) and an **earthquake** along the time. `fem.ToViewer(model, {superposition: {...}})` writes all of it in
  **one file**:

  - each load case is a **state**: a whole field for a factor of 1. The stiffness is factorised once for all of them;
  - the first 3 vibration modes are states too, and the **static correction** (what the modes left out give) another;
  - the earthquake is a **history**: the coefficients of those states in each instant, four numbers, and not a field;
  - the combinations multiply cases and histories by factors.

  The viewer adds the states up. When you move a slider, the node **does not send a model**. It sends the factors by
  name, a few numbers: `femResultsModalValues: {G: 1.35, Q: 1.5}`, or with the earthquake
  `femResultsHistory: {states, values, coefficients, base: {G: 1, Q: 0.3}}`, which the bar of the 3D model plays.
  Only the arrows of the cases that act are drawn.

  Only a **linear** model can be added up: `go.fem` refuses plasticity, large displacements or one-way supports here.

  **Benchmark.** The largest moment of the combination, from the states of the file, against `fem.Solve` of those loads
  together. The peak drift of the earthquake against a direct transient of the whole frame.

  **Try:** G 1.35, Q 1.5, S 0.75 and E 0, the usual ultimate limit state. Then W from −1.5 to 1.5.
---*/
function example(p, fem) {
    const bay = 6, h = 3.5, g = 9.81, floors = 3;
    // nodes by floors (0 the ground), three columns; the columns first, then the beams
    const nodes = [], elements = [];
    for (let f = 0; f <= floors; f++) for (let c = 0; c < 3; c++) nodes.push([c * bay, f * h]);
    const columns = [], beams = [], at = (f, c) => 3 * f + c;
    for (let f = 0; f < floors; f++) for (let c = 0; c < 3; c++) columns.push(elements.push([at(f, c), at(f + 1, c)]) - 1);
    for (let f = 1; f <= floors; f++) for (let c = 0; c < 2; c++) beams.push(elements.push([at(f, c), at(f, c + 1)]) - 1);
    const roof = beams.slice(-2), windward = columns.filter((e) => e % 3 === 0), corner = at(floors, 0);
    const factors = { G: p.G, Q: p.Q, S: p.S, T: p.T, W: p.W };
    const frame = {
        problem: "structural", elemType: "FRAME2D", nodes: nodes, elements: elements,
        materials: { steel: { E: 2.1e11, rho: 7850, alpha: 1.2e-5 } },
        sections: { HEB260: { A: 118e-4, Iz: 14920e-8, hy: 0.26, hz: 0.26 }, IPE400: { A: 84.5e-4, Iz: 23130e-8, hy: 0.4, hz: 0.18 } },
        properties: [{ elements: columns, section: "HEB260" }, { elements: beams, section: "IPE400" }],
        supports: [{ nodes: [0, 1, 2], fix: "fixed" }],
    };
    const dead = 20e3, live = 12e3;
    const loads = [
        { elements: "all", gravity: [0, -g], case: "G" },
        { elements: beams, qy: -dead, case: "G" },
        { elements: beams.slice(0, -2), qy: -live, case: "Q" },
        { elements: roof, qy: -5e3, case: "S" },
        { elements: beams, dT: 25, case: "T" },
        { elements: windward, qx: 4e3, case: "W" },
    ];
    const model = {
        ...frame,
        loads: loads,
        loadCases: {
            G: { type: "permanent", label: "Dead load" },
            Q: { type: "variable", label: "Live load", psi0: 0.7, psi2: 0.3 },
            S: { type: "variable", label: "Snow", psi0: 0.5, psi2: 0 },
            T: { type: "variable", label: "Temperature +25 °C", psi0: 0.6, psi2: 0 },
            W: { type: "variable", label: "Wind", psi0: 0.6, psi2: 0 },
        },
        combinations: [
            { name: "now", factors: factors },
            { name: "ULS_live", factors: { G: 1.35, Q: 1.5, S: 0.75, W: 0.9 } },
            { name: "ULS_snow", factors: { G: 1.35, Q: 1.05, S: 1.5, W: 0.9 } },
            { name: "ULS_wind", factors: { G: 1.35, Q: 1.05, S: 0.75, W: 1.5 } },
            { name: "SLS_thermal", factors: { G: 1, Q: 0.7, S: 0.5, T: 1 } },
        ],
    };
    // a synthetic accelerogram: three sines under an envelope, 0.25 g at most, 12 s
    const dtg = 0.02, ag = [];
    for (let i = 0; i <= 600; i++) {
        const t = i * dtg, shape = t < 2 ? t / 2 : t < 6 ? 1 : Math.exp(-0.6 * (t - 6));
        ag.push(0.25 * shape * (0.5 * Math.sin(2 * Math.PI * 1.3 * t) + 0.3 * Math.sin(2 * Math.PI * 2.9 * t + 1) + 0.2 * Math.sin(2 * Math.PI * 5.7 * t + 2)));
    }
    ag[0] = 0;
    const functions = { quake: { type: "table", dt: dtg, v: ag } };
    // the mass of the dead load and of 30 % of the live load
    const masses = [{ elements: beams, mPerLength: dead / g }, { elements: beams.slice(0, -2), mPerLength: (0.3 * live) / g }];
    const damping = { rayleigh: { f1: 1, xi1: 0.05, f2: 10, xi2: 0.05 } };
    const base = { direction: "x", function: "quake", scale: g };
    const view = {
        diagrams: ["N", "Vy", "Mz"],
        animation: { duration: 12, loop: true },
        superposition: {
            dynamics: [{ name: "earthquake", label: "Synthetic earthquake, 0.25 g", analysis: { type: "transient", method: "modal", modes: 3, dt: 0.01, steps: 1200, damping: damping, base: base }, functions: functions, masses: masses, output: { every: 2, history: [{ nodes: corner, fields: ["ux"] }] } }],
            combinations: [{ name: "seismic", label: "G + 0.3·Q + earthquake", factors: { G: 1, Q: 0.3, earthquake: 1 } }],
            show: "seismic",
        },
    };
    let file = null; // what fem.ToViewer writes: the states of the 3D model of the slide
    const saved = () => (file = file || fem.ToViewer(model, view));
    return {
        model: model,
        view: view,
        report: (r) => {
            const x = saved(), meta = x.results.metadata, quake = x.dynamics.earthquake;
            // the largest moment of the static part, adding up the states of the file in the strip of Mz
            const strip = x.results.meshResults.find((m) => m.name.endsWith("_Mz")).resultFields.Bending_Moment_Z.modalValues;
            const act = meta.states.filter((s) => factors[s.name]);
            let Msum = 0;
            for (let i = 0; i < strip.Bending_Moment_Z__1.array.length; i++) {
                let m = 0;
                for (const s of act) m += factors[s.name] * strip["Bending_Moment_Z__" + s.id].array[i];
                Msum = Math.max(Msum, Math.abs(m));
            }
            // the same loads in one analysis, and the direct transient of the whole frame
            const together = fem.Solve({ ...frame, loads: loads.map((l) => { const f = factors[l.case], o = {}; for (const k in l) if (k !== "case") o[k] = k === "gravity" ? l[k].map((v) => v * f) : k === "elements" ? l[k] : l[k] * f; return o; }) });
            const M = Math.max(...together.elements.Mz.map((m) => Math.max(...m.map(Math.abs))));
            const direct = fem.Solve({ ...frame, masses: masses, functions: functions, analysis: { type: "transient", dt: 0.005, steps: 2400, damping: damping, base: base }, output: { every: 4, history: [{ nodes: corner, fields: ["ux"] }] } });
            const h = meta.histories[0], names = meta.states.map((s) => s.name), strips = {}, drift = {};
            for (const s of meta.states) if (s.name in factors) {
                strips[s.name] = strip["Bending_Moment_Z__" + s.id].array.map((v) => digits(v, 7));
                const alone = loads.filter((l) => l.case === s.name).map((l) => { const o = {}; for (const k in l) if (k !== "case") o[k] = l[k]; return o; });
                drift[s.name] = 1e3 * fem.Solve({ ...frame, loads: alone }).nodes.ux[corner];
            }
            const um = quake.history[0].values.map((v) => v[0]), ud = direct.history[0].values.map((v) => v[0]);
            const peak = (list) => Math.max(...list.map(Math.abs));
            const rows = loose([{ q: "Largest moment without the earthquake", v: Msum / 1e3, unit: "kN·m", target: M / 1e3, ref: "fem.Solve of the loads together", tol: 1e-4 }]);
            if (p.E) rows.push({ q: "Peak drift of the roof, earthquake alone", v: (p.E * peak(um)) * 1e3, unit: "mm", target: (p.E * peak(ud)) * 1e3, ref: "direct transient (Newmark)", tol: 0.02 });
            rows.push({ q: "First frequency", v: quake.modes[0].f, unit: "Hz" }, { q: "States in the file", v: meta.states.length }, { q: "Instants of the earthquake", v: meta.histories[0].values.length });
            return {
                rows: rows,
                text: "States: " + meta.states.map((s) => "**" + s.name + "** " + (s.label || "")).join(" · "),
                // what the node keeps, to answer the sliders without solving (precomputedAt)
                data: {
                    kept: {
                        history: { states: h.states.map((id) => names[id - 1]), values: h.values, coefficients: h.coefficients },
                        moments: strips, drift: drift, t: quake.time, u: um.map((v) => digits(v * 1e3, 5)), ud: ud.map((v) => digits(v * 1e3, 5)),
                    },
                },
            };
        },
    };
}

// the sliders, without solving: the factors by name, and the values added up here with what was kept of the states
function precomputedAt(pre, p) {
    const { history, moments, drift, t, u, ud } = pre.data.kept;
    const factors = { G: p.G, Q: p.Q, S: p.S, T: p.T, W: p.W }, names = Object.keys(factors);
    let M = 0;
    for (let i = 0; i < moments.G.length; i++) M = Math.max(M, Math.abs(names.reduce((sum, k) => sum + factors[k] * moments[k][i], 0)));
    const u0 = names.reduce((sum, k) => sum + factors[k] * drift[k], 0), at = (list) => list.map((v) => digits(u0 + p.E * v, 5));
    const curves = { t: t, u: at(u), ud: at(ud) };
    return {
        status: "States of the file added up, nothing solved. Sent: " + (p.E ? "`femResultsHistory`, " + history.states.length + " coefficients in each instant" : "`femResultsModalValues`: `" + JSON.stringify(factors) + "`"),
        message: p.E
            ? {
                femResultsHistory: {
                    name: "earthquake", axis: "time", units: "s", duration: 12, loop: true,
                    states: history.states, values: history.values,
                    coefficients: history.coefficients.map((q) => q.map((x) => digits(p.E * x, 6))), base: factors,
                },
            }
            : { femResultsModalValues: factors },
        rows: [
            { q: "Now: largest moment without the earthquake", v: M / 1e3, unit: "kN·m" },
            { q: "Now: largest drift of the roof", v: Math.max(...curves.u.map(Math.abs)), unit: "mm" },
        ].concat(pre.rows.map((r) => Object.assign({}, r, r.target === undefined ? {} : { q: "At the first values: " + r.q.charAt(0).toLowerCase() + r.q.slice(1) }))),
        data: Object.assign({ kept: undefined }, curves), // (what is kept stays in the node)
    };
}
