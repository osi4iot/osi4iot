// ===== Riverside estate: the forecast =====
// The Weather node sends the forecast of Open-Meteo every hour (payload.series at the centre of its grid). This node
// writes what the next 24 hours bring in the slide "site" (output 1, dtm2sim), sends the forecast on to the FEM Runner
// nodes of type wind and cfd_wind with the warehouse as a probe (output 2: the wind adjusted to the terrain, and around
// the buildings, with the door of the warehouse), and the worst gust and the rain of the day to the Alarm nodes
// (output 3). It keeps the winds of the next hours in the twin's store, for the button of the slide "buildings".
const SLIDE = "site";
const WAREHOUSE = { name: "warehouse", lon: -0.4185, lat: 39.4268 };
const DOOR = { name: "door", lon: -0.4185, lat: 39.42658 }; // a few metres south of the warehouse
// the winds of the forecast for the button of the slide "buildings" (node Wind scenario), in the twin's store
const FORECAST_KEY = "riverside_cfd_forecast";
const HOURS = 24;

const fmt = (x, d) => (x === null || x === undefined || isNaN(x) ? "–" : Number(x).toFixed(d));
const hourOf = (iso) => iso.slice(11, 16) + " UTC (" + iso.slice(5, 10) + ")";
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];

function process(msg) {
    const p = msg.payload || {};
    const s = p.series;
    if (!s || !Array.isArray(s.time)) return null; // not a forecast
    const now = Date.now();
    const until = now + HOURS * 3600 * 1000;
    const winds = []; // {time, speed, direction} of the hours kept, for the wind around the buildings
    let rain = 0, rainMax = 0, rainAt = "", gust = 0, gustAt = "", gustFrom = 0, tMax = -1e9, tMin = 1e9;
    for (let k = 0; k < s.time.length; k++) {
        const t = Date.parse(s.time[k]);
        if (t < now - 3600 * 1000 || t > until) continue;
        const r = (s.precipitation || [])[k];
        if (r !== null && r !== undefined) {
            rain += r;
            if (r > rainMax) { rainMax = r; rainAt = s.time[k]; }
        }
        const g = (s.wind_gusts_10m || [])[k];
        const w = (s.wind_10m_speed || [])[k];
        const peak = g !== null && g !== undefined ? g : w;
        if (peak !== null && peak !== undefined && peak > gust) {
            gust = peak; gustAt = s.time[k]; gustFrom = (s.wind_10m_direction || [])[k] || 0;
        }
        if (w !== null && w !== undefined) winds.push({ time: s.time[k], speed: w, direction: (s.wind_10m_direction || [])[k] || 0 });
        const temp = (s.temperature_2m || [])[k];
        if (temp !== null && temp !== undefined) { tMax = Math.max(tMax, temp); tMin = Math.min(tMin, temp); }
    }
    const lines = [
        "**Next " + HOURS + " h** (Open-Meteo, issued " + (p.issued || "").slice(0, 16).replace("T", " ") + " UTC)",
        "",
        "| | |",
        "|---|---|",
        "| 🌧️ Rain | " + fmt(rain, 1) + " mm" + (rainMax > 0 ? ", the most " + fmt(rainMax, 1) + " mm/h at " + hourOf(rainAt) : "") + " |",
        "| 💨 Worst gust | " + fmt(gust, 1) + " m/s (" + fmt(gust * 3.6, 0) + " km/h)" + (gustAt ? " from the " + compass(gustFrom) + " at " + hourOf(gustAt) : "") + " |",
        "| 🌡️ Temperature | " + (tMax > -1e9 ? fmt(tMin, 0) + " to " + fmt(tMax, 0) + " °C" : "–") + " |",
    ];
    const panel = { forecast: lines.join("\n") };
    const out = {}; // no $slide: every slide sees it, and the values of the other nodes stay
    out[SLIDE] = panel;
    if (winds.length > 0) Go().KvStore().SetValue(FORECAST_KEY, JSON.stringify(winds));
    const toWind = { topic: msg.topic, payload: Object.assign({}, p, { wind: { probes: [WAREHOUSE] }, cfd: { probes: [DOOR] } }) };
    const toAlarms = { topic: msg.topic, payload: { gust: Math.round(gust * 10) / 10, rain24: Math.round(rain * 10) / 10 } };
    return [{ topic: msg.topic, payload: out }, toWind, toAlarms];
}
