// ===== Examples_FEM: the node of an Operate tab =====
// The button Calculate of the slide launches the Action of this example, with the values of its sliders (msg.payload, with
// $slide); who pressed it sees the result. The example above builds the model with them
// (example(p, fem) → {model, view, report}); here it is solved, drawn in the slide's 3D Model panel in real time
// (fem.ViewerUpdate → femModelUpdate) and its results go to the slide's text panels as dtm2sim.<SLIDE>.…
function process(msg) {
    const p = msg.payload || {};
    if (p.$slide && p.$slide !== SLIDE) return null; // (launched without a slide, as by the API, it is this one)
    // another button of the slide: its Action says which one
    if (p.action && BUTTONS[p.action.name]) p[BUTTONS[p.action.name]] = 1;
    const { fem } = Go().All();
    const begin = Date.now();
    const panel = {};
    const out = {};
    out.$slide = SLIDE;
    out[SLIDE] = panel;
    try {
        const ex = loose(example(p, fem)); // results, view, export, extra, states and submit are optional
        const r = ex.results ? fem.Solve(ex.model, { results: ex.results }) : fem.Solve(ex.model);
        const rep = (ex.report && ex.report(r, fem)) || {};
        panel.table = resultsTable(rep.rows || []);
        panel.text = rep.text || "";
        Object.assign(panel, rep.data || {});
        // the loads that the sliders of the View tab add up are states of the 3D model, here too
        const drawn = loose(STATES ? withStates(p, fem, STATES) : { model: ex.model, view: ex.view || {} });
        if (p.$export) { // only when the example is built (build.py): the 3D model saved in the slide
            return { export: ex.export ? ex.export(fem) : fem.ToViewer(drawn.model, drawn.view), model: ex.model, rows: rep.rows || [], panel: panel,
                     extra: ex.extra ? ex.extra(fem) : null, ms: Date.now() - begin };
        }
        // the model saved in the slide has the states that this one needs: only their factors are sent, by name
        if (ex.states) Object.assign(out, ex.states());
        else out.femModelUpdate = fem.ViewerUpdate(drawn.model, drawn.view); // a membrane model: the result just found
        // (the page may still have the factors of an earlier move of the sliders)
        if (drawn.factors && !ex.states) out.femResultsModalValues = drawn.factors;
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
