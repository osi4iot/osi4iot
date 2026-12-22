// THERMAL STRAINS IN PLANE STRESS · 3-node triangles (TR03) with go.fem
// In: the values of the simulators of frames 9, 10 and 11 (sim2dtm). Out: what their panels draw (dtm2sim.plate.…)
// and the live 3D model (femModelUpdate), with the scope ("$slide") of the frame that asked for it.
// Each simulator is told by its parameters:
//   a) statically determinate, uniform ΔT ..... dT, alpha, E, L, h
//   b) statically indeterminate, uniform ΔT ... the same and "support" (0: sliders at the ends, 1: fixed ends)
//   c) statically determinate, hotter core .... dTn (ΔT of the core), b (side of the core / L), alpha, E
// Units: ΔT in °C, alpha in 10⁻⁶/°C, E in GPa, L, h in m. Stresses in MPa, reactions in kN, displacements in mm.
const NU = 0.3;
const THICKNESS = 0.1; // m (thickness of the plate)

// THE MESH: structured "in a cross" (4 triangles per cell with a node at its centre): smooth and symmetric stresses
function crossMesh(L, h, nx, ny) {
    const nodes = [], elements = [], left = [], right = [], bottom = [];
    const corner = (i, j) => j * (nx + 1) + i;
    for (let j = 0; j <= ny; j++) {
        for (let i = 0; i <= nx; i++) {
            nodes.push([(L * i) / nx, (h * j) / ny]);
            if (i === 0) left.push(corner(i, j));
            if (i === nx) right.push(corner(i, j));
            if (j === 0) bottom.push(corner(i, j));
        }
    }
    for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
            const c = nodes.length;
            nodes.push([(L * (i + 0.5)) / nx, (h * (j + 0.5)) / ny]);
            const a = corner(i, j), b = corner(i + 1, j), d = corner(i + 1, j + 1), e = corner(i, j + 1);
            elements.push([a, b, c], [b, d, c], [d, e, c], [e, a, c]); // anticlockwise
        }
    }
    return {
        elemType: "TR03", nodes: nodes, elements: elements,
        sets: { left: left, right: right, bottom: bottom, A: [corner(0, 0)], B: [corner(nx, 0)] },
        nx: nx, ny: ny,
    };
}

function caseOf(p) {
    if (p.Th !== undefined) return null; //   the wall of the furnace (another node)
    if (p.dTn !== undefined) return "c";
    if (p.support !== undefined) return "b";
    if (p.dT !== undefined && p.L !== undefined) return "a";
    return null;
}

// THE MODEL of each case
function caseModel(p, fem) {
    const kase = caseOf(p);
    const E = p.E * 1e9, alpha = p.alpha * 1e-6;
    let L, h, nx, ny;
    if (kase === "c") {
        L = 1; h = 1; nx = 20; ny = 20;
    } else {
        L = p.L; h = p.h; ny = 6;
        nx = Math.min(80, Math.max(8, Math.round((ny * L) / h)));
    }
    const mesh = crossMesh(L, h, nx, ny);
    let supports, loads;
    if (kase === "b") {
        supports = p.support >= 0.5
            ? [{ nodes: "left", fix: "fixed" }, { nodes: "right", fix: "fixed" }] // fixed ends: 4 more DOF per edge node
            : [{ nodes: "left", fix: ["ux"] }, { nodes: "right", fix: ["ux"] }, { nodes: "A", fix: ["uy"] }]; // sliders
    } else {
        // statically determinate: a pin at A (bottom left) and a roller at B (bottom right): 3 reactions
        supports = [{ nodes: "A", fix: "pinned" }, { nodes: "B", fix: ["uy"] }];
    }
    if (kase === "c") {
        // a centred square core of side b·L with ΔT = dTn; the rest at ΔT = 0 (the transition takes a row of triangles)
        const half = (p.b * L) / 2 + 1e-9, inside = [];
        mesh.nodes.forEach((n, i) => {
            if (Math.abs(n[0] - L / 2) <= half && Math.abs(n[1] - h / 2) <= half) inside.push(i);
        });
        mesh.sets["core"] = inside; // a set of its own, besides those of fem.Rect
        loads = inside.length ? [{ nodes: "core", dT: p.dTn }] : [];
    } else {
        loads = [{ nodes: "all", dT: p.dT }];
    }
    const model = Object.assign({}, mesh, {
        problem: "structural",
        planeType: "planeStress",
        materials: { m: { E: E, nu: NU, alpha: alpha } },
        sections: { s: { t: THICKNESS } },
        supports: supports,
        loads: loads,
    });
    delete model.nx;
    delete model.ny;
    return { model: model, L: L, h: h, nx: nx, ny: ny, kase: kase };
}

// Colour scale of b and c: the stress the solid would have with its expansion prevented, E·α·ΔT. In case a the
// stresses are zero (what the mesh gives is numerical noise, of the order of 1e-5 Pa): ±1 Pa, all the colour of zero
function scale(p) {
    if (caseOf(p) === "a") return { Stress_Sx: [-1, 1], Stress_Sy: [-1, 1], Stress_Txy: [-1, 1], Von_Mises: [0, 1] };
    const dT = p.dTn !== undefined ? p.dTn : p.dT;
    const S = Math.max(1e5, Math.abs(p.E * 1e9 * p.alpha * 1e-6 * dT));
    return { Stress_Sx: [-S, S], Stress_Sy: [-S, S], Von_Mises: [0, S] };
}

function viewerOptions(p) {
    return { range: scale(p) };
}

