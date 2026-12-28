// ===== Fatigue =====
// The summary of the Rainflow node (every 10 min and at the end of each day), for the slide watch.
function process(msg) {
    const p = msg.payload || {};
    if (p.event !== "summary") return null;
    // (up to pipelines 2.0.41 the fields of the bins came with a capital letter)
    const bins = (p.histogram || []).map((b) => ({ from: b.from ?? b.From ?? 0, to: b.to ?? b.To ?? 0, count: b.count ?? b.Count ?? 0 }));
    const life = p.remainingLifeYears;
    const text = [
        "| Weld at the foot of the tower, gauge 3 (south) | |", "|---|---|",
        "| Cycles since " + String(p.since || "").slice(0, 10) + " | " + Math.round(p.cyclesTotal || 0) + " |",
        "| Largest range today | " + fixed(p.maxRange, 0) + " MPa |",
        "| Life used | " + (p.lifeConsumedPercent || 0).toPrecision(2) + " % |",
        "| Life left at this rate | " + (typeof life === "number" ? "**" + (life > 1000 ? "more than 1000" : life.toFixed(0)) + " years**" : "known after a day of data") + " |",
    ].join("\n");
    return { topic: msg.topic, payload: { $slide: "watch", fatigue: { text: text, range: bins.map((b) => (b.from + b.to) / 2),
        cycles: bins.map((b) => Math.round(b.count * 10) / 10) } } };
}
