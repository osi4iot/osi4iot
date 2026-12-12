// Dynamic analysis of structures: the numbers behind the presentation (shared by the Function nodes of the pipeline).
// Units: SI unless the name says otherwise (mm for displacements shown, Hz for frequencies, GPa for E).

// What the platform gives in each call (Go().All()): the key-value store of the digital twin, the finite elements and
// the signal processing. Each process() sets them first (they are not global in a Function node).
var kvStore = null;
var fem = null;
var dsp = null;

function usePlatform() {
    const all = Go().All();
    kvStore = all.kvStore;
    fem = all.fem;
    dsp = all.dsp;
}

function num(v, fallback) {
    const n = Number(v);
    return isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
}

function round(v, d) {
    const k = Math.pow(10, d);
    return Math.round(v * k) / k;
}

function roundArray(a, d) {
    const out = new Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = round(a[i], d);
    return out;
}

function linspace(a, b, n) {
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = a + ((b - a) * i) / (n - 1);
    return out;
}

// --- one degree of freedom -------------------------------------------------------------------------------------

// Free vibration of m u'' + c u' + k u = 0 (omega = sqrt(k/m), zeta = c / (2 m omega)), from u0 and v0, at time t:
// under-damped, critically damped and over-damped
function freeResponse(omega, zeta, u0, v0, t) {
    if (zeta < 1 - 1e-9) {
        const wd = omega * Math.sqrt(1 - zeta * zeta);
        return Math.exp(-zeta * omega * t) * (u0 * Math.cos(wd * t) + ((v0 + zeta * omega * u0) / wd) * Math.sin(wd * t));
    }
    if (zeta <= 1 + 1e-9) return Math.exp(-omega * t) * (u0 + (v0 + omega * u0) * t);
    const s = omega * Math.sqrt(zeta * zeta - 1);
    const r1 = -zeta * omega + s;
    const r2 = -zeta * omega - s;
    const A = (v0 - r2 * u0) / (r1 - r2);
    const B = u0 - A;
    return A * Math.exp(r1 * t) + B * Math.exp(r2 * t);
}

// Dynamic amplification factor and phase (degrees) of the steady response to p0 sin(wp t), beta = wp / omega
function amplification(beta, zeta) {
    return 1 / Math.sqrt(Math.pow(1 - beta * beta, 2) + Math.pow(2 * zeta * beta, 2));
}

function phaseDeg(beta, zeta) {
    return (Math.atan2(2 * zeta * beta, 1 - beta * beta) * 180) / Math.PI;
}

// The response of m u'' + c u' + k u = p(t) with Newmark (average acceleration) in go.fem: {u, v, a}
function sdof(m, k, xi, p, dt, u0, v0) {
    return fem.SdofNewmark({ m: m, k: k, xi: xi, dt: dt, f: p, u0: u0, v0: v0 });
}

// Newmark (gamma, beta) for m u'' + c u' + k u = p(t), written for the accelerations (so beta = 0, the central
// differences, works too): p is an array of the load at t = i dt. Returns {u, v, a}
function newmark(m, c, k, p, dt, gamma, beta, u0, v0) {
    const n = p.length;
    const u = new Array(n);
    const v = new Array(n);
    const a = new Array(n);
    u[0] = u0;
    v[0] = v0;
    a[0] = (p[0] - c * v0 - k * u0) / m;
    const meff = m + gamma * dt * c + beta * dt * dt * k;
    for (let i = 0; i < n - 1; i++) {
        const up = u[i] + dt * v[i] + (0.5 - beta) * dt * dt * a[i];
        const vp = v[i] + (1 - gamma) * dt * a[i];
        a[i + 1] = (p[i + 1] - c * vp - k * up) / meff;
        u[i + 1] = up + beta * dt * dt * a[i + 1];
        v[i + 1] = vp + gamma * dt * a[i + 1];
        if (!isFinite(u[i + 1]) || Math.abs(u[i + 1]) > 1e9) {
            for (let j = i + 1; j < n; j++) {
                u[j] = NaN;
                v[j] = NaN;
                a[j] = NaN;
            }
            break;
        }
    }
    return { u: u, v: v, a: a };
}

// A pulse of duration td and peak p0 at time t: 1 rectangular, 2 half sine, 3 triangular (symmetric)
function pulse(type, p0, td, t) {
    if (t < 0 || t > td) return 0;
    if (type === 2) return p0 * Math.sin((Math.PI * t) / td);
    if (type === 3) return p0 * (1 - Math.abs((2 * t) / td - 1));
    return p0;
}

// --- the cantilever: Euler-Bernoulli beam elements (go.fem), with a point mass (the phone) at a --------------------

// the real bar of the experiment: aluminium flat bar 40 x 3 mm
const BAR = { E: 69e9, L: 0.8, b: 0.04, h: 0.003, rho: 2700, M: 0.19, phoneFromTip: 0.068 };

function zeros(n) {
    const a = new Array(n);
    for (let i = 0; i < n; i++) a[i] = 0;
    return a;
}

// The modes of the cantilever with its phone: {E (Pa), L, b, h, rho, M (kg), a (m), n elements, count}. Each mode has
// {omega, f, phi}, with phi = [w1, th1, w2, th2, ...] (its clamped end left out), mass normalized and positive at the tip
function beamModes(p) {
    const L = num(p.L, BAR.L);
    const q = {
        E: num(p.E, BAR.E),
        L: L,
        b: num(p.b, BAR.b),
        h: num(p.h, BAR.h),
        rho: num(p.rho, BAR.rho),
        M: Math.max(0, num(p.M, BAR.M)),
        n: clamp(Math.round(num(p.n, 10)), 1, 40),
        a: num(p.a, L - BAR.phoneFromTip),
    };
    const le = q.L / q.n;
    // the phone: inside its element (its mass follows the shape functions: no node is added), or at the tip
    const masses = [];
    const e = Math.min(Math.floor(q.a / le), q.n - 1);
    const at = (q.a - e * le) / le;
    if (q.M > 0 && q.a > 0) {
        if (at > 1e-6 && at < 1 - 1e-6) masses.push({ elements: e, at: at, m: q.M, internalNode: false });
        else masses.push({ nodes: at < 0.5 ? e : e + 1, m: q.M });
    }
    const r = fem.Solve(
        Object.assign({}, fem.Beam({ L: q.L, n: q.n }), {
            problem: "structural",
            materials: { bar: { E: q.E, rho: q.rho } },
            sections: { bar: { A: q.b * q.h, Iz: (q.b * Math.pow(q.h, 3)) / 12 } },
            // only bending: the axial displacements are fixed
            supports: [
                { nodes: "start", fix: "fixed" },
                { nodes: "all", fix: ["ux"] },
            ],
            masses: masses,
            analysis: { type: "modal", modes: Math.min(num(p.count, 3), 2 * q.n), frameDivisions: 1 },
        }),
    );
    const modes = [];
    for (const m of r.modes) {
        const w = m.shape.uy;
        const th = m.shape.rz;
        const sign = w[q.n] < 0 ? -1 : 1;
        const phi = [];
        for (let i = 1; i <= q.n; i++) phi.push(sign * w[i], sign * th[i]);
        modes.push({ omega: m.omega, f: m.f, phi: phi });
    }
    return { params: q, le: le, modes: modes };
}

