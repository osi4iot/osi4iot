// The variables that some FEM results depend on (docs/formato_resultados_fem.md, section 14): the same rules as
// pipelines and the fem_results MCP server (fem_go_lib results/parameters.go), with their test cases.
//
// In a nonlinear problem nothing adds up: each step of a sequence with the axis "parameters" is the whole result of a
// point, a value of every variable. A family is the variables that change together, the actions that may be concomitant;
// the others keep a fixed value. Between the points of a family the results are interpolated. In a linear problem a
// history with a parameter gives the coefficients of the states along it: the positions of a moving load.
import type { FemContent, FemSequence } from "./femContent";

export interface FemParameter {
    name: string;
    label?: string;
    units?: string;
    // its value when nobody says it
    default?: number;
    // the difference with a fixed value that does not count: the noise of a sensor
    tolerance?: number;
}

// The variables that change together: every crossing of the values of grid, or some points
export interface FemFamily {
    name: string;
    label?: string;
    grid?: Record<string, number[]>;
    points?: Record<string, number>[];
    fixed?: Record<string, number>;
    interpolate?: boolean;
    order?: string[];
}

export type FemGiven = Record<string, number>;

// Where the values of a mix come from, when they depend on some variables
export interface FemPlace {
    values: FemGiven;
    family?: string;
    // none when only histories move with them
    kind?: "calculated" | "interpolated" | "nearest";
    notices: string[];
}

// The two values around t, and how far it is from the first to the second. Those that go back (the load factor of a
// snap-through) give the first place where t is passed
export const around = (values: ArrayLike<number>, t: number): [number, number, number] => {
    const last = values.length - 1;
    if (last < 1 || !(t > values[0])) return [0, 0, 0];
    let hi = 1;
    while (hi <= last && values[hi] < t) hi++;
    if (hi > last) return [last, last, 0];
    const span = values[hi] - values[hi - 1];
    return [hi - 1, hi, span > 0 ? (t - values[hi - 1]) / span : 0];
};

// (but for the rounding)
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
const samePoint = (a: ArrayLike<number>, b: ArrayLike<number>) => {
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
};
const short = (v: number) => String(Number(v.toPrecision(6)));

const parametersOf = (c: FemContent): FemParameter[] => c.parameters ?? [];

// those of a family, in the order of the parameters
const variablesOf = (c: FemContent, f: FemFamily): number[] =>
    parametersOf(c).flatMap((p, i) => ((f.grid && p.name in f.grid) || f.points?.some((point) => p.name in point) ? [i] : []));

// the values of some variables in the order of the parameters; the others, those of the family or by default
export const pointOf = (c: FemContent, given: FemGiven, f?: FemFamily): number[] => parametersOf(c).map((p) => given[p.name] ?? f?.fixed?.[p.name] ?? p.default ?? 0);

export const parameterText = (c: FemContent, name: string, v: number): string => {
    const units = parametersOf(c).find((p) => p.name === name)?.units ?? "";
    return `${name} = ${short(v)} ${units}`.trim();
};
const pointText = (c: FemContent, point: number[]): string => point.map((v, i) => parameterText(c, parametersOf(c)[i].name, v)).join(", ");

// the values of the variables of a family along each of them; null when its points have no order
const gridOf = (c: FemContent, f: FemFamily, variables: number[]): number[][] | null => {
    const names = variables.map((i) => parametersOf(c)[i].name);
    if (f.grid) return names.map((name) => f.grid![name]);
    if (names.length !== 1) return null;
    return [[...new Set((f.points ?? []).map((p) => p[names[0]]))].sort((a, b) => a - b)];
};

// throws when the values of some variables are not valid
export const checkGiven = (c: FemContent, given: FemGiven) => {
    const names = parametersOf(c).map((p) => p.name);
    for (const [name, v] of Object.entries(given)) {
        if (!names.includes(name)) throw new Error(names.length ? `there is no parameter "${name}": they are ${names.join(", ")}` : `these results have no parameters ("${name}")`);
        if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`the value of "${name}" is not a number`);
    }
};

// puts a value inside of what was calculated, and says it
export const within = (c: FemContent, name: string, v: number, values: ArrayLike<number>, place: FemPlace): number => {
    const [low, high] = [values[0], values[values.length - 1]];
    const to = Math.min(Math.max(v, low), high);
    if (!same(to, v) && Math.abs(to - v) > 1e-9 * (high - low)) {
        place.notices.push(`${parameterText(c, name, v)} is out of what was calculated, from ${short(low)} to ${short(high)}: the values are those of ${short(to)}`);
    }
    return to;
};

// the family that some values are of: the first one in which the other variables have their fixed value
const familyOf = (c: FemContent, s: FemSequence, wanted: number[]): FemFamily | undefined =>
    s.families?.find((f) => {
        const variables = variablesOf(c, f);
        const fixed = pointOf(c, {}, f);
        return parametersOf(c).every((p, j) => variables.includes(j) || same(wanted[j], fixed[j]) || Math.abs(wanted[j] - fixed[j]) <= (p.tolerance ?? 0));
    });

