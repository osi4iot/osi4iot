// EARTHQUAKE AND 1 DOF · transient with a moving base, and the functions of a single degree of freedom
// (fem.SdofDuhamel, fem.SdofNewmark, fem.Amplification)
function calculate(msg) {
    const p = msg.payload;
    if (p.$slide !== "earthquake") return null;
    const { fem } = Go().All();

    // the accelerogram, in g: a train of waves of frequency p.f
    const dt = 0.02;
    const ag = [];
    for (let i = 0; i < 500; i++) ag.push(p.pga * Math.sin(2 * Math.PI * p.f * i * dt) * Math.exp(-Math.pow((i - 200) / 100, 2)));

    const frame = {
        problem: "structural",
        elemType: "FRAME2D",
        nodes: [[0, 0], [0, 3], [5, 3], [5, 0]],
        elements: [[0, 1], [1, 2], [2, 3]],
        materials: { m: { E: 30e9, rho: 2500 } },
        sections: { s: { shape: { rect: [0.3, 0.3] } } },
        supports: [{ nodes: { y: 0 }, fix: "fixed" }],
        masses: [{ elements: 1, mPerLength: p.mass * 1000 }], // the floor, t/m
    };
    const modal = fem.Solve(Object.assign({}, frame, { analysis: { type: "modal", modes: 1 } }));
    const f1 = modal.modes[0].f;
    const r = fem.Solve(Object.assign({}, frame, {
        functions: { quake: { type: "table", dt: dt, v: ag } },
        analysis: {
            type: "transient", method: "modal", modes: 3, dt: 0.01, steps: 1000, damping: { ratio: p.xi / 100 },
            base: { direction: "x", function: "quake", scale: 9.81 },
        },
        output: { every: 2, history: [{ nodes: 1, fields: ["ux"] }] },
    }));

    // the same as a single degree of freedom, with its frequency: exact (Duhamel) and step by step (Newmark)
    const dof = { m: 1, k: Math.pow(2 * Math.PI * f1, 2), xi: p.xi / 100, dt: dt, ag: ag.map((a) => a * 9.81) };
    const duhamel = fem.SdofDuhamel(dof);
    const newmark = fem.SdofNewmark(dof);

    const beta = [];
    const D = [];
    for (let i = 0; i <= 150; i++) {
        beta.push(i / 50);
        D.push(fem.Amplification(i / 50, p.xi / 100).D);
    }
    const point = fem.Amplification(p.f / f1, p.xi / 100);
    const mm = (list) => list.map((v) => v * 1000);
    return {
        topic: msg.topic,
        payload: {
            earthquake: {
                f1: f1,
                t: r.time.slice(),
                fem: mm(r.history[0].values.map((v) => v[0])),
                t1: duhamel.t.slice(),
                duhamel: mm(duhamel.u),
                newmark: mm(newmark.u),
                beta: beta,
                D: D,
                betaNow: [p.f / f1],
                DNow: [point.D],
                amplification: point.D,
                phase: point.phase,
                peak: Math.max(...r.history[0].values.map((v) => Math.abs(v[0]))) * 1000,
            },
        },
    };
}

function process(msg) {
    return calculate({ topic: msg.topic, payload: msg.payload });
}
