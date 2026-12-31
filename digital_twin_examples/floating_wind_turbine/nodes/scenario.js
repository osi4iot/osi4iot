// ===== Scenario =====
// The simulator of the slide turbine: how the platform answers that weather, kept in the memory of the tab, which is of each
// person who simulates. The node "Again and again" then has "Motion of the simulator" draw it four times a second.
function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== "turbine" || typeof p.windSpeed !== "number") return null;
    const c = { wind: p.windSpeed, windDir: p.windDirection, hs: Math.max(p.waveHeight, 0.05), tp: p.wavePeriod, waveDir: p.waveDirection };
    const at = Date.now() / 1000;
    Go().TabStore().SetValue(SCENARIO_KEY, JSON.stringify({ at: at, r: pack(respond(c)) }));
    return { topic: msg.topic, payload: { at: at } };
}
