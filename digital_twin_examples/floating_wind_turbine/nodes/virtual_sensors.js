// ===== Virtual sensors (every 10 s) =====
// What the devices of the turbine would send, from the same model that moves the scene, to their topics: output 1 the
// weather station and the wave buoy (dev2pdb_1), 2 the turbine (dev2pdb_2), 3 the motion unit and the position
// (dev2pdb_3), 4 the strain gauges (dev2pdb_4). With real devices, disconnect the topic from its output: what they send
// goes the same way. "virtual" says that a message comes from here (the node "Readings" takes the weather only from
// those that do not have it).
const E_STEEL = 210000; // MPa
const n = (x, d) => Number(x.toFixed(d));

function process(msg) {
    const now = Date.now() / 1000;
    const r = liveResponse(Go().KvStore(), now), c = r.c, q = stateAt(r, now), p = platformAt(r, q), t = turbine(q.wind);
    // the last 10 s of the gauges at 2 Hz: the waves go by, and the fatigue counts their cycles
    const samples = [];
    for (let i = 19; i >= 0; i--) samples.push(gaugeStresses(towerMoment(r, stateAt(r, now - i / 2))).map((s) => n((s / E_STEEL) * 1e6, 1)));
    const last = samples[samples.length - 1];
    const strains = { virtual: true, Eps_1: last[0], Eps_2: last[1], Eps_3: last[2], Eps_4: last[3], series: samples };
    const message = (payload) => ({ topic: msg.topic, payload: payload });
    return [
        message({ virtual: true, windSpeed: n(q.wind, 1), windDirection: n(c.windDir, 0), waveHeight: n(c.hs, 2), wavePeriod: n(c.tp, 1),
            waveDirection: n(c.waveDir, 0) }),
        message({ virtual: true, power: n(t.kW, 0), rotorSpeed: n(t.rpm, 1), bladePitch: n(t.pitch, 1), yaw: n(c.windDir, 0) }),
        message({ virtual: true, lean: n(Math.hypot(...p.lean) / RAD, 2), drift: n(Math.hypot(...p.drift), 2), heave: n(q.h, 2),
            acceleration: n(p.acceleration, 3) }),
        message(strains),
    ];
}
