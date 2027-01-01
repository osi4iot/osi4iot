// The tree with which the data of a FEM model are given, that of the problemtype femgo of GiD: what each of its options asks
// for, on which parts of the geometry, and the datum of go.fem that it makes, which is the one that femgo makes of a project
// of GiD. The same options show the data there are: one that was made in another way, and that the fields of its option
// cannot say, is shown by its values.
import type { FemModelSummary } from "./femModelsApi";
import { Json, isScalar, scalarText } from "./modelData";
import { Data, Names, addTo, casesOf, dofsOf, heldBy, holding, nameProblem, readQuantity, removeAt, same, setAt, unitsFor } from "./modelEdit";
import { ModelGroup, TARGETS, groupsOf } from "./modelGroups";
import { CadMeshing, Geometry, GeometryEntity, GeometryRef, PartKind, namesOfGeometry, removeGroup, tagsOf, withEntry } from "./modelMesh";
import { parameterIn } from "./modelParameters";
import { asTable, readTable, tableText } from "./timeTable";

export type Values = Record<string, string>;
type Item = Record<string, Json>;
// what the elements of a model are
export type Family = "bars" | "shells" | "membranes" | "plane" | "revolution" | "solids";

export interface TreeContext {
    data: Data;
    names: Names;
    dim: number;
    mechanics: boolean;
    heat: boolean;
    revolution: boolean;
    // of the analysis
    type: string;
    nonlinear: boolean;
    plastic: boolean;
    families: Set<Family>;
    barType: string;
    // only drawn: nothing is counted yet
    drawn: boolean;
    groups: ModelGroup[];
    // the kinds of parts of each group, and those of the parts that have elements of the model
    kinds: Map<string, PartKind[]>;
    withElements: Set<PartKind>;
    // of a CAD file: what each part is depends on its properties, and the mesh is made of those that have them
    cad: CadParts | null;
    // the method of an analysis in time
    method: string;
}
interface CadParts {
    // what "all" is: its solids or, if it has none, its surfaces, or its lines
    whole: Family;
    parts: Map<string, { kind: PartKind; tags: number[] }>;
    // the surfaces that have shells or membranes
    sheets: Set<number>;
}

export interface TreeField {
    key: string;
    label: string;
    // held: a degree of freedom, free when it is empty; vector: three numbers; flag: "1" or ""
    // surface: a group of surfaces, or those that are clicked (NEW_PARTS); table: one in time
    kind?: "number" | "held" | "vector" | "flag" | "choice" | "text" | "surface" | "table";
    unit?: string;
    first?: string | ((c: TreeContext) => string);
    options?: (c: TreeContext) => [value: string, label: string][];
    // another text can be written too, with the names of a table to suggest
    free?: boolean;
    table?: "materials" | "profiles";
    show?: (v: Values, c: TreeContext, on: PartKind | null) => boolean;
    // what is kept is calculated with it: it cannot be a parameter
    computed?: boolean;
}

export interface TreeOption {
    // its name in the data of GiD; "" when GiD has not it
    n: string;
    title: string;
    container: Container;
    // the list of the data where it is, or the object with its names
    root: string;
    named?: boolean;
    // the key with what it acts on, when others that it has could be taken for it
    target?: string;
    // the parts on which it is given; none: it is of the whole model
    on: PartKind[];
    // the elements that it is for: they must be there. ofElements: what it names is elements, and not only parts of them
    families?: Family[];
    ofElements?: boolean;
    // it is given on the sides of the body: its faces, and in 2D its edges
    sides?: boolean;
    // the groups that a datum names when it acts on several, and the name of those that are made for it
    targets?: (item: Item) => string[];
    groupTitle?: string;
    // the keys of a datum that its fields say; the others stay as they are
    owns: string[];
    show: (c: TreeContext) => boolean;
    fields: TreeField[];
    // (a wrong value is thrown, as WrongValue)
    make: (v: Values, c: TreeContext, target: Json, on: PartKind | null) => Item[] | Json;
    is: (item: Item, c: TreeContext) => boolean;
    // null: its fields cannot say it
    read: (item: Json, c: TreeContext) => Values | null;
    help: string;
}

export const CONTAINERS = ["Properties", "Constraints", "Masses", "Loads", "Contact", "Load cases", "Combinations", "Time functions"] as const;
export type Container = (typeof CONTAINERS)[number];
// the data of each container, also those that no option takes
export const ROOTS: Record<Container, string[]> = {
    Properties: ["properties", "lineHinges", "materials", "sections"],
    Constraints: ["supports", "springs", "temperatures", "voltages"],
    Masses: ["masses"],
    Loads: ["loads", "chambers", "initial"],
    Contact: ["contacts"],
    "Load cases": ["loadCases"],
    Combinations: ["combinations"],
    "Time functions": ["functions"],
};

const isObject = (v: unknown): v is Item => typeof v === "object" && v !== null && !Array.isArray(v);
const keysOf = (v: unknown): string[] => (isObject(v) ? Object.keys(v) : []);

// ------------------------------------------------------------------ the model

const FAMILIES: [RegExp, Family][] = [
    [/^(FRAME|TRUSS|CABLE|BAR)/, "bars"],
    [/^SHELL/, "shells"],
    [/^MEMBRANE/, "membranes"],
    [/^(TR|QU)\d/, "plane"],
    [/^(TETRA|HEXA|WEDGE|PYRA)/, "solids"],
];
const familyOf = (type: string, revolution: boolean): Family | undefined => {
    const family = FAMILIES.find(([of]) => of.test(type))?.[1];
    return family === "plane" && revolution ? "revolution" : family;
};
const barType = (type: string): string => (/^(TRUSS|BAR)/.test(type) ? "truss" : /^CABLE/.test(type) ? "cable" : "frame");
const KIND_OF: Record<Family, PartKind> = { bars: "edges", shells: "faces", membranes: "faces", plane: "faces", revolution: "faces", solids: "solids" };

const partsOf = (g: ModelGroup, withElements: Set<PartKind>): PartKind[] => {
    const out: PartKind[] = [];
    if (g.elements) {
        if (g.measure?.length) out.push("edges");
        if (g.measure?.area && !g.measure.volume) out.push("faces");
        if (g.measure?.volume) out.push("solids");
        if (out.length === 0) out.push(...withElements);
    }
    if (g.lines) out.push("edges");
    if (g.faces) out.push("faces");
    return out.length > 0 ? [...new Set(out)] : g.nodes || g.path.startsWith("sets.") ? ["points"] : [];
};

// (one that the drawing does not have yet is in the recipe)
const cadParts = (data: Data, geometry: Geometry, recipe?: CadMeshing): CadParts => {
    const whole: Family = recipe?.element ? (familyOf(recipe.element, false) ?? "solids") : geometry.solids?.length ? "solids" : geometry.faces?.length || !geometry.edges?.length ? "shells" : "bars";
    const parts = new Map(Object.entries(geometry.groups ?? {}).map(([name, { kind, tags }]) => [name, { kind, tags }]));
    Object.entries(recipe?.groups ?? {}).forEach(([name, g]) => parts.set(name, tagsOf(g)));
    const sheets = new Set<number>();
    itemsOf(data.properties).forEach((p) => {
        const names = namesIn(p.elements);
        if (whole === "shells" && (names.length === 0 || names.includes("all"))) geometry.faces?.forEach((f) => sheets.add(f.tag));
        names.forEach((name) => parts.get(name)?.kind === "faces" && parts.get(name)?.tags.forEach((tag) => sheets.add(tag)));
    });
    return { whole, parts, sheets };
};
const itemsOf = (v: unknown): Item[] => (Array.isArray(v) ? v.filter(isObject) : []);
const FAMILY_OF: Record<PartKind, Family[]> = { points: [], edges: ["bars"], faces: ["shells"], solids: ["solids"] };
const cadFamilies = (item: Item, cad: CadParts): Family[] => {
    const own = typeof item.elemType === "string" ? familyOf(item.elemType, false) : undefined;
    if (own) return [own];
    const names = namesIn(item.elements);
    return names.length === 0 || names.includes("all") ? [cad.whole] : [...new Set(names.flatMap((name) => FAMILY_OF[cad.parts.get(name)?.kind ?? "points"]))];
};

const analysisPart = (data: Data) => {
    const analysis = isObject(data.analysis) ? data.analysis : {};
    const problem = typeof data.problem === "string" ? data.problem : "structural";
    return {
        data,
        type: typeof data.analysis === "string" ? data.analysis : typeof analysis.type === "string" ? analysis.type : "static",
        method: typeof analysis.method === "string" ? analysis.method : "direct",
        revolution: data.planeType === "axisymmetric",
        mechanics: problem === "structural" || problem === "thermomechanical",
        heat: problem === "thermal" || problem === "thermomechanical",
        nonlinear: analysis.geometry === "nonlinear",
        plastic: itemsOf(data.properties).some((p) => "plasticHinges" in p || "plasticity" in p),
    };
};
// the same model with other data of its analysis
export const withData = (c: TreeContext, data: Data): TreeContext => ({ ...c, ...analysisPart(data) });

export const contextOf = (data: Data, s: FemModelSummary, names: Names, geometry?: Geometry, recipe?: CadMeshing): TreeContext => {
    const part = analysisPart(data);
    const cad = geometry?.from === "cad" ? cadParts(data, geometry, recipe) : null;
    const families = new Set(cad ? itemsOf(data.properties).flatMap((p) => cadFamilies(p, cad)) : Object.keys(s.types ?? {}).flatMap((t) => familyOf(t, part.revolution) ?? []));
    if (cad && families.size === 0) families.add(cad.whole);
    // (one that does not say its types can have any)
    const withElements = new Set<PartKind>(!cad && families.size > 0 ? [...families].map((f) => KIND_OF[f]) : ["edges", "faces", "solids"]);
    const groups = groupsOf(s);
    const kinds = new Map(groups.map((g) => [g.name, partsOf(g, withElements)]));
    if (geometry) Object.entries(geometry.groups ?? {}).forEach(([name, { kind }]) => kinds.set(name, [kind]));
    Object.entries(recipe?.groups ?? {}).forEach(([name, g]) => kinds.set(name, [tagsOf(g).kind]));
    return {
        ...part, names, families, groups, kinds, withElements, cad,
        drawn: s.unmeshed === true,
        barType: cad ? "frame" : barType(Object.keys(s.types ?? {}).find((t) => familyOf(t, false) === "bars") ?? "FRAME"),
        dim: s.dim ?? 3,
    };
};
// with the groups that are being made
export const withParts = (c: TreeContext, made: Record<string, { kind: PartKind; tags: number[] }>): TreeContext => ({
    ...c,
    kinds: new Map([...c.kinds, ...Object.entries(made).map(([name, { kind }]): [string, PartKind[]] => [name, [kind]])]),
    cad: c.cad && { ...c.cad, parts: new Map([...c.cad.parts, ...Object.entries(made)]) },
});

