// The changes that an Editor makes in the data of a FEM model: values at a path ("loads[2].fx"), with their units, data added
// or taken away, and what is different between two versions. The data are never changed in place.
import { readTable } from "./timeTable";
import type { FemModelSummary } from "./femModelsApi";
import { Json, isScalar, unitOf } from "./modelData";
import { ModelGroup, TARGETS, groupsOf } from "./modelGroups";

export type Data = Record<string, unknown>;
type Step = string | number;

// ------------------------------------------------------------------ paths

const own = (o: object, key: Step): boolean => Object.prototype.hasOwnProperty.call(o, key);

// The steps of a path in some data. A name may have dots and brackets ("loadCases.Wind 0.5"): the data say which one it is
export const stepsOf = (data: unknown, path: string): Step[] | null => {
    if (path === "") return [];
    if (Array.isArray(data)) {
        const found = /^\[(\d+)\]\.?/.exec(path);
        if (!found) return null;
        const rest = stepsOf(data[Number(found[1])], path.slice(found[0].length));
        return rest && [Number(found[1]), ...rest];
    }
    if (typeof data !== "object" || data === null) return null;
    const keys = Object.keys(data)
        .filter((key) => path.startsWith(key))
        .sort((a, b) => b.length - a.length);
    for (const key of keys) {
        const after = path.slice(key.length);
        if (after !== "" && after[0] !== "." && after[0] !== "[") continue;
        const rest = stepsOf((data as Data)[key], after[0] === "." ? after.slice(1) : after);
        if (rest) return [key, ...rest];
    }
    return null;
};

const change = (data: unknown, steps: Step[], make: (parent: Json, last: Step) => Json): unknown => {
    const copy = (Array.isArray(data) ? [...data] : { ...(data as object) }) as Data & unknown[];
    const [first, ...rest] = steps;
    if (rest.length === 0) return make(copy as unknown as Json, first);
    if (!own(copy, first) || isScalar(copy[first as number] as Json)) return data;
    (copy as Data)[first] = change(copy[first as number], rest, make);
    return copy;
};

export const valueAt = (data: unknown, path: string): Json | undefined =>
    stepsOf(data, path)?.reduce<unknown>((v, step) => (v as Data)[step], data) as Json | undefined;

export const setAt = (data: Data, path: string, value: Json): Data => {
    const steps = stepsOf(data, path);
    if (!steps?.length) return data;
    return change(data, steps, (parent, last) => {
        (parent as Record<Step, Json>)[last] = value;
        return parent;
    }) as Data;
};

export const removeAt = (data: Data, path: string): Data => {
    const steps = stepsOf(data, path);
    if (!steps?.length) return data;
    return change(data, steps, (parent, last) => {
        if (Array.isArray(parent)) parent.splice(last as number, 1);
        else delete (parent as Record<Step, Json>)[last];
        return parent;
    }) as Data;
};

// Adds to a list (without key) or to an object; path "" is the data itself, and a root key that is not there is made
export const addTo = (data: Data, path: string, value: Json, key?: string): Data => {
    const there = path === "" ? data : valueAt(data, path);
    if (there === undefined) return /^[A-Za-z]\w*$/.test(path) ? { ...data, [path]: key === undefined ? [value] : { [key]: value } } : data;
    if (typeof there !== "object" || there === null || Array.isArray(there) !== (key === undefined)) return data;
    const grown = key === undefined ? [...(there as Json[]), value] : { ...(there as Data), [key]: value };
    return path === "" ? (grown as Data) : setAt(data, path, grown as Json);
};

// ------------------------------------------------------------------ values with units