// The deflection of a mode along the bar (Hermite interpolation inside each element), normalized to 1 at its
// largest: [x...] and [w...]
function modeShape(beam, mode, perElement) {
    const n = beam.params.n;
    const le = beam.le;
    const xs = [];
    const ws = [];
    const dof = (i) => (i < 2 ? 0 : mode.phi[i - 2]);
    for (let e = 0; e < n; e++) {
        const w1 = dof(2 * e);
        const t1 = dof(2 * e + 1);
        const w2 = dof(2 * e + 2);
        const t2 = dof(2 * e + 3);
        for (let s = 0; s < perElement; s++) {
            const xi = s / perElement;
            xs.push((e + xi) * le);
            ws.push((1 - 3 * xi * xi + 2 * xi * xi * xi) * w1 + le * (xi - 2 * xi * xi + xi * xi * xi) * t1 + (3 * xi * xi - 2 * xi * xi * xi) * w2 + le * (-xi * xi + xi * xi * xi) * t2);
        }
    }
    xs.push(n * le);
    ws.push(dof(2 * n));
    let peak = 0;
    for (const w of ws) if (Math.abs(w) > Math.abs(peak)) peak = w;
    const sign = ws[ws.length - 1] < 0 ? -1 : 1;
    return { x: xs, w: ws.map((w) => (sign * w) / Math.abs(peak || 1)) };
}

// Rayleigh damping C = alpha M + beta K with zeta1 at w1 and zeta2 at w2
function rayleigh(w1, w2, z1, z2) {
    const det = w2 / w1 - w1 / w2;
    const alpha = (2 * (z1 * w2 - z2 * w1)) / det;
    const beta = (2 * (z2 / w1 - z1 / w2)) / det;
    // (from zeta_i = alpha / (2 w_i) + beta w_i / 2 at both frequencies)
    return { alpha: alpha, beta: beta };
}

// The simulators of the frames of the canvas (sim2dtm -> dtm2sim). Each frame with a simulator sends its values with
// its scope ("$slide": "<slide>:<frame>"); the answer keeps it (the platform copies it), so it goes back to that frame
// only. FRAMES (written when the presentation was built) says which lesson each frame is.

function scopeFrame(payload) {
    const scope = String(payload["$slide"] || "");
    const i = scope.indexOf(":");
    return i < 0 ? "" : scope.slice(i + 1);
}

// the time windows of the lessons: the same whatever the parameters (the time axes of their charts are fixed too)
const DAMPED_SECONDS = 6;
const HARMONIC_SECONDS = 10;
const DUHAMEL_SECONDS = 10;
const SDOF_SECONDS = 8;

// --- 1 DOF: the whole equation m ü + c u̇ + k u = p0 sin(2π fp t), from u0, v0 (the cart of frame 4) -------------
function lessonSdof(p) {
    const m = Math.max(0.01, num(p.m, 0.25));
    const k = Math.max(0.1, num(p.k, 47.5));
    const zeta = clamp(num(p.zeta, 0.05), 0, 2);
    const u0 = num(p.u0, 20);
    const v0 = num(p.v0, 0);
    const p0 = num(p.p0, 0.2);
    const fp = Math.max(0, num(p.fp, 1));
    const omega = Math.sqrt(k / m);
    const c = 2 * zeta * Math.sqrt(k * m);
    const wp = 2 * Math.PI * fp;
    const n = 4001;
    const dt = SDOF_SECONDS / (n - 1);
    const t = linspace(0, SDOF_SECONDS, n);
    const load = t.map((ti) => p0 * Math.sin(wp * ti));
    // in metres (SI), shown in mm
    const r = sdof(m, k, zeta, load, dt, u0 / 1000, v0 / 1000);
    const step = 2;
    const pick = (a, d) => roundArray(a.filter((_, i) => i % step === 0), d);
    const beta = wp / omega;
    const D = amplification(beta, zeta);
    return {
        lesson: "sdof",
        omega: round(omega, 3),
        f: round(omega / (2 * Math.PI), 3),
        c: round(c, 4),
        resp: {
            t: pick(t, 4),
            u: pick(r.u.map((v) => v * 1000), 3),
            p: pick(load, 4),
            pk: pick(load.map((v) => (1000 * v) / k), 3),
            pn: pick(load.map((v) => (p0 === 0 ? 0 : v / Math.abs(p0))), 3),
        },
        text:
            "ω = " + omega.toFixed(2) + " rad/s (f = " + (omega / (2 * Math.PI)).toFixed(3) + " Hz)   ·   c = " + c.toFixed(3) + " N·s/m   ·   p₀/k = " + ((1000 * p0) / k).toFixed(1) + " mm   ·   β = " + beta.toFixed(2) + "   ·   D = " + D.toFixed(2),
    };
}

// --- 1 DOF: free vibration without damping ---------------------------------------------------------------------
function lessonFree(p) {
    const m = Math.max(0.01, num(p.m, 0.25));
    const k = Math.max(0.1, num(p.k, 47));
    const u0 = num(p.u0, 20);
    const v0 = num(p.v0, 0);
    const omega = Math.sqrt(k / m);
    const T = (2 * Math.PI) / omega;
    const A = Math.sqrt(u0 * u0 + Math.pow(v0 / omega, 2));
    const psi = (Math.atan2(u0 * omega, v0) * 180) / Math.PI;
    const t = linspace(0, 4, 801);
    const u = t.map((ti) => freeResponse(omega, 0, u0, v0, ti));
    return {
        lesson: "free",
        omega: round(omega, 3),
        f: round(omega / (2 * Math.PI), 3),
        T: round(T, 3),
        A: round(A, 2),
        psi: round(psi, 1),
        resp: { t: roundArray(t, 4), u: roundArray(u, 3), env: roundArray(t.map(() => A), 3), envNeg: roundArray(t.map(() => -A), 3) },
        text: "ω = " + omega.toFixed(2) + " rad/s   ·   T = " + T.toFixed(3) + " s   ·   f = " + (omega / (2 * Math.PI)).toFixed(3) + " Hz   ·   A = " + A.toFixed(1) + " mm   ·   ψ = " + psi.toFixed(1) + "°",
    };
}

