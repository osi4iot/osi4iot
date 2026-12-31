// ===== Examples_FEM: the node of the View tab =====
// Nothing is solved here: a View tab cannot. LIVE has what the report of the example reads of the analyses made when the twin
// was built; the message only moves the 3D model of the slide, whose file has those analyses whole. Each person moves its
// own sliders and sees its own results.
function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE) return null; // a message of another slide
    const panel = {};
    const out = {};
    out.$slide = SLIDE;
    out[SLIDE] = panel;
    // a slider that changes the structure, and not its loads
    const other = LIVE.others.filter((s) => p[s.name] !== s.value);
    if (other.length) {
        panel.status = "👉 Press **Calculate**: with another value of " + other.map((s) => "*" + s.label + "*").join(", ") + " it is another structure. The sliders that move at once are those of " + LIVE.sliders.map((s) => "*" + s.label + "*").join(", ") + ".";
        return { topic: msg.topic, payload: out };
    }
    const begin = Date.now();
    const { fem } = Go().All();
    // what the node only needed to make the model: the structure was checked, and read, when the twin was built
    const read = loose(LIVE).read;
    const lib = Object.assign({}, fem, { Check: () => [], FromSopy: () => read, FromScene: () => read });
    const ex = loose(example(p, loose(lib)));
    const r = resultsAt(LIVE, p);
    const rep = (ex.report && ex.report(r, lib)) || {};
    panel.table = resultsTable(rep.rows || []);
    panel.text = rep.text || "";
    Object.assign(panel, rep.data || {});
    out.femModelUpdate = "saved"; // the model of the slide, if Calculate had put another in its place
    Object.assign(out, liveMessage(LIVE, p));
    panel.status = "✅ " + (LIVE.mode === "loads" ? "Loads added up" : "Taken from " + LIVE.points.length + " analyses") + ", nothing solved (" + (Date.now() - begin) + " ms)";
    return { topic: msg.topic, payload: out };
}
