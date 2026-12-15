// The content of a set of FEM results and how its values are calculated (docs/formato_resultados_fem.md): the same rules
// as pipelines and the fem_results MCP server (fem_go_lib results/content.go), with their test cases.
//
// A state is a whole field with a coefficient: a load case, a vibration mode, a position of a load. A history is the
// coefficients of some states along an axis. A sequence is whole fields, one for each step. A spectrum is the largest
// response of some modes, which has no sign. A combination is factors of all of them, by their names.
import { around, checkGiven, FemFamily, FemGiven, FemParameter, FemPlace, locate, pointOf, within } from "./femParameters";

export interface FemState {
    // from 1: its columns are "<result>__<id>"
    id: number;
    name: string;
    label?: string;
    kind?: string;
    frequency?: number;
    // a state of reference: its factor can only be 1
    fixed?: boolean;
}

export interface FemHistory {
    name: string;
    label?: string;
    axis: string;
    // it does not go along the time, but with this variable
    parameter?: string;
    units?: string;
    states: number[];
    firstRow: number;
    frames: number;
    interpolate?: boolean;
    duration?: number;
    loop?: boolean;
}

export interface FemSequence {
    name: string;
    label?: string;
    axis: string;
    units?: string;
    // steps, from 0, both included
    first: number;
    last: number;
    interpolate?: boolean;
    superposable?: boolean;
    duration?: number;
    loop?: boolean;
    // with the axis "parameters": the variables that change together, and the one that the animation goes along
    families?: FemFamily[];
    play?: string;
}

export interface FemCombination {
    name: string;
    label?: string;
    factors: Record<string, number>;
    // the instant shown at first, from 0 (none: the last)
    frame?: number;
}

// A response spectrum: the largest response when only that of each state is known. In each direction it is
// E = √(Σᵢ Σⱼ ρᵢⱼ·pᵢ·pⱼ·φᵢ·φⱼ), with p the peaks and φ the fields of the states. It has no sign: a combination with it goes
// from its linear part − E to its linear part + E.
export interface FemSpectrum {
    name: string;
    label?: string;
    states: number[];
    // of ρ: CQC (of the frequencies and the damping), SRSS (the identity) or matrix
    rule: string;
    damping?: number;
    matrix?: number[][];
    // SRSS (by default) or 30%
    directionRule?: string;
    directions: { name: string; factor: number; peaks: number[] }[];
}

export interface FemDerived {
    rule: string;
    // xx, yy, zz, xy, yz, xz of a tensor (xx, yy, xy in a plane), or x, y, z of a vector: those that are missing are 0
    of: Record<string, string>;
}

export interface FemContent {
    parameters?: FemParameter[];
    states: FemState[];
    histories: FemHistory[];
    sequences: FemSequence[];
    spectra?: FemSpectrum[];
    combinations: FemCombination[];
    defaultCombination?: string;
}

// a history or a sequence that acts in a combination
export type FemTimed = { name: string; factor: number } & ({ history: FemHistory; sequence?: undefined } | { sequence: FemSequence; history?: undefined });

// What is added up to give the values of an instant: the coefficient of each state, by its id, and of each step
export interface FemMix {
    states: Map<number, number>;
    steps: Map<number, number>;
    // a response spectrum, on one of its sides
    spectrum?: FemQuadratic;
    // the values are the extremes of each component, of an envelope, which do not happen at once
    extremes?: true;
    // where they come from, when something moves with the variables
    place?: FemPlace;
}

// E = factor · √(φᵀ·W·φ) with the fields φ of the states: one W for each direction that is not added up in the first one
export interface FemQuadratic {
    name: string;
    states: number[];
    weights: number[][][];
    // not negative
    factor: number;
    // 1: the largest values, the linear part + E; -1: the smallest, − E
    side: 1 | -1;
}

// An instant: a place among the frames of what moves (from 0; between two, a fraction), or a value of its axis
export type FemAt = { frame: number } | { value: number };

// what the index of the set does not have: the values of the axis of what moves, and the coefficients of a history in one
// of its instants, by the id of the state
export interface FemAxisData {
    axisValues: (t: FemTimed) => ArrayLike<number>;
    historyFrame: (h: FemHistory, frame: number) => Iterable<readonly [number, number]>;
    // the values of the variables in each step of a sequence, in the order of the parameters
    points?: (s: FemSequence) => number[][];
}

