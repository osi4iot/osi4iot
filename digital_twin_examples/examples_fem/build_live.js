// ===== Only when the twin is built (runner/main.go): the analyses of the live sliders, and their check =====

// r, noting in seen what the report reads of it, with two names at most ("nodes.uy", "summary")
function watched(r, seen) {
    const isObject = (x) => x && typeof x === "object" && !Array.isArray(x);
    return new Proxy(r, {
        get: (t, a) => {
            const v = t[a];
            if (typeof a !== "string" || !isObject(v)) { if (typeof a === "string" && v !== undefined) seen[a] = 1; return v; }
            return new Proxy(v, { get: (u, b) => { if (typeof b === "string" && u[b] !== undefined) seen[a + "." + b] = 1; return u[b]; } });
        },
    });
}

function rounded(x) {
    if (typeof x === "number") return digits(x, 11);
    if (Array.isArray(x)) return x.map(rounded);
    if (x && typeof x === "object") { const o = {}; for (const k in x) o[k] = rounded(x[k]); return o; }
    return x;
}

// the values p with a load next to nothing instead of none: the results of a bar have points where any of its loads needs
// them, and those of all the analyses must be the same ones to be added up
function noneMissing(live, p) {
    if (live.mode !== "loads") return p;
    const out = Object.assign({}, p);
    for (const s of live.sliders) if (!out[s.name]) out[s.name] = s.ref * 1e-10;
    return out;
}

// spec: {mode, sliders: [{name, label, units, ref, power, grid}], others: [{name, label, value}]}
function buildLive(p, spec) {
    const fem = Go().All().fem;
    let read = null; // what a scene or a model of another program gave
    const keep = (f) => (...a) => { const x = f(...a); read = read || JSON.parse(JSON.stringify(x)); return x; };
    const lib = new Proxy({}, { get: (t, k) => (k === "FromScene" || k === "FromSopy" ? keep((...a) => fem[k](...a)) : fem[k]) });
    const at = (change) => Object.assign({}, p, change);
    const points = [], seen = {};
    let file;
    if (spec.mode === "loads") {
        const zero = {};
        for (const s of spec.sliders) zero[s.name] = 0;
        const s = withStates(p, lib, spec.sliders);
        file = fem.ToViewer(s.model, s.view);
        spec.fixedLoads = s.factors.fixed === 1;
        points.push({ at: zero });
        for (const q of spec.sliders) points.push({ at: Object.assign({}, zero, { [q.name]: q.ref }) });
    } else {
        const grid = {};
        for (const s of spec.sliders) grid[s.name] = s.grid;
        const study = {
            name: "values", label: "Values of the simulator", play: spec.sliders[0].name,
            parameters: spec.sliders.map((s) => ({ name: s.name, label: s.label, units: s.units, default: p[s.name] })),
            families: [{ name: "all", label: "Values of the simulator", grid: grid }],
        };
        const view = Object.assign({}, loose(example(p, lib)).view || {});
        delete view.animation;
        const list = fem.Points(study);
        file = fem.ParametricModel(study, list.map((q) => ({ parameters: q, model: loose(example(at(q), lib)).model })), view);
        const wrong = file.points.filter((q) => q.problem);
        if (wrong.length) throw new Error("points without results: " + JSON.stringify(wrong.slice(0, 3)));
        for (const q of list) points.push({ at: q });
    }
    const solved = points.map((q) => {
        const ex = loose(example(noneMissing(spec, at(q.at)), lib));
        const r = fem.Solve(ex.model);
        ex.report(watched(r, seen), fem);
        return r;
    });
    // (what is read at the values shown, too)
    const now = loose(example(p, lib));
    now.report(watched(fem.Solve(now.model), seen), fem);
    points.forEach((q, i) => {
        q.r = {};
        for (const path in seen) {
            const [a, b] = path.split(".");
            const v = b === undefined ? solved[i][a] : (solved[i][a] || {})[b];
            q.r[path] = rounded(path === spec.first ? v.slice(0, 1) : v);
        }
    });
    const live = { mode: spec.mode, sliders: spec.sliders, others: spec.others, points: points };
    if (spec.fixedLoads) live.fixedLoads = true;
    if (read) live.read = read;
    return { file: file, live: live };
}

// the rows and the lists of a report with the live results against those of an analysis made for these values; and the
// displacements that the viewer adds up
function checkLive(live, p, file, tolerance, fields) {
    const fem = Go().All().fem, ex = loose(example(noneMissing(live, p), fem)), wrong = [];
    const truth = ex.report(fem.Solve(ex.model), fem), got = ex.report(resultsAt(live, p), fem);
    const near = (a, b, size) => Math.abs(a - b) <= tolerance * Math.max(Math.abs(a), Math.abs(b), size);
    (truth.rows || []).forEach((row, i) => {
        const g = got.rows[i];
        if (!g || g.q !== row.q || (typeof row.v === "number" ? !near(row.v, g.v, 1e-3) : row.v !== g.v)) wrong.push(row.q + ": " + (g && g.v) + " against " + row.v);
    });
    for (const k in truth.data || {}) {
        const a = [].concat(truth.data[k]), b = [].concat(got.data[k]), size = Math.max(...a.map(Math.abs));
        if (a.length !== b.length || a.some((x, i) => !near(x, b[i], size))) wrong.push("the curve " + k + ": " + JSON.stringify(b.slice(0, 40).map((x) => digits(x, 5))) + " against " + JSON.stringify(a.slice(0, 40).map((x) => digits(x, 5))));
    }
    if (!fields) return wrong;
    const view = Object.assign({}, ex.view || {});
    delete view.animation;
    const alone = fem.ToViewer(ex.model, view).results, meta = file.results.metadata, message = liveMessage(live, p);
    const weights = {};
    if (message.femResultsModalValues) for (const s of meta.states) weights[s.id] = message.femResultsModalValues[s.name] || 0;
    else {
        // (entries: the first step of the sequence and the last)
        const seq = meta.sequences[0], points = live.points.map((q) => q.at);
        const only = resultsAt({ mode: "grid", sliders: live.sliders, points: points.map((q, i) => ({ at: q, r: { w: points.map((x, j) => (i === j ? 1 : 0)) } })) }, p).w;
        seq.points.forEach((q, j) => { const i = points.findIndex((x) => live.sliders.every((s) => Math.abs(x[s.name] - (q.parameters || q)[s.name]) < 1e-9)); weights[seq.entries[0] + j] = only[i]; });
    }
    let compared = 0;
    for (const mesh of alone.meshResults.slice(0, 1)) { // (the strips of the diagrams have points where each load needs them)
        const other = file.results.meshResults.find((m) => m.name === mesh.name);
        for (const name of ["Disp_X", "Disp_Y", "Disp_Z", "Temperature", "Voltage"]) {
            const f = mesh.resultFields[name], g = other && other.resultFields[name];
            if (!f || !g || mesh.symbols) continue;
            const a = f.modalValues[name + "__" + f.numberOfModes].array, sum = new Array(a.length).fill(0);
            for (const id in weights) if (weights[id]) g.modalValues[name + "__" + id].array.forEach((v, i) => { sum[i] += weights[id] * v; });
            const size = Math.max(...a.map(Math.abs));
            compared++;
            if (g.modalValues[name + "__1"].array.length !== a.length || a.some((x, i) => Math.abs(x - sum[i]) > Math.max(1e-5, tolerance) * size + 1e-15)) wrong.push("the field " + name + " of " + mesh.name);
        }
    }
    if (!compared) wrong.push("no field was compared");
    return wrong;
}
