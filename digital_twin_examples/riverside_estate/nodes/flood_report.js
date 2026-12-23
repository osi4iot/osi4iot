// ===== Riverside estate: what the flood did at the warehouse =====
// The three outputs of the FEM Runner node of type flood come here. At the end, result.probes has the water at the
// warehouse (the probe of the scenario): its greatest depth and speed and when the water arrived. The texts go to
// dtm2sim (output 1) and the depth and the hours to the arrival to the Alarm node (output 2). The Map panel shows the
// whole flood (the geo sets flood and flood_max of the slide).
const SLIDE = "site";

const fmt = (x, d) => (x === null || x === undefined || isNaN(x) ? "–" : Number(x).toFixed(d));

function process(msg) {
    const p = msg.payload || {};
    const out = {};
    const panel = {};
    out[SLIDE] = panel;
    if ("accepted" in p) {
        panel.flood = p.accepted ? "⏳ The flood is being simulated (job `" + p.jobId + "`)." : "❌ The flood was refused: " + p.error;
        return [{ topic: msg.topic, payload: out }, null];
    }
    if (!("attempts" in p)) {
        if ("jobId" in p) panel.flood = "⏳ Simulating the flood: " + fmt(p.wallSeconds || 0, 0) + " s, CPU " + fmt(p.cpuSeconds || 0, 0) + " s";
        return [{ topic: msg.topic, payload: out }, null];
    }
    if (p.state !== "done" || !p.result) {
        panel.flood = "❌ The flood " + p.state + (p.error ? ": " + p.error : "");
        return [{ topic: msg.topic, payload: out }, null];
    }
    const r = p.result;
    let scenario = null;
    try {
        scenario = JSON.parse(Go().KvStore().GetStringValue("riverside_flood_next"));
    } catch (e) { /* none */ }
    const at = (r.probes || []).find((x) => x.name === "warehouse");
    const lines = [
        "✅ **Flood simulated**" + (scenario ? " (" + scenario.peak + " m³/s, " + scenario.rain + " mm/h)" : "") + ": " +
            fmt(r.floodedArea / 10000, 1) + " ha under water, " + fmt(r.maxDepth, 2) + " m at the deepest, CPU " + fmt(p.cpuSeconds || 0, 0) + " s.",
        "",
    ];
    let depth = 0, arrival = -1;
    if (at) {
        depth = at.maxDepth;
        arrival = at.arrival;
        lines.push("| At the warehouse | |", "|---|---|",
            "| Greatest depth | " + fmt(at.maxDepth, 2) + " m |",
            "| Greatest speed | " + fmt(at.maxSpeed, 2) + " m/s |",
            "| The water arrives | " + (at.arrival < 0 ? "it does not" : "after " + fmt(at.arrival / 3600, 1) + " h") + " |");
        if (at.maxDepth >= 0.3) lines.push("", "⚠️ **Over 0.3 m:** goods on the floor and the electrical boards at risk; close the doors with barriers.");
    } else {
        lines.push("_The result has no probe at the warehouse._");
    }
    panel.flood = lines.join("\n");
    return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { depth: depth, arrivalHours: arrival < 0 ? -1 : Math.round(arrival / 360) / 10 } }];
}
