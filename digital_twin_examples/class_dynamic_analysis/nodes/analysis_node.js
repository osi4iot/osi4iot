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

const ANALYSIS_SCOPE = "dynamics:tIWmUygZJCR7GlyL";

// Every 2 s (Batch): the last seconds of the phone analysed -> [the analysis frame (dtm2sim, its scope), the results
// (dev2pdb_2: the displays of the 3D model, stored)]
function compute(msg) {
    usePlatform();
    const batch = (msg.payload && msg.payload.batch) || [];
    const r = analyse(batch);
    r.out["$slide"] = ANALYSIS_SCOPE;
    kvStore.SetValue("dyn_last", r.out);
    const results = r.result ? { payload: Object.assign({ timestamp: new Date().toISOString() }, r.result) } : null;
    return [{ payload: r.out }, results];
}

// The output is always a new message: the input message is shared with the other nodes wired to the
// same output, so it must not be changed (they would see this node's payload).
function process(msg) {
    return compute({ topic: msg.topic, payload: msg.payload });
}