// What a datum acts on, and the key that says it
export const targetOf = (item: Json, option?: TreeOption): { key: string; value: Json } | null => {
    if (!isObject(item)) return null;
    const key = option?.target ?? TARGETS.find((k) => k in item);
    return key && key in item ? { key, value: item[key] } : null;
};
const namesIn = (v: Json | undefined): string[] => (typeof v === "string" ? [v] : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : []);

const familiesAt = (item: Item, c: TreeContext): Family[] => {
    if (c.cad) return cadFamilies(item, c.cad);
    if (typeof item.elemType === "string") return [familyOf(item.elemType, c.revolution)].filter((f) => f !== undefined);
    const names = namesIn(item.elements);
    if (c.families.size === 1 || names.length === 0 || names.includes("all")) return [...c.families];
    const kinds = new Set(names.flatMap((name) => c.kinds.get(name) ?? []));
    return [...c.families].filter((f) => kinds.has(KIND_OF[f]));
};
const isOf = (item: Item, c: TreeContext, ...families: Family[]): boolean => families.includes(familiesAt(item, c)[0]);

// ------------------------------------------------------------------ values

export class WrongValue extends Error {}

export const numberOf = (v: Values, key: string, unit: string, label: string): Json | undefined => {
    const text = (v[key] ?? "").trim();
    if (text === "") return undefined;
    if (parameterIn(text)) return text;
    const value = readQuantity(text, unit);
    if (value === null) throw new WrongValue(`${label}: write a number${unitsFor(unit).length > 0 ? `, in ${unitsFor(unit).join(", ")}` : ""}`);
    return value;
};
export const needed = (v: Values, key: string, unit: string, label: string): Json => {
    const value = numberOf(v, key, unit, label);
    if (value === undefined) throw new WrongValue(`${label}: it is missing`);
    return value;
};
const positive = (v: Values, key: string, unit: string, label: string): Json => {
    const value = needed(v, key, unit, label);
    if (typeof value === "number" && value <= 0) throw new WrongValue(`${label} must be greater than 0`);
    return value;
};
const vectorOf = (v: Values, key: string, label: string, size = 3): number[] | undefined => {
    const text = (v[key] ?? "").trim();
    if (text === "") return undefined;
    const parts = text.split(/[\s,;]+/).map(Number);
    if (parts.length !== size || parts.some((x) => !Number.isFinite(x))) throw new WrongValue(`${label}: write ${size === 2 ? "two" : "three"} numbers, with commas between them`);
    return parts;
};
// those that are neither empty nor 0
const components = (v: Values, fields: TreeField[], rename = (key: string) => key): Item =>
    Object.fromEntries(
        fields.flatMap((f) => {
            const value = numberOf(v, f.key, f.unit ?? "", f.label);
            return value === undefined || value === 0 ? [] : [[rename(f.key), value]];
        }),
    );
const some = (item: Item, what: string): Item => {
    if (Object.keys(item).length === 0) throw new WrongValue(`Give ${what}`);
    return item;
};
const chosen = (v: Values, key: string, what: string): string => {
    if (!v[key]) throw new WrongValue(what);
    return v[key];
};

const textAt = (item: Item, key: string): string | null => {
    const v = item[key];
    return v === undefined ? "" : typeof v === "number" || parameterIn(v) ? scalarText(v) : null;
};
// the texts of some keys; null if one is neither a number nor a parameter
const textsOf = (item: Item, keys: string[], rename = (key: string) => key): Values | null => {
    const out: Values = {};
    for (const key of keys) {
        const text = textAt(item, key);
        if (text === null) return null;
        out[rename(key)] = text || "0";
    }
    return out;
};
const vectorText = (v: Json | undefined, size = 3): string | null => (v === undefined ? "" : Array.isArray(v) && v.length === size && v.every((x) => typeof x === "number") ? v.join(", ") : null);

// ------------------------------------------------------------------ fields that several options have

const number = (key: string, label: string, unit = "", first = "", show?: TreeField["show"]): TreeField => ({ key, label, kind: "number", unit, first, show });
const computed = (field: TreeField): TreeField => ({ ...field, computed: true });
const choice = (key: string, label: string, options: [string, string][], show?: TreeField["show"]): TreeField => ({ key, label, kind: "choice", first: options[0][0], options: () => options, show });
const spatial = (_: Values, c: TreeContext): boolean => c.dim === 3;
const named = (root: string) => (c: TreeContext): [string, string][] => keysOf(c.data[root]).map((name) => [name, name]);

const isVarying = (c: TreeContext): boolean => ["transient", "thermalTransient", "thermomechanical"].includes(c.type);
const CASE: TreeField = { key: "case", label: "Load case", kind: "choice", free: true, options: (c) => casesOf(c.data).map((x) => [x, x]), show: (_, c) => ["static", "buckling"].includes(c.type) };
const FUNCTION: TreeField = { key: "function", label: "Time function", kind: "choice", options: (c) => [["", "None"], ...named("functions")(c)], show: (_, c) => isVarying(c) };
const FOLLOWER: TreeField = { key: "follower", label: "Follower", kind: "flag", show: (_, c) => c.nonlinear && ["static", "transient"].includes(c.type) };
const FIXED: TreeField = { key: "fixed", label: "Constant load", kind: "flag", show: (_, c) => c.type === "buckling" || (c.type === "static" && (c.nonlinear || c.plastic)) };
const withCase = (v: Values, load: Item): Item => ({
    ...load,
    ...(v.case ? { case: v.case } : {}),
    ...(v.function ? { function: v.function } : {}),
    ...(v.follower ? { follower: true } : {}),
    ...(v.fixed ? { fixed: true } : {}),
});
const readCase = (item: Item): Values | null => {
    const text = (key: string) => (item[key] === undefined ? "" : typeof item[key] === "string" ? (item[key] as string) : null);
    const [name, of] = [text("case"), text("function")];
    return name === null || of === null ? null : { case: name, function: of, follower: item.follower === true ? "1" : "", fixed: item.fixed === true ? "1" : "" };
};

const AXES: TreeField[] = [
    { key: "axes", label: "Axes", kind: "choice", first: "global", options: (c) => [["global", "Global"], ["angle", "Turned about Z"], ...(c.dim === 3 ? ([["vectors", "By vectors"]] as [string, string][]) : [])] },
    number("angle", "Angle about Z (°)", "", "0", (v) => v.axes === "angle"),
    { key: "axis_x", label: "Local x (x, y, z)", kind: "vector", first: "1, 0, 0", show: (v, c) => c.dim === 3 && v.axes === "vectors" },
    { key: "axis_y", label: "Local y (x, y, z)", kind: "vector", first: "0, 1, 0", show: (v, c) => c.dim === 3 && v.axes === "vectors" },
];
const axesOf = (v: Values): Item => {
    if (v.axes === "angle") return { angle: needed(v, "angle", "", "Angle about Z") };
    if (v.axes !== "vectors") return {};
    const [x, y] = [vectorOf(v, "axis_x", "Local x"), vectorOf(v, "axis_y", "Local y")];
    if (!x || !y) throw new WrongValue("Give Local x and Local y");
    return { axes: { x, y } };
};
const readAxes = (item: Item): Values | null => {
    if ("axes" in item) {
        const [x, y] = isObject(item.axes) ? [vectorText(item.axes.x), vectorText(item.axes.y)] : [null, null];
        return x && y && !("angle" in item) ? { axes: "vectors", angle: "0", axis_x: x, axis_y: y } : null;
    }
    const angle = textAt(item, "angle");
    return angle === null ? null : { axes: angle ? "angle" : "global", angle: angle || "0" };
};

const DIRECTION = (automatic: string, towards: string, first: string, show?: TreeField["show"]): TreeField[] => [
    choice("axes", automatic, [["automatic", "Automatic"], ["direction", "By a direction"]], show),
    { key: "orientation", label: towards, kind: "vector", first, show: (v, c, on) => v.axes === "direction" && (show?.(v, c, on) ?? true) },
];
const directionOf = (v: Values): Item => {
    if (v.axes !== "direction") return {};
    const orientation = vectorOf(v, "orientation", "The direction");
    if (!orientation) throw new WrongValue("Give the direction: a vector x, y, z");
    return { orientation };
};
const readDirection = (item: Item): Values | null => {
    const text = vectorText(item.orientation);
    return text === null ? null : { axes: text ? "direction" : "automatic", ...(text ? { orientation: text } : {}) };
};

// ------------------------------------------------------------------ contact

// whether a surface is of shells: the contact is with their elements, and not with the faces of a body
const ofSheets = (name: string, c: TreeContext): boolean => {
    if (c.dim !== 3) return false;
    const of = c.cad?.parts.get(name);
    if (of) return of.kind === "faces" && of.tags.length > 0 && of.tags.every((tag) => c.cad?.sheets.has(tag));
    const g = c.groups.find((x) => x.name === name);
    return (g?.elements ?? 0) > 0 && !g?.measure?.volume && c.kinds.get(name)?.includes("faces") === true;
};
export const surfacesOf = (c: TreeContext): string[] => [...c.kinds].filter(([, kinds]) => kinds.includes(c.dim === 2 ? "edges" : "faces")).map(([name]) => name);
const bodies = (c: TreeContext): [string, string][] => [["", "Any"], ...[...c.kinds].filter(([name, kinds]) => kinds.includes(c.dim === 2 ? "faces" : "solids") && !ofSheets(name, c)).map(([name]): [string, string] => [name, name])];
const conductanceOf = (text: string): Json | undefined => {
    const given = text.trim();
    if (given === "") return undefined;
    if (parameterIn(given)) return given;
    const rows = given.split(/[;\n]/).filter((row) => row.trim() !== "").map((row) => row.trim().split(/\s+/).map(Number));
    if (rows.some((row) => row.some((x) => !Number.isFinite(x)))) throw new WrongValue("Conductance: write a number, or a table: pressure h; pressure h");
    if (rows.length === 1 && rows[0].length === 1) {
        if (rows[0][0] <= 0) throw new WrongValue("The conductance must be greater than 0");
        return rows[0][0];
    }
    if (rows.some((row) => row.length !== 2)) throw new WrongValue("Each row of the conductance is a pressure and its h: 0 100; 1e6 5000");
    return rows;
};