// --- 1 DOF: free vibration with damping ------------------------------------------------------------------------
function lessonDamped(p) {
    const f = Math.max(0.05, num(p.f, 2));
    const zeta = clamp(num(p.zeta, 0.05), 0, 3);
    const u0 = num(p.u0, 20);
    const v0 = num(p.v0, 0);
    const omega = 2 * Math.PI * f;
    // the same time window whatever the parameters (the charts keep their axis: 0–6 s)
    const t = linspace(0, DAMPED_SECONDS, 1201);
    const u = t.map((ti) => freeResponse(omega, zeta, u0, v0, ti));
    let out;
    out = { lesson: "damped", zeta: zeta, f: f, omega: round(omega, 3) };
    out.resp = { t: roundArray(t, 4), u: roundArray(u, 3) };
    if (zeta < 1) {
        const wd = omega * Math.sqrt(1 - zeta * zeta);
        const A = Math.sqrt(u0 * u0 + Math.pow((v0 + zeta * omega * u0) / wd, 2));
        out.resp.env = roundArray(t.map((ti) => A * Math.exp(-zeta * omega * ti)), 3);
        out.resp.envNeg = out.resp.env.map((v) => -v);
        out.fd = round(wd / (2 * Math.PI), 4);
        out.delta = round((2 * Math.PI * zeta) / Math.sqrt(1 - zeta * zeta), 4);
        out.text =
            "ξ = " + zeta.toFixed(3) + " < 1: under-damped   ·   ω_D = " + wd.toFixed(3) + " rad/s (f_D = " + out.fd.toFixed(3) + " Hz)   ·   δ = ln(uᵢ/uᵢ₊₁) = " + out.delta.toFixed(3);
    } else {
        out.resp.env = roundArray(t.map(() => 0), 3);
        out.resp.envNeg = out.resp.env;
        out.text = zeta <= 1 + 1e-9 ? "ξ = 1: critical damping — it returns to the equilibrium position without oscillating, as fast as possible" : "ξ = " + zeta.toFixed(2) + " > 1: over-damped — it returns without oscillating, more slowly";
    }
    // the three regimes from the same initial conditions
    out.cases = { t: out.resp.t };
    const caseZetas = [0.1, 1, 2];
    const names = ["under", "critical", "over"];
    for (let i = 0; i < 3; i++) out.cases[names[i]] = roundArray(t.map((ti) => freeResponse(omega, caseZetas[i], u0, v0, ti)), 3);
    return out;
}

// --- 1 DOF: harmonic load ----------------------------------------------------------------------------------------
function lessonHarmonic(p) {
    const f = Math.max(0.05, num(p.f, 2));
    const zeta = clamp(num(p.zeta, 0.05), 0.001, 1.5);
    const beta = clamp(num(p.beta, 0.8), 0, 4);
    const ust = num(p.ust, 10);
    const omega = 2 * Math.PI * f;
    const wp = beta * omega;
    // the amplification curves (several dampings) and the one of this zeta
    const betas = linspace(0, 3, 301);
    let daf;
    daf = { beta: roundArray(betas, 3) };
    const family = [0.02, 0.05, 0.1, 0.2, 0.5, 1];
    for (const z of family) daf["z" + String(z).replace(".", "_")] = roundArray(betas.map((b) => amplification(b, z)), 4);
    daf.current = roundArray(betas.map((b) => amplification(b, zeta)), 4);
    const D = amplification(beta, zeta);
    const phi = phaseDeg(beta, zeta);
    // the response from rest: transient + steady (Newmark, average acceleration, fine step)
    const tEnd = HARMONIC_SECONDS;
    const n = 6001;
    const dt = tEnd / (n - 1);
    const t = linspace(0, tEnd, n);
    const k = omega * omega;
    const c = 2 * zeta * omega;
    const load = t.map((ti) => ust * k * Math.sin(wp * ti));
    const r = sdof(1, k, zeta, load, dt, 0, 0);
    const steady = t.map((ti) => ust * D * Math.sin(wp * ti - (phi * Math.PI) / 180));
    const step = 2;
    const pick = (a) => roundArray(a.filter((_, i) => i % step === 0), 3);
    return {
        lesson: "harmonic",
        beta: beta,
        zeta: zeta,
        D: round(D, 3),
        phase: round(phi, 1),
        daf: daf,
        point: { beta: [round(beta, 3)], D: [round(Math.min(D, 60), 3)] },
        resp: { t: pick(t), u: pick(r.u), steady: pick(steady), static: pick(load.map((v) => v / k)), pn: pick(t.map((ti) => Math.sin(wp * ti))) },
        text:
            "β = ω_p/ω = " + beta.toFixed(2) + "   ·   D = " + D.toFixed(2) + "   ·   φ = " + phi.toFixed(1) + "°   ·   steady amplitude = " + (ust * D).toFixed(1) + " mm" + (Math.abs(beta - 1) < 0.05 ? "   ·   RESONANCE!" : ""),
    };
}

// --- 1 DOF: an arbitrary load (a pulse): Duhamel, computed step by step ------------------------------------------
// the response to a pulse, from rest, over a window of time
function pulseResponse(type, tdOverT, zeta, f, ust, samples, seconds) {
    const omega = 2 * Math.PI * f;
    const td = tdOverT / f;
    const n = samples;
    const dt = seconds / (n - 1);
    const k = omega * omega;
    const t = linspace(0, seconds, n);
    const load = t.map((ti) => pulse(type, ust * k, td, ti));
    const r = sdof(1, k, zeta, load, dt, 0, 0);
    let umax = 0;
    for (const v of r.u) if (Math.abs(v) > umax) umax = Math.abs(v);
    return { t: t, p: load.map((v) => v / k), u: r.u, umax: umax };
}

