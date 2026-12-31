// PLATE · SHELL3D shell elements (Felippa + DKT), pressure, and Navier's exact solution to compare
function calculate(msg) {
    const p = msg.payload;
    // (each button of the slide launches an Action node: this one is of Save in 3D)
    const save = !!p.action && p.action.name === "save_plate";
    const { fem } = Go().All();
    const n = Math.round(p.n);
    const t = p.t / 1000;
    const edge = { union: [{ union: ["left", "right"] }, { union: ["bottom", "top"] }] };
    const model = Object.assign({}, fem.Rect({ lx: p.a, ly: p.a, nx: n, ny: n, elemType: "SHELL3D" }), {
        problem: "structural",
        materials: { steel: { E: 210e9, nu: 0.3 } },
        sections: { s: { t: t } },
        supports: [{ nodes: edge, fix: p.edges === "fixed" ? "fixed" : "pinned" }],
        loads: [{ elements: "all", p: -p.p * 1000 }],
    });
    const r = fem.Solve(model, { results: ["nodes.uz", "summary"] }); // only what is read: it is faster
    const D = (210e9 * Math.pow(t, 3)) / (12 * (1 - 0.09));
    const exact = ((p.edges === "fixed" ? 0.00126532 : 0.00406235) * p.p * 1000 * Math.pow(p.a, 4)) / D;
    const deflection = Math.abs(r.summary.max.uz.value);

    // the deflection along the centre line, from the nodes with y = a/2
    const line = [];
    for (let i = 0; i < model.nodes.length; i++) {
        if (Math.abs(model.nodes[i][1] - p.a / 2) < 1e-9) line.push([model.nodes[i][0], r.nodes.uz[i] * 1000]);
    }
    line.sort((u, v) => u[0] - v[0]);
    let saved = "Press *Save in 3D*";
    if (save) {
        try {
            const s = fem.SaveToSlide(fem.ToViewer(model), { slide: "plate" });
            saved = s.saved ? "✅ saved" : "⏳ " + s.reason;
        } catch (e) {
            saved = "❌ " + e.message;
        }
    }
    // THE LIVE 3D MODEL: the viewer changes the geometry, the diagrams and the colours with each message, saving nothing.
    // The model saved in the slide must be of the same kind (the same meshes).
    let live = null;
    try {
        live = fem.ViewerUpdate(model);
    } catch (e) {
        saved = "⚠️ live 3D: " + e.message; // e.g. the mesh does not fit in a message
    }
    return {
        topic: msg.topic,
        payload: {
            ...(live ? { femModelUpdate: live } : {}),
            plate: {
                x: line.map((v) => v[0]),
                w: line.map((v) => v[1]),
                deflection: deflection * 1000,
                exact: exact * 1000,
                error: 100 * (deflection / exact - 1),
                elements: model.elements.length,
                dof: 6 * model.nodes.length,
                ms: r.timeMs,
                saved: saved,
            },
        },
    };
}

function process(msg) {
    return calculate({ topic: msg.topic, payload: msg.payload });
}
