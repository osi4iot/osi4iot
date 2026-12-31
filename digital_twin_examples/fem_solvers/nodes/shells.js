// ===== FEM solvers: the solvers on a shell =====
// The roof of Scordelis and Lo, the classic test of shells: a cylindrical vault (radius 25, length 50, 80° of arc, 0.25
// thick) on rigid diaphragms at its two curved ends, its straight edges free, under its own weight of 90 per unit area.
// The simulator chooses n, the elements per side (2·n² triangles SHELL3D), and the solver; this node makes the mesh,
// tells its size (fem.Estimate, without solving it) and:
//   - "Calculate on the server": sends the model to the FEM Runner node (output 2), which has fem_runner solve it and
//     save its results in the slide. The Function "Server status (shells)" tells the end and adds the run to the table.
//   - "Solve in the pipeline": solved here by the skyline while it fits in the 10 s of a Function, with the deflection
//     at the middle of a free edge against the reference.
//   - "Clear the table": forgets the runs.
// The iterative solver is not here: it takes 3D solids only.
const SLIDE = "shells";
const RUNS_KEY = "shells_runs";
const NEXT_KEY = "shells_next"; // the run just sent, until the FEM Runner node accepts it
const LAST_KEY = "shells_last"; // the last values of the simulator, for a refresh asked by "Server status (shells)"
// fem_runner factorises by MUMPS from these operations of the skyline when the solver is "auto" (fem.MumpsMinWork)
const MUMPS_MIN_WORK = 1e8;
// the most operations of a factorisation by the skyline that a Function solves in its 10 s, with the export
const LOCAL_MAX_WORK = 3e9;
// the finest mesh that this node makes: 320 k triangles, some 3 s of its 10. A replica of fem_runner of 8 GB solves up to
// about n = 380, one of 12 GB all of them
const MAX_N = 400;
// the deflection at the middle of a free edge that the literature gives (MacNeal and Harder, 1985)
const REFERENCE = 0.3024;

const at = (n, i, j) => j * (n + 1) + i;

// the vault, its axis along y: n × n cells of two triangles, with alternating diagonals
function roofModel(n, solver) {
    const R = 25, L = 50, half = (40 * Math.PI) / 180;
    const nodes = [], elements = [], ends = [];
    for (let j = 0; j <= n; j++) {
        for (let i = 0; i <= n; i++) {
            const a = half * ((2 * i) / n - 1);
            nodes.push([+(R * Math.sin(a)).toFixed(5), +((L * j) / n).toFixed(5), +(R * Math.cos(a)).toFixed(5)]);
            if (j === 0 || j === n) ends.push(at(n, i, j));
        }
    }
    for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
            const a = at(n, i, j), b = a + 1, d = at(n, i, j + 1), c = d + 1;
            if ((i + j) % 2 === 0) elements.push([a, b, c], [a, c, d]);
            else elements.push([a, b, d], [b, c, d]);
        }
    }
    return {
        problem: "structural",
        elemType: "SHELL3D",
        nodes: nodes,
        elements: elements,
        sets: { ends: ends },
        materials: { concrete: { E: 4.32e8, nu: 0 } },
        sections: { vault: { t: 0.25 } },
        properties: [{ elements: "all", material: "concrete", section: "vault" }],
        // the diaphragms hold the ends in their plane; one node holds the vault along its axis
        supports: [{ nodes: "ends", fix: { ux: 0, uz: 0 } }, { nodes: [at(n, n / 2, n / 2)], fix: { uy: 0 } }],
        loads: [{ elements: "all", qz: -90 }],
        analysis: { type: "static", solver: solver },
    };
}

function runs() {
    try {
        const v = Go().KvStore().GetStringValue(RUNS_KEY);
        return v ? JSON.parse(v) : [];
    } catch (e) {
        return [];
    }
}

const fmtSeconds = (s) => (s === undefined || s === null ? "—" : s < 10 ? s.toFixed(2) + " s" : s < 90 ? s.toFixed(1) + " s" : (s / 60).toFixed(1) + " min");
const fmtCount = (x) => (x >= 1e6 ? (x / 1e6).toFixed(2) + " M" : x >= 1e4 ? (x / 1e3).toFixed(1) + " k" : String(x));

// the table of the runs and the series of the chart (CPU against equations, one series per solver)
function runsPanel(list) {
    const panel = { runs: "", sky_eq: [], sky_cpu: [], mumps_eq: [], mumps_cpu: [], local_eq: [], local_cpu: [] };
    if (!list.length) {
        panel.runs = "_No runs yet: press **Calculate on the server**._";
        return panel;
    }
    const lines = ["| # | n | Triangles | Equations | Solved by | Where | CPU | Time | Memory | |", "|---|---|---|---|---|---|---|---|---|---|"];
    list.forEach((r, i) => {
        const ok = r.state === "done";
        lines.push("| " + (i + 1) + " | " + r.n + " | " + fmtCount(2 * r.n * r.n) + " | " + fmtCount(r.equations) + " | **" + r.solver + "** | " +
            r.where + " | " + fmtSeconds(r.cpu) + " | " + fmtSeconds(r.wall) + " | " + (r.memoryMB ? Math.round(r.memoryMB) + " MB" : "—") + " | " +
            (ok ? "✅" : r.state ? "❌ " + r.state + (r.error ? ": " + String(r.error).slice(0, 80) : "") : "⏳") + " |");
        if (!ok) return;
        const series = r.where === "pipeline" ? "local" : r.solver === "MUMPS" ? "mumps" : "sky";
        panel[series + "_eq"].push(r.equations);
        panel[series + "_cpu"].push(r.cpu);
    });
    panel.runs = lines.join("\n");
    return panel;
}