const AXES: Record<string, boolean> = { time: true, loadFactor: true, parameter: true, frequency: false, case: false, envelope: false, parameters: true };
const interpolates = (axis: string, given: boolean | undefined): boolean => (given !== undefined && axis !== "case" && axis !== "envelope" ? given : AXES[axis] === true);

const spec = (t: FemTimed): FemHistory | FemSequence => t.history ?? t.sequence!;
export const framesOf = (t: FemTimed): number => (t.history ? t.history.frames : t.sequence!.last - t.sequence!.first + 1);

interface Actions {
    states: Map<number, number>;
    // along the time, or another axis
    timed: FemTimed[];
    // what moves with the variables: each one has its own, and no clock
    parametric: FemTimed[];
    spectrum?: { of: FemSpectrum; factor: number };
}

// the correlation of two modes of the same damping, by their frequencies (Der Kiureghian, 1981)
const cqc = (fi: number, fj: number, damping: number): number => {
    const r = fj / fi;
    const k = 4 * damping * damping * r;
    return (2 * k * (1 + r) * Math.sqrt(r)) / ((1 - r * r) ** 2 + k * (1 + r) ** 2);
};

// a spectrum with a factor, whose sign is the side
const quadraticOf = (content: FemContent, s: FemSpectrum, factor: number): FemQuadratic => {
    const frequency = s.states.map((id) => content.states.find((x) => x.id === id)?.frequency ?? 0);
    const rho = (i: number, j: number) => (s.rule === "matrix" ? s.matrix![i][j] : i === j ? 1 : s.rule === "CQC" ? cqc(frequency[i], frequency[j], s.damping ?? 0) : 0);
    const weights: number[][][] = [];
    s.directions.forEach((d, k) => {
        if (k === 0 || s.directionRule === "30%") weights.push(s.states.map(() => s.states.map(() => 0)));
        const w = weights[weights.length - 1];
        for (let i = 0; i < w.length; i++) for (let j = 0; j < w.length; j++) w[i][j] += d.factor ** 2 * rho(i, j) * d.peaks[i] * d.peaks[j];
    });
    return { name: s.name, states: s.states, weights, factor: Math.abs(factor), side: factor < 0 ? -1 : 1 };
};

// the same combination on one side of its spectrum
export const onSide = (mix: FemMix, side: 1 | -1): FemMix => (mix.spectrum ? { ...mix, spectrum: { ...mix.spectrum, side } } : mix);

// sorts out the factors of a combination, and refuses what cannot be added up
const actionsOf = (content: FemContent, factors: Record<string, number>): Actions => {
    const left = new Map(Object.entries(factors));
    for (const [name, f] of left) if (!Number.isFinite(f)) throw new Error(`the factor of "${name}" is not a number`);
    const take = (name: string): number => {
        const f = left.get(name) ?? 0;
        left.delete(name);
        return f;
    };
    const states = new Map<number, number>();
    const timed: FemTimed[] = [];
    const parametric: FemTimed[] = [];
    for (const s of content.states) {
        const given = left.has(s.name);
        const f = take(s.name);
        if (!given || f === 0) continue;
        if (s.fixed && f !== 1) throw new Error(`the state "${s.name}" is one of reference: its factor can only be 1`);
        states.set(s.id, f);
    }
    for (const history of content.histories) {
        const factor = take(history.name);
        if (factor) (history.parameter ? parametric : timed).push({ name: history.name, factor, history });
    }
    for (const sequence of content.sequences) {
        const factor = take(sequence.name);
        if (factor) (sequence.axis === "parameters" ? parametric : timed).push({ name: sequence.name, factor, sequence });
    }
    let spectrum: Actions["spectrum"];
    for (const of of content.spectra ?? []) {
        const factor = take(of.name);
        if (!factor) continue;
        if (spectrum) throw new Error(`"${spectrum.of.name}" and "${of.name}" do not go together: a combination has one spectrum`);
        spectrum = { of, factor };
    }
    if (left.size > 0) throw new Error(`there is no state, history, sequence or spectrum ${[...left.keys()].sort().map((n) => `"${n}"`).join(", ")}`);
    for (const t of [...timed, ...parametric]) {
        if (t.sequence && !t.sequence.superposable && (t.factor !== 1 || timed.length + parametric.length + states.size > 1 || spectrum)) {
            throw new Error(`the sequence "${t.name}" is of a nonlinear analysis: it goes alone and with factor 1`);
        }
    }
    for (const t of timed) {
        // two of them share the clock; the load factors may go back, and are no clock
        if (timed.length > 1 && (spec(t).axis !== "time" || spec(timed[0]).axis !== "time")) {
            throw new Error(`"${timed[0].name}" and "${t.name}" do not go together: both must be along the time`);
        }
    }
    return { states, timed, parametric, spectrum };
};