const MATERIAL: TreeField = { key: "material", label: "Material", kind: "choice", options: named("materials") };
const materialOf = (v: Values): Item => ({ material: chosen(v, "material", "Choose its material, one of Materials") });
const join = (...parts: (Values | null)[]): Values | null => (parts.includes(null) ? null : Object.assign({}, ...parts));
const names = (item: Item, key: string): Values | null => (item[key] === undefined ? { [key]: "" } : typeof item[key] === "string" ? { [key]: item[key] as string } : null);

// ------------------------------------------------------------------ the options

const SPRINGS = (["points", "edges", "faces"] as const).flatMap((on) =>
    ["ux", "uy", "uz", "rx", "ry", "rz"].map((d): TreeField => {
        const [moves, turns] = { points: ["N/m", "N·m/rad"], edges: ["N/m²", "N·m/rad per m"], faces: ["N/m³", "N·m/rad per m²"] }[on];
        const unit = d[0] === "u" ? moves : turns;
        return number(`${{ points: "", edges: "line_", faces: "surface_" }[on]}k${d}`, `k ${d} (${unit})`, unit, "0", (_, c, kind) => kind === on && dofsOf(c.dim).includes(d) && (c.names.allDofs ?? [d]).includes(d));
    }),
);
const PREFIX: Partial<Record<PartKind, string>> = { points: "", edges: "line_", faces: "surface_" };
// how a datum is spread over the parts that have it
export const spreadOf = (item: Json): PartKind | null => (!isObject(item) ? null : "nodes" in item ? "points" : item.per === "length" || "mPerLength" in item ? "edges" : item.per === "area" || "mPerArea" in item ? "faces" : null);

const FORCES = [number("fx", "Fx (N)", "N", "0"), number("fy", "Fy (N)", "N", "0"), number("fz", "Fz (N)", "N", "0", spatial)];
const turns = (d: string): TreeField["show"] => (_, c) => dofsOf(c.dim).includes(d) && (c.names.allDofs ?? [d]).includes(d);
const MOMENTS = [number("mx", "Mx (N·m)", "N·m", "0", turns("rx")), number("my", "My (N·m)", "N·m", "0", turns("ry")), number("mz", "Mz (N·m)", "N·m", "0", turns("rz"))];
const LOADS = (unit: string, show: NonNullable<TreeField["show"]> = () => true): TreeField[] => ["x", "y", "z"].map((a) => number(`q${a}`, `q${a} (${unit})`, unit, "0", (v, c, on) => show(v, c, on) && (a !== "z" || c.dim === 3)));
const OF_LOAD = ["case", "function", "follower", "fixed"];
const COMMON = [CASE, FUNCTION, FOLLOWER, FIXED];
const UNIFORM = (v: Values): boolean => v.kind !== "hydrostatic";
const LIQUID = (v: Values): boolean => v.kind === "hydrostatic";
const SURFACE: TreeField[] = [
    choice("kind", "Type", [["uniform", "Uniform"], ["hydrostatic", "Hydrostatic"]]),
    number("level", "Surface level (m)", "m", "", LIQUID),
    computed(number("rho", "Liquid ρ (kg/m³)", "kg/m³", "1000", LIQUID)),
    { key: "fluid", label: "Point in the liquid (x, y, z)", kind: "vector", show: LIQUID },
    number("p", "Pressure p (Pa)", "Pa", "0", UNIFORM),
    ...LOADS("Pa", UNIFORM),
];
const G = 9.81;
const tidy = (n: number): number => Number(n.toPrecision(12));
// (the pressure and the forces are two loads, as in GiD)
const surfaceLoads = (v: Values, c: TreeContext, key: "elements" | "boundary", target: Json): Item[] => {
    if (v.kind === "hydrostatic") {
        const rho = positive(v, "rho", "kg/m³", "Liquid ρ");
        if (typeof rho !== "number") throw new WrongValue("Liquid ρ cannot be a parameter");
        const fluid = vectorOf(v, "fluid", "Point in the liquid", c.dim);
        if (!fluid && key === "elements") throw new WrongValue("Give a point in the liquid: it tells on which side it is");
        return [withCase(v, { [key]: target, hydrostatic: { level: needed(v, "level", "m", "Surface level"), gamma: tidy(rho * G), ...(fluid ? { fluid } : {}) } })];
    }
    const p = components(v, [number("p", "Pressure p", "Pa")]);
    const q = components(v, LOADS("Pa"));
    some({ ...p, ...q }, "a pressure or a force");
    return [p, q].filter((x) => Object.keys(x).length > 0).map((x) => withCase(v, { [key]: target, ...x }));
};
const readSurface = (item: Item, c: TreeContext): Values | null => {
    if (!("hydrostatic" in item)) return join({ kind: "uniform" }, textsOf(item, ["p", "qx", "qy", "qz"]), readCase(item));
    const h = item.hydrostatic;
    if (!isObject(h)) return null;
    const [level, fluid] = [textAt(h, "level"), vectorText(h.fluid, c.dim)];
    const gamma = h.gamma ?? 9810;
    return level === null || fluid === null || typeof gamma !== "number" ? null : join({ kind: "hydrostatic", level, fluid, rho: String(tidy(gamma / G)) }, readCase(item));
};
const gravityOf = (v: Values, c: TreeContext): number[] => {
    const g = ["gx", "gy", "gz"].slice(0, c.dim).map((key) => numberOf(v, key, "", key) ?? 0);
    if (g.some((x) => typeof x !== "number")) throw new WrongValue("The gravity cannot be a parameter");
    if (g.every((x) => x === 0)) throw new WrongValue("Give the gravity");
    return g as number[];
};
const readGravity = (item: Item, c: TreeContext): Values | null => {
    const g = item.gravity;
    return Array.isArray(g) && g.length === c.dim && g.every((x) => typeof x === "number") ? join({ gx: "0", gy: "0", ...Object.fromEntries(g.map((x, i) => [["gx", "gy", "gz"][i], String(x)])) }, readCase(item)) : null;
};
const GRAVITY: TreeField[] = [
    computed(number("gx", "gx (m/s²)", "", "0")),
    computed(number("gy", "gy (m/s²)", "", "0")),
    computed(number("gz", "gz (m/s²)", "", "-9.81", spatial)),
];

const isPlastic = (v: Values): boolean => v.plasticity === "1";
// (the elements that follow it, in the analyses that do)
const PLASTICITY: TreeField[] = [
    { key: "plasticity", label: "Plasticity", kind: "flag", show: (v, c) => isPlastic(v) || (c.mechanics && (c.type === "static" || c.type === "thermomechanical" || (c.type === "transient" && c.method === "explicit"))) },
    number("fy", "fy (Pa); empty: the material's", "Pa", "", isPlastic),
    number("hardening", "Hardening H (Pa)", "Pa", "0", isPlastic),
    number("kinematic", "Its kinematic part (0 to 1)", "", "0", isPlastic),
];
const plasticityOf = (v: Values): Item => (isPlastic(v) ? { plasticity: components(v, PLASTICITY.slice(1)) } : {});
const readPlasticity = (item: Item): Values | null => {
    const p = item.plasticity === true ? {} : item.plasticity;
    if (p === undefined) return { plasticity: "" };
    return isObject(p) && Object.keys(p).every((key) => ["fy", "hardening", "kinematic"].includes(key)) ? join({ plasticity: "1", fy: "" }, textsOf(p, Object.keys(p))) : null;
};
const hasHinges = (v: Values, c: TreeContext): boolean => isFrame(v, c) && v.plasticHinges === "1";
const HINGES: TreeField[] = [
    { key: "plasticHinges", label: "Plastic hinges", kind: "flag", show: (v, c) => isFrame(v, c) && (hasHinges(v, c) || c.type === "static") },
    number("Mpz", "Mp z (N·m); empty: of the section", "N·m", "", hasHinges),
    number("Mpy", "Mp y (N·m); empty: of the section", "N·m", "", (v, c) => hasHinges(v, c) && c.dim === 3),
    number("hinge_hardening", "Hinge hardening", "", "0", hasHinges),
    number("capacity", "Rotation capacity (rad)", "rad", "", hasHinges),
];
const hingesOf = (v: Values, c: TreeContext): Item => {
    if (!hasHinges(v, c)) return {};
    const mp = components(v, [number("Mpz", "Mp z", "N·m"), ...(c.dim === 3 ? [number("Mpy", "Mp y", "N·m")] : [])], (key) => key[2]);
    return { plasticHinges: { ...(Object.keys(mp).length > 0 ? { Mp: mp } : {}), ...components(v, [number("hinge_hardening", "Hinge hardening")], () => "hardening"), ...components(v, [number("capacity", "Rotation capacity", "rad")]) } };
};
const readHinges = (item: Item): Values | null => {
    const h = item.plasticHinges;
    if (h === undefined) return { plasticHinges: "" };
    if (!isObject(h) || Object.keys(h).some((key) => !["Mp", "hardening", "capacity"].includes(key)) || (h.Mp !== undefined && !isObject(h.Mp))) return null;
    const mp = (h.Mp ?? {}) as Item;
    const [z, y, hardening, capacity] = [textAt(mp, "z"), textAt(mp, "y"), textAt(h, "hardening"), textAt(h, "capacity")];
    return z === null || y === null || hardening === null || capacity === null ? null : { plasticHinges: "1", Mpz: z, Mpy: y, hinge_hardening: hardening || "0", capacity };
};

