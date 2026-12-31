// ===== Examples_FEM: the node of the View tab of an example calculated when the twin was built =====
// An example too long to solve in a node (precomputed in its header): build.py ran it, saved its results in the slide and put
// here those that the sliders need (PRECOMPUTED). Nothing is solved: a View tab cannot. Each person moves its own sliders.
function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE) return null; // a message of another slide
    const { fem } = Go().All();
    const panel = {};
    const out = {};
    out.$slide = SLIDE;
    out[SLIDE] = panel;
    // what the sliders choose of that run: an instant of its animation and the results there (time) or, of a model with
    // states, their coefficients (message)
    const now = loose(precomputedAt)(PRECOMPUTED, p, fem);
    panel.text = PRECOMPUTED.text;
    Object.assign(panel, PRECOMPUTED.data, now.data);
    panel.table = resultsTable(now.rows);
    if (now.message) Object.assign(out, now.message);
    else out.femAnimation = { action: "pause", time: now.time };
    panel.status = "✅ " + (now.status || "Precomputed when the twin was built (" + (PRECOMPUTED.ms / 1000).toFixed(0) + " s): play its animation with the bar of the 3D model");
    return { topic: msg.topic, payload: out };
}
