// MODES AND IMPACT · modal analysis, transient by modal superposition, and fem.ViewerCoordinates to MOVE the 3D model
// without saving it again: the file has the modes, and the message carries only their coordinates. With the option
// animation, the viewer also plays the impact by itself (the bar over the 3D panel), without messages.
function calculate(msg) {
    const p = msg.payload;
    // (each button of the slide launches an Action node: this one is of Save in 3D)
    const save = !!p.action && p.action.name === "save_modes";
    const { fem } = Go().All();
    const base = Object.assign({}, fem.Beam({ L: 0.8, n: 1 }), {
        problem: "structural",
        materials: { aluminium: { E: p.E * 1e9, nu: 0.33, rho: 2700 } },
        sections: { s: { shape: { rect: [0.04, 0.003] } } },
        supports: [{ nodes: "start", fix: "fixed" }],
        masses: p.M > 0 ? [{ elements: 0, atDistance: 0.732, m: p.M / 1000, internalNode: false }] : [], // the phone
    });

    // 1. The modes: f, period, effective mass and shape
    const modal = fem.Solve(Object.assign({}, base, { analysis: { type: "modal", modes: 4 } }));

    // 2. An impact at the tip: each mode is integrated exactly, and r.modalCoordinates[step][mode] is its response
    const impact = Object.assign({}, base, {
        loads: [{ nodes: "end", fy: -p.F, function: "impact" }],
        functions: { impact: { type: "table", t: [0, 0.01, 0.02], v: [0, 1, 0], after: 0 } },
        analysis: { type: "transient", method: "modal", modes: 4, dt: 0.001, steps: 2000, damping: { ratio: p.xi / 100 } },
        output: { every: 4, history: [{ nodes: "end", fields: ["uy"] }] },
    });
    // animation: 200 instants of the impact (only their modal coordinates: it takes very little), 6 s of playback
    const options = { normalize: "max", animation: { frames: 200, duration: 6 } };
    const x = fem.ToViewer(impact, options);
    const r = x.result;

    // 3. What is seen in 3D: a single mode, or the instant t of the impact
    const mode = Math.round(p.mode);
    let q = [0, 0, 0, 0];
    if (mode > 0) {
        q[mode - 1] = (0.1 * Math.sin(2 * Math.PI * p.phase)) / x.layout.modeScales[mode - 1]; // 10 cm of amplitude
    } else {
        let step = 0;
        for (let i = 0; i < r.time.length; i++) if (r.time[i] <= p.t + 1e-9) step = i;
        q = r.modalCoordinates[step];
    }
    let saved = "Only needed if the mass of the phone changes (the shapes change)";
    if (save) {
        try {
            const s = fem.SaveToSlide(x, { slide: "modes" });
            saved = s.saved ? "✅ saved" : "⏳ " + s.reason;
        } catch (e) {
            saved = "❌ " + e.message;
        }
    }
    const tip = r.history[0].values.map((v) => v[0] * 1000);
    // THE LIVE 3D MODEL: the viewer changes the geometry, the diagrams and the colours with each message, saving nothing.
    // The model saved in the slide must be of the same kind (the same meshes).
    let live = null;
    try {
        live = fem.ViewerUpdate(impact, options);
    } catch (e) {
        saved = "⚠️ live 3D: " + e.message; // e.g. the mesh does not fit in a message
    }
    return {
        topic: msg.topic,
        payload: {
            femResultsModalValues: fem.ViewerCoordinates(q, x.layout), // this moves the 3D model
            ...(live ? { femModelUpdate: live } : {}),
            modes: {
                f: modal.modes.map((m) => m.f),
                table: modal.modes.map((m, i) => "**f" + (i + 1) + "** = " + m.f.toFixed(2) + " Hz (effective mass " + (100 * m.effectiveMassRatio.y).toFixed(0) + " %)").join(" · "),
                t: r.time.slice(),
                u: tip,
                tNow: [p.t, p.t],
                uNow: [Math.min(...tip), Math.max(...tip)],
                saved: saved,
            },
        },
    };
}

function process(msg) {
    return calculate({ topic: msg.topic, payload: msg.payload });
}
