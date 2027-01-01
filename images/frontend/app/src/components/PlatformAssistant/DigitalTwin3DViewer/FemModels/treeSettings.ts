// The values of a FEM model that are of all of it, in the tree of GiD: its Problem, its Analysis, its Output and the
// combinations of EN 1990. Each one is a field that is always there, and changes the data when it is written.
import type { Json } from "./modelData";
import { scalarText } from "./modelData";
import { ANALYSES, Data, RULES, same } from "./modelEdit";
import { parameterIn } from "./modelParameters";
import { TreeContext, WrongValue, isRule, needed, numberOf, withData } from "./treeOptions";

type Item = Record<string, Json>;
const isObject = (v: unknown): v is Item => typeof v === "object" && v !== null && !Array.isArray(v);

export const PLACES = ["Problem", "Combinations", "Analysis", "Output"] as const;
export type Place = (typeof PLACES)[number];

export interface Setting {
    // its name in the tree of GiD; "" when GiD has not it
    n: string;
    label: string;
    place: Place;
    // the datum that it is, whose other values are shown by themselves: "analysis.damping"
    path: string;
    kind: "number" | "flag" | "choice" | "text";
    unit?: string;
    // what an empty one means
    empty?: string;
    options?: (c: TreeContext) => [value: string, label: string][];
    help?: string;
    show: (c: TreeContext) => boolean;
    // null: the field cannot say it
    get: (c: TreeContext) => string | null;
    // (a wrong value is thrown, as WrongValue)
    set: (c: TreeContext, text: string) => Data;
}

// ------------------------------------------------------------------ a value inside the data

const readAt = (v: unknown, keys: string[]): Json | undefined => keys.reduce<unknown>((o, key) => (isObject(o) ? o[key] : undefined), v) as Json | undefined;
const put = (v: unknown, [key, ...rest]: string[], value: Json | undefined): Item => {
    const { [key]: before, ...others } = isObject(v) ? v : {};
    const inner = rest.length > 0 ? put(before, rest, value) : value;
    // (an object that is left without values is not any more)
    const next = value === undefined && rest.length > 0 && Object.keys(inner as Item).length === 0 ? undefined : inner;
    if (next === undefined) return others;
    // (one that is changed stays in its place)
    return isObject(v) && key in v ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === key ? next : x])) : { ...others, [key]: next };
};
// "static" is {type: "static"}
const whole = (data: Data, root: string): unknown => (root !== "analysis" ? data[root] : typeof data.analysis === "string" ? { type: data.analysis } : (data.analysis ?? { type: "static" }));
const at = (data: Data, path: string): Json | undefined => {
    const [root, ...keys] = path.split(".");
    return readAt(whole(data, root), keys);
};
const putAt = (data: Data, path: string, value: Json | undefined): Data => {
    const [root, ...keys] = path.split(".");
    if (keys.length === 0) return put(data, [root], value);
    const next = put(whole(data, root), keys, value);
    return put(data, [root], Object.keys(next).length > 0 ? next : undefined);
};

// ------------------------------------------------------------------ the instants whose results are complete

const round = (t: number): number => Number(t.toPrecision(12));
const timesEvery = (every: number, dt: number, steps: number): number[] => {
    const out: number[] = [];
    for (let k = every; k <= steps; k += every) out.push(round(k * dt));
    if (steps % every !== 0) out.push(round(steps * dt));
    return out;
};
const MAX_TIMES = 2000;
// every how many steps they are; null when they are not of even steps
const everyOf = (data: Data): number | null => {
    const [times, dt, steps] = [at(data, "output.fields"), at(data, "analysis.dt"), at(data, "analysis.steps")];
    if (!Array.isArray(times) || times.length === 0 || typeof dt !== "number" || typeof steps !== "number") return null;
    const every = Math.max(1, Math.min(steps, Math.round(Number(times[0]) / dt)));
    return same(timesEvery(every, dt, steps), times) ? every : null;
};
const withTimes = (data: Data, every: number): Data => {
    const [dt, steps] = [at(data, "analysis.dt"), at(data, "analysis.steps")];
    if (typeof dt !== "number" || typeof steps !== "number") throw new WrongValue("Give Time step and Steps as numbers first");
    const times = timesEvery(Math.min(steps, every), dt, steps);
    if (times.length > MAX_TIMES) throw new WrongValue(`They would be ${times.length} complete results: at most ${MAX_TIMES}`);
    return putAt(data, "output.fields", times);
};

// ------------------------------------------------------------------ fields

