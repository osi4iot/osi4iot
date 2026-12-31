// ===== The sliders that a View tab answers (header "live"), without solving anything =====
// build.py analyses the example once for each of them and keeps in LIVE what its report reads of those results:
//   mode "loads"  a linear structure: the load of each slider alone (a state of the 3D model); they are added up
//   mode "grid"   a whole analysis at some values of the sliders (fem.ParametricModel); between two, they are interpolated
// This part is in the node of the View tab, in that of the Operate tab and in the build.

// the factor of the load of a slider: 1 at the value it was analysed with (a power 2 is a speed of rotation: v²)
function factorOf(s, value) {
    return Math.pow(value / s.ref, s.power || 1);
}

function sameJson(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

// the example with the load of each live slider in a case of its own: {model, view} for a file or an update with states
function withStates(p, fem, sliders) {
    const zero = Object.assign({}, p);
    for (const s of sliders) zero[s.name] = 0;
    const base = loose(example(zero, fem));
    const acts = (load) => Object.keys(load).some((k) => !["elements", "nodes", "boundary", "span", "atDistance", "at", "faces"].includes(k) && /[1-9]/.test(JSON.stringify(load[k])));
    const model = Object.assign({}, base.model);
    const loads = [], loadCases = {}, factors = {};
    const fixed = (base.model.loads || []).filter(acts);
    if (fixed.length) {
        for (const l of fixed) loads.push(Object.assign({}, l, { case: "fixed" }));
        loadCases.fixed = { type: "permanent", label: "Fixed loads" };
        factors.fixed = 1;
    }
    for (const s of sliders) {
        const alone = loose(example(Object.assign({}, zero, { [s.name]: s.ref }), fem)).model;
        for (const l of alone.loads || []) if (acts(l) && !(base.model.loads || []).some((b) => sameJson(b, l))) loads.push(Object.assign({}, l, { case: s.name }));
        loadCases[s.name] = { type: "variable", label: s.label };
        factors[s.name] = factorOf(s, p[s.name]);
    }
    model.loads = loads;
    model.loadCases = loadCases;
    // (with all the loads at zero there is no combination: the factors, sent apart, say so)
    const some = Object.keys(factors).some((k) => factors[k]);
    const view = Object.assign({}, base.view || {}, { superposition: some ? { combinations: [{ name: "now", label: "Values of the simulator", factors: factors }], show: "now" } : {} });
    return { model: model, view: view, factors: factors };
}

// numbers, lists and objects of the same form, added up with some weights; what is not a number is that of the first weight
function weighted(parts, weights) {
    const first = parts[0];
    if (typeof first === "number") {
        let sum = 0;
        for (let i = 0; i < parts.length; i++) sum += weights[i] * (typeof parts[i] === "number" ? parts[i] : 0);
        return sum;
    }
    if (Array.isArray(first)) return first.map((x, i) => weighted(parts.map((q) => (q ? q[i] : undefined)), weights));
    if (first && typeof first === "object") {
        const out = {};
        for (const k in first) out[k] = weighted(parts.map((q) => (q ? q[k] : undefined)), weights);
        return out;
    }
    return first;
}

// the results that the report reads ({"nodes.uy": […], …}) at the values of the sliders
function resultsAt(live, p) {
    const parts = [], weights = [];
    if (live.mode === "loads") {
        // r₀ + Σ f·(r − r₀): r₀ is that of the fixed loads
        let rest = 1;
        live.sliders.forEach((s, k) => {
            const f = factorOf(s, p[s.name]);
            rest -= f;
            parts.push(live.points[k + 1].r);
            weights.push(f);
        });
        parts.push(live.points[0].r);
        weights.push(rest);
    } else {
        // the points around: linear in each slider
        const around = live.sliders.map((s) => {
            const g = s.grid, v = Math.min(g[g.length - 1], Math.max(g[0], p[s.name]));
            let i = 0;
            while (i < g.length - 2 && v > g[i + 1]) i++;
            const w = (v - g[i]) / (g[i + 1] - g[i]);
            return [[g[i], 1 - w], [g[i + 1], w]].filter((q) => q[1] > 1e-9);
        });
        for (const point of live.points) {
            let w = 1;
            live.sliders.forEach((s, k) => {
                const hit = around[k].find((q) => Math.abs(q[0] - point.at[s.name]) < 1e-9);
                w *= hit ? hit[1] : 0;
            });
            if (w > 0) { parts.push(point.r); weights.push(w); }
        }
    }
    const sum = weighted(parts, weights), r = {};
    for (const path in sum) {
        const [a, b] = path.split(".");
        if (b === undefined) r[a] = sum[path];
        else (r[a] = r[a] || {})[b] = sum[path];
    }
    // the largest value is not a sum: it moves along the bar
    if (r.elements && r.elements.extremes) r.elements.extremes = r.elements.x.map((x, k) => ({ Mz: momentExtremes(x, r.elements.Mz[k], r.elements.Vy[k]) }));
    return loose(r);
}

// the largest and the least moment along a bar, and where. Between two points it is the cubic with those moments and those
// slopes (the shear): exact with point, uniform and trapezoidal loads
function momentExtremes(x, M, V) {
    let sign = 0; // of dM/dx = ±V
    for (let i = 1; i < x.length; i++) sign += (M[i] - M[i - 1]) * (V[i] + V[i - 1]);
    sign = sign < 0 ? -1 : 1;
    const e = { max: -Infinity, xMax: 0, min: Infinity, xMin: 0 };
    const see = (m, at) => {
        if (m > e.max) { e.max = m; e.xMax = at; }
        if (m < e.min) { e.min = m; e.xMin = at; }
    };
    for (let i = 0; i < x.length; i++) {
        see(M[i], x[i]);
        const h = x[i + 1] - x[i];
        if (!(h > 1e-9)) continue;
        // M = M₀ + a·t + b·t² + c·t³, t from 0 to 1
        const a = sign * V[i] * h, a1 = sign * V[i + 1] * h, d = M[i + 1] - M[i], b = 3 * d - 2 * a - a1, c = a + a1 - 2 * d;
        const root = Math.sqrt(Math.max(0, b * b - 3 * a * c)), q = -(b + (b < 0 ? -root : root));
        for (const t of [q / (3 * c), a / q]) if (t > 0 && t < 1) see(M[i] + t * (a + t * (b + t * c)), x[i] + t * h);
    }
    return e;
}

// what moves the 3D model of the slide to the values of the sliders
function liveMessage(live, p) {
    const at = {};
    if (live.mode === "loads") {
        if (live.fixedLoads) at.fixed = 1;
        for (const s of live.sliders) at[s.name] = factorOf(s, p[s.name]);
        return { femResultsModalValues: at };
    }
    for (const s of live.sliders) at[s.name] = p[s.name];
    return { femResultsParameters: at };
}
