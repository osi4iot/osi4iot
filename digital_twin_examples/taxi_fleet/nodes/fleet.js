// ===== Taxi fleet: the simulated taxis =====
// The Inject node "Every 5 s" and the simulator of the slide "fleet" (sim2dtm) send here. "Start the taxis" keeps the
// moment it was pressed in the twin's store and "Stop the taxis" removes it: nothing moves by itself. While they run,
// each tick places every taxi along its round (where it would be after the seconds since the start, at its speed) and
// sends its position, named by its description (assetDescription), to the AssetState node with "Update geolocation of
// subassets" (outputs 2 to 7, one a taxi), which writes it into the state of that subasset; the Map panel moves it.
// Output 1: the status table of the slide (dtm2sim).
const SLIDE = "fleet";
const RUN_KEY = "taxi_fleet_started";
// the depot of the company (the twin's asset), and three rounds through Valencia (approximate)
const DEPOT = [-0.3610, 39.4640];
const ROUNDS = [
    { name: "Old town", points: [[-0.3810, 39.4790], [-0.3700, 39.4790], [-0.3680, 39.4720], [-0.3730, 39.4660], [-0.3830, 39.4680], [-0.3850, 39.4740]] },
    { name: "Port and beach", points: [[-0.3610, 39.4640], [-0.3400, 39.4620], [-0.3260, 39.4640], [-0.3240, 39.4720], [-0.3330, 39.4780], [-0.3520, 39.4700]] },
    { name: "Airport", points: [[-0.3610, 39.4640], [-0.3800, 39.4700], [-0.4100, 39.4800], [-0.4500, 39.4900], [-0.4730, 39.4890], [-0.4500, 39.4870], [-0.4100, 39.4760], [-0.3800, 39.4680]] },
];
// the taxis, by the descriptions of their subassets (round -1: parked at the depot)
const TAXIS = [
    { name: "Taxi 01", round: 0, speed: 8, offset: 0 },
    { name: "Taxi 02", round: 0, speed: 9, offset: 2500 },
    { name: "Taxi 03", round: 1, speed: 11, offset: 0 },
    { name: "Taxi 04", round: 1, speed: 10, offset: 4000 },
    { name: "Taxi 05", round: 2, speed: 14, offset: 3000 },
    { name: "Taxi 06", round: -1, speed: 0, offset: 0 },
];

function metres(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b[1] - a[1]) * rad;
    const dLon = (b[0] - a[0]) * rad * Math.cos(((a[1] + b[1]) / 2) * rad);
    return 6371000 * Math.hypot(dLat, dLon);
}

// the point at distance d along a closed round
function along(points, d) {
    const legs = points.map((p, i) => [p, points[(i + 1) % points.length]]);
    const total = legs.reduce((s, [a, b]) => s + metres(a, b), 0);
    let left = ((d % total) + total) % total;
    for (const [a, b] of legs) {
        const m = metres(a, b);
        if (left <= m) {
            const f = m > 0 ? left / m : 0;
            return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        }
        left -= m;
    }
    return points[0];
}

function positionOf(taxi, seconds) {
    if (taxi.round < 0) return DEPOT;
    return along(ROUNDS[taxi.round].points, taxi.offset + taxi.speed * seconds);
}

function silent() {
    return TAXIS.map(() => null);
}

function process(msg) {
    const p = msg.payload || {};
    const kv = Go().KvStore();
    const now = Date.now();
    const out = {};
    const panel = {};
    out[SLIDE] = panel;
    if (p.$slide !== undefined) {
        // the simulator: only its buttons of this slide
        if (p.$slide !== SLIDE) return null;
        if (p.start === 1) {
            kv.SetValue(RUN_KEY, String(now));
            panel.status = "🚕 **The taxis are on their way.** They move every 5 s; *Stop the taxis* parks them where they are.";
            return [{ topic: msg.topic, payload: out }].concat(silent());
        }
        if (p.stop === 1) {
            kv.DeleteEntry(RUN_KEY);
            panel.status = "🅿️ **Stopped.** The taxis stay where they were: after 10 minutes without news the map dims them.";
            return [{ topic: msg.topic, payload: out }].concat(silent());
        }
        return null;
    }
    const started = Number(kv.GetStringValue(RUN_KEY) || 0);
    if (!started) return null; // nothing moves until Start
    const seconds = (now - started) / 1000;
    const at = new Date(now).toISOString();
    const rows = ["| Taxi | Round | Speed | Position |", "|---|---|---|---|"];
    const moves = TAXIS.map((taxi) => {
        const [lon, lat] = positionOf(taxi, seconds);
        const round = taxi.round < 0 ? "Parked at the depot" : ROUNDS[taxi.round].name;
        const speed = taxi.round < 0 ? "–" : Math.round(taxi.speed * 3.6) + " km/h";
        rows.push(`| ${taxi.name} | ${round} | ${speed} | ${lat.toFixed(5)}, ${lon.toFixed(5)} |`);
        return { topic: msg.topic, payload: { assetDescription: taxi.name, latitude: lat, longitude: lon, timestamp: at } };
    });
    panel.status = `🚕 **On their way** for ${Math.floor(seconds / 60)} min.\n\n` + rows.join("\n");
    return [{ topic: msg.topic, payload: out }].concat(moves);
}