const TIME = ["transient", "thermalTransient", "thermomechanical"];
const inTime = (c: TreeContext): boolean => TIME.includes(c.type);
const isStatic = (c: TreeContext): boolean => c.type === "static" && c.mechanics;
const explicit = (c: TreeContext): boolean => c.type === "transient" && c.method === "explicit";
const withSteps = (c: TreeContext): boolean => isStatic(c) && (c.nonlinear || c.plastic);
const iterates = (c: TreeContext): boolean => withSteps(c) || (c.type === "transient" && c.nonlinear && !explicit(c));
const withImperfection = (c: TreeContext): boolean => (isStatic(c) && c.nonlinear) || (c.type === "transient" && (c.nonlinear || explicit(c)));
const framed = (c: TreeContext): boolean => c.mechanics && !c.revolution;
const always = (): boolean => true;
const damped = (by: string) => (c: TreeContext): boolean => c.type === "transient" && DAMPING.get(c) === by;

type Extra = Partial<Pick<Setting, "place" | "unit" | "empty" | "help" | "show">>;
const placeOf = (path: string): Place => (path.startsWith("analysis") ? "Analysis" : path.startsWith("output") ? "Output" : "Problem");
const base = (n: string, label: string, path: string, more: Extra) => ({ n, label, path, place: placeOf(path), show: always, ...more });
const scalarAt = (c: TreeContext, path: string): string | null => {
    const v = at(c.data, path);
    return v === undefined ? "" : typeof v === "number" || typeof v === "string" ? scalarText(v) : null;
};

const number = (n: string, label: string, path: string, more: Extra & { least?: number; whole?: boolean; needed?: boolean; then?: (data: Data, before: Data) => Data } = {}): Setting => {
    const { least, whole: integer, needed: must, then, ...extra } = more;
    return {
        ...base(n, label, path, extra),
        kind: "number",
        get: (c) => scalarAt(c, path),
        set: (c, text) => {
            const value = (must ? needed : numberOf)({ v: text }, "v", extra.unit ?? "", label);
            if (typeof value === "number" && least !== undefined && value < least) throw new WrongValue(`${label} must be ${least} or more`);
            if (typeof value === "number" && integer && !Number.isInteger(value)) throw new WrongValue(`${label} is a whole number`);
            const next = putAt(c.data, path, value);
            return then ? then(next, c.data) : next;
        },
    };
};
const choice = (n: string, label: string, path: string, options: [string, string][] | ((c: TreeContext) => [string, string][]), more: Extra & { then?: (data: Data, value: string) => Data } = {}): Setting => {
    const { then, ...extra } = more;
    const all = typeof options === "function" ? options : () => options;
    return {
        ...base(n, label, path, extra),
        kind: "choice",
        options: all,
        get: (c) => {
            const text = scalarAt(c, path);
            return text === "" ? (all(c)[0]?.[0] ?? "") : text;
        },
        // (the first one is what it is when it is not said)
        set: (c, text) => {
            const next = putAt(c.data, path, text === (all(c)[0]?.[0] ?? "") ? undefined : text);
            return then ? then(next, text) : next;
        },
    };
};
const flag = (n: string, label: string, path: string, more: Extra = {}): Setting => ({
    ...base(n, label, path, more),
    kind: "flag",
    get: (c) => {
        const v = at(c.data, path);
        return v === undefined || v === false ? "" : v === true ? "1" : null;
    },
    set: (c, text) => putAt(c.data, path, text ? true : undefined),
});

// what an analysis needs, if it has not it
const needs = (data: Data, values: Record<string, number>): Data => Object.entries(values).reduce((out, [key, value]) => (at(out, `analysis.${key}`) === undefined ? putAt(out, `analysis.${key}`, value) : out), data);
const withType = (data: Data, type: string): Data =>
    needs(putAt(data, "analysis.type", type), {
        ...(TIME.includes(type) ? { dt: 0.01, steps: 100 } : {}),
        ...(type === "thermalTransient" || type === "thermomechanical" ? { T0: 20 } : {}),
        ...(type === "thermomechanical" ? { Tref: 20 } : {}),
    });

const TYPES: Record<string, string> = {
    static: "Static", modal: "Modal", buckling: "Linear buckling", transient: "Transient", thermalTransient: "Transient", thermomechanical: "Thermomechanical",
    spectrum: "Response spectrum", harmonic: "Harmonic", membrane: "Membranes",
};
// (the first ones, as GiD; the others are of the JSON, which has the values that they need)
const typesFor = (problem: string): string[] =>
    problem === "thermal" ? ["static", "thermalTransient"] : problem === "electrical" ? ["static"] : problem === "thermomechanical" ? ["thermomechanical"] : ["static", "modal", "buckling", "transient", ...ANALYSES.filter((t) => ["spectrum", "harmonic", "membrane"].includes(t))];
