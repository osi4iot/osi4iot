// ===== Warnings =====
// The weather warnings of AEMET for the Canary Islands (the node "Warnings of AEMET"), for the slide site. They are kept in
// the twin's store: the node "Weather and response" sends them again every minute, for who opens the twin later.
const PHENOMENA = [["costeros", "Rough sea"], ["viento", "Wind"], ["tormentas", "Storms"], ["lluvias", "Rain"], ["nevadas", "Snow"],
    ["temperaturas máximas", "Heat"], ["temperaturas mínimas", "Cold"], ["polvo", "Dust"], ["nieblas", "Fog"], ["rissagas", "Meteotsunami"],
    ["deshielos", "Thaw"], ["aludes", "Avalanches"], ["galernas", "Sudden gale"]];

function process(msg) {
    const p = msg.payload || {};
    if (p.source !== "aemet:warnings") return null;
    const { kvStore: kv } = Go().All(), now = Date.now() / 1000;
    const nameOf = (event) => { const t = String(event || "").toLowerCase(), f = PHENOMENA.find((x) => t.includes(x[0])); return f ? f[1] : event || "Warning"; };
    const utc = (s) => { const t = Date.parse(s); return isNaN(t) ? null : t / 1000; };
    const list = (p.warnings || []).map((w) => ({ what: nameOf(w.event), level: w.level, n: w.levelNumber, area: w.area, from: utc(w.onset),
        to: utc(w.expires), here: !!w.atCenter }));
    // the most serious last: drawn over the others
    const features = ((p.geojson || {}).features || []).map((f) => ({ type: "Feature", geometry: f.geometry, properties: {
        label: nameOf(f.properties.event) + ", " + f.properties.level, color: f.properties.color, n: f.properties.levelNumber,
        to: utc(f.properties.expires) } })).sort((a, b) => a.properties.n - b.properties.n);
    kv.SetValue(WARNINGS_KEY, JSON.stringify({ at: now, list: list, features: features }));
    const w = warningsAt(kv, now);
    return { topic: msg.topic, payload: { $slide: "site", site: { warnings: w.geojson } } };
}
