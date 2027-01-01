// ===== Riverside estate: the wind around the buildings =====
// The three outputs of the FEM Runner node of type cfd_wind come here: accepted, progress and the end. fem_runner
// calculates with OpenFOAM a case for each direction around the warehouse and the buildings of OpenStreetMap, the first
// time (hours); then each wind asked for only mixes them. At the end the wind at 1.75 m and 10 m is in the geo
// set cfd_wind of the slide "buildings", and payload.result.probes has it at the door of the warehouse. This node writes
// it for the slide (output 1, dtm2sim) and sends the strongest wind at the door to the Alarm node (output 2).
// A job of comfort (the button Calculate the comfort) mixes the same cases with the wind climate of ERA5:
// payload.result.comfort has the share of the area in each class and the class at the door.
const SLIDE = "buildings";
const GEOMETRY = "geometry"; // the slide of the geometry of the calculation
const PEDESTRIAN = 0; // the first height: 1.75 m

const fmt = (x, d) => (x === null || x === undefined || isNaN(x) ? "–" : Number(x).toFixed(d));
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
// the time of a state: its seconds from the start of the set
const timeOf = (start, t) => {
    const ms = Date.parse(start || "");
    return isNaN(ms) ? fmt(t / 3600, 0) + " h after the first hour" : new Date(ms + t * 1000).toISOString().slice(5, 16).replace("T", " ") + " UTC";
};

// the classes of the criteria (1 to 5) and the steps of safety (0 to 2)
const CLASSES = {
    lawson: ["🟦 sitting", "🟩 standing", "🟨 strolling", "🟧 walking", "🟥 uncomfortable"],
    nen8100: ["🟦 A", "🟩 B", "🟨 C", "🟧 D", "🟥 E"],
};
const SAFETY = {
    lawson: ["safe", "unsafe for the frail and the cyclists", "unsafe for everybody"],
    nen8100: ["no danger", "limited risk", "dangerous"],
};
const pct = (x) => fmt(x * 100, 0) + "%";

function comfortReport(p, r) {
    const c = r.comfort;
    const names = CLASSES[c.criteria] || CLASSES.lawson;
    const safety = SAFETY[c.criteria] || SAFETY.lawson;
    const areas = (c.areas || [])[PEDESTRIAN] || [];
    const unsafe = (c.safetyAreas || [])[PEDESTRIAN] || [];
    const lines = [
        "**The comfort of the pedestrians at 1.75 m** (" + (c.criteria === "nen8100" ? "NEN 8100" : "Lawson") +
            (c.gusts ? ", with the gusts" : "") + "; the climate of ERA5, × " + fmt(c.factor, 2) + " to the ground of the site)",
        "",
        "| Class | Area |",
        "|---|---|",
    ];
    for (let k = 0; k < names.length; k++) lines.push("| " + names[k] + " | " + pct(areas[k]) + " |");
    lines.push("| ⚠️ " + safety[1] + " or worse | " + pct((unsafe[1] || 0) + (unsafe[2] || 0)) + " |");
    const door = (c.probes || [])[0];
    if (door && door.class[PEDESTRIAN] !== null) {
        const k = door.class[PEDESTRIAN];
        lines.push("", "**At the door:** " + names[k - 1] + "; " + fmt(door.speed5[PEDESTRIAN], 1) + " m/s 5% of the time, above 5 m/s " +
            fmt(door.over5[PEDESTRIAN], 1) + "% of the time; " + safety[door.safety[PEDESTRIAN]] + ".");
    }
    lines.push("", "_Turn on the layer **Comfort at 1.75 m** of the map._");
    return lines.join("\n");
}

