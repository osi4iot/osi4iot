// ===== Motion (four times a second) =====
// Moves the 3D scene of the slide turbine: the sum of the response to each wave and each gust at this moment, which is
// the same in every replica. Who uses the simulator of the slide follows "Motion of the simulator" instead.
function process(msg) {
    const now = Date.now() / 1000;
    const live = liveResponse(Go().KvStore(), now), q = stateAt(live, now);
    // the lean and the heave, for the live chart of the slide
    const out = Object.assign(scene(live, q), {
        lean: Number((Math.hypot(...platformAt(live, q).lean) / RAD).toFixed(3)), heave: Number(q.h.toFixed(3)),
    });
    // the table, once a second
    const text = Math.floor(now * 4) % 4 === 0 ? { turbine: { table: table("Now", column(live, q)) + "\n\nWeather: " + (live.c.source || "") } } : {};
    return { topic: msg.topic, payload: Object.assign(out, text) };
}
