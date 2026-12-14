/*---
title: Reduced model (ROM) of a nonlinear analysis
category: Stability and large displacements
shows: "fem.ReducedModel: 25 nonlinear analyses of a strip that bends and twists, as a few fields whose coefficients follow the sliders in milliseconds (precomputed)"
benchmark: "two analyses that are not among the cases; the elastica of a cantilever with a load at its end (Mattiasson 1981)"
precomputed: true
simulator:
  k: {label: "Load at the end, P·L²/EI", min: 0, max: 5, default: 3.2, step: 0.05}
  T: {label: Torque at the end, units: N·m, min: 0, max: 6, default: 2.2, step: 0.1}
charts:
  - title: Deflection of the end
    x: kc
    xLabel: P·L²/EI
    yLabel: Deflection / L
    series:
      - {y: wc, name: Reduced model at this torque}
      - {x: kCases, y: wCases, name: The analyses (all torques), style: scatter}
      - {x: kNow, y: wNow, name: Now, style: scatter}
about: |
  An aluminium strip of 500 × 50 × 2 mm, held at one end, with a load and a torque at the other. It bends by up to 70 % of
  its length and twists, so its analysis is **nonlinear** and the results of the load and of the torque do not add up.
  Solving it at each move of a slider would be too slow.

  **How it works**

  1. When the twin was built, `fem.ReducedModel(cases, {reduction: {tolerance: 0.001}})` solved the strip for 5 loads × 5
     torques. From those 25 results it took the few fields that, added up, give all of them (proper orthogonal
     decomposition, POD), and they were saved in the slide.
  2. With each move of a slider the node only calculates the **coefficients** of those fields,
     `fem.ReducedCoefficients(rom, {k, T})`, an interpolation between the 25 cases, and sends them by name:
     `femResultsModalValues: {pod_1: 0.8, pod_2: …}`. Nothing is solved, and the message has some 200 bytes.
  3. The viewer adds the fields up and shows the displacements and the stresses.

  **How good it is.** There are two errors. The *fields kept* leave out less than 0.1 % of the largest case. The
  *interpolation* is checked by leaving out each case in turn, and here also with two analyses that are not among
  the cases. The table has them all.

  The von Mises stress of a shell does not add up, so it is reduced as one more result: it has an error of its own.

  **Try:** T = 0 with k = 2, the elastica, whose deflection is 0.4935·L; and choose `Shell_Top_Von_Mises` or `Disp_Z` in the
  **FEM** tab of the 3D model. In the same way a twin can follow the sensors of a real structure. With many parameters, the
  coefficients may come from a neural network (an ONNX model of the pipeline) trained with the table `rom.cases`.
---*/
function strip(k, T, fem) {
    const L = 0.5, b = 0.05, t = 0.002, E = 70e9, nx = 24, ny = 4;
    const P = (k * E * b * t * t * t) / 12 / (L * L);
    const loads = [];
    for (let j = 0; j <= ny; j++) {
        const part = j === 0 || j === ny ? 0.5 / ny : 1 / ny; // of the end
        loads.push({ nodes: [j * (nx + 1) + nx], fz: -P * part, mx: T * part });
    }
    return {
        ...fem.Rect({ lx: L, ly: b, nx: nx, ny: ny, elemType: "SHELL3D" }),
        problem: "structural",
        materials: { aluminium: { E: E, nu: 0 } }, // without Poisson effect: the elastica of a beam
        sections: { s: { t: t } },
        supports: [{ nodes: "left", fix: "fixed" }],
        loads: loads,
        analysis: { type: "static", geometry: "nonlinear" },
    };
}