// A combination by its name: that of a state, a history or a sequence is it alone, with factor 1
export const combinationOf = (content: FemContent, name: string): FemCombination => {
    const found = content.combinations.find((b) => b.name === name);
    if (found) return found;
    const known = [...content.states, ...content.histories, ...content.sequences, ...(content.spectra ?? [])].some((x) => x.name === name);
    if (!known) throw new Error(`there is no combination "${name}"`);
    return { name, factors: { [name]: 1 } };
};

// the histories and the sequences of a combination, without those that move with the variables (parametricOf): none of
// both, and its values do not change
export const timedOf = (content: FemContent, factors: Record<string, number>): FemTimed[] => actionsOf(content, factors).timed;

export const parametricOf = (content: FemContent, factors: Record<string, number>): FemTimed[] => actionsOf(content, factors).parametric;

// The coefficients of a combination in an instant. Without one: the first shown, which is the last unless it says another.
// given are the values of the variables: those left out have the one by default
export const mixOf = (content: FemContent, combination: FemCombination, at: FemAt | undefined, data: FemAxisData, given: FemGiven = {}): FemMix => {
    const { states, timed, parametric, spectrum } = actionsOf(content, combination.factors);
    checkGiven(content, given);
    const mix: FemMix = { states: new Map(states), steps: new Map() };
    if (spectrum) mix.spectrum = quadraticOf(content, spectrum.of, spectrum.factor);
    if (timed.some((t) => spec(t).axis === "envelope")) mix.extremes = true;
    const add = (map: Map<number, number>, key: number, f: number) => map.set(key, (map.get(key) ?? 0) + f);
    if (timed.length > 1 && at && "frame" in at) throw new Error(`the combination "${combination.name}" has several histories: give the time`);
    const place: FemPlace = { values: {}, notices: [] };
    if (parametric.length > 0) mix.place = place;
    for (const t of [...timed, ...parametric]) {
        const last = framesOf(t) - 1;
        const { axis, interpolate } = spec(t);
        let [lo, hi, w] = [last, last, 0];
        if (t.sequence && axis === "parameters") {
            const found = pointMix(content, t.sequence, combination.frame, data.points?.(t.sequence) ?? [], given);
            for (const [step, weight] of found.steps) add(mix.steps, step, weight * t.factor);
            Object.assign(place, { family: found.place.family, kind: found.place.kind, values: { ...place.values, ...found.place.values }, notices: [...place.notices, ...found.place.notices] });
            continue;
        }
        if (t.history?.parameter) {
            const name = t.history.parameter;
            const values = data.axisValues(t);
            const v = within(content, name, pointOf(content, given)[(content.parameters ?? []).findIndex((p) => p.name === name)], values, place);
            place.values[name] = v;
            [lo, hi, w] = around(values, v);
        } else if (!at) {
            if (combination.frame !== undefined && timed.length === 1) lo = hi = Math.min(Math.max(combination.frame, 0), last);
        } else if ("value" in at) {
            if (axis === "case" || axis === "envelope") throw new Error(`"${t.name}" has no axis: give one of its cases`);
            [lo, hi, w] = around(data.axisValues(t), at.value);
        } else {
            const f = Math.min(Math.max(at.frame, 0), last);
            lo = Math.floor(f);
            hi = Math.min(lo + 1, last);
            w = f - lo;
        }
        if (w > 0 && !interpolates(axis, interpolate)) {
            if (w >= 0.5) lo = hi;
            w = 0;
        }
        for (const [frame, weight] of [[lo, 1 - w], [hi, w]]) {
            if (weight === 0) continue;
            if (t.sequence) add(mix.steps, t.sequence.first + frame, weight * t.factor);
            else for (const [id, q] of data.historyFrame(t.history, frame)) add(mix.states, id, weight * t.factor * q);
        }
    }
    for (const map of [mix.states, mix.steps]) for (const [k, f] of map) if (f === 0) map.delete(k);
    return mix;
};

