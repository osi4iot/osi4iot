// ===== Examples_FEM: the part every example shares =====
// The simulator of the slide sends its values (msg.payload, with $slide). The example above builds the model with them
// (example(p, fem) → {model, view, report}); here it is solved, drawn in the slide's 3D Model panel in real time
// (fem.ViewerUpdate → femModelUpdate) and its results go to the slide's text panels as dtm2sim.<SLIDE>.…
function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE) return null; // a message of another slide
    const { fem } = Go().All();
    const begin = Date.now();
    const panel = {};
    const out = {};
    out.$slide = SLIDE;
    out[SLIDE] = panel;
    // an example too long to solve live (precomputed in its header): build.py ran it when the twin was built, saved its
    // animation in the slide and put its results here; the node shows them
    if (PRECOMPUTED && !p.$export) {
        panel.table = resultsTable(PRECOMPUTED.rows);
        panel.text = PRECOMPUTED.text;
        Object.assign(panel, PRECOMPUTED.data);
        panel.status = "✅ Precomputed when the twin was built (" + (PRECOMPUTED.ms / 1000).toFixed(0) + " s): play its animation with the bar of the 3D model";
        // what the sliders choose of that run: an instant of its animation and the results there
        // or, of a reduced model, the coefficients of its fields (message)
        const now = loose(precomputedAt)(PRECOMPUTED, p, fem);
        if (now) {
            panel.table = resultsTable(now.rows);
            Object.assign(panel, now.data);
            if (now.message) Object.assign(out, now.message);
            else out.femAnimation = { action: "pause", time: now.time };
            if (now.status) panel.status = "✅ " + now.status;
        }
        return { topic: msg.topic, payload: out };
    }
    try {
        const ex = loose(example(p, fem)); // results, view, export, extra, states and submit are optional
        const r = ex.results ? fem.Solve(ex.model, { results: ex.results }) : fem.Solve(ex.model);
        const rep = (ex.report && ex.report(r, fem)) || {};
        panel.table = resultsTable(rep.rows || []);
        panel.text = rep.text || "";
        Object.assign(panel, rep.data || {});
        if (p.$export) { // only when the example is built (build.py): the 3D model saved in the slide
            return { export: ex.export ? ex.export(fem) : fem.ToViewer(ex.model, ex.view || {}), model: ex.model, rows: rep.rows || [], panel: panel,
                     extra: ex.extra ? ex.extra(fem) : null, ms: Date.now() - begin };
        }
        // the model saved in the slide has the states that this one needs: only their factors are sent, by name
        if (ex.states) Object.assign(out, ex.states());
        else out.femModelUpdate = fem.ViewerUpdate(ex.model, ex.view || {}); // a membrane model: the result just found
        panel.status = "✅ Solved in " + (Date.now() - begin) + " ms (" + (r.solver || "") + ")";
        if (r.warnings && r.warnings.length) panel.status += "\n\n⚠️ " + r.warnings.slice(0, 2).join(" · ");
        // a job for a FEM Runner node (an example with server: true has a second output): the node sends it to fem_runner
        if (ex.submit) {
            const job = ex.submit(fem);
            return [{ topic: msg.topic, payload: out }, job ? { topic: msg.topic, payload: job } : null];
        }
    } catch (e) {
        const list = e && e.errors && e.errors.length ? e.errors.slice(0, 4).map((x) => "`" + x.path + "`: " + x.message).join(" · ") + (e.errors.length > 4 ? " … (" + e.errors.length + " errors)" : "") : "";
        panel.status = "❌ " + (list || (e && e.message) || String(e));
    }
    return { topic: msg.topic, payload: out };
}

// a value whose keys the editor of the platform must not check (the optional parts of an example)
function loose(x) {
    return x;
}

// rows [{q, v, unit, target, ref, tol}] → a markdown table: the value of go.fem, the target, the difference and its source
function resultsTable(rows) {
    if (!rows.length) return "";
    const fmt = (x) => (typeof x !== "number" ? String(x) : x === 0 ? "0" : Math.abs(x) >= 1e5 || Math.abs(x) < 1e-3 ? x.toExponential(3) : String(Number(x.toPrecision(4))));
    const lines = ["| Quantity | go.fem | Target | Diff. | Reference |", "|---|---|---|---|---|"];
    for (const row of rows) {
        const unit = row.unit ? " " + row.unit : "";
        let target = "—", diff = "", ref = row.ref || "";
        if (typeof row.target === "number") {
            target = fmt(row.target) + unit;
            const rel = row.target !== 0 && !row.abs;
            const d = rel ? (row.v - row.target) / Math.abs(row.target) : row.v - row.target;
            const ok = Math.abs(d) <= (row.tol === undefined ? 0.02 : row.tol);
            diff = (ok ? "✅ " : "⚠️ ") + (rel ? (100 * d).toFixed(2) + " %" : fmt(d) + unit);
        }
        lines.push("| " + row.q + " | **" + fmt(row.v) + unit + "** | " + target + " | " + diff + " | " + ref + " |");
    }
    return lines.join("\n");
}
