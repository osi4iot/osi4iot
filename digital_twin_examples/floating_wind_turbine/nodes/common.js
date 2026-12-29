// ===== The OC4 DeepCwind semisubmersible with the NREL 5 MW turbine (build.py puts this before each node that uses it) =====
// Platform, tower, water and mooring: NREL/TP-5000-60601 (Robertson et al., 2014). SI units; z up from the still water
// level; the motions are those of the platform's reference point (its axis at the still water level), in the vertical
// plane of the wind and in that of the waves: surge s, heave h and pitch th (the top leans to where they go).
const G = 9.81, RHO = 1025, AIR = 1.225, RATED = 5000;
const HUB = 90, DECK = 10, ROTOR_AREA = Math.PI * 63 * 63;
const PLATFORM = { m: 1.3473e7, z: -13.46, I: 6.827e9 };
const RNA = { m: 350000, z: 89.6 }; // nacelle, hub and blades of the NREL 5 MW
const ADDED = { a11: 6.49e6, a15: -85.1e6, a33: 14.7e6, a55: 7.21e9 }; // infinite frequency
const C33 = 3.836e6, C55 = -3.776e8; // hydrostatic, without the weight
const MOORING = { k11: 7.08e4, k15: -1.08e5, k33: 1.91e4, k55: 8.73e7 }; // linear, about the rest position
const BUOYANCY = 1.3989e8, CA = 0.63, CDZ = 4.8, SURGE_DRAG = 3.95e5;
// the columns, x to the south and y to the east as the scene and the report have them: [x, y]
const OFFSET = [[-28.87, 0], [14.43, 25], [14.43, -25]];
const TOWER_BASE = 14; // height of the strain gauges

// The tower: 10 stretches of the table 2-1, [height, mass]
const TOWER_KGM = [4667, 4345.48, 4034.76, 3735.44, 3447.32, 3170.4, 2904.69, 2650.18, 2406.88, 2174.77, 1953.87];
const TOWER = TOWER_KGM.slice(0, 10).map((q, i) => ({ z: DECK + 7.76 * (i + 0.5), m: 7.76 * (q + TOWER_KGM[i + 1]) / 2 }));

// The turbine in a steady wind. Speed, power and blade pitch: the definition of the NREL 5 MW (Jonkman et al., 2009).
// Thrust (kN): approximate, from its thrust coefficient below the rated wind and read from its curve above it.
const CURVE = {
    v: [3, 4, 5, 6, 7, 8, 9, 10, 11, 11.4, 12, 13, 15, 17, 20, 23, 25],
    rpm: [6.97, 7.18, 7.51, 7.94, 8.47, 9.16, 10.3, 11.43, 11.89, 12.1, 12.1, 12.1, 12.1, 12.1, 12.1, 12.1, 12.1],
    kW: [40, 178, 404, 738, 1187, 1771, 2519, 3448, 4562, 5000, 5000, 5000, 5000, 5000, 5000, 5000, 5000],
    pitch: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3.8, 6.6, 10.5, 13.5, 17.5, 21.2, 23.5],
    kN: [68, 110, 162, 220, 296, 384, 486, 600, 725, 780, 690, 590, 490, 435, 395, 372, 362],
};
const CUT_IN = 3, CUT_OUT = 25;

function interp(xs, ys, x) {
    if (x <= xs[0]) return ys[0];
    for (let i = 1; i < xs.length; i++) {
        if (x <= xs[i]) return ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / (xs[i] - xs[i - 1]);
    }
    return ys[ys.length - 1];
}
function turbine(v) {
    if (v < CUT_IN || v > CUT_OUT) {
        // stopped, its blades feathered: only their drag
        return { on: false, rpm: 0, kW: 0, pitch: 90, thrust: 0.5 * AIR * ROTOR_AREA * 0.015 * v * v };
    }
    return { on: true, rpm: interp(CURVE.v, CURVE.rpm, v), kW: interp(CURVE.v, CURVE.kW, v),
        pitch: interp(CURVE.v, CURVE.pitch, v), thrust: 1000 * interp(CURVE.v, CURVE.kN, v) };
}
const slopeOfThrust = (v) => (turbine(v + 0.25).thrust - turbine(v - 0.25).thrust) / 0.5;

