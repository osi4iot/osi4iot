// WALL OF A FURNACE THAT HEATS UP · transient thermomechanical problem, one-way coupling (go.fem)
// In: the values of the simulator of the frame of the wall (sim2dtm): Th, e, hi, tshow. Out: what its panels draw
// (dtm2sim.wall.…) and the live 3D model (femModelUpdate) at the instant tshow, with the scope ("$slide") of that frame.
//
// A slice of the wall, which is long (plane strain): x goes across the thickness e (x = 0, the face of the furnace) and
// y is the height of a piece H = 4e. On the inner face, convection with the gas of the furnace, which rises from 20 °C
// to Th in 2 hours; on the outer one, convection with the air at 20 °C. Top and bottom, adiabatic: the temperature only
// changes with x. Statically determinate supports (a pin and a roller at the bottom): the wall can lengthen and bend
// freely, so there are no reactions; the stresses are only those of the non-linear part of the temperature profile.
//
// Each time step: C·Ṫ + K_T·T = F (θ method, θ = 1)  →  ΔT = T − 20 °C  →  K a = f_ε  →  σ = D (B a − ε⁰)
// Units: Th in °C, e in m, hi in W/m²K, tshow in hours. Stresses in MPa.

// Refractory concrete
const MAT = { E: 25e9, nu: 0.2, alpha: 8e-6, k: 1.2, rho: 2200, c: 1000 };
const H_OUT = 10; //        W/m²K, outside air
const T_AIR = 20; //        °C, outside air and initial temperature (and the reference one, without stresses)
const T_RAMP = 2; //        h the furnace takes to reach Th
const DURATION = 48; //     h simulated
const DT = 0.5; //          h, time step
const NX = 16, NY = 64; //  cells: 16 across the thickness, 64 along the height H = 4e
const PROFILES = [1, 3, 6, 12, 24, 48]; // h, the temperature profiles of the chart

function crossMesh(L, h, nx, ny) {
    const nodes = [], elements = [], left = [], right = [];
    const corner = (i, j) => j * (nx + 1) + i;
    for (let j = 0; j <= ny; j++) {
        for (let i = 0; i <= nx; i++) {
            nodes.push([(L * i) / nx, (h * j) / ny]);
            if (i === 0) left.push(corner(i, j));
            if (i === nx) right.push(corner(i, j));
        }
    }
    for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
            const c = nodes.length;
            nodes.push([(L * (i + 0.5)) / nx, (h * (j + 0.5)) / ny]);
            const a = corner(i, j), b = corner(i + 1, j), d = corner(i + 1, j + 1), e = corner(i, j + 1);
            elements.push([a, b, c], [b, d, c], [d, e, c], [e, a, c]);
        }
    }
    return { elemType: "TR03", nodes: nodes, elements: elements, sets: { inner: left, outer: right, A: [corner(0, 0)], B: [corner(nx, 0)] } };
}

function instant(p) {
    return Math.min(DURATION, Math.max(DT, Math.round(p.tshow / DT) * DT)); // h, on a step
}

// THE ROW AT MID-HEIGHT: its nodes (corners), from the face of the furnace to the outer one, and the triangles that
// touch each. The stress of a node is the mean of that of its triangles (in TR03 it is constant in each), so with the
// history of those triangles one has that of the nodes at all the steps, without asking for the whole fields of the wall.
function middleRow() {
    const jm = NY / 2, nodes = [], touch = [];
    for (let i = 0; i <= NX; i++) {
        nodes.push(jm * (NX + 1) + i);
        touch.push([]);
    }
    const tri = (i, j, k) => 4 * (j * NX + i) + k; // k: 0 bottom, 1 right, 2 top, 3 left
    for (let i = 0; i < NX; i++) {
        // the cell above the row: its bottom triangle touches both nodes; the left one, node i; the right one, node i + 1
        touch[i].push(tri(i, jm, 0), tri(i, jm, 3));
        touch[i + 1].push(tri(i, jm, 0), tri(i, jm, 1));
        // the one below: its top triangle touches both; the right one, node i + 1; the left one, node i
        touch[i].push(tri(i, jm - 1, 2), tri(i, jm - 1, 3));
        touch[i + 1].push(tri(i, jm - 1, 2), tri(i, jm - 1, 1));
    }
    // and, for the history of the stress, the bottom triangle of the cell above, at the face of the furnace, the centre
    // and the outer face
    const history = [tri(0, jm, 0), tri(NX / 2, jm, 0), tri(NX - 1, jm, 0)];
    return { nodes: nodes, touch: touch, history: history, elements: [...new Set(touch.flat())] };
}

function modelOf(p) {
    const e = p.e, H = 4 * e;
    const mesh = crossMesh(e, H, NX, NY);
    const row = middleRow();
    return Object.assign(mesh, {
        problem: "thermomechanical",
        planeType: "planeStrain",
        materials: { m: MAT },
        sections: { s: { t: 1 } },
        supports: [{ nodes: "A", fix: "pinned" }, { nodes: "B", fix: ["uy"] }],
        functions: { furnace: { type: "table", t: [0, T_RAMP * 3600], v: [T_AIR / p.Th, 1] } },
        loads: [
            { boundary: "inner", h: p.hi, Tinf: p.Th, function: "furnace" },
            { boundary: "outer", h: H_OUT, Tinf: T_AIR },
        ],
        analysis: { type: "thermomechanical", dt: DT * 3600, steps: Math.round(DURATION / DT), theta: 1, T0: T_AIR, Tref: T_AIR },
        output: {
            every: 1,
            history: [
                { nodes: row.nodes, fields: ["T"] },
                { elements: row.elements, fields: ["syy"] },
            ],
            fields: "none",
        },
    });
}

