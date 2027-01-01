// ===== Riverside estate: the frame of the warehouse under the local wind =====
// The FEM Runner node "the frame of the warehouse" says here whether it was accepted, and its end when it was not done;
// the node "FEM Results: the frame" gives what it calculated: payload.values (its greatest bending moment, the drift of the eaves and
// the vertical reaction of each foot), the check of the drift, and payload.run, the version of the model warehouse_frame
// of the tab FEM Models. The text goes to dtm2sim.
const SLIDE = "warehouse";
const LIMIT = 8000 / 150; // mm: h/150, as in the check of the node FEM Results

const fmt = (x, d) => (x === null || x === undefined || isNaN(x) ? "–" : Number(x).toFixed(d));

function process(msg) {
    const p = msg.payload || {};
    const out = {}; // no $slide: the values of the other nodes stay
    const say = (text) => {
        out[SLIDE] = { frame: text };
        return { topic: msg.topic, payload: out };
    };
    if ("accepted" in p) return p.skipped ? null : say(p.accepted ? "⏳ The frame is being solved (job `" + p.jobId + "`)." : "❌ The frame was refused: " + p.error);
    if ("attempts" in p) return p.state === "done" ? null : say("❌ The frame " + p.state + (p.error ? ": " + p.error : "")); // done: FEM Results says it
    const v = p.values;
    if (!v) return null;
    let wind = {};
    try {
        wind = JSON.parse(Go().KvStore().GetStringValue("riverside_frame_wind"));
    } catch (e) { /* none */ }
    const uplift = Math.min(v.west_foot_kN, v.east_foot_kN);
    return say([
        "**A portal frame under the peak wind** (" + (wind.fromEast ? "from the east" : "from the west") + ", q = " + fmt(wind.q, 2) + " kN/m², frames every " + wind.spacing + " m)",
        "",
        "| | |",
        "|---|---|",
        "| Greatest bending moment | " + fmt(v.moment_kNm, 1) + " kN·m |",
        "| Drift at the eaves | " + fmt(v.drift_mm, 1) + " mm " + (p.ok ? "✅" : "⚠️") + " (h/150 = " + fmt(LIMIT, 1) + " mm) |",
        "| Least vertical reaction | " + fmt(uplift, 1) + " kN" + (uplift < 0 ? " ⚠️ uplift: the anchors pull" : "") + " |",
        "",
        p.run ? "_Model `" + p.run.model + "`, version " + p.run.version + ", in the tab FEM Models._" : "",
    ].join("\n"));
}