// The shock spectrum: the largest response of an oscillator (T = 1, static response 1) to a pulse of each duration.
// One calculation of go.fem: an oscillator for each ratio (a spring with a mass), with its pulse as a time function,
// and the envelope of its displacement.
function shockSpectrum(type, zeta, ratios) {
    const omega = 2 * Math.PI;
    const n = ratios.length;
    const nodes = [];
    const bars = [];
    const loads = [];
    const functions = {};
    const free = [];
    for (let i = 0; i < n; i++) {
        nodes.push([0, i], [1, i]);
        bars.push([2 * i, 2 * i + 1]);
        free.push(2 * i + 1);
        loads.push({ nodes: 2 * i + 1, fx: omega * omega, function: "p" + i });
        // the pulse: straight lines (the half sine, 48 of them)
        const points = type === 2 ? linspace(0, 1, 49) : type === 3 ? [0, 0.5, 1] : [0, 1];
        functions["p" + i] = { type: "table", t: points.map((x) => x * ratios[i]), v: points.map((x) => pulse(type, 1, 1, x)), after: 0 };
    }
    const seconds = Math.max(ratios[n - 1] + 3, 4);
    const r = fem.Solve(
        Object.assign({}, fem.Truss({ nodes: nodes, bars: bars }), {
            problem: "structural",
            materials: { spring: { E: omega * omega } },
            sections: { spring: { A: 1 } },
            supports: [
                { nodes: { x: 0 }, fix: "fixed" },
                { nodes: "all", fix: ["uy"] },
            ],
            masses: [{ nodes: free, m: 1 }],
            loads: loads,
            functions: functions,
            analysis: { type: "transient", dt: seconds / 1200, steps: 1200, damping: { rayleigh: { alpha: 2 * zeta * omega } } },
            output: { every: 1200, history: [{ nodes: free, fields: ["ux"] }] },
        }),
    );
    const h = r.history[0];
    return ratios.map((_, i) => Math.max(Math.abs(h.max[i]), Math.abs(h.min[i])));
}

function lessonDuhamel(p) {
    const type = clamp(Math.round(num(p.pulse, 1)), 1, 3);
    const tdOverT = clamp(num(p.td, 0.5), 0.02, 4);
    const zeta = clamp(num(p.zeta, 0.02), 0, 0.5);
    const f = Math.max(0.05, num(p.f, 2));
    const ust = num(p.ust, 10);
    const r = pulseResponse(type, tdOverT, zeta, f, ust, 4001, DUHAMEL_SECONDS);
    const step = 2;
    const pick = (a) => roundArray(a.filter((_, i) => i % step === 0), 3);
    // the shock spectrum of this pulse: the largest response over the static one, for each td/T
    const ratios = linspace(0.05, 3, 45);
    const spectrum = shockSpectrum(type, zeta, ratios);
    const names = ["", "rectangular", "half sine wave", "triangular"];
    const dlf = r.umax / Math.max(Math.abs(ust), 1e-9);
    return {
        lesson: "duhamel",
        pulse: type,
        dlf: round(dlf, 3),
        umax: round(r.umax, 2),
        resp: { t: pick(r.t), p: pick(r.p), u: pick(r.u) },
        spectrum: { x: roundArray(ratios, 3), y: roundArray(spectrum, 4), px: [round(tdOverT, 3)], py: [round(dlf, 4)] },
        text: "Pulse " + names[type] + ", t_d/T = " + tdOverT.toFixed(2) + "   ·   u_max = " + r.umax.toFixed(1) + " mm   ·   dynamic load factor = " + dlf.toFixed(2),
    };
}

// --- several DOF: the modes of the cantilever with the phone ---------------------------------------------------
function lessonModes(p) {
    const n = clamp(Math.round(num(p.n, 10)), 1, 20);
    const E = clamp(num(p.E, 69), 1, 400) * 1e9;
    const M = clamp(num(p.M, 190), 0, 2000) / 1000;
    const beam = beamModes({ E: E, M: M, n: n, count: 3 });
    const ref = beamModes({ E: E, M: M, n: 24, count: 3 });
    const shapes = { x: [] };
    const labels = [];
    for (let i = 0; i < 3; i++) {
        if (i < beam.modes.length) {
            const s = modeShape(beam, beam.modes[i], Math.max(2, Math.round(40 / n)));
            shapes.x = roundArray(s.x, 4);
            shapes["m" + (i + 1)] = roundArray(s.w, 4);
        } else {
            shapes["m" + (i + 1)] = shapes.x.map(() => null);
        }
    }
    const freqs = { mode: [1, 2, 3], fem: [], ref: [], error: [] };
    for (let i = 0; i < 3; i++) {
        const fRef = ref.modes[i].f;
        const fFem = i < beam.modes.length ? beam.modes[i].f : NaN;
        freqs.fem.push(isFinite(fFem) ? round(fFem, 3) : null);
        freqs.ref.push(round(fRef, 3));
        freqs.error.push(isFinite(fFem) ? round((100 * (fFem - fRef)) / fRef, 3) : null);
        labels.push("f" + (i + 1) + " = " + (isFinite(fFem) ? fFem.toFixed(2) + " Hz (" + ((100 * (fFem - fRef)) / fRef).toFixed(2) + " %)" : "—"));
    }
    return {
        lesson: "modes",
        n: n,
        shapes: shapes,
        freqs: freqs,
        f1: freqs.fem[0],
        text: n + " element" + (n > 1 ? "s" : "") + " (" + 2 * n + " DOF)   ·   " + labels.join("   ·   "),
    };
}

// --- Rayleigh damping ------------------------------------------------------------------------------------------
function lessonRayleigh(p) {
    const f1 = Math.max(0.05, num(p.f1, 2.1));
    const f2 = Math.max(f1 * 1.05, num(p.f2, 21));
    const z1 = clamp(num(p.z1, 1), 0, 50) / 100;
    const z2 = clamp(num(p.z2, 2), 0, 50) / 100;
    const w1 = 2 * Math.PI * f1;
    const w2 = 2 * Math.PI * f2;
    const r = rayleigh(w1, w2, z1, z2);
    const fs = linspace(Math.max(0.05, f1 * 0.2), f2 * 3, 300);
    const curve = { f: roundArray(fs, 3), total: [], mass: [], stiff: [] };
    for (const fi of fs) {
        const w = 2 * Math.PI * fi;
        curve.mass.push(round((100 * r.alpha) / (2 * w), 4));
        curve.stiff.push(round((100 * r.beta * w) / 2, 4));
        curve.total.push(round((100 * (r.alpha / (2 * w) + (r.beta * w) / 2)), 4));
    }
    // the modes of the bar: their damping with this C
    const beam = beamModes({ n: 10, count: 3 });
    const modes = { f: [], z: [] };
    for (const m of beam.modes) {
        modes.f.push(round(m.f, 3));
        modes.z.push(round(100 * (r.alpha / (2 * m.omega) + (r.beta * m.omega) / 2), 4));
    }
    return {
        lesson: "rayleigh",
        alpha: Number(r.alpha.toPrecision(4)),
        beta: Number(r.beta.toPrecision(4)),
        curve: curve,
        points: { f: [round(f1, 3), round(f2, 3)], z: [round(100 * z1, 3), round(100 * z2, 3)] },
        modes: modes,
        text: "α = " + r.alpha.toPrecision(3) + " s⁻¹   ·   β = " + r.beta.toPrecision(3) + " s   ·   modes of the bar: " + modes.f.map((f, i) => f.toFixed(1) + " Hz → ξ = " + modes.z[i].toFixed(2) + " %").join(",  "),
    };
}

