// ===== FEM solvers: what the FEM Runner node says =====
// Its three outputs come here: accepted (the job has an id: the run just sent is kept under it), progress, and the end,
// which adds the run to the table with its CPU, time and memory (those of fem_runner's whole job: reading the model,
// solving it and writing its results for the viewer, which are saved in the slide).
// Each slide has its own copy of this node: build.py puts its name here.
const SLIDE = "solvers";
const KEYS = { solvers: "solver" }[SLIDE] || SLIDE; // of the twin's store, as the node of the slide has them
const RUNS_KEY = KEYS + "_runs";
const NEXT_KEY = KEYS + "_next";
const JOB_KEY = KEYS + "_job_"; // + the id of a job: its run, until it ends
// a slide without a table to draw again (the FEM JSON in the node) has a node of one output
const REFRESH = !["cantilever"].includes(SLIDE);

const fmtSeconds = (s) => (s < 10 ? s.toFixed(2) + " s" : s < 90 ? s.toFixed(1) + " s" : (s / 60).toFixed(1) + " min");

function read(kv, key, empty) {
    try {
        const v = kv.GetStringValue(key);
        return v ? JSON.parse(v) : empty;
    } catch (e) {
        return empty;
    }
}

// the solver that the log of a job names: "solver: MUMPS (direct), chosen by auto: …", "solved in 2 s by the solver iterative"
function solverIn(log) {
    const after = /iterative, then direct \((\w+)\)/.exec(String(log || "")); // the iterative one gave up
    if (after) return after[1];
    const found = /(?:^|\s)solver:? (iterative|MUMPS|skyline)\b/.exec(String(log || ""));
    return found ? found[1] : "";
}

function process(msg) {
    const p = msg.payload || {};
    const kv = Go().KvStore();
    let text;
    if ("accepted" in p) {
        if (p.accepted) {
            const run = read(kv, NEXT_KEY, null);
            if (run) kv.SetValue(JOB_KEY + p.jobId, JSON.stringify(run));
            text = "🖥️ **Accepted by the server** (job `" + p.jobId + "`): it waits for a replica of fem_runner.";
        } else {
            text = "❌ **Refused by the server:** " + p.error;
        }
    } else if ("attempts" in p) {
        const run = read(kv, JOB_KEY + p.jobId, null);
        kv.DeleteEntry(JOB_KEY + p.jobId);
        if (run) {
            const runs = read(kv, RUNS_KEY, []);
            runs.push(Object.assign(run, { jobId: p.jobId, state: p.state, error: p.error || "", cpu: p.cpuSeconds, wall: p.wallSeconds,
                memoryMB: p.peakMemoryMB }));
            kv.SetValue(RUNS_KEY, JSON.stringify(runs));
        }
        const what = run ? run.elemType + " " + (run.shape || "column") + " n=" + run.n + " by " + run.solver : "the job";
        if (p.state === "done") {
            text = "✅ **Done on the server:** " + what + ", CPU " + fmtSeconds(p.cpuSeconds) + ", " + fmtSeconds(p.wallSeconds) + ", " +
                Math.round(p.peakMemoryMB || 0) + " MB" + (p.savedToSlide ? ". Its results are in the 3D panel." :
                    ". ⚠️ Not saved in the slide" + (p.saveError ? ": " + p.saveError : "") + ".");
        } else {
            text = "❌ **The job " + p.state + "** (" + what + ", CPU " + fmtSeconds(p.cpuSeconds || 0) + ")" + (p.error ? ": " + p.error : "");
        }
        // the table is drawn again by the node of the slide: it is asked to, as if the simulator had sent its values
        if (!REFRESH) return { topic: msg.topic, payload: panel(text) };
        return [{ topic: msg.topic, payload: panel(text) }, { topic: "sim2dtm", payload: { $slide: SLIDE, $refresh: true } }];
    } else {
        const named = solverIn(p.log);
        const run = named ? read(kv, JOB_KEY + p.jobId, null) : null;
        if (run && run.solver !== named) kv.SetValue(JOB_KEY + p.jobId, JSON.stringify(Object.assign(run, { solver: named })));
        text = "⏳ **Calculating on the server:** " + p.state + ", CPU " + fmtSeconds(p.cpuSeconds || 0) +
            (p.attempt > 1 ? " (attempt " + p.attempt + ")" : "") + (p.log ? "\n\n*The solver says:* " + String(p.log).slice(0, 160).replace(/[*_`]/g, " ") : "");
    }
    return REFRESH ? [{ topic: msg.topic, payload: panel(text) }, null] : { topic: msg.topic, payload: panel(text) };
}

function panel(text) {
    const out = { $slide: SLIDE };
    out[SLIDE] = { server: text };
    return out;
}