function viewerOptions(p) {
    return { time: instant(p) * 3600 };
}

// THE HISTORY, CACHED: it depends on Th, e and hi, not on the instant shown t, so moving t only makes the 3D again. The
// variables outside calculate() last between messages (each Function node has several copies of the script, and each
// fills its own); the last 8 combinations are kept.
const histories = new Map();
function historyOf(fem, p) {
    const key = JSON.stringify([p.Th, p.e, p.hi]);
    if (histories.has(key)) {
        const value = histories.get(key);
        histories.delete(key); // the one used, at the end: the one that leaves is the one unused for longest
        histories.set(key, value);
        return value;
    }
    const model = modelOf(p);
    const r = fem.Solve(model, { results: ["history", "time"] }); // only what is read: it is faster
    const row = middleRow();
    const series = (field) => (r.history || []).find((s) => s.field === field);
    const hT = series("T"), hS = series("syy");
    // the history gives its nodes and elements in order (nodes, elements): where each is in its values
    const inT = row.nodes.map((n) => hT.nodes.indexOf(n));
    const inS = (el) => hS.elements.indexOf(el);
    const touch = row.touch.map((l) => l.map(inS));
    // T and σy (MPa) of the nodes of the row at each step; σy, the mean of its triangles
    const T = hT.values.map((v) => inT.map((k) => v[k]));
    const syy = hS.values.map((v) => touch.map((l) => l.reduce((s, k) => s + v[k], 0) / l.length / 1e6));
    const sElem = row.history.map(inS);
    const value = { t: r.time.map((t) => t / 3600), T: T, syy: syy, sElem: hS.values.map((v) => sElem.map((k) => v[k] / 1e6)), ms: r.timeMs, elements: model.elements.length, nodes: model.nodes.length, steps: model.analysis.steps, x: row.nodes.map((i) => model.nodes[i][0] * 100) };
    histories.set(key, value);
    if (histories.size > 8) histories.delete(histories.keys().next().value);
    return value;
}

function calculate(msg) {
    const p = msg.payload;
    if (p.Th === undefined) return null; // only the simulator of the wall
    const { fem } = Go().All();
    const h = historyOf(fem, p);
    const e = p.e;
    const step = (hours) => Math.min(h.t.length - 1, Math.max(0, Math.round(hours / DT)));

    // the profiles at the instants asked for
    const profiles = {};
    for (const hh of PROFILES) profiles["T" + hh] = h.T[step(hh)];
    const tv = instant(p);
    const T = h.T[step(tv)], syy = h.syy[step(tv)];

    // THE THEORY (free plate): σ = −Eα/(1−ν)·[T − T̄ − 12 (x − e/2)/e³ ∫ T (x − e/2) dx]  (it removes the linear part of T)
    const theory = [];
    let m0 = 0, m1 = 0;
    for (let k = 0; k < NX; k++) {
        const xa = (e * k) / NX, xb = (e * (k + 1)) / NX, ta = T[k], tb = T[k + 1];
        m0 += ((ta + tb) / 2) * (xb - xa);
        // ∫ T (x − e/2) dx with T linear on the stretch (exact)
        const ca = xa - e / 2, cb = xb - e / 2, lx = xb - xa;
        m1 += (lx / 6) * (ta * (2 * ca + cb) + tb * (ca + 2 * cb));
    }
    const Tm = m0 / e, g = (12 * m1) / (e * e * e);
    const factor = (MAT.E * MAT.alpha) / (1 - MAT.nu) / 1e6;
    for (let k = 0; k <= NX; k++) theory.push(-factor * (T[k] - Tm - g * ((e * k) / NX - e / 2)));

    // histories: temperatures of the faces and of the centre, and σy next to the face of the furnace, at the centre and outside
    const col = (rows, k) => rows.map((v) => v[k]);
    const out = {
        x: h.x,
        ...profiles,
        T: T,
        syy: syy,
        theory: theory,
        t: h.t,
        Tin: col(h.T, 0), Tmid: col(h.T, NX / 2), Tout: col(h.T, NX),
        sIn: col(h.sElem, 0), sMid: col(h.sElem, 1), sOut: col(h.sElem, 2),
        tshow: tv,
        tshowX: [tv, tv],
        tshowY: [T_AIR, p.Th],
        TinV: T[0],
        ToutV: T[NX],
        sInV: syy[0],
        sMaxV: Math.max(...syy),
        sMinV: Math.min(...syy),
        theoryInV: theory[0],
        elements: h.elements,
        dof: 3 * h.nodes,
        steps: h.steps,
        ms: h.ms,
        warning: "",
    };
    let live = null;
    try {
        live = fem.ViewerUpdate(modelOf(p), viewerOptions(p));
    } catch (err) {
        out.warning = "⚠️ live 3D: " + err.message;
    }
    return { topic: msg.topic, payload: { $slide: p.$slide, ...(live ? { femModelUpdate: live } : {}), wall: finite(out) } };
}

function finite(o) {
    if (typeof o === "number") return isFinite(o) ? o : null;
    if (Array.isArray(o)) return o.map(finite);
    if (o && typeof o === "object") {
        const out = {};
        for (const k in o) out[k] = finite(o[k]);
        return out;
    }
    return o;
}

function process(msg) {
    return calculate({ topic: msg.topic, payload: msg.payload });
}