// The masses: of the whole, its first moment about the still water level and its inertia
const BODY = (() => {
    let m = PLATFORM.m + RNA.m, s = PLATFORM.m * PLATFORM.z + RNA.m * RNA.z;
    let i = PLATFORM.I + PLATFORM.m * PLATFORM.z ** 2 + RNA.m * RNA.z ** 2;
    for (const t of TOWER) { m += t.m; s += t.m * t.z; i += t.m * (t.z * t.z + 5); }
    return { m, s, i };
})();
const MASS = { a: BODY.m + ADDED.a11, b: BODY.s + ADDED.a15, c: BODY.i + ADDED.a55, h: BODY.m + ADDED.a33 };
const STIFF = { a: MOORING.k11, b: MOORING.k15, c: C55 - G * BODY.s + MOORING.k55, h: C33 + MOORING.k33 };

// a complex 2 × 2 symmetric system [[a, b], [b, c]] x = [f, g]; each number is [re, im]
const mul = (p, q) => [p[0] * q[0] - p[1] * q[1], p[0] * q[1] + p[1] * q[0]];
const sub = (p, q) => [p[0] - q[0], p[1] - q[1]];
const div = (p, q) => { const d = q[0] * q[0] + q[1] * q[1]; return [(p[0] * q[0] + p[1] * q[1]) / d, (p[1] * q[0] - p[0] * q[1]) / d]; };
function solve2(matrix, f, g) { // matrix: [a, b, c]
    const [a, b, c] = matrix;
    const d = sub(mul(a, c), mul(b, b));
    return [div(sub(mul(c, f), mul(b, g)), d), div(sub(mul(a, g), mul(b, f)), d)];
}

// Phases that look random but are always the same: every replica draws the same sea at the same moment
const noise = (i) => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };
const WAVES = (() => { // frequencies (Hz) from 0.035 to 0.3, their bands and phases
    const n = 40, out = [];
    for (let i = 0; i < n; i++) {
        const f0 = 0.035 * Math.pow(0.3 / 0.035, i / n), f1 = 0.035 * Math.pow(0.3 / 0.035, (i + 1) / n);
        out.push({ w: 2 * Math.PI * (f0 + (0.2 + 0.6 * noise(i)) * (f1 - f0)), df: f1 - f0, phase: 2 * Math.PI * noise(i + 100) });
    }
    return out;
})();
const GUSTS = (() => {
    const n = 20, out = [];
    for (let i = 0; i < n; i++) {
        const f0 = 0.003 * Math.pow(0.1 / 0.003, i / n), f1 = 0.003 * Math.pow(0.1 / 0.003, (i + 1) / n);
        out.push({ w: 2 * Math.PI * (f0 + (0.2 + 0.6 * noise(i + 200)) * (f1 - f0)), df: f1 - f0, phase: 2 * Math.PI * noise(i + 300) });
    }
    return out;
})();

// JONSWAP (peak factor 2), with exactly the significant height asked for: the amplitude of each wave
function waveAmplitudes(hs, tp) {
    const fp = 1 / tp;
    const s = WAVES.map(({ w, df }) => {
        const r = fp / (w / 2 / Math.PI), sigma = r < 1 ? 0.09 : 0.07;
        return Math.pow(r, 5) * Math.exp(-1.25 * Math.pow(r, 4)) * Math.pow(2, Math.exp(-((1 / r - 1) ** 2) / (2 * sigma * sigma))) * df;
    });
    const m0 = s.reduce((a, b) => a + b, 0) || 1;
    return s.map((x) => Math.sqrt((2 * x * hs * hs) / 16 / m0));
}
// Kaimal with a turbulence of 10 % (the sea is smooth), as the whole rotor sees it
function gustAmplitudes(v) {
    const L = 340 / Math.max(v, 3), sigma = 0.1 * v;
    return GUSTS.map(({ w, df }) => {
        const f = w / 2 / Math.PI;
        const rotor = 1 / (1 + Math.pow((f * 126 * 0.8) / Math.max(v, 3), 1.7));
        return Math.sqrt(((2 * 4 * sigma * sigma * L) / Math.pow(1 + 6 * f * L, 5 / 3)) * df) * rotor;
    });
}

