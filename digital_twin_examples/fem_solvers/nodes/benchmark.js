// ===== FEM solvers: skyline against MUMPS on the same solid =====
// A cantilever block (1 × 1 × 4 m, steel, clamped at its base, a load across its top) meshed with n elements per side
// of its section and 4n along it. The simulator chooses n, the element and the solver; this node tells the size of
// the model (fem.Estimate, without solving it) and:
//   - "Calculate on the server": sends the model to the FEM Runner node (output 2), which has fem_runner solve it with
//     the solver chosen and save its results in the slide (kind viewer). The Function "Server status" tells the end and
//     adds the run to the table.
//   - "Solve in the pipeline": small meshes only (a Function has 10 s); solved here by the skyline and saved in 3D.
//   - "Clear the table": forgets the runs.
// The runs are kept in the twin's store (key solver_runs), shared with "Server status".
const SLIDE = "solvers";
const RUNS_KEY = "solver_runs";
const NEXT_KEY = "solver_next"; // the run just sent, until the FEM Runner node accepts it
const LAST_KEY = "solver_last"; // the last values of the simulator, for a refresh asked by "Server status" ($refresh)
// fem_runner factorises by MUMPS from these operations of the skyline when the solver is "auto" (fem.MumpsMinWork)
const MUMPS_MIN_WORK = 1e8;
// the most operations of a factorisation by the skyline that a Function solves in its 10 s, with the export
const LOCAL_MAX_WORK = 6e9;

// the nodes of a face of the section: TETRA10 has one in the middle of each side too
function topNodes(n, elemType) {
    const m = elemType === "TETRA10" ? 2 * n + 1 : n + 1;
    return m * m;
}

function blockModel(n, elemType, solver) {
    return {
        problem: "structural",
        mesh: { brick: { lx: 1, ly: 1, lz: 4, nx: n, ny: n, nz: 4 * n, elemType: elemType } },
        materials: { steel: { E: 2.1e11, nu: 0.3, rho: 7850 } },
        properties: [{ elements: "all", material: "steel" }],
        supports: [{ nodes: "bottom", fix: "fixed" }],
        // 100 kN across the top face, shared evenly by its nodes
        loads: [{ nodes: "top", fx: 1e5 / topNodes(n, elemType) }],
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
    const panel = { sky_eq: [], sky_cpu: [], mumps_eq: [], mumps_cpu: [], local_eq: [], local_cpu: [] };
    if (!list.length) {
        panel.runs = "_No runs yet: press **Calculate on the server**._";
        return panel;
    }
    const lines = ["| # | Mesh | Equations | Asked | Factorised by | Where | CPU | Time | Memory | |", "|---|---|---|---|---|---|---|---|---|---|"];
    list.forEach((r, i) => {
        const ok = r.state === "done";
        lines.push("| " + (i + 1) + " | " + r.elemType + " n=" + r.n + " | " + fmtCount(r.equations) + " | " + r.asked + " | **" + r.solver + "** | " +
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
    if (p.$slide !== SLIDE) return null; // a message of another slide
    const { fem } = Go().All();
    const kv = Go().KvStore();
    if (p.$refresh) {
        try {
            p = Object.assign(JSON.parse(kv.GetStringValue(LAST_KEY) || "{}"), { $slide: SLIDE });
        } catch (e) {
            p = { $slide: SLIDE };
        }
    } else {
        kv.SetValue(LAST_KEY, JSON.stringify({ n: p.n, elemType: p.elemType, solver: p.solver }));
    }
    const out = { $slide: SLIDE };
    const n = Math.round(p.n || 6);
    const elemType = p.elemType || "TETRA10";
    const asked = p.solver || "auto";
    let job = null;
    let panel = {};
    try {
        if (p.clear === 1) kv.SetValue(RUNS_KEY, "[]");
        // the size, as the skyline would factorise it (this pipeline has no MUMPS: "mumps" would not validate here)
        const e = fem.Estimate(blockModel(n, elemType, "skyline"));
        const byMumps = asked === "mumps" || (asked === "auto" && e.operations >= MUMPS_MIN_WORK);
        const solver = byMumps ? "MUMPS" : "skyline";
        const nodes = topNodes(n, elemType) * (elemType === "TETRA10" ? 8 * n + 1 : 4 * n + 1);
        panel.size = "**" + elemType + ", n = " + n + ":** " + fmtCount(nodes) + " nodes, **" + fmtCount(e.equations) + " equations**, profile " +
            fmtCount(e.profile) + " (" + Math.round((e.profile * 8) / 1048576) + " MB for the skyline), " + e.operations.toExponential(2) +
            " operations of a factorisation by the skyline. On the server, **" + solver + "** factorises it" +
            (asked === "auto" ? " (auto: MUMPS from " + MUMPS_MIN_WORK.toExponential(0) + " operations)" : "") + ".";
        const run = { n: n, elemType: elemType, equations: e.equations, asked: asked, solver: solver };
        if (p.calc === 1) {
            kv.SetValue(NEXT_KEY, JSON.stringify(Object.assign({ where: "server" }, run)));
            job = { kind: "viewer", model: blockModel(n, elemType, asked) };
            panel.server = "🚀 **Sent to the FEM Runner node:** " + elemType + " n=" + n + ", " + solver + ". Below, what the server says.";
        } else if (p.local === 1) {
            if (e.operations > LOCAL_MAX_WORK) {
                panel.server = "⚠️ **Too large for the pipeline** (" + e.operations.toExponential(1) + " operations, at most " +
                    LOCAL_MAX_WORK.toExponential(0) + " in the 10 s of a Function): calculate it on the server.";
            } else {
                const begin = Date.now();
                const model = blockModel(n, elemType, "skyline");
                const view = fem.ToViewer(model);
                const solved = (Date.now() - begin) / 1000;
                const saved = fem.SaveToSlide(view, { slide: SLIDE });
                const list = runs();
                list.push(Object.assign({}, run, { asked: "skyline", solver: "skyline", where: "pipeline", cpu: solved, wall: solved,
                    memoryMB: e.memoryMB, state: saved && saved.saved !== false ? "done" : "failed" }));
                kv.SetValue(RUNS_KEY, JSON.stringify(list));
                panel.server = "✅ **Solved in the pipeline** by the skyline in " + fmtSeconds(solved) + " (with its export) and saved in 3D.";
            }
        }
    } catch (err) {
        const list = err && err.errors && err.errors.length ? err.errors.slice(0, 3).map((x) => "`" + x.path + "`: " + x.message).join(" · ") : "";
        panel.size = "❌ " + (list || (err && err.message) || String(err));
    }
    out[SLIDE] = Object.assign(panel, runsPanel(runs()));
    return [{ topic: msg.topic, payload: out }, job ? { topic: msg.topic, payload: job } : null];
}
