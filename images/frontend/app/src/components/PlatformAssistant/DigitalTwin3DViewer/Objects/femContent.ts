// The content of a set of FEM results and how its values are calculated (docs/formato_resultados_fem.md): the same rules
// as pipelines and the fem_results MCP server (fem_content.go), with their test cases.
//
// A state is a whole field with a coefficient: a load case, a vibration mode, a position of a load. A history is the
// coefficients of some states along an axis. A sequence is whole fields, one for each step. A combination is factors of
// all of them, by their names.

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
}

export interface FemCombination {
    name: string;
    label?: string;
    factors: Record<string, number>;
    // the instant shown at first, from 0 (none: the last)
    frame?: number;
}

export interface FemDerived {
    rule: string;
    // xx, yy, zz, xy, yz, xz of a tensor, or x, y, z of a vector: those that are missing are 0
    of: Record<string, string>;
}

export interface FemContent {
    states: FemState[];
    histories: FemHistory[];
    sequences: FemSequence[];
    spectra?: { name: string }[];
    combinations: FemCombination[];
    defaultCombination?: string;
}

// a history or a sequence that acts in a combination
export type FemTimed = { name: string; factor: number } & ({ history: FemHistory; sequence?: undefined } | { sequence: FemSequence; history?: undefined });

// What is added up to give the values of an instant: the coefficient of each state, by its id, and of each step
export interface FemMix {
    states: Map<number, number>;
    steps: Map<number, number>;
}

// An instant: a place among the frames of what moves (from 0; between two, a fraction), or a value of its axis
export type FemAt = { frame: number } | { value: number };

// what the index of the set does not have: the values of the axis of what moves, and the coefficients of a history in one
// of its instants, by the id of the state
export interface FemAxisData {
    axisValues: (t: FemTimed) => ArrayLike<number>;
    historyFrame: (h: FemHistory, frame: number) => Iterable<readonly [number, number]>;
}

const AXES: Record<string, boolean> = { time: true, loadFactor: true, parameter: true, frequency: false, case: false, envelope: false };
const interpolates = (axis: string, given: boolean | undefined): boolean => (given !== undefined && axis !== "case" && axis !== "envelope" ? given : AXES[axis] === true);

const spec = (t: FemTimed): FemHistory | FemSequence => t.history ?? t.sequence!;
export const framesOf = (t: FemTimed): number => (t.history ? t.history.frames : t.sequence!.last - t.sequence!.first + 1);

interface Actions {
    states: Map<number, number>;
    timed: FemTimed[];
}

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
    for (const s of content.states) {
        const given = left.has(s.name);
        const f = take(s.name);
        if (!given || f === 0) continue;
        if (s.fixed && f !== 1) throw new Error(`the state "${s.name}" is one of reference: its factor can only be 1`);
        states.set(s.id, f);
    }
    for (const history of content.histories) {
        const factor = take(history.name);
        if (factor) timed.push({ name: history.name, factor, history });
    }
    for (const sequence of content.sequences) {
        const factor = take(sequence.name);
        if (factor) timed.push({ name: sequence.name, factor, sequence });
    }
    for (const s of content.spectra ?? []) if (take(s.name)) throw new Error(`"${s.name}": response spectra are not calculated yet`);
    if (left.size > 0) throw new Error(`there is no state, history or sequence ${[...left.keys()].sort().map((n) => `"${n}"`).join(", ")}`);
    for (const t of timed) {
        if (t.sequence && !t.sequence.superposable && (t.factor !== 1 || timed.length + states.size > 1)) {
            throw new Error(`the sequence "${t.name}" is of a nonlinear analysis: it goes alone and with factor 1`);
        }
        // two of them share the clock; the load factors may go back, and are no clock
        if (timed.length > 1 && (spec(t).axis !== "time" || spec(timed[0]).axis !== "time")) {
            throw new Error(`"${timed[0].name}" and "${t.name}" do not go together: both must be along the time`);
        }
    }
    return { states, timed };
};

// A combination by its name: that of a state, a history or a sequence is it alone, with factor 1
export const combinationOf = (content: FemContent, name: string): FemCombination => {
    const found = content.combinations.find((b) => b.name === name);
    if (found) return found;
    const known = [...content.states, ...content.histories, ...content.sequences, ...(content.spectra ?? [])].some((x) => x.name === name);
    if (!known) throw new Error(`there is no combination "${name}"`);
    return { name, factors: { [name]: 1 } };
};

// the histories and the sequences of a combination: none, and its values do not change
export const timedOf = (content: FemContent, factors: Record<string, number>): FemTimed[] => actionsOf(content, factors).timed;

// The two values around t, and how far it is from the first to the second. Those that go back (the load factor of a
// snap-through) give the first place where t is passed
const around = (values: ArrayLike<number>, t: number): [number, number, number] => {
    const last = values.length - 1;
    if (last < 1 || !(t > values[0])) return [0, 0, 0];
    let hi = 1;
    while (hi <= last && values[hi] < t) hi++;
    if (hi > last) return [last, last, 0];
    const span = values[hi] - values[hi - 1];
    return [hi - 1, hi, span > 0 ? (t - values[hi - 1]) / span : 0];
};

