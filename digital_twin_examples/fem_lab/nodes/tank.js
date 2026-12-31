// WATER TANK · a cubic water tank resting on the ground: fem.Box (SHELL3D shells, with an opening in the lid), the
// pressure of the water (hydrostatic) and elastic ground in x, y and z (springs on the elements of the bottom)
function calculate(msg) {
    const p = msg.payload;
    // (each button of the slide launches an Action node: this one is of Save in 3D)
    const save = !!p.action && p.action.name === "save_tank";
    const { fem } = Go().All();

    // The box: the mid-plane of the walls, of side L, with the opening centred in the lid. fem.Box gives its nodes,
    // triangles and sets (bottom, top, walls…), with the edges shared and the normals outwards
    const L = p.L;
    const cell = { coarse: L / 6, medium: L / 8, fine: L / 10 }[p.mesh] || L / 8;
    const opening = Math.min(p.opening, 0.8 * L);
    const box = fem.Box({ lx: L, ly: L, lz: L, cell: cell, opening: [opening, opening] });

    // The water reaches h1 below the lid: it pushes outwards from a point inside it
    const level = L - p.h1;
    const water = [L / 2, L / 2, level / 2];
    // The ground: K in N/cm³ is K·10⁶ N/m³, in the three directions (friction too)
    const k = p.K * 1e6;
    const model = {
        problem: "structural",
        ...box,
        materials: { concrete: { E: p.E * 1e9, nu: 0.2, rho: 2500 } },
        sections: { wall: { t: p.t / 100 } },
        springs: [{ elements: "bottom", k: { ux: k, uy: k, uz: k } }],
        loads: [
            { elements: "bottom", hydrostatic: { level: level, fluid: water } },
            { elements: "walls", hydrostatic: { level: level, fluid: water } },
        ],
    };

    const t0 = Date.now();
    const r = fem.Solve(model, { results: ["nodes.ux", "nodes.uy", "shells.Mx", "shells.My", "summary"] }); // only what is read
    const ms = Date.now() - t0;

    // The settlement and the pressure on the ground (k·w)
    const settlement = -r.summary.range.uz.min.value;
    // The horizontal displacement of the walls: the largest of the nodes that are not of the bottom
    const bottom = new Set(box.sets.bottom);
    let horizontal = 0;
    for (let i = 0; i < box.nodes.length; i++) {
        if (!bottom.has(i)) horizontal = Math.max(horizontal, Math.hypot(r.nodes.ux[i], r.nodes.uy[i]));
    }
    // The moments per unit length, in the walls and in the bottom (the largest in absolute value)
    const moment = (set) => {
        let m = 0;
        for (const e of set) {
            for (const v of r.shells.Mx[e].concat(r.shells.My[e])) m = Math.max(m, Math.abs(v));
        }
        return m / 1000;
    };

    let saved = "Press *Save in 3D*";
    if (save) {
        try {
            const s = fem.SaveToSlide(fem.ToViewer(model), { slide: "tank" });
            saved = s.saved ? "✅ saved" : "⏳ " + s.reason;
        } catch (e) {
            saved = "❌ " + e.message;
        }
    }
    // THE LIVE 3D MODEL: the same box with the results of each message (another mesh or opening: it must be saved)
    let live = null;
    try {
        live = fem.ViewerUpdate(model);
    } catch (e) {
        saved = "⚠️ live 3D: " + e.message;
    }
    return {
        topic: msg.topic,
        payload: {
            ...(live ? { femModelUpdate: live } : {}),
            tank: {
                water: 9.81 * level * L * L, // kN: the weight of the water on the bottom
                ground: r.summary.reactions.fz / 1000,
                settlement: settlement * 1000,
                pressure: (k * settlement) / 1000, // kPa
                horizontal: horizontal * 1000,
                wallMoment: moment(box.elementSets.walls),
                bottomMoment: moment(box.elementSets.bottom),
                elements: box.elements.length,
                ms: ms,
                saved: saved,
            },
        },
    };
}

function process(msg) {
    return calculate({ topic: msg.topic, payload: msg.payload });
}
