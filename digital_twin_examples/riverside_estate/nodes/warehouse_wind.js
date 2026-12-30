// ===== Riverside estate: the warehouse under the wind =====
// The three outputs of the FEM Runner node of type wind come here: accepted, progress and the end. At the end the wind
// adjusted to the terrain is in the geo set local_wind of the slide "site"; this node reads it at the warehouse
// (geo.ReadFromSlide), takes its strongest hour, turns it into a peak pressure (geo.WindPressure: the logarithmic profile
// up to the eaves and a gust factor) and solves a portal frame of the warehouse under it with go.fem. The frame and its
// bending moments are saved in the slide "warehouse"; the texts go to dtm2sim (output 1) and the pressure and the drift
// to the Alarm node (output 2).
//
// The coefficients are those of EN 1991-1-4 for a duopitch roof at about 10°, rounded: walls +0.8 windward and -0.5
// leeward, roof -0.9 windward and -0.5 leeward. A sketch to see the order of the effects, not a design.
const SITE = "site";
const SLIDE = "warehouse";
const WAREHOUSE = { lon: -0.41725, lat: 39.43235 };
const SPAN = 20, EAVES = 8, RIDGE = 10, SPACING = 6; // m
const DEAD = 0.3; // kN/m² of the roof (sheeting and purlins)
const GUST = 1.7; // peak over the mean hourly speed
const Z0 = 0.3; // m: an industrial estate

const fmt = (x, d) => (x === null || x === undefined || isNaN(x) ? "–" : Number(x).toFixed(d));

function frame(q, fromEast) {
    // q in kN/m²; the wind blows along +x (from the west) or -x (from the east); loads in N/m
    const k = q * 1000 * SPACING;
    const sign = fromEast ? -1 : 1;
    const windward = fromEast ? 3 : 0, leeward = fromEast ? 0 : 3; // the columns: elements 0 and 3
    const roofWindward = fromEast ? 2 : 1, roofLeeward = fromEast ? 1 : 2;
    return {
        problem: "structural", elemType: "FRAME2D",
        nodes: [[0, 0], [0, EAVES], [SPAN / 2, RIDGE], [SPAN, EAVES], [SPAN, 0]],
        elements: [[0, 1], [1, 2], [2, 3], [3, 4]],
        materials: { S275: { E: 2.1e11, nu: 0.3 } },
        sections: { column: { shape: { profile: "IPE 400" } }, rafter: { shape: { profile: "IPE 360" } } },
        properties: [{ elements: [0, 3], material: "S275", section: "column" }, { elements: [1, 2], material: "S275", section: "rafter" }],
        supports: [{ nodes: [0, 4], fix: "pinned" }],
        loads: [
            { elements: [1, 2], qy: -DEAD * 1000 * SPACING },
            { elements: windward, qx: sign * 0.8 * k },
            { elements: leeward, qx: sign * 0.5 * k },
            // suction on the roof: along +y local, out of the roof
            { elements: roofWindward, qy: 0.9 * k, axes: "local" },
            { elements: roofLeeward, qy: 0.5 * k, axes: "local" },
        ],
    };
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
        return [{ topic: msg.topic, payload: out }, null];
    }
    if (!("attempts" in p)) {
        if ("jobId" in p) panel.wind = "⏳ Calculating the wind over the terrain: " + fmt(p.wallSeconds || 0, 0) + " s, CPU " + fmt(p.cpuSeconds || 0, 0) + " s";
        return [{ topic: msg.topic, payload: out }, null];
    }
    if (p.state !== "done") {
        panel.wind = "❌ The wind over the terrain " + p.state + (p.error ? ": " + p.error : "");
        return [{ topic: msg.topic, payload: out }, null];
    }
    const { geo, fem } = Go().All();
    const series = geo.ReadFromSlide({ slide: SITE, set: p.set || "local_wind", lon: WAREHOUSE.lon, lat: WAREHOUSE.lat, variables: ["wind_10m"] });
    const worst = series ? strongest(series) : null;
    if (!worst) {
        panel.wind = "⚠️ The local wind has no value at the warehouse.";
        return [{ topic: msg.topic, payload: out }, null];
    }
    const peak = geo.WindPressure({ speed: worst.speed, height: RIDGE, z0: Z0, gust: GUST });
    const q = peak.q / 1000; // kN/m²
    const fromEast = worst.direction > 0 && worst.direction < 180;
    const model = frame(q, fromEast);
    const r = fem.Solve(model);
    let mMax = 0;
    for (const e of r.elements.Mz) for (const m of e) mMax = Math.max(mMax, Math.abs(m));
    const drift = Math.max(Math.abs(r.nodes.ux[1]), Math.abs(r.nodes.ux[3])) * 1000; // mm
    const uplift = Math.min(r.reactions.fy["0"], r.reactions.fy["4"]) / 1000; // kN, negative: it pulls
    const saved = fem.SaveToSlide(fem.ToViewer(model, { diagrams: ["Mz", "N"] }), { slide: SLIDE });
    panel.wind = "✅ **Local wind at the warehouse**: the strongest hour is " + worst.time.slice(5, 16).replace("T", " ") + " UTC, " +
        fmt(worst.speed, 1) + " m/s at 10 m from " + fmt(worst.direction, 0) + "°. Peak pressure at the ridge " + fmt(q, 2) + " kN/m² (gust ×" + GUST + ").";
    const table = [
        "**A portal frame under the peak wind** (" + (fromEast ? "from the east" : "from the west") + ", q = " + fmt(q, 2) + " kN/m², frames every " + SPACING + " m)",
        "",
        "| | |",
        "|---|---|",
        "| Greatest bending moment | " + fmt(mMax / 1000, 1) + " kN·m |",
        "| Drift at the eaves | " + fmt(drift, 1) + " mm (h/150 = " + fmt(EAVES * 1000 / 150, 1) + " mm) |",
        "| Least vertical reaction | " + fmt(uplift, 1) + " kN" + (uplift < 0 ? " ⚠️ uplift: the anchors pull" : "") + " |",
        "",
        saved.saved ? "_The frame is drawn in the 3D panel._" : "_The 3D panel keeps the frame (" + (saved.reason || "not saved") + ")._",
    ].join("\n");
    out[SLIDE] = { frame: table, wind: panel.wind };
    return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { pressure: Math.round(q * 100) / 100, drift: Math.round(drift * 10) / 10 } }];
}
