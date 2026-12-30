// ===== Riverside estate: the loads of OpenFOAM on the warehouse =====
// The three outputs of the FEM Runner node "the warehouse under OpenFOAM" come here: accepted, progress and the end.
// The message of the job accepted has payload.windLoad: what the node loaded (the faces near the walls and roof of the
// warehouse, q, the least and greatest pressure, the force of the wind in the axes of the box: x east, y north, z up).
// The texts go to dtm2sim (output 1); the box, its displacements and stresses are drawn in the 3D panel of the slide.
const SLIDE = "loads";

const fmt = (x, d) => (x === null || x === undefined || isNaN(x) ? "–" : Number(x).toFixed(d));

function loadsTable(w) {
    const f = w.force || [0, 0, 0];
    const lines = [
        "**The wind of OpenFOAM on the warehouse** (" + fmt(w.speed, 0) + " m/s from " + fmt(w.direction, 0) + "°; cases `" + w.key + "`)",
        "",
        "| | |",
        "|---|---|",
        "| Dynamic pressure q | " + fmt(w.q / 1000, 2) + " kN/m² |",
        "| Elements loaded | " + w.loaded + " of " + w.faces + " |",
        "| Pressure, from / to | " + fmt(w.minPressure / 1000, 2) + " / " + fmt(w.maxPressure / 1000, 2) + " kN/m² (+ pushes in) |",
        "| Horizontal force | " + fmt(Math.hypot(f[0], f[1]) / 1000, 0) + " kN |",
        "| Vertical force | " + fmt(f[2] / 1000, 0) + " kN" + (f[2] > 0 ? " (uplift)" : "") + " |",
    ];
    for (const warning of w.warnings || []) lines.push("", "⚠️ " + warning);
    return lines.join("\n");
}

function process(msg) {
    const p = msg.payload || {};
    const out = {}; // no $slide: the values of the other nodes stay
    const panel = {};
    out[SLIDE] = panel;
    if ("accepted" in p) {
        if (!p.accepted) {
            panel.state = "❌ The warehouse was not loaded: " + p.error +
                (String(p.error).includes("no cases of OpenFOAM")
                    ? "\n\nPress **Calculate this wind** in the slide **Buildings** first, and wait until it ends." : "");
            return { topic: msg.topic, payload: out }; // one output: the message, not a list
        }
        panel.state = "⏳ The warehouse is being solved (job `" + p.jobId + "`).";
        if (p.windLoad) panel.loads = loadsTable(p.windLoad);
        return { topic: msg.topic, payload: out };
    }
    if (!("attempts" in p)) return null; // progress
    panel.state = p.state === "done"
        ? "✅ The warehouse under this wind is drawn in the 3D panel: its displacements and the stresses of its walls and roof."
        : "❌ The warehouse " + p.state + (p.error ? ": " + p.error : "");
    return { topic: msg.topic, payload: out };
}