const LENGTH = { m: 1, cm: 1e-2, mm: 1e-3 };
const UNITS: Record<string, Record<string, number>> = {
    Pa: { Pa: 1, kPa: 1e3, MPa: 1e6, GPa: 1e9, "N/m²": 1, "kN/m²": 1e3, "N/mm²": 1e6, bar: 1e5 },
    N: { N: 1, kN: 1e3, MN: 1e6 },
    "N·m": { "N·m": 1, Nm: 1, "kN·m": 1e3, kNm: 1e3 },
    m: LENGTH,
    "m²": { "m²": 1, "cm²": 1e-4, "mm²": 1e-6 },
    "m³": { "m³": 1, "cm³": 1e-6, "mm³": 1e-9, l: 1e-3 },
    "m⁴": { "m⁴": 1, "cm⁴": 1e-8, "mm⁴": 1e-12 },
    "kg/m³": { "kg/m³": 1, "t/m³": 1e3, "g/cm³": 1e3 },
    "N/m³": { "N/m³": 1, "kN/m³": 1e3, "MN/m³": 1e6 },
    "N/m²": { "N/m²": 1, "kN/m²": 1e3, "MN/m²": 1e6 },
    "N·m/rad": { "N·m/rad": 1, "kN·m/rad": 1e3, "MN·m/rad": 1e6 },
    "kg/m": { "kg/m": 1, "t/m": 1e3 },
    "kg/m²": { "kg/m²": 1, "t/m²": 1e3 },
    "N/m": { "N/m": 1, "kN/m": 1e3, "MN/m": 1e6, "N/mm": 1e3 },
    rad: { rad: 1, "°": Math.PI / 180, deg: Math.PI / 180 },
    kg: { kg: 1, t: 1e3 },
    s: { s: 1, ms: 1e-3, min: 60, h: 3600 },
    K: { K: 1, "°C": 1 },
};
const plainUnit = (unit: string): string =>
    unit
        .replace(/\^?2(?=$|\/)/g, "²")
        .replace(/\^?3(?=$|\/)/g, "³")
        .replace(/\^?4$/, "⁴")
        .replace(/[*·. ]/g, "·");

// the units that can be written after a value, those of its magnitude ("" when the model does not say it)
export const unitsFor = (unit: string): string[] => Object.keys(UNITS[unit] ?? {});

// "210 GPa" → 2.1e11, for a value in Pa; null: it is not a number, or not in a unit of that magnitude
export const readQuantity = (text: string, unit: string): number | null => {
    const found = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(\S.*)?$/.exec(text.trim());
    if (!found) return null;
    const value = Number(found[1]);
    if (!Number.isFinite(value)) return null;
    if (!found[2]) return value;
    const factor = UNITS[unit]?.[found[2].trim()] ?? UNITS[unit]?.[plainUnit(found[2].trim())];
    // (as few digits as were written: 0.3 mm is 0.0003, and not 0.00030000000000000003)
    return factor === undefined ? null : Number((value * factor).toPrecision(15));
};

const PARAMETER = /^\{\{\s*param\.\w+\s*\}\}$/;

// The value that a text gives to a datum that was `before`; the error is what the field says
export const readValue = (text: string, before: Json, unit: string): { value: Json } | { error: string } => {
    const wrong = { error: unit ? `Write a number, in ${unitsFor(unit).join(", ") || unit}` : "Write a number, with a point for the decimals" };
    if (typeof before === "number") {
        if (PARAMETER.test(text.trim())) return { value: text.trim() };
        const value = readQuantity(text, unit);
        return value === null ? wrong : { value };
    }
    if (Array.isArray(before)) {
        const parts = text.trim() === "" ? [] : text.split(",").map((part) => part.trim());
        if (before.some((v) => typeof v === "string" && !PARAMETER.test(v)) || (before.length === 0 && parts.some((p) => readQuantity(p, unit) === null))) {
            return parts.includes("") ? { error: "Write the names with commas between them" } : { value: parts };
        }
        const values = parts.map((part) => (PARAMETER.test(part) ? part : readQuantity(part, unit)));
        return values.includes(null) ? { error: "Write numbers with commas between them, and a point for the decimals" } : { value: values as Json[] };
    }
    if (text.trim() === "") return { error: "Write something" };
    return { value: text.trim() };
};

// ------------------------------------------------------------------ what a datum may be

export interface Names {
    sets: string[]; // with nodes
    groups: string[]; // with elements
    // those that are surfaces or solids, and not bars, and those with lines or surfaces
    surfaces?: string[];
    spread?: string[];
    // those with lines that are not elements, those with nothing else than lines or a single node, and what the nodes of each
    // group can do, and those of the whole model
    lines?: string[];
    thin?: string[];
    dofs?: Record<string, string[]>;
    allDofs?: string[];
}

