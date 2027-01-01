// How the geometry of a FEM model is meshed (femmodel.Meshing of fem_go_lib): a CAD file with Gmsh or a scene with FromScene;
// its solids, faces, edges and points that are given a name; and the data that name a group that the mesh has not.
import type { FemModelProblem, FemModelSummary } from "./femModelsApi";
import { groupsOf, TARGETS } from "./modelGroups";
import { Data, setAt, valueAt } from "./modelEdit";
import type { Json } from "./modelData";
import type { Drawing, Highlight } from "./modelView";

const isObject = (v: unknown): v is Data => typeof v === "object" && v !== null && !Array.isArray(v);
const KEYS = TARGETS as readonly string[];

export interface GeometryRef {
    tag: number;
    // where its centre is in the box of the geometry (0 to 1), and its length, area or volume: it is found by them in another file
    at?: number[];
    measure?: number;
}
// (of one kind only)
export interface GeometryGroup {
    points?: GeometryRef[];
    edges?: GeometryRef[];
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
    groups?: Record<string, GeometryGroup>;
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
    // it is only drawn: it has no mesh yet
    unmeshed?: boolean;
    // the parts that each group of the mesh is of; given: people named it here
    groups?: Record<string, { kind: PartKind; tags: number[]; given?: boolean }>;
    size?: number;
    solids?: GeometryEntity[];
    faces?: GeometryEntity[];
    edges?: GeometryEntity[];
    points?: GeometryEntity[];
    objects?: { name: string; role: string; size: number[]; section?: { t?: number } | null; material?: string; elements?: number; parts?: Record<string, number>; note?: string }[];
    missing?: string[];
}

export const isCadFile = (name: string): boolean => /\.(step|stp|brep|xao)$/i.test(name);
// a STEP file tells its unit
export const tellsUnit = (name: string): boolean => /\.(step|stp)$/i.test(name);
export const meshingKind = (sourceName: string): "cad" | "scene" | null => (isCadFile(sourceName) ? "cad" : /\.glb$/i.test(sourceName) ? "scene" : null);

// how a geometry of one of the two kinds is meshed (what they share, the groups, is what the tree and the tab Groups change)
export const recipeOf = (m: Meshing, kind: "cad" | "scene" | null): CadMeshing => (kind && (m[kind] as CadMeshing | undefined)) || {};

export const refOf = (e: GeometryEntity): GeometryRef => ({ tag: e.tag, at: e.at, measure: e.measure });

// What can be clicked on in the drawing of a geometry, and what is chosen of it (a solid, by any of its faces)
export const PART_KINDS = ["points", "edges", "faces", "solids"] as const;
export type PartKind = (typeof PART_KINDS)[number];
export interface ChosenParts {
    kind: PartKind;
    tags: number[];
}
export const partKindOf = (g: GeometryGroup): PartKind => PART_KINDS.find((kind) => g[kind]) ?? "faces";
export const tagsOf = (g: GeometryGroup): ChosenParts => ({ kind: partKindOf(g), tags: (g[partKindOf(g)] ?? []).map((e) => e.tag) });
export const ONE_PART: Record<PartKind, string> = { points: "point", edges: "line", faces: "surface", solids: "volume" };
export const partsText = (n: number, kind: PartKind): string => `${n} ${ONE_PART[kind]}${n === 1 ? "" : "s"}`;