function process(msg) {
    let p = msg.payload || {};
    if (p.$slide !== SLIDE && !p.action) return null; // the sliders of another slide
    const { fem } = Go().All();
    const kv = Go().KvStore();
    const pressed = (action) => !!p.action && p.action.name === action; // each button launches an Action node
    if (p.$refresh) {
        try {
            p = Object.assign(JSON.parse(kv.GetStringValue(LAST_KEY) || "{}"), { $slide: SLIDE });
        } catch (e) {
            p = { $slide: SLIDE };
        }
    } else {
        kv.SetValue(LAST_KEY, JSON.stringify({ n: p.n, solver: p.solver }));
    }
    const out = { $slide: SLIDE };
    const n = Math.max(4, 2 * Math.round((p.n || 16) / 2)); // even: a node at the middle of the edges
    const asked = p.solver || "auto";
    let job = null;
    const panel = {};
    try {
        if (pressed("clear_shells_runs")) kv.SetValue(RUNS_KEY, "[]");
        if (n > MAX_N) {
            out[SLIDE] = Object.assign({ size: "⚠️ **SHELL3D, n = " + n + ":** " + fmtCount(2 * n * n) + " triangles. This twin makes meshes up to n = " + MAX_N +
                " (the time of a Function): choose a smaller n." }, runsPanel(runs()));
            return [{ topic: msg.topic, payload: out }, null];
        }
        // this pipeline has no MUMPS: "mumps" would not validate here
        const model = roofModel(n, "skyline");
        const e = fem.Estimate(model);
        const solver = asked === "mumps" || (asked === "auto" && e.operations >= MUMPS_MIN_WORK) ? "MUMPS" : "skyline";
        panel.size = "**SHELL3D, n = " + n + ":** " + fmtCount(2 * n * n) + " triangles, " + fmtCount((n + 1) * (n + 1)) + " nodes of 6 degrees of freedom, **" +
            fmtCount(e.equations) + " equations**, profile " + fmtCount(e.profile) + " (" + Math.round((e.profile * 8) / 1048576) + " MB for the skyline), " +
            e.operations.toExponential(2) + " operations of a factorisation by the skyline. On the server, **" + solver + "** factorises it" +
            (asked === "auto" ? " (auto: MUMPS from " + MUMPS_MIN_WORK.toExponential(0) + " operations)" : "") + ".";
        const run = { n: n, elemType: "SHELL3D", shape: "vault", equations: e.equations, asked: asked, solver: solver };
        if (pressed("solve_shells_on_server")) {
            kv.SetValue(NEXT_KEY, JSON.stringify(Object.assign({ where: "server" }, run)));
            model.analysis.solver = asked;
            job = { fem_runner_type: "viewer", model: model };
            panel.server = "🚀 **Sent to the FEM Runner node:** n = " + n + ", " + solver + ". Below, what the server says.";
        } else if (pressed("solve_shells_in_pipeline")) {
            if (e.operations > LOCAL_MAX_WORK) {
                panel.server = "⚠️ **Too large for the pipeline** (" + e.operations.toExponential(1) + " operations, at most " +
                    LOCAL_MAX_WORK.toExponential(0) + " in the 10 s of a Function): calculate it on the server.";
            } else {
                const begin = Date.now();
                const view = fem.ToViewer(model);
                const solved = (Date.now() - begin) / 1000;
                const saved = fem.SaveToSlide(view, { slide: SLIDE });
                const w = -view.result.nodes.uz[at(n, 0, n / 2)];
                const list = runs();
                list.push(Object.assign({}, run, { asked: "skyline", solver: "skyline", where: "pipeline", cpu: solved, wall: solved,
                    memoryMB: e.memoryMB, state: saved && saved.saved !== false ? "done" : "failed" }));
                kv.SetValue(RUNS_KEY, JSON.stringify(list));
                const off = (100 * (w - REFERENCE)) / REFERENCE;
                panel.server = "✅ **Solved in the pipeline** by the skyline in " + fmtSeconds(solved) + " (with its export) and saved in 3D. The middle of the free edge goes down **" +
                    w.toFixed(4) + " m**, against the reference 0.3024 m (" + (off >= 0 ? "+" : "") + off.toFixed(1) + " %).";
            }
        }
    } catch (err) {
        const list = err && err.errors && err.errors.length ? err.errors.slice(0, 3).map((x) => "`" + x.path + "`: " + x.message).join(" · ") : "";
        panel.size = "❌ " + (list || (err && err.message) || String(err));
    }
    out[SLIDE] = Object.assign(panel, runsPanel(runs()));
    return [{ topic: msg.topic, payload: out }, job ? { topic: msg.topic, payload: job } : null];
}
