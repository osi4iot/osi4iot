// ===== Riverside estate: a flood scenario =====
// The simulator of the slide "site" sends here its values (sim2dtm): the peak discharge of the ravine, how long the
// flood lasts, the rain over the estate and the hours to simulate. "Simulate the flood" sends the FEM Runner node of
// type flood a triangular hydrograph where the ravine enters the terrain (output 2), with the warehouse as a probe;
// the texts go to dtm2sim (output 1).
//
// Where the ravine enters: the lowest cell of the west edge of the terrain (the Barranco del Poyo comes from the west),
// read once from the geo set terrain of the slide and kept in the twin's store.
const SLIDE = "site";
const CENTER = { lon: -0.4170, lat: 39.4280 }; // that of the Raster node
const RADIUS = 1500; // m, that of the Raster node
const WAREHOUSE = { name: "warehouse", lon: -0.41725, lat: 39.43235 };
const INLET_KEY = "riverside_inlet";

function inlet(geo, kv) {
    try {
        const kept = kv.GetStringValue(INLET_KEY);
        if (kept) return JSON.parse(kept);
    } catch (e) { /* not kept yet */ }
    const dLat = RADIUS / 111320;
    const dLon = RADIUS / (111320 * Math.cos(CENTER.lat * Math.PI / 180));
    const lon = CENTER.lon - 0.97 * dLon; // a cell inside the west edge
    let best = null;
    for (let k = 0; k <= 40; k++) {
        const lat = CENTER.lat - 0.95 * dLat + (1.9 * dLat * k) / 40;
        const r = geo.ReadFromSlide({ slide: SLIDE, set: "terrain", lon: lon, lat: lat, variables: ["elevation"] });
        const z = r && r.values.elevation ? r.values.elevation[0] : null;
        if (z !== null && z !== undefined && (!best || z < best.z)) best = { lon: lon, lat: lat, z: z };
    }
    if (best) kv.SetValue(INLET_KEY, JSON.stringify(best));
    return best;
}

function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE) return null; // the simulator of another slide
    const peak = Number(p.peak === undefined ? 400 : p.peak);
    const hours = Number(p.duration === undefined ? 6 : p.duration);
    const rain = Number(p.rain === undefined ? 30 : p.rain);
    const simulate = Number(p.simulated === undefined ? 8 : p.simulated);
    const out = {};
    const panel = {};
    out[SLIDE] = panel;
    if (p.simulate !== 1) {
        panel.flood = "🌊 **Scenario:** a peak of " + peak + " m³/s in the ravine, " + hours + " h of flood and " + rain +
            " mm/h of rain over the estate. Press **Simulate the flood**.";
        return [{ topic: msg.topic, payload: out }, null];
    }
    const { geo } = Go().All();
    const kv = Go().KvStore();
    const entry = inlet(geo, kv);
    if (!entry) {
        panel.flood = "⚠️ There is no terrain in the slide yet: the Raster node reads it when the pipeline starts (some seconds).";
        return [{ topic: msg.topic, payload: out }, null];
    }
    // a triangular hydrograph: the peak at a third of the flood, a base flow of 5 % before and after
    const base = 0.05 * peak;
    const t = hours * 3600;
    const discharge = [{ t: 0, v: base }, { t: t / 3, v: peak }, { t: t, v: base }];
    const flood = {
        durationHours: simulate,
        outputMinutes: 15,
        inflows: [{ name: "Barranco del Poyo", lon: entry.lon, lat: entry.lat, discharge: discharge }],
        rain: [{ t: 0, v: rain }, { t: t, v: rain }, { t: t + 1, v: 0 }],
        probes: [WAREHOUSE],
    };
    kv.SetValue("riverside_flood_next", JSON.stringify({ peak: peak, hours: hours, rain: rain, simulate: simulate }));
    panel.flood = "🚀 **Sent:** " + peak + " m³/s at the inlet (" + entry.z.toFixed(1) + " m), " + rain + " mm/h, " + simulate + " h simulated.";
    return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { flood: flood } }];
}
