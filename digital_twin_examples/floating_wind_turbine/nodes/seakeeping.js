// ===== Waves and motions =====
// The slide motions: the platform in the sea of its simulator, wind and waves together. Two minutes of its motion for the
// picture, its response to a wave of 1 m of each period, and what to expect in a storm of 3 hours.
const n = (x, d) => Number(x.toFixed(d));

function process(msg) {
    const p = msg.payload || {};
    if (p.$slide !== "motions" || typeof p.waveHeight !== "number") return null;
    const c = { wind: p.windSpeed, windDir: 0, hs: Math.max(p.waveHeight, 0.05), tp: p.wavePeriod, waveDir: 0 };
    const full = respond(c), r = pack(full);

    const play = { t: [], eta: [], drift: [], heave: [], lean: [] };
    for (let t = 0; t <= 120; t += 0.25) {
        const q = stateAt(r, t);
        play.t.push(t);
        play.eta.push(n(q.eta, 2));
        play.drift.push(n(q.v.s + q.w.s, 2));
        play.heave.push(n(q.h, 3));
        play.lean.push(n((q.v.th + q.w.th) / RAD, 3));
    }
    const rao = { T: [], surge: [], heave: [], pitch: [], sea: [] };
    const density = full.aw.map((a, i) => (a * a) / 2 / WAVES[i].df), top = Math.max(...density) || 1;
    full.rao.forEach((q, i) => {
        const T = (2 * Math.PI) / WAVES[i].w, [s, h, th] = q.map((z) => Math.hypot(...z));
        rao.T.unshift(n(T, 2)); rao.surge.unshift(n(s, 3)); rao.heave.unshift(n(h, 3)); rao.pitch.unshift(n(th / RAD, 3));
        rao.sea.unshift(n(density[i] / top, 3));
    });
    // the greatest value to expect in 3 h, each mean with its waves and its gusts
    const extreme = (mean, k, scale) => {
        let m0 = 0, m2 = 0;
        const add = (z, w) => { const e = (z[0] * z[0] + z[1] * z[1]) / 2; m0 += e; m2 += e * w * w; };
        full.waves.forEach((q, i) => add(q[k], WAVES[i].w));
        full.gusts.forEach((q, i) => add(q[k], GUSTS[i].w));
        const cycles = m0 > 0 ? (10800 / 2 / Math.PI) * Math.sqrt(m2 / m0) : 1;
        return { mean: mean * scale, max: (mean + Math.sqrt(2 * m0 * Math.log(Math.max(cycles, 2)))) * scale };
    };
    const lean = extreme(r.mean.th, 2, 1 / RAD), drift = extreme(r.mean.s, 0, 1), heave = extreme(0, 1, 1);
    const row = (name, x, d, units) => "| " + name + " | " + fixed(x.mean, d) + " " + units + " | **" + fixed(x.max, d) + " " + units + "** |";
    const text = ["| | Mean | Greatest in 3 h |", "|---|---|---|", row("📐 Lean", lean, 1, "°"), row("Drift", drift, 1, "m"), row("Heave", heave, 2, "m"),
        "", "Own periods: pitch **" + fixed(PERIODS.pitch, 0) + " s**, heave **" + fixed(PERIODS.heave, 0) + " s**, surge **" + fixed(PERIODS.surge, 0) + " s**"].join("\n");
    return { topic: msg.topic, payload: { $slide: "motions", motions: { play: play, rao: rao, text: text } } };
}