const RELEASES: [string, string][] = [["none", "None"], ["hinge", "Hinge"], ["hinge_y", "Hinge about y"], ["hinge_z", "Hinge about z"], ["semirigid", "Semi-rigid"]];
const isFrame = (v: Values, c: TreeContext): boolean => c.mechanics && v.type === "frame";
const END = (end: "start" | "end", title: string): TreeField[] => [
    { ...choice(`release_${end}`, title, RELEASES, isFrame), options: (c) => (c.dim === 2 ? RELEASES.filter(([r]) => r !== "hinge_y" && r !== "hinge_z") : RELEASES) },
    ...["z", "y", "x"].map((a) => number(`k${a}_${end}`, `${title}: k r${a} (N·m/rad)`, "N·m/rad", "", (v, c) => isFrame(v, c) && v[`release_${end}`] === "semirigid" && (a === "z" || c.dim === 3))),
];
const releasesOf = (v: Values, c: TreeContext): Item => {
    const out: Item = {};
    for (const end of ["start", "end"]) {
        const how = v[`release_${end}`] ?? "none";
        if (how === "hinge") out[end] = c.dim === 3 ? ["ry", "rz"] : ["rz"];
        else if (how === "hinge_y" || how === "hinge_z") out[end] = [`r${how[6]}`];
        else if (how === "semirigid") {
            const k = Object.fromEntries(["x", "y", "z"].flatMap((a) => (numberOf(v, `k${a}_${end}`, "N·m/rad", `k r${a}`) === undefined ? [] : [[`r${a}`, needed(v, `k${a}_${end}`, "N·m/rad", `k r${a}`)]])));
            out[end] = some(k as Item, `the stiffness of some rotation of the ${end}`);
        }
    }
    return Object.keys(out).length > 0 ? { releases: out } : {};
};
const readReleases = (item: Item, c: TreeContext): Values | null => {
    if (!("releases" in item)) return { release_start: "none", release_end: "none" };
    if (!isObject(item.releases)) return null;
    const out: Values = {};
    for (const end of ["start", "end"]) {
        const r = item.releases[end];
        const list = typeof r === "string" ? [r] : r;
        if (list === undefined) out[`release_${end}`] = "none";
        else if (isObject(list)) {
            out[`release_${end}`] = "semirigid";
            for (const [d, k] of Object.entries(list)) {
                if (!/^r[xyz]$/.test(d) || isObject(k) || Array.isArray(k)) return null;
                out[`k${d[1]}_${end}`] = scalarText(k);
            }
        } else if (Array.isArray(list)) {
            const dofs = [...list].sort().join();
            const how = dofs === (c.dim === 3 ? "ry,rz" : "rz") ? "hinge" : dofs === "ry" ? "hinge_y" : dofs === "rz" ? "hinge_z" : null;
            if (!how) return null;
            out[`release_${end}`] = how;
        } else return null;
    }
    return out;
};

const sheet = (o: Pick<TreeOption, "n" | "title" | "help" | "show"> & { family: Family; thickness: string | null; axes: [string, string] | null; prestress?: boolean }): TreeOption => {
    const thickness = o.thickness === null ? [] : [number("thickness", "Thickness (m)", "m", o.thickness)];
    const prestress = o.prestress ? [number("prestress_warp", "Prestress, warp (N/m)", "N/m", "0"), number("prestress_weft", "Prestress, weft (N/m)", "N/m", "0")] : [];
    return {
        n: o.n, title: o.title, help: o.help, show: o.show, container: "Properties", root: "properties", on: [KIND_OF[o.family]], families: [o.family], ofElements: true,
        owns: ["material", "orientation", ...(o.thickness === null ? [] : ["thickness"]), ...(o.prestress ? ["prestress"] : ["plasticity"])],
        fields: [MATERIAL, ...thickness, ...(o.axes ? DIRECTION(o.axes[0], o.axes[1], "1, 0, 0") : []), ...prestress, ...(o.prestress ? [] : PLASTICITY)],
        make: (v, c, elements) => {
            const t = thickness.length > 0 ? numberOf(v, "thickness", "m", "Thickness") : undefined;
            if (typeof t === "number" && t <= 0) throw new WrongValue("Thickness must be greater than 0");
            const pre = prestress.map((f) => numberOf(v, f.key, "N/m", f.label) ?? 0);
            // (the surfaces of a CAD file are shells when they do not say another thing)
            return [{ elements, ...(c.cad && o.family === "membranes" ? { elemType: "MEMBRANE3" } : {}), ...materialOf(v), ...(t === undefined ? {} : { thickness: t }), ...(o.axes ? directionOf(v) : {}), ...(pre.some((x) => x !== 0) ? { prestress: pre } : {}), ...(o.prestress ? {} : plasticityOf(v)) }];
        },
        is: (item, c) => isOf(item, c, o.family),
        read: (item, c) => {
            if (!isObject(item) || (!o.axes && "orientation" in item)) return null;
            const t = textAt(item, "thickness");
            const pre = item.prestress;
            if (t === null || (t !== "" && thickness.length === 0) || (pre !== undefined && !(o.prestress && Array.isArray(pre) && pre.length === 2 && pre.every(isScalar)))) return null;
            const [warp, weft] = (pre ?? [0, 0]) as Json[];
            return join(names(item, "material"), { thickness: t, ...(c.dim === 3 && o.prestress ? { prestress_warp: scalarText(warp), prestress_weft: scalarText(weft) } : {}) }, o.axes ? readDirection(item) : {}, o.prestress ? {} : readPlasticity(item));
        },
    };
};

const CUSTOM = "Custom material";
const isCustom = (v: Values): boolean => v.usual === CUSTOM;
const isOrthotropic = (v: Values): boolean => isCustom(v) && v.kind === "orthotropic";
const SECTION_VALUES = [
    number("A", "A (m²)", "m²"), number("Iz", "Iz (m⁴)", "m⁴"), number("Iy", "Iy (m⁴)", "m⁴", "", spatial),
    number("J", "J (m⁴)", "m⁴", "", spatial), number("Zz", "Zz (m³)", "m³"), number("Zy", "Zy (m³)", "m³", "", spatial),
].map((f): TreeField => ({ ...f, show: (v, c, on) => v.shape === "none" && (f.show?.(v, c, on) ?? true) }));
const ofShape = (...shapes: string[]) => (v: Values): boolean => shapes.includes(v.shape);

const structural = (c: TreeContext): boolean => c.mechanics;
const ofMechanics = (_: Values, c: TreeContext): boolean => c.mechanics;
const thermal = (c: TreeContext): boolean => c.heat;
const always = (): boolean => true;
const has = (item: Item, ...keys: string[]): boolean => keys.some((key) => key in item);
const heatLoad = (o: Pick<TreeOption, "n" | "title" | "help" | "on" | "ofElements" | "sides"> & { key: string; target: string; fields: TreeField[] }): TreeOption => ({
    ...o, owns: [...o.fields.map((f) => f.key), ...OF_LOAD], container: "Loads", root: "loads", show: thermal, fields: [...o.fields, FUNCTION],
    is: (item) => o.key in item,
    make: (v, _, target) => [withCase(v, { [o.target]: target, ...Object.fromEntries(o.fields.map((f) => [f.key, needed(v, f.key, f.unit ?? "", f.label)])) })],
    read: (item) => (isObject(item) ? join(textsOf(item, o.fields.map((f) => f.key)), readCase(item)) : null),
});