// The steps that give the values of a sequence for some values of the variables, and their weights. It throws when they
// were not calculated together
export const locate = (c: FemContent, s: FemSequence, points: number[][], given: FemGiven): { steps: Map<number, number>; place: FemPlace } => {
    const parameters = parametersOf(c);
    const wanted = pointOf(c, given);
    const f = familyOf(c, s, wanted);
    if (!f) {
        const families = (s.families ?? []).map((x) => `${x.name} (${variablesOf(c, x).map((j) => parameters[j].name).join(", ")})`);
        const values = parameters.flatMap((p, i) => (same(wanted[i], p.default ?? 0) ? [] : [parameterText(c, p.name, wanted[i])]));
        throw new Error(`${values.join(", ") || pointText(c, wanted)}: not calculated together. What changes together is ${families.join("; ")}`);
    }
    const place: FemPlace = { values: {}, family: f.name, kind: "calculated", notices: [] };
    const valuesOf = (point: number[]): FemGiven => Object.fromEntries(point.map((v, i) => [parameters[i].name, v]));
    const variables = variablesOf(c, f);
    const target = pointOf(c, {}, f);
    for (const i of variables) target[i] = wanted[i];
    const grid = gridOf(c, f, variables);
    if (grid) {
        // the corners of the cell around it, with their weights
        let corners: [number[], number][] = [[[...target], 1]];
        variables.forEach((i, k) => {
            target[i] = within(c, parameters[i].name, target[i], grid[k], place);
            let [lo, hi, w] = around(grid[k], target[i]);
            if (w < 1e-9) [hi, w] = [lo, 0];
            else if (w > 1 - 1e-9) [lo, w] = [hi, 0];
            corners = corners.flatMap(([corner, weight]) =>
                ([[lo, 1 - w], [hi, w]] as const).filter(([, x]) => x > 0).map(([at, x]): [number[], number] => [corner.map((v, j) => (j === i ? grid[k][at] : v)), weight * x]),
            );
        });
        place.values = valuesOf(target);
        const steps = new Map<number, number>();
        for (const [corner, weight] of corners) {
            const k = points.findIndex((p) => samePoint(p, corner));
            if (k >= 0) steps.set(s.first + k, weight);
        }
        if (steps.size === corners.length && (corners.length === 1 || f.interpolate !== false)) {
            if (corners.length > 1) place.kind = "interpolated";
            return { steps, place };
        }
    }
    // the nearest point of the family, with the distances in the range of each variable
    const span = target.map((_, i) => points.reduce((most, p) => Math.max(most, p[i]), -Infinity) - points.reduce((least, p) => Math.min(least, p[i]), Infinity));
    let [best, nearest] = [Infinity, -1];
    points.forEach((p, k) => {
        let d = 0;
        for (let i = 0; i < p.length; i++) {
            if (!variables.includes(i)) {
                if (!same(p[i], target[i])) return;
            } else if (span[i] > 0) d += ((p[i] - target[i]) / span[i]) ** 2;
        }
        if (d < best) [best, nearest] = [d, k];
    });
    if (nearest < 0) throw new Error(`no point of the family "${f.name}" was calculated`);
    place.values = valuesOf(points[nearest]);
    if (!samePoint(points[nearest], target)) {
        place.kind = "nearest";
        place.notices.push(`the values are those of the nearest point calculated: ${pointText(c, points[nearest])}`);
    }
    return { steps: new Map([[s.first + nearest, 1]]), place };
};

// The variables that may change from some values, in the order of the parameters, with the values of each one that were
// calculated: those of the family and those of the histories that move with them
export const variablesAt = (c: FemContent, moves: { sequence?: FemSequence; history?: { parameter?: string } }[], given: FemGiven, axis: (t: any) => ArrayLike<number>): { name: string; values: number[] }[] => {
    const found = new Map<string, number[]>();
    const wanted = pointOf(c, given);
    for (const t of moves) {
        if (t.sequence) {
            const f = familyOf(c, t.sequence, wanted);
            const variables = f ? variablesOf(c, f) : [];
            const grid = f && gridOf(c, f, variables);
            if (grid) variables.forEach((i, k) => found.set(parametersOf(c)[i].name, grid[k]));
        } else if (t.history?.parameter) {
            const { parameter } = t.history;
            found.set(parameter, [...new Set([...(found.get(parameter) ?? []), ...Array.from(axis(t))])].sort((a, b) => a - b));
        }
    }
    return parametersOf(c).flatMap((p) => ((found.get(p.name)?.length ?? 0) > 1 ? [{ name: p.name, values: found.get(p.name)! }] : []));
};
