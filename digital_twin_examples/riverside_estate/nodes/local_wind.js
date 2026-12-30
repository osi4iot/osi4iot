// ===== Riverside estate: the local wind, on demand =====
// The simulator of the slide "site" sends here its values (sim2dtm). Its button "Calculate the local wind" sends the
// last forecast, which the node Forecast keeps in the twin's store, to the FEM Runner node of type wind (output 2), with
// the warehouse as a probe: the wind adjusted to the terrain, whose end solves the frame of the slide "warehouse". The
// texts go to dtm2sim (output 1). Nothing is calculated by itself when a forecast arrives.
const SLIDE = "site";
const WAREHOUSE = { name: "warehouse", lon: -0.41725, lat: 39.43235 };
const WIND_KEY = "riverside_wind_forecast";

function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== SLIDE || p.wind !== 1) return null; // another slide, or not this button
    const out = {};
    const panel = {};
    out[SLIDE] = panel;
    let forecast = null;
    try {
        const kept = Go().KvStore().GetStringValue(WIND_KEY);
        if (kept) forecast = JSON.parse(kept);
    } catch (e) { /* none yet */ }
    if (!forecast || !forecast.series) {
        panel.wind = "⚠️ There is no forecast yet: the Weather node reads it every hour, and when the pipeline starts.";
        return [{ topic: msg.topic, payload: out }, null];
    }
    panel.wind = "🚀 **Sent:** the wind of the forecast issued " + String(forecast.issued || "").slice(0, 16).replace("T", " ") + " UTC, over the terrain.";
    const job = Object.assign({}, forecast, { wind: { probes: [WAREHOUSE] } });
    return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: job }];
}