export const OPTIONS: TreeOption[] = [
    {
        n: "bars", title: "Bars", owns: ["elemType", "material", "section", "orientation", "divisions", "releases", "plasticHinges", "prestress", "only"], container: "Properties", root: "properties", on: ["edges"], families: ["bars"], ofElements: true,
        help: "Frames (with bending), trusses (only axial force) or cables (only tension).",
        show: (c) => !c.revolution,
        fields: [
            { ...choice("type", "Type", [["frame", "Frame"], ["truss", "Truss"], ["cable", "Cable"]], (_, c) => c.mechanics), first: (c) => c.barType },
            number("prestress", "Prestress (N)", "N", "0", (v, c) => c.mechanics && v.type !== "frame"),
            MATERIAL,
            { key: "section", label: "Section", kind: "choice", options: named("sections") },
            ...DIRECTION("Section turned", "Height towards (x, y, z)", "0, 0, 1", (v, c) => isFrame(v, c) && c.dim === 3),
            ...END("start", "Start"),
            ...END("end", "End"),
            ...HINGES,
            number("divisions", "Internal divisions", "", "0", (v, c) => isFrame(v, c)),
            choice("only", "Works in", [["both", "Tension and compression"], ["tension", "Tension"], ["compression", "Compression"]], (v, c) => c.mechanics && v.type === "truss"),
        ],
        make: (v, c, elements) => {
            const divisions = numberOf(v, "divisions", "", "Internal divisions");
            const of = v.type === "cable" ? "CABLE3D" : `${v.type === "truss" ? "TRUSS" : "FRAME"}${c.dim}D`;
            if (of === "CABLE3D" && c.dim === 2) throw new WrongValue("Cables are in 3D models");
            return [
                {
                    elements,
                    // (as: one that does not say it is what the mesh says)
                    ...(v.as === v.type ? {} : { elemType: of }),
                    ...materialOf(v),
                    section: chosen(v, "section", "Choose its section, one of Sections"),
                    ...(v.type === "frame" ? { ...(c.dim === 3 ? directionOf(v) : {}), ...(divisions ? { divisions } : {}), ...releasesOf(v, c), ...hingesOf(v, c) } : components(v, [number("prestress", "Prestress", "N")])),
                    ...(v.type === "truss" && v.only !== "both" && v.only ? { only: v.only } : {}),
                },
            ];
        },
        is: (item, c) => isOf(item, c, "bars"),
        read: (item, c) => {
            if (!isObject(item)) return null;
            const type = typeof item.elemType === "string" ? barType(item.elemType) : c.barType;
            const [prestress, divisions] = [textAt(item, "prestress"), textAt(item, "divisions")];
            if (prestress === null || divisions === null) return null;
            return join({ type, as: "elemType" in item ? "" : type, prestress: prestress || "0", divisions: divisions || "0", only: typeof item.only === "string" ? item.only : "both" }, names(item, "material"), names(item, "section"), readDirection(item), readReleases(item, c), readHinges(item));
        },
    },
    sheet({ n: "shells", title: "Shells", family: "shells", thickness: "0.01", axes: ["Local x", "x towards (x, y, z)"], show: (c) => c.dim === 3, help: "Walls, slabs and plates: surfaces with a thickness." }),
    sheet({ n: "membranes", title: "Membranes", family: "membranes", thickness: "0.001", axes: ["Warp", "Warp towards (x, y, z)"], prestress: true, show: (c) => c.mechanics && c.dim === 3, help: "Fabrics: they only pull, and wrinkle or go slack. With a static analysis, geometry nonlinear." }),
    {
        n: "line_hinges", title: "Line hinges of shells", owns: ["k", "elements"], container: "Properties", root: "lineHinges", on: ["edges"], families: ["shells"], target: "nodes",
        help: "Along these lines the shells of one side turn freely about the line relative to those of the other.",
        show: (c) => c.mechanics && c.dim === 3,
        fields: [number("k", "k (N·m/rad per m)", "", "0"), { key: "leaf", label: "Shells that turn (group)", kind: "choice", options: (c) => [["", "Any"], ...c.groups.filter((g) => c.kinds.get(g.name)?.includes("faces")).map((g): [string, string] => [g.name, g.name])] }],
        make: (v, _, nodes) => [{ nodes, ...components(v, [number("k", "k")]), ...(v.leaf ? { elements: v.leaf } : {}) }],
        is: always,
        read: (item) => (isObject(item) ? join(textsOf(item, ["k"]), item.elements === undefined ? { leaf: "" } : typeof item.elements === "string" ? { leaf: item.elements } : null) : null),
    },
    sheet({ n: "plane", title: "2D continuum", family: "plane", thickness: "1", axes: null, show: (c) => c.dim === 2 && !c.revolution, help: "Surfaces of a 2D model." }),
    sheet({ n: "revolution", title: "Revolution solids", family: "revolution", thickness: null, axes: null, show: (c) => c.revolution, help: "Surfaces of the section of a body that turns about the axis Y." }),
    sheet({ n: "solids", title: "Solids", family: "solids", thickness: null, axes: null, show: (c) => c.dim === 3, help: "Volumes of a 3D model." }),
    {
        n: "material", title: "Materials", owns: [], container: "Properties", root: "materials", named: true, on: [], show: always,
        help: "The usual ones by their name, or one by its values.",
        fields: [
            { key: "usual", label: "Material", kind: "choice", free: true, table: "materials", first: "S275", options: () => [[CUSTOM, CUSTOM]] },
            choice("kind", "Type", [["isotropic", "Isotropic"], ["orthotropic", "Orthotropic (shells), or fabric (membranes)"]], (v, c) => isCustom(v) && c.mechanics && c.dim === 3),
            number("E", "E (Pa)", "Pa", "", (v, c) => isCustom(v) && c.mechanics),
            number("E2", "E2 (Pa)", "Pa", "", isOrthotropic),
            number("nu", "ν", "", "", (v, c) => isCustom(v) && c.mechanics),
            number("G", "G12 (Pa)", "Pa", "", isOrthotropic),
            number("rho", "ρ (kg/m³)", "kg/m³"),
            number("alpha", "α (1/°C)", "", "", (v, c) => isCustom(v) && c.mechanics),
            number("k", "k (W/m·K)", "", "", (v, c) => isCustom(v) && c.heat),
            number("c", "c (J/kg·K)", "", "", (v, c) => isCustom(v) && c.heat),
            number("fy", "fy (Pa)", "Pa", "", (v, c) => isCustom(v) && c.mechanics),
        ],
        make: (v) => {
            const rho = numberOf(v, "rho", "kg/m³", "ρ");
            if (!isCustom(v)) {
                const usual = chosen(v, "usual", "Write the material");
                return rho === undefined ? usual : { usual, rho };
            }
            const of = MATERIAL_KEYS.filter((key) => (key !== "E2" && key !== "G") || v.kind === "orthotropic");
            return some(Object.fromEntries(of.flatMap((key) => (numberOf(v, key, UNIT_OF[key] ?? "", key) === undefined ? [] : [[key, needed(v, key, UNIT_OF[key] ?? "", key)]]))) as Item, "its values");
        },
        is: always,
        read: (item) => {
            if (typeof item === "string") return { usual: item };
            if (!isObject(item)) return null;
            const of = "usual" in item ? ["rho"] : MATERIAL_KEYS;
            if (Object.keys(item).some((key) => key !== "usual" && !of.includes(key)) || ("usual" in item && typeof item.usual !== "string")) return null;
            const out: Values = { usual: (item.usual as string) ?? CUSTOM, kind: "E2" in item || "G" in item ? "orthotropic" : "isotropic" };
            for (const key of of) {
                const text = textAt(item, key);
                if (text === null) return null;
                out[key] = text;
            }
            return out;
        },
    },
    {
        n: "section", title: "Sections", owns: [], container: "Properties", root: "sections", named: true, on: [], show: always,
        help: "Those of the bars: a steel profile, a shape with its sizes, or its values.",
        fields: [
            choice("shape", "Shape", [["profile", "Steel profile"], ["rect", "Rectangle"], ["circle", "Circle"], ["tube", "Tube"], ["none", "By its values"]]),
            { key: "profile", label: "Profile", kind: "choice", free: true, table: "profiles", first: "IPE 200", options: () => [], show: ofShape("profile") },
            number("b", "b (m)", "m", "0.3", ofShape("rect")),
            number("h", "h (m)", "m", "0.5", ofShape("rect")),
            number("d", "d (m)", "m", "0.1", ofShape("circle", "tube")),
            number("t", "t (m)", "m", "0.005", ofShape("tube")),
            ...SECTION_VALUES,
        ],
        make: (v): Json => {
            if (v.shape === "profile") return { shape: { profile: chosen(v, "profile", "Write the profile") } };
            if (v.shape === "rect") return { shape: { rect: [positive(v, "b", "m", "b"), positive(v, "h", "m", "h")] } };
            if (v.shape === "circle") return { shape: { circle: positive(v, "d", "m", "d") } };
            if (v.shape === "tube") return { shape: { tube: [positive(v, "d", "m", "d"), positive(v, "t", "m", "t")] } };
            return some(components(v, SECTION_VALUES), "its area, at least");
        },
        is: always,
        read: (item) => {
            if (!isObject(item)) return null;
            const values = Object.keys(item).filter((key) => key !== "shape");
            if (!("shape" in item)) {
                const texts = values.every((key) => SECTION_VALUES.some((f) => f.key === key)) && values.length > 0 ? textsOf(item, values) : null;
                return join({ shape: "none" }, texts);
            }
            const shape = item.shape;
            if (!isObject(shape) || values.length > 0 || Object.keys(shape).length !== 1) return null;
            const [[of, size]] = Object.entries(shape);
            const sizes = (Array.isArray(size) ? size : [size]).map((x) => (isScalar(x) ? scalarText(x) : ""));
            if (of === "profile" && typeof size === "string") return { shape: of, profile: size };
            if (of === "circle" && sizes.length === 1) return { shape: of, d: sizes[0] };
            if (sizes.length !== 2 || sizes.includes("")) return null;
            return of === "rect" ? { shape: of, b: sizes[0], h: sizes[1] } : of === "tube" ? { shape: of, d: sizes[0], t: sizes[1] } : null;
        },
    },
    {
        n: "supports", title: "Fix constraints", owns: ["fix", "angle", "axes"], container: "Constraints", root: "supports", on: ["points", "edges", "faces"], show: structural,
        help: "The displacements (u) and rotations (r) held, at 0 or at the value given.",
        fields: [
            ...["ux", "uy", "uz", "rx", "ry", "rz"].map((d): TreeField => ({ key: d, label: `${d} (${d[0] === "u" ? "m" : "rad"})`, kind: "held", unit: d[0] === "u" ? "m" : "rad", first: d[0] === "u" ? "0" : "", show: turns(d) })),
            ...AXES,
        ],
        make: (v, c, nodes) => {
            const all = heldDofs(c, nodes);
            const held: Item = {};
            all.forEach((d) => {
                const value = numberOf(v, d, d[0] === "u" ? "m" : "rad", d);
                if (value !== undefined) held[d] = value;
            });
            some(held, "what it holds");
            const axes = axesOf(v);
            const still = Object.values(held).every((x) => x === 0);
            if (!still && Object.keys(axes).length > 0) throw new WrongValue("With axes of its own it only holds at 0");
            return [{ nodes, fix: still ? holding(Object.keys(held), all) : held, ...axes }];
        },
        is: always,
        read: (item, c) => {
            if (!isObject(item)) return null;
            const all = heldDofs(c, item.nodes);
            const fix = item.fix;
            const list = heldBy(fix ?? null, all);
            if (!list && !isObject(fix)) return null;
            const held = list ? Object.fromEntries(list.map((d) => [d, "0"])) : textsOf(fix as Item, Object.keys(fix as Item));
            // (one that its nodes have not is not lost without saying it)
            if (!held || Object.keys(held).some((d) => !all.includes(d))) return null;
            return join({ ux: "", uy: "", uz: "", rx: "", ry: "", rz: "" }, held, readAxes(item));
        },
    },
    {
        n: "springs", title: "Elastic constraints", owns: ["k", "per", "unilateral", "angle", "axes"], container: "Constraints", root: "springs", on: ["points", "edges", "faces"], show: structural,
        help: "Springs at points (N/m), along lines (N/m²: the modulus of the ground times the width) or under surfaces (N/m³: its modulus of subgrade reaction).",
        fields: [
            ...SPRINGS,
            { key: "pushes", label: "Only pushes", kind: "choice", first: "no", options: (c) => [["no", "No: both ways"], ...["X", "Y", "Z"].slice(0, c.dim).flatMap((a) => [`+${a}`, `-${a}`].map((x): [string, string] => [x, x]))], show: (v) => (v.axes ?? "global") === "global" },
            ...AXES,
        ],
        make: (v, c, target, on) => {
            const prefix = PREFIX[on ?? "points"] ?? "";
            const k = some(components(v, SPRINGS.filter((f) => f.key.startsWith(`${prefix}k`)).filter((f) => f.show?.(v, c, on) ?? true), (key) => key.slice(prefix.length + 1)), "the stiffness of some direction");
            const axes = axesOf(v);
            const dof = v.pushes && v.pushes !== "no" && Object.keys(axes).length === 0 ? `u${v.pushes[1].toLowerCase()}` : "";
            if (dof && !(dof in k)) throw new WrongValue(`It only pushes along ${v.pushes[1]}: give its stiffness there`);
            return [{ ...(on === "points" || on === null ? { nodes: target } : { on: target, per: on === "edges" ? "length" : "area" }), k, ...(dof ? { unilateral: { [dof]: v.pushes[0] } } : {}), ...axes }];
        },
        is: always,
        read: (item) => {
            const on = spreadOf(item);
            if (!on || !isObject(item) || !isObject(item.k) || Object.keys(item.k).some((d) => !dofsOf(3).includes(d))) return null;
            const only = item.unilateral;
            const [dof, way] = isObject(only) ? (Object.entries(only)[0] ?? []) : [];
            if (only !== undefined && !(isObject(only) && Object.keys(only).length === 1 && /^u[xyz]$/.test(dof ?? "") && (way === "+" || way === "-"))) return null;
            return join(textsOf(item.k, Object.keys(item.k), (d) => `${PREFIX[on]}k${d}`), { pushes: dof ? `${way}${dof[1].toUpperCase()}` : "no" }, readAxes(item));
        },
    },
    {
        n: "temperatures", title: "Temperatures", owns: ["T", "function"], container: "Constraints", root: "temperatures", on: ["points", "edges", "faces"], show: thermal,
        help: "The temperature held there.",
        fields: [number("T", "T (°C)", "", "20"), FUNCTION],
        make: (v, _, nodes) => [{ nodes, T: needed(v, "T", "", "T"), ...(v.function ? { function: v.function } : {}) }],
        is: always,
        read: (item) => (isObject(item) ? join(textsOf(item, ["T"]), names(item, "function")) : null),
    },
    {
        n: "masses", title: "Added masses", owns: ["m", "mPerLength", "mPerArea"], container: "Masses", root: "masses", on: ["points", "edges", "faces"], show: structural,
        help: "Masses besides those of the materials: equipment, finishes, a liquid. At each point, per metre of line or per m² of surface.",
        fields: [
            number("m", "m (kg)", "kg", "0", (_v, _c, on) => on === "points"),
            number("line_m", "m (kg/m)", "kg/m", "0", (_v, _c, on) => on === "edges"),
            number("surface_m", "m (kg/m²)", "kg/m²", "0", (_v, _c, on) => on === "faces"),
        ],
        make: (v, _, target, on) =>
            on === "edges"
                ? [{ on: target, mPerLength: positive(v, "line_m", "kg/m", "m") }]
                : on === "faces"
                  ? [{ on: target, mPerArea: positive(v, "surface_m", "kg/m²", "m") }]
                  : [{ nodes: target, m: positive(v, "m", "kg", "m") }],
        is: always,
        read: (item) => {
            const on = spreadOf(item);
            const key = on === "points" ? "m" : on === "edges" ? "mPerLength" : "mPerArea";
            return on && isObject(item) ? textsOf(item, [key], () => (on === "points" ? "m" : on === "edges" ? "line_m" : "surface_m")) : null;
        },
    },
    {
        n: "point_loads", title: "Point loads", owns: ["fx", "fy", "fz", "mx", "my", "mz", ...OF_LOAD], container: "Loads", root: "loads", on: ["points"], show: structural,
        help: "On each point of the group, in global axes.",
        fields: [...FORCES, ...MOMENTS, ...COMMON],
        make: (v, _, nodes) => [withCase(v, { nodes, ...some(components(v, [...FORCES, ...MOMENTS]), "a force or a moment") })],
        is: (item) => "nodes" in item && has(item, "fx", "fy", "fz", "mx", "my", "mz"),
        read: (item) => (isObject(item) ? join(textsOf(item, ["fx", "fy", "fz", "mx", "my", "mz"]), readCase(item)) : null),
    },
    {
        n: "bar_loads", title: "Bar loads", owns: ["qx", "qy", "qz", "axes", ...OF_LOAD], container: "Loads", root: "loads", on: ["edges"], families: ["bars"], ofElements: true, show: (c) => c.mechanics && !c.revolution,
        help: "Force per unit length of the bars.",
        fields: [...LOADS("N/m"), choice("axes", "Axes", [["global", "Global"], ["local", "Local"]]), ...COMMON],
        make: (v, _, elements) => [withCase(v, { elements, ...some(components(v, LOADS("N/m")), "a force"), ...(v.axes === "local" ? { axes: "local" } : {}) })],
        is: (item, c) => "elements" in item && has(item, "qx", "qy", "qz") && isOf(item, c, "bars"),
        read: (item) => (isObject(item) && (item.axes === undefined || item.axes === "local" || item.axes === "global") ? join(textsOf(item, ["qx", "qy", "qz"]), { axes: item.axes === "local" ? "local" : "global" }, readCase(item)) : null),
    },
    {
        n: "shell_loads", title: "Shell loads", owns: ["p", "hydrostatic", "qx", "qy", "qz", ...OF_LOAD], container: "Loads", root: "loads", on: ["faces"], families: ["shells", "membranes"], ofElements: true, show: (c) => c.mechanics && c.dim === 3,
        help: "A pressure perpendicular to the shells (the local z of each triangle), and a force per unit area in global axes; or that of a liquid.",
        fields: [...SURFACE, ...COMMON],
        make: (v, c, elements) => surfaceLoads(v, c, "elements", elements),
        is: (item, c) => "elements" in item && (has(item, "p", "hydrostatic") || (has(item, "qx", "qy", "qz") && isOf(item, c, "shells", "membranes"))),
        read: (item, c) => (isObject(item) ? readSurface(item, c) : null),
    },
    {
        n: "boundary_loads", title: "Pressures on solids", owns: ["p", "hydrostatic", "qx", "qy", "qz", ...OF_LOAD], container: "Loads", root: "loads", on: ["edges", "faces"], families: ["solids", "plane", "revolution"], sides: true, show: structural,
        help: "On the faces of the solids: a pressure towards the body and a force per unit area in global axes; or that of a liquid. In 2D, on the edges.",
        fields: [...SURFACE, ...COMMON],
        make: (v, c, boundary) => surfaceLoads(v, c, "boundary", boundary),
        is: (item) => "boundary" in item && has(item, "p", "hydrostatic", "qx", "qy", "qz"),
        read: (item, c) => (isObject(item) ? readSurface(item, c) : null),
    },
    {
        n: "", title: "Edge loads", owns: ["per", "qx", "qy", "qz", ...OF_LOAD], container: "Loads", root: "loads", on: ["edges"], show: (c) => c.mechanics && !c.revolution,
        help: "Force per unit length along the edges of solids or of shells, in global axes.",
        fields: [...LOADS("N/m"), ...COMMON],
        make: (v, _, on) => [withCase(v, { on, per: "length", ...some(components(v, LOADS("N/m")), "a force") })],
        is: (item) => "on" in item && item.per === "length",
        read: (item) => (isObject(item) ? join(textsOf(item, ["qx", "qy", "qz"]), readCase(item)) : null),
    },
    {
        n: "temperature_change", title: "Temperature change", owns: ["dT", "dTy", "dTz", ...OF_LOAD], container: "Loads", root: "loads", on: ["edges", "faces", "solids"], ofElements: true, show: structural,
        help: "A change of temperature, and the gradients across the bars (dTy, dTz) and the shells (dTz).",
        fields: [
            number("dT", "ΔT (°C)", "K", "0"),
            number("dTy", "ΔTy (°C)", "K", "0", (_, c) => c.families.has("bars")),
            number("dTz", "ΔTz (°C)", "K", "0", (_, c) => c.dim === 3 && ["bars", "shells"].some((f) => c.families.has(f as Family))),
            CASE,
        ],
        make: (v, _, elements) => [withCase(v, { elements, ...some(components(v, [number("dT", "ΔT", "K"), number("dTy", "ΔTy", "K"), number("dTz", "ΔTz", "K")]), "a change of temperature") })],
        is: (item) => has(item, "dT", "dTy", "dTz"),
        read: (item) => (isObject(item) ? join(textsOf(item, ["dT", "dTy", "dTz"]), readCase(item)) : null),
    },
    {
        n: "rotation", title: "Rotation about the axis", owns: ["spin", ...OF_LOAD], container: "Loads", root: "loads", on: ["faces"], families: ["revolution"], ofElements: true, show: (c) => c.mechanics && c.revolution && c.type === "static",
        help: "The centrifugal force of a body that turns about its axis.",
        fields: [computed(number("rpm", "Speed (rpm)", "", "0")), CASE, FIXED],
        make: (v, _, elements) => {
            const rpm = positive(v, "rpm", "", "Speed");
            if (typeof rpm !== "number") throw new WrongValue("The speed cannot be a parameter");
            return [withCase(v, { elements, spin: tidy((rpm * Math.PI) / 30) })];
        },
        is: (item) => "spin" in item,
        read: (item) => (isObject(item) && typeof item.spin === "number" ? join({ rpm: String(Number(((item.spin * 30) / Math.PI).toPrecision(11))) }, readCase(item)) : null),
    },
    {
        n: "self_weight", title: "Self weight", owns: ["gravity", ...OF_LOAD], container: "Loads", root: "loads", on: ["edges", "faces", "solids"], ofElements: true, show: structural,
        help: "The weight of the elements of the group, from the density of their materials.",
        fields: [...GRAVITY, CASE, FUNCTION, FIXED],
        make: (v, c, elements) => [withCase(v, { gravity: gravityOf(v, c), elements })],
        is: (item) => "gravity" in item && "elements" in item,
        read: (item, c) => (isObject(item) ? readGravity(item, c) : null),
    },
    {
        n: "gravity", title: "Gravity (whole model)", owns: ["gravity", ...OF_LOAD], container: "Loads", root: "loads", on: [], show: structural,
        help: "The weight of all of the model, its added masses too.",
        fields: [...GRAVITY, CASE, FUNCTION, FIXED],
        make: (v, c) => [withCase(v, { gravity: gravityOf(v, c) })],
        is: (item) => "gravity" in item && !("elements" in item),
        read: (item, c) => (isObject(item) ? readGravity(item, c) : null),
    },
    heatLoad({ n: "nodal_heat", title: "Heat at nodes", on: ["points"], key: "Q", target: "nodes", fields: [number("Q", "Q (W)", "", "0")], help: "The heat power into each point." }),
    heatLoad({ n: "heat_flux", title: "Heat flux", on: ["edges", "faces"], sides: true, key: "q", target: "boundary", fields: [number("q", "q (W/m²)", "", "0")], help: "The heat flux into the body through its faces." }),
    heatLoad({ n: "convection", title: "Convection", on: ["edges", "faces"], sides: true, key: "h", target: "boundary", fields: [number("h", "h (W/m²·K)", "", "10"), number("Tinf", "T∞ (°C)", "", "20")], help: "h·(T − T∞) leaving the body through its faces." }),
    heatLoad({ n: "heat_generation", title: "Heat generation", on: ["edges", "faces", "solids"], ofElements: true, key: "qv", target: "elements", fields: [number("qv", "qv (W/m³)", "", "0")], help: "Heat generated per unit volume." }),
    {
        n: "pair", title: "Pairs", owns: ["slave", "master", "self", "method", "friction", "search", "penalty", "wear", "conductance", "gapConductivity"], container: "Contact", root: "contacts", on: [], show: (c) => !c.cad || c.dim === 3,
        targets: (item) => ["slave", "master", "self"].flatMap((role) => (isObject(item[role]) ? [...namesIn(item[role].boundary), ...namesIn(item[role].elements)] : [])),
        groupTitle: "Contact surface",
        help: "Two surfaces that touch, or come to touch, without going through each other: the slave, the one of the finer mesh or the more curved, and the master; or one that touches itself.",
        fields: [
            choice("of", "Of", [["two", "Two surfaces"], ["self", "One with itself"]]),
            ...(["slave", "master", "self"] as const).flatMap((role): TreeField[] => {
                const name = { slave: "Slave", master: "Master", self: "Surface" }[role];
                const show = (v: Values): boolean => (v.of === "self") === (role === "self");
                return [
                    { key: role, label: name, kind: "surface", show },
                    { key: `${role}_body`, label: `${name}: of the body`, kind: "choice", options: bodies, show: (v, c) => show(v) && (Boolean(v[`${role}_body`]) || (bodies(c).length > 2 && !ofSheets(v[role], c))) },
                ];
            }),
            choice("method", "Method", [["auto", "Auto"], ["penalty", "Penalty"], ["dual", "Dual"]], (_, c) => c.mechanics && !(c.type === "transient" && c.method === "explicit")),
            number("friction", "Friction μ", "", "0", ofMechanics),
            number("search", "Search distance (m)", "m"),
            number("penalty", "Penalty", "", "", (_, c) => c.mechanics && !(c.type === "transient" && c.method === "explicit")),
            number("wear", "Wear k (m²/N)", "", "", ofMechanics),
            { key: "conductance", label: "Conductance (W/m²·K), or pressure h; pressure h", kind: "text", show: (_, c) => c.heat },
            number("gapConductivity", "Gap conductivity (W/m·K)", "", "", (_, c) => c.heat),
        ],
        make: (v, c) => {
            const surface = (role: string, label: string): Item => {
                const name = chosen(v, role, `${label}: choose its surface`);
                const body = v[`${role}_body`];
                return ofSheets(name, c) ? { elements: name } : { boundary: name, ...(body ? { elements: body } : {}) };
            };
            const numbers = components(v, [number("friction", "Friction μ"), number("search", "Search distance", "m"), number("penalty", "Penalty"), number("wear", "Wear k"), number("gapConductivity", "Gap conductivity")]);
            const negative = Object.keys(numbers).find((key) => typeof numbers[key] === "number" && (numbers[key] as number) < 0);
            if (negative) throw new WrongValue(`The value ${negative} must be 0 or more`);
            if (v.of !== "self" && v.slave && v.slave === v.master) throw new WrongValue("The slave and the master are two surfaces");
            const conductance = conductanceOf(v.conductance ?? "");
            return [
                {
                    ...(v.of === "self" ? { self: surface("self", "Surface") } : { slave: surface("slave", "Slave"), master: surface("master", "Master") }),
                    ...(v.method && v.method !== "auto" ? { method: v.method } : {}),
                    ...numbers,
                    ...(conductance === undefined ? {} : { conductance }),
                },
            ];
        },
        is: always,
        read: (item) => {
            if (!isObject(item) || (item.method !== undefined && typeof item.method !== "string")) return null;
            const out: Values = { of: "self" in item ? "self" : "two", method: (item.method as string) ?? "auto" };
            for (const role of "self" in item ? ["self"] : ["slave", "master"]) {
                const s = item[role];
                if (!isObject(s) || Object.keys(s).some((key) => key !== "boundary" && key !== "elements") || Object.values(s).some((x) => typeof x !== "string")) return null;
                out[role] = (s.boundary ?? s.elements) as string;
                out[`${role}_body`] = "boundary" in s && "elements" in s ? (s.elements as string) : "";
            }
            const h = item.conductance;
            const table = Array.isArray(h) && h.every((row) => Array.isArray(row) && row.length === 2 && row.every((x) => typeof x === "number"));
            if (h !== undefined && typeof h !== "number" && !parameterIn(h) && !table) return null;
            out.conductance = h === undefined ? "" : table ? (h as number[][]).map((row) => row.join(" ")).join("; ") : scalarText(h);
            return join(out, textsOf(item, ["friction"]), Object.fromEntries(["search", "penalty", "wear", "gapConductivity"].map((key) => [key, textAt(item, key) ?? "?"])));
        },
    },
    {
        n: "case", title: "Load cases", owns: [], container: "Load cases", root: "loadCases", named: true, on: [], show: structural,
        help: "Each load says its case. The combinations of EN 1990 take what each case is from here.",
        fields: [
            choice("type", "Type", [["permanent", "Permanent"], ["variable", "Variable"]]),
            ...[["psi0", "ψ0", "0.7"], ["psi1", "ψ1", "0.5"], ["psi2", "ψ2", "0.3"]].map(([key, label, first]) => number(key, label, "", first, (v) => v.type === "variable")),
            { key: "group", label: "Exclusive group", kind: "text" },
            number("gamma", "γ (empty: that of EN 1990)"),
            number("gammaInf", "γ when favourable", "", "", (v) => v.type !== "variable"),
            { key: "label", label: "Title", kind: "text" },
        ],
        make: (v) => {
            const numbers = v.type === "variable" ? ["psi0", "psi1", "psi2", "gamma"] : ["gamma", "gammaInf"];
            return {
                type: v.type || "permanent",
                ...(Object.fromEntries(numbers.flatMap((key) => (numberOf(v, key, "", key) === undefined ? [] : [[key, needed(v, key, "", key)]]))) as Item),
                ...(v.group?.trim() ? { group: v.group.trim() } : {}),
                ...(v.label?.trim() ? { label: v.label.trim() } : {}),
            };
        },
        is: always,
        read: (item) => {
            if (!isObject(item) || Object.keys(item).some((key) => !["type", "psi0", "psi1", "psi2", "gamma", "gammaInf", "group", "label"].includes(key))) return null;
            const numbers = Object.fromEntries(["psi0", "psi1", "psi2", "gamma", "gammaInf"].map((key) => [key, textAt(item, key)]));
            return Object.values(numbers).includes(null) ? null : join(numbers as Values, names(item, "type"), names(item, "group"), names(item, "label"));
        },
    },
    {
        n: "combination", title: "Combinations", owns: ["name", "factors"], container: "Combinations", root: "combinations", on: [], show: structural,
        help: "The loads of each case by its factor, together.",
        fields: [
            { key: "name", label: "Name", kind: "text", first: (c) => nextName("Combination", itemsOf(c.data.combinations).map((x) => String(x.name ?? ""))) },
            { key: "factors", label: "Factors (case: factor, …)", kind: "text", first: (c) => casesOf(c.data).map((name) => `${name}: 1`).join(", ") },
        ],
        make: (v, c) => {
            const cases = casesOf(c.data);
            if (cases.length === 0) throw new WrongValue("The loads have no cases to combine: give each one its case");
            const factors: Item = {};
            for (const part of (v.factors ?? "").split(/[,;\n]/).filter((x) => x.trim() !== "")) {
                const [, name, value] = /^\s*([^]+?)\s*[:=]\s*(\S+)\s*$/.exec(part) ?? [];
                const factor = parameterIn(value) ? value : Number(value);
                if (name === undefined || (typeof factor === "number" && !Number.isFinite(factor))) throw new WrongValue(`Write each case with its factor, separated by commas (G: 1.35, Q: 1.5): ${part.trim()}`);
                if (!cases.includes(name)) throw new WrongValue(`No load has the case ${name}: there are ${cases.join(", ")}`);
                factors[name] = factor;
            }
            return [{ name: chosen({ name: v.name?.trim() ?? "" }, "name", "Write its name"), factors: some(factors, "the factor of some case") }];
        },
        is: (item) => "factors" in item,
        read: (item) =>
            isObject(item) && typeof item.name === "string" && isObject(item.factors) && Object.values(item.factors).every((x) => typeof x === "number" || parameterIn(x))
                ? { name: item.name, factors: Object.entries(item.factors).map(([name, x]) => `${name}: ${scalarText(x)}`).join(", ") }
                : null,
    },
    {
        n: "function", title: "Time functions", owns: [], container: "Time functions", root: "functions", named: true, on: [], show: (c) => isVarying(c),
        help: "How a load, a temperature or the motion of a support goes in time: its value is multiplied by it.",
        fields: [
            choice("type", "Type", [["ramp", "Ramp"], ["step", "Step"], ["harmonic", "Harmonic"], ["table", "Table"]]),
            { key: "table", label: "The time (s) and the value: two columns, as they are copied from a spreadsheet", kind: "table", first: "0\t0\n1\t1", show: (v) => v.type === "table" },
            number("frequency", "Frequency (Hz)", "", "1", (v) => v.type === "harmonic"),
            number("phase", "Phase (rad)", "rad", "0", (v) => v.type === "harmonic"),
            number("t0", "t0 (s)", "s", "0", (v) => v.type === "step" || v.type === "ramp"),
            number("t1", "t1 (s)", "s", "1", (v) => v.type === "ramp"),
        ],
        make: (v) => {
            if (v.type === "table") {
                const table = readTable(v.table ?? "");
                if (typeof table === "string") throw new WrongValue(table);
                return { type: "table", ...table } as unknown as Json;
            }
            const keys = v.type === "harmonic" ? ["frequency", "phase"] : v.type === "step" ? ["t0"] : ["t0", "t1"];
            return { type: v.type || "ramp", ...Object.fromEntries(keys.map((key) => [key, needed(v, key, key === "phase" ? "rad" : key === "frequency" ? "" : "s", key)])) };
        },
        is: always,
        read: (item) => {
            if (!isObject(item) || typeof item.type !== "string") return null;
            if (item.type === "table") {
                const table = asTable(item);
                return table && { type: "table", table: tableText(table) };
            }
            const texts = Object.fromEntries(Object.keys(item).filter((key) => key !== "type").map((key) => [key, textAt(item, key)]));
            return Object.values(texts).includes(null) ? null : ({ type: item.type, ...texts } as Values);
        },
    },
];

