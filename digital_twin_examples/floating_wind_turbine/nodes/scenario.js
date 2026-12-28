// ===== Scenario =====
// The simulator of the slide turbine: how the platform answers that weather, kept for the node "Motion", which draws it
// for 10 minutes after the last change.
function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== "turbine" || typeof p.windSpeed !== "number") return null;
    const c = { wind: p.windSpeed, windDir: p.windDirection, hs: Math.max(p.waveHeight, 0.05), tp: p.wavePeriod, waveDir: p.waveDirection };
    Go().KvStore().SetValue(SCENARIO_KEY, JSON.stringify({ at: Date.now() / 1000, r: pack(respond(c)) }));
    return null;
}
