// The parameters of a FEM model: values of its data that change from one calculation to another (docs/modelos_fem.md, 4.3).
// "{{param.wind_speed}}" stands in place of a value, and data.parameters says what each one is.
import type { Json } from "./modelData";
import { asTable, readTable, TimeTable } from "./timeTable";
import { Data, readQuantity, setAt, stepsOf, unitIn, Names, valueAt } from "./modelEdit";

export interface Parameter {
    label?: string;
    unit?: string;
    // a number, or a table in time
    default: Json;
    min?: number;
    max?: number;
}
export type Parameters = Record<string, Parameter>;

export const MAX_PARAMETERS = 100;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const PLACE = /^\{\{\s*param\.([A-Za-z][A-Za-z0-9_]{0,39})\s*\}\}$/;

export const placeOf = (name: string): string => `{{param.${name}}}`;
// the parameter that stands in place of a value (null: it is a value)
export const parameterIn = (value: unknown): string | null => (typeof value === "string" ? (PLACE.exec(value.trim())?.[1] ?? null) : null);
export const isTable = (p: Parameter): boolean => typeof p.default === "object";

export const parametersOf = (data: Data): Parameters => {
    const given = data.parameters;
    return typeof given === "object" && given !== null && !Array.isArray(given) ? (given as unknown as Parameters) : {};
};

export const withParameters = (data: Data, parameters: Parameters): Data => {
    const { parameters: _before, ...rest } = data;
    return Object.keys(parameters).length > 0 ? { ...rest, parameters } : rest;
};

// every place of a parameter in some data, changed for something else
const replaced = (v: unknown, name: string, by: Json): unknown => {
    if (parameterIn(v) === name) return by;
    if (Array.isArray(v)) return v.map((x) => replaced(x, name, by));
    if (typeof v !== "object" || v === null) return v;
    return Object.fromEntries(Object.entries(v).map(([key, x]) => [key, replaced(x, name, by)]));
};

// what takes the place of a parameter that goes: its value by default; a table is a function of time
const fixedOf = (p: Parameter): Json => (isTable(p) ? { type: "table", ...(p.default as Record<string, Json>) } : p.default);

// the functions of time of the model that are tables, and may be made parameters
export const tablesOf = (data: Data): string[] => {
    const functions = typeof data.functions === "object" && data.functions !== null ? data.functions : {};
    return Object.entries(functions as Record<string, unknown>)
        .filter(([, f]) => (f as { type?: unknown } | null)?.type === "table" && asTable(f) !== null)
        .map(([name]) => name);
};

// A table of the functions of time is a parameter from now on: each calculation may have another one
export const makeTableParameter = (data: Data, of: string): Data => {
    const functions = data.functions as Record<string, Json>;
    const table = asTable(functions?.[of]);
    const parameters = parametersOf(data);
    if (!table || Object.keys(parameters).length >= MAX_PARAMETERS) return data;
    const name = freeName(data, of.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^[^A-Za-z]+/, "").slice(0, 36) || "table");
    return { ...withParameters(data, { ...parameters, [name]: { default: table as unknown as Json } }), functions: { ...functions, [of]: placeOf(name) } };
};

// where a parameter is, as paths
export const placesOf = (v: unknown, name: string, path = ""): string[] => {
    if (parameterIn(v) === name) return [path];
    if (Array.isArray(v)) return v.flatMap((x, i) => placesOf(x, name, `${path}[${i}]`));
    if (typeof v !== "object" || v === null) return [];
    return Object.entries(v).flatMap(([key, x]) => (path === "" && key === "parameters" ? [] : placesOf(x, name, path ? `${path}.${key}` : key)));
};

// a name for the value at a path: "steel_E", "wind_qz"
const nameFor = (data: Data, path: string): string => {
    const steps = stepsOf(data, path) ?? [];
    const last = steps[steps.length - 1];
    const item = valueAt(data, /^\w+\[\d+\]/.exec(path)?.[0] ?? "");
    const ofCase = item && typeof item === "object" && !Array.isArray(item) && typeof item.case === "string" ? item.case : "";
    const of = ofCase || (["materials", "sections", "loadCases"].includes(String(steps[0])) ? steps[1] : "");
    return nameOf(data, [of, last]);
};

const nameOf = (data: Data, words: unknown[]): string => {
    const text = words
        .filter((x) => x !== "" && x !== undefined)
        .join("_")
        .replace(/[^A-Za-z0-9_]+/g, "_")
        .replace(/^[^A-Za-z]+/, "")
        .slice(0, 36);
    return freeName(data, text || "value");
};

const freeName = (data: Data, base: string): string => {
    const taken = parametersOf(data);
    let name = base;
    for (let n = 2; name in taken; n++) name = `${base}_${n}`;
    return name;
};

// The number at a path is a parameter from now on, with that number by default
export const makeParameter = (data: Data, path: string, names?: Names): Data => {
    const value = valueAt(data, path);
    const parameters = parametersOf(data);
    if (typeof value !== "number" || Object.keys(parameters).length >= MAX_PARAMETERS) return data;
    const name = nameFor(data, path);
    const unit = unitIn(data, path, names);
    return setAt(withParameters(data, { ...parameters, [name]: { ...(unit ? { unit } : {}), default: value } }), path, placeOf(name));
};