const problemOf = (data: Data): string => (typeof data.problem === "string" ? data.problem : "structural");

// the steps of the complete results go with those of the analysis
const sameTimes = (data: Data, before: Data): Data => {
    const every = everyOf(before);
    return every === null || typeof at(data, "analysis.dt") !== "number" || typeof at(data, "analysis.steps") !== "number" ? data : withTimes(data, every);
};

const DAMPING: Setting = {
    ...base("damping", "Damping", "analysis.damping", { show: (c) => c.type === "transient" }),
    kind: "choice",
    options: () => [["none", "None"], ["ratio", "Ratio"], ["rayleigh", "Rayleigh"]],
    get: (c) => {
        const d = at(c.data, "analysis.damping");
        if (d === undefined) return "none";
        if (!isObject(d)) return null;
        const keys = (o: Json, allowed: string[]) => isObject(o) && Object.keys(o).every((key) => allowed.includes(key));
        return keys(d, ["ratio"]) ? "ratio" : keys(d, ["rayleigh"]) && keys(d.rayleigh, ["f1", "xi1", "f2", "xi2"]) ? "rayleigh" : null;
    },
    set: (c, text) => putAt(c.data, "analysis.damping", text === "ratio" ? { ratio: 0.02 } : text === "rayleigh" ? { rayleigh: { f1: 1, xi1: 0.02, f2: 10, xi2: 0.02 } } : undefined),
};
const imperfection = (c: TreeContext): Item | null => {
    const v = at(c.data, "analysis.imperfection");
    return v === undefined ? {} : isObject(v) && Object.keys(v).every((key) => ["mode", "amplitude", "elements"].includes(key)) && (v.elements === undefined || typeof v.elements === "string") ? v : null;
};
const hasImperfection = (c: TreeContext): boolean => withImperfection(c) && Object.keys(imperfection(c) ?? {}).length > 0;
const MODE = number("imperfectionMode", "Imperfection: mode", "analysis.imperfection.mode", { empty: "None", show: withImperfection, least: 0, whole: true, help: "The shape of the linear buckling of the model under its loads that is added to the positions of its nodes: 1, the first one." });

