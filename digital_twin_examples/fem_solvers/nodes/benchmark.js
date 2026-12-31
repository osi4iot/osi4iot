// ===== FEM solvers: skyline, MUMPS and the iterative one on the same solid =====
// A cantilever block of steel, clamped at its base with a load across its top: a column of 1 × 1 × 4 m (n elements per
// side of its section, 4n along it) or a cube of 1 m (n along each side). The simulator chooses the shape, n, the
// element and the solver; this node tells the size of
// the model (fem.Estimate, without solving it) and:
//   - "Calculate on the server": sends the model to the FEM Runner node (output 2), which has fem_runner solve it with
//     the solver chosen and save its results in the slide (fem_runner_type viewer). The Function "Server status" tells the end and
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
// and gives these solids, compact and of cells as long as wide, to the iterative solver from these equations (go.fem
// v0.18.0, its rule for "auto"). The log of the job has the last word: "Server status" reads it there
const ITERATIVE_MIN = 20000;
// the most operations of a factorisation by the skyline that a Function solves in its 10 s, with the export
const LOCAL_MAX_WORK = 6e9;
// fem.Estimate only up to these equations (it numbers the mesh, and a Function has 10 s)
const ESTIMATE_MAX = 300000;

// the nodes of a face of the section: TETRA10 has one in the middle of each side too
function topNodes(n, elemType) {
    const m = elemType === "TETRA10" ? 2 * n + 1 : n + 1;
    return m * m;
}

// the cells along the block: a column 4 m high (4n), or a cube of 1 m (n)
function along(n, shape) {
    return shape === "cube" ? n : 4 * n;
}

// the nodes of the mesh: the corners of the cells, and for TETRA10 the grid twice as fine
function meshNodes(n, elemType, shape) {
    const m = along(n, shape);
    return topNodes(n, elemType) * (elemType === "TETRA10" ? 2 * m + 1 : m + 1);
}

// the most nodes and elements go.fem generates for a brick
const MAX_GENERATED = 500000;

function blockModel(n, elemType, solver, shape) {
    return {
        problem: "structural",
        mesh: { brick: { lx: 1, ly: 1, lz: shape === "cube" ? 1 : 4, nx: n, ny: n, nz: along(n, shape), elemType: elemType } },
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
    const panel = { runs: "", sky_eq: [], sky_cpu: [], mumps_eq: [], mumps_cpu: [], iter_eq: [], iter_cpu: [], local_eq: [], local_cpu: [] };
    if (!list.length) {
        panel.runs = "_No runs yet: press **Calculate on the server**._";
        return panel;
    }
    const lines = ["| # | Mesh | Equations | Asked | Solved by | Where | CPU | Time | Memory | |", "|---|---|---|---|---|---|---|---|---|---|"];
    list.forEach((r, i) => {
        const ok = r.state === "done";
        lines.push("| " + (i + 1) + " | " + r.elemType + " " + (r.shape || "column") + " n=" + r.n + " | " + fmtCount(r.equations) + " | " + r.asked + " | **" + r.solver + "** | " +
            r.where + " | " + fmtSeconds(r.cpu) + " | " + fmtSeconds(r.wall) + " | " + (r.memoryMB ? Math.round(r.memoryMB) + " MB" : "—") + " | " +
            (ok ? "✅" : r.state ? "❌ " + r.state + (r.error ? ": " + String(r.error).slice(0, 80) : "") : "⏳") + " |");
        if (!ok) return;
        const series = r.where === "pipeline" ? "local" : r.solver === "MUMPS" ? "mumps" : r.solver === "iterative" ? "iter" : "sky";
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
        kv.SetValue(LAST_KEY, JSON.stringify({ n: p.n, elemType: p.elemType, solver: p.solver, shape: p.shape }));
    }
    const out = { $slide: SLIDE };
    const n = Math.round(p.n || 6);
    const elemType = p.elemType || "TETRA10";
    const shape = p.shape || "column";
    const asked = p.solver || "auto";
    let job = null;
    let panel = {};
    try {
        if (pressed("clear_block_runs")) kv.SetValue(RUNS_KEY, "[]");
        // the size: its nodes and equations (those of the bottom face are fixed) and, up to ESTIMATE_MAX equations, the
        // profile and operations as the skyline would factorise it (fem.Estimate numbers the mesh: some 9 s with
        // 1.4 M equations, too long for a Function; this pipeline has neither MUMPS nor the iterative solver: they would not validate here)
        const nodes = meshNodes(n, elemType, shape);
        const equations = 3 * (nodes - topNodes(n, elemType));
        const elements = (elemType === "HEXA8" ? 1 : 6) * n * n * along(n, shape);
        if (nodes > MAX_GENERATED || elements > MAX_GENERATED) {
            out[SLIDE] = Object.assign({ size: "⚠️ **" + elemType + ", " + shape + ", n = " + n + ":** " + fmtCount(nodes) + " nodes and " +
                fmtCount(elements) + " elements; go.fem generates at most " + fmtCount(MAX_GENERATED) + " of each. Choose a smaller n." },
                runsPanel(runs()));
            return [{ topic: msg.topic, payload: out }, null];
        }
        const e = equations <= ESTIMATE_MAX ? fem.Estimate(blockModel(n, elemType, "skyline", shape)) : null;
        const byIterations = asked === "iterative" || (asked === "auto" && equations >= ITERATIVE_MIN);
        const byMumps = asked === "mumps" || (asked === "auto" && (!e || e.operations >= MUMPS_MIN_WORK));
        const solver = byIterations ? "iterative" : byMumps ? "MUMPS" : "skyline";
        panel.size = "**" + elemType + ", " + shape + ", n = " + n + ":** " + fmtCount(nodes) + " nodes, **" + fmtCount(equations) + " equations**" +
            (e ? ", profile " + fmtCount(e.profile) + " (" + Math.round((e.profile * 8) / 1048576) + " MB for the skyline), " +
                e.operations.toExponential(2) + " operations of a factorisation by the skyline"
                : " (too many to number in a Function: no profile)") +
            ". On the server, " + (solver === "iterative" ? "the **iterative** solver solves it, without factors" : "**" + solver + "** factorises it") +
            (asked === "auto" ? " (auto: the iterative solver from " + fmtCount(ITERATIVE_MIN) + " equations in a compact solid; below, MUMPS from " +
                MUMPS_MIN_WORK.toExponential(0) + " operations)" : "") +
            ". The server checks that it fits in the memory of its replica (80 % of its container) before solving it.";
        const run = { n: n, elemType: elemType, shape: shape, equations: equations, asked: asked, solver: solver };
        if (pressed("solve_block_on_server")) {
            kv.SetValue(NEXT_KEY, JSON.stringify(Object.assign({ where: "server" }, run)));
            job = { fem_runner_type: "viewer", model: blockModel(n, elemType, asked, shape) };
            panel.server = "🚀 **Sent to the FEM Runner node:** " + elemType + " " + shape + " n=" + n + ", " + solver + ". Below, what the server says.";
        } else if (pressed("solve_block_in_pipeline")) {
            if (!e || e.operations > LOCAL_MAX_WORK) {
                panel.server = "⚠️ **Too large for the pipeline** (" + (e ? e.operations.toExponential(1) + " operations, at most " +
                    LOCAL_MAX_WORK.toExponential(0) : fmtCount(equations) + " equations") + " in the 10 s of a Function): calculate it on the server.";
            } else {
                const begin = Date.now();
                const model = blockModel(n, elemType, "skyline", shape);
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