// what is analysed, and where the heights of the other buildings come from (the colours and the collections are those of
// the model the node draws)
function heightsReport(b) {
    const ORIGIN = { height: "given in metres", levels: "from its floors in OpenStreetMap", catastro: "from the Catastro", added: "from the Catastro",
        assumed: "assumed" };
    const analysed = b.analysed || [];
    const names = analysed.map((a) => "**" + a.name + "**" + (a.from === "scene" ? "" : " (" + fmt(a.height, 1) + " m, " + ORIGIN[a.from] + ")"));
    const lines = ["**" + b.total + " buildings in the calculation**", "", "| Colour | Its height comes from | Buildings |", "|---|---|---|"];
    // those analysed are in red, not in the colour of their height
    const row = (mark, text, from) => {
        const n = (b[from] || 0) - analysed.filter((a) => a.from === from).length;
        if (n > 0) lines.push("| " + mark + " | " + text + " | " + n + " |");
    };
    row("🟦 blue", "given in metres", "height");
    row("🟦 teal", "its floors in OpenStreetMap", "levels");
    row("🟩 green", "the floors of the Catastro", "catastro");
    row("🟨 yellow", "a building that only the Catastro has", "added");
    row("🟧 orange", "assumed: " + b.assumedHeight + " m", "assumed");
    if (names.length > 0) lines.splice(1, 0, "", "🟥 In red, what is analysed: " + names.join(", ") + ".");
    const d = b.domain;
    if (d) lines.push("", "**The domain**, for the wind from " + fmt(d.direction, 0) + "°: " + fmt(d.length, 0) + " m along the wind, " + fmt(d.width, 0) + " m across it and " +
        fmt(d.height, 0) + " m high. The wind enters by the blue face and leaves by the orange one.");
    return lines.join("\n");
}

// the job of the button Draw the mesh: OpenFOAM only makes the mesh of a direction, and the node draws it in the slide
function meshReport(p) {
    if ("accepted" in p) {
        return p.accepted ? "⏳ The mesh is asked for (job `" + p.jobId + "`): OpenFOAM makes it when its turn comes, after a wind that is being calculated." :
            "❌ The mesh was refused: " + p.error;
    }
    if (!("attempts" in p)) return "⏳ OpenFOAM is making the mesh: " + fmt((p.wallSeconds || 0) / 60, 0) + " min. It takes some minutes.";
    if (p.state !== "done") return "❌ The mesh " + p.state + (p.error ? ": " + p.error : "");
    if (p.drawError) return "❌ The mesh is made, but it was not drawn: " + p.drawError;
    const m = (p.result || {}).mesh || {};
    const thousands = (x) => (String(Math.round((x || 0) / 1000)) + "000").replace(/\B(?=(\d{3})+$)/g, " ");
    const lines = ["**The mesh of OpenFOAM**, for the wind from " + fmt(m.direction, 0) + "°: about " + thousands(m.cells) + " cells, " +
        fmt(100 * (m.hexahedra || 0) / (m.cells || 1), 0) + "% of them hexahedra, from " + fmt(m.cell, 0) + " m far away to " + fmt(m.cellSize, 1) +
        " m on the buildings. The box is " + fmt(m.length, 0) + " × " + fmt(m.width, 0) + " × " + fmt(m.height, 0) + " m."];
    const lost = m.lost || [];
    if (lost.length > 0) lines.push("", "⚠️ Too small for the cells, not in the calculation (" + lost.length + "): " + lost.slice(0, 8).join(", ") + (lost.length > 8 ? "…" : "") + ".");
    if (m.full) lines.push("", "⚠️ The mesher reached the most cells of the settings: some buildings may have larger cells.");
    const gb = (mb) => fmt(mb / 1000, 1) + " GB";
    const at = (p.result || {}).atATime;
    if (m.memoryMB && at === 0) {
        lines.push("", "⚠️ **It does not fit in the memory**: calculating a direction takes about " + gb(m.memoryMB) + ", and fem_runner may use " +
            gb((p.result || {}).jobMemoryMB) + ". Larger cells, a smaller area or more memory.");
    } else if (m.memoryMB) {
        lines.push("", "Calculating a direction takes about " + gb(m.memoryMB) + " of memory: fem_runner does " + at + " at a time.");
    }
    return lines.join("\n");
}

// (the directions whose mean is steady are no warning: the report says it)
const STEADY = /directions did not converge .* that of the pressures is steady/;

// the mesh reached the most cells, or the memory allows few directions at a time: told while it is calculated and at the end
const warningsOf = (p, r) => {
    const all = (p.warnings || []).concat((r || {}).warnings || []);
    return all.filter((w, k) => all.indexOf(w) === k && !STEADY.test(w)).map((w) => "\n\n⚠️ " + w.charAt(0).toUpperCase() + w.slice(1) + ".").join("");
};