export const namesOf = (s: FemModelSummary): Names => {
    const all = groupsOf(s);
    const named = (keep: (g: ModelGroup) => unknown) => all.filter(keep).map((g) => g.name);
    return {
        sets: named((g) => g.nodes || g.lines || g.faces),
        groups: named((g) => g.elements),
        surfaces: named((g) => (g.measure?.area || g.measure?.volume) && !g.measure.length),
        spread: named((g) => g.lines || g.faces || g.measure?.length || g.measure?.area || g.nodes > 1),
        lines: named((g) => g.lines && !g.elements && !g.faces),
        thin: named((g) => !g.elements && !g.faces && (g.lines || g.nodes === 1)),
        dofs: Object.fromEntries(Object.entries(s.modelGroups ?? {}).flatMap(([name, g]) => (g.dofs ? [[name, g.dofs]] : []))),
        allDofs: s.dofs ?? dofsOfTypes(s),
    };
};

// The unit of the value at a path. Some depend on what they act on: a load on bars is per metre, and on shells per m²
export const unitIn = (data: unknown, path: string, names?: Names): string => {
    const unit = unitOf(path);
    const [, item, rest] = /^((?:springs|loads)\[\d+\])\.(.+)$/.exec(path) ?? [];
    const on = item ? valueAt(data, item) : undefined;
    if (!on || typeof on !== "object" || Array.isArray(on)) return unit;
    if (item.startsWith("springs") && rest.startsWith("k.")) {
        if (rest === "k.n" || rest === "k.t") return "N/m³";
        const turns = /^k\.r/.test(rest);
        if ("on" in on) return on.per === "area" ? (turns ? "" : "N/m³") : on.per === "length" ? (turns ? "" : "N/m²") : "";
        return "nodes" in on ? unit : "";
    }
    if (/^q[xyz]$/.test(rest) && ("boundary" in on || ("on" in on && on.per === "area") || (typeof on.elements === "string" && names?.surfaces?.includes(on.elements)))) return "Pa";
    return unit;
};

export interface Choices {
    options: string[];
    // others can be written
    free?: boolean;
}

const keysOf = (v: unknown): string[] => (typeof v === "object" && v !== null && !Array.isArray(v) ? Object.keys(v) : []);
export const casesOf = (data: Data): string[] => {
    const used = (Array.isArray(data.loads) ? data.loads : []).map((l: unknown) => (l as Data | null)?.case).filter((c): c is string => typeof c === "string");
    return [...new Set([...keysOf(data.loadCases), ...used])];
};

export const FIXES = ["fixed", "pinned", "rollerX", "rollerY", "rollerZ"];
export const ANALYSES = ["static", "modal", "buckling", "spectrum", "harmonic", "transient", "thermalTransient", "thermomechanical", "membrane"];
export const RULES = ["ULS", "SLS", "SLSfrequent", "SLSquasiPermanent"];

// Those of the text at a path; null: any one
export const choicesOf = (data: Data, path: string, names: Names): Choices | null => {
    const steps = stepsOf(data, path);
    if (!steps) return null;
    const [root, last] = [steps[0], steps[steps.length - 1]];
    const one = (options: string[], free = false): Choices => ({ options, free });
    if (steps.length === 1) {
        if (root === "analysis") return one(ANALYSES);
        if (root === "planeType") return one(["planeStress", "planeStrain", "axisymmetric"]);
        return root === "problem" ? one(["structural", "thermal", "electrical", "thermomechanical"]) : null;
    }
    if (last === "material") return one(keysOf(data.materials));
    if (last === "section") return one(keysOf(data.sections));
    if (last === "elements") return one(["all", ...names.groups]);
    if (last === "nodes" || last === "boundary") return one(["all", ...names.sets]);
    if (last === "on") return one(names.spread ?? []);
    if (last === "per") return one(["length", "area"]);
    if (last === "only") return one(["tension", "compression"]);
    if (last === "unilateral" || (root === "springs" && steps[steps.length - 2] === "unilateral")) return one(["+", "-"]);
    if (last === "case") return one(casesOf(data), true);
    if (last === "function") return one(keysOf(data.functions));
    if (last === "fix") return one(FIXES);
    if (last === "profile") return one([], true);
    if (last === "rule" && root === "combinations") return one(RULES);
    if (last === "axes") return one(["global", "local"]);
    if (root === "materials" && steps.length === 2) return one([], true);
    if (root === "loadCases" && last === "type") return one(["permanent", "variable"]);
    if (root === "analysis" && steps.length === 2) {
        const of: Record<string, string[]> = {
            type: ANALYSES,
            geometry: ["linear", "nonlinear"],
            solver: ["auto", "skyline", "mumps", "iterative"],
            mass: ["consistent", "lumped"],
            control: ["load", "arcLength"],
            branch: ["primary", "secondary"],
        };
        return of[last] ? one(of[last]) : null;
    }
    return null;
};

