// How the geometry of a FEM model is meshed (femmodel.Meshing of fem_go_lib): a CAD file with Gmsh or a scene with FromScene;
// the faces and solids that are given a name; and the data that name a group that the mesh has not.
import type { FemModelProblem, FemModelSummary } from "./femModelsApi";
import { groupsOf, TARGETS } from "./modelGroups";
import { Data, setAt, valueAt } from "./modelEdit";
import type { Json } from "./modelData";
import type { Drawing, Highlight } from "./modelView";

export interface GeometryRef {
    tag: number;
    // where its centre is in the box of the geometry (0 to 1), and its area or volume: it is found by them in another file
    at?: number[];
    measure?: number;
}
export interface GeometryGroup {
    faces?: GeometryRef[];
    solids?: GeometryRef[];
}
export interface CadMeshing {
    element?: string;
    size?: number;
    unit?: string;
    curvature?: number;
    separate?: boolean;
    sizes?: Record<string, { size: number; distance?: number }>;
    groups?: Record<string, GeometryGroup>;
}
export interface SceneMeshing {
    slenderness?: number;
    shellSize?: number;
    solids?: boolean;
    solidSize?: number;
    roles?: Record<string, string>;
    thicknesses?: Record<string, number>;
    meshSizes?: Record<string, number>;
    [option: string]: unknown;
}
export interface Meshing {
    cad?: CadMeshing;
    scene?: SceneMeshing;
}

export interface GeometryEntity {
    tag: number;
    name?: string;
    group?: string;
    centre: number[];
    at: number[];
    measure: number;
    solids?: number[];
}
export interface Geometry {
    from: "cad" | "scene";
    size?: number;
    solids?: GeometryEntity[];
    faces?: GeometryEntity[];
    objects?: { name: string; role: string; size: number[]; section?: { t?: number } | null; material?: string; elements?: number; parts?: Record<string, number>; note?: string }[];
    missing?: string[];
}

export const isCadFile = (name: string): boolean => /\.(step|stp|brep|xao)$/i.test(name);
// a STEP file tells its unit
export const tellsUnit = (name: string): boolean => /\.(step|stp)$/i.test(name);
export const meshingKind = (sourceName: string): "cad" | "scene" | null => (isCadFile(sourceName) ? "cad" : /\.glb$/i.test(sourceName) ? "scene" : null);

export const refOf = (e: GeometryEntity): GeometryRef => ({ tag: e.tag, at: e.at, measure: e.measure });

// The groups of a CAD file that may have a size of their own: its solids, its named faces, and those named here
export const namesOfCad = (g: Geometry | undefined, m: CadMeshing): string[] => [
    ...new Set([...(g?.solids ?? []), ...(g?.faces ?? [])].flatMap((e) => (e.group ? [e.group] : [])).concat(Object.keys(m.groups ?? {}), Object.keys(m.sizes ?? {}))),
];

const entry = <T>(o: Record<string, T> | undefined, key: string, value: T | undefined): Record<string, T> | undefined => {
    const { [key]: _, ...rest } = o ?? {};
    const out = value === undefined ? rest : { ...rest, [key]: value };
    return Object.keys(out).length > 0 ? out : undefined;
};
// a copy with a value of one of its lists by name; undefined takes it out
export const withEntry = <M extends object, K extends keyof M>(m: M, list: K, name: string, value: unknown): M => ({
    ...m,
    [list]: entry(m[list] as Record<string, unknown> | undefined, name, value),
});
// an option that is the default one is not sent
export const withOption = <M extends object>(m: M, key: keyof M, value: unknown): M => ({ ...m, [key]: value === "" || value === false || value === 0 ? undefined : value });

export const removeGroup = (m: CadMeshing, name: string): CadMeshing => withEntry(withEntry(m, "groups", name, undefined), "sizes", name, undefined);

// what is wrong with a name for some faces or solids
export const groupNameProblem = (name: string, taken: string[]): string =>
    !name.trim() ? "Give it a name" : name === "all" ? "all is not a name: it is everything" : name.length > 100 ? "The name is too long" : taken.includes(name.trim()) ? `There is already a group ${name.trim()}` : "";

// The faces (their numbers) drawn as chosen
export const highlightFaces = (d: Drawing, tags: number[]): Highlight | null => {
    if (tags.length === 0 || d.triangleFaces.length === 0) return null;
    const chosen = new Set(tags);
    const triangles: number[] = [];
    d.triangleFaces.forEach((face, i) => face > 0 && chosen.has(face) && triangles.push(d.triangles[3 * i], d.triangles[3 * i + 1], d.triangles[3 * i + 2]));
    return triangles.length > 0 ? { triangles: Uint32Array.from(triangles), lines: new Uint32Array(), points: new Float32Array() } : null;
};

// ------------------------------------------------------------------ the data that name what is not in the mesh

export interface MissingGroup {
    name: string;
    // of the data that act on it
    paths: string[];
}

const isObject = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
const KEYS = TARGETS as readonly string[];
const NOT_DATA = ["materials", "sections", "functions", "parameters", "output"];

// (a datum may name other things than groups: what counts as missing is what the check of the model said, NO_GROUP, or what
// the new mesh said that it has not)
const NO_GROUP = /there is no set or group "([^"]+)"/g;
export const missingGroups = (data: Data, s: FemModelSummary, problems: FemModelProblem[]): MissingGroup[] => {
    const said = new Set([...problems.flatMap((p) => [...p.message.matchAll(NO_GROUP)].map((m) => m[1])), ...(s.kept?.missing ?? []).map((m) => m.name)]);
    const there = new Set(["all", ...groupsOf(s).map((g) => g.name)]);
    const out = new Map<string, string[]>();
    const name = (v: unknown, path: string): void => {
        if (typeof v === "string") {
            if (said.has(v) && !there.has(v)) out.set(v, [...(out.get(v) ?? []), path]);
        } else if (Array.isArray(v)) v.forEach((x) => typeof x !== "number" && name(x, path));
        else if (isObject(v)) ["union", "minus", "nodes", "boundary", "elements"].forEach((key) => name(v[key], path));
    };
    const walk = (v: unknown, path: string): void => {
        if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
        else if (isObject(v)) Object.entries(v).forEach(([key, x]) => (KEYS.includes(key) ? name(x, `${path}.${key}`) : walk(x, `${path}.${key}`)));
    };
    Object.entries(data).forEach(([key, v]) => !NOT_DATA.includes(key) && walk(v, key));
    return [...out].map(([group, paths]) => ({ name: group, paths })).sort((a, b) => a.name.localeCompare(b.name));
};

// The data with a group in the place of one that is not in the mesh
export const reassign = (data: Data, missing: MissingGroup, to: string): Data => {
    const swap = (v: Json): Json => {
        if (v === missing.name) return to;
        if (Array.isArray(v)) return [...new Set(v.map(swap))];
        return isObject(v) ? (Object.fromEntries(Object.entries(v).map(([key, x]) => [key, swap(x as Json)])) as Json) : v;
    };
    return missing.paths.reduce((out, path) => {
        const value = valueAt(out, path);
        return value === undefined ? out : setAt(out, path, swap(value));
    }, data);
};
