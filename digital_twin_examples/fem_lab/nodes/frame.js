// FRAME · nodes and bars by hand, several sections, and the internal force diagrams in 3D
function calculate(msg) {
    const p = msg.payload;
    // (each button of the slide launches an Action node: this one is of Save in 3D)
    const save = !!p.action && p.action.name === "save_frame";
    const { fem } = Go().All();

    // The nodes and the bars are numbered from 0:   1 ───── 2
    //                                               │       │
    //                                               0       3
    const model = {
        problem: "structural",
        elemType: "FRAME2D",
        nodes: [[0, 0], [0, p.H], [p.L, p.H], [p.L, 0]],
        elements: [[0, 1], [1, 2], [3, 2]],
        materials: { concrete: { E: 30e9, nu: 0.2, rho: 2500 } },
        sections: {
            column: { shape: { rect: [0.3, p.column / 100] } },
            beam: { shape: { rect: [0.3, p.beam / 100] } },
        },
        properties: [
            { elements: [0, 2], section: "column" },
            { elements: 1, section: "beam" },
        ],
        supports: [{ nodes: { y: 0 }, fix: p.bases === "fixed" ? "fixed" : "pinned" }], // the nodes with y = 0
        loads: [
            { elements: 1, qy: -p.q * 1000 },
            { nodes: 1, fx: p.W * 1000 },
        ],
    };
    const r = fem.Solve(model);

    // The drawing in 2D: the deformed shape and the bending moment diagram, on each bar (on the side of the fibre in tension)
    const maxM = Math.abs(r.summary.max.Mz ? r.summary.max.Mz.value : 0) || 1;
    const drawing = { axisX: [], axisY: [], defX: [], defY: [], momX: [], momY: [] };
    for (const e of [0, 1, 2]) {
        const i = model.nodes[model.elements[e][0]];
        const j = model.nodes[model.elements[e][1]];
        const length = Math.hypot(j[0] - i[0], j[1] - i[1]);
        const c = (j[0] - i[0]) / length;
        const s = (j[1] - i[1]) / length;
        const n = r.elements.x[e].length;
        for (let k0 = 0; k0 < n; k0++) {
            const k = e === 2 ? n - 1 - k0 : k0; // the second column, from the top down: a single line
            const x = r.elements.x[e][k];
            const u = r.elements.ux[e][k] * p.scale;
            const v = r.elements.uy[e][k] * p.scale;
            const m = (-r.elements.Mz[e][k] / maxM) * 0.2 * p.H;
            drawing.axisX.push(i[0] + c * x);
            drawing.axisY.push(i[1] + s * x);
            drawing.defX.push(i[0] + c * (x + u) - s * v);
            drawing.defY.push(i[1] + s * (x + u) + c * v);
            drawing.momX.push(i[0] + c * x - s * m);
            drawing.momY.push(i[1] + s * x + c * m);
        }
    }
    let saved = "Press *Save in 3D*";
    if (save) {
        try {
            const s = fem.SaveToSlide(fem.ToViewer(model), { slide: "frame" });
            saved = s.saved ? "✅ saved" : "⏳ " + s.reason;
        } catch (e) {
            saved = "❌ " + e.message;
        }
    }
    // the reactions come by component: {fx: {"0": …}, fy: …}
    const reaction = (kind) => [0, 3].map((node) => ((r.reactions[kind] || {})[node] || 0) / 1000);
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
            frame: {
                drawing: drawing,
                sway: r.nodes.ux[1] * 1000,
                moment: maxM / 1000,
                rx: reaction("fx").map((v) => v.toFixed(1)).join(" and "),
                ry: reaction("fy").map((v) => v.toFixed(1)).join(" and "),
                saved: saved,
            },
        },
    };
}

function process(msg) {
    return calculate({ topic: msg.topic, payload: msg.payload });
}
