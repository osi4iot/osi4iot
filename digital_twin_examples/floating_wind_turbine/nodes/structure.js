// ===== Structure =====
// The button of the slide structure: the worst moment of the tower in half an hour of the weather chosen, and at that
// moment the whole structure (tower, columns, pontoons and braces as FRAME3D bars) with everything that acts on it: the
// thrust, its weight (leaning with it), its inertia, the buoyancy, and the water and the moorings, which balance the rest.
const STEEL = { E: 210e9, nu: 0.3 }, YIELD = 355;
const PONTOON = 1.6, KGM = 683; // diameter of the pontoons and braces, and their mass per metre
const COLUMN_NODES = [-20, -17, -14, 9.13, 10, 12];
const n = (x, d) => Number(x.toFixed(d));

function geometry() {
    const nodes = [], elements = [], groups = { main: [], tower: [], upper: [], base: [], braces: [], rigid: [] };
    const node = (x, y, z) => nodes.push([x, y, z]) - 1;
    const bar = (group, i, j) => { groups[group].push(elements.push([i, j]) - 1); return elements.length - 1; };
    // the main column and the tower
    const main = {};
    let last = -1;
    for (const z of [-20, -17, -16.2, 10]) { main[z] = node(0, 0, z); if (last >= 0) bar("main", last, main[z]); last = main[z]; }
    for (let i = 1; i <= 10; i++) { const k = node(0, 0, DECK + 7.76 * i); bar("tower", last, k); last = k; }
    const nacelle = node(0, 0, RNA.z), hub = node(0, 0, HUB);
    bar("rigid", last, nacelle);
    bar("rigid", nacelle, hub);
    // the offset columns
    const columns = OFFSET.map(([x, y]) => {
        const at = {};
        COLUMN_NODES.forEach((z, k) => { at[z] = node(x, y, z); if (k) bar(z <= -14 ? "base" : "upper", at[COLUMN_NODES[k - 1]], at[z]); });
        return at;
    });
    // a tube between two axes, from skin to skin: a rigid arm (offset) inside each column
    const ends = {}, offsets = [];
    const tube = (i, ri, j, rj) => {
        const a = nodes[i], b = nodes[j], flat = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / flat, (b[1] - a[1]) / flat];
        const start = [u[0] * ri, u[1] * ri, 0], end = [-u[0] * rj, -u[1] * rj, 0], e = bar("braces", i, j);
        offsets.push({ elements: e, section: "braces", material: "steel", offset: { start: start, end: end } });
        ends[e] = [a.map((x, k) => x + start[k]), b.map((x, k) => x + end[k])];
    };
    columns.forEach((c, k) => {
        const next = columns[(k + 1) % 3];
        tube(c[10], 6, next[10], 6);
        tube(c[-17], 12, next[-17], 12);
        tube(main[10], 3.25, c[10], 6);
        tube(main[-17], 3.25, c[-17], 12);
        tube(main[-16.2], 3.25, c[9.13], 6);
    });
    const sections = { main: { shape: { tube: [6.5, 0.03] } }, upper: { shape: { tube: [12, 0.06] } }, base: { shape: { tube: [24, 0.06] } },
        braces: { shape: { tube: [PONTOON, 0.0175] } }, rigid: { shape: { tube: [3, 0.4] } } };
    const properties = [...["main", "upper", "base", "rigid"].map((g) => ({ elements: groups[g], section: g, material: "steel" })), ...offsets];
    groups.tower.forEach((e, i) => {
        const f = (i + 0.5) / 10;
        sections["tower" + i] = { shape: { tube: [n(6.5 - 2.63 * f, 4), n(0.027 - 0.008 * f, 5)] } };
        properties.push({ elements: e, section: "tower" + i, material: "steel" });
    });
    const model = { problem: "structural", elemType: "FRAME3D", nodes: nodes, elements: elements, materials: { steel: STEEL },
        sections: sections, properties: properties };
    return { model: model, groups: groups, ends: ends, main: main, columns: columns, hub: hub, nacelle: nacelle };
}