// The steps of a sequence for some values of the variables. Without them: the step that the combination says or that of
// the values by default, and if it has none, the first one
const pointMix = (content: FemContent, s: FemSequence, frame: number | undefined, points: number[][], given: FemGiven): ReturnType<typeof locate> => {
    if (points.length === 0) throw new Error("the results do not give the values of the parameters of their steps");
    const step = (k: number): ReturnType<typeof locate> => ({
        steps: new Map([[s.first + k, 1]]),
        place: { kind: "calculated", notices: [], values: Object.fromEntries((content.parameters ?? []).map((p, i) => [p.name, points[k][i]])) },
    });
    if (Object.keys(given).length > 0) return locate(content, s, points, given);
    if (frame !== undefined) return step(Math.min(Math.max(frame, 0), points.length - 1));
    try {
        return locate(content, s, points, given);
    } catch {
        return step(0);
    }
};

// the same coefficients
export const sameMix = (a: FemMix | null | undefined, b: FemMix | null | undefined): boolean => {
    if (a === b) return true;
    if (!a || !b) return false;
    const same = (x: Map<number, number>, y: Map<number, number>) => x.size === y.size && [...x].every(([k, f]) => y.get(k) === f);
    const { spectrum: p } = a;
    const { spectrum: q } = b;
    return same(a.states, b.states) && same(a.steps, b.steps) && p?.name === q?.name && p?.factor === q?.factor && p?.side === q?.side;
};

// ---------------------------------------------------------------------------------------------------------
// The values

const TENSOR = ["xx", "yy", "zz", "xy", "yz", "xz"];
const PLANE = ["xx", "yy", "xy"];
const RULES: Record<string, string[]> = { vonMises: TENSOR, principalMax: TENSOR, principalMid: TENSOR, principalMin: TENSOR, magnitude: ["x", "y", "z"], planeMax: PLANE, planeMin: PLANE };

// how a result is combined
export interface FemResult {
    name: string;
    derived?: FemDerived;
    // given in the states, though its values do not add up (a von Mises)
    nonlinear?: boolean;
}

// the results whose values are needed to give that of a result: itself, or its components
export const componentsOf = (r: FemResult): string[] =>
    r.derived ? [...new Set((RULES[r.derived.rule] ?? []).map((c) => r.derived!.of[c]).filter(Boolean))] : [r.name];

// the values of a result in a state or a step; null when it has none there, which is 0
export interface FemValues {
    state: (result: string, id: number) => ArrayLike<number> | null;
    step: (result: string, step: number) => ArrayLike<number> | null;
}

// why the values of a nonlinear result cannot be given for a mix (null: they can)
const refused = (name: string, mix: FemMix): string | null => {
    // between two steps of an animation every result is mixed, which is close enough
    const several = !!mix.spectrum || mix.states.size > 1 || (mix.states.size === 1 && mix.steps.size > 0) || (mix.steps.size > 1 && [...mix.steps.values()].some((f) => f < 0));
    return several ? `the values of ${name} do not add up: it can only be shown for one state or step alone` : null;
};
export const refusedResult = (r: FemResult, mix: FemMix): string | null => {
    if (r.derived && (mix.spectrum || mix.extremes)) {
        return `${r.name} is not given with a spectrum or an envelope: it would need its components at the same instant, and their extremes happen at different ones`;
    }
    return r.nonlinear && !r.derived ? refused(r.name, mix) : null;
};