// --- modal superposition: the tip of the bar hit (an impulse) ----------------------------------------------------
function lessonModal(p) {
    const count = clamp(Math.round(num(p.modes, 1)), 1, 3);
    const zeta = clamp(num(p.zeta, 1), 0, 20) / 100;
    const impulse = num(p.I, 0.05);
    const beam = beamModes({ n: 12, count: 5 });
    const tip = beam.modes[0].phi.length - 2;
    const tEnd = 2;
    const t = linspace(0, tEnd, 1601);
    // y_j(t) = phi_j(tip) I / w_dj e^(-zeta w_j t) sin(w_dj t); u_tip = sum phi_j(tip) y_j (mm)
    const contrib = beam.modes.map((m) => {
        const wd = m.omega * Math.sqrt(1 - zeta * zeta);
        const g = m.phi[tip];
        return t.map((ti) => 1000 * g * g * (impulse / wd) * Math.exp(-zeta * m.omega * ti) * Math.sin(wd * ti));
    });
    const sum = (k) => t.map((_, i) => contrib.slice(0, k).reduce((s, c) => s + c[i], 0));
    const step = 2;
    const pick = (a) => roundArray(a.filter((_, i) => i % step === 0), 4);
    const peak = (a) => a.reduce((s, v) => Math.max(s, Math.abs(v)), 0);
    const share = beam.modes.slice(0, 3).map((m) => peak(contrib[beam.modes.indexOf(m)]));
    const total = share.reduce((s, v) => s + v, 0) || 1;
    return {
        lesson: "modal",
        modes: count,
        resp: { t: pick(t), n: pick(sum(count)), all: pick(sum(beam.modes.length)), m1: pick(contrib[0]), m2: pick(contrib[1]), m3: pick(contrib[2]) },
        f: beam.modes.map((m) => round(m.f, 3)),
        text:
            "With " + count + " mode" + (count > 1 ? "s" : "") + "   ·   peaks at the tip: mode 1 " + share[0].toFixed(2) + " mm, mode 2 " + share[1].toFixed(2) + " mm, mode 3 " + share[2].toFixed(2) + " mm   ·   mode 1 gives " + ((100 * share[0]) / total).toFixed(0) + " %",
    };
}

// --- direct integration: Newmark against the exact solution ----------------------------------------------------
const NEWMARK_METHODS = {
    1: { name: "average acceleration (γ = 1/2, β = 1/4): unconditionally stable", gamma: 0.5, beta: 0.25, limit: Infinity },
    2: { name: "linear acceleration (γ = 1/2, β = 1/6): stable if Δt/T < 0.551", gamma: 0.5, beta: 1 / 6, limit: 0.551 },
    3: { name: "central differences (γ = 1/2, β = 0): explicit, stable if Δt/T < 1/π = 0.318", gamma: 0.5, beta: 0, limit: 1 / Math.PI },
};

function lessonNewmark(p) {
    const method = NEWMARK_METHODS[clamp(Math.round(num(p.method, 1)), 1, 3)];
    const ratio = clamp(num(p.dt, 0.1), 0.005, 1);
    const zeta = clamp(num(p.zeta, 0), 0, 50) / 100;
    const f = 1;
    const omega = 2 * Math.PI * f;
    const T = 1 / f;
    const dt = ratio * T;
    const tEnd = 6 * T;
    const n = Math.max(2, Math.floor(tEnd / dt) + 1);
    const load = zeros(n);
    const r = newmark(1, 2 * zeta * omega, omega * omega, load, dt, method.gamma, method.beta, 10, 0);
    const tN = linspace(0, (n - 1) * dt, n);
    const tE = linspace(0, tEnd, 1201);
    const exact = tE.map((ti) => freeResponse(omega, zeta, 10, 0, ti));
    const unstable = r.u.some((v) => !isFinite(v) || Math.abs(v) > 30);
    const uN = r.u.map((v) => (isFinite(v) ? clamp(v, -30, 30) : null));
    return {
        lesson: "newmark",
        unstable: unstable,
        exact: { t: roundArray(tE, 4), u: roundArray(exact, 4) },
        num: { t: roundArray(tN, 4), u: uN.map((v) => (v === null ? null : round(v, 4))) },
        text: "Δt/T = " + ratio.toFixed(3) + "   ·   " + method.name + (unstable ? "   ·   UNSTABLE!" : ratio >= 0.05 ? "   ·   stable, but with a period error" + (method.beta < 0.25 ? " and an amplitude error" : "") : "   ·   accurate"),
    };
}

// The experiment: the aluminium cantilever with a phone near its tip. The phone ("Mobile motion", dev2pdb_1) sends
// {timestamp, mobile_motion: [ax, ay, az, qx, qy, qz, qw]} 25–50 times a second: its accelerations (m/s², without
// gravity) and its orientation (a quaternion). The rotation of the bar where the phone is comes from the quaternion:
// α = acos(1 − 2(qx² + qy²)), the tilt of the phone (0 lying flat). ("Mobile accelerations", {mobile_accelerations:
// [ax, ay, az]}, still works, with the accelerations only.)
//   - every 2 s (a Batch node) the last seconds are analysed: α (or the acceleration that vibrates most), its
//     spectrum (the natural frequency: its peak), the damping (the decay of the peaks: logarithmic decrement) and
//     Young's modulus (the frequency of the beam model with the phone, f ∝ √E)
//   - each sample moves the 3D model (FEM, dtm2sim of the frame of the 3D model): femResultsModalValues
//     [[[α], [α], [α]]] (times the scale of the simulator, 1 by default); without the quaternion, u = -a / ω²
// The parameters of the bar come from the simulator of the analysis frame (kvStore "dyn_bar").

const BUFFER_SECONDS = 20;
const MIN_SECONDS = 4;
// below this (RMS, m/s²) the bar is taken as still
const MIN_RMS = 0.05;
// the same for the rotation (mrad)
const MIN_RMS_ROTATION = 0.3;

