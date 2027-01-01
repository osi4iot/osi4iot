// The data of a FEM model in the order in which one defines it. Nothing is left out: what this page does not know goes in
// "Other data", with its name.
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface DataSection {
    title: string;
    entries: { key: string; label: string; value: Json }[];
}

const SECTIONS: { title: string; keys: Record<string, string> }[] = [
    { title: "Analysis", keys: { problem: "Problem", planeType: "Plane type", analysis: "Analysis" } },
    { title: "Materials", keys: { materials: "" } },
    { title: "Sections", keys: { sections: "" } },
    { title: "Assignment to the elements", keys: { properties: "" } },
    { title: "Supports", keys: { supports: "Supports", springs: "Springs", lineHinges: "Line hinges", temperatures: "Fixed temperatures", voltages: "Fixed voltages" } },
    { title: "Contacts", keys: { contacts: "" } },
    { title: "Loads", keys: { loads: "Loads", chambers: "Chambers", masses: "Masses", initial: "Initial conditions" } },
    { title: "Load cases and combinations", keys: { loadCases: "Load cases", combinations: "Combinations" } },
    { title: "Functions of time", keys: { functions: "" } },
    { title: "Output", keys: { output: "" } },
];

const isEmpty = (v: Json): boolean => v === null || (typeof v === "object" && Object.keys(v).length === 0);

// (all: also the sections without data, which can be added there)
export const sectionsOf = (data: Record<string, unknown>, all = false): DataSection[] => {
    const known = new Set(SECTIONS.flatMap((s) => Object.keys(s.keys)));
    const out: DataSection[] = SECTIONS.map(({ title, keys }) => ({
        title,
        entries: Object.entries(keys)
            .filter(([key]) => key in data && !isEmpty(data[key] as Json))
            .map(([key, label]) => ({ key, label, value: data[key] as Json })),
    }));
    out.push({
        title: "Other data",
        entries: Object.keys(data)
            .filter((key) => key !== "parameters" && (!known.has(key) || isEmpty(data[key] as Json)))
            .map((key) => ({ key, label: key, value: data[key] as Json })),
    });
    return out.filter((s) => s.entries.length > 0 || (all && s.title !== "Other data"));
};

// SI is the convention of the models, which do not say their units. Where a key means one thing only
const UNITS: Record<string, Record<string, string>> = {
    materials: { E: "Pa", E1: "Pa", E2: "Pa", G: "Pa", G12: "Pa", G13: "Pa", G23: "Pa", fy: "Pa", rho: "kg/m³", alpha: "1/K", k: "W/(m·K)", c: "J/(kg·K)", sigma: "S/m" },
    sections: { A: "m²", Iy: "m⁴", Iz: "m⁴", J: "m⁴", t: "m", hy: "m", hz: "m", P: "m", Avy: "m²", Avz: "m²", Zy: "m³", Zz: "m³" },
    loads: { fx: "N", fy: "N", fz: "N", mx: "N·m", my: "N·m", mz: "N·m", qx: "N/m", qy: "N/m", qz: "N/m", p: "Pa", gamma: "N/m³", level: "m", dT: "K", h: "W/(m²·K)", qv: "W/m³" },
    supports: { ux: "m", uy: "m", uz: "m", rx: "rad", ry: "rad", rz: "rad" },
    springs: { ux: "N/m", uy: "N/m", uz: "N/m", rx: "N·m/rad", ry: "N·m/rad", rz: "N·m/rad", length: "m", area: "m²", gap: "m" },
    chambers: { p: "Pa", V: "m³" },
    masses: { m: "kg", J: "kg·m²", mPerLength: "kg/m", mPerArea: "kg/m²" },
    properties: { thickness: "m", prestress: "N" },
    analysis: { dt: "s" },
};

// the unit of the value at a path ("materials.steel.E")
export const unitOf = (path: string): string => {
    const parts = path.split(/[.[\]]+/).filter(Boolean);
    const units = UNITS[parts[0]];
    return parts.length > 1 && units ? (units[parts[parts.length - 1]] ?? "") : "";
};

export const numberText = (n: number): string => {
    const size = Math.abs(n);
    if (n !== 0 && (size >= 1e7 || size < 1e-3)) return n.toExponential().replace("e+", "e");
    return String(n);
};

export const scalarText = (v: Json): string => (typeof v === "number" ? numberText(v) : v === null ? "null" : String(v));

export const isScalar = (v: Json): v is null | boolean | number | string => v === null || typeof v !== "object";

// a list of numbers or texts, or of lists of them, short enough for a line; null when it is not one
export const inlineText = (v: Json, limit = 80): string | null => {
    if (isScalar(v)) return scalarText(v);
    if (!Array.isArray(v)) return null;
    let text = "";
    for (const x of v) {
        const part = inlineText(x, limit);
        if (part === null) return null;
        text += (text && ", ") + (Array.isArray(x) ? `(${part})` : part);
        if (text.length > limit) return null;
    }
    return v.length === 0 ? "[]" : text;
};

// What an item of a list is, in a line; the item opened says it whole
export const itemSummary = (v: Json): string => {
    if (isScalar(v) || Array.isArray(v)) return inlineText(v) ?? `${(v as Json[]).length} values`;
    const parts = Object.entries(v).map(([key, x]) => `${key} ${inlineText(x, 40) ?? (Array.isArray(x) ? `(${x.length})` : "{…}")}`);
    const text = parts.join(" · ");
    return text.length > 140 ? `${text.slice(0, 139)}…` : text;
};