// The masses: {elements|nodes, kg per metre or kg, centre}. The columns take what is left, with their ballast, where the
// centre of the platform is that of the definition.
function masses(g) {
    const { nodes, elements } = g.model;
    const ends = (e) => g.ends[e] || elements[e].map((i) => nodes[i]);
    const centre = (e) => { const [a, b] = ends(e); return a.map((x, k) => (x + b[k]) / 2); };
    const long = (e) => { const [a, b] = ends(e); return Math.hypot(...a.map((x, k) => b[k] - x)); };
    const lines = [];
    let m = 0, s = 0;
    const line = (e, q) => { const c = centre(e); lines.push({ e: e, q: q, c: c, m: q * long(e) }); return [q * long(e), c[2]]; };
    for (const e of g.groups.main) { const [a, z] = line(e, 4787); m += a; s += a * z; }
    for (const e of g.groups.braces) { const [a, z] = line(e, KGM); m += a; s += a * z; }
    g.groups.tower.forEach((e, i) => line(e, TOWER[i].m / 7.76));
    const column = (PLATFORM.m - m) / 3;
    return { lines: lines, column: column, z: (PLATFORM.m * PLATFORM.z - s) / 3 / column };
}

function loadsAt(g, r, q) {
    const p = platformAt(r, q), wind = heading(r.c.windDir), wave = heading(r.c.waveDir);
    const mix = (a, b) => [a * wind[0] + b * wave[0], a * wind[1] + b * wave[1]];
    const a0 = mix(q.v.as, q.w.as), turn = mix(q.v.ath, q.w.ath), lean = p.lean;
    // weight and inertia of 1 kg at a place, in the axes of the platform
    const pull = ([x, y, z]) => [G * lean[0] - a0[0] - turn[0] * z, G * lean[1] - a0[1] - turn[1] * z, -G - q.ah + turn[0] * x + turn[1] * y];
    const total = [0, 0, 0, 0, 0], loads = [];
    const count = ([x, y, z], f) => { total[0] += f[0]; total[1] += f[1]; total[2] += f[2]; total[3] += y * f[2] - z * f[1]; total[4] += z * f[0] - x * f[2]; };
    const point = (node, c, f) => { loads.push({ nodes: node, fx: f[0], fy: f[1], fz: f[2] }); count(c, f); };
    const M = masses(g);
    for (const l of M.lines) {
        const f = pull(l.c).map((x) => x * l.m);
        loads.push({ elements: l.e, qx: (f[0] * l.q) / l.m, qy: (f[1] * l.q) / l.m, qz: (f[2] * l.q) / l.m });
        count(l.c, f);
    }
    point(g.nacelle, [0, 0, RNA.z], pull([0, 0, RNA.z]).map((x) => x * RNA.m));
    point(g.hub, [0, 0, HUB], [q.thrust * wind[0], q.thrust * wind[1], 0]);
    // the calm water pushes the columns up, by their volumes
    const inMain = RHO * G * Math.PI * 3.25 ** 2 * 20, inColumn = (BUOYANCY - inMain) / 3;
    point(g.main[-20], [0, 0, -20], [-inMain * lean[0], -inMain * lean[1], inMain]);
    OFFSET.forEach(([x, y], k) => {
        const f = pull([x, y, M.z]).map((v) => v * M.column);
        loads.push({ point: [x, y, n(M.z, 3)], fx: f[0], fy: f[1], fz: f[2] });
        count([x, y, M.z], f);
        point(g.columns[k][-14], [x, y, -14], [-inColumn * lean[0], -inColumn * lean[1], inColumn]);
    });
    // the moving water and the moorings: what balances the rest, on the columns
    const R = total.map((v) => -v), arm = 1.5 * 28.87 ** 2;
    // (their horizontal forces, at 14 m of depth, have a moment too)
    const mx = R[3] + -14 * R[1], my = R[4] - -14 * R[0];
    OFFSET.forEach(([x, y], k) => {
        loads.push({ nodes: g.columns[k][-14], fx: R[0] / 3, fy: R[1] / 3, fz: R[2] / 3 + (mx * y - my * x) / arm });
    });
    return loads;
}