export const SETTINGS: Setting[] = [
    {
        ...base("problem", "Problem", "problem", {}),
        kind: "choice",
        options: (c) => [["structural", "Structural"], ["thermal", "Thermal"], ["thermomechanical", "Thermomechanical"], ...(c.data.problem === "electrical" ? ([["electrical", "Electrical"]] as [string, string][]) : [])],
        get: (c) => problemOf(c.data),
        set: (c, text) => {
            const next = putAt(c.data, "problem", text);
            return typesFor(text).includes(c.type) ? next : withType(next, typesFor(text)[0]);
        },
    },
    // (the dimension is that of the mesh)
    {
        ...base("planeType", "2D continuum", "planeType", { show: (c) => c.dim === 2 }),
        kind: "choice",
        options: () => [["planeStress", "Plane stress"], ["planeStrain", "Plane strain"], ["axisymmetric", "Revolution about Y"]],
        get: (c) => scalarAt(c, "planeType") || "planeStress",
        set: (c, text) => putAt(c.data, "planeType", text),
    },
    ...RULES.map((rule): Setting => {
        const list = (c: TreeContext): Json[] => (Array.isArray(c.data.combinations) ? (c.data.combinations as Json[]) : []);
        return {
            ...base(rule, { ULS: "ULS (EN 1990 6.10)", SLS: "SLS characteristic", SLSfrequent: "SLS frequent", SLSquasiPermanent: "SLS quasi-permanent" }[rule] ?? rule, "combinations", { show: (c) => c.mechanics }),
            place: "Combinations",
            kind: "flag",
            get: (c) => (list(c).some((x) => isRule(x) && x.rule === rule) ? "1" : ""),
            set: (c, text) => {
                const left = list(c).filter((x) => !(isRule(x) && x.rule === rule));
                // (the rules, before the combinations by their factors)
                const next = text ? [...RULES.filter((r) => r === rule || left.some((x) => isRule(x) && x.rule === r)).map((r) => ({ rule: r })), ...left.filter((x) => !isRule(x))] : left;
                return putAt(c.data, "combinations", next.length > 0 ? next : undefined);
            },
        };
    }),
    {
        ...base("type", "Type", "analysis.type", {}),
        kind: "choice",
        options: (c) => [...new Set([...typesFor(problemOf(c.data)), c.type])].map((t) => [t, TYPES[t] ?? t]),
        get: (c) => c.type,
        set: (c, text) => withType(c.data, text),
    },
    choice("geometry", "Geometry", "analysis.geometry", [["linear", "Linear"], ["nonlinear", "Nonlinear: large displacements"]], { show: (c) => isStatic(c) || c.type === "transient" }),
    number("increments", "Load steps", "analysis.increments", { empty: "Automatic", show: withSteps, least: 1, whole: true }),
    choice("control", "Control", "analysis.control", [["auto", "Auto"], ["load", "Load steps"], ["arcLength", "Arc length"]], { show: withSteps, help: "Arc length goes on past a limit load." }),
    flag("collapse", "Up to collapse", "analysis.collapse", { show: (c) => isStatic(c) && c.plastic }),
    number("maxIterations", "Most iterations", "analysis.maxIterations", { empty: "50", show: iterates, least: 1, whole: true }),
    number("tolerance", "Tolerance", "analysis.tolerance", { empty: "1e-8", show: iterates }),
    {
        ...MODE,
        get: (c) => (imperfection(c) === null ? null : MODE.get(c)),
        set: (c, text) => {
            const next = MODE.set(c, text);
            const mode = at(next, "analysis.imperfection.mode");
            if (mode === undefined || mode === 0) return putAt(next, "analysis.imperfection", undefined);
            return at(next, "analysis.imperfection.amplitude") === undefined ? putAt(next, "analysis.imperfection.amplitude", 0.001) : next;
        },
    },
    number("imperfectionAmplitude", "Imperfection: amplitude (m)", "analysis.imperfection.amplitude", { unit: "m", show: hasImperfection, needed: true, help: "The largest translation of the shape: L/1000 of a column, say." }),
    choice("imperfectionOn", "Imperfection: on", "analysis.imperfection.elements", (c) => [["", "The whole model"], ...c.groups.filter((g) => g.elements > 0).map((g): [string, string] => [g.name, g.name])], { show: hasImperfection }),
    number("modes", "Modes", "analysis.modes", { empty: "Automatic", show: (c) => c.type === "modal" || c.type === "buckling" || (c.type === "transient" && c.method === "modal"), least: 1, whole: true }),
    choice("mass", "Mass", "analysis.mass", [["consistent", "Consistent"], ["lumped", "Lumped"]], { show: (c) => c.type === "modal" || (c.type === "transient" && !explicit(c)) }),
    number("frameDivisions", "Frame divisions", "analysis.frameDivisions", { empty: "4", show: (c) => framed(c) && c.families.has("bars"), least: 1, whole: true }),
    flag("shearDeformation", "Shear deformation", "analysis.shearDeformation", { show: (c) => framed(c) && (c.families.has("bars") || c.families.has("shells")) }),
    number("dt", "Time step (s)", "analysis.dt", { unit: "s", show: inTime, needed: true, then: sameTimes }),
    number("steps", "Steps", "analysis.steps", { show: inTime, needed: true, least: 1, whole: true, then: sameTimes }),
    choice("motion", "Motion of the supports", "analysis.motion", (c) => [["", "At once"], ...Object.keys(isObject(c.data.functions) ? c.data.functions : {}).map((name): [string, string] => [name, name])], { show: explicit, help: "The time function that the displacements given at the supports follow." }),
    choice("method", "Method", "analysis.method", [["direct", "Direct"], ["modal", "Modal superposition"], ["explicit", "Explicit"]], {
        show: (c) => c.type === "transient",
        // (central differences, which follow the geometry nonlinear only)
        then: (data, method) => (method === "explicit" ? putAt(data, "analysis.geometry", "nonlinear") : data),
    }),
    DAMPING,
    number("ratio", "Damping ratio", "analysis.damping.ratio", { show: damped("ratio"), needed: true, least: 0 }),
    number("f1", "Rayleigh f1 (Hz)", "analysis.damping.rayleigh.f1", { show: damped("rayleigh"), needed: true, least: 0 }),
    number("xi1", "Rayleigh ξ1", "analysis.damping.rayleigh.xi1", { show: damped("rayleigh"), needed: true, least: 0 }),
    number("f2", "Rayleigh f2 (Hz)", "analysis.damping.rayleigh.f2", { show: damped("rayleigh"), needed: true, least: 0 }),
    number("xi2", "Rayleigh ξ2", "analysis.damping.rayleigh.xi2", { show: damped("rayleigh"), needed: true, least: 0 }),
    number("T0", "Initial temperature (°C)", "analysis.T0", { show: (c) => c.heat && inTime(c) }),
    number("Tref", "Temperature without strains (°C)", "analysis.Tref", { show: (c) => c.type === "thermomechanical" }),
    number("theta", "θ", "analysis.theta", { empty: "1", show: (c) => c.heat && inTime(c), least: 0 }),
    choice("mechanics", "Structure", "analysis.mechanics", [["quasiStatic", "Quasi-static"], ["dynamic", "Dynamic"]], { show: (c) => c.type === "thermomechanical" }),
    choice("combination", "Combination shown", "analysis.combination", (c) => [["", "All the loads"], ...(Array.isArray(c.data.combinations) ? c.data.combinations : []).flatMap((x): [string, string][] => (isObject(x) && typeof x.name === "string" ? [[x.name, x.name]] : []))], {
        show: (c) => isStatic(c) && Array.isArray(c.data.combinations),
    }),
    choice("solver", "Solver", "analysis.solver", [["auto", "Auto"], ["skyline", "Skyline"], ["mumps", "MUMPS"], ["iterative", "Iterative"]]),
    {
        ...base("", "Complete results", "output.fields", { show: inTime, help: "The instants at which all the results are kept, and not only the histories." }),
        kind: "choice",
        options: () => [["none", "None"], ["last", "At the end"], ["every", "Every so many steps"]],
        get: (c) => {
            const fields = at(c.data, "output.fields");
            return fields === undefined ? "none" : fields === "none" || fields === "last" ? fields : everyOf(c.data) === null ? null : "every";
        },
        set: (c, text) => {
            if (text !== "every") return putAt(c.data, "output.fields", text === "none" ? undefined : text);
            const steps = at(c.data, "analysis.steps");
            // (twenty states, as GiD)
            return withTimes(c.data, Math.max(1, Math.floor((typeof steps === "number" ? steps : 1) / 20)));
        },
    },
    {
        ...base("results_every", "Results every (steps)", "output.fields", { show: (c) => inTime(c) && everyOf(c.data) !== null }),
        kind: "number",
        get: (c) => String(everyOf(c.data) ?? ""),
        set: (c, text) => {
            const every = needed({ v: text }, "v", "", "Results every");
            if (typeof every !== "number" || every < 1 || !Number.isInteger(every)) throw new WrongValue("Results every: write a whole number of steps");
            return withTimes(c.data, every);
        },
    },
    number("", "Histories every (steps)", "output.every", { empty: "1", show: inTime, least: 1, whole: true }),
    flag("", "Absolute accelerations", "output.absoluteAcceleration", { show: (c) => c.type === "transient" || c.type === "harmonic" }),
];

