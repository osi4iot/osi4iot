// HEAT · a wall: steady state, cooling in time (thermalTransient) and stress from temperature (dT). In 3D, the transient
// animated: the bar over the 3D panel plays the temperatures hour by hour.
function calculate(msg) {
    const p = msg.payload;
    // (each button of the slide launches an Action node: this one is of Save in 3D)
    const save = !!p.action && p.action.name === "save_heat";
    const { fem } = Go().All();
    const e = p.e / 100;
    const wall = Object.assign({}, fem.Rect({ lx: e, ly: 0.1, nx: 16, ny: 1 }), {
        problem: "thermal",
        materials: { m: { k: p.k, rho: 2000, c: 900 } },
        loads: [
            { boundary: "left", h: 8, Tinf: p.Tin }, // convection with the air inside
            { boundary: "right", h: 25, Tinf: p.Tout }, // and with the air outside
        ],
    });
    const steady = fem.Solve(wall); // without analysis: steady state
    const U = 1 / (1 / 8 + e / p.k + 1 / 25);

    // from 20 °C to the steady state: a step every 10 minutes
    const inTime = fem.Solve(Object.assign({}, wall, {
        analysis: { type: "thermalTransient", dt: 600, steps: Math.round(p.hours * 6), T0: 20 },
        output: { history: [{ nodes: "left", fields: ["T"] }, { nodes: "right", fields: ["T"] }], fields: "last" },
    }));
    const profile = (T) => {
        const points = [];
        for (let i = 0; i < wall.nodes.length; i++) if (wall.nodes[i][1] === 0) points.push([wall.nodes[i][0] * 100, T[i]]);
        return points.sort((u, v) => u[0] - v[0]);
    };
    const steadyProfile = profile(steady.nodes.T);
    const now = profile(inTime.snapshots[0].nodes.T); // output.fields: "last" keeps the field of the last instant

    // and if it cannot expand: a concrete bar with both ends fixed and the mean temperature of the wall
    const mean = now.reduce((s, v) => s + v[1], 0) / now.length;
    const bar = fem.Solve(Object.assign({}, fem.Beam({ L: 1, n: 1 }), {
        problem: "structural",
        materials: { m: { E: 30e9, alpha: 1e-5 } },
        sections: { s: { shape: { rect: [0.1, 0.1] } } },
        supports: [{ nodes: "all", fix: "fixed" }],
        loads: [{ elements: 0, dT: mean - 20 }],
    }));
    // THE 3D: the same transient, with the whole fields at 31 instants (animation), which the viewer plays in 6 s
    const transient = Object.assign({}, wall, {
        analysis: { type: "thermalTransient", dt: 600, steps: Math.round(p.hours * 6), T0: 20 },
    });
    const options = { thickness: false, animation: { frames: 31, duration: 6, loop: false } };
    let saved = "Press *Save in 3D*";
    if (save) {
        try {
            const s = fem.SaveToSlide(fem.ToViewer(transient, options), { slide: "heat" });
            saved = s.saved ? "✅ saved" : "⏳ " + s.reason;
        } catch (err) {
            saved = "❌ " + err.message;
        }
    }
    // THE LIVE 3D MODEL: the viewer changes the geometry, the diagrams and the colours with each message, saving nothing.
    // The model saved in the slide must be of the same kind (the same meshes).
    let live = null;
    try {
        live = fem.ViewerUpdate(transient, options);
    } catch (e) {
        saved = "⚠️ live 3D: " + e.message; // e.g. the mesh does not fit in a message
    }
    return {
        topic: msg.topic,
        payload: {
            ...(live ? { femModelUpdate: live } : {}),
            heat: {
                x: steadyProfile.map((v) => v[0]),
                steady: steadyProfile.map((v) => v[1]),
                now: now.map((v) => v[1]),
                hours: inTime.time.map((t) => t / 3600),
                inside: inTime.history[0].values.map((v) => v[0]),
                outside: inTime.history[1].values.map((v) => v[0]),
                flux: Math.abs(steady.nodes.qx[0]),
                formula: U * Math.abs(p.Tin - p.Tout),
                mean: mean,
                stress: bar.elements.N[0][0] / 0.01 / 1e6,
                saved: saved,
            },
        },
    };
}

function process(msg) {
    return calculate({ topic: msg.topic, payload: msg.payload });
}