// the tilt of the phone (rad) from its quaternion [qx, qy, qz, qw]: α = sign(gy) acos(1 − 2(qx² + qy²)), with the sign
// of the rotation about the x axis of the phone (gy = 2(qy qz + qw qx)); null without one
function alphaOf(q) {
    if (!q || q.length < 4) return null;
    const qx = num(q[0], NaN);
    const qy = num(q[1], NaN);
    const qz = num(q[2], NaN);
    const qw = num(q[3], NaN);
    if (!isFinite(qx) || !isFinite(qy) || !isFinite(qz) || !isFinite(qw)) return null;
    const v3 = 1.0 - 2.0 * (qx * qx + qy * qy);
    const gy = 2.0 * (qy * qz + qw * qx);
    return Math.sign(gy) * Math.acos(clamp(v3, -1, 1));
}

// a message of the phone -> [ax, ay, az] and α (or null)
function motionOf(m) {
    if (Array.isArray(m.mobile_motion) && m.mobile_motion.length >= 3) {
        return { a: m.mobile_motion.slice(0, 3), alpha: alphaOf(m.mobile_motion.slice(3, 7)) };
    }
    if (Array.isArray(m.mobile_accelerations) && m.mobile_accelerations.length >= 3) return { a: m.mobile_accelerations, alpha: null };
    return null;
}

function barParams() {
    const saved = kvStore.GetObjectValue("dyn_bar") || {};
    return {
        L: clamp(num(saved.L, BAR.L), 0.2, 1.0),
        M: clamp(num(saved.M, BAR.M * 1000), 0, 2000) / 1000,
        Enom: clamp(num(saved.Enom, 69), 1, 400),
        amplify: clamp(num(saved.amplify, 1), 0.1, 20),
    };
}

// the bar model with the phone at L - 6.8 cm: its first frequency for E nominal, and how f scales with E
function barModel(bar) {
    const beam = beamModes({ E: bar.Enom * 1e9, L: bar.L, M: bar.M, a: Math.max(0, bar.L - BAR.phoneFromTip), n: 16, count: 3 });
    const s = modeShape(beam, beam.modes[0], 8);
    // the deflection of mode 1 at the phone over that of the tip (the phone measures there)
    const a = Math.max(0, bar.L - BAR.phoneFromTip);
    let atPhone = 1;
    for (let i = 1; i < s.x.length; i++) {
        if (s.x[i] >= a) {
            const r = (a - s.x[i - 1]) / Math.max(s.x[i] - s.x[i - 1], 1e-9);
            atPhone = s.w[i - 1] + r * (s.w[i] - s.w[i - 1]);
            break;
        }
    }
    // and its slope there (per metre of the tip): the rotation the phone sees for each metre of the tip
    let slope = 1.5 / Math.max(bar.L, 0.1);
    for (let i = 1; i < s.x.length; i++) {
        if (s.x[i] >= a) {
            slope = (s.w[i] - s.w[i - 1]) / Math.max(s.x[i] - s.x[i - 1], 1e-9);
            break;
        }
    }
    return { f: beam.modes.map((m) => m.f), phoneOverTip: Math.max(0.05, atPhone), slopeAtPhone: Math.max(0.05, Math.abs(slope)), shape: s };
}

function timeOf(sample) {
    const t = Date.parse(sample.timestamp);
    return isFinite(t) ? t / 1000 : NaN;
}

// the samples kept: the last BUFFER_SECONDS (kvStore "dyn_samples": [[t, ax, ay, az, α], ...]; α in mrad, only
// with the quaternion)
function addSamples(batch) {
    let kept = [];
    for (const s of kvStore.GetArrayValue("dyn_samples") || []) kept.push(s.slice());
    for (const m of batch) {
        const motion = motionOf(m);
        const t = timeOf(m);
        if (!motion || !isFinite(t)) continue;
        const a = motion.a;
        const sample = [t, num(a[0], 0), num(a[1], 0), num(a[2], 0)];
        if (motion.alpha !== null) sample.push(round(1000 * motion.alpha, 4));
        kept.push(sample);
    }
    kept.sort((x, y) => x[0] - y[0]);
    if (kept.length) {
        const last = kept[kept.length - 1][0];
        kept = kept.filter((s) => s[0] >= last - BUFFER_SECONDS);
    }
    kvStore.SetValue("dyn_samples", kept);
    return kept;
}

// uniform samples (linear interpolation) at the median sampling rate, of the column that vibrates most among cols
function uniformSignal(samples, cols) {
    const n = samples.length;
    const dts = [];
    for (let i = 1; i < n; i++) dts.push(samples[i][0] - samples[i - 1][0]);
    dts.sort((x, y) => x - y);
    const dt = Math.max(dts[Math.floor(dts.length / 2)] || 0.02, 0.005);
    let best = cols[0];
    let bestVar = -1;
    for (const k of cols) {
        let mean = 0;
        for (const s of samples) mean += s[k];
        mean /= n;
        let v = 0;
        for (const s of samples) v += (s[k] - mean) * (s[k] - mean);
        if (v > bestVar) {
            bestVar = v;
            best = k;
        }
    }
    const t0 = samples[0][0];
    const t1 = samples[n - 1][0];
    const count = Math.floor((t1 - t0) / dt) + 1;
    const x = new Array(count);
    let j = 0;
    for (let i = 0; i < count; i++) {
        const t = t0 + i * dt;
        while (j < n - 2 && samples[j + 1][0] < t) j++;
        const a = samples[j];
        const b = samples[j + 1] || a;
        const r = b[0] > a[0] ? clamp((t - a[0]) / (b[0] - a[0]), 0, 1) : 0;
        x[i] = a[best] + r * (b[best] - a[best]);
    }
    // without its mean and its linear trend
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < count; i++) {
        sx += i;
        sy += x[i];
        sxx += i * i;
        sxy += i * x[i];
    }
    const slope = (count * sxy - sx * sy) / Math.max(count * sxx - sx * sx, 1e-9);
    const icpt = (sy - slope * sx) / count;
    for (let i = 0; i < count; i++) x[i] -= icpt + slope * i;
    return { x: x, dt: dt, fs: 1 / dt, col: best, axis: ["", "x", "y", "z", "α"][best], offset: icpt + slope * (count - 1), t0: t0, t1: t1 };
}

