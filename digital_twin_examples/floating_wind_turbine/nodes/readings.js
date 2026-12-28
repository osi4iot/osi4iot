// ===== Readings =====
// Every message of the devices, real or virtual: output 1 keeps it in the database, outputs 2 to 6 go each to its Alarm
// node (lean, acceleration, wind, waves and stress of the tower), only when the message has that value, and output 7 to the
// count of the fatigue (the stress of the gauge that works most, the leeward one, at 2 Hz).
const E_STEEL = 210000; // MPa

function process(msg) {
    const { utils, kvStore: kv } = Go().All();
    const p = Object.assign({}, msg.payload);
    const real = !p.virtual, series = Array.isArray(p.series) ? p.series : null;
    delete p.virtual;
    delete p.series;
    // a real weather station: the twin moves with it instead of with the forecast. Its wind as a mean of some minutes
    if (real && typeof p.windSpeed === "number") {
        const before = readJson(kv, MEASURED_KEY), values = {};
        const names = { windSpeed: "wind", windDirection: "windDir", waveHeight: "hs", wavePeriod: "tp", waveDirection: "waveDir" };
        for (const name of Object.keys(names)) if (typeof p[name] === "number") values[names[name]] = p[name];
        if (before && Date.now() / 1000 - before.at < 900) values.wind = 0.95 * before.values.wind + 0.05 * values.wind;
        kv.SetValue(MEASURED_KEY, JSON.stringify({ at: Date.now() / 1000, values: values }));
    }
    const store = { topic: msg.topic, payload: Object.assign({}, p, { sql: { action: "Insert", insertTopic: utils.GetTopicFromMessage(msg) } }) };
    let fatigue = null, towerStress = null;
    if (typeof p.Eps_1 === "number") {
        const all = series || [[p.Eps_1, p.Eps_2, p.Eps_3, p.Eps_4]];
        const stress = (row) => row.map((e) => (e * E_STEEL) / 1e6);
        towerStress = Math.round(Math.max(...all.map((row) => Math.max(...stress(row).map(Math.abs)))) * 10) / 10;
        fatigue = { topic: msg.topic, payload: { stress: all.map((row) => stress(row)[2]) } };
    }
    const alarm = (name, value) => (typeof value === "number" ? { topic: msg.topic, payload: { [name]: value } } : null);
    return [store, alarm("lean", p.lean), alarm("acceleration", p.acceleration), alarm("windSpeed", p.windSpeed),
        alarm("waveHeight", p.waveHeight), alarm("towerStress", towerStress), fatigue];
}
