/*---
title: Self contact
category: Contact and ground
shows: "a thin square tube crushed along its axis: it folds into plastic lobes that close onto each other (explicit dynamics, plastic shells and their self contact; precomputed)"
benchmark: "mean crushing force of Abramowicz and Jones: Pm = 52.22·M0·(b/t)^(1/3), M0 = fy·t²/4"
precomputed: true
simulator:
  delta: {label: Descent of the head δ, units: mm, min: 0, max: 90, default: 90, step: 1}
charts:
  - title: Crushing force
    x: d
    xLabel: Crushing δ (mm)
    yLabel: Force (kN)
    series:
      - {y: F, name: go.fem (mean over each step)}
      - {y: Pm, name: Mean force of Abramowicz–Jones}
      - {x: dNow, y: FNow, name: The head now, style: scatter}
about: |
  An aluminium tube of square section, 50 × 50 mm, 1.2 mm thick and 150 mm long, held at its foot and pushed down
  by a rigid head until it is 60 % shorter. Its walls buckle near the head, fold outwards and inwards in turn into
  a lobe, and the lobe flattens until its folds press on each other; then the next one forms below it, and so on:
  the progressive crushing of the cover of Belytschko, Liu and Moran's *Nonlinear Finite Elements for Continua and
  Structures*, the way a crash box of a car takes the energy of an impact.

  Everything is nonlinear at once: large rotations (the co-rotational shells), the plasticity of the walls (seven
  points across the thickness at each point of the shell) and the contact of the tube with itself, with friction
  (`{"self": {"elements": "all"}, "friction": 0.2}`): each node against the triangles of the walls within the
  thickness of the shells, wherever they come from.

  **The explicit method.** A crushing like this one is not followed by Newton's method: the folds snap, and the
  contact changes at every moment. go.fem integrates it in time by central differences
  (`"method": "explicit"`), with the mass lumped at the nodes: each substep costs one evaluation of the internal
  forces, without any system to solve, and it is stable below the time a wave takes to cross the smallest element
  (about 2 µs here; the result tells it, `explicit.stable`). The crushing is slow against the tube (a head at 5 m/s
  with the density 100 times that of aluminium, the usual mass scaling of a quasi-static crushing: the kinetic
  energy stays a few percent of the work of the walls). A small dent near the head, 2 % of the thickness, starts
  the first lobe there, as the trigger of a crash box does.

  **Precomputed.** The 8 000 substeps take about 2 minutes, so the analysis was run when this twin was built, and
  its animation saved in the slide with all the results of the shells, frame by frame: their forces and moments in the
  axes of each element (`Shell_Nx'`, `Shell_Mx'`, `Shell_Qx'`…) and the principal ones (`Shell_N1`, `Shell_M1`…), the
  von Mises stress of both faces, `Plastic_Strain` and `Contact_Pressure`. Press
  *Start simulation* and move the slider to lower the head: the tube is shown as it was at that descent, with its
  force and the energy absorbed until then. The bar of the 3D model plays the whole crushing.

  **Benchmark.** The mean force of a square tube that folds in this way (Abramowicz and Jones, *Int. J. Impact
  Engng.* 2, 1984, with the effective crushing distance): Pm = 52.22·M0·(b/t)^(1/3), M0 = σ0·t²/4 the fully
  plastic moment of the wall; σ0 is here the yield stress (the material hardens a little more, and the theory
  has its scatter: within 25 %). The force peaks at each new lobe and falls as it folds, around Pm.
---*/
function example(p, fem) {
    const b = 0.05, L = 0.15, t = 0.0012; // m
    const perSide = 16, along = 48; // elements along each side and along the tube
    const E = 70e9, fy = 200e6, rho = 2700 * 100; // the density with mass scaling (see About)
    const crush = 0.6 * L, speed = 5; // m, m/s
    const T = crush / speed, steps = 60, frames = 31;
    const around = 4 * perSide;
    const nodes = [];
    for (let j = 0; j <= along; j++) {
        const z = (L * j) / along;
        for (let i = 0; i < around; i++) {
            const side = Math.floor(i / perSide), s = (i % perSide) / perSide;
            let x = [-b / 2 + b * s, b / 2, b / 2 - b * s, -b / 2][side];
            let y = [-b / 2, -b / 2 + b * s, b / 2, b / 2 - b * s][side];
            // the trigger: the faces bulge in and out near the head, alternately
            const down = L - z;
            let w = down < 0.3 * L ? 0.02 * t * Math.sin(Math.PI * s) * Math.cos((Math.PI * down) / (0.1 * L)) : 0;
            if (side % 2 === 1) w = -w;
            if (side === 0) y -= w;
            else if (side === 1) x += w;
            else if (side === 2) y += w;
            else x -= w;
            nodes.push([x, y, z]);
        }
    }
    const elements = [];
    for (let j = 0; j < along; j++) {
        for (let i = 0; i < around; i++) {
            const a = j * around + i, c = j * around + ((i + 1) % around);
            if ((i + j) % 2 === 0) elements.push([a, c, c + around], [a, c + around, a + around]);
            else elements.push([a, c, a + around], [c, c + around, a + around]);
        }
    }
    const foot = [], head = [];
    for (let i = 0; i < around; i++) {
        foot.push(i);
        head.push(along * around + i);
    }
    // the motion of the head: its speed reached smoothly in the first 8 % of the time, then constant
    const tr = 0.08 * T;
    const motion = (time) => (time < tr ? (time * time) / (2 * tr) : time - tr / 2) / (T - tr / 2);
    const ft = [], fv = [];
    for (let i = 0; i <= 16; i++) {
        ft.push((tr * i) / 16);
        fv.push(motion((tr * i) / 16));
    }
    ft.push(T);
    fv.push(1);
    const dt = T / steps, instants = [];
    for (let i = 0; i < frames; i++) instants.push(Math.round((i * steps) / (frames - 1)) * dt);
    const model = {
        problem: "structural", elemType: "SHELL3D", nodes: nodes, elements: elements,
        materials: { aluminium: { E: E, nu: 0.3, rho: rho } },
        sections: { wall: { t: t } },
        properties: [{ elements: "all", plasticity: { fy: fy, hardening: 140e6 } }],
        supports: [
            { nodes: foot, fix: "fixed" },
            { nodes: head, fix: { ux: 0, uy: 0, uz: -crush, rx: 0, ry: 0, rz: 0 } },
        ],
        contacts: [{ self: { elements: "all" }, friction: 0.2 }],
        functions: { head: { type: "table", t: ft, v: fv } },
        analysis: { type: "transient", geometry: "nonlinear", method: "explicit", dt: dt, steps: steps, motion: "head" },
        output: { history: [{ nodes: [head[0]], fields: ["uz"] }], fields: instants },
    };
    return {
        model: model,
        // the instants of the frames are those kept (output.fields): the export takes the run just made
        view: { animation: { frames: frames } },
        results: ["explicit", "energy", "contact", "plastic", "time", "solver"],
        report: (r) => {
            const x = r.explicit;
            const d = [], F = [], Pm = [];
            let work = 0, peak = 0;
            for (let i = 0; i < r.time.length; i++) {
                d.push(Number((motion(r.time[i]) * crush * 1000).toFixed(3)));
                F.push(Number((-x.drive[i][2] / 1000).toFixed(3)));
                peak = Math.max(peak, F[i]);
                if (i > 0) work += ((F[i] + F[i - 1]) / 2) * (d[i] - d[i - 1]); // kN·mm = J
            }
            const M0 = (fy * t * t) / 4;
            const pm = (52.22 * M0 * Math.cbrt(b / t)) / 1000; // kN
            for (let i = 0; i < d.length; i++) Pm.push(Number(pm.toFixed(3)));
            const mean = work / d[d.length - 1];
            const e = r.energy, last = e.kinetic.length - 1;
            const self = r.contact.pairs[0];
            return {
                rows: [
                    { q: "Crushing", v: d[d.length - 1], unit: "mm" },
                    { q: "Mean crushing force", v: mean, unit: "kN", target: pm, ref: "Abramowicz–Jones 1984", tol: 0.25 },
                    { q: "Peak force (the first lobe)", v: peak, unit: "kN" },
                    { q: "Energy absorbed", v: work, unit: "J" },
                    { q: "Kinetic / internal energy at the end", v: (100 * e.kinetic[last]) / e.strain[last], unit: "%" },
                    { q: "Balance of energy (error)", v: 100 * e.balance, unit: "%" },
                    { q: "Self contact: points pressing at the end", v: self.active },
                    { q: "Largest plastic strain", v: r.plastic.maxPlasticStrain },
                    { q: "Substep (stable step)", v: x.dt * 1e6, unit: "µs (" + (x.stable * 1e6).toFixed(2) + ")" },
                    { q: "Substeps", v: x.substeps * (r.time.length - 1) },
                ],
                text: "Precomputed when the twin was built: " + (x.substeps * (r.time.length - 1)) + " substeps of " +
                    (x.dt * 1e6).toFixed(2) + " µs. Play the animation with the bar of the 3D model.",
                data: { d: d, F: F, Pm: Pm, time: r.time },
            };
        },
    };
}

// The run at the descent of the slider: between two of its steps, linearly
function precomputedAt(pre, p) {
    const { d, F, time } = pre.data, last = d.length - 1;
    const delta = Math.min(d[last], Math.max(0, p.delta));
    let i = 0, work = 0; // kN·mm = J
    while (i < last - 1 && d[i + 1] < delta) {
        work += ((F[i] + F[i + 1]) / 2) * (d[i + 1] - d[i]);
        i++;
    }
    const s = (delta - d[i]) / (d[i + 1] - d[i]);
    const force = F[i] + s * (F[i + 1] - F[i]);
    work += ((F[i] + force) / 2) * (delta - d[i]);
    return {
        time: time[i] + s * (time[i + 1] - time[i]),
        rows: [
            { q: "Descent of the head now", v: delta, unit: "mm" },
            { q: "Force now", v: force, unit: "kN" },
            { q: "Energy absorbed until now", v: work, unit: "J" },
            { q: "Mean force until now", v: delta > 0 ? work / delta : 0, unit: "kN" },
        ].concat(pre.rows.map((row, k) => (k === 0 ? Object.assign({}, row, { q: "Whole run: crushing" }) : row))),
        data: { dNow: [delta], FNow: [force] },
    };
}
