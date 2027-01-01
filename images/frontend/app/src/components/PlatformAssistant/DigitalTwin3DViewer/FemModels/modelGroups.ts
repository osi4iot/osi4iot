// The groups of a FEM model: the parts of its mesh with a name, as those of GiD, and what each one is given. A datum acts
// on a group when it names it, so that everything of a part of the structure is found, and changed, by its group.
import type { FemModelSummary, Measure } from "./femModelsApi";
import { Json, itemSummary } from "./modelData";

type Data = Record<string, unknown>;

export interface ModelGroup {
    name: string;
    // its selection in the drawing
    path: string;
    nodes: number;
    elements: number;
    lines: number;
    faces: number;
    measure: Measure | undefined;
}

export interface Condition {
    title: string;
    path: string;
    value: Json;
    summary: string;
    // of an assignment: the material and the section that it names
    material?: string;
    section?: string;
}

// the keys with which a datum says where it acts
export const TARGETS = ["elements", "nodes", "boundary", "on"] as const;

const isObject = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);

// The groups, the sets of elements and those of nodes; those with the same name are one
export const groupsOf = (s: FemModelSummary): ModelGroup[] => {
    const out = new Map<string, ModelGroup>();
    const none = { nodes: 0, elements: 0, lines: 0, faces: 0 };
    Object.entries(s.modelGroups ?? {}).forEach(([name, g]) =>
        out.set(name, { name, path: `groups.${name}`, nodes: g.nodes, elements: g.elements, lines: g.lines ?? 0, faces: g.faces ?? 0, measure: g }),
    );
    Object.entries(s.groups ?? {}).forEach(([name, m]) => {
        const g = out.get(name);
        out.set(name, { ...none, ...g, name, path: g?.path ?? `elementSets.${name}`, elements: m.elements, measure: m });
    });
    Object.entries(s.sets ?? {}).forEach(([name, nodes]) => {
        const g = out.get(name);
        out.set(name, { ...none, measure: undefined, ...g, name, path: g?.path ?? `sets.${name}`, nodes });
    });
    return [...out.values()];
};

const names = (v: unknown, group: string): boolean => v === group || (Array.isArray(v) && v.includes(group));

const loadTitle = (l: Data): string => {
    const has = (...keys: string[]) => keys.some((key) => key in l);
    if (has("hydrostatic")) return "Hydrostatic pressure";
    if (has("gravity")) return "Self weight";
    if (has("p")) return "Pressure";
    if (has("fx", "fy", "fz", "mx", "my", "mz")) return "Point load";
    if (has("qx", "qy", "qz")) return "Distributed load";
    if (has("dT", "dTy", "dTz")) return "Temperature change";
    if (has("spin")) return "Rotation";
    if (has("h")) return "Convection";
    if (has("Q", "q", "qv")) return "Heat";
    return "Load";
};
const TITLES: Record<string, string> = {
    properties: "Properties",
    supports: "Fix constraint",
    springs: "Elastic constraint",
    lineHinges: "Line hinge",
    temperatures: "Temperature",
    voltages: "Fixed voltage",
    masses: "Added mass",
    initial: "Initial condition",
    chambers: "Chamber",
    contacts: "Contact",
    analysis: "Imperfection",
};

// Everything that a group is given, by the name with which it is given
export const conditionsOf = (data: Data, group: string): Condition[] => {
    const out: Condition[] = [];
    const target = (v: unknown): boolean => isObject(v) && TARGETS.some((key) => names(v[key], group));
    const add = (root: string, value: Data, path: string, role = "") =>
        out.push({
            title: root === "loads" ? loadTitle(value) : (TITLES[root] ?? root) + role,
            path,
            value: value as Json,
            summary: itemSummary(Object.fromEntries(Object.entries(value).filter(([key, v]) => !(TARGETS as readonly string[]).includes(key) || !names(v, group))) as Json),
            ...(root === "properties" && typeof value.material === "string" ? { material: value.material } : {}),
            ...(root === "properties" && typeof value.section === "string" ? { section: value.section } : {}),
        });
    for (const [root, list] of Object.entries(data)) {
        if (Array.isArray(list)) {
            list.forEach((value, i) => {
                if (!isObject(value)) return;
                const role = Object.keys(value).find((key) => target(value[key]));
                // (a gravity that says no elements is of everything)
                if (target(value) || (root === "loads" && group === "all" && "gravity" in value && !("elements" in value))) add(root, value, `${root}[${i}]`);
                else if (role) add(root, value, `${root}[${i}]`, root === "contacts" ? `, ${role}` : "");
            });
        } else if (root === "analysis" && isObject(list) && target(list.imperfection)) {
            add(root, list.imperfection as Data, "analysis.imperfection");
        }
    }
    return out;
};

// The other groups whose elements have a material or a section: to change it changes them too
export const alsoWith = (data: Data, key: "material" | "section", name: string, path: string): string[] =>
    (Array.isArray(data.properties) ? data.properties : []).flatMap((p: unknown, i) =>
        isObject(p) && p[key] === name && `properties[${i}]` !== path ? [Array.isArray(p.elements) ? p.elements.join(", ") : isObject(p.elements) ? "others" : String(p.elements)] : [],
    );

// The groups that the item of a path acts on ("loads[2].p" → "Walls"), to say what was changed; "" when it names none
export const groupsAt = (data: unknown, path: string): string => {
    const [, root, i] = /^(\w+)\[(\d+)\]/.exec(path) ?? [];
    const list = root && isObject(data) ? data[root] : undefined;
    const item = Array.isArray(list) ? list[Number(i)] : undefined;
    if (!isObject(item)) return "";
    const target = TARGETS.map((key) => item[key]).find((v) => typeof v === "string" || (Array.isArray(v) && v.some((x) => typeof x === "string")));
    return Array.isArray(target) ? target.join(", ") : typeof target === "string" ? target : "";
};