const MATERIAL_KEYS = ["E", "E2", "nu", "G", "rho", "alpha", "k", "c", "fy"];
const UNIT_OF: Record<string, string> = { E: "Pa", E2: "Pa", G: "Pa", fy: "Pa", rho: "kg/m³" };

// what the nodes of a support can do: those of its groups when it is known, or of the model
const heldDofs = (c: TreeContext, nodes: Json): string[] => {
    const all = c.names.allDofs ?? dofsOf(c.dim);
    const of = namesIn(nodes).map((name) => c.names.dofs?.[name]);
    return of.length > 0 && of.every((d) => d !== undefined) ? all.filter((d) => of.some((x) => x?.includes(d))) : all;
};

// ------------------------------------------------------------------ the data of an option

export interface TreeDatum {
    path: string;
    // its name, or what it acts on
    name: string;
    item: Json;
    // given by the number of an element: it goes with the mesh
    ofMesh?: boolean;
}

const namesText = (v: Json): string => namesIn(v).map((name) => (name === "all" ? "The whole model" : name)).join(", ");
const datumName = (item: Json, i: number, option?: TreeOption): string => {
    const target = targetOf(item, option);
    if (option?.targets && isObject(item)) return option.targets(item).join(" – ") || `[${i}]`;
    if (option?.n === "combination" && isObject(item) && typeof item.name === "string") return item.name;
    return (target ? namesText(target.value) : isObject(item) && "gravity" in item ? "The whole model" : "") || `[${i}]`;
};
// a combination of EN 1990 that is a switch (treeSettings.ts)
export const isRule = (item: Json): item is { rule: string } => isObject(item) && typeof item.rule === "string" && Object.keys(item).length === 1;
// Where each datum is shown: with the first of the options that takes it, or with the others of its container
export const placed = (c: TreeContext): { of: Map<TreeOption, TreeDatum[]>; others: Record<Container, TreeDatum[]> } => {
    const of = new Map<TreeOption, TreeDatum[]>(OPTIONS.map((o) => [o, []]));
    const others = Object.fromEntries(CONTAINERS.map((x) => [x, [] as TreeDatum[]])) as Record<Container, TreeDatum[]>;
    for (const container of CONTAINERS) {
        for (const root of ROOTS[container]) {
            const list = c.data[root] as Json | undefined;
            const options = OPTIONS.filter((o) => o.root === root);
            const byName = options[0]?.named === true;
            if (list === undefined || list === null || (typeof list === "object" && Object.keys(list).length === 0)) continue;
            if (byName ? !isObject(list) : !Array.isArray(list)) others[container].push({ path: root, name: root, item: list });
            else if (isObject(list)) of.get(options[0])?.push(...Object.entries(list).map(([name, item]) => ({ path: `${root}.${name}`, name, item })));
            else {
                (list as Json[]).forEach((item, i) => {
                    if (root === "combinations" && isRule(item)) return;
                    // (the offset of a joint, which a scene gives element by element: it is of its mesh)
                    const ofMesh = root === "properties" && isObject(item) && typeof item.elements === "number";
                    const option = isObject(item) && !ofMesh ? options.find((o) => o.is(item, c)) : undefined;
                    const datum = { path: `${root}[${i}]`, name: ofMesh ? `Element ${String((item as Item).elements)}` : datumName(item, i, option), item, ...(ofMesh ? { ofMesh } : {}) };
                    if (option) of.get(option)?.push(datum);
                    else others[container].push(datum);
                });
            }
        }
    }
    return { of, others };
};