// ------------------------------------------------------------------

// those of a place that this model has; the value is null when its field cannot say it
export const settingsOf = (place: Place, c: TreeContext): { setting: Setting; value: string | null }[] => SETTINGS.filter((s) => s.place === place && s.show(c)).map((setting) => ({ setting, value: setting.get(c) }));

// The data with another value, or what is wrong with it. What only the analysis that there was had goes with it; what was
// there without a field stays
export const changeSetting = (s: Setting, c: TreeContext, text: string): Data | string => {
    try {
        const next = s.set(c, text.trim());
        const now = withData(c, next);
        const gone = SETTINGS.filter((x) => x.place === "Analysis" && x.path !== s.path && x.show(c) && !x.show(now) && at(next, x.path) !== undefined);
        return gone.reduce((data, x) => putAt(data, x.path, undefined), next);
    } catch (error) {
        if (error instanceof WrongValue) return error.message;
        throw error;
    }
};

// What there is at a place that no field of now says: its paths with their values
export const unsaid = (place: Place, c: TreeContext): [path: string, value: Json][] => {
    const root = { Problem: "", Combinations: "", Analysis: "analysis", Output: "output" }[place];
    const value = root ? whole(c.data, root) : undefined;
    if (!isObject(value)) return [];
    const said = new Set(settingsOf(place, c).filter((x) => x.value !== null).map((x) => x.setting.path.split(".")[1]));
    return typeof c.data[root] === "string" ? [] : Object.entries(value).filter(([key]) => !said.has(key)).map(([key, v]) => [`${root}.${key}`, v]);
};
// whether a text is a number that could be a parameter
export const canBeParameter = (s: Setting, c: TreeContext): boolean => s.kind === "number" && s.path !== "output.fields" && typeof at(c.data, s.path) === "number" && !parameterIn(at(c.data, s.path) as Json);