// The pull of a wave of 1 m on the platform: its columns are slender for the wave (Morison and Froude-Krylov).
// x: how far each column is along the way of the waves. Complex amplitudes, the crest at x = 0 at t = 0.
const spanned = (k, z0, z1) => (Math.exp(k * z1) - Math.exp(k * z0)) / k; // of e^(kz)
const spannedZ = (k, z0, z1) => (z1 * Math.exp(k * z1) - z0 * Math.exp(k * z0)) / k - spanned(k, z0, z1) / k;
function waveForce(w, xs) {
    const k = (w * w) / G;
    let f1 = [0, 0], f3 = [0, 0], f5 = [0, 0];
    const add = (x, horizontal, moment, vertical) => {
        const c = Math.cos(k * x), s = -Math.sin(k * x); // e^(−ikx)
        // the horizontal forces go with i (the acceleration of the water), the vertical ones with the crest
        f1 = [f1[0] - s * horizontal, f1[1] + c * horizontal];
        f3 = [f3[0] + c * vertical, f3[1] + s * vertical];
        f5 = [f5[0] - s * moment - x * c * vertical, f5[1] + c * moment - x * s * vertical];
    };
    const q = RHO * (1 + CA) * w * w, areaMain = Math.PI * 3.25 ** 2, areaUp = Math.PI * 36, areaBase = Math.PI * 144;
    const p = (z) => RHO * G * Math.exp(k * z);
    add(0, q * areaMain * spanned(k, -20, 0), q * areaMain * spannedZ(k, -20, 0), p(-20) * areaMain);
    for (const x of xs) {
        const vertical = p(-20) * areaBase - p(-14) * (areaBase - areaUp) - (ADDED.a33 / 3) * w * w * Math.exp(-17 * k);
        add(x, q * (areaUp * spanned(k, -14, 0) + areaBase * spanned(k, -20, -14)),
            q * (areaUp * spannedZ(k, -14, 0) + areaBase * spannedZ(k, -20, -14)), vertical);
    }
    return { f1, f3, f5 };
}

// The compass: a direction D is where the wind or the waves come from. to: where they go, [south, east]
const RAD = Math.PI / 180;
const heading = (D) => [Math.cos(D * RAD), -Math.sin(D * RAD)];
const along = (D) => OFFSET.map(([x, y]) => x * heading(D)[0] + y * heading(D)[1]);

