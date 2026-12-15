// An animation of FEM results (pipelines fem/viewer_animation.go, metadata.animation): frames of coefficients of the
// modes of the file, at their times, that the viewer plays by itself. Between two frames they are mixed linearly.

export interface FemAnimation {
    // "mode": a vibration mode over one period; "transient": the response along the analysis; "path": the steps of a
    // static path (geometry nonlinear, plasticity), whose times are their order along it; "scale": results of a single
    // state, from 0 to their size (made here: femScaleAnimation)
    kind: string;
    times: number[];
    frames: number[][];
    // seconds of a playback at speed 1
    duration: number;
    loop: boolean;
    mode?: number;
    frequency?: number;
    // of a buckling mode: its critical load factor
    factor?: number;
    // of a path: the load factor of each frame
    loads?: number[];
    // of the cases ("cases"): the name of each one
    labels?: string[];
    // of the axis ("s" when it does not say)
    units?: string;
    // the instant shown before playing (none: the last)
    rest?: number;
    // of a variable ("parameter"): where the values come from at one of them, and the variables that it may go along
    detailAt?: (time: number) => string;
    variable?: string;
    variables?: { name: string; label: string }[];
    // it starts as soon as it comes (a history that the pipeline sends)
    autoplay?: boolean;
}

// The animation of some FEM results, if they have a valid one
export const femAnimationOf = (data: any): FemAnimation | null => {
    const a = data?.metadata?.animation;
    if (!a || !Array.isArray(a.times) || !Array.isArray(a.frames)) return null;
    const n = a.frames[0]?.length;
    if (a.times.length < 2 || a.frames.length !== a.times.length || !n) return null;
    if (!a.frames.every((f: unknown) => Array.isArray(f) && f.length === n && f.every(Number.isFinite))) return null;
    if (!a.times.every(Number.isFinite)) return null;
    const path = a.kind === "path" && Array.isArray(a.loads) && a.loads.length === a.times.length && a.loads.every(Number.isFinite);
    return {
        kind: a.kind === "mode" ? "mode" : path ? "path" : "transient",
        times: a.times,
        frames: a.frames,
        duration: Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 8,
        loop: a.loop !== false,
        mode: a.mode,
        frequency: a.frequency,
        ...(Number.isFinite(a.factor) ? { factor: a.factor } : {}),
        ...(path ? { loads: a.loads } : {}),
    };
};

// The animation of results without steps (a static state, a mode, a response at an instant): scaled from 0 to 1. Its
// frames are the factor (scaledModalValues applies it).
export const femScaleAnimation = (data: any): FemAnimation | null => {
    const fields = data?.metadata?.resultFields;
    if (!Array.isArray(fields) || fields.length === 0 || !Array.isArray(data?.meshResults)) return null;
    return { kind: "scale", times: [0, 1], frames: [[0], [1]], duration: 3, loop: true };
};

type ModalValues = Record<string, number[]>;

// The coefficients of the modes of each field of a mesh, scaled: those it was shown with (base: of the messages, if
// they are of this model), or those of the file
export const scaledModalValues = (data: any, meshIndex: number, base: ModalValues | undefined, factor: number): ModalValues => {
    const out: ModalValues = {};
    for (const [field, values] of Object.entries<any>(data?.meshResults?.[meshIndex]?.resultFields ?? {})) {
        const shown = base?.[field];
        const coefs: number[] = Array.isArray(shown) && shown.length === values.numberOfModes ? shown : values.defaultModalValues ?? [];
        out[field] = coefs.map((c) => c * factor);
    }
    return out;
};

// The two frames around a time, and how far it is from the first to the second
const around = (times: number[], time: number): { lo: number; hi: number; w: number } => {
    const last = times.length - 1;
    if (!(time > times[0])) return { lo: 0, hi: 0, w: 0 };
    if (time >= times[last]) return { lo: last, hi: last, w: 0 };
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (times[mid] <= time) lo = mid;
        else hi = mid;
    }
    const span = times[hi] - times[lo];
    return { lo, hi, w: span > 0 ? (time - times[lo]) / span : 0 };
};

// The coefficients at a time of the analysis, mixing the two frames around it
export const femAnimationFrame = (a: FemAnimation, time: number): number[] => {
    const { lo, hi, w } = around(a.times, time);
    const { frames } = a;
    if (frames.length === 0) return []; // (its coefficients are given by the time: femPlay.ts)
    if (lo === hi) return frames[lo];
    return frames[lo].map((x, k) => x + w * (frames[hi][k] - x));
};

// The instant shown before playing: the last one (what the file shows; in a mode, its largest)
export const femAnimationRest = (a: FemAnimation): number => {
    if (a.rest !== undefined) return a.rest;
    const end = a.times[a.times.length - 1];
    return a.kind === "mode" ? a.times[0] + (end - a.times[0]) / 4 : end;
};

// The time of the analysis after some seconds of playback at a speed: in a loop it starts again, if not it stops at
// the end (ended)
export const femAnimationAdvance = (
    a: FemAnimation,
    time: number,
    seconds: number,
    speed: number,
    loop: boolean,
): { time: number; ended: boolean } => {
    const start = a.times[0];
    const span = a.times[a.times.length - 1] - start;
    if (!(span > 0)) return { time: start, ended: true };
    const next = time + (seconds * speed * span) / a.duration;
    if (next < start + span) return { time: next, ended: false };
    if (loop) return { time: start + ((next - start) % span), ended: false };
    return { time: start + span, ended: true };
};

// The instant, as the bar shows it
export const femAnimationLabel = (a: FemAnimation, time: number): string => {
    if (a.kind === "cases") return a.labels?.[Math.round(time)] || `Case ${Math.round(time) + 1}`;
    if (a.kind === "history" || a.kind === "parameter") return `${time.toPrecision(4)} ${a.units ?? ""}`.trim();
    if (a.kind === "scale") return `Result × ${time.toFixed(2)}`;
    if (a.kind === "mode" && a.factor !== undefined) return `Buckling mode ${a.mode ?? ""} · factor ${a.factor.toPrecision(4)}`;
    if (a.kind === "mode") {
        const period = a.times[a.times.length - 1] - a.times[0];
        const phase = period > 0 ? Math.round((360 * (time - a.times[0])) / period) : 0;
        const freq = a.frequency ? ` · ${a.frequency.toPrecision(3)} Hz` : "";
        // without a mode: the response of a harmonic analysis at a frequency
        return `${a.mode ? `Mode ${a.mode}` : "Vibration"}${freq} · ${phase}°`;
    }
    if (a.kind === "path" && a.loads) {
        // the load factor, between two steps mixed as their fields are
        const { lo, hi, w } = around(a.times, time);
        const load = a.loads[lo] + w * (a.loads[hi] - a.loads[lo]);
        return `Load × ${load.toFixed(3)} · ${w < 0.5 ? lo + 1 : hi + 1}/${a.times.length}`;
    }
    // long analyses (a thermal transient of hours) in minutes or hours
    const end = Math.abs(a.times[a.times.length - 1]);
    const [unit, size] = end >= 7200 ? ["h", 3600] : end >= 600 ? ["min", 60] : ["s", 1];
    const top = end / size;
    const digits = top >= 100 ? 0 : top >= 10 ? 1 : top >= 1 ? 2 : 3;
    return `t = ${(time / size).toFixed(digits)} ${unit}`;
};
