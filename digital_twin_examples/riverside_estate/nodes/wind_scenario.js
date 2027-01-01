// ===== Riverside estate: a wind around the buildings, on demand =====
// The buttons of the slide "buildings" launch Action nodes with the values of its simulator, a wind at 10 m (speed and
// where it comes from). "Calculate this wind" sends that wind to the FEM Runner node of type cfd_wind (output 2);
// "Transient (LES), this wind" too, but calculated in time and only from its direction (payload.cfd.method and only);
// "Calculate the forecast" sends the winds of the last forecast, which the node Forecast keeps in the twin's store;
// "Calculate the comfort" asks for the comfort of the pedestrians with the wind climate of ERA5 (payload.cfd.comfort).
// The first job calculates the directions with OpenFOAM (long); the next ones only mix them. The texts go to dtm2sim
// (output 1).
const SLIDE = "buildings";
const GEOMETRY = "geometry"; // its buttons leave there the geometry of the calculation (payload.cfd.draw) or the mesh that
// OpenFOAM makes of it (payload.cfd.mesh, a job of some minutes), with the domain of the wind of its slider
const DOOR = { name: "door", lon: -0.41725, lat: 39.43213 }; // a few metres south of the warehouse
const FORECAST_KEY = "riverside_cfd_forecast";
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];

function process(msg) {
    const p = msg.payload || {};
    const pressed = (action) => !!p.action && p.action.name === action; // each button launches an Action node
    if (pressed("draw_cfd_geometry") || pressed("draw_cfd_mesh")) {
        const mesh = pressed("draw_cfd_mesh");
        const drawn = {};
        const reading = "⏳ The buildings and their heights are being read (the first time, up to a minute or two).";
        drawn[GEOMETRY] = mesh ? { mesh: reading + " Then OpenFOAM makes the mesh." } : { state: reading, mesh: "" };
        const time = new Date().toISOString().slice(0, 19) + "Z";
        const from = Number(p.direction === undefined ? 270 : p.direction);
        const cfd = { times: [{ time: time, speed: 1, direction: from }] };
        cfd[mesh ? "mesh" : "draw"] = true;
        return [{ topic: msg.topic, payload: drawn }, { topic: msg.topic, payload: { cfd: cfd } }];
    }
    const speed = Number(p.speed === undefined ? 10 : p.speed);
    const direction = Number(p.direction === undefined ? 270 : p.direction);
    const out = {};
    const panel = {};
    out[SLIDE] = panel;
    if (pressed("wind_around_buildings")) {
        // now, to the second: a new job each time the button is pressed
        const now = new Date();
        now.setMilliseconds(0);
        const times = [{ time: now.toISOString().replace(".000Z", "Z"), speed: speed, direction: direction }];
        panel.cfd = "🚀 **Sent:** " + speed + " m/s at 10 m from the " + compass(direction) + " (" + direction + "°).";
        return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { cfd: { times: times, probes: [DOOR] } } }];
    }
    if (pressed("transient_wind_les")) {
        // only the direction of this wind, or the two around it, of the 12. With cells of 1.5 m each one takes about five
        // hours with 8 CPUs; with those of 1 m of the node, about a day
        const now = new Date();
        now.setMilliseconds(0);
        const times = [{ time: now.toISOString().replace(".000Z", "Z"), speed: speed, direction: direction }];
        const only = [Math.floor(direction / 30) * 30 % 360, Math.ceil(direction / 30) * 30 % 360];
        if (only[0] === only[1]) only.pop();
        panel.cfd = "🚀 **Sent:** the transient calculation (LES) of " + speed + " m/s at 10 m from the " + compass(direction) + " (" +
            only.join("° and ") + "°). It takes about five hours a direction; the pressures along the time are then in the slide **Loads**.";
        return [{ topic: msg.topic, payload: out },
            { topic: msg.topic, payload: { cfd: { times: times, method: "les", cellSize: 1.5, only: only, probes: [DOOR] } } }];
    }
    if (pressed("pedestrian_comfort")) {
        panel.cfd = "🚀 **Sent:** the comfort of the pedestrians with the winds of ERA5 of the last 10 years.";
        return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { cfd: { comfort: true, probes: [DOOR] } } }];
    }
    if (pressed("forecast_around_buildings")) {
        let times = null;
        try {
            const kept = Go().KvStore().GetStringValue(FORECAST_KEY);
            if (kept) times = JSON.parse(kept);
        } catch (e) { /* none yet */ }
        if (!times || times.length === 0) {
            panel.cfd = "⚠️ There is no forecast yet: the Weather node reads it every hour, and when the pipeline starts.";
            return [{ topic: msg.topic, payload: out }, null];
        }
        panel.cfd = "🚀 **Sent:** the " + times.length + " hours of the last forecast.";
        return [{ topic: msg.topic, payload: out }, { topic: msg.topic, payload: { cfd: { times: times, probes: [DOOR] } } }];
    }
    return null; // its sliders: the node "Wind scenarios" of the View tab says what they are
}