// adds a spectrum to the linear part of the values of a result
const addSpectrum = (q: FemQuadratic, out: Float32Array, name: string, values: FemValues) => {
    const fields = q.states.map((id) => values.state(name, id));
    const directions = q.weights.map((w) => {
        const sum = new Float64Array(out.length);
        fields.forEach((a, i) => {
            for (let j = 0; j <= i; j++) {
                const b = fields[j];
                if (!a || !b || Math.abs(w[i][j]) <= 1e-12 * Math.sqrt(Math.abs(w[i][i] * w[j][j]))) continue;
                const f = i === j ? w[i][j] : 2 * w[i][j];
                for (let row = 0; row < sum.length; row++) sum[row] += row < a.length && row < b.length ? f * a[row] * b[row] : NaN;
            }
        });
        return sum.map((x) => Math.sqrt(Math.max(0, x)));
    });
    for (let row = 0; row < out.length; row++) {
        let total = 0;
        for (const e of directions) total += e[row];
        // each direction whole, and the others at 30 %: the largest
        let e = 0;
        for (const one of directions) e = Math.max(e, one[row] + 0.3 * (total - one[row]));
        out[row] += q.side * q.factor * e;
    }
};

const linear = (name: string, nonlinear: boolean, mix: FemMix, n: number, values: FemValues): Float32Array => {
    const why = nonlinear ? refused(name, mix) : null;
    if (why) throw new Error(why);
    const out = new Float32Array(n);
    const add = (v: ArrayLike<number> | null, factor: number) => {
        if (!v) return;
        const f = nonlinear ? Math.abs(factor) : factor;
        for (let i = 0; i < n; i++) out[i] += i < v.length ? f * v[i] : NaN;
    };
    for (const [id, f] of mix.states) add(values.state(name, id), f);
    for (const [step, f] of mix.steps) add(values.step(name, step), f);
    if (mix.spectrum) addSpectrum(mix.spectrum, out, name, values);
    return out;
};

// a derived value from its components, in the order of RULES
const ruleValue = (rule: string, v: number[]): number => {
    if (rule === "magnitude") return Math.hypot(v[0], v[1], v[2]);
    // the principal values in the plane (N1, N2 of a shell)
    if (rule === "planeMax" || rule === "planeMin") return (v[0] + v[1]) / 2 + (rule === "planeMax" ? 1 : -1) * Math.hypot((v[0] - v[1]) / 2, v[2]);
    const [xx, yy, zz, xy, yz, xz] = v;
    const shear = xy * xy + yz * yz + xz * xz;
    if (rule === "vonMises") return Math.sqrt(0.5 * ((xx - yy) ** 2 + (yy - zz) ** 2 + (zz - xx) ** 2) + 3 * shear);
    // the eigenvalues of the symmetric tensor
    const mean = (xx + yy + zz) / 3;
    const [a, b, c] = [xx - mean, yy - mean, zz - mean];
    const p = Math.sqrt((a * a + b * b + c * c + 2 * shear) / 6);
    if (p === 0 || Number.isNaN(p)) return mean + p;
    const det = a * (b * c - yz * yz) - xy * (xy * c - yz * xz) + xz * (xy * yz - b * xz);
    const angle = Math.acos(Math.min(1, Math.max(-1, det / (2 * p * p * p)))) / 3 + (rule === "principalMin" ? (2 * Math.PI) / 3 : rule === "principalMid" ? (-2 * Math.PI) / 3 : 0);
    return mean + 2 * p * Math.cos(angle);
};

// The values of a derived result from those of its components (none: 0); null: there is no such rule
export const derivedValues = ({ rule, of }: FemDerived, n: number, component: (name: string) => ArrayLike<number> | null): Float32Array | null => {
    const names = RULES[rule];
    if (!names) return null;
    const components = names.map((c) => (of[c] ? component(of[c]) : null));
    const out = new Float32Array(n);
    const v = [0, 0, 0, 0, 0, 0];
    for (let row = 0; row < n; row++) {
        for (let i = 0; i < components.length; i++) v[i] = components[i]?.[row] ?? 0;
        out[row] = ruleValue(rule, v);
    }
    return out;
};

// The n values of a result for a mix, in the order of the rows; a row without a value is NaN. It throws when they
// cannot be given
export const evaluate = (r: FemResult, mix: FemMix, n: number, values: FemValues): Float32Array => {
    const why = refusedResult(r, mix);
    if (why) throw new Error(why);
    if (!r.derived) return linear(r.name, r.nonlinear === true, mix, n, values);
    const out = derivedValues(r.derived, n, (name) => linear(name, false, mix, n, values));
    if (!out) throw new Error(`${r.name}: there is no rule "${r.derived.rule}"`);
    return out;
};