function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== "structure" || p.calculate !== 1) return null;
    const { fem } = Go().All();
    const c = { wind: p.windSpeed, windDir: p.direction, hs: Math.max(p.waveHeight, 0.05), tp: p.wavePeriod, waveDir: p.direction };
    const r = pack(respond(c));
    let worst = null;
    for (let t = 0; t < 1800; t += 0.5) {
        const q = stateAt(r, t), M = Math.hypot(...towerMoment(r, q));
        if (!worst || M > worst.M) worst = { M: M, q: q, t: t };
    }
    const g = geometry();
    const model = Object.assign({}, g.model, {
        // everything is balanced: the support only says from where the displacements are measured
        supports: [{ nodes: g.main[-20], fix: "fixed" }],
        loads: loadsAt(g, r, worst.q),
    });
    const result = fem.Solve(model);

    // the greatest stress of each part, N/A + M/W
    const stress = (e, D, t) => {
        const d = D - 2 * t, A = (Math.PI / 4) * (D * D - d * d), W = ((Math.PI / 32) * (D ** 4 - d ** 4)) / D, x = result.elements;
        let best = 0, at = 0;
        for (let k = 0; k < x.N[e].length; k++) {
            const s = (Math.abs(x.N[e][k]) / A + Math.hypot(x.My[e][k], x.Mz[e][k]) / W) / 1e6;
            if (s > best) { best = s; at = k / (x.N[e].length - 1); }
        }
        return { s: best, e: e, at: at };
    };
    const greatest = (list) => list.reduce((a, b) => (b.s > a.s ? b : a));
    const tower = greatest(g.groups.tower.map((e, i) => { const f = (i + 0.5) / 10; return stress(e, 6.5 - 2.63 * f, 0.027 - 0.008 * f); }));
    const main = greatest(g.groups.main.map((e) => stress(e, 6.5, 0.03)));
    const brace = greatest(g.groups.braces.map((e) => stress(e, PONTOON, 0.0175)));
    const end = (kind) => Math.max(...Object.values(result.reactions[kind] || {}).map(Math.abs), 0);

    // the modes of the platform afloat, with the water that moves with it: the tower must not follow the rotor
    const M = masses(g);
    const modal = fem.Solve(Object.assign({}, g.model, {
        masses: [...M.lines.map((l) => ({ elements: l.e, mPerLength: l.q })), { nodes: g.nacelle, m: RNA.m },
            ...g.columns.map((at) => ({ nodes: at[-14], m: M.column + ADDED.a33 / 3 }))],
        analysis: { type: "modal", modes: 2 },
    }));
    const f1 = (modal.modes.find((m) => !m.rigid && m.f > 0.05) || {}).f;

    let saved = "";
    try {
        const s = fem.SaveToSlide(fem.ToViewer(model, { diagrams: ["N", "My", "Mz"] }), { slide: "structure" });
        saved = s.saved ? "" : "⏳ The 3D model: " + s.reason;
    } catch (e) {
        saved = "⚠️ The 3D model: " + e.message;
    }
    const line = (name, x) => {
        const u = (100 * x.s * 1.1) / YIELD;
        return "| " + name + " | **" + fixed(x.s, 0) + " MPa** | " + (u > 100 ? "🔴 " : u > 70 ? "🟠 " : "🟢 ") + fixed(u, 0) + " % |";
    };
    const lean = Math.hypot(...platformAt(r, worst.q).lean) / RAD;
    const text = [
        "| Worst moment in 30 min | Stress | of S355 / 1.1 |", "|---|---|---|",
        line("Tower", tower), line("Main column", main), line("Pontoons and braces", brace), "",
        "Moment at the gauges **" + fixed(worst.M / 1e6, 0) + " MN·m** · thrust " + fixed(worst.q.thrust / 1000, 0) + " kN · lean " + fixed(lean, 1) + "°", "",
        "Tower bending: **" + fixed(f1, 2) + " Hz**. At " + fixed(turbine(c.wind).rpm, 1) + " rpm the rotor pulls at " + fixed(turbine(c.wind).rpm / 60, 2)
            + " Hz and its blades pass at " + fixed(turbine(c.wind).rpm / 20, 2) + " Hz", saved,
    ].join("\n");
    return { topic: msg.topic, payload: { $slide: "structure", structure: { text: text, tower: n(tower.s, 1), main: n(main.s, 1), brace: n(brace.s, 1),
        moment: n(worst.M / 1e6, 2), f1: n(f1 || 0, 3), unbalanced: n(end("fx") + end("fy") + end("fz"), 0) } } };
}