// The parameter for a number that is still being written in a form (null: it is not a number, or there are too many)
export const parameterFor = (data: Data, words: string[], text: string, unit: string): { name: string; of: Parameter } | null => {
    const value = readQuantity(text, unit);
    if (value === null || Object.keys(parametersOf(data)).length >= MAX_PARAMETERS) return null;
    return { name: nameOf(data, words), of: { ...(unit ? { unit } : {}), default: value } };
};

// The data without those of some parameters that no value has
export const withoutUnused = (data: Data, names: Iterable<string>): Data => [...names].reduce((left, name) => (placesOf(left, name).length === 0 ? removeParameter(left, name) : left), data);

// The value at a path is a fixed one again; its parameter goes when nothing else has it
export const fixValue = (data: Data, path: string): Data => {
    const name = parameterIn(valueAt(data, path));
    const parameters = parametersOf(data);
    if (!name || !(name in parameters)) return data;
    const fixed = setAt(data, path, fixedOf(parameters[name]));
    if (placesOf(fixed, name).length > 0) return fixed;
    const { [name]: _gone, ...left } = parameters;
    return withParameters(fixed, left);
};

export const removeParameter = (data: Data, name: string): Data => {
    const { [name]: gone, ...left } = parametersOf(data);
    const { parameters: _before, ...rest } = data;
    return gone ? withParameters(replaced(rest, name, fixedOf(gone)) as Data, left) : data;
};

// what is wrong with a new name, or the data with it
export const renameParameter = (data: Data, name: string, next: string): Data | string => {
    const parameters = parametersOf(data);
    if (next === name) return data;
    if (!NAME.test(next)) return "A name has letters, digits and _, and starts with a letter";
    if (next in parameters) return `There is already a parameter ${next}`;
    const { parameters: _before, ...rest } = data;
    // (it stays in its place of the list)
    return withParameters(replaced(rest, name, placeOf(next)) as Data, Object.fromEntries(Object.entries(parameters).map(([key, p]) => [key === name ? next : key, p])));
};

// a key of a parameter, with what was written; empty takes it away
export const changeParameter = (data: Data, name: string, key: keyof Parameter, text: string): Data | string => {
    const parameters = parametersOf(data);
    const before = parameters[name];
    if (!before) return data;
    let next: Parameter;
    if (text.trim() === "") {
        if (key === "default") return "Write its value by default";
        const { [key]: _gone, ...left } = before;
        next = left as Parameter;
    } else if (key === "label" || key === "unit") {
        next = { ...before, [key]: text.trim() };
    } else if (key === "default" && isTable(before)) {
        const table = readTable(text);
        if (typeof table === "string") return table;
        next = { ...before, default: table as unknown as Json };
    } else {
        const value = readQuantity(text, before.unit ?? "");
        if (value === null) return "Write a number, with a point for the decimals";
        next = { ...before, [key]: value };
    }
    if (next.min !== undefined && next.max !== undefined && next.min > next.max) return "The minimum is greater than the maximum";
    const problem = isTable(next) ? tableOutOfLimits(next, next.default as unknown as TimeTable) : outOfLimits(next, next.default as number);
    return problem ? `The value by default is ${problem}` : withParameters(data, { ...parameters, [name]: next });
};

const outOfLimits = (p: Parameter, value: number): string =>
    p.min !== undefined && value < p.min ? `less than the minimum, ${p.min}` : p.max !== undefined && value > p.max ? `greater than the maximum, ${p.max}` : "";

const tableOutOfLimits = (p: Parameter, table: TimeTable): string => table.v.map((v) => outOfLimits(p, v)).find((x) => x !== "") ?? "";

// What is written for a calculation: a value of each parameter (the two columns of a table), or several ("10, 20, 30") for a study; empty, that of the model
export const readRunValues = (parameters: Parameters, texts: Record<string, string>): { values: Record<string, number | number[] | TimeTable>; count: number } | string => {
    const values: Record<string, number | number[] | TimeTable> = {};
    let count = 1;
    for (const [name, p] of Object.entries(parameters)) {
        const text = texts[name]?.trim() ?? "";
        if (text === "") continue;
        if (isTable(p)) {
            const table = readTable(text);
            const wrong = typeof table === "string" ? table : tableOutOfLimits(p, table);
            if (wrong) return `${p.label || name}: ${wrong}`;
            values[name] = table as TimeTable;
            continue;
        }
        const list = text.split(/[,;]/).map((part) => readQuantity(part, p.unit ?? ""));
        if (list.includes(null)) return `${p.label || name}: write a number, or several with commas between them`;
        const numbers = [...new Set(list as number[])];
        const problem = numbers.map((n) => outOfLimits(p, n)).find((x) => x !== "");
        if (problem) return `${p.label || name} is ${problem}`;
        values[name] = numbers.length === 1 ? numbers[0] : numbers;
        count *= numbers.length;
    }
    return count > 500 ? `These values make ${count} calculations: at most 500` : { values, count };
};

// the values of a run, in a line (a table of it says how many it has)
export const valuesText = (values: Record<string, unknown> | undefined, parameters: Parameters = {}): string =>
    Object.entries(values ?? {})
        .map(([name, v]) => {
            const text = Array.isArray(v) ? v.join(", ") : typeof v === "object" && v !== null ? `a table of ${(v as { table?: number }).table ?? "?"} values` : String(v);
            const unit = typeof v === "object" && !Array.isArray(v) ? "" : (parameters[name]?.unit ?? "");
            return `${parameters[name]?.label || name} ${text}${unit && ` ${unit}`}`;
        })
        .join(" · ");