function example(p, fem) {
    const L = 0.5, middle = 2 * 25 + 24; // the node in the middle of the end
    const model = strip(p.k, p.T, fem);
    let x = null;
    return {
        model: model,
        results: ["nodes.uz", "solver"],
        export: () => x,
        report: (r) => {
            const cases = [];
            for (const k of [0, 1.25, 2.5, 3.75, 5])
                for (const T of [0, 1.5, 3, 4.5, 6]) cases.push({ parameters: { k: k, T: T }, model: strip(k, T, fem) });
            x = fem.ReducedModel(cases, { reduction: { tolerance: 0.001 } });
            const rom = x.rom, mesh = x.results.meshResults[0];
            // the points of the file are the nodes, in the order of the elements
            const order = [];
            for (const e of model.elements) for (const n of e) if (!order.includes(n)) order.push(n);
            const tip = rom.states.map((s, i) => mesh.resultFields.Disp_Z.modalValues["Disp_Z__" + (i + 1)].array[order.indexOf(middle)] / L);
            // the largest difference with an analysis, against the largest value
            const against = (k, T, name) => {
                const q = fem.ReducedCoefficients(rom, { k: k, T: T });
                const full = fem.ToViewer(strip(k, T, fem), { animation: false }).results.meshResults[0].resultFields[name].modalValues[name + "__1"].array;
                const fields = rom.states.map((s, i) => mesh.resultFields[name].modalValues[name + "__" + (i + 1)].array);
                let top = 0, off = 0;
                for (let i = 0; i < full.length; i++) {
                    let sum = 0;
                    for (let j = 0; j < fields.length; j++) sum += q[rom.states[j]] * fields[j][i];
                    top = Math.max(top, Math.abs(full[i]));
                    off = Math.max(off, Math.abs(full[i] - sum));
                }
                return (100 * off) / top;
            };
            const at = { k: p.k, T: p.T };
            const deflection = (o) => -deflectionOf(rom, tip, o, fem);
            return {
                rows: [
                    { q: "Deflection / L of the end at the default sliders", v: deflection(at), target: -r.nodes.uz[middle] / L, ref: "its nonlinear analysis", tol: 0.01 },
                    { q: "Deflection / L with k = 2, T = 0", v: deflection({ k: 2, T: 0 }), target: 0.49346, ref: "elastica, Mattiasson 1981", tol: 0.01 },
                    { q: "Largest error of Disp_Z, k = 3.2, T = 2.2", v: against(3.2, 2.2, "Disp_Z"), unit: "%", target: 0, abs: true, tol: 2, ref: "its analysis" },
                    { q: "Largest error of Shell_Top_Von_Mises, k = 3.2, T = 2.2", v: against(3.2, 2.2, "Shell_Top_Von_Mises"), unit: "%", target: 0, abs: true, tol: 5, ref: "its analysis" },
                    { q: "Largest error of Disp_Z, k = 4.4, T = 5.2", v: against(4.4, 5.2, "Disp_Z"), unit: "%", target: 0, abs: true, tol: 2, ref: "its analysis" },
                    { q: "Largest error of Shell_Top_Von_Mises, k = 4.4, T = 5.2", v: against(4.4, 5.2, "Shell_Top_Von_Mises"), unit: "%", target: 0, abs: true, tol: 5, ref: "its analysis" },
                    { q: "Fields kept of 25 analyses", v: rom.states.length },
                    { q: "Error of the fields kept, worst case", v: 100 * rom.error, unit: "%", target: 0, abs: true, tol: 0.1, ref: "tolerance asked" },
                    { q: "Error of the interpolation, leaving out each case", v: 100 * rom.leaveOneOut, unit: "%" },
                ],
                text: "",
                data: { rom: rom, tip: tip },
            };
        },
    };
}

// the deflection of the end, over L: its value in each field by the coefficients
function deflectionOf(rom, tip, at, fem) {
    const q = fem.ReducedCoefficients(rom, at);
    return rom.states.reduce((sum, s, i) => sum + q[s] * tip[i], 0);
}

// What the node does with each move of a slider: the coefficients, and nothing is solved
function precomputedAt(pre, p, fem) {
    const { rom, tip } = pre.data, begin = Date.now();
    const q = fem.ReducedCoefficients(rom, { k: p.k, T: p.T });
    const ms = Date.now() - begin;
    const now = -rom.states.reduce((sum, s, i) => sum + q[s] * tip[i], 0);
    const kc = [], wc = [];
    for (let k = 0; k <= 5; k += 0.25) {
        kc.push(k);
        wc.push(Number((-deflectionOf(rom, tip, { k: k, T: p.T }, fem)).toFixed(5)));
    }
    return {
        status: "Reduced model: " + rom.states.length + " coefficients in " + ms + " ms. Its 25 analyses were made when the twin was built (" + (pre.ms / 1000).toFixed(0) + " s)",
        message: { femResultsModalValues: q },
        rows: [{ q: "Deflection / L of the end now", v: now }].concat(pre.rows),
        data: {
            rom: undefined, tip: undefined, // they stay in the node
            kc: kc, wc: wc, kNow: [p.k], wNow: [now],
            kCases: rom.cases.map((c) => c.parameters.k),
            wCases: rom.cases.map((c) => Number((-c.coefficients.reduce((sum, a, i) => sum + a * tip[i], 0)).toFixed(5))),
        },
    };
}