// The response to a weather {wind, windDir, hs, tp, waveDir}: the mean lean under the thrust and, for each wave and each
// gust, the complex amplitudes [surge, heave, pitch]. The drag, quadratic, is made linear for the motion there is
// (stochastic linearisation: a few rounds).
function respond(c) {
    const xs = along(c.waveDir), aw = waveAmplitudes(c.hs, c.tp), ag = gustAmplitudes(c.wind), mean = turbine(c.wind);
    const slope = mean.on ? slopeOfThrust(c.wind) : 0, aero = Math.max(slope, 0);
    const forces = WAVES.map(({ w }) => waveForce(w, xs));
    const sumX2 = xs.reduce((a, x) => a + x * x, 0), plate = 0.5 * RHO * CDZ * Math.PI * 144, bodyLever = -12;
    let sigmaU = 0.3 + 0.2 * c.hs, sigmaW = 0.1 + 0.1 * c.hs, waves = [], gusts = [], rao = [];
    const root = Math.sqrt(8 / Math.PI);
    for (let round = 0; round < 6; round++) {
        const b1 = root * sigmaU * SURGE_DRAG, b3 = root * sigmaW * plate;
        const damp = { a: b1 + aero, b: b1 * bodyLever + aero * HUB, c: b1 * bodyLever * bodyLever + b3 * sumX2 + aero * HUB * HUB, h: 3 * b3 };
        const system = (w) => [
            [STIFF.a - w * w * MASS.a, w * damp.a], [STIFF.b - w * w * MASS.b, w * damp.b], [STIFF.c - w * w * MASS.c, w * damp.c],
        ];
        let u2 = 0, v2 = 0;
        rao = []; // the same for a wave of 1 m
        waves = WAVES.map(({ w }, i) => {
            const k = (w * w) / G, a = aw[i], F = forces[i];
            // the drag of the moving water: it goes with its velocity (u with the crest, the vertical one with i)
            const u = w * Math.exp(-10 * k), v = w * Math.exp(-17 * k);
            let d5 = 0;
            for (const x of xs) d5 += -x * Math.sin(k * x) * v * b3; // −x · i · e^(−ikx): its real part
            const one = solve2(system(w), [F.f1[0] + b1 * u, F.f1[1]], [F.f5[0] + b1 * u * bodyLever + d5, F.f5[1]]);
            one.splice(1, 0, div([F.f3[0], F.f3[1] + 3 * b3 * v], [STIFF.h - w * w * MASS.h, w * damp.h]));
            rao.push(one);
            const [s, h, th] = one.map((z) => [a * z[0], a * z[1]]);
            // relative velocities, of the platform to the water
            const rs = [s[0] + bodyLever * th[0], s[1] + bodyLever * th[1]];
            u2 += ((-w * rs[1] - a * u) ** 2 + (w * rs[0]) ** 2) / 2;
            const lean = Math.sqrt(sumX2 / 3);
            v2 += ((-w * h[1]) ** 2 + (w * h[0] - a * v) ** 2 + (w * lean) ** 2 * (th[0] ** 2 + th[1] ** 2)) / 2;
            return [s, h, th];
        });
        gusts = GUSTS.map(({ w }, i) => {
            const f = [ag[i] * slope, 0];
            const [s, th] = solve2(system(w), f, [f[0] * HUB, 0]);
            const rs = [s[0] + bodyLever * th[0], s[1] + bodyLever * th[1]];
            u2 += (w * w * (rs[0] ** 2 + rs[1] ** 2)) / 2;
            v2 += ((w * w * sumX2) / 3) * (th[0] ** 2 + th[1] ** 2) / 2;
            return [s, [0, 0], th];
        });
        sigmaU = 0.5 * sigmaU + 0.5 * Math.sqrt(u2);
        sigmaW = 0.5 * sigmaW + 0.5 * Math.sqrt(v2);
    }
    const det = STIFF.a * STIFF.c - STIFF.b * STIFF.b;
    return { c, aw, ag, waves, gusts, rao, slope,
        mean: { thrust: mean.thrust, s: (mean.thrust * (STIFF.c - STIFF.b * HUB)) / det, th: (mean.thrust * (STIFF.a * HUB - STIFF.b)) / det } };
}

// What is kept of a response between messages: rows of numbers, with 5 significant figures
const short = (x) => Number(x.toPrecision(5));
const pack = (r) => ({ c: r.c, slope: short(r.slope), mean: r.mean,
    w: r.waves.map((q, i) => [r.aw[i], ...q[0], ...q[1], ...q[2]].map(short)),
    g: r.gusts.map((q, i) => [r.ag[i], ...q[0], ...q[2]].map(short)) });

