// ===== Motion (four times a second) =====
// Moves the 3D scene of the slide turbine: the sum of the response to each wave and each gust at this moment, which is
// the same in every replica. While somebody uses the simulator of the slide, a second output moves it with that weather
// (eventTriggerTopicType sim2dtm: the viewers with the simulator on follow only those messages, the others only the first).
const PARTS = ["Main_column", "Tower", "Column_1", "Column_2", "Column_3", "Braces", "Mooring"];
// where the origin of each sensor is with the platform at rest (build_scene.py); that of the other parts is the axis of the
// platform at the still water
const SENSORS = { Gauge_1: [0, 14, -3.3], Gauge_2: [3.3, 14, 0], Gauge_3: [0, 14, 3.3], Gauge_4: [-3.3, 14, 0],
    Motion_unit: [0, 84.5, 2.2], Anemometer: [0, 84.5, -2.2] };
const E_STEEL = 210000; // MPa
const r4 = (x) => Math.round(x * 1e4) / 1e4, r5 = (x) => Math.round(x * 1e5) / 1e5;

// what the scene takes: x to the east, y up and z to the south
function scene(r, q) {
    const p = platformAt(r, q);
    const [ls, le] = p.lean; // to the south, to the east
    const lean = Math.hypot(ls, le), k = lean > 1e-9 ? Math.sin(lean / 2) / lean : 0.5;
    const tilt = [ls * k, 0, -le * k, Math.cos(lean / 2)]; // about up × (where the top goes)
    const position = [r4(p.drift[1]), r4(q.h), r4(p.drift[0])];
    const quaternion = tilt.map(r5);
    const move = {};
    for (const name of PARTS) move[name] = { position: position, quaternion: quaternion };
    for (const name of Object.keys(SENSORS)) {
        const [vx, vy, vz] = SENSORS[name], [a, , e, g] = tilt; // v turned by the tilt: v + 2 g (u × v) + 2 u × (u × v), u = (a, 0, e)
        const cx = -e * vy, cy = e * vx - a * vz, cz = a * vy;
        const turned = [vx + 2 * (g * cx - e * cy), vy + 2 * (g * cy + e * cx - a * cz), vz + 2 * (g * cz + a * cy)];
        move[name] = { position: turned.map((c, i) => r4(c + position[i])), quaternion: quaternion };
    }
    // the nacelle turns to where the wind comes from; the sea, to where the waves do
    const facing = (D) => { const a = (Math.PI - D * RAD) / 2; return [0, Math.sin(a), 0, Math.cos(a)]; };
    const [x, , z, w] = tilt, [, b, , c] = facing(r.c.windDir);
    move.Nacelle = { position: position, quaternion: [x * c - z * b, w * b, z * c + x * b, w * c].map(r5) };
    move.Sea = { scale: [1, r4(Math.max(r.c.hs / 2, 0.02)), 1], quaternion: facing(r.c.waveDir).map(r5) };
    const stresses = gaugeStresses(towerMoment(r, q));
    const values = { windSpeed: Number(q.wind.toFixed(1)), acceleration: Number(p.acceleration.toFixed(3)) };
    stresses.forEach((s, i) => { values["Eps_" + (i + 1)] = Math.round((s / E_STEEL) * 1e6); });
    return Object.assign(values, {
        $slide: "turbine",
        customAnimation: move,
        endlessTimeFactor: { Nacelle: r4(turbine(r.c.wind).rpm / 12), Sea: r4(10 / r.c.tp) },
    });
}

function column(r, q) {
    const p = platformAt(r, q), t = turbine(q.wind), c = r.c, stress = Math.max(...gaugeStresses(towerMoment(r, q)).map(Math.abs));
    return [
        fixed(q.wind, 1) + " m/s " + compassOf(c.windDir), fixed(c.hs, 1) + " m, " + fixed(c.tp, 0) + " s " + compassOf(c.waveDir),
        "**" + fixed(t.kW / 1000, 2) + " MW**", fixed(t.rpm, 1) + " rpm",
        "**" + fixed(Math.hypot(...p.lean) / RAD, 1) + "°**", fixed(Math.hypot(...p.drift), 1) + " m", fixed(q.h, 2) + " m",
        fixed(p.acceleration, 2) + " m/s²", fixed(stress, 0) + " MPa",
    ];
}
const ROWS = ["💨 Wind", "🌊 Waves", "⚡ Power", "Rotor", "📐 Lean", "Drift", "Heave", "Hub acceleration", "Tower stress"];

function process(msg) {
    const kv = Go().KvStore();
    const now = Date.now() / 1000;
    const live = liveResponse(kv, now), scenario = readJson(kv, SCENARIO_KEY);
    const simulated = scenario && now - scenario.at < 600 ? scenario.r : null;
    const q = stateAt(live, now), s = simulated ? stateAt(simulated, now) : null;
    // the table, once a second
    const table = {};
    if (Math.floor(now * 4) % 4 === 0) {
        const a = column(live, q), b = s ? column(simulated, s) : null;
        Object.assign(table, { turbine: { table: ["| | Now |" + (b ? " Simulated |" : ""), "|---|---|" + (b ? "---|" : "")]
            .concat(ROWS.map((name, i) => "| " + name + " | " + a[i] + " |" + (b ? " " + b[i] + " |" : ""))).join("\n")
            + "\n\nWeather: " + (live.c.source || "") } });
    }
    // (the lean and the heave, for the live chart of the slide)
    const moved = { lean: Number((Math.hypot(...platformAt(live, q).lean) / RAD).toFixed(3)), heave: Number(q.h.toFixed(3)) };
    const out = Object.assign(scene(live, q), moved, table);
    const second = simulated ? Object.assign(scene(simulated, s), table, { eventTriggerTopicType: "sim2dtm" }) : null;
    return [{ topic: msg.topic, payload: out }, second ? { topic: msg.topic, payload: second } : null];
}
