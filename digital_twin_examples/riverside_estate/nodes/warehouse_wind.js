// ===== Riverside estate: the warehouse under the wind =====
// The three outputs of the FEM Runner node of type wind come here: accepted, progress and the end. At the end the wind
// adjusted to the terrain is in the geo set local_wind of the slide "site"; this node reads it at the warehouse
// (geo.ReadFromSlide), takes its strongest hour, turns it into a peak pressure (geo.WindPressure: the logarithmic profile
// up to the eaves and a gust factor) and sends a portal frame of the warehouse under it to the FEM Runner node "the frame
// of the warehouse" (output 3), which draws it in the slide "warehouse" and keeps its model in the tab FEM Models
// (warehouse_frame). The frame is always the same model: its four loads are parameters, and each wind gives their values. The texts go
// to dtm2sim (output 1) and the pressure to the Alarm node (output 2).
//
// The coefficients are those of EN 1991-1-4 for a duopitch roof at about 10°, rounded: walls +0.8 windward and -0.5
// leeward, roof -0.9 windward and -0.5 leeward. A sketch to see the order of the effects, not a design.
const SITE = "site";
const WAREHOUSE = { lon: -0.41725, lat: 39.43235 };
const SPAN = 20, EAVES = 8, RIDGE = 10, SPACING = 6; // m
const DEAD = 0.3; // kN/m² of the roof (sheeting and purlins)
const GUST = 1.7; // peak over the mean hourly speed
const Z0 = 0.3; // m: an industrial estate

const fmt = (x, d) => (x === null || x === undefined || isNaN(x) ? "–" : Number(x).toFixed(d));

// The frame: x from the west column to the east one, y up. Its loads by the metre are parameters, in N/m: those of the
// walls push to the east, those of the roof pull out of it
function frame() {
    const load = (label, value) => ({ label: label, unit: "N/m", default: value });
    return {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [0, EAVES], [SPAN / 2, RIDGE], [SPAN, EAVES], [SPAN, 0]],
        elements: [[0, 1], [1, 2], [2, 3], [3, 4]],
        groups: {
            west_column: { elements: [0] }, west_rafter: { elements: [1] }, east_rafter: { elements: [2] }, east_column: { elements: [3] },
            west_foot: { nodes: [0] }, east_foot: { nodes: [4] }, eaves: { nodes: [1, 3] },
        },
        materials: { S275: { E: 2.1e11, nu: 0.3 } },
        sections: { column: { shape: { profile: "IPE 400" } }, rafter: { shape: { profile: "IPE 360" } } },
        properties: [
            { elements: "west_column", material: "S275", section: "column" }, { elements: "east_column", material: "S275", section: "column" },
            { elements: "west_rafter", material: "S275", section: "rafter" }, { elements: "east_rafter", material: "S275", section: "rafter" },
        ],
        supports: [{ nodes: "west_foot", fix: "pinned" }, { nodes: "east_foot", fix: "pinned" }],
        // by default, 0.6 kN/m² from the west
        parameters: {
            west_wall: load("Wind on the west wall, to the east", 2880), east_wall: load("Wind on the east wall, to the east", 1800),
            west_roof: load("Suction on the west slope", 3240), east_roof: load("Suction on the east slope", 1800),
        },
        loads: [
            { elements: ["west_rafter", "east_rafter"], qy: -DEAD * 1000 * SPACING },
            { elements: "west_column", qx: "{{param.west_wall}}" },
            { elements: "east_column", qx: "{{param.east_wall}}" },
            // along +y local, out of the roof
            { elements: "west_rafter", qy: "{{param.west_roof}}", axes: "local" },
            { elements: "east_rafter", qy: "{{param.east_roof}}", axes: "local" },
        ],
    };
}

// the loads of a pressure q, in kN/m²
function frameLoads(q, fromEast) {
    const k = q * 1000 * SPACING;
    return fromEast
        ? { west_wall: -0.5 * k, east_wall: -0.8 * k, west_roof: 0.5 * k, east_roof: 0.9 * k }
        : { west_wall: 0.8 * k, east_wall: 0.5 * k, west_roof: 0.9 * k, east_roof: 0.5 * k };
}

function strongest(series) {
    const w = series.values.wind_10m;
    let best = -1;
    for (let k = 0; k < series.times.length; k++) {
        if (w.speed[k] !== null && (best < 0 || w.speed[k] > w.speed[best])) best = k;
    }
    return best < 0 ? null : { time: series.times[best], speed: w.speed[best], direction: w.direction[best] };
}

function process(msg) {
    const p = msg.payload || {};
    const out = {}; // no $slide: both slides see it
    const panel = {};
    out[SITE] = panel;
    if ("accepted" in p) {
        panel.wind = p.accepted ? "⏳ The wind over the terrain is being calculated (job `" + p.jobId + "`)." : "❌ The wind was refused: " + p.error;
        return [{ topic: msg.topic, payload: out }, null, null];
    }
    if (!("attempts" in p)) {
        if ("jobId" in p) panel.wind = "⏳ Calculating the wind over the terrain: " + fmt(p.wallSeconds || 0, 0) + " s, CPU " + fmt(p.cpuSeconds || 0, 0) + " s";
        return [{ topic: msg.topic, payload: out }, null, null];
    }
    if (p.state !== "done") {
        panel.wind = "❌ The wind over the terrain " + p.state + (p.error ? ": " + p.error : "");
        return [{ topic: msg.topic, payload: out }, null, null];
    }
    const { geo } = Go().All();
    const series = geo.ReadFromSlide({ slide: SITE, set: p.set || "local_wind", lon: WAREHOUSE.lon, lat: WAREHOUSE.lat, variables: ["wind_10m"] });
    const worst = series ? strongest(series) : null;
    if (!worst) {
        panel.wind = "⚠️ The local wind has no value at the warehouse.";
        return [{ topic: msg.topic, payload: out }, null, null];
    }
    const peak = geo.WindPressure({ speed: worst.speed, height: RIDGE, z0: Z0, gust: GUST });
    const q = peak.q / 1000; // kN/m²
    const fromEast = worst.direction > 0 && worst.direction < 180;
    panel.wind = "✅ **Local wind at the warehouse**: the strongest hour is " + worst.time.slice(5, 16).replace("T", " ") + " UTC, " +
        fmt(worst.speed, 1) + " m/s at 10 m from " + fmt(worst.direction, 0) + "°. Peak pressure at the ridge " + fmt(q, 2) + " kN/m² (gust ×" + GUST + ").";
    // what the report of the frame says of its wind (frame_report.js)
    Go().KvStore().SetValue("riverside_frame_wind", JSON.stringify({ q: q, fromEast: fromEast, spacing: SPACING }));
    const job = { fem_runner_type: "viewer", model: frame(), parameters: frameLoads(q, fromEast), viewer: { diagrams: ["Mz", "N"] } };
    return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { pressure: Math.round(q * 100) / 100 } }, { topic: msg.topic, payload: job }];
}
