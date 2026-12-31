// BEAM · fem.Beam, fem.Validate, fem.Solve, fem.ToViewer, fem.SaveToSlide
// In: the values of the simulator of the slide "beam". Out: what its panels draw (dtm2sim.beam.…).
function calculate(msg) {
    const p = msg.payload;
    // (each button of the slide launches an Action node: this one is of Save in 3D)
    const save = !!p.action && p.action.name === "save_beam";
    const { fem } = Go().All();
    const L = p.L, b = p.b / 1000, h = p.h / 1000, E = p.E * 1e9, F = p.F * 1000, q = p.q * 1000;

    // 1. THE MODEL is an object. fem.Beam gives the mesh (nodes, elements) and the sets "start" and "end".
    const supports = [
        [{ nodes: "start", fix: "fixed" }],
        [{ nodes: "start", fix: "pinned" }, { nodes: "end", fix: "rollerX" }],
        [{ nodes: "all", fix: "fixed" }],
    ];
    const model = Object.assign({}, fem.Beam({ L: L, n: 1 }), {
        problem: "structural",
        materials: { steel: { E: E, nu: 0.3, rho: 7850 } },
        sections: { s: { shape: { rect: [b, h] } } }, // width and depth
        supports: supports[["cantilever", "simply supported", "fixed at both ends"].indexOf(p.supports)] || supports[0],
        loads: [
            // inside the span with "at" (between 0 and 1, without making nodes); at the ends, the load goes on the node
            p.a > 0 && p.a < 1 ? { elements: 0, at: p.a, fy: -F } : { nodes: p.a >= 1 ? "end" : "start", fy: -F },
            { elements: "all", qy: -q },
        ],
        // on purpose, to see how it tells: a material without E and a node that does not exist
        ...(p.error === "yes" ? { materials: { steel: { nu: 0.3 } }, supports: [{ nodes: 99, fix: "fixed" }] } : {}),
    });

    // 2. VALIDATE: the list of errors, [{path, message}], empty if the model is right. fem.Solve throws them in e.errors.
    const errors = fem.Validate(model);
    if (errors.length > 0) {
        const text = errors.map((e) => "`" + e.path + "`: " + e.message).join(" · ");
        return { topic: msg.topic, payload: { beam: { status: "❌ " + text, saved: "—" } } };
    }

    // 3. SOLVE. The internal forces come in elements.x, .Vy, .Mz, .uy: [bar][point].
    const r = fem.Solve(model);
    const laws = r.elements;
    const scale = (list, k) => list.map((v) => v * k);
    let deflection = 0;
    let moment = 0;
    for (let i = 0; i < laws.uy[0].length; i++) {
        if (Math.abs(laws.uy[0][i]) > Math.abs(deflection)) deflection = laws.uy[0][i];
        if (Math.abs(laws.Mz[0][i]) > Math.abs(moment)) moment = laws.Mz[0][i];
    }
    // the formula of the notes, to compare (the cantilever only)
    const I = (b * Math.pow(h, 3)) / 12;
    const aL = p.a * L;
    const formula = -((F * aL * aL * (3 * L - aL)) / 6 + (q * Math.pow(L, 4)) / 8) / (E * I);

    // 4. THE 3D MODEL, only when asked: fem.ToViewer gives the .glb and its results, and fem.SaveToSlide saves them in the slide.
    let saved = "Press *Save in 3D*";
    if (save) {
        try {
            const s = fem.SaveToSlide(fem.ToViewer(model), { slide: "beam" });
            saved = s.saved ? "✅ saved (version " + s.version + ")" : "⏳ " + s.reason;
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
            beam: {
                status: "✅ solved in " + r.timeMs.toFixed(2) + " ms",
                x: laws.x[0].slice(),
                deflection_mm: scale(laws.uy[0], 1000),
                shear_kN: scale(laws.Vy[0], 1e-3),
                moment_kNm: scale(laws.Mz[0], 1e-3),
                maxDeflection: deflection * 1000,
                formula: p.supports === "cantilever" ? (formula * 1000).toFixed(3) + " mm" : "(cantilever only)",
                maxMoment: moment / 1000,
                stress: ((Math.abs(moment) * h) / 2 / I) * 1e-6,
                equilibrium: r.summary.equilibriumError,
                saved: saved,
            },
        },
    };
}

function process(msg) {
    return calculate({ topic: msg.topic, payload: msg.payload });
}