// the amplitude spectrum (Hann window) from fMin to fMax every df (about), with the FFT of go.dsp, and its peak (refined
// by a parabola through the three points around it)
function spectrum(x, dt, fMin, fMax, df) {
    const n = x.length;
    const nfft = Math.max(n, Math.round(1 / (dt * df)));
    const r = dsp.WelchPSD(x, dsp.GetWelchConfig(1 / dt, n, 0, nfft, true, 0, 0, 0, 0, 0));
    const freq = r[0];
    const psd = r[1];
    df = r[2];
    // from the PSD of a window to amplitudes: the sums of the Hann window and of its squares
    const w1 = (n - 1) / 2;
    const w2 = (3 * (n - 1)) / 8;
    const fs = [];
    const amp = [];
    for (let i = Math.ceil(fMin / df - 1e-9); i * df <= fMax + 1e-9 && i < psd.length; i++) {
        fs.push(freq[i]);
        amp.push(Math.sqrt((2 * psd[i] * w2) / dt) / w1);
    }
    let k = 0;
    for (let i = 1; i < amp.length; i++) if (amp[i] > amp[k]) k = i;
    let peak = fs[k];
    if (k > 0 && k < amp.length - 1) {
        const a = amp[k - 1];
        const b = amp[k];
        const c = amp[k + 1];
        const d = a - 2 * b + c;
        if (d < 0) peak += (0.5 * df * (a - c)) / d;
    }
    return { f: fs, a: amp, peak: peak, peakAmp: amp[k] };
}

// the logarithmic decrement: the positive peaks of the free decay (after the largest one, above 5 % of it), and the
// straight line of ln(peak) against time: ln u = ln A - ζ ω t
function decay(x, dt, f) {
    const minGap = Math.max(1, Math.floor((0.6 / f) / dt));
    const peaks = [];
    for (let i = 1; i < x.length - 1; i++) {
        if (x[i] > 0 && x[i] >= x[i - 1] && x[i] > x[i + 1]) {
            if (peaks.length && i - peaks[peaks.length - 1].i < minGap) {
                if (x[i] > peaks[peaks.length - 1].v) peaks[peaks.length - 1] = { i: i, v: x[i] };
            } else peaks.push({ i: i, v: x[i] });
        }
    }
    if (peaks.length < 4) return null;
    let top = 0;
    for (let i = 1; i < peaks.length; i++) if (peaks[i].v > peaks[top].v) top = i;
    const used = [];
    for (let i = top; i < peaks.length; i++) {
        if (peaks[i].v < 0.05 * peaks[top].v) break;
        // the time of the peak between samples (a parabola through the three around it)
        const a = x[peaks[i].i - 1];
        const b = x[peaks[i].i];
        const c = x[peaks[i].i + 1];
        const d = a - 2 * b + c;
        const shift = d < 0 ? clamp((0.5 * (a - c)) / d, -0.5, 0.5) : 0;
        used.push({ i: peaks[i].i + shift, v: b - 0.25 * (a - c) * shift });
    }
    if (used.length < 4) return null;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (const p of used) {
        const t = p.i * dt;
        const y = Math.log(p.v);
        sx += t;
        sy += y;
        sxx += t * t;
        sxy += t * y;
    }
    const n = used.length;
    const slope = (n * sxy - sx * sy) / Math.max(n * sxx - sx * sx, 1e-12);
    const icpt = (sy - slope * sx) / n;
    const sigma = -slope;
    const zeta = sigma / Math.sqrt(Math.pow(2 * Math.PI * f, 2) + sigma * sigma);
    // the damped period: from the first to the last peak used
    const fd = (used.length - 1) / ((used[used.length - 1].i - used[0].i) * dt);
    return {
        fd: fd,
        zeta: zeta,
        delta: sigma / f,
        peaks: { t: used.map((p) => round(p.i * dt, 3)), a: used.map((p) => round(p.v, 4)) },
        fit: { t: used.map((p) => round(p.i * dt, 3)), a: used.map((p) => round(Math.exp(icpt + slope * p.i * dt), 4)) },
    };
}

function analyse(batch) {
    const samples = addSamples(batch);
    const bar = barParams();
    const model = barModel(bar);
    let out;
    out = { experiment: true, model: { f1: round(model.f[0], 3), f2: round(model.f[1], 3), f3: round(model.f[2], 3) }, bar: bar };
    if (samples.length < 10 || samples[samples.length - 1][0] - samples[0][0] < MIN_SECONDS) {
        out.status = "Waiting for data from the phone (Mobile motion): at least " + MIN_SECONDS + " s";
        return { out: out, result: null };
    }
    // the rotation when the phone sends its quaternion (all the samples kept), else the accelerations
    const rotation = samples.every((s) => s.length >= 5);
    const sig = uniformSignal(samples, rotation ? [4] : [1, 2, 3]);
    const unit = rotation ? "mrad" : "m/s²";
    const what = rotation ? "rotation α of the phone" : "acceleration along the axis " + sig.axis;
    out.kind = rotation ? "rotation" : "acceleration";
    out.unit = unit;
    let rms = 0;
    for (const v of sig.x) rms += v * v;
    rms = Math.sqrt(rms / sig.x.length);
    const fMax = Math.min(12, 0.45 * sig.fs);
    const spec = spectrum(sig.x, sig.dt, 0.5, fMax, 0.02);
    // the signal shown: the last 12 s
    const show = Math.min(sig.x.length, Math.round(12 / sig.dt));
    const first = sig.x.length - show;
    out.signal = { t: [], a: [] };
    for (let i = first; i < sig.x.length; i += sig.fs > 30 ? 2 : 1) {
        out.signal.t.push(round((i - first) * sig.dt, 3));
        out.signal.a.push(round(sig.x[i], 4));
    }
    out.spectrum = { f: roundArray(spec.f, 3), a: roundArray(spec.a, 5) };
    out.axis = sig.axis;
    out.fs = round(sig.fs, 1);
    out.rms = round(rms, 4);
    // what the 3D model needs to follow each sample: the column, its rest value and how it becomes the tip
    let motion;
    motion = { kind: out.kind, col: sig.col, axis: sig.axis, offset: sig.offset, phoneOverTip: model.phoneOverTip, slopeAtPhone: model.slopeAtPhone, amplify: bar.amplify };
    const lastMotion = kvStore.GetObjectValue("dyn_motion") || {};
    if (rms < (rotation ? MIN_RMS_ROTATION : MIN_RMS)) {
        out.status = "The bar is still (RMS " + rms.toFixed(3) + " " + unit + "): give it a sharp blow at the tip";
        // the rest value, for the 3D model (and the frequency measured before)
        kvStore.SetValue("dyn_motion", Object.assign({}, motion, { omega: num(lastMotion.omega, 2 * Math.PI * model.f[0]) }));
        return { out: out, result: null };
    }
    // the frequency: the peak of the spectrum, or better, when the bar decays freely, the period of its peaks (the
    // natural frequency: f = f_D / sqrt(1 - zeta^2))
    let d = decay(sig.x.slice(first), sig.dt, spec.peak);
    if (d && Math.abs(d.fd - spec.peak) > 0.1 * spec.peak) d = null;
    const f = d ? d.fd / Math.sqrt(1 - Math.min(d.zeta * d.zeta, 0.5)) : spec.peak;
    const E = bar.Enom * Math.pow(f / model.f[0], 2);
    out.f = round(f, 3);
    out.E = round(E, 2);
    out.errorVsModel = round((100 * (f - model.f[0])) / model.f[0], 2);
    if (d) {
        out.zeta = round(100 * d.zeta, 3);
        out.delta = round(d.delta, 4);
        out.peaks = d.peaks;
        out.fit = d.fit;
    }
    out.status =
        "f = " + f.toFixed(3) + " Hz (model with E = " + bar.Enom + " GPa: " + model.f[0].toFixed(3) + " Hz)   ·   E ≈ " + E.toFixed(1) + " GPa" + (d ? "   ·   ξ ≈ " + (100 * d.zeta).toFixed(2) + " %   ·   δ = " + d.delta.toFixed(3) : "") + "   ·   " + what + ", " + sig.fs.toFixed(0) + " Hz";
    // the frequency, the column and its rest value for the 3D model
    motion.omega = 2 * Math.PI * f;
    kvStore.SetValue("dyn_motion", motion);
    // the peak measured and the one of the model, on the spectrum
    out.marks = { f: [round(model.f[0], 3), round(f, 3)], a: [round(spec.peakAmp, 5), round(spec.peakAmp, 5)] };
    let result;
    result = { frequency: round(f, 3), young_modulus: round(E, 2) };
    if (d) {
        result.damping_ratio = round(100 * d.zeta, 3);
        result.log_decrement = round(d.delta, 4);
    }
    return { out: out, result: result };
}