// The state at the time t (s): the sums of the waves and of the gusts. In the plane of the waves (w) and in that of the
// wind (v): s, th, their accelerations; h, the surface at the axis (eta), the wind and the thrust.
function stateAt(r, t) {
    const w = { s: 0, th: 0, as: 0, ath: 0 }, v = { s: r.mean.s, th: r.mean.th, as: 0, ath: 0 };
    let h = 0, ah = 0, eta = 0, gust = 0;
    for (let i = 0; i < WAVES.length; i++) {
        const q = r.w[i], o = WAVES[i].w, a = o * t + WAVES[i].phase, c = Math.cos(a), s = Math.sin(a), o2 = o * o;
        const surge = q[1] * c - q[2] * s, heave = q[3] * c - q[4] * s, pitch = q[5] * c - q[6] * s;
        eta += q[0] * c;
        w.s += surge; w.as -= o2 * surge; h += heave; ah -= o2 * heave; w.th += pitch; w.ath -= o2 * pitch;
    }
    for (let i = 0; i < GUSTS.length; i++) {
        const q = r.g[i], o = GUSTS[i].w, a = o * t + GUSTS[i].phase, c = Math.cos(a), s = Math.sin(a), o2 = o * o;
        const surge = q[1] * c - q[2] * s, pitch = q[3] * c - q[4] * s;
        gust += q[0] * c;
        v.s += surge; v.as -= o2 * surge; v.th += pitch; v.ath -= o2 * pitch;
    }
    return { w, v, h, ah, eta, wind: Math.max(0, r.c.wind + gust), thrust: r.mean.thrust + r.slope * gust };
}

// The bending moment of the tower at a height, [to the south, to the east]: the thrust, the weight that leans and the
// inertia of what is above; and the compression there
const ABOVE = (z0) => {
    let m = RNA.m, s = RNA.m * (RNA.z - z0), i = RNA.m * (RNA.z - z0) * RNA.z;
    for (const t of TOWER) if (t.z > z0) { m += t.m; s += t.m * (t.z - z0); i += t.m * (t.z - z0) * t.z; }
    return { m, s, i };
};
const GAUGES = ABOVE(TOWER_BASE);
const GAUGE_TUBE = (() => { // the wall is 27 mm at the deck and 19 mm at the top; 6.5 m across and 3.87 m
    const f = (TOWER_BASE - DECK) / 77.6, D = 6.5 - 2.63 * f, t = 0.027 - 0.008 * f, d = D - 2 * t;
    return { A: (Math.PI / 4) * (D * D - d * d), W: ((Math.PI / 32) * (D ** 4 - d ** 4)) / D };
})();
function towerMoment(r, q) {
    const wind = heading(r.c.windDir), wave = heading(r.c.waveDir);
    const bend = (p) => (G * p.th - p.as) * GAUGES.s - p.ath * GAUGES.i;
    const a = q.thrust * (HUB - TOWER_BASE) + bend(q.v), b = bend(q.w);
    return [a * wind[0] + b * wave[0], a * wind[1] + b * wave[1]];
}
// the stresses (MPa) at the gauges: north, east, south and west; tension positive
function gaugeStresses(M) {
    const axial = (GAUGES.m * G) / GAUGE_TUBE.A;
    return [M[0], -M[1], -M[0], M[1]].map((x) => (x / GAUGE_TUBE.W - axial) / 1e6);
}
// the lean [to the south, to the east] (rad), the drift (m) and the acceleration at the hub (m/s²)
function platformAt(r, q) {
    const wind = heading(r.c.windDir), wave = heading(r.c.waveDir), mix = (a, b) => [a * wind[0] + b * wave[0], a * wind[1] + b * wave[1]];
    const acc = mix(q.v.as + HUB * q.v.ath, q.w.as + HUB * q.w.ath);
    return { lean: mix(q.v.th, q.w.th), drift: mix(q.v.s, q.w.s), acceleration: Math.hypot(...acc) };
}
const PERIODS = (() => {
    // the slow and the fast motion of surge and pitch together, and heave, without damping
    const { a: k1, b: k2, c: k3 } = STIFF, { a: m1, b: m2, c: m3 } = MASS;
    const A = m1 * m3 - m2 * m2, B = -(k1 * m3 + k3 * m1 - 2 * k2 * m2), C = k1 * k3 - k2 * k2, d = Math.sqrt(B * B - 4 * A * C);
    const period = (w2) => (2 * Math.PI) / Math.sqrt(w2);
    return { surge: period((-B - d) / 2 / A), pitch: period((-B + d) / 2 / A), heave: period(STIFF.h / MASS.h) };
})();