// ---------------------------------------------------------------------------------------------------------
// What the pipeline writes in its messages (dtm2sim)

// The coefficients of the states in femResultsModalValues: by name ({"G": 1.35}; the others are 0) or in their order
// ([1.35, 1.5]). By name there may be a response spectrum too, and an envelope by itself: with a positive factor the
// largest values, with a negative one the smallest. null: it has the older form, [mesh][result][state], or is not for these states (another model)
export const mixOfMessage = (content: FemContent, values: unknown): FemMix | null => {
    if (!values || typeof values !== "object") return null;
    const states = new Map<number, number>();
    if (Array.isArray(values)) {
        if (values.length !== content.states.length || !values.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
        content.states.forEach((s, i) => values[i] && states.set(s.id, values[i]));
        return { states, steps: new Map() };
    }
    const ids = new Map(content.states.map((s) => [s.name, s.id]));
    const entries = Object.entries(values);
    let spectrum: FemQuadratic | undefined;
    for (const [name, f] of entries) {
        if (typeof f !== "number" || !Number.isFinite(f)) return null;
        const id = ids.get(name);
        if (id !== undefined) {
            if (f) states.set(id, f);
            continue;
        }
        const envelope = content.sequences.find((s) => s.name === name && s.axis === "envelope");
        if (envelope && entries.length === 1 && Math.abs(f) === 1) return { states, steps: new Map([[f > 0 ? envelope.last : envelope.first, 1]]), extremes: true };
        const of = content.spectra?.find((s) => s.name === name);
        if (!of || (spectrum && f)) return null;
        if (f) spectrum = quadraticOf(content, of, f);
    }
    return { states, steps: new Map(), ...(spectrum ? { spectrum } : {}) };
};

// The history of a message (femResultsHistory), which the viewer plays
export interface FemMessageHistory {
    name: string;
    units: string;
    axis: string;
    // the ids of its states
    states: number[];
    values: number[];
    coefficients: number[][];
    // the constant coefficients that go with it, by the id of the state
    base: Map<number, number>;
    // and a response spectrum, on one of its sides
    spectrum?: FemQuadratic;
    duration?: number;
    loop: boolean;
}

export const historyOfMessage = (content: FemContent, message: any): FemMessageHistory | null => {
    const { name = "history", axis = "time", units = "", states, values, coefficients, base = {}, duration, loop } = message ?? {};
    if (!Array.isArray(states) || !Array.isArray(values) || !Array.isArray(coefficients)) return null;
    const ids = new Map(content.states.map((s) => [s.name, s.id]));
    const own = states.map((s) => ids.get(s));
    const constant = mixOfMessage(content, base);
    if (!constant || constant.steps.size > 0 || Array.isArray(base) || own.length === 0 || own.some((id) => id === undefined) || new Set(own).size !== own.length) return null;
    // the axis goes forwards: the bar looks for the instants in it
    if (values.length === 0 || !values.every((v, i) => Number.isFinite(v) && (i === 0 || v >= values[i - 1]))) return null;
    if (coefficients.length !== values.length) return null;
    if (!coefficients.every((c) => Array.isArray(c) && c.length === own.length && c.every((q) => Number.isFinite(q)))) return null;
    return {
        name: String(name),
        axis: String(axis),
        units: String(units),
        states: own as number[],
        values,
        coefficients,
        base: constant.states,
        ...(constant.spectrum ? { spectrum: constant.spectrum } : {}),
        ...(Number.isFinite(duration) && duration > 0 ? { duration } : {}),
        loop: loop === true,
    };
};

// its coefficients at a value of the axis
export const mixOfHistory = (h: FemMessageHistory, value: number): FemMix => {
    const [lo, hi, w] = around(h.values, value);
    const states = new Map(h.base);
    h.states.forEach((id, j) => {
        const q = h.coefficients[lo][j] + w * (h.coefficients[hi][j] - h.coefficients[lo][j]);
        states.set(id, (states.get(id) ?? 0) + q);
    });
    for (const [id, f] of states) if (f === 0) states.delete(id);
    return { states, steps: new Map(), ...(h.spectrum ? { spectrum: h.spectrum } : {}) };
};