// The parts on which an option can be given in this model
export const partsFor = (o: TreeOption, c: TreeContext): PartKind[] =>
    o.on.filter((kind) => (!o.ofElements || c.withElements.has(kind)) && (!o.sides || kind === (c.dim === 2 ? "edges" : "faces")));
// why it cannot be given in this one; "" when it can
export const notHere = (o: TreeOption, c: TreeContext): string =>
    o.families && !c.cad && c.families.size > 0 && !o.families.some((f) => c.families.has(f))
        ? `The elements of this model are ${[...c.families].map((f) => ({ bars: "bars", shells: "shells", membranes: "membranes", plane: "of the 2D continuum", revolution: "of a body of revolution", solids: "solids" })[f]).join(" and ")}.`
        : "";
export const isShown = (o: TreeOption, c: TreeContext): boolean => o.show(c);

// Of a scene, what its objects are taken as says which parts have elements: why some chosen ones cannot take an option
export const partsRefused = (o: TreeOption, kind: PartKind, chosen: GeometryEntity[], geometry: Geometry | undefined): string => {
    if (!o.ofElements || geometry?.from !== "scene") return "";
    if (kind === "edges" && chosen.some((e) => !e.name)) return "Only the lines of the bars have elements: to make a bar of an object, change what it is taken as in the tab Mesh";
    if (kind === "faces" && chosen.some((e) => e.solids?.length)) return "The surfaces of a solid have no elements: to make a shell of an object, change what it is taken as in the tab Mesh";
    return "";
};