// The coefficients of a combination in an instant. Without one: the first shown, which is the last unless it says another
export const mixOf = (content: FemContent, combination: FemCombination, at: FemAt | undefined, data: FemAxisData): FemMix => {
    const { states, timed } = actionsOf(content, combination.factors);
    const mix: FemMix = { states: new Map(states), steps: new Map() };
    const add = (map: Map<number, number>, key: number, f: number) => map.set(key, (map.get(key) ?? 0) + f);
    if (timed.length > 1 && at && "frame" in at) throw new Error(`the combination "${combination.name}" has several histories: give the time`);
    for (const t of timed) {
        const last = framesOf(t) - 1;
        const { axis, interpolate } = spec(t);
        let [lo, hi, w] = [last, last, 0];
        if (!at) {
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

// the same coefficients
export const sameMix = (a: FemMix | null | undefined, b: FemMix | null | undefined): boolean => {
    if (a === b) return true;
    if (!a || !b) return false;
    const same = (x: Map<number, number>, y: Map<number, number>) => x.size === y.size && [...x].every(([k, f]) => y.get(k) === f);
    return same(a.states, b.states) && same(a.steps, b.steps);
};

// ---------------------------------------------------------------------------------------------------------
// The values

const TENSOR = ["xx", "yy", "zz", "xy", "yz", "xz"];
const RULES: Record<string, string[]> = { vonMises: TENSOR, principalMax: TENSOR, principalMin: TENSOR, magnitude: ["x", "y", "z"] };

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
    const several = mix.states.size > 1 || (mix.states.size === 1 && mix.steps.size > 0) || (mix.steps.size > 1 && [...mix.steps.values()].some((f) => f < 0));
    return several ? `the values of ${name} do not add up: it can only be shown for one state or step alone` : null;
};
export const refusedResult = (r: FemResult, mix: FemMix): string | null => (r.nonlinear && !r.derived ? refused(r.name, mix) : null);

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
    return out;
};

// a derived value from its components, in the order of RULES
const ruleValue = (rule: string, v: number[]): number => {
    if (rule === "magnitude") return Math.hypot(v[0], v[1], v[2]);
    const [xx, yy, zz, xy, yz, xz] = v;
    const shear = xy * xy + yz * yz + xz * xz;
    if (rule === "vonMises") return Math.sqrt(0.5 * ((xx - yy) ** 2 + (yy - zz) ** 2 + (zz - xx) ** 2) + 3 * shear);
    // the eigenvalues of the symmetric tensor
    const mean = (xx + yy + zz) / 3;
    const [a, b, c] = [xx - mean, yy - mean, zz - mean];
    const p = Math.sqrt((a * a + b * b + c * c + 2 * shear) / 6);
    if (p === 0 || Number.isNaN(p)) return mean + p;
    const det = a * (b * c - yz * yz) - xy * (xy * c - yz * xz) + xz * (xy * yz - b * xz);
    const angle = Math.acos(Math.min(1, Math.max(-1, det / (2 * p * p * p)))) / 3 + (rule === "principalMin" ? (2 * Math.PI) / 3 : 0);
    return mean + 2 * p * Math.cos(angle);
};

// The n values of a result for a mix, in the order of the rows; a row without a value is NaN. It throws when they
// cannot be given
export const evaluate = (r: FemResult, mix: FemMix, n: number, values: FemValues): Float32Array => {
    if (!r.derived) return linear(r.name, r.nonlinear === true, mix, n, values);
    const { rule, of } = r.derived;
    const names = RULES[rule];
    if (!names) throw new Error(`${r.name}: there is no rule "${rule}"`);
    const components = names.map((c) => (of[c] ? linear(of[c], false, mix, n, values) : null));
    const out = new Float32Array(n);
    const v = [0, 0, 0, 0, 0, 0];
    for (let row = 0; row < n; row++) {
        components.forEach((c, i) => (v[i] = c ? c[row] : 0));
        out[row] = ruleValue(rule, v);
    }
    return out;
};

// ---------------------------------------------------------------------------------------------------------
// What the pipeline writes in its messages (dtm2sim)

// The coefficients of the states in femResultsModalValues: by name ({"G": 1.35}; the others are 0) or in their order
// ([1.35, 1.5]). null: it has the older form, [mesh][result][state], or is not for these states (another model)
export const mixOfMessage = (content: FemContent, values: unknown): FemMix | null => {
    if (!values || typeof values !== "object") return null;
    const states = new Map<number, number>();
    if (Array.isArray(values)) {
        if (values.length !== content.states.length || !values.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
        content.states.forEach((s, i) => values[i] && states.set(s.id, values[i]));
        return { states, steps: new Map() };
    }
    const ids = new Map(content.states.map((s) => [s.name, s.id]));
    for (const [name, f] of Object.entries(values)) {
        const id = ids.get(name);
        if (id === undefined || typeof f !== "number" || !Number.isFinite(f)) return null;
        if (f) states.set(id, f);
    }
    return { states, steps: new Map() };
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
    duration?: number;
    loop: boolean;
}

export const historyOfMessage = (content: FemContent, message: any): FemMessageHistory | null => {
    const { name = "history", axis = "time", units = "", states, values, coefficients, base = {}, duration, loop } = message ?? {};
    if (!Array.isArray(states) || !Array.isArray(values) || !Array.isArray(coefficients)) return null;
    const ids = new Map(content.states.map((s) => [s.name, s.id]));
    const own = states.map((s) => ids.get(s));
    const constant = mixOfMessage(content, base);
    if (!constant || Array.isArray(base) || own.length === 0 || own.some((id) => id === undefined) || new Set(own).size !== own.length) return null;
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
    return { states, steps: new Map() };
};
