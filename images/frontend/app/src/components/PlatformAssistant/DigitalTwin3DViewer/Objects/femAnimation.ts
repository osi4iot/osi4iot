// An animation of FEM results (pipelines fem/viewer_animation.go, metadata.animation): frames of coefficients of the
// modes of the file, at their times, that the viewer plays by itself. Between two frames they are mixed linearly.

export interface FemAnimation {
    // "mode": a vibration mode over one period; "transient": the response along the analysis
    kind: string;
    times: number[];
    frames: number[][];
    // seconds of a playback at speed 1
    duration: number;
    loop: boolean;
    mode?: number;
    frequency?: number;
}

// The animation of some FEM results, if they have a valid one
export const femAnimationOf = (data: any): FemAnimation | null => {
    const a = data?.metadata?.animation;
    if (!a || !Array.isArray(a.times) || !Array.isArray(a.frames)) return null;
    const n = a.frames[0]?.length;
    if (a.times.length < 2 || a.frames.length !== a.times.length || !n) return null;
    if (!a.frames.every((f: unknown) => Array.isArray(f) && f.length === n && f.every(Number.isFinite))) return null;
    if (!a.times.every(Number.isFinite)) return null;
    return {
        kind: a.kind === "mode" ? "mode" : "transient",
        times: a.times,
        frames: a.frames,
        duration: Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 8,
        loop: a.loop !== false,
        mode: a.mode,
        frequency: a.frequency,
    };
};

// The coefficients at a time of the analysis, mixing the two frames around it
export const femAnimationFrame = (a: FemAnimation, time: number): number[] => {
    const { times, frames } = a;
    const last = times.length - 1;
    if (!(time > times[0])) return frames[0];
    if (time >= times[last]) return frames[last];
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (times[mid] <= time) lo = mid;
        else hi = mid;
    }
    const span = times[hi] - times[lo];
    const w = span > 0 ? (time - times[lo]) / span : 0;
    return frames[lo].map((x, k) => x + w * (frames[hi][k] - x));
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
    if (a.kind === "mode") {
        const period = a.times[a.times.length - 1] - a.times[0];
        const phase = period > 0 ? Math.round((360 * (time - a.times[0])) / period) : 0;
        const freq = a.frequency ? ` · ${a.frequency.toPrecision(3)} Hz` : "";
        return `Mode ${a.mode ?? ""}${freq} · ${phase}°`;
    }
    // long analyses (a thermal transient of hours) in minutes or hours
    const end = Math.abs(a.times[a.times.length - 1]);
    const [unit, size] = end >= 7200 ? ["h", 3600] : end >= 600 ? ["min", 60] : ["s", 1];
    const top = end / size;
    const digits = top >= 100 ? 0 : top >= 10 ? 1 : top >= 1 ? 2 : 3;
    return `t = ${(time / size).toFixed(digits)} ${unit}`;
};
