// CANTILEVER IN PLANE STRESS · 3-node triangles (TR03) with go.fem, as in the FEM Lab
// In: the values of the simulator of frame 12 (t, h, L, E, q). Out: what its panels draw (dtm2sim.cantilever.…) and
// the live 3D model (femModelUpdate), with the scope ("$slide") of that frame.
// Units: t in mm, h and L in m, E in GPa, q in kN/m (per unit length of the right edge: P = q·h).
const NY = 10; // cells in the depth; along, those that leave them almost square (from 12 to 100)
const NU = 0.3;

// THE MESH: structured "in a cross". Each rectangular cell is split into 4 triangles with a node at its centre, so the
// mesh is symmetric and each node of the boundary touches the same number of triangles: the stresses (constant in each
// triangle and averaged at the nodes) come out smooth, without the waves of alternating diagonals.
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
            elements.push([a, b, c], [b, d, c], [d, e, c], [e, a, c]); // anticlockwise
        }
    }
    return { elemType: "TR03", nodes: nodes, elements: elements, sets: { left: left, right: right } };
}

// THE MODEL: a rectangle L × h of triangles, fixed on the left, with a vertical q on the right edge
function modelOf(p, fem) {
    const t = p.t / 1000, h = p.h, L = p.L, E = p.E * 1e9, q = p.q * 1000;
    const NX = Math.min(100, Math.max(12, Math.round((NY * L) / h)));
    return Object.assign(crossMesh(L, h, NX, NY), {
        problem: "structural",
        planeType: "planeStress",
        materials: { m: { E: E, nu: NU } },
        sections: { s: { t: t } },
        supports: [{ nodes: "left", fix: "fixed" }],
        loads: [{ boundary: "right", qy: -q }], // N/m of edge
    });
}

function calculate(msg) {
    const p = msg.payload;
    // only the simulator of the cantilever (the bar examples carry neither h nor E)
    if (p.h === undefined || p.E === undefined) return null;
    const { fem } = Go().All();
    const t = p.t / 1000, h = p.h, L = p.L, E = p.E * 1e9, q = p.q * 1000;
    const model = modelOf(p, fem);

    // 2. SOLVE: K u = f, the minimum of Π(u) = ½ uᵀK u − fᵀu
    const r = fem.Solve(model);
    const nodes = model.nodes;
    const ux = r.nodes.ux, uy = r.nodes.uy;

    // deflection at the tip: the node of the right edge at mid-height
    let tip = 0, norm2 = 0, W = 0;
    const right = [];
    for (let i = 0; i < nodes.length; i++) {
        norm2 += ux[i] * ux[i] + uy[i] * uy[i];
        if (Math.abs(nodes[i][0] - L) < 1e-9) right.push(i);
    }
    right.sort((a, b) => nodes[a][1] - nodes[b][1]);
    let best = Infinity;
    for (const i of right) {
        const d = Math.abs(nodes[i][1] - h / 2);
        if (d < best) { best = d; tip = uy[i]; }
    }
    // work of the loads at equilibrium, W* = fᵀu* (q constant and u linear on each side of the edge)
    for (let k = 0; k + 1 < right.length; k++) {
        const a = right[k], b = right[k + 1];
        W += -q * (nodes[b][1] - nodes[a][1]) * (uy[a] + uy[b]) / 2;
    }
    const U = Math.sqrt(norm2); // |u*| in m
    const Pi = -W / 2; //          Π* = −½ fᵀu* = −U*  (J)

    // 3. Π ALONG THE DIRECTION OF THE SOLUTION: u = s·û, û = u*/|u*|
    //    Π(s) = ½ s² ûᵀK û − s ûᵀf = ½ W*(s/|u*|)² − W*(s/|u*|): a parabola with its minimum at s = |u*|, Π = Π*
    const s = [], pis = [];
    for (let k = 0; k <= 60; k++) {
        const x = (2 * k) / 60; // from 0 to 2|u*|
        s.push(x * U * 1000);
        pis.push(0.5 * W * x * x - W * x);
    }

    // 4. BEAM THEORY, to compare: P = q·h, I = t h³/12, bending (Euler–Bernoulli) + shear (Timoshenko)
    const P = q * h, I = (t * h * h * h) / 12, G = E / (2 * (1 + NU)), A = t * h;
    const bending = (P * L * L * L) / (3 * E * I);
    const shear = (P * L) / ((5 / 6) * G * A);
    const beam = bending + shear;

    let live = null, warning = "";
    try {
        live = fem.ViewerUpdate(model); // the viewer changes the geometry and the colours with each message
    } catch (e) {
        warning = "⚠️ live 3D: " + e.message;
    }
    const sMax = r.summary && r.summary.max && r.summary.max.vonMises ? r.summary.max.vonMises.value : null;
    return {
        topic: msg.topic,
        payload: {
            $slide: p.$slide,
            ...(live ? { femModelUpdate: live } : {}),
            cantilever: finite({
                deflection: -tip * 1000, //                 mm (downwards, positive)
                beamEB: bending * 1000, //                  mm
                beamT: beam * 1000, //                      mm
                error: beam > 0 ? 100 * (-tip / beam - 1) : 0, // % against Timoshenko (without load, 0)
                P: P / 1000, //                             kN
                Pi: Pi, //                                  J
                U: U * 1000, //                             |u*| in mm
                W: W, //                                    J
                vonMises: sMax === null ? null : sMax / 1e6, // MPa
                elements: model.elements.length,
                dof: 2 * nodes.length,
                s: s, //                                    mm
                pis: pis, //                                J
                sMin: [U * 1000],
                piMin: [Pi],
                ms: r.timeMs,
                warning: warning,
            }),
        },
    };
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