export const dofsOf = (dim: number): string[] => (dim === 2 ? ["ux", "uy", "rz"] : ["ux", "uy", "uz", "rx", "ry", "rz"]);
// (only the nodes of frames and shells turn)
const dofsOfTypes = (s: FemModelSummary): string[] =>
    dofsOf(s.dim ?? 3).filter((d) => d[0] === "u" || !s.types || Object.keys(s.types).some((type) => /^(FRAME|SHELL)/.test(type)));

// What the nodes that a support, a spring or a load acts on can do: those of its groups, if it names them, or of the model
export const dofsAt = (data: Data, path: string, names: Names, dim: number): string[] => {
    const all = names.allDofs ?? dofsOf(dim);
    const item = valueAt(data, /^\w+\[\d+\]/.exec(path)?.[0] ?? "");
    const on = item && typeof item === "object" && !Array.isArray(item) ? (item.nodes ?? item.on) : undefined;
    const groups = typeof on === "string" ? [on] : Array.isArray(on) ? on : [];
    const known = groups.map((name) => (typeof name === "string" ? names.dofs?.[name] : undefined));
    return known.length > 0 && known.every((d) => d !== undefined) ? all.filter((d) => known.some((of) => of?.includes(d))) : all;
};

// What a support holds, as degrees of freedom to mark, of those that its nodes have (all) or that it names; null when it is
// written another way (a roller, displacements given)
export const heldBy = (fix: Json, all: string[]): string[] | null => {
    if (fix === "fixed") return all;
    if (fix === "pinned") return all.filter((d) => d[0] === "u");
    return Array.isArray(fix) && fix.every((d) => typeof d === "string" && dofsOf(3).includes(d)) ? (fix as string[]) : null;
};
// (what the nodes do not have is an error: it is not kept)
export const holding = (dofs: string[], all: string[]): Json => {
    const held = all.filter((d) => dofs.includes(d));
    if (held.length === all.length) return "fixed";
    return held.join() === (heldBy("pinned", all) as string[]).join() ? "pinned" : held;
};