// The groups there are of a kind of parts that an option takes
export const groupsFor = (o: TreeOption, kind: PartKind | null, c: TreeContext): string[] => {
    const parts = partsFor(o, c).filter((k) => kind === null || k === kind);
    return [...c.kinds]
        .filter(([name, kinds]) => kinds.some((k) => parts.includes(k)) && (!o.ofElements || c.cad !== null || (c.groups.find((g) => g.name === name)?.elements ?? 0) > 0))
        .map(([name]) => name);
};
export const kindOfGroup = (o: TreeOption, name: string, c: TreeContext): PartKind | null => c.kinds.get(name)?.find((k) => partsFor(o, c).includes(k)) ?? null;

export const firstValues = (o: TreeOption, c: TreeContext): Values =>
    Object.fromEntries(
        o.fields.map((f) => {
            const first = typeof f.first === "function" ? f.first(c) : f.first;
            // (the only material, or the last one: the one that has just been made)
            return [f.key, first ?? (f.kind === "choice" && !f.free ? (f.options?.(c).at(f.key === "material" || f.key === "section" ? -1 : 0)?.[0] ?? "") : "")];
        }),
    );

const withoutOwned = (o: TreeOption, item: Json): Item =>
    isObject(item) ? Object.fromEntries(Object.entries(item).filter(([key]) => !o.owns.includes(key) && !(TARGETS as readonly string[]).includes(key))) : {};
// what a datum has besides what its fields say
export const besides = (o: TreeOption, item: Json): string[] => (o.named ? [] : Object.keys(withoutOwned(o, item)));

const alike = (item: Json, c: TreeContext): Json => {
    if (!isObject(item) || !("fix" in item)) return item;
    return { ...item, fix: heldBy(item.fix, heldDofs(c, item.nodes))?.slice().sort() ?? item.fix };
};
// The values of the fields of a datum; null when they would not say all of it
export const valuesOf = (o: TreeOption, item: Json, c: TreeContext): Values | null => {
    // (one that has only its name, as the section of the lines of a file: to be filled in)
    if (o.named && isObject(item) && Object.keys(item).length === 0) return firstValues(o, c);
    const values = o.read(item, c);
    if (!values) return null;
    try {
        const made = o.make(values, c, targetOf(item, o)?.value ?? "", spreadOf(item));
        if (o.named) return same(made, item) ? { ...firstValues(o, c), ...values } : null;
        const [one, ...more] = made as Item[];
        return more.length === 0 && same(alike({ ...withoutOwned(o, item), ...one }, c), alike(item, c)) ? { ...firstValues(o, c), ...values } : null;
    } catch {
        return null;
    }
};

// what is wrong with the values, or the data that they make
const made = (o: TreeOption, v: Values, c: TreeContext, target: Json, on: PartKind | null): Item[] | Json | WrongValue => {
    try {
        return o.make(v, c, target, on);
    } catch (error) {
        if (error instanceof WrongValue) return error;
        throw error;
    }
};

// A datum more; name is that of a material or a section
export const addDatum = (o: TreeOption, v: Values, c: TreeContext, target: Json, on: PartKind | null, name = ""): Data | string => {
    const wrong = o.named ? nameProblem(c.data, o.root, name) : "";
    if (wrong) return wrong;
    const items = made(o, v, c, target, on);
    if (items instanceof WrongValue) return items.message;
    if (o.named) return addTo(c.data, o.root, items as Json, name);
    // a model with one material and one section need not say which: the others do not lose theirs (the parts of a CAD file
    // without properties have no elements)
    const [materials, sections] = [keysOf(c.data.materials), keysOf(c.data.sections)];
    const whole =
        o.root !== "properties" || c.cad !== null || Array.isArray(c.data.properties) || materials.length !== 1
            ? c.data
            : addTo(c.data, "properties", { elements: "all", material: materials[0], ...(sections.length === 1 ? { section: sections[0] } : {}) });
    return (items as Item[]).reduce((data, item) => addTo(data, o.root, item), whole);
};

export const changeDatum = (o: TreeOption, datum: TreeDatum, v: Values, c: TreeContext, target: Json, on: PartKind | null): Data | string => {
    const items = made(o, v, c, target, on);
    if (items instanceof WrongValue) return items.message;
    if (o.named) return setAt(c.data, datum.path, items as Json);
    const rest = withoutOwned(o, datum.item);
    const [first, ...more] = (items as Item[]).map((item) => ({ ...rest, ...item }));
    return more.reduce<Data>((data, item) => addTo(data, o.root, item), setAt(c.data, datum.path, first));
};

// ------------------------------------------------------------------ the group of a datum

// "Fix constraints 1": the first number that is free
export const nextName = (title: string, taken: Iterable<string>): string => {
    const there = new Set(taken);
    let n = 1;
    while (there.has(`${title} ${n}`)) n++;
    return `${title} ${n}`;
};
export const takenNames = (c: TreeContext, geometry: Geometry | undefined, recipe: CadMeshing): string[] => ["all", ...c.groups.map((g) => g.name), ...c.kinds.keys(), ...namesOfGeometry(geometry, recipe)];

export const withGroup = (recipe: CadMeshing, name: string, kind: PartKind, refs: GeometryRef[]): CadMeshing => withEntry(recipe, "groups", name, { [kind]: refs });

const mentions = (v: unknown, name: string): boolean => v === name || (typeof v === "object" && v !== null && Object.values(v).some((x) => mentions(x, name)));
// The data without one of them, and the recipe without the group that was made with it, if nothing else names it
export const removeDatum = (o: TreeOption | null, datum: TreeDatum, data: Data, recipe: CadMeshing): { data: Data; recipe: CadMeshing } => {
    const left = removeAt(data, datum.path);
    const root = Object.keys(left).find((key) => datum.path.startsWith(`${key}[`));
    const next = root && Array.isArray(left[root]) && (left[root] as unknown[]).length === 0 ? removeAt(left, root) : left;
    const title = o?.groupTitle ?? o?.title ?? "";
    const named = o?.targets && isObject(datum.item) ? o.targets(datum.item) : o ? namesIn(targetOf(datum.item, o)?.value) : [];
    const own = o ? named.filter((name) => name.startsWith(`${title} `) && /^ \d+$/.test(name.slice(title.length)) && recipe.groups?.[name] && !recipe.sizes?.[name] && !mentions(next, name)) : [];
    return { data: next, recipe: own.reduce(removeGroup, recipe) };
};
