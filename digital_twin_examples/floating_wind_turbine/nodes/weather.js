// ===== Weather and response (every minute) =====
// Asks Open-Meteo for the wind and the waves of three days, each every 30 min (one of them per message), keeps them in
// the twin's store, and with the weather of now calculates how the platform answers it (common.js: some ms), for the
// nodes "Motion" and "Virtual sensors". Output 1: the forecast, for the slide site; output 2: its worst, for the alarms.
// With the key of Open-Meteo of the account (Account admin > Providers), if the organization may use it, its commercial service.
// The place: off the east coast of Gran Canaria.
const LAT = 28.0599, LON = -15.3323;
const EVERY = 1800;
const PLACE = "latitude=" + LAT + "&longitude=" + LON + "&timeformat=unixtime&forecast_days=3&cell_selection=sea&hourly=";

function fetchWind(http) {
    const a = http.GetWithProviderKey("openmeteo", "https://api.open-meteo.com/v1/forecast?" + PLACE + "wind_speed_80m,wind_speed_120m,wind_direction_80m&wind_speed_unit=ms");
    const h = a && a.hourly;
    if (!h || !h.time) return null;
    // at the hub, 90 m
    const wind = h.time.map((_, i) => {
        const low = h.wind_speed_80m[i], high = h.wind_speed_120m[i];
        return typeof low !== "number" ? null : typeof high === "number" ? low + (high - low) / 4 : low;
    });
    return { time: h.time.slice(), wind: wind, windDir: h.wind_direction_80m.slice() };
}
function fetchWaves(http) {
    const a = http.GetWithProviderKey("openmeteo", "https://marine-api.open-meteo.com/v1/marine?" + PLACE + "wave_height,wave_direction,wave_period");
    const h = a && a.hourly;
    if (!h || !h.time) return null;
    // its models give the mean period here, not that of the peak: about 1.2 times longer in a developed sea
    return { time: h.time.slice(), hs: h.wave_height.slice(), waveDir: h.wave_direction.slice(),
        tp: h.wave_period.map((x) => (typeof x === "number" ? 1.2 * x : null)) };
}

function process(msg) {
    const { http, kvStore: kv, log } = Go().All();
    const now = Date.now() / 1000;
    const age = (key) => { const x = readJson(kv, key); return x ? now - (x.asked || 0) : Infinity; };
    const [key, ask] = age(WIND_KEY) >= age(WAVES_KEY) ? [WIND_KEY, fetchWind] : [WAVES_KEY, fetchWaves];
    if (age(key) > EVERY) {
        const answer = ask(http);
        if (answer) kv.SetValue(key, JSON.stringify(Object.assign(answer, { asked: now })));
        else log.Warnf("Open-Meteo did not answer: the last forecast goes on");
    }
    const c = weatherAt(kv, now);
    kv.SetValue(LIVE_KEY, JSON.stringify({ at: now, r: pack(respond(c)) }));

    // the next 48 h, every hour: the power of the turbine and the waves
    const site = { h: [], power: [], wind: [], hs: [], limit: [], source: c.source, text: "", warnings: null };
    let energy = 0, worst = { hs: 0, wind: 0, hsAt: 0, windAt: 0 };
    for (let h = 0; h <= 48; h++) {
        const w = weatherAt(kv, now + h * 3600);
        const power = turbine(w.wind).kW / 1000;
        site.h.push(h);
        site.power.push(Number(power.toFixed(2)));
        site.wind.push(Number(w.wind.toFixed(1)));
        site.hs.push(Number(w.hs.toFixed(2)));
        site.limit.push(1.5);
        if (h < 48) energy += power;
        if (w.hs > worst.hs) { worst.hs = w.hs; worst.hsAt = h; }
        if (w.wind > worst.wind) { worst.wind = w.wind; worst.windAt = h; }
    }
    // a boat can come alongside with waves below 1.5 m
    let from = -1, best = [0, 0];
    site.hs.forEach((x, h) => {
        if (x < 1.5) { if (from < 0) from = h; if (h - from > best[1] - best[0]) best = [from, h]; } else from = -1;
    });
    const utc = (h) => new Date((now + h * 3600) * 1000).toISOString().slice(5, 16).replace("T", " ") + " UTC";
    const warnings = warningsAt(kv, now);
    site.warnings = warnings.geojson;
    site.text = [
        "| Next 48 h | |", "|---|---|",
        "| ⚡ Energy | **" + energy.toFixed(0) + " MWh** (" + ((100 * energy) / 240).toFixed(0) + " % of the rated power) |",
        "| 💨 Strongest wind | " + worst.wind.toFixed(1) + " m/s, " + utc(worst.windAt) + " |",
        "| 🌊 Highest waves | " + worst.hs.toFixed(1) + " m, " + utc(worst.hsAt) + " |",
        "| 🚤 Longest access window | " + (best[1] > best[0] ? best[1] - best[0] + " h from " + utc(best[0]) : "none") + " |",
        "| ⚠️ Warnings of AEMET | " + warnings.text + " |",
        "", "Source: " + c.source,
    ].join("\n");
    return [
        { topic: msg.topic, payload: { $slide: "site", site: site } },
        { topic: msg.topic, payload: { windMax: Number(worst.wind.toFixed(1)), hsMax: Number(worst.hs.toFixed(2)) } },
    ];
}