function calculate(msg) {
    const p = msg.payload;
    const kase = caseOf(p);
    if (!kase) return null;
    const { fem } = Go().All();
    const { model, L, h, nx, ny } = caseModel(p, fem);
    const E = p.E * 1e9, alpha = p.alpha * 1e-6;
    const r = fem.Solve(model);
    const N = model.nodes, ux = r.nodes.ux, uy = r.nodes.uy, sxx = r.nodes.sxx, syy = r.nodes.syy;
    const corner = (i, j) => j * (nx + 1) + i;

    // reactions: their sums and the largest
    let Rx = 0, Ry = 0, Rmax = 0, Rleft = 0;
    for (const k in r.reactions.fx || {}) {
        const v = r.reactions.fx[k];
        Rx += v; Rmax = Math.max(Rmax, Math.abs(v));
        if (Math.abs(N[k][0]) < 1e-9) Rleft += v;
    }
    for (const k in r.reactions.fy || {}) {
        const v = r.reactions.fy[k];
        Ry += v; Rmax = Math.max(Rmax, Math.abs(v));
    }

    // the extreme stresses at the nodes
    let sMin = 0, sMax = 0, vm = 0;
    for (let i = 0; i < N.length; i++) {
        sMin = Math.min(sMin, sxx[i], syy[i]);
        sMax = Math.max(sMax, sxx[i], syy[i]);
        vm = Math.max(vm, r.nodes.vonMises[i]);
    }

    // a cut: at mid-height (a, b) or vertical through the centre (c), with its resultant N = ∫σx t ds
    const cut = { s: [], sxx: [], syy: [] };
    let resultant = 0, tension = 0;
    if (kase === "c") {
        for (let j = 0; j <= ny; j++) {
            const i = corner(nx / 2, j);
            cut.s.push(N[i][1]); cut.sxx.push(sxx[i] / 1e6); cut.syy.push(syy[i] / 1e6);
        }
    } else {
        for (let i = 0; i <= nx; i++) {
            const k = corner(i, ny / 2);
            cut.s.push(N[k][0]); cut.sxx.push(sxx[k] / 1e6); cut.syy.push(syy[k] / 1e6);
        }
    }
    // the resultant on the vertical cut x = L/2 (if nx is odd, the nearest)
    {
        const ic = Math.round(nx / 2);
        for (let j = 0; j < ny; j++) {
            const a = corner(ic, j), b = corner(ic, j + 1);
            const dy = N[b][1] - N[a][1];
            resultant += ((sxx[a] + sxx[b]) / 2) * dy * THICKNESS;
            tension += ((Math.max(sxx[a], 0) + Math.max(sxx[b], 0)) / 2) * dy * THICKNESS;
        }
    }
    let centre = (() => {
        const i = corner(Math.round(nx / 2), Math.round(ny / 2));
        return { sxx: sxx[i], syy: syy[i] };
    })();

    const dT = kase === "c" ? p.dTn : p.dT;
    // what is numerical noise (≈ 1e-12 of the scale) is sent as 0, so that "−0.00" is not read
    const scaleS = Math.abs(E * alpha * dT) + 1, scaleR = scaleS * h * THICKNESS + 1;
    const clean = (v, ref) => (Math.abs(v) < 1e-9 * ref ? 0 : v);
    Rx = clean(Rx, scaleR); Ry = clean(Ry, scaleR); Rmax = clean(Rmax, scaleR); Rleft = clean(Rleft, scaleR);
    sMin = clean(sMin, scaleS); sMax = clean(sMax, scaleS); vm = clean(vm, scaleS);
    centre.sxx = clean(centre.sxx, scaleS); centre.syy = clean(centre.syy, scaleS);
    resultant = clean(resultant, scaleR);
    const free = alpha * dT; //                                free thermal strain
    const prevented = -E * alpha * dT; //                      σ with the expansion prevented in one direction
    const out = {
        case: kase,
        dLfem: ux[corner(nx, 0)] * 1000, //                     mm, elongation (A fixed)
        dLtheory: free * L * 1000, //                           mm, αΔT·L
        dhfem: uy[corner(0, ny)] * 1000, //                     mm
        dhtheory: free * h * 1000, //                           mm
        sxxC: centre.sxx / 1e6, //                              MPa, at the centre
        syyC: centre.syy / 1e6,
        sTheory: prevented / 1e6, //                            MPa, −EαΔT
        sMin: sMin / 1e6, sMax: sMax / 1e6, vonMises: vm / 1e6,
        Rx: Rx / 1000, Ry: Ry / 1000, Rmax: Rmax / 1000, //     kN
        Rleft: Rleft / 1000, //                                 kN, the one that pushes the left end
        RleftTheory: (-prevented * h * THICKNESS) / 1000, //    kN, EαΔT·h·t
        resultant: resultant / 1000, //                         kN, on the cut x = L/2
        tension: tension / 1000, //                             kN, the part in tension of that cut
        cut: cut,
        elements: model.elements.length,
        dof: 2 * N.length,
        ms: r.timeMs,
        warning: "",
    };
    let live = null;
    try {
        live = fem.ViewerUpdate(model, viewerOptions(p));
    } catch (e) {
        out.warning = "⚠️ live 3D: " + e.message;
    }
    return { topic: msg.topic, payload: { $slide: p.$slide, ...(live ? { femModelUpdate: live } : {}), plate: finite(out) } };
}

// JSON does not take NaN nor Infinity: a number that is not finite is sent as null (the Publish would fail with it)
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

// for the initial 3D model (fem_viewer, when the zip is built)
function viewerModel(p, fem) {
    return caseModel(p, fem).model;
}