// ----- the weather of the twin -----
// The forecast of Open-Meteo, kept in the twin's store by the node "Weather and response", at a time (s); the readings of
// a real station (dev2pdb_1) of the last 15 min win. Without any, a usual day of trade wind.
const WIND_KEY = "owt_wind", WAVES_KEY = "owt_waves", MEASURED_KEY = "owt_measured", LIVE_KEY = "owt_live", SCENARIO_KEY = "owt_scenario";
const USUAL = { wind: 9, windDir: 20, hs: 1.7, tp: 9, waveDir: 10 };
const readJson = (kv, key) => { const s = kv.GetStringValue(key); if (!s) return null; try { return JSON.parse(s); } catch { return null; } };
const compassOf = (deg) => ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"][Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
function at(series, name, t) {
    const x = series.time, y = series[name];
    for (let i = 1; i < x.length; i++) {
        if (t < x[i - 1] || t > x[i]) continue;
        const a = y[i - 1], b = y[i], f = (t - x[i - 1]) / (x[i] - x[i - 1]);
        if (typeof a !== "number" || typeof b !== "number") return null;
        if (!/Dir$/.test(name)) return a + f * (b - a);
        const s = (1 - f) * Math.sin(a * RAD) + f * Math.sin(b * RAD), c = (1 - f) * Math.cos(a * RAD) + f * Math.cos(b * RAD);
        return (Math.atan2(s, c) / RAD + 360) % 360;
    }
    return null;
}
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
function weatherAt(kv, t) {
    const c = Object.assign({ source: "a usual day (no forecast yet)" }, USUAL);
    const wind = readJson(kv, WIND_KEY), waves = readJson(kv, WAVES_KEY), measured = readJson(kv, MEASURED_KEY);
    const take = (series, names) => {
        const values = names.map((n) => at(series, n, t));
        if (values.some((v) => v === null)) return false;
        names.forEach((n, i) => { c[n] = values[i]; });
        return true;
    };
    const a = wind && take(wind, ["wind", "windDir"]), b = waves && take(waves, ["hs", "tp", "waveDir"]);
    if (a || b) c.source = "Open-Meteo" + (a && b ? "" : a ? " (the wind only)" : " (the waves only)");
    if (measured && t - measured.at < 900) { Object.assign(c, measured.values); c.source = "measured"; }
    c.hs = clamp(c.hs, 0.05, 15);
    c.tp = clamp(c.tp, 3, 20);
    return c;
}
// the warnings of AEMET kept by the node "Warnings", in force or to come at a time (s): their areas for the map, and a line
// for the turbine. Those of more than 3 h ago are not shown: AEMET no longer answers, or the account has no key
const WARNINGS_KEY = "owt_warnings";
function warningsAt(kv, t) {
    const kept = readJson(kv, WARNINGS_KEY), none = { type: "FeatureCollection", features: [] };
    if (!kept || t - kept.at > 10800) return { geojson: none, text: "– (it needs the key of AEMET)" };
    const alive = (w) => !w.to || w.to > t, list = kept.list.filter(alive), here = list.filter((w) => w.here), others = list.length - here.length;
    const day = (s) => new Date(s * 1000).toISOString().slice(5, 16).replace("T", " ");
    const signs = { yellow: "🟡", orange: "🟠", red: "🔴" };
    const lines = here.map((w) => (signs[w.level] || "") + " **" + w.what + "**" + (w.from && w.to ? ", " + day(w.from) + " to " + day(w.to) + " UTC" : ""));
    return { geojson: { type: "FeatureCollection", features: kept.features.filter((f) => alive(f.properties)) },
        text: (lines.length ? lines.join("; ") : "none here") + (others ? " (" + others + " in other areas of the islands)" : "") };
}
// the response kept by the node "Weather and response", or a new one if there is none
function liveResponse(kv, t) {
    const kept = readJson(kv, LIVE_KEY);
    if (kept && Math.abs(t - kept.at) < 300) return kept.r;
    return pack(respond(weatherAt(kv, t)));
}
const fixed = (x, d) => (typeof x === "number" && isFinite(x) ? x.toFixed(d) : "–");