// one sample -> the 3D model: femResultsModalValues [[[α], [α], [α]]], the tilt of the phone (0 lying flat: the bar
// horizontal), times the scale of the simulator (1 by default). Without the quaternion: the tip u = -a / ω² / (phone/
// tip) as a fraction of the stored FEM result (its Disp_Z is -2.17766855 at the tip).
const FEM_TIP = 2.17766855;

function femFromSample(m) {
    const sample = motionOf(m);
    if (!sample) return null;
    const bar = kvStore.GetObjectValue("dyn_bar") || {};
    const amplify = clamp(num(bar.amplify, 1), 0.1, 20);
    let value;
    if (sample.alpha !== null) {
        value = sample.alpha * amplify;
    } else {
        const motion = kvStore.GetObjectValue("dyn_motion") || {};
        const omega = num(motion.omega, 2 * Math.PI * 2.1);
        const k = { x: 0, y: 1, z: 2 }[motion.axis || "z"];
        const u = -(num(sample.a[k], 0) - num(motion.offset, 0)) / (omega * omega);
        value = (u / num(motion.phoneOverTip, 0.93) / FEM_TIP) * amplify;
    }
    if (!isFinite(value)) return null;
    value = round(value, 6);
    return { femResultsModalValues: [[[value], [value], [value]]] };
}

const FRAMES = {
    "bxnE05MmpnpfdWgZ": "sdof",
    "tG8vNv1oqiM7SyoM": "free",
    "pMmjInttsbd7e4KR": "damped",
    "iObSpu8d4xyu3Lao": "harmonic",
    "JrVG8htxcp5yNYit": "duhamel",
    "SCyMHanbD8ADx6Wo": "modes",
    "q07SSvZW5skYYYNC": "rayleigh",
    "zJOYqxsb2p50yQAW": "modal",
    "LNgRNKkfYzgXKACg": "newmark",
    "tIWmUygZJCR7GlyL": "experiment"
};

// The simulators of the frames (sim2dtm): each frame its lesson; the experiment's simulator keeps the parameters of
// the bar (kvStore "dyn_bar") and answers with the model's frequencies and the last analysis.
function compute(msg) {
    usePlatform();
    const p = msg.payload || {};
    const lesson = FRAMES[scopeFrame(p)];
    let out;
    if (lesson === "sdof") out = lessonSdof(p);
    else if (lesson === "free") out = lessonFree(p);
    else if (lesson === "damped") out = lessonDamped(p);
    else if (lesson === "harmonic") out = lessonHarmonic(p);
    else if (lesson === "duhamel") out = lessonDuhamel(p);
    else if (lesson === "modes") out = lessonModes(p);
    else if (lesson === "rayleigh") out = lessonRayleigh(p);
    else if (lesson === "modal") out = lessonModal(p);
    else if (lesson === "newmark") out = lessonNewmark(p);
    else if (lesson === "experiment") {
        kvStore.SetValue("dyn_bar", { L: num(p.L, BAR.L), M: num(p.M, BAR.M * 1000), Enom: num(p.Enom, 69), amplify: num(p.amplify, 1) });
        const bar = barParams();
        const model = barModel(bar);
        const last = kvStore.GetObjectValue("dyn_last") || {};
        out = Object.assign({}, last, {
            bar: bar,
            model: { f1: round(model.f[0], 3), f2: round(model.f[1], 3), f3: round(model.f[2], 3) },
        });
        if (isFinite(Number(last.f))) {
            // the last measurement against the new model
            out.E = round(bar.Enom * Math.pow(last.f / model.f[0], 2), 2);
            out.errorVsModel = round((100 * (last.f - model.f[0])) / model.f[0], 2);
            if (last.marks) out.marks = { f: [round(model.f[0], 3), last.f], a: last.marks.a };
            out.status = "f = " + Number(last.f).toFixed(3) + " Hz (model with E = " + bar.Enom + " GPa: " + model.f[0].toFixed(3) + " Hz)   ·   E ≈ " + out.E.toFixed(1) + " GPa" + (isFinite(Number(last.zeta)) ? "   ·   ξ ≈ " + Number(last.zeta).toFixed(2) + " %" : "");
        } else {
            out.status = "Model: f₁ = " + model.f[0].toFixed(3) + " Hz with E = " + bar.Enom + " GPa and the phone of " + Math.round(bar.M * 1000) + " g. Now measure with the phone.";
        }
    } else return null;
    msg.payload = out;
    return msg;
}

// The output is always a new message: the input message is shared with the other nodes wired to the
// same output, so it must not be changed (they would see this node's payload).
function process(msg) {
    return compute({ topic: msg.topic, payload: msg.payload });
}