function process(msg) {
    const p = msg.payload || {};
    const out = {}; // no $slide: the values of the other nodes stay
    const panel = {};
    if (p.mesh === true) {
        out[GEOMETRY] = { mesh: meshReport(p) };
        if (p.buildings) out[GEOMETRY].state = heightsReport(p.buildings);
        return [{ topic: msg.topic, payload: out }, null];
    }
    out[SLIDE] = panel;
    if ("accepted" in p) {
        if (p.buildings) out[GEOMETRY] = { state: heightsReport(p.buildings), mesh: "" };
        if (p.skipped) { // drawn, or the same buildings and winds as the last job
            delete out[SLIDE];
            return p.buildings ? [{ topic: msg.topic, payload: out }, null] : null;
        }
        if (!p.accepted && !p.buildings) out[GEOMETRY] = { mesh: "❌ " + p.error };
        panel.cfd = p.accepted ? "⏳ The wind around the buildings is sent (job `" + p.jobId + "`): it is calculated when its turn comes." : "❌ The wind around the buildings was refused: " + p.error;
        return [{ topic: msg.topic, payload: out }, null];
    }
    if (!("attempts" in p)) {
        if ("jobId" in p) {
            const cases = p.total ? ", directions " + p.done + " of " + p.total : "";
            panel.cfd = "⏳ OpenFOAM is calculating" + (p.state === "running" ? " (started)" : "") + cases + ": " + fmt((p.wallSeconds || 0) / 60, 0) +
                " min, CPU " + fmt((p.cpuSeconds || 0) / 60, 0) + " min" + warningsOf(p, null);
        }
        return [{ topic: msg.topic, payload: out }, null];
    }
    if (p.state === "cancelled") {
        panel.cfd = "❌ The wind around the buildings was cancelled: the directions it had ended are kept, the next job goes on from them.";
        return [{ topic: msg.topic, payload: out }, null];
    }
    if (p.state !== "done") {
        panel.cfd = "❌ The wind around the buildings " + p.state + (p.error ? ": " + p.error : "");
        return [{ topic: msg.topic, payload: out }, null];
    }
    const r = p.result || {};
    if (r.comfort) {
        panel.cfd = comfortReport(p, r) + warningsOf(p, r);
        return [{ topic: msg.topic, payload: out }, null];
    }
    const cases = r.cases || [];
    const cached = cases.filter((c) => c.cached).length;
    const converged = cases.filter((c) => c.converged).length;
    // those that do not converge give the mean of their last iterations: how much that of the pressures still moves
    const changes = cases.filter((c) => typeof c.cpChange === "number");
    const door = (r.probes || [])[0];
    let worst = null;
    if (door) {
        for (let t = 0; t < (r.times || []).length; t++) {
            const s = door.speed[t][PEDESTRIAN];
            if (s !== null && !isNaN(s) && (!worst || s > worst.speed)) worst = { t: t, speed: s, from: door.direction[t][PEDESTRIAN] };
        }
    }
    const averaged = cases.filter((c) => c.averaged > 0).length;
    const lines = [
        "**The wind around the buildings** (OpenFOAM, " + cases.length + " directions: " + cached + " already calculated, " +
            converged + " converged" + (averaged > 0 ? ", " + averaged + " with the mean of their iterations" : "") + "; CPU " + fmt((p.cpuSeconds || 0) / 60, 0) + " min)",
        "",
        "| | |",
        "|---|---|",
        "| Strongest at 1.75 m in the area | " + fmt((r.maxSpeed || [])[0], 1) + " m/s |",
        "| Strongest at 10 m in the area | " + fmt((r.maxSpeed || [])[1], 1) + " m/s |",
    ];
    if (changes.length > 0) {
        const most = changes.reduce((a, c) => (c.cpChange > a.cpChange ? c : a));
        lines.push("| Mean pressures | " + (most.cpChange <= 0.05 ? "✓ steady" : "not steady yet") + ": the mean of the last " + most.averaged +
            " iterations moves up to " + fmt(most.cpChange, 3) + " of Cp (" + fmt(most.direction, 0) + "°) |");
    }
    if (worst) {
        lines.push("| At the door of the warehouse | " + fmt(worst.speed, 1) + " m/s from the " + compass(worst.from) + " (" +
            fmt(worst.speed * 3.6, 0) + " km/h) at " + timeOf(r.start, r.times[worst.t]) + " |");
    }
    lines.push("", "_Lawson: above 5 m/s it is unpleasant to stand, above 10 m/s to walk; gusts are some 1.5 times more._");
    panel.cfd = lines.join("\n") + warningsOf(p, r);
    const alarm = worst ? { topic: msg.topic, payload: { door: Math.round(worst.speed * 10) / 10 } } : null;
    return [{ topic: msg.topic, payload: out }, alarm];
}