// The data that an object may take besides those it has, with their first value
const OPTIONAL: { of: RegExp; keys: Record<string, Json> }[] = [
    { of: /^materials\.[^[]+$/, keys: { E: 2.1e11, nu: 0.3, G: 8e10, rho: 7850, alpha: 1.2e-5, fy: 2.75e8, k: 50, c: 460, sigma: 1e7 } },
    { of: /^sections\.[^[]+$/, keys: { t: 0.01, A: 0.01, Iy: 1e-5, Iz: 1e-5, J: 1e-5, hy: 0.1, hz: 0.1, Avy: 0.005, Avz: 0.005, Zy: 1e-4, Zz: 1e-4 } },
    { of: /^supports\[\d+\]\.fix$/, keys: { ux: 0, uy: 0, uz: 0, rx: 0, ry: 0, rz: 0 } },
    { of: /^springs\[\d+\]$/, keys: { angle: 0, unilateral: { uz: "+" } } },
    { of: /^supports\[\d+\]$/, keys: { angle: 0, unilateral: "+" } },
    { of: /^springs\[\d+\]\.k$/, keys: { ux: 1e6, uy: 1e6, uz: 1e6, rx: 1e6, ry: 1e6, rz: 1e6 } },
    { of: /^loads\[\d+\]$/, keys: { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0, qx: 0, qy: 0, qz: 0, p: 0, case: "Case 1", follower: true, fixed: true } },
    { of: /^loadCases\.[^[]+$/, keys: { label: "Name", type: "variable", group: "wind", gamma: 1.5, gammaInf: 1, psi0: 0.7, psi1: 0.5, psi2: 0.3 } },
    {
        of: /^analysis$/,
        keys: {
            geometry: "nonlinear", modes: 6, increments: 10, tolerance: 1e-8, maxIterations: 50, control: "load", maxSteps: 200, solver: "auto",
            shearDeformation: true, mass: "consistent", frameDivisions: 4, dt: 0.01, steps: 100, combination: "",
        },
    },
    { of: /^properties\[\d+\]$/, keys: { section: "", thickness: 0.01, orientation: [0, 0, 1], offset: [0, 0, 0], prestress: 0, divisions: 4 } },
    { of: /^output$/, keys: { every: 10, fields: "last", absoluteAcceleration: true } },
];

// (those of the direction z are not of a model in 2D, nor the turns and moments of nodes that do not turn)
export const optionalOf = (data: Data, path: string, dim = 3, dofs = dofsOf(dim)): Record<string, Json> => {
    const value = path === "analysis" && !("analysis" in data) ? {} : valueAt(data, path);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    let keys = OPTIONAL.find((o) => o.of.test(path))?.keys ?? {};
    if (/^combinations\[\d+\]\.factors$/.test(path)) keys = Object.fromEntries(casesOf(data).map((name) => [name, 1]));
    const flat = dim === 2 ? ["uz", "rx", "ry", "fz", "mx", "my", "qz"] : [];
    if (/^(supports|springs|loads)\[/.test(path)) flat.push(...["x", "y", "z"].filter((axis) => !dofs.includes(`r${axis}`)).flatMap((axis) => [`r${axis}`, `m${axis}`]));
    return Object.fromEntries(Object.entries(keys).filter(([key]) => !own(value, key) && !flat.includes(key)));
};

// ------------------------------------------------------------------ data added

export interface AddField {
    key: string;
    label: string;
    // a text to choose, a text to write, or a number with its unit
    options?: string[];
    free?: boolean;
    unit?: string;
    number?: boolean;
    table?: boolean; // a table in time: two columns
    first?: string;
}

export interface AddKind {
    title: string; // what is added
    section: string; // where, of modelData.ts
    fields: AddField[];
    // what it changes, or what is wrong
    make: (data: Data, values: Record<string, string>) => Data | string;
}

const NAME = /^[^\s.[\]][^.[\]]{0,59}$/;
const nameProblem = (data: Data, root: string, name: string): string =>
    !NAME.test(name) ? "Write a name, without dots nor brackets" : keysOf(data[root]).includes(name) ? `There is already one named ${name}` : "";

const withCase = (load: Record<string, Json>, name: string): Record<string, Json> => (name ? { ...load, case: name } : load);

// What can be added to a model with a form; the rest, in its JSON
export const addKinds = (data: Data, names: Names, dim: number): AddKind[] => {
    const [nodes, elements] = [
        ["all", ...names.sets],
        ["all", ...names.groups],
    ];
    const axes = dim === 2 ? ["x", "y"] : ["x", "y", "z"];
    const loadCase: AddField = { key: "case", label: "Load case", options: casesOf(data), free: true, first: casesOf(data)[0] ?? "" };
    const number = (value: string, unit: string): number | string => readQuantity(value, unit) ?? `Write a number, in ${unitsFor(unit).join(", ")}`;
    const kinds: AddKind[] = [
        {
            title: "Usual material",
            section: "Materials",
            fields: [
                { key: "name", label: "Name", first: "" },
                { key: "usual", label: "Material", options: [], free: true, first: "S275" },
            ],
            make: (d, v) => nameProblem(d, "materials", v.name) || (v.usual ? addTo(d, "materials", v.usual, v.name) : "Write the material"),
        },
        {
            title: "Material by its values",
            section: "Materials",
            fields: [
                { key: "name", label: "Name", first: "" },
                { key: "E", label: "Young's modulus", number: true, unit: "Pa", first: "210 GPa" },
                { key: "nu", label: "Poisson's ratio", number: true, first: "0.3" },
                { key: "rho", label: "Density", number: true, unit: "kg/m³", first: "7850" },
            ],
            make: (d, v) => {
                const values = [number(v.E, "Pa"), number(v.nu, ""), number(v.rho, "kg/m³")];
                const wrong = nameProblem(d, "materials", v.name) || values.find((x) => typeof x === "string");
                return wrong || addTo(d, "materials", { E: values[0], nu: values[1], rho: values[2] } as Json, v.name);
            },
        },
        {
            title: "Thickness",
            section: "Sections",
            fields: [
                { key: "name", label: "Name", first: "" },
                { key: "t", label: "Thickness", number: true, unit: "m", first: "10 mm" },
            ],
            make: (d, v) => {
                const t = number(v.t, "m");
                return nameProblem(d, "sections", v.name) || (typeof t === "string" ? t : addTo(d, "sections", { t }, v.name));
            },
        },
        {
            title: "Steel profile",
            section: "Sections",
            fields: [
                { key: "name", label: "Name", first: "" },
                { key: "profile", label: "Profile", options: [], free: true, first: "IPE 200" },
            ],
            make: (d, v) => nameProblem(d, "sections", v.name) || (v.profile ? addTo(d, "sections", { shape: { profile: v.profile } }, v.name) : "Write the profile"),
        },
        {
            title: "Assignment",
            section: "Assignment to the elements",
            fields: [
                { key: "elements", label: "Elements", options: elements },
                { key: "material", label: "Material", options: keysOf(data.materials) },
                { key: "section", label: "Section", options: ["", ...keysOf(data.sections)] },
                { key: "thickness", label: "Thickness, if it has no section", number: true, unit: "m", first: "" },
            ],
            make: (d, v) => {
                const thickness = v.thickness ? number(v.thickness, "m") : 0;
                if (typeof thickness === "string") return thickness;
                // a model with one material and one section need not say which: the others do not lose theirs
                const [materials, sections] = [keysOf(d.materials), keysOf(d.sections)];
                const whole =
                    Array.isArray(d.properties) || materials.length !== 1
                        ? d
                        : addTo(d, "properties", { elements: "all", material: materials[0], ...(sections.length === 1 ? { section: sections[0] } : {}) });
                if (!v.material) return "The model has no material to assign";
                return addTo(whole, "properties", { elements: v.elements, material: v.material, ...(v.section ? { section: v.section } : {}), ...(thickness ? { thickness } : {}) });
            },
        },
        {
            title: "Support",
            section: "Supports",
            fields: [
                { key: "nodes", label: "Nodes", options: nodes },
                { key: "fix", label: "What it holds", options: FIXES.filter((fix) => dim === 3 || fix !== "rollerZ") },
            ],
            make: (d, v) => addTo(d, "supports", { nodes: v.nodes, fix: v.fix }),
        },
        {
            title: "Spring",
            section: "Supports",
            fields: [
                { key: "nodes", label: "Nodes", options: nodes },
                { key: "axis", label: "Direction", options: axes, first: axes[dim - 1] },
                { key: "k", label: "Stiffness of each node", number: true, unit: "N/m", first: "1 MN/m" },
            ],
            make: (d, v) => {
                const k = number(v.k, "N/m");
                return typeof k === "string" ? k : addTo(d, "springs", { nodes: v.nodes, k: { [`u${v.axis}`]: k } });
            },
        },
        {
            title: "Elastic ground",
            section: "Supports",
            fields: [
                { key: "on", label: "Under", options: names.spread ?? [] },
                { key: "per", label: "Stiffness by", options: ["area", "length"] },
                { key: "axis", label: "Direction", options: axes, first: axes[dim - 1] },
                { key: "k", label: "Stiffness (N/m³ by area, N/m² by length)", number: true, unit: "N/m³", first: "5e7" },
            ],
            make: (d, v) => {
                const k = number(v.k, v.per === "area" ? "N/m³" : "N/m²");
                return typeof k === "string" ? k : addTo(d, "springs", { on: v.on, per: v.per, k: { [`u${v.axis}`]: k } });
            },
        },
        {
            title: "Added mass",
            section: "Loads",
            fields: [
                { key: "on", label: "On", options: names.spread ?? [] },
                { key: "per", label: "Mass by", options: ["area", "length"] },
                { key: "m", label: "Mass (kg/m² by area, kg/m by length)", number: true, unit: "kg/m²", first: "100" },
            ],
            make: (d, v) => {
                const [key, unit] = v.per === "area" ? ["mPerArea", "kg/m²"] : ["mPerLength", "kg/m"];
                const m = number(v.m, unit);
                return typeof m === "string" ? m : addTo(d, "masses", { on: v.on, [key]: m });
            },
        },
        {
            title: "Pressure on shells",
            section: "Loads",
            fields: [{ key: "elements", label: "Elements", options: elements }, { key: "p", label: "Pressure", number: true, unit: "Pa", first: "1 kPa" }, loadCase],
            make: (d, v) => {
                const p = number(v.p, "Pa");
                return typeof p === "string" ? p : addTo(d, "loads", withCase({ elements: v.elements, p }, v.case));
            },
        },
        {
            title: dim === 2 ? "Pressure on the edges" : "Pressure on the faces of solids",
            section: "Loads",
            fields: [{ key: "boundary", label: "Between the nodes", options: dim === 2 ? nodes : nodes.filter((n) => !names.thin?.includes(n)) }, { key: "p", label: "Pressure", number: true, unit: "Pa", first: "1 kPa" }, loadCase],
            make: (d, v) => {
                const p = number(v.p, "Pa");
                return typeof p === "string" ? p : addTo(d, "loads", withCase({ boundary: v.boundary, p }, v.case));
            },
        },
        {
            title: "Force on nodes",
            section: "Loads",
            fields: [
                { key: "nodes", label: "Nodes", options: nodes },
                { key: "axis", label: "Direction", options: axes, first: axes[dim - 1] },
                { key: "f", label: "Force on each node", number: true, unit: "N", first: "-1 kN" },
                loadCase,
            ],
            make: (d, v) => {
                const f = number(v.f, "N");
                return typeof f === "string" ? f : addTo(d, "loads", withCase({ nodes: v.nodes, [`f${v.axis}`]: f }, v.case));
            },
        },
        {
            title: "Load along edges",
            section: "Loads",
            fields: [
                { key: "on", label: "Edges", options: names.lines ?? [] },
                { key: "axis", label: "Direction", options: axes, first: axes[dim - 1] },
                { key: "q", label: "Force per length", number: true, unit: "N/m", first: "-1 kN/m" },
                loadCase,
            ],
            make: (d, v) => {
                const q = number(v.q, "N/m");
                return typeof q === "string" ? q : addTo(d, "loads", withCase({ on: v.on, per: "length", [`q${v.axis}`]: q }, v.case));
            },
        },
        {
            title: "Load along bars",
            section: "Loads",
            fields: [
                { key: "elements", label: "Bars", options: elements },
                { key: "axis", label: "Direction", options: axes, first: axes[dim - 1] },
                { key: "q", label: "Force per length", number: true, unit: "N/m", first: "-1 kN/m" },
                loadCase,
            ],
            make: (d, v) => {
                const q = number(v.q, "N/m");
                return typeof q === "string" ? q : addTo(d, "loads", withCase({ elements: v.elements, [`q${v.axis}`]: q }, v.case));
            },
        },
        {
            title: "Own weight",
            section: "Loads",
            fields: [{ key: "elements", label: "Elements", options: elements }, loadCase],
            make: (d, v) => addTo(d, "loads", withCase({ gravity: dim === 2 ? [0, -9.81] : [0, 0, -9.81], ...(v.elements === "all" ? {} : { elements: v.elements }) }, v.case)),
        },
        {
            title: "Load case",
            section: "Load cases and combinations",
            fields: [
                { key: "name", label: "Name", first: "" },
                { key: "type", label: "Kind", options: ["permanent", "variable"] },
            ],
            make: (d, v) => nameProblem(d, "loadCases", v.name) || addTo(d, "loadCases", { type: v.type }, v.name),
        },
        {
            title: "Combination",
            section: "Load cases and combinations",
            fields: [{ key: "name", label: "Name", first: "" }],
            make: (d, v) => {
                if (casesOf(d).length === 0) return "The loads have no cases to combine: give each one its case";
                return v.name ? addTo(d, "combinations", { name: v.name, factors: Object.fromEntries(casesOf(d).map((name) => [name, 1])) }) : "Write a name";
            },
        },
        {
            title: "Combinations of EN 1990",
            section: "Load cases and combinations",
            fields: [{ key: "rule", label: "Rule", options: RULES }],
            make: (d, v) => addTo(d, "combinations", { rule: v.rule }),
        },
        {
            title: "Table in time",
            section: "Functions of time",
            fields: [
                { key: "name", label: "Name", first: "" },
                { key: "table", label: "The time (s) and the value: two columns, as they are copied from a spreadsheet", table: true, first: "" },
            ],
            make: (d, v) => {
                const table = readTable(v.table);
                return nameProblem(d, "functions", v.name) || (typeof table === "string" ? table : addTo(d, "functions", { type: "table", ...table } as unknown as Json, v.name));
            },
        },
    ];
    // the results kept at every step of an analysis in time: what a FEM Results node gives as a history
    const analysis = typeof data.analysis === "string" ? data.analysis : (data.analysis as { type?: unknown } | undefined)?.type;
    if (analysis === "transient" || analysis === "harmonic") {
        const history = (title: string, key: "nodes" | "elements", label: string, options: string[], fields: string[]): AddKind => ({
            title,
            section: "Output",
            fields: [
                { key, label, options },
                { key: "field", label: "Result", options: fields },
            ],
            make: (d, v) => {
                const output = (typeof d.output === "object" && d.output !== null ? d.output : {}) as Record<string, Json>;
                const before = Array.isArray(output.history) ? output.history : [];
                return { ...d, output: { ...output, history: [...before, { [key]: v[key], fields: [v.field] }] } } as Data;
            },
        });
        if (names.sets.length > 0) {
            kinds.push(
                history("History of a displacement", "nodes", "Nodes", names.sets, [
                    ...(dim === 2 ? ["uy", "ux", "rz"] : ["uz", "ux", "uy", "rx", "ry", "rz"]),
                    ...axes.flatMap((axis) => [`v${axis}`, `a${axis}`]),
                ]),
            );
        }
        if (names.groups.length > 0) {
            kinds.push(history("History of a force or a stress", "elements", "Elements", names.groups, ["N", "Vy", "Vz", "T", "My", "Mz", "vonMises", "vonMisesTop", "vonMisesBottom", "Nx", "Ny", "Mx"]));
        }
    }
    const structural = data.problem === "structural" || data.problem === "thermomechanical";
    const all = structural ? kinds : kinds.filter((k) => ["Materials", "Sections", "Assignment to the elements"].includes(k.section));
    return all.filter((k) => k.fields.every((f) => f.key !== "on" || f.options!.length > 0));
};

// Those that act on a group, which is not asked
export const addKindsOf = (data: Data, names: Names, dim: number, group: string): AddKind[] =>
    addKinds(data, names, dim).flatMap((kind) => {
        const target = kind.fields.find((f) => (TARGETS as readonly string[]).includes(f.key));
        if (!target?.options?.includes(group)) return [];
        // (lines have no area)
        const fields = kind.fields.filter((f) => f !== target).map((f) => (f.key === "per" && names.lines?.includes(group) ? { ...f, options: ["length"] } : f));
        return [{ ...kind, fields, make: (d, v) => kind.make(d, { ...v, [target.key]: group }) }];
    });

// ------------------------------------------------------------------ differences

export interface Difference {
    path: string;
    // undefined: it was not there, or it is not any more
    before?: Json;
    after?: Json;
}

const same = (a: unknown, b: unknown): boolean => {
    if (a === b) return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => own(b, key) && same((a as Data)[key], (b as Data)[key]));
};
const flatList = (v: unknown): boolean => Array.isArray(v) && v.every((x) => isScalar(x as Json));

// What changed between two data. The paths are those of the later one, but for what it does not have
export const differencesOf = (before: Json | Data, after: Json | Data, path = ""): Difference[] => {
    if (same(before, after)) return [];
    const [a, b] = [before as Json, after as Json];
    const objects = [a, b].every((v) => typeof v === "object" && v !== null && !flatList(v));
    if (!objects || Array.isArray(a) !== Array.isArray(b)) return [{ path, before: a, after: b }];
    if (Array.isArray(a) && Array.isArray(b)) {
        // (one added or taken away in the middle does not make all the later ones different)
        let [start, end] = [0, 0];
        while (start < Math.min(a.length, b.length) && same(a[start], b[start])) start++;
        while (end < Math.min(a.length, b.length) - start && same(a[a.length - 1 - end], b[b.length - 1 - end])) end++;
        const [left, right] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
        const common = Math.min(left.length, right.length);
        const at = (i: number) => `${path}[${start + i}]`;
        return [
            ...right.slice(0, common).flatMap((v, i) => differencesOf(left[i], v, at(i))),
            ...left.slice(common).map((v, i) => ({ path: at(common + i), before: v })),
            ...right.slice(common).map((v, i) => ({ path: at(common + i), after: v })),
        ];
    }
    const [x, y] = [a as Record<string, Json>, b as Record<string, Json>];
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((key) => {
        const inside = path ? `${path}.${key}` : key;
        if (!own(y, key)) return [{ path: inside, before: x[key] }];
        if (!own(x, key)) return [{ path: inside, after: y[key] }];
        return differencesOf(x[key], y[key], inside);
    });
};

// the unit of a difference, that of its value
export const unitOfDifference = (d: Difference, after?: unknown): string => ([d.before, d.after].some((v) => typeof v === "number") ? unitIn(after, d.path) : "");
