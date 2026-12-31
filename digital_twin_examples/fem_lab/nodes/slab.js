// SLAB · a mixed mesh: a SHELL3D slab on four columns and FRAME3D edge beams, which share their nodes, and an elastic
// foundation of the columns (springs): from almost pinned to almost fixed

// THE CURVE AND THE FIXED CASE, CACHED: they are 14 solutions that do not depend on the foundation (logK), the slider
// that moves in this slide. They are kept by the other values, and moving it only solves the model of that kθ.
// The variables outside calculate() last between messages (each Function node has several copies of the script, and
// each fills its own); the last 8 combinations are kept.
const curves = new Map();
function cachedBy(key, compute) {
    if (curves.has(key)) {
        const value = curves.get(key);
        curves.delete(key); // the one used, at the end: the one that leaves is the one unused for longest
        curves.set(key, value);
        return value;
    }
    const value = compute();
    curves.set(key, value);
    if (curves.size > 8) curves.delete(curves.keys().next().value);
    return value;
}

function calculate(msg) {
    const p = msg.payload;
    // (each button of the slide launches an Action node: this one is of Save in 3D)
    const save = !!p.action && p.action.name === "save_slab";
    const { fem } = Go().All();

    // The slab: a rectangle of shells at the height H (fem.Rect gives its nodes, triangles and edges), in cells of 0.5 m
    // or larger, so that there are no more than about 120 (the live 3D fits in a message), and an even number per side
    // (a node in the middle)
    const cell = Math.max(0.5, Math.sqrt((p.lx * p.ly) / 120));
    const nx = 2 * Math.max(2, Math.round(p.lx / cell / 2));
    const ny = 2 * Math.max(2, Math.round(p.ly / cell / 2));
    const mesh = fem.Rect({ lx: p.lx, ly: p.ly, nx: nx, ny: ny, elemType: "SHELL3D", origin: [0, 0, p.H] });
    const nodes = mesh.nodes.slice();
    const elements = mesh.elements.slice();
    const slab = elements.map((_, i) => i);

    // The edge beams: a bar between each two consecutive nodes of the outline, on the nodes of the slab
    const beams = [];
    for (const side of ["bottom", "top", "left", "right"]) {
        const edge = mesh.sets[side];
        for (let i = 0; i + 1 < edge.length; i++) {
            beams.push(elements.length);
            elements.push([edge[i], edge[i + 1]]);
        }
    }

    // The columns: from a new node on the ground to each corner of the slab
    const columns = [];
    const bases = [];
    for (const corner of ["bl", "br", "tr", "tl"]) {
        const top = mesh.sets[corner];
        bases.push(nodes.length);
        nodes.push([nodes[top][0], nodes[top][1], 0]);
        columns.push(elements.length);
        elements.push([bases[bases.length - 1], top]);
    }

    // kθ: the rotational stiffness of the foundation of each column, in N·m/rad (the slider gives its logarithm)
    const model = (kTheta) => ({
        problem: "structural",
        elemType: "SHELL3D", // the type of most; properties gives FRAME3D to the bars
        nodes: nodes,
        elements: elements,
        sets: mesh.sets,
        elementSets: { slab: slab, beams: beams, columns: columns },
        materials: { concrete: { E: 30e9, nu: 0.2, rho: 2500 } },
        sections: {
            slab: { t: p.t / 100 },
            beam: { shape: { rect: [0.3, 0.5] } },
            column: { shape: { rect: [p.column / 100, p.column / 100] } },
        },
        properties: [
            { elements: "slab", material: "concrete", section: "slab" },
            { elements: "beams", elemType: "FRAME3D", material: "concrete", section: "beam" },
            { elements: "columns", elemType: "FRAME3D", material: "concrete", section: "column" },
        ],
        // the feet of the columns do not move; the rotation is held by the springs (or by nothing, if kθ is null: fixed)
        supports: [{ nodes: bases, fix: kTheta === null ? "fixed" : ["ux", "uy", "uz", "rz"] }],
        springs: kTheta === null ? [] : [{ nodes: bases, k: { rx: kTheta, ry: kTheta } }],
        loads: [
            { elements: "slab", p: -p.q * 1000 }, // pressure downwards (local −z, which is −z)
            { nodes: "left", fx: (p.W * 1000) / mesh.sets.left.length }, // the wind W, spread along the edge
        ],
    });

    // in 3D, the diagrams of bending and axial force (all six of the bars would make the model four times larger)
    const options = { diagrams: ["Mz", "My", "N"] };
    const k = Math.pow(10, p.logK);
    const r = fem.Solve(model(k), { results: ["nodes.uz", "nodes.ux", "springReactions"] }); // only what is read: it is faster

    // The moment at the foot of the first column: that of the spring (springReactions), or the reaction if it is fixed
    const spring = (res, kind) => res.springReactions && res.springReactions[kind] ? res.springReactions[kind][bases[0]] || 0 : 0;
    const fixed = (res, kind) => (res.reactions[kind] || {})[bases[0]] || 0;
    const footMoment = Math.hypot(spring(r, "mx"), spring(r, "my")) / 1000;

    // The fixed column and the curve of the moment at the foot against kθ, from 10⁴ to 10¹⁰ N·m/rad: by all but logK
    const key = JSON.stringify([p.H, p.W, p.q, p.t, p.lx, p.ly, p.column]);
    const { fixedMoment, curve } = cachedBy(key, () => {
        const clamped = fem.Solve(model(null), { results: ["reactions"] });
        const curve = { k: [], M: [] };
        for (let e = 4; e <= 10; e += 0.5) {
            const s = fem.Solve(model(Math.pow(10, e)), { results: ["springReactions"] });
            curve.k.push(e);
            curve.M.push(Math.hypot(spring(s, "mx"), spring(s, "my")) / 1000);
        }
        return { fixedMoment: Math.hypot(fixed(clamped, "mx"), fixed(clamped, "my")) / 1000, curve: curve };
    });

    // The deflection at the middle of the slab (nx and ny are even: there is a node there)
    const middle = (ny / 2) * (nx + 1) + nx / 2;
    let sway = 0;
    for (let i = 0; i < mesh.nodes.length; i++) sway = Math.max(sway, Math.abs(r.nodes.ux[i]));

    let saved = "Press *Save in 3D*";
    if (save) {
        try {
            const s = fem.SaveToSlide(fem.ToViewer(model(k), options), { slide: "slab" });
            saved = s.saved ? "✅ saved" : "⏳ " + s.reason;
        } catch (e) {
            saved = "❌ " + e.message;
        }
    }
    // THE LIVE 3D MODEL: the same meshes (slab, beams and columns) with the results of each message
    let live = null;
    try {
        live = fem.ViewerUpdate(model(k), options);
    } catch (e) {
        saved = "⚠️ live 3D: " + e.message;
    }
    return {
        topic: msg.topic,
        payload: {
            ...(live ? { femModelUpdate: live } : {}),
            slab: {
                kTheta: k / 1e6, // MN·m/rad
                deflection: -r.nodes.uz[middle] * 1000,
                sway: sway * 1000,
                footMoment: footMoment,
                fixedMoment: fixedMoment,
                fixity: (100 * footMoment) / (fixedMoment || 1),
                curveK: curve.k,
                curveM: curve.M,
                pointK: [p.logK],
                pointM: [footMoment],
                elements: elements.length,
                saved: saved,
            },
        },
    };
}

function process(msg) {
    return calculate({ topic: msg.topic, payload: msg.payload });
}