// The groups of a geometry that may have a size of their own: its solids, its other parts with a name, and those named here
export const namesOfGeometry = (g: Geometry | undefined, m: CadMeshing): string[] => [
    ...new Set([...(g?.solids ?? []), ...(g?.faces ?? []), ...(g?.edges ?? []), ...(g?.points ?? [])].flatMap((e) => (e.group ? [e.group] : [])).concat(Object.keys(g?.groups ?? {}).filter((name) => !g?.groups?.[name].given), Object.keys(m.groups ?? {}))),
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

export const renameGroup = (m: CadMeshing, from: string, to: string): CadMeshing => {
    const moved = withEntry(withEntry(m, "groups", to, m.groups?.[from]), "sizes", to, m.sizes?.[from]);
    return removeGroup(moved, from);
};

// what is wrong with a name for some parts of the geometry
export const groupNameProblem = (name: string, taken: string[]): string =>
    !name.trim() ? "Give it a name" : name === "all" ? "all is not a name: it is everything" : name.length > 100 ? "The name is too long" : taken.includes(name.trim()) ? `There is already a group ${name.trim()}` : "";

// What is drawn as chosen
export const highlightParts = (d: Drawing, { kind, tags }: ChosenParts): Highlight | null => {
    if (tags.length === 0) return null;
    const chosen = new Set(tags);
    const [triangles, lines, points]: number[][] = [[], [], []];
    const solids = kind === "solids" ? new Set((d.geometry?.faces ?? []).filter((f) => f.solids?.some((s) => chosen.has(s))).map((f) => f.tag)) : null;
    const faces = solids ?? chosen;
    const take = (of: Uint32Array, tags: Uint32Array) => tags.forEach((tag, i) => faces.has(tag) && triangles.push(of[3 * i], of[3 * i + 1], of[3 * i + 2]));
    if (kind === "faces" || solids) {
        take(d.triangles, d.triangleFaces);
        take(d.bareTriangles, d.bareFaces);
    }
    if (kind === "edges") d.geometryLineTags.forEach((tag, i) => chosen.has(tag) && lines.push(d.geometryLines[2 * i], d.geometryLines[2 * i + 1]));
    if (kind === "points") {
        d.geometryPointTags.forEach((tag, i) => {
            const p = 3 * d.geometryPoints[i];
            if (chosen.has(tag)) points.push(d.points[p], d.points[p + 1], d.points[p + 2]);
        });
    }
    if (triangles.length + lines.length + points.length === 0) return null;
    return { triangles: Uint32Array.from(triangles), lines: Uint32Array.from(lines), points: Float32Array.from(points) };
};

// What a group, or a datum that names some, is of the geometry; null when it is not told, or they are of several kinds. (A
// few triangles draw it: by their nodes, a selection would take some of the faces beside it)
export const partsNamed = (g: Geometry | undefined, names: string[]): ChosenParts | null => {
    const of = names.map((name) => g?.groups?.[name]);
    const kind = of[0]?.kind;
    return kind && of.every((x) => x?.kind === kind) ? { kind, tags: of.flatMap((x) => x?.tags ?? []) } : null;
};
export const namesAt = (data: Data, path: string): string[] => {
    const group = /^groups\.([^]+)$/.exec(path);
    if (group) return [group[1]];
    const datum = valueAt(data, path);
    if (isObject(datum) && path.startsWith("contacts[")) return ["slave", "master", "self"].flatMap((role) => (isObject(datum[role]) ? [datum[role].boundary ?? datum[role].elements] : [])).filter((x): x is string => typeof x === "string");
    const target = isObject(datum) ? KEYS.filter((key) => key in datum).map((key) => datum[key]) : [];
    const names = target.length === 1 ? [target[0]].flat() : [];
    return names.every((x) => typeof x === "string") ? (names as string[]) : [];
};

// The edges or the points near a place of the screen, the nearest first, no farther than reach (pixels): their number and
// where they were touched. toScreen gives the place of a point there, null if it is behind who looks
export const partsNear = (
    d: Drawing,
    kind: "edges" | "points",
    at: [number, number],
    reach: number,
    toScreen: (point: [number, number, number]) => [number, number] | null,
): { tag: number; point: [number, number, number] }[] => {
    const point = (i: number): [number, number, number] => [d.points[3 * i], d.points[3 * i + 1], d.points[3 * i + 2]];
    const found = new Map<number, { tag: number; point: [number, number, number]; away: number }>();
    const keep = (tag: number, p: [number, number, number], away: number) => {
        if (away <= reach && away < (found.get(tag)?.away ?? Infinity)) found.set(tag, { tag, point: p, away });
    };
    if (kind === "points") {
        d.geometryPointTags.forEach((tag, i) => {
            const p = point(d.geometryPoints[i]);
            const s = toScreen(p);
            if (s) keep(tag, p, Math.hypot(s[0] - at[0], s[1] - at[1]));
        });
    } else {
        d.geometryLineTags.forEach((tag, i) => {
            const [a, b] = [point(d.geometryLines[2 * i]), point(d.geometryLines[2 * i + 1])];
            const [s, e] = [toScreen(a), toScreen(b)];
            if (!s || !e) return;
            const [dx, dy] = [e[0] - s[0], e[1] - s[1]];
            const long = dx * dx + dy * dy;
            const t = long > 0 ? Math.min(1, Math.max(0, ((at[0] - s[0]) * dx + (at[1] - s[1]) * dy) / long)) : 0;
            keep(tag, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])], Math.hypot(s[0] + t * dx - at[0], s[1] + t * dy - at[1]));
        });
    }
    return [...found.values()].sort((a, b) => a.away - b.away).map(({ tag, point: p }) => ({ tag, point: p }));
};

// ------------------------------------------------------------------ the data that name what is not in the mesh

export interface MissingGroup {
    name: string;
    // of the data that act on it
    paths: string[];
}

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

// The data with another name for a group, where they act on it
export const renameInData = (data: Data, from: string, to: string): Data => {
    const swap = (v: unknown): unknown =>
        v === from ? to : Array.isArray(v) ? v.map(swap) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([key, x]) => [key, ["union", "minus", "nodes", "boundary", "elements"].includes(key) ? swap(x) : x])) : v;
    const walk = (v: unknown): unknown =>
        Array.isArray(v) ? v.map(walk) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([key, x]) => [key, KEYS.includes(key) ? swap(x) : walk(x)])) : v;
    return Object.fromEntries(Object.entries(data).map(([key, v]) => [key, NOT_DATA.includes(key) ? v : walk(v)]));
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
